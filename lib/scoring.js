import { randomUUID } from "node:crypto";
import { key, redis } from "./server.js";

export const CONTEST_MS = 7_200_000;
const DAY = 86400;
const BASE = { cpp: 500, java: 400, python: 300, c: 200, javascript: 100 };
const RECORD = `
local item = cjson.decode(ARGV[1])
local best = cjson.decode(redis.call('HGET', KEYS[2], ARGV[2]) or '{}')
if item.points > 0 then
  local previous = best[item.problem]
  if not previous or item.points > previous.points or
     (item.points == previous.points and item.elapsedMs < previous.elapsedMs) then
    best[item.problem] = {points=item.points, language=item.language, elapsedMs=item.elapsedMs}
  end
  if item.problem == 'A' then
    redis.call('SET', KEYS[3], '1', 'EX', ARGV[3], 'NX')
  end
end
item.totalPoints = (best.A and best.A.points or 0) + (best.B and best.B.points or 0)
best.team = item.team
best.totalPoints = item.totalPoints
item.best = best
redis.call('HSET', KEYS[2], ARGV[2], cjson.encode(best))
redis.call('EXPIRE', KEYS[2], ARGV[3])
if ARGV[4] ~= '' then
  redis.call('SET', KEYS[4], ARGV[4], 'EX', ARGV[3])
  redis.call('ZADD', KEYS[5], item.receivedAt, item.id)
  redis.call('EXPIRE', KEYS[5], ARGV[3])
end
redis.call('LPUSH', KEYS[1], cjson.encode(item))
redis.call('LTRIM', KEYS[1], 0, 1999)
redis.call('EXPIRE', KEYS[1], ARGV[3])
return item.totalPoints
`;

export function pointsFor(language, elapsedMs) {
  return BASE[language] + Math.floor(99 * (CONTEST_MS - elapsedMs) / CONTEST_MS);
}

export async function recordSubmission(session, payload, result, submittedAt) {
  const { language, problem, code } = payload;
  if (!Object.hasOwn(BASE, language) || !["A", "B"].includes(problem)
      || typeof code !== "string" || code.length > 60_000 || typeof result.verdict !== "string") return null;
  const accepted = result.verdict === "Accepted" && Number.isInteger(result.total)
    && result.total > 0 && result.passed === result.total;
  const elapsedMs = Math.max(0, Math.min(CONTEST_MS, submittedAt - (session.deadline - CONTEST_MS)));
  const id = randomUUID();
  const review = process.env.MOONBASE_GEMINI_REVIEW === "1";
  const item = { id, team: session.team, event: "submission", receivedAt: Date.now(), submittedAt,
    language, problem, elapsedMs, verdict: result.verdict, points: accepted ? pointsFor(language, elapsedMs) : 0,
    review: review ? "pending" : "disabled" };
  const job = review ? JSON.stringify({ ...item, code }) : "";
  await redis("EVAL", RECORD, 5, key("events"), key("scoreboard"), key("solved-a:" + session.id),
    key("review-data:" + id), key("review-queue"), JSON.stringify(item), session.id, DAY, job);
  return { accepted };
}
