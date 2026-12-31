import assert from "node:assert/strict";
import test from "node:test";
import { createAntiFraudApi } from "../src/antifraud-api.js";

function createResponse() {
  return {
    status: null,
    headers: {},
    body: null,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
      return this;
    },
    end(body) {
      this.body = body;
    },
  };
}

test("anti-fraud API creates an arithmetic challenge and returns the same verification on replay", async () => {
  const api = createAntiFraudApi({
    allowedOrigin: "https://example.github.io",
    clusterSalt: "12345678901234567890123456789012",
    readBody: async (request) => request.body,
  });
  const sessionResponse = createResponse();
  await api({
    url: "/api/v1/antifraud/session",
    method: "POST",
    headers: {
      origin: "https://example.github.io",
      "content-type": "application/json",
    },
    body: JSON.stringify({ purpose: "check" }),
  }, sessionResponse);

  assert.equal(sessionResponse.status, 201);
  assert.equal(sessionResponse.headers["access-control-allow-origin"], "https://example.github.io");
  const session = JSON.parse(sessionResponse.body);
  assert.equal(session.challenge.kind, "arithmetic");
  const numbers = session.challenge.question.match(/\d+/gu).map(Number);

  const verifyPayload = {
    sessionToken: session.sessionToken,
    answer: String(numbers[0] + numbers[1]),
    answerSignature: session.challenge.signature,
    telemetry: {
      userAgent: "Test UA",
      language: "ru",
      timezone: "Europe/Moscow",
      screen: { width: 1280, height: 720 },
      canvasHash: "canvas",
      webglHash: "webgl",
    },
  };
  const firstResponse = createResponse();
  await api({
    url: "/api/v1/antifraud/verify",
    method: "POST",
    headers: {
      origin: "https://example.github.io",
      "content-type": "application/json",
      "x-forwarded-for": "203.0.113.10",
      "cf-ipcountry": "RU",
      "cf-asn": "AS12345",
    },
    body: JSON.stringify(verifyPayload),
  }, firstResponse);
  assert.equal(firstResponse.status, 200);
  const firstResult = JSON.parse(firstResponse.body);
  assert.equal(firstResult.status, "approved");

  const replayResponse = createResponse();
  await api({
    url: "/api/v1/antifraud/verify",
    method: "POST",
    headers: {
      origin: "https://example.github.io",
      "content-type": "application/json",
    },
    body: JSON.stringify(verifyPayload),
  }, replayResponse);
  assert.equal(replayResponse.status, 200);
  assert.equal(replayResponse.headers["x-idempotent-replay"], "true");
  assert.deepEqual(JSON.parse(replayResponse.body), firstResult);
});

test("anti-fraud API rejects wrong captcha and foreign origin", async () => {
  const api = createAntiFraudApi({
    allowedOrigin: "https://example.github.io",
    clusterSalt: "12345678901234567890123456789012",
    readBody: async (request) => request.body,
  });
  const sessionResponse = createResponse();
  await api({
    url: "/api/v1/antifraud/session",
    method: "POST",
    headers: { origin: "https://attacker.example", "content-type": "application/json" },
    body: JSON.stringify({}),
  }, sessionResponse);
  assert.equal(sessionResponse.status, 403);

  const sessionResponse2 = createResponse();
  await api({
    url: "/api/v1/antifraud/session",
    method: "POST",
    headers: { origin: "https://example.github.io", "content-type": "application/json" },
    body: JSON.stringify({}),
  }, sessionResponse2);
  const session = JSON.parse(sessionResponse2.body);
  const verifyResponse = createResponse();
  await api({
    url: "/api/v1/antifraud/verify",
    method: "POST",
    headers: { origin: "https://example.github.io", "content-type": "application/json" },
    body: JSON.stringify({
      sessionToken: session.sessionToken,
      answer: "999",
      answerSignature: session.challenge.signature,
      telemetry: {},
    }),
  }, verifyResponse);
  assert.equal(verifyResponse.status, 403);
  assert.deepEqual(JSON.parse(verifyResponse.body), { error: "captcha_failed" });
});
