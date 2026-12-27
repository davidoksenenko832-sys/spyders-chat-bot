import test from "node:test";
import assert from "node:assert/strict";
import { createAiService } from "../src/ai.js";

test("AI prompt includes the Telegram user's selected response language", async () => {
  const originalFetch = globalThis.fetch;
  let requestBody;
  globalThis.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: "Hola" }] } }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  try {
    const ai = createAiService({
      geminiApiKey: "test-key",
      geminiModel: "test-model",
    });
    const result = await ai.ask("Hello", "auto", "es");

    assert.equal(result.text, "Hola");
    assert.match(requestBody.contents[0].parts[0].text, /Respond in Spanish\./);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("AI safety classification requires a valid allow/review JSON verdict", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: '{"verdict":"review","reply":"Нужна ручная проверка."}' }] } }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  try {
    const ai = createAiService({
      geminiApiKey: "test-key",
      geminiModel: "test-model",
    });
    const result = await ai.classifyMessage("untrusted test message");
    assert.deepEqual(result, {
      verdict: "review",
      reply: "Нужна ручная проверка.",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("AI safety classification falls back to a configured Hugging Face Space", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({ text: '{"verdict":"allow","reply":"Сообщение выглядит обычным."}' }),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  try {
    const ai = createAiService({
      hfSpaceApiUrl: "https://example.com/gradio_api/call/predict",
    });
    const result = await ai.classifyMessage("hello");
    assert.deepEqual(result, {
      verdict: "allow",
      reply: "Сообщение выглядит обычным.",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("AI safety classification uses Hugging Face when Gemini's daily budget is exhausted", async () => {
  const originalFetch = globalThis.fetch;
  let geminiRequests = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes("generativelanguage.googleapis.com")) {
      geminiRequests += 1;
    }
    return new Response(
      JSON.stringify({ text: '{"verdict":"review","reply":"Проверка требует внимания."}' }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  try {
    const ai = createAiService({
      geminiApiKey: "test-key",
      geminiModel: "test-model",
      hfSpaceApiUrl: "https://example.com/gradio_api/call/predict",
      stateStore: {
        reserveGeminiBudget: () => ({ reserved: false, usedToday: 100 }),
      },
    });
    const result = await ai.classifyMessage("hello");
    assert.equal(geminiRequests, 0);
    assert.equal(result.verdict, "review");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
