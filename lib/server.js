import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

export function route(handler) {
  return async request => {
    try {
      if (request.method === "POST" && request.headers.get("origin") !== new URL(request.url).origin) {
        throw new HttpError(403, "Open the official Moonbase page before submitting.");
      }
      return await handler(request);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      console.error("Moonbase request failed", error.name);
      return json({ error: "Moonbase could not complete the request. Please try again." }, 503);
    }
  };
}

export function env(key, minimum = 1) {
  const value = process.env[key];
  if (!value || value.length < minimum) {
    console.error("Moonbase configuration missing or too short", key);
    throw new HttpError(503, "The organizer still needs to configure this service.");
  }
  return value;
}

function httpsEndpoint(key) {
  const url = new URL(env(key));
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new HttpError(503, "The service endpoint needs an HTTPS URL.");
  }
  return url.href.replace(/\/$/, "");
}

export async function objectBody(request, limit = 4096) {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json" || !request.body) {
    throw new HttpError(400, "Send a JSON object.");
  }
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new HttpError(413, "This request is too large.");
      }
      chunks.push(Buffer.from(value));
    }
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object");
    return value;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "Send a valid JSON object.");
  } finally {
    reader.releaseLock();
  }
}

export function key(part) {
  const eventName = env("MOONBASE_EVENT");
  if (!/^[a-z0-9-]{1,48}$/.test(eventName)) throw new HttpError(503, "The event ID is invalid.");
  return "moonbase:{" + eventName + "}:" + part;
}

export async function redis(...command) {
  let response;
  try {
    response = await fetch(httpsEndpoint("UPSTASH_REDIS_REST_URL"), {
      method: "POST",
      headers: { Authorization: "Bearer " + env("UPSTASH_REDIS_REST_TOKEN"), "Content-Type": "application/json" },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(5000),
      redirect: "error",
      cache: "no-store",
    });
    const value = await response.json();
    if (!response.ok || value.error || !Object.hasOwn(value, "result")) throw new Error("Redis request failed");
    return value.result;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, "The contest database is temporarily unavailable.");
  }
}

export function safeEqual(left, right) {
  const digest = value => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(left), digest(right));
}

function signature(role, value) {
  return createHmac("sha256", env("MOONBASE_SESSION_SECRET", 32))
    .update(key(role) + ":" + value).digest("base64url");
}

function cookieName(role) {
  return "__Host-moonbase-" + role;
}

export function makeCookie(role, value, seconds) {
  const token = value ? value + "." + signature(role, value) : "";
  return cookieName(role) + "=" + token + "; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=" + seconds;
}

export function readCookie(request, role) {
  const prefix = cookieName(role) + "=";
  const raw = request.headers.get("cookie")?.split(";").map(value => value.trim())
    .find(value => value.startsWith(prefix))?.slice(prefix.length);
  if (!raw || raw.length > 180) return null;
  const [value, sig, extra] = raw.split(".");
  return value && sig && extra === undefined && safeEqual(signature(role, value), sig) ? value : null;
}

export async function participant(request, active = false) {
  const id = readCookie(request, "participant");
  if (!id) throw new HttpError(401, "Join the event to open the coding workspace.");
  const value = await redis("GET", key("participant:" + id));
  if (!value) throw new HttpError(401, "This participant session is unavailable.");
  const session = JSON.parse(value);
  if (active && Date.now() >= session.deadline) throw new HttpError(410, "Time is up. Your contest has ended.");
  return session;
}

export async function problemBUnlocked(session) {
  return (await redis("GET", key("solved-a:" + session.id))) === "1";
}

export async function runner(path, payload) {
  const controller = AbortSignal.timeout(payload ? 225_000 : 5000);
  try {
    const response = await fetch(httpsEndpoint("MOONBASE_RUNNER_URL") + path, {
      method: payload ? "POST" : "GET",
      headers: { Authorization: "Bearer " + env("MOONBASE_RUNNER_TOKEN", 32), "Content-Type": "application/json" },
      body: payload ? JSON.stringify(payload) : undefined,
      signal: controller,
      redirect: "error",
      cache: "no-store",
    });
    if (response.status === 503) throw new HttpError(503, "The judge is busy. Please retry.");
    if (!response.ok && response.status !== 400) throw new HttpError(502, "The judge host could not complete this request.");
    return json(await response.json(), response.status);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (controller.aborted) throw new HttpError(504, "The judge host did not respond in time.");
    throw new HttpError(502, "The judge host is unreachable.");
  }
}
