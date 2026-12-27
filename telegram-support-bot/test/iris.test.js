import test from "node:test";
import assert from "node:assert/strict";
import { createIrisService } from "../src/iris.js";

test("Iris spam lookup uses the configured bot connection and validates flags", async () => {
  let requestedUrl;
  const service = createIrisService(
    { irisBotId: "123456", irisApiToken: "test-token" },
    async (url, options) => {
      requestedUrl = new URL(url);
      assert.equal(options.method, "GET");
      assert.equal(options.redirect, "error");
      return Response.json({
        result: { is_spam: true, is_scam: false, is_ignore: false },
      });
    },
  );

  assert.deepEqual(await service.checkSpam(987654), {
    is_spam: true,
    is_scam: false,
    is_ignore: false,
  });
  assert.equal(requestedUrl.hostname, "iris-tg.ru");
  assert.equal(requestedUrl.pathname, "/api/123456_test-token/v0.5/user_info/spam");
  assert.equal(requestedUrl.searchParams.get("user_id"), "987654");
});

test("Iris errors do not reveal the connection token", async () => {
  const service = createIrisService(
    { irisBotId: "123456", irisApiToken: "secret-value" },
    async () => new Response(null, { status: 403 }),
  );

  await assert.rejects(service.checkSpam(987654), (error) => {
    assert.match(error.message, /status 403/);
    assert.doesNotMatch(error.message, /secret-value/);
    return true;
  });
});

test("Iris lookup reports when Connect is not configured", async () => {
  const service = createIrisService({});
  assert.equal(service.configured, false);
  await assert.rejects(service.checkSpam(123), /not configured/);
});
