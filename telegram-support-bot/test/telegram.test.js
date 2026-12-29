import test from "node:test";
import assert from "node:assert/strict";
import { createTelegramClient } from "../src/telegram.js";

test("Telegram command registration passes a locale-specific language code", async () => {
  const originalFetch = globalThis.fetch;
  let requestBody;
  globalThis.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return new Response(JSON.stringify({ ok: true, result: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const telegram = createTelegramClient("test-token");
    await telegram.setMyCommands(
      [{ command: "start", description: "Hola" }],
      { type: "default" },
      "es",
    );
    assert.equal(requestBody.language_code, "es");
    assert.deepEqual(requestBody.scope, { type: "default" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram network errors include the transport code without exposing the bot token", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    const cause = new Error("temporary DNS failure");
    cause.code = "EAI_AGAIN";
    throw new TypeError("fetch failed", { cause });
  };

  try {
    const telegram = createTelegramClient("sensitive-test-token");
    await assert.rejects(telegram.getMe(), {
      message: "Telegram getMe network request failed (EAI_AGAIN)",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram dice requests select the requested animated emoji", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), body: JSON.parse(options.body) };
    return new Response(JSON.stringify({ ok: true, result: { dice: { emoji: "🎯", value: 4 } } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const telegram = createTelegramClient("test-token");
    const result = await telegram.sendDice(-100123, "🎯");
    assert.match(request.url, /sendDice$/);
    assert.deepEqual(request.body, { chat_id: -100123, emoji: "🎯" });
    assert.equal(result.dice.value, 4);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram polls and pinned messages use the native Bot API", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), body: JSON.parse(options.body) });
    return new Response(JSON.stringify({ ok: true, result: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const telegram = createTelegramClient("test-token");
    await telegram.sendPoll(-100123, "Когда собраться?", ["Сегодня", "Завтра"]);
    await telegram.pinChatMessage(-100123, 700);
    await telegram.unpinChatMessage(-100123, 700);

    assert.equal(calls[0].url.endsWith("/sendPoll"), true);
    assert.deepEqual(calls[0].body.options, ["Сегодня", "Завтра"]);
    assert.equal(calls[1].url.endsWith("/pinChatMessage"), true);
    assert.equal(calls[1].body.message_id, 700);
    assert.equal(calls[2].url.endsWith("/unpinChatMessage"), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram polling requests updates and can delete a webhook", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), body: JSON.parse(options.body) });
    return new Response(
      JSON.stringify({ ok: true, result: String(url).endsWith("/getUpdates") ? [] : true }),
      { status: 200, headers: { "content-type": "application/json" },
    });
  };

  try {
    const telegram = createTelegramClient("test-token");
    assert.deepEqual(await telegram.getUpdates(42), []);
    await telegram.deleteWebhook();
    assert.match(calls[0].url, /getUpdates$/);
    assert.equal(calls[0].body.offset, 42);
    assert.match(calls[1].url, /deleteWebhook$/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram ban requests support temporary bans without changing permanent bans", async () => {
  const originalFetch = globalThis.fetch;
  const payloads = [];
  globalThis.fetch = async (_url, options) => {
    payloads.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ ok: true, result: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const telegram = createTelegramClient("test-token");
    await telegram.banChatMember(-100123, 333, 1_800_000_000);
    await telegram.banChatMember(-100123, 444);
    assert.equal(payloads[0].until_date, 1_800_000_000);
    assert.equal(Object.hasOwn(payloads[1], "until_date"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
