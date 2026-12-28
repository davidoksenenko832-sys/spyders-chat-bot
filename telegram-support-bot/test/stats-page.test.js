import test from "node:test";
import assert from "node:assert/strict";
import {
  createPublicStatsTracker,
  getPublicStats,
  handleStatsRequest,
  STATS_PAGE,
} from "../src/stats-page.js";

function request(method, url) {
  let status;
  let headers;
  let body;
  const handled = handleStatsRequest(
    { method, url },
    {
      writeHead: (code, responseHeaders) => {
        status = code;
        headers = responseHeaders;
      },
      end: (content) => {
        body = content;
      },
    },
  );
  return { body, handled, headers, status };
}

test("statistics page route serves the live dashboard without caching", () => {
  const result = request("GET", "/stats");
  assert.equal(result.handled, true);
  assert.equal(result.status, 200);
  assert.equal(result.headers["content-type"], "text/html; charset=utf-8");
  assert.equal(result.headers["cache-control"], "no-store");
  assert.equal(result.body, STATS_PAGE);
});

test("public stats API exposes only process health and memory metrics", () => {
  const result = request("GET", "/api/stats?refresh=1");
  assert.equal(result.handled, true);
  assert.equal(result.status, 200);
  assert.equal(result.headers["content-type"], "application/json; charset=utf-8");
  assert.equal(result.headers["cache-control"], "no-store");
  assert.equal(result.headers["access-control-allow-origin"], "*");
  const stats = JSON.parse(result.body);
  assert.deepEqual(Object.keys(stats), [
    "status",
    "uptimeSeconds",
    "startedAt",
    "activity",
    "memory",
    "nodeVersion",
    "sampledAt",
  ]);
  assert.deepEqual(stats.activity, { updates: 0, messages: 0, callbacks: 0 });
  assert.deepEqual(Object.keys(stats.memory), ["rssBytes", "heapUsedBytes", "heapTotalBytes"]);
  assert.equal(stats.status, "ok");
  assert.equal(typeof stats.nodeVersion, "string");
});

test("public stats timestamp calculation is stable and other routes pass through", () => {
  const now = 1_800_000_000_000;
  const stats = getPublicStats(now);
  assert.equal(stats.sampledAt, now);
  assert.equal(stats.startedAt, now - stats.uptimeSeconds * 1000);
  assert.equal(handleStatsRequest({ method: "POST", url: "/api/stats" }, {}), false);
  assert.equal(handleStatsRequest({ method: "GET", url: "/private" }, {}), false);
});

test("activity tracker counts update types without retaining message data", () => {
  const tracker = createPublicStatsTracker();
  tracker.record({ message: { from: { id: 7 }, text: "private" } });
  tracker.record({ callback_query: { from: { id: 7 }, data: "secret" } });
  tracker.record({});
  assert.deepEqual(tracker.snapshot(), { updates: 3, messages: 1, callbacks: 1 });
  assert.deepEqual(
    getPublicStats(1_800_000_000_000, tracker.snapshot()).activity,
    { updates: 3, messages: 1, callbacks: 1 },
  );
});
