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

test("Gemini HTTP errors identify the configured model", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("not found", { status: 404 });

  try {
    const ai = createAiService({
      geminiApiKey: "test-key",
      geminiModel: "retired-model",
    });
    await assert.rejects(ai.ask("Hello"), /Gemini model retired-model request failed with status 404/);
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

test("Hugging Face Gradio reads the completed SSE event, not the trailing close event", async () => {
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = async () => {
    requestCount += 1;
    if (requestCount === 1) {
      return new Response(JSON.stringify({ event_id: "event-123" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(
      [
        "event: generating",
        "data: null",
        "",
        'event: complete\ndata: ["Final Gradio answer"]',
        "",
        "event: close",
        "data: null",
        "",
      ].join("\n"),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  };

  try {
    const ai = createAiService({
      hfSpaceApiUrl: "https://example.com/gradio_api/call/predict",
    });
    const result = await ai.ask("hello", "hf");
    assert.deepEqual(result, {
      provider: "Hugging Face Space",
      text: "Final Gradio answer",
    });
    assert.equal(requestCount, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Hugging Face Gradio stream errors are not reported as successful text", async () => {
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = async () => {
    requestCount += 1;
    if (requestCount === 1) {
      return new Response(JSON.stringify({ event_id: "event-456" }), { status: 200 });
    }
    return new Response(
      "event: error\ndata: inference failed\n\nevent: close\ndata: null\n\n",
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  };

  try {
    const ai = createAiService({
      hfSpaceApiUrl: "https://example.com/gradio_api/call/predict",
    });
    await assert.rejects(ai.ask("hello", "hf"), /returned a stream error/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
