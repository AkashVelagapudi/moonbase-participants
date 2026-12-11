import { HttpError, json, objectBody, participant, problemBUnlocked, route, runner } from "../lib/server.js";
import { recordSubmission } from "../lib/scoring.js";

export default {
  fetch: route(async request => {
    if (request.method !== "POST") throw new HttpError(405, "Use POST to run code.");
    const payload = await objectBody(request, 900_000);
    const session = await participant(request, true);
    const submittedAt = Date.now();
    if (submittedAt >= session.deadline) throw new HttpError(410, "Time is up. Your contest has ended.");
    if (payload.problem === "B" && !(await problemBUnlocked(session))) {
      throw new HttpError(403, "Submit an accepted solution for Problem A to unlock Problem B.");
    }
    const response = await runner("/judge", payload);
    if (payload.mode !== "submit" || !response.ok) return response;
    const result = await response.json();
    const recorded = await recordSubmission(session, payload, result, submittedAt);
    return json(recorded?.accepted && payload.problem === "A" ? { ...result, problemBUnlocked: true } : result);
  }),
};
