"use strict";

window.startMoonbaseSession = async function (onExpire) {
  let session;
  try {
    session = await window.moonbaseApi("session");
  } catch (error) {
    if (error.status === 401) location.replace("/");
    throw error;
  }
  window.moonbaseDraftPrefix = "moonbase-draft:" + session.deadline + ":";
  document.getElementById("participant-identity").textContent = session.team;
  const timer = document.getElementById("countdown");
  const expiryMessage = document.getElementById("time-up");
  let syncedAt;
  let serverNow;
  let ended = false;
  let ticking;
  let retryTimer;
  const sending = new Set();
  const storageKey = "moonbase-focus:" + session.deadline;
  let pending = [];
  try {
    const stored = JSON.parse(sessionStorage.getItem(storageKey) || "[]");
    if (Array.isArray(stored)) pending = stored.slice(-80);
  } catch {
    // The active tab can still send reports when browser storage is disabled.
  }
  let away = false;
  let blurTimer;

  function updateClock() {
    const now = serverNow + performance.now() - syncedAt;
    const seconds = Math.max(0, Math.ceil((session.deadline - now) / 1000));
    const format = value => String(value).padStart(2, "0");
    timer.textContent = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
      .map(format).join(":");
    if (!seconds && !ended) {
      ended = true;
      clearInterval(ticking);
      clearInterval(retryTimer);
      expiryMessage.hidden = false;
      onExpire();
    }
    if (seconds <= 300) timer.classList.add("bad");
  }

  function syncClock(time) {
    serverNow = time;
    syncedAt = performance.now();
    updateClock();
  }

  function savePending() {
    try { sessionStorage.setItem(storageKey, JSON.stringify(pending)); } catch {}
  }

  function deliver() {
    if (ended) return;
    for (const item of pending) {
      if (sending.size >= 4) break;
      if (sending.has(item.id)) continue;
      sending.add(item.id);
      window.moonbaseApi("focus", item, { keepalive: true }).then(() => {
        pending = pending.filter(entry => entry.id !== item.id);
        savePending();
      }).catch(error => {
        if ([400, 401, 410].includes(error.status)) {
          pending = pending.filter(entry => entry.id !== item.id);
          savePending();
        }
      }).finally(() => sending.delete(item.id));
    }
  }

  function enqueue(reason) {
    if (ended) return;
    pending.push({
      id: crypto.randomUUID(),
      event: reason,
      observedAt: Math.round(serverNow + performance.now() - syncedAt),
    });
    pending = pending.slice(-80);
    savePending();
    deliver();
  }

  function report(nextAway, reason) {
    if (ended || nextAway === away) return;
    away = nextAway;
    enqueue(reason);
  }

  syncClock(session.now);
  if (ended) return;
  ticking = setInterval(updateClock, 250);
  retryTimer = setInterval(deliver, 5000);
  if (document.hidden) report(true, "hidden");
  deliver();
  window.addEventListener("online", deliver);
  let wasFullscreen = document.fullscreenElement === document.documentElement;
  document.addEventListener("fullscreenchange", () => {
    const inFullscreen = document.fullscreenElement === document.documentElement;
    if (wasFullscreen && !inFullscreen) enqueue("fullscreen-exit");
    wasFullscreen = inFullscreen;
  });
  window.addEventListener("blur", () => {
    clearTimeout(blurTimer);
    blurTimer = setTimeout(() => {
      if (!document.hasFocus()) report(true, document.hidden ? "hidden" : "unfocused");
    }, 350);
  });
  window.addEventListener("focus", () => {
    clearTimeout(blurTimer);
    if (!document.hidden) report(false, "returned");
    deliver();
  });
  document.addEventListener("visibilitychange", () => {
    clearTimeout(blurTimer);
    if (document.hidden) {
      report(true, "hidden");
    } else {
      if (document.hasFocus()) report(false, "returned");
      window.moonbaseApi("session").then(current => syncClock(current.now)).catch(() => {});
      deliver();
    }
  });
};
