import test from "node:test";
import assert from "node:assert/strict";
import { createIntegrationApi } from "../src/integration-api.js";

const TOKEN = "a".repeat(64);

function createResponse() {
  return {
    headers: {},
    status: null,
    body: null,
    writeHead(status, headers = {}) {
      this.status = status;
      this.headers = headers;
      return this;
    },
    end(body) {
      this.body = body;
    },
  };
}

function createRequest(overrides = {}) {
  return {
    url: "/api/v1/support-requests",
    method: "POST",
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ text: "The front door is not working." }),
    ...overrides,
  };
}

test("integration API forwards authenticated support requests to admins", async () => {
  const sent = [];
  const api = createIntegrationApi({
    token: TOKEN,
    adminIds: new Set(["100", "200"]),
    telegram: {
      sendMessage: async (chatId, text) => sent.push({ chatId, text }),
    },
    readBody: async (request) => request.body,
  });
  const response = createResponse();

  assert.equal(await api(createRequest(), response), true);
  assert.equal(response.status, 202);
  assert.equal(JSON.parse(response.body).status, "accepted");
  assert.equal(sent.length, 2);
  assert.match(sent[0].text, /Ticket: [A-F0-9]{8}/);
  assert.match(sent[0].text, /The front door is not working\./);
  assert.doesNotMatch(response.body, /front door/);
});

test("integration API deduplicates concurrent retries and rejects key reuse with a different body", async () => {
  let deliveries = 0;
  let releaseDelivery;
  let markDeliveryStarted;
  const deliveryGate = new Promise((resolve) => {
    releaseDelivery = resolve;
  });
  const deliveryStarted = new Promise((resolve) => {
    markDeliveryStarted = resolve;
  });
  const api = createIntegrationApi({
    token: TOKEN,
    adminIds: new Set(["100"]),
    telegram: {
      sendMessage: async () => {
        deliveries += 1;
        markDeliveryStarted();
        await deliveryGate;
      },
    },
    readBody: async (request) => request.body,
  });
  const headers = {
    authorization: `Bearer ${TOKEN}`,
    "content-type": "application/json",
    "idempotency-key": "portal-case-4821",
  };
  const firstResponse = createResponse();
  const firstRequest = api(createRequest({ headers }), firstResponse);
  await deliveryStarted;

  const duplicateResponse = createResponse();
  const duplicateRequest = api(createRequest({ headers }), duplicateResponse);
  releaseDelivery();
  await Promise.all([firstRequest, duplicateRequest]);

  assert.equal(deliveries, 1);
  assert.equal(firstResponse.status, 202);
  assert.equal(duplicateResponse.status, 202);
  const firstTicket = JSON.parse(firstResponse.body).ticketId;
  assert.equal(JSON.parse(duplicateResponse.body).ticketId, firstTicket);
  assert.equal(JSON.parse(duplicateResponse.body).duplicate, true);

  const conflictResponse = createResponse();
  await api(
    createRequest({
      headers,
      body: JSON.stringify({ text: "A different request." }),
    }),
    conflictResponse,
  );
  assert.equal(conflictResponse.status, 409);
  assert.equal(deliveries, 1);
});

test("integration API is disabled without a token and rejects invalid credentials", async () => {
  const disabled = createIntegrationApi({
    token: null,
    adminIds: new Set(["100"]),
    telegram: { sendMessage: async () => assert.fail("must not send") },
    readBody: async () => assert.fail("must not read the body"),
  });
  const disabledResponse = createResponse();
  await disabled(createRequest(), disabledResponse);
  assert.equal(disabledResponse.status, 404);

  const specificationResponse = createResponse();
  await disabled(
    { url: "/api/v1/openapi.json", method: "GET", headers: {} },
    specificationResponse,
  );
  assert.equal(specificationResponse.status, 200);
  const specification = JSON.parse(specificationResponse.body);
  assert.ok(specification.paths["/api/v1/support-requests"]);
  assert.deepEqual(Object.keys(specification.paths), ["/api/v1/support-requests"]);

  const enabled = createIntegrationApi({
    token: TOKEN,
    adminIds: new Set(["100"]),
    telegram: { sendMessage: async () => assert.fail("must not send") },
    readBody: async () => assert.fail("must not read the body"),
  });
  const unauthorizedResponse = createResponse();
  await enabled(createRequest({ headers: { authorization: "Bearer wrong" } }), unauthorizedResponse);
  assert.equal(unauthorizedResponse.status, 401);
});

test("integration API validates payloads and reports delivery failures", async () => {
  const api = createIntegrationApi({
    token: TOKEN,
    adminIds: new Set(["100"]),
    telegram: { sendMessage: async () => { throw new Error("Telegram unavailable"); } },
    readBody: async (request) => request.body,
  });

  const invalidResponse = createResponse();
  await api(createRequest({ body: JSON.stringify({ text: "ok", chatId: 123 }) }), invalidResponse);
  assert.equal(invalidResponse.status, 400);

  const failedDeliveryResponse = createResponse();
  await api(createRequest(), failedDeliveryResponse);
  assert.equal(failedDeliveryResponse.status, 502);
  assert.deepEqual(JSON.parse(failedDeliveryResponse.body), { error: "support_delivery_failed" });
});

test("integration API limits authenticated requests per process", async () => {
  let deliveries = 0;
  const api = createIntegrationApi({
    token: TOKEN,
    adminIds: new Set(["100"]),
    telegram: { sendMessage: async () => { deliveries += 1; } },
    readBody: async (request) => request.body,
  });

  for (let index = 0; index < 30; index += 1) {
    const response = createResponse();
    await api(createRequest(), response);
    assert.equal(response.status, 202);
  }

  const limitedResponse = createResponse();
  await api(createRequest(), limitedResponse);
  assert.equal(limitedResponse.status, 429);
  assert.equal(limitedResponse.headers["retry-after"], "60");
  assert.equal(deliveries, 30);
});
