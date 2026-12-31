import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

const SESSION_TTL_MS = 10 * 60 * 1000;
const VERIFIED_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 10_000;

function respond(response, status, body, headers = {}) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(body));
}

function sameSecret(actual, expected) {
  if (typeof actual !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function validText(value, maxLength) {
  return typeof value === "string" && value.length <= maxLength && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value);
}

function readProxyValue(headers, name) {
  const value = headers[name];
  return typeof value === "string" ? value : null;
}

function normalizeIp(value) {
  if (!value) return null;
  const first = value.split(",")[0].trim();
  if (/^::ffff:(\d+\.){3}\d+$/iu.test(first)) return first.slice(7);
  return /^[0-9a-f:.]+$/iu.test(first) ? first : null;
}

function networkPrefix(ip) {
  if (!ip) return "unknown";
  if (ip.includes(":")) {
    return ip.toLowerCase().split(":").slice(0, 4).join(":");
  }
  return ip.split(".").slice(0, 3).join(".");
}

function cleanHeaderValue(value, maxLength = 128) {
  return validText(value ?? "", maxLength) ? value.trim().toUpperCase() : "";
}

async function verifyTurnstile(secret, token, ip, fetchImpl) {
  if (!secret) return null;
  if (!token) return false;
  const body = new URLSearchParams({ secret, response: token });
  if (ip) body.set("remoteip", ip);
  const result = await fetchImpl("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!result.ok) throw new Error("captcha_provider_unavailable");
  const payload = await result.json();
  return payload.success === true;
}

export function createAntiFraudApi({
  allowedOrigin,
  clusterSalt,
  turnstileSiteKey,
  turnstileSecret,
  readBody,
  now = Date.now,
  fetchImpl = fetch,
}) {
  const sessions = new Map();
  const clusterCounts = new Map();
  const signedTokenSecret = clusterSalt || randomBytes(32).toString("hex");

  function prune() {
    const timestamp = now();
    for (const [token, session] of sessions) {
      if (session.expiresAt <= timestamp) sessions.delete(token);
    }
    for (const [clusterId, count] of clusterCounts) {
      if (count.expiresAt <= timestamp) clusterCounts.delete(clusterId);
    }
    if (sessions.size > MAX_SESSIONS) {
      const oldest = [...sessions].sort((a, b) => a[1].createdAt - b[1].createdAt);
      for (let index = 0; index < sessions.size - MAX_SESSIONS; index += 1) sessions.delete(oldest[index][0]);
    }
  }

  function corsHeaders(request) {
    const origin = readProxyValue(request.headers, "origin");
    if (origin === allowedOrigin) {
      return { "access-control-allow-origin": allowedOrigin, "vary": "Origin" };
    }
    return {};
  }

  function rejectCors(request, response) {
    const origin = readProxyValue(request.headers, "origin");
    if (origin && origin !== allowedOrigin) {
      respond(response, 403, { error: "origin_not_allowed" });
      return true;
    }
    return false;
  }

  function getProxyMetadata(request) {
    const forwarded = readProxyValue(request.headers, "x-forwarded-for");
    const ip = normalizeIp(readProxyValue(request.headers, "cf-connecting-ip"))
      ?? normalizeIp(readProxyValue(request.headers, "x-real-ip"))
      ?? normalizeIp(forwarded);
    const country = cleanHeaderValue(
      readProxyValue(request.headers, "cf-ipcountry")
        ?? readProxyValue(request.headers, "x-country")
        ?? readProxyValue(request.headers, "x-vercel-ip-country"),
      8,
    ).toUpperCase();
    const asn = cleanHeaderValue(
      readProxyValue(request.headers, "cf-asn")
        ?? readProxyValue(request.headers, "x-asn"),
      32,
    ).replace(/^AS/iu, "");
    return { ip, country: country || null, asn: asn || null };
  }

  function buildClusterId(fingerprint, network, asn) {
    return createHmac("sha256", signedTokenSecret)
      .update(`${fingerprint}:${network}:${asn || "unknown"}`)
      .digest("hex")
      .slice(0, 32);
  }

  function signAnswer(sessionToken, answer) {
    return createHmac("sha256", signedTokenSecret)
      .update(`${sessionToken}:${answer}`)
      .digest("hex");
  }

  async function readJson(request, response) {
    const contentType = readProxyValue(request.headers, "content-type")?.split(";")[0].trim().toLowerCase();
    if (contentType !== "application/json") {
      respond(response, 415, { error: "content_type_must_be_json" });
      return null;
    }
    try {
      const raw = await readBody(request);
      return JSON.parse(raw);
    } catch (error) {
      if (error.message === "Request body too large") {
        respond(response, 413, { error: "request_too_large" });
      } else {
        respond(response, 400, { error: "invalid_json" });
      }
      return null;
    }
  }

  return async function handleAntiFraudRequest(request, response) {
    const pathname = request.url?.split("?", 1)[0];
    if (!["/ping", "/api/v1/antifraud/session", "/api/v1/antifraud/verify"].includes(pathname)) {
      return false;
    }

    const cors = corsHeaders(request);
    if (pathname === "/ping") {
      if (request.method !== "GET") {
        respond(response, 405, { error: "method_not_allowed", status: "warming" }, { ...cors, allow: "GET" });
        return true;
      }
      respond(response, 200, { status: "ok", warmedAt: new Date(now()).toISOString() }, cors);
      return true;
    }

    if (rejectCors(request, response)) return true;

    if (request.method === "OPTIONS") {
      if (readProxyValue(request.headers, "origin") !== allowedOrigin) {
        respond(response, 403, { error: "origin_not_allowed" });
        return true;
      }
      response.writeHead(204, {
        ...cors,
        "access-control-allow-methods": "POST, OPTIONS",
        "access-control-allow-headers": "Content-Type, Idempotency-Key",
        "access-control-max-age": "600",
      });
      response.end();
      return true;
    }

    prune();
    if (pathname === "/api/v1/antifraud/session") {
      if (request.method !== "POST") {
        respond(response, 405, { error: "method_not_allowed" }, { ...cors, allow: "POST" });
        return true;
      }
      const payload = await readJson(request, response);
      if (!payload) return true;
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        respond(response, 400, { error: "invalid_request" }, cors);
        return true;
      }
      const idempotencyKey = readProxyValue(request.headers, "idempotency-key");
      if (idempotencyKey && !/^[A-Za-z0-9._:-]{1,128}$/u.test(idempotencyKey)) {
        respond(response, 400, { error: "invalid_idempotency_key" }, cors);
        return true;
      }

      const purpose = payload.purpose === "appeal" ? "appeal" : "check";
      const token = randomUUID();
      const sessionExpiresAt = now() + SESSION_TTL_MS;
      let challenge;
      if (turnstileSiteKey) {
        challenge = { kind: "turnstile", siteKey: turnstileSiteKey };
      } else {
        const left = 2 + Math.floor(Math.random() * 8);
        const right = 1 + Math.floor(Math.random() * 7);
        const answer = String(left + right);
        const signature = signAnswer(token, answer);
        challenge = {
          kind: "arithmetic",
          question: `${left} + ${right} = ?`,
          signature,
        };
      }
      sessions.set(token, {
        purpose,
        createdAt: now(),
        expiresAt: sessionExpiresAt,
        verified: false,
        idempotencyKey,
        challengeSignature: challenge.signature,
      });

      respond(response, 201, {
        sessionToken: token,
        expiresAt: new Date(sessionExpiresAt).toISOString(),
        challenge,
      }, cors);
      return true;
    }

    if (pathname === "/api/v1/antifraud/verify") {
      if (request.method !== "POST") {
        respond(response, 405, { error: "method_not_allowed" }, { ...cors, allow: "POST" });
        return true;
      }
      const payload = await readJson(request, response);
      if (!payload) return true;
      const sessionToken = payload.sessionToken;
      if (!validText(sessionToken ?? "", 64) || !sessions.has(sessionToken)) {
        respond(response, 400, { error: "invalid_or_expired_session" }, cors);
        return true;
      }
      const idempotencyKey = readProxyValue(request.headers, "idempotency-key");
      if (idempotencyKey && !/^[A-Za-z0-9._:-]{1,128}$/u.test(idempotencyKey)) {
        respond(response, 400, { error: "invalid_idempotency_key" }, cors);
        return true;
      }
      const session = sessions.get(sessionToken);

      if (session.verified) {
        respond(response, 200, session.verification, { ...cors, "x-idempotent-replay": "true" });
        return true;
      }

      let captchaPassed = false;
      try {
        if (turnstileSecret) {
          const metadata = getProxyMetadata(request);
          captchaPassed = await verifyTurnstile(turnstileSecret, payload.captchaToken, metadata.ip, fetchImpl);
        } else {
          const answerSignature = signAnswer(sessionToken, String(payload.answer ?? "").trim());
          captchaPassed =
            typeof payload.answerSignature === "string" &&
            sameSecret(payload.answerSignature, session.challengeSignature) &&
            sameSecret(answerSignature, session.challengeSignature);
        }
      } catch {
        respond(response, 502, { error: "captcha_provider_unavailable" }, cors);
        return true;
      }
      if (!captchaPassed) {
        respond(response, 403, { error: "captcha_failed" }, cors);
        return true;
      }

      const telemetry = payload.telemetry;
      if (!telemetry || typeof telemetry !== "object" || Array.isArray(telemetry)) {
        respond(response, 400, { error: "invalid_telemetry" }, cors);
        return true;
      }
      const fingerprintInput = [
        validText(telemetry.userAgent ?? "", 512) ? telemetry.userAgent : "",
        validText(telemetry.language ?? "", 64) ? telemetry.language : "",
        validText(telemetry.timezone ?? "", 128) ? telemetry.timezone : "",
        String(telemetry.screen?.width ?? ""),
        String(telemetry.screen?.height ?? ""),
        validText(telemetry.canvasHash ?? "", 128) ? telemetry.canvasHash : "",
        validText(telemetry.webglHash ?? "", 128) ? telemetry.webglHash : "",
      ].join("|");
      const fingerprint = createHash("sha256").update(fingerprintInput).digest("hex");
      const metadata = getProxyMetadata(request);
      const network = networkPrefix(metadata.ip);
      const clusterId = buildClusterId(fingerprint, network, metadata.asn);
      const cluster = clusterCounts.get(clusterId);
      const repeatedCluster = Boolean(cluster && cluster.expiresAt > now());
      clusterCounts.set(clusterId, { expiresAt: now() + VERIFIED_TTL_MS });

      let score = 0;
      if (!telemetry.canvasHash || !telemetry.webglHash) score += 15;
      if (!telemetry.userAgent || !telemetry.language || !telemetry.timezone) score += 10;
      if (!metadata.country) score += 5;
      if (repeatedCluster) score += 20;
      if (session.purpose === "appeal") score = Math.max(0, score - 10);

      const approved = score < 50;
      const verification = {
        status: approved ? "approved" : "review",
        score,
        clusterId,
        expiresAt: new Date(now() + VERIFIED_TTL_MS).toISOString(),
        appealAvailable: !approved,
      };
      session.verified = true;
      session.expiresAt = now() + VERIFIED_TTL_MS;
      session.verification = verification;

      respond(response, 200, verification, cors);
      return true;
    }

    return false;
  };
}
