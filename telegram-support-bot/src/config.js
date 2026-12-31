import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const RESERVED_COMMANDS = new Set([
  "admin",
  "ask",
  "ban",
  "budget",
  "bowling",
  "basketball",
  "clear",
  "dashboard",
  "darts",
  "dice",
  "tickets",
  "commands",
  "delete",
  "games",
  "football",
  "help",
  "hf",
  "irischeck",
  "menu",
  "modhelp",
  "modpanel",
  "mute",
  "panel",
  "party",
  "privacy",
  "quiz",
  "report",
  "roulette",
  "rps",
  "start",
  "sources",
  "stats",
  "status",
  "unban",
  "user",
  "warn",
  "warnings",
  "unwarn",
]);
const DEFAULT_SETTINGS_PATH = fileURLToPath(new URL("../settings.json", import.meta.url));

export function validateSettings(settings) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("settings.json must contain a JSON object");
  }

  const welcomeText = settings.welcomeText;
  if (welcomeText != null && (typeof welcomeText !== "string" || !welcomeText.trim() || welcomeText.length > 1000)) {
    throw new Error("settings.welcomeText must be a non-empty string up to 1000 characters");
  }

  const sourceLabels = settings.menuLabels ?? {};
  const menuLabels = {};
  for (const key of ["ask", "report", "iris"]) {
    const label = sourceLabels[key];
    if (label === undefined) continue;
    if (typeof label !== "string" || !label.trim() || label.length > 64) {
      throw new Error(`settings.menuLabels.${key} must be a non-empty string up to 64 characters`);
    }
    menuLabels[key] = label.trim();
  }

  if (settings.customCommands !== undefined && !Array.isArray(settings.customCommands)) {
    throw new Error("settings.customCommands must be an array");
  }
  if ((settings.customCommands ?? []).length > 50) {
    throw new Error("settings.customCommands may contain at most 50 commands");
  }
  const seen = new Set();
  const customCommands = (settings.customCommands ?? []).map((command, index) => {
    if (!command || typeof command !== "object" || Array.isArray(command)) {
      throw new Error(`settings.customCommands[${index}] must be an object`);
    }
    const { name, description, response } = command;
    if (typeof name !== "string" || !/^[a-z][a-z0-9_]{0,31}$/.test(name)) {
      throw new Error(`settings.customCommands[${index}].name must be a lowercase command name`);
    }
    if (RESERVED_COMMANDS.has(name) || seen.has(name)) {
      throw new Error(`Custom command name is reserved or duplicated: ${name}`);
    }
    if (typeof description !== "string" || !description.trim() || description.length > 64) {
      throw new Error(`settings.customCommands[${index}].description must be 1-64 characters`);
    }
    if (typeof response !== "string" || !response.trim() || response.length > 3500) {
      throw new Error(`settings.customCommands[${index}].response must be 1-3500 characters`);
    }
    if (
      command.buttonLabel !== undefined &&
      (typeof command.buttonLabel !== "string" || !command.buttonLabel.trim() || command.buttonLabel.length > 32)
    ) {
      throw new Error(`settings.customCommands[${index}].buttonLabel must be 1-32 characters`);
    }
    seen.add(name);
    return {
      name,
      description: description.trim(),
      response: response.trim(),
      ...(command.buttonLabel ? { buttonLabel: command.buttonLabel.trim() } : {}),
    };
  });
  if (customCommands.filter((command) => command.buttonLabel).length > 8) {
    throw new Error("settings.customCommands may bind at most 8 menu buttons");
  }

  return {
    welcomeText: welcomeText?.trim() ?? null,
    menuLabels,
    customCommands,
  };
}

function loadSettings() {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(DEFAULT_SETTINGS_PATH, "utf8"));
  } catch (error) {
    throw new Error(`Could not load settings.json: ${error.message}`);
  }
  return validateSettings(parsed);
}

function required(env, name) {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function booleanSetting(env, name, defaultValue = false) {
  const value = (env[name] ?? String(defaultValue)).trim().toLowerCase();
  if (value !== "true" && value !== "false") {
    throw new Error(`${name} must be true or false`);
  }
  return value === "true";
}

function parseAdminIds(value) {
  const ids = value
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

  if (!ids.length || ids.some((id) => !/^\d+$/.test(id))) {
    throw new Error("ADMIN_IDS must be a comma-separated list of numeric Telegram user IDs");
  }

  return new Set(ids);
}

function optionalHttpsUrl(value, name) {
  if (!value?.trim()) return null;

  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(`${name} must be a valid HTTPS URL`);
  }

  if (url.protocol !== "https:") {
    throw new Error(`${name} must use HTTPS`);
  }
  return url.toString().replace(/\/$/, "");
}

export function loadConfig(env = process.env, settings = loadSettings()) {
  const validatedSettings = validateSettings(settings);
  const port = Number(env.PORT ?? "8080");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }

  const renderUrl = optionalHttpsUrl(env.RENDER_EXTERNAL_URL, "RENDER_EXTERNAL_URL");
  const explicitWebhookUrl = optionalHttpsUrl(env.WEBHOOK_URL, "WEBHOOK_URL");
  const webhookUrl = explicitWebhookUrl ?? (renderUrl ? `${renderUrl}/telegram/webhook` : null);
  if (explicitWebhookUrl && !explicitWebhookUrl.endsWith("/telegram/webhook")) {
    throw new Error("WEBHOOK_URL must end in /telegram/webhook");
  }
  const publicBaseUrl = renderUrl ?? (webhookUrl ? new URL(webhookUrl).origin : null);

  const webhookSecret =
    env.WEBHOOK_SECRET?.trim() ||
    (webhookUrl
      ? createHash("sha256").update(required(env, "BOT_TOKEN")).digest("hex").slice(0, 40)
      : null);
  if (webhookSecret && !/^[A-Za-z0-9_-]{1,256}$/.test(webhookSecret)) {
    throw new Error("WEBHOOK_SECRET must be 1-256 characters: letters, digits, _ or -");
  }

  const irisBotUrl = optionalHttpsUrl(env.IRIS_BOT_URL, "IRIS_BOT_URL");
  if (irisBotUrl && new URL(irisBotUrl).hostname !== "t.me") {
    throw new Error("IRIS_BOT_URL must point to t.me");
  }
  const integrationApiToken = env.INTEGRATION_API_TOKEN?.trim() || null;
  if (integrationApiToken && !/^[A-Za-z0-9_-]{32,256}$/.test(integrationApiToken)) {
    throw new Error("INTEGRATION_API_TOKEN must be 32-256 URL-safe characters");
  }
  let antifraudPagesOrigin = env.ANTIFRAUD_PAGES_ORIGIN?.trim()
    || "https://davidoksenenko832-sys.github.io";
  try {
    const originUrl = new URL(antifraudPagesOrigin);
    if (originUrl.protocol !== "https:" || originUrl.pathname !== "/") {
      throw new Error("invalid");
    }
    antifraudPagesOrigin = originUrl.origin;
  } catch {
    throw new Error("ANTIFRAUD_PAGES_ORIGIN must be an HTTPS origin");
  }
  const clusterSalt = env.ANTIFRAUD_CLUSTER_SALT?.trim() || null;
  if (clusterSalt && !/^[A-Za-z0-9_-]{32,256}$/.test(clusterSalt)) {
    throw new Error("ANTIFRAUD_CLUSTER_SALT must be 32-256 URL-safe characters");
  }
  const turnstileSiteKey = env.TURNSTILE_SITE_KEY?.trim() || null;
  const turnstileSecret = env.TURNSTILE_SECRET?.trim() || null;
  if (Boolean(turnstileSiteKey) !== Boolean(turnstileSecret)) {
    throw new Error("Set both TURNSTILE_SITE_KEY and TURNSTILE_SECRET");
  }

  const hfSpaceApiUrl = optionalHttpsUrl(env.HF_SPACE_API_URL, "HF_SPACE_API_URL");
  const geminiApiKey = env.GEMINI_API_KEY?.trim() || null;
  const configuredGeminiModel = env.GEMINI_MODEL?.trim();
  const geminiModel =
    !configuredGeminiModel || configuredGeminiModel === "gemini-2.5-flash"
      ? "gemini-3.5-flash-lite"
      : configuredGeminiModel;
  const freeMode = (env.FREE_MODE ?? "true").trim().toLowerCase() !== "false";
  const geminiDailyCap = Number(env.GEMINI_DAILY_CAP ?? "100");
  if (!Number.isSafeInteger(geminiDailyCap) || geminiDailyCap < 0) {
    throw new Error("GEMINI_DAILY_CAP must be a non-negative integer");
  }
  const captchaEnabled = booleanSetting(env, "CAPTCHA_ENABLED");
  const captchaTtlSeconds = Number(env.CAPTCHA_TTL_SECONDS ?? "300");
  if (!Number.isSafeInteger(captchaTtlSeconds) || captchaTtlSeconds < 30 || captchaTtlSeconds > 3600) {
    throw new Error("CAPTCHA_TTL_SECONDS must be between 30 and 3600");
  }
  const welcomeEnabled = booleanSetting(env, "WELCOME_ENABLED");
  const floodProtectionEnabled = booleanSetting(env, "FLOOD_PROTECTION_ENABLED");
  const duplicateDetectionEnabled = booleanSetting(env, "DUPLICATE_DETECTION_ENABLED");
  const antiFraudEnabled = booleanSetting(env, "ANTI_FRAUD_ENABLED");
  const autoMuteEnabled = booleanSetting(env, "AUTO_MUTE_ENABLED");
  const autoBanEnabled = booleanSetting(env, "AUTO_BAN_ENABLED");
  const autoBanStrikes = Number(env.AUTO_BAN_STRIKES ?? "3");
  if (!Number.isSafeInteger(autoBanStrikes) || autoBanStrikes < 2 || autoBanStrikes > 10) {
    throw new Error("AUTO_BAN_STRIKES must be an integer between 2 and 10");
  }
  const autoBanDurationMinutes = Number(env.AUTO_BAN_DURATION_MINUTES ?? "1440");
  if (
    !Number.isSafeInteger(autoBanDurationMinutes) ||
    autoBanDurationMinutes < 1 ||
    autoBanDurationMinutes > 10080
  ) {
    throw new Error("AUTO_BAN_DURATION_MINUTES must be between 1 and 10080");
  }
  if (!geminiApiKey && !hfSpaceApiUrl) {
    throw new Error("Configure GEMINI_API_KEY or HF_SPACE_API_URL to enable AI support");
  }
  const irisBotId = env.IRIS_BOT_ID?.trim() || null;
  const irisApiToken = env.IRIS_API_TOKEN?.trim() || null;
  if (Boolean(irisBotId) !== Boolean(irisApiToken)) {
    throw new Error("Set both IRIS_BOT_ID and IRIS_API_TOKEN to enable Iris Connect");
  }
  if (irisBotId && !/^\d+$/.test(irisBotId)) {
    throw new Error("IRIS_BOT_ID must be a numeric bot ID");
  }
  const moderationChatId = required(env, "MODERATION_CHAT_ID");
  if (!/^-\d+$/.test(moderationChatId) || !Number.isSafeInteger(Number(moderationChatId))) {
    throw new Error("MODERATION_CHAT_ID must be a negative numeric Telegram group ID");
  }

  return {
    adminIds: parseAdminIds(required(env, "ADMIN_IDS")),
    botName: env.BOT_NAME?.trim() || "Помощник ЖК",
    botToken: required(env, "BOT_TOKEN"),
    geminiApiKey,
    geminiDailyCap,
    captchaEnabled,
    captchaTtlSeconds,
    welcomeEnabled,
    floodProtectionEnabled,
    duplicateDetectionEnabled,
    antiFraudEnabled,
    autoMuteEnabled,
    autoBanEnabled,
    autoBanStrikes,
    autoBanDurationMinutes,
    freeMode,
    geminiModel,
    hfSpaceApiUrl,
    hfToken: env.HF_TOKEN?.trim() || null,
    irisBotUrl,
    irisBotId,
    irisApiToken,
    integrationApiToken,
    antifraudPagesOrigin,
    antifraudClusterSalt: clusterSalt,
    turnstileSiteKey,
    turnstileSecret,
    customCommands: validatedSettings.customCommands,
    menuLabels: validatedSettings.menuLabels,
    moderationChatId,
    port,
    renderUrl,
    rulesPageUrl: publicBaseUrl ? `${publicBaseUrl}/rules` : null,
    statsPageUrl: publicBaseUrl ? `${publicBaseUrl}/stats` : null,
    statePath: env.STATE_PATH?.trim() || "state.json",
    webhookSecret,
    webhookUrl,
    welcomeText: env.WELCOME_TEXT?.trim() || validatedSettings.welcomeText,
  };
}

export { parseAdminIds, optionalHttpsUrl };
