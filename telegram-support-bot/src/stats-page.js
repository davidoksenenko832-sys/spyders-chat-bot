import { readFileSync } from "node:fs";

const STATS_PAGE = readFileSync(new URL("../public/stats.html", import.meta.url), "utf8");

export function createPublicStatsTracker() {
  const activity = { updates: 0, messages: 0, callbacks: 0 };
  return {
    record(update) {
      activity.updates += 1;
      if (update?.message) activity.messages += 1;
      if (update?.callback_query) activity.callbacks += 1;
    },
    snapshot() {
      return { ...activity };
    },
  };
}

export function getPublicStats(
  now = Date.now(),
  activity = { updates: 0, messages: 0, callbacks: 0 },
) {
  const memory = process.memoryUsage();
  const uptimeSeconds = Math.floor(process.uptime());
  return {
    status: "ok",
    uptimeSeconds,
    startedAt: now - uptimeSeconds * 1000,
    activity,
    memory: {
      rssBytes: memory.rss,
      heapUsedBytes: memory.heapUsed,
      heapTotalBytes: memory.heapTotal,
    },
    nodeVersion: process.version,
    sampledAt: now,
  };
}

export function handleStatsRequest(request, response, activity) {
  const pathname = request.url?.split("?", 1)[0];
  if (request.method !== "GET") return false;

  if (pathname === "/stats") {
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    response.end(STATS_PAGE);
    return true;
  }

  if (pathname === "/api/stats") {
    response.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff",
    });
    response.end(JSON.stringify(getPublicStats(Date.now(), activity)));
    return true;
  }

  return false;
}

export { STATS_PAGE };
