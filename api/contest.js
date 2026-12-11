import { createHash, randomUUID } from "node:crypto";
import {
  HttpError, json, key, makeCookie, objectBody, participant, problemBUnlocked, readCookie, redis, route, runner, safeEqual,
} from "../lib/server.js";

import { CONTEST_MS as TWO_HOURS } from "../lib/scoring.js";
const DAY = 24 * 60 * 60;
const APPEND_EVENT = `
redis.call('LPUSH', KEYS[1], ARGV[1])
redis.call('LTRIM', KEYS[1], 0, 1999)
redis.call('EXPIRE', KEYS[1], ARGV[2])
`;
const CREATE_PARTICIPANT = `
if not redis.call('SET', KEYS[2], ARGV[3], 'EX', ARGV[2], 'NX') then return 0 end
redis.call('SET', KEYS[3], ARGV[4], 'EX', ARGV[2])
` + APPEND_EVENT + "return 1";
const WRITE_FOCUS = `
if not redis.call('SET', KEYS[2], 1, 'EX', ARGV[2], 'NX') then return 0 end
local item = cjson.decode(ARGV[1])
if item.event == 'hidden' or item.event == 'unfocused' then
  redis.call('ZREMRANGEBYSCORE', KEYS[3], '-inf', item.receivedAt - 120000)
  redis.call('ZADD', KEYS[3], item.receivedAt, item.id)
  redis.call('EXPIRE', KEYS[3], 120)
  if redis.call('ZCARD', KEYS[3]) == 3 then
    item.flag = 'Three focus changes within two minutes (server receipt time)'
  end
end
redis.call('LPUSH', KEYS[1], cjson.encode(item))
redis.call('LTRIM', KEYS[1], 0, 1999)
redis.call('EXPIRE', KEYS[1], ARGV[2])
return 1
`;
const INCREMENT_FOR_MINUTE = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], 60) end
return count
`;

function teamName(value) {
  if (typeof value !== "string") throw new HttpError(400, "Enter your team name.");
  const clean = value.normalize("NFKC").trim().replace(/ +/g, " ");
  if (!clean || Array.from(clean).length > 48 || !/^[\p{L}\p{M}\p{N} _.'’-]+$/u.test(clean)) {
    throw new HttpError(400, "Use 1–48 letters, digits, spaces, apostrophes, dots, hyphens or underscores for your team name.");
  }
  return clean;
}

function snapshot({ team, deadline }) {
  return { team, deadline, now: Date.now() };
}

function eventData(session, event, id, observedAt = Date.now()) {
  return { id, team: session.team, event, observedAt, receivedAt: Date.now() };
}

async function limit(keyPart, maximum) {
  const count = await redis("EVAL", INCREMENT_FOR_MINUTE, 1, key(keyPart));
  if (count > maximum) throw new HttpError(429, "Too many requests. Try again in a minute.");
}

async function join(request) {
  if (readCookie(request, "participant")) {
    try {
      return json(snapshot(await participant(request)));
    } catch (error) {
      if (error.status !== 401) throw error;
    }
  }
  const data = await objectBody(request);
  const accessCode = process.env.MOONBASE_PARTICIPANT_CODE;
  if (accessCode && (typeof data.code !== "string" || !safeEqual(data.code, accessCode))) {
    throw new HttpError(403, "Enter the event code provided by your organizer.");
  }
  const team = teamName(data.team);
  const identity = createHash("sha256").update(team.toLowerCase()).digest("hex");
  const id = randomUUID();
  const session = { id, team, deadline: Date.now() + TWO_HOURS };
  const event = eventData(session, "joined", randomUUID());
  const cookie = makeCookie("participant", id, DAY);
  const created = await redis("EVAL", CREATE_PARTICIPANT, 3, key("events"), key("team-entry:" + identity),
    key("participant:" + id), JSON.stringify(event), DAY, id, JSON.stringify(session));
  if (!created) throw new HttpError(409, "This team already started. Open the browser used to start.");
  return json(snapshot(session), 201, { "Set-Cookie": cookie });
}

async function focus(request) {
  const session = await participant(request, true);
  const { id, event, observedAt } = await objectBody(request, 512);
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)
      || !["hidden", "unfocused", "returned", "fullscreen-exit"].includes(event) || !Number.isSafeInteger(observedAt)) {
    throw new HttpError(400, "Invalid page activity event.");
  }
  const now = Date.now();
  if (observedAt < session.deadline - TWO_HOURS - 60_000 || observedAt > now + 60_000) {
    throw new HttpError(400, "This activity timestamp is outside the contest.");
  }
  await limit("focus-budget:" + session.id, 120);
  const activity = eventData(session, event, randomUUID(), observedAt);
  await redis("EVAL", WRITE_FOCUS, 3, key("events"), key("focus:" + session.id + ":" + id), key("focus-window:" + session.id),
    JSON.stringify(activity), DAY);
  return json({ ok: true });
}

export default {
  fetch: route(async request => {
    const action = new URL(request.url).searchParams.get("action");
    if (request.method === "GET") {
      switch (action) {
        case "settings": return json({ requiresCode: Boolean(process.env.MOONBASE_PARTICIPANT_CODE) });
        case "session": return json(snapshot(await participant(request)));
        case "config": {
          const session = await participant(request);
          const unlocked = await problemBUnlocked(session);
          const response = await runner("/config");
          if (!response.ok || unlocked) return response;
          const config = await response.json();
          return json({ ...config, problems: config.problems.filter(problem => problem.id === "A") });
        }
      }
    }
    if (request.method === "POST") {
      switch (action) {
        case "join": return join(request);
        case "focus": return focus(request);
      }
    }
    throw new HttpError(404, "This Moonbase action was not found.");
  }),
};
