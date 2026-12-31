import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { createAiService } from "./ai.js";
import { createUpdateHandler, getCommandMenus } from "./bot.js";
import { loadConfig } from "./config.js";
import { createIntegrationApi } from "./integration-api.js";
import { SUPPORTED_LANGUAGES } from "./i18n.js";
import { createIrisService } from "./iris.js";
import { createTelegramClient } from "./telegram.js";
import { createStateStore } from "./state.js";
import { handleRulesPage } from "./rules-page.js";
import { createPublicStatsTracker, handleStatsRequest } from "./stats-page.js";
import { createAntiFraudApi } from "./antifraud-api.js";

const MAX_BODY_BYTES = 1_000_000;

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("Request body too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function validWebhookSecret(actual, expected) {
  if (!expected) return false;
  if (typeof actual !== "string") return false;
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}

async function runPolling(telegram, handleUpdate, stopSignal) {
  await telegram.deleteWebhook();
  let offset = 0;
  while (!stopSignal.stopped) {
    try {
      const updates = await telegram.getUpdates(offset);
      for (const update of updates) {
        if (stopSignal.stopped) break;
        await handleUpdate(update);
        offset = Math.max(offset, Number(update.update_id) + 1);
      }
    } catch (error) {
      console.error("Polling update failed:", error.message);
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}

async function main() {
  const config = loadConfig();
  const telegram = createTelegramClient(config.botToken);
  const state = createStateStore(config.statePath);
  const ai = createAiService({ ...config, stateStore: state });
  const iris = createIrisService(config);
  const handleIntegrationRequest = createIntegrationApi({
    token: config.integrationApiToken,
    adminIds: config.adminIds,
    telegram,
    readBody,
    stateStore: state,
  });
  const handleAntiFraudRequest = createAntiFraudApi({
    allowedOrigin: config.antifraudPagesOrigin,
    clusterSalt: config.antifraudClusterSalt,
    turnstileSiteKey: config.turnstileSiteKey,
    turnstileSecret: config.turnstileSecret,
    readBody,
  });
  const bot = await telegram.getMe();
  const commandMenus = getCommandMenus(config, "en");
  await telegram.setMyCommands(commandMenus.private, { type: "all_private_chats" });
  await telegram.setMyCommands(commandMenus.publicGroup, { type: "all_group_chats" });
  await telegram.setMyCommands(commandMenus.group, {
    type: "chat",
    chat_id: Number(config.moderationChatId),
  });
  for (const locale of SUPPORTED_LANGUAGES) {
    const localizedMenus = getCommandMenus(config, locale);
    await telegram.setMyCommands(localizedMenus.private, { type: "all_private_chats" }, locale);
    await telegram.setMyCommands(
      localizedMenus.publicGroup,
      { type: "all_group_chats" },
      locale,
    );
    await telegram.setMyCommands(
      localizedMenus.group,
      { type: "chat", chat_id: Number(config.moderationChatId) },
      locale,
    );
  }
  const handleUpdate = createUpdateHandler(
    telegram,
    ai,
    { ...config, botUserId: bot.id, botUsername: bot.username, stateStore: state },
    iris,
  );
  const statsTracker = createPublicStatsTracker();
  const handleTrackedUpdate = async (update) => {
    await handleUpdate(update);
    statsTracker.record(update);
  };

  const server = createServer(async (request, response) => {
    if (handleRulesPage(request, response)) return;
    if (handleStatsRequest(request, response, statsTracker.snapshot())) return;

    if (request.method === "GET" && request.url === "/health") {
      response.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return;
    }

    if (await handleAntiFraudRequest(request, response)) return;
    if (await handleIntegrationRequest(request, response)) return;

    if (request.method !== "POST" || request.url !== "/telegram/webhook") {
      response.writeHead(404).end();
      return;
    }
    if (!validWebhookSecret(request.headers["x-telegram-bot-api-secret-token"], config.webhookSecret)) {
      response.writeHead(401).end();
      return;
    }

    try {
      const update = JSON.parse(await readBody(request));
      await handleTrackedUpdate(update);
      response.writeHead(200).end("ok");
    } catch (error) {
      console.error("Webhook update failed:", error.message);
      if (!response.headersSent) response.writeHead(500).end("update failed");
    }
  });

  const stopSignal = { stopped: false };
  server.listen(config.port, "0.0.0.0", async () => {
    try {
      if (config.webhookUrl) {
        await telegram.setWebhook(config.webhookUrl, config.webhookSecret);
        console.log(`${config.botName} (${bot.id}) listening with webhook on port ${config.port}`);
      } else {
        console.log(`${config.botName} (${bot.id}) listening with polling on port ${config.port}`);
        runPolling(telegram, handleTrackedUpdate, stopSignal).catch((error) => {
          console.error("Polling stopped:", error.message);
          stopSignal.stopped = true;
        });
      }
    } catch (error) {
      console.error("Telegram connection failed:", error.message);
      server.close(() => process.exitCode = 1);
    }
  });

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      stopSignal.stopped = true;
      server.close(() => process.exit(0));
    });
  }
}

main().catch((error) => {
  console.error("Startup failed:", error.message);
  process.exitCode = 1;
});
