"use strict";

window.moonbaseApi = async function (action, body, { keepalive = false } = {}) {
  const response = await fetch("/api/contest?action=" + encodeURIComponent(action), body === undefined
    ? { cache: "no-store" }
    : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive });
  let result;
  try {
    result = await response.json();
  } catch {
    result = { error: "Moonbase did not return a response. Please try again." };
  }
  if (!response.ok) {
    const error = new Error(result.error || "Moonbase could not complete this request.");
    error.status = response.status;
    throw error;
  }
  return result;
};
