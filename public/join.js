"use strict";

const startButton = document.getElementById("start-event");
const joinForm = document.getElementById("join-form");
const joinStatus = document.getElementById("join-status");
const joinSubmit = joinForm.querySelector("button[type=submit]");
const eventCode = document.getElementById("event-code");

startButton.addEventListener("click", () => {
  startButton.hidden = true;
  joinForm.hidden = false;
  document.getElementById("team").focus();
});

joinForm.addEventListener("submit", async event => {
  event.preventDefault();
  joinStatus.textContent = "Joining…";
  joinSubmit.disabled = true;
  try {
    await window.moonbaseApi("join", Object.fromEntries(new FormData(joinForm)));
    location.assign("/play");
  } catch (error) {
    joinStatus.textContent = error.message;
    joinSubmit.disabled = false;
    if (error.status === 403) {
      document.getElementById("event-code-field").hidden = false;
      eventCode.required = true;
      eventCode.focus();
    }
  }
});

window.moonbaseApi("settings").then(settings => {
  document.getElementById("event-code-field").hidden = !settings.requiresCode;
  eventCode.required = settings.requiresCode;
}).catch(() => {});

window.moonbaseApi("session").then(session => {
  startButton.hidden = true;
  joinForm.hidden = true;
  const resume = document.getElementById("resume-event");
  resume.textContent = session.deadline > session.now ? "Resume coding" : "View ended contest";
  resume.hidden = false;
}).catch(error => {
  if (error.status !== 401) joinStatus.textContent = error.message;
});
