import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { OPENAPI_SPEC } from "./openapi.js";

const API_PATH = "/api/v1/support-requests";
const OPENAPI_PATH = "/api/v1/openapi.json";
const MAX_TEXT_LENGTH = 2500;
const MAX_SOURCE_LENGTH = 64;
const MAX_REFERENCE_LENGTH = 100;
const RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 30;
const IDEMPOTENCY_TTL_MS = 10 * 60_000;
const MAX_IDEMPOTENCY_ENTRIES = 1000;

function respond(response, status, body, headers = {}) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    ...headers,
  });
  response.end(JSON.stringify(body));
}

function authorized(header, token) {
  if (typeof header !== "string") return false;
  const actual = Buffer.from(header);
  const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function isValidText(value) {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= MAX_TEXT_LENGTH &&
    !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)
  );
}

function isValidSource(value) {
  return (
    value === undefined ||
    (typeof value === "string" &&
      value.trim().length > 0 &&
      value.length <= MAX_SOURCE_LENGTH &&
      !/[\u0000-\u001F\u007F]/.test(value))
  );
}

function isValidReference(value) {
  return value === undefined || (
    typeof value === "string" &&
    value.length <= MAX_REFERENCE_LENGTH &&
    /^[A-Za-z0-9._:-]+$/.test(value)
  );
}

export function createIntegrationApi({ token, adminIds, telegram, readBody, stateStore }) {
  let requestTimestamps = [];
  const idempotencyEntries = new Map();

  return async function handleIntegrationRequest(request, response) {
    const pathname = request.url?.split("?", 1)[0];
    if (pathname === OPENAPI_PATH) {
      if (request.method !== "GET") {
        respond(response, 405, { error: "method_not_allowed" }, { allow: "GET" });
        return true;
      }
      respond(response, 200, OPENAPI_SPEC, { "cache-control": "public, max-age=300" });
      return true;
    }
    if (pathname !== API_PATH) return false;

    if (!token) {
      respond(response, 404, { error: "not_found" });
      return true;
    }
    if (request.method !== "POST") {
      respond(response, 405, { error: "method_not_allowed" }, { allow: "POST" });
      return true;
    }
    if (!authorized(request.headers.authorization, token)) {
      respond(response, 401, { error: "unauthorized" });
      return true;
    }

    const idempotencyKey = request.headers["idempotency-key"];
    if (
      idempotencyKey !== undefined &&
      (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(idempotencyKey))
    ) {
      respond(response, 400, { error: "invalid_idempotency_key" });
      return true;
    }

    const now = Date.now();
    for (const [key, entry] of idempotencyEntries) {
      if (entry.expiresAt <= now) idempotencyEntries.delete(key);
    }

    if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
      respond(response, 415, { error: "content_type_must_be_json" });
      return true;
    }

    let rawBody;
    try {
      rawBody = await readBody(request);
    } catch (error) {
      if (error.message === "Request body too large") {
        respond(response, 413, { error: "request_too_large" });
        return true;
      }
      console.error("Integration API body read failed");
      respond(response, 400, { error: "invalid_request_body" });
      return true;
    }

    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      respond(response, 400, { error: "invalid_json" });
      return true;
    }

    if (
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload) ||
      Object.keys(payload).some((key) => !["text", "source", "reference"].includes(key)) ||
      !isValidText(payload.text) ||
      !isValidSource(payload.source) ||
      !isValidReference(payload.reference)
    ) {
      respond(response, 400, { error: "invalid_request" });
      return true;
    }

    const normalizedPayload = {
      text: payload.text.trim(),
      source: payload.source?.trim() ?? "integration",
      ...(payload.reference ? { reference: payload.reference } : {}),
    };
    const requestHash = createHash("sha256").update(JSON.stringify(normalizedPayload)).digest("hex");
    const previousEntry = idempotencyKey ? idempotencyEntries.get(idempotencyKey) : undefined;
    if (previousEntry) {
      if (previousEntry.requestHash !== requestHash) {
        respond(response, 409, { error: "idempotency_key_reused" });
        return true;
      }
      const delivery = await previousEntry.deliveryPromise;
      if (delivery.rejectedCount === delivery.totalCount) {
        respond(response, 502, { error: "support_delivery_failed" });
        return true;
      }
      respond(response, 202, {
        status: "accepted",
        ticketId: previousEntry.ticketId,
        duplicate: true,
      });
      return true;
    }

    requestTimestamps = requestTimestamps.filter((timestamp) => timestamp > now - RATE_LIMIT_WINDOW_MS);
    if (requestTimestamps.length >= MAX_REQUESTS_PER_WINDOW) {
      respond(response, 429, { error: "rate_limit_exceeded" }, { "retry-after": "60" });
      return true;
    }
    requestTimestamps.push(now);

    if (idempotencyKey && idempotencyEntries.size >= MAX_IDEMPOTENCY_ENTRIES) {
      const oldestCompleted = [...idempotencyEntries].find(([, entry]) => entry.completed);
      if (!oldestCompleted) {
        respond(response, 503, { error: "idempotency_cache_full" });
        return true;
      }
      idempotencyEntries.delete(oldestCompleted[0]);
    }

    const ticketId = randomUUID().slice(0, 8).toUpperCase();
    stateStore?.createTicket({
      id: ticketId,
      requesterId: null,
      text: normalizedPayload.text,
    });
    const ticketText = [
      "New integration support request",
      `Source: ${normalizedPayload.source}`,
      `Reference: ${normalizedPayload.reference ?? "not provided"}`,
      `Ticket: ${ticketId}`,
      "",
      normalizedPayload.text,
    ].join("\n");

    const deliveryPromise = Promise.allSettled(
      [...adminIds].map((adminId) => Promise.resolve().then(() => telegram.sendMessage(adminId, ticketText))),
    ).then((results) => ({
      totalCount: results.length,
      rejectedCount: results.filter((result) => result.status === "rejected").length,
    }));
    const entry = {
      requestHash,
      ticketId,
      completed: false,
      expiresAt: Number.POSITIVE_INFINITY,
      deliveryPromise,
    };
    if (idempotencyKey) idempotencyEntries.set(idempotencyKey, entry);

    const delivery = await deliveryPromise;
    entry.completed = true;
    entry.expiresAt = Date.now() + IDEMPOTENCY_TTL_MS;
    if (delivery.rejectedCount === delivery.totalCount) {
      if (idempotencyKey) idempotencyEntries.delete(idempotencyKey);
      console.error("Integration API could not deliver support request", {
        rejectedCount: delivery.rejectedCount,
      });
      respond(response, 502, { error: "support_delivery_failed" });
      return true;
    }
    if (delivery.rejectedCount) {
      console.warn("Integration API partially delivered support request", {
        rejectedCount: delivery.rejectedCount,
      });
    }

    respond(response, 202, { status: "accepted", ticketId });
    return true;
  };
}
