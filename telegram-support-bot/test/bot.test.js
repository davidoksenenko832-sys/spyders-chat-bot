import test from "node:test";
import assert from "node:assert/strict";
import {
  createCaptchaChallenge,
  dashboardKeyboard,
  formatDashboard,
  ticketKeyboard,
  createUpdateHandler,
  getCommandMenus,
  getTicketRequester,
  isAdmin,
  spinRoulette,
} from "../src/bot.js";
import { loadConfig, parseAdminIds } from "../src/config.js";
import { localeFor, SUPPORTED_LANGUAGES, translate } from "../src/i18n.js";
import { getSourceCatalogSummary, SOURCE_CATALOG } from "../src/source-catalog.js";
import { partyQuestion } from "../src/party.js";

function createMafiaHarness(failPrivateChatId = null) {
  const sent = [];
  const edits = [];
  const diceRolls = [];
  const games = new Map();
  const partyGames = new Map();
  let updateId = 7000;
  const stateStore = {
    getMafiaGame: (chatId) => structuredClone(games.get(String(chatId)) ?? null),
    createMafiaGame: (chatId, game) => games.set(String(chatId), structuredClone(game)),
    saveMafiaGame: (chatId, game) => {
      games.set(String(chatId), structuredClone(game));
      return true;
    },
    getPartyGame: (chatId) => structuredClone(partyGames.get(String(chatId)) ?? null),
    createPartyGame: (chatId, game) => partyGames.set(String(chatId), structuredClone(game)),
    savePartyGame: (chatId, game) => {
      partyGames.set(String(chatId), structuredClone(game));
      return true;
    },
  };
  const telegram = {
    answerCallbackQuery: async () => {},
    editMessageText: async (...args) => edits.push(args),
    sendDice: async (...args) => diceRolls.push(args),
    sendMessage: async (chatId, text, replyMarkup) => {
      if (chatId === failPrivateChatId) throw new Error("Bot cannot message this user");
      sent.push({ chatId, text, replyMarkup });
      return { message_id: 100 };
    },
  };
  const handleUpdate = createUpdateHandler(
    telegram,
    {},
    { adminIds: new Set(), moderationChatId: "-100999", stateStore },
  );
  function actionData(action, target, chatId = -100123) {
    const gameId = games.get(String(chatId))?.gameId;
    return `mafia:${chatId}:${gameId}:${action}${target === undefined ? "" : `:${target}`}`;
  }
  function partyActionData(action, value, chatId = -100123) {
    const gameId = partyGames.get(String(chatId))?.gameId;
    return `party:${chatId}:${gameId}:${action}${value === undefined ? "" : `:${value}`}`;
  }
  async function callback(
    userId,
    data,
    chat = { id: -100123, type: "supergroup" },
    languageCode,
  ) {
    updateId += 1;
    await handleUpdate({
      update_id: updateId,
      callback_query: {
        id: `mafia-${updateId}`,
        data,
        from: { id: userId, language_code: languageCode },
        message: { chat, message_id: 100 },
      },
    });
  }
  return { actionData, callback, diceRolls, edits, games, handleUpdate, partyActionData, partyGames, sent };
}

test("ticket queue exposes start and resolve actions", () => {
  const keyboard = ticketKeyboard("ABCD1234", "new");
  const actions = keyboard.inline_keyboard.flat().map((button) => button.callback_data);
  assert.ok(actions.includes("ticket:start:ABCD1234"));
  assert.ok(actions.includes("ticket:resolve:ABCD1234"));
  assert.ok(actions.includes("ticket:list"));
});

test("Mafia lobby starts only after all players can receive private messages", async () => {
  const harness = createMafiaHarness();
  const chatId = -100123;
  await harness.handleUpdate({
    update_id: 7000,
    message: {
      chat: { id: chatId, type: "supergroup" },
      from: { id: 1 },
      text: "/mafia",
    },
  });
  await harness.callback(6, harness.actionData("join", undefined, chatId), { id: 6, type: "private" });
  assert.equal(harness.games.get(String(chatId)).state.players.length, 1);
  for (const userId of [2, 3, 4, 5]) {
    await harness.callback(userId, harness.actionData("join", undefined, chatId));
  }

  const lobby = harness.games.get(String(chatId));
  assert.equal(lobby.state.players.length, 5);
  await harness.callback(1, harness.actionData("start", undefined, chatId));

  const game = harness.games.get(String(chatId));
  assert.equal(game.state.phase.kind, "night");
  assert.equal(
    harness.sent.filter((message) => message.chatId === chatId).length,
    1,
  );
  assert.equal(
    harness.sent.filter((message) => [1, 2, 3, 4, 5].includes(message.chatId)).length,
    10,
  );
  const publicTexts = [
    ...harness.sent.filter((message) => message.chatId === chatId).map((message) => message.text),
    ...harness.edits.filter(([editedChatId]) => editedChatId === chatId).map(([, , text]) => text),
  ];
  assert.ok(publicTexts.every((text) => !/\b(?:дон|шериф|доктор)\b|Роли:/i.test(text)));
});

test("Mafia does not probe private chats before the minimum player count is met", async () => {
  const harness = createMafiaHarness();
  const chatId = -100123;
  await harness.handleUpdate({
    update_id: 7050,
    message: {
      chat: { id: chatId, type: "supergroup" },
      from: { id: 1 },
      text: "/mafia",
    },
  });
  await harness.callback(1, harness.actionData("start", undefined, chatId));
  assert.equal(harness.sent.some((message) => message.chatId === 1), false);
  assert.equal(harness.games.get(String(chatId)).state.phase.kind, "lobby");
});

test("Mafia refuses to deal roles when a player has not opened the bot privately", async () => {
  const harness = createMafiaHarness(5);
  const chatId = -100123;
  await harness.handleUpdate({
    update_id: 7100,
    message: {
      chat: { id: chatId, type: "supergroup" },
      from: { id: 1 },
      text: "/mafia",
    },
  });
  for (const userId of [2, 3, 4, 5]) {
    await harness.callback(userId, harness.actionData("join", undefined, chatId));
  }
  await harness.callback(1, harness.actionData("start", undefined, chatId));

  assert.equal(harness.games.get(String(chatId)).state.phase.kind, "lobby");
  assert.ok(harness.sent.some((message) =>
    message.chatId === chatId && message.text.includes("игра не началась"),
  ));
  assert.ok(harness.sent.every((message) => !message.text.startsWith("Ваша роль:")));
});

test("callbacks from a previous Mafia session cannot affect a new lobby", async () => {
  const harness = createMafiaHarness();
  const chatId = -100123;
  const createLobby = (updateId) => harness.handleUpdate({
    update_id: updateId,
    message: {
      chat: { id: chatId, type: "supergroup" },
      from: { id: 1 },
      text: "/mafia",
    },
  });
  await createLobby(7200);
  const previousGameId = harness.games.get(String(chatId)).gameId;
  await harness.callback(1, harness.actionData("end", undefined, chatId));
  await createLobby(7201);

  await harness.callback(2, `mafia:${chatId}:${previousGameId}:join`);
  assert.equal(harness.games.get(String(chatId)).state.players.length, 1);
});

test("party quiz lobby supports settings and scores group answers", async () => {
  const harness = createMafiaHarness();
  const chatId = -100123;
  await harness.handleUpdate({
    update_id: 7300,
    message: {
      chat: { id: chatId, type: "supergroup" },
      from: { id: 1 },
      text: "/party",
    },
  });
  await harness.callback(2, harness.partyActionData("join", undefined, chatId));
  await harness.callback(1, harness.partyActionData("set_limit", 6, chatId));
  await harness.callback(1, harness.partyActionData("set_rounds", 3, chatId));
  await harness.callback(1, harness.partyActionData("start", undefined, chatId));

  let game = harness.partyGames.get(String(chatId));
  assert.equal(game.phase, "question");
  assert.equal(game.maxPlayers, 6);
  assert.equal(game.totalRounds, 3);
  const correct = partyQuestion(1).answer;
  await harness.callback(1, harness.partyActionData("answer", correct, chatId));
  await harness.callback(2, harness.partyActionData("answer", correct, chatId));

  game = harness.partyGames.get(String(chatId));
  assert.equal(game.phase, "result");
  assert.equal(game.scores[1], 1);
  assert.equal(game.scores[2], 1);
  assert.ok(harness.edits.some(([, , text]) => text.includes("Ответ:")));

  await harness.callback(1, harness.partyActionData("next", undefined, chatId));
  assert.equal(harness.partyGames.get(String(chatId)).round, 2);
});

test("party quiz callbacks are bound to the original group and session", async () => {
  const harness = createMafiaHarness();
  const chatId = -100123;
  await harness.handleUpdate({
    update_id: 7400,
    message: {
      chat: { id: chatId, type: "supergroup" },
      from: { id: 1 },
      text: "/party",
    },
  });
  const oldGameId = harness.partyGames.get(String(chatId)).gameId;
  await harness.callback(
    2,
    `party:${chatId}:${oldGameId}:join`,
    { id: -100456, type: "supergroup" },
  );
  assert.equal(harness.partyGames.get(String(chatId)).players.length, 1);

  await harness.callback(1, harness.partyActionData("end", undefined, chatId));
  await harness.handleUpdate({
    update_id: 7401,
    message: {
      chat: { id: chatId, type: "supergroup" },
      from: { id: 1 },
      text: "/party",
    },
  });
  await harness.callback(2, `party:${chatId}:${oldGameId}:join`);
  assert.equal(harness.partyGames.get(String(chatId)).players.length, 1);
});

test("animated game commands and buttons use Telegram dice animations", async () => {
  const harness = createMafiaHarness();
  const games = [
    ["dice", "🎲"],
    ["darts", "🎯"],
    ["football", "⚽"],
    ["basketball", "🏀"],
    ["bowling", "🎳"],
  ];
  for (const [index, [name]] of games.entries()) {
    await harness.handleUpdate({
      update_id: 7480 + index,
      message: {
        chat: { id: 1, type: "private" },
        from: { id: 1 },
        text: index === 0 ? ":minecraft:dice" : `:${name}`,
      },
    });
    await harness.callback(1, name, { id: 1, type: "private" });
  }
  assert.deepEqual(
    harness.diceRolls,
    games.flatMap(([name, emoji]) => [[1, emoji], [1, emoji]]),
  );
});

test("rock-paper-scissors offers choices and returns a localized result", async () => {
  const harness = createMafiaHarness();
  await harness.handleUpdate({
    update_id: 7488,
    message: {
      chat: { id: 1, type: "private" },
      from: { id: 1, language_code: "ru" },
      text: ":minecraft:rps",
    },
  });
  const prompt = harness.sent.at(-1);
  assert.match(prompt.text, /Выбери:/);
  assert.deepEqual(
    prompt.replyMarkup.inline_keyboard[0].map((button) => button.callback_data),
    ["rps:rock", "rps:paper", "rps:scissors"],
  );
  await harness.callback(1, "rps:rock", { id: 1, type: "private" }, "ru");
  assert.match(harness.sent.at(-1).text, /🪨 против .+ — (Ты победил!|Ты проиграл\.|Ничья!)/);
});

test("stats command links to the public dashboard when a URL is configured", async () => {
  const sent = [];
  const telegram = {
    answerCallbackQuery: async () => {},
    sendMessage: async (chatId, text) => sent.push({ chatId, text }),
  };
  const handleUpdate = createUpdateHandler(
    telegram,
    {},
    {
      adminIds: new Set(),
      customCommands: [],
      moderationChatId: "-100123",
      statsPageUrl: "https://example.com/stats",
    },
  );
  await handleUpdate({
    update_id: 7489,
    message: {
      chat: { id: 1, type: "private" },
      from: { id: 1 },
      text: ":minecraft:stats",
    },
  });
  assert.deepEqual(sent, [{ chatId: 1, text: "https://example.com/stats" }]);
});

test("colon-prefixed help and Minecraft namespace commands work", async () => {
  const harness = createMafiaHarness();
  for (const [index, [chatId, text]] of [
    [-100123, ":party"],
    [-100456, ":minecraft:party"],
    [-100789, "/minecraft:party"],
  ].entries()) {
    await harness.handleUpdate({
      update_id: 7500 + index,
      message: {
        chat: { id: chatId, type: "supergroup" },
        from: { id: 1 },
        text,
      },
    });
    assert.equal(harness.partyGames.get(String(chatId)).phase, "lobby");
  }
  await harness.handleUpdate({
    update_id: 7510,
    message: {
      chat: { id: -100987, type: "supergroup" },
      from: { id: 1 },
      text: ":minecraft:mafia",
    },
  });
  assert.equal(harness.games.get("-100987").state.phase.kind, "lobby");

  await harness.handleUpdate({
    update_id: 7511,
    message: {
      chat: { id: 1, type: "private" },
      from: { id: 1 },
      text: ":help",
    },
  });
  const helpText = harness.sent.find(({ chatId, text }) => chatId === 1 && text.includes(":ask"))?.text;
  assert.ok(helpText);
  assert.match(helpText, /:minecraft:party/);
});

test("addressed slash and colon commands are not sent to AI message classification", async () => {
  let classifications = 0;
  const handleUpdate = createUpdateHandler(
    { sendMessage: async () => {} },
    { classifyMessage: async () => {
      classifications += 1;
      return { verdict: "review", reply: "review" };
    } },
    {
      adminIds: new Set(),
      botUsername: "spyders_bot",
      botUserId: 999,
      moderationChatId: "-100123",
    },
  );

  for (const [index, text] of [
    [0, "/ask@spyders_bot помоги"],
    [1, ":minecraft:ask@spyders_bot помоги"],
  ]) {
    await handleUpdate({
      update_id: 7520 + index,
      message: {
        chat: { id: -100123, type: "supergroup" },
        from: { id: 1 },
        text,
      },
    });
  }

  assert.equal(classifications, 0);
});

test("public commands work in groups outside the configured moderation chat", async () => {
  const sent = [];
  const handleUpdate = createUpdateHandler(
    { sendMessage: async (chatId, text) => sent.push({ chatId, text }) },
    { classifyMessage: async () => assert.fail("Commands must not be classified as messages") },
    {
      adminIds: new Set(),
      botUsername: "spyders_bot",
      moderationChatId: "-100999",
      customCommands: [],
    },
  );

  await handleUpdate({
    update_id: 7522,
    message: {
      chat: { id: -100123, type: "supergroup" },
      from: { id: 1 },
      text: "/commands@spyders_bot",
    },
  });

  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /\/party/);
  assert.doesNotMatch(sent[0].text, /:ban/);
});

test("operator dashboard renders state and inline actions", () => {
  const text = formatDashboard({
    geminiDailyCap: 100,
    stateStore: {
      snapshot: () => ({
        dedupeKeys: 3,
        warnings: 2,
        budgetDate: "2026-12-26",
        usedToday: 5,
      }),
    },
  });
  assert.match(text, /Панель оператора/);
  assert.match(text, /Повторяющиеся тексты: 3/);
  assert.match(text, /Gemini за 2026-12-26: 5\/100/);
  assert.ok(dashboardKeyboard().inline_keyboard.flat().some((button) => button.callback_data === "dashboard:budget"));
});

test("built-in arithmetic CAPTCHA produces a valid four-choice challenge", () => {
  for (let index = 0; index < 20; index += 1) {
    const challenge = createCaptchaChallenge();
    assert.match(challenge.question, /^\d+ \+ \d+ = \?$/);
    assert.equal(challenge.choices.includes(challenge.answer), true);
    assert.equal(new Set(challenge.choices).size, 4);
  }
});

test("new members are restricted and can pass the built-in CAPTCHA", async () => {
  const sent = [];
  const restrictions = [];
  const telegram = {
    answerCallbackQuery: async () => {},
    editMessageReplyMarkup: async () => {},
    restrictChatMember: async (...args) => restrictions.push(args),
    sendMessage: async (chatId, text, replyMarkup) => sent.push({ chatId, text, replyMarkup }),
  };
  const config = {
    adminIds: new Set(["111"]),
    botUserId: 999,
    captchaEnabled: true,
    captchaTtlSeconds: 300,
    moderationChatId: "-100123",
    welcomeText: "Welcome",
  };
  const handleUpdate = createUpdateHandler(telegram, { ask: async () => ({ text: "" }) }, config);

  await handleUpdate({
    update_id: 600,
    message: {
      chat: { id: -100123, type: "supergroup" },
      from: { id: 333, is_bot: false },
      new_chat_members: [{ id: 333, first_name: "Новый", is_bot: false }],
    },
  });

  assert.equal(restrictions.length, 1);
  assert.equal(restrictions[0][1], 333);
  assert.equal(restrictions[0][2].can_send_messages, false);
  const captchaMessage = sent.find((entry) => entry.text.includes("Пройдите CAPTCHA"));
  const choices = captchaMessage.replyMarkup.inline_keyboard.flat();
  const question = captchaMessage.text.match(/<b>(\d+) \+ (\d+) = \?<\/b>/);
  const answer = Number(question[1]) + Number(question[2]);
  const correctButton = choices.find((button) => button.text === String(answer));

  await handleUpdate({
    update_id: 601,
    callback_query: {
      id: "captcha-pass",
      data: correctButton.callback_data,
      from: { id: 333 },
      message: { chat: { id: -100123, type: "supergroup" }, message_id: 900 },
    },
  });

  assert.equal(restrictions.length, 2);
  assert.equal(restrictions[1][2].can_send_messages, true);
  assert.equal(restrictions[1][3], 0);
});

test("flood auto-ban is temporary, requires repeated strikes, and checks Telegram rights", async () => {
  const sent = [];
  const bans = [];
  const deleted = [];
  const cleared = [];
  let strikes = 1;
  const telegram = {
    banChatMember: async (...args) => bans.push(args),
    deleteMessage: async (...args) => deleted.push(args),
    getChatMember: async (_chatId, userId) => userId === 999
      ? { status: "administrator", can_restrict_members: true }
      : { status: "member" },
    sendMessage: async (chatId, text) => sent.push({ chatId, text }),
  };
  const config = {
    adminIds: new Set(["111"]),
    autoBanEnabled: true,
    autoBanStrikes: 2,
    autoBanDurationMinutes: 60,
    botUserId: 999,
    floodProtectionEnabled: true,
    moderationChatId: "-100888",
    stateStore: {
      recordFloodIncident: () => ({ count: ++strikes, recorded: true }),
      clearFloodIncidents: (...args) => cleared.push(args),
    },
  };
  const handleUpdate = createUpdateHandler(telegram, {}, config);

  for (let index = 1; index <= 6; index += 1) {
    await handleUpdate({
      update_id: 53000 + index,
      message: {
        chat: { id: -100888, type: "supergroup" },
        from: { id: 333, is_bot: false },
        message_id: index,
        text: "/noise",
      },
    });
  }

  assert.deepEqual(deleted, [[-100888, 6]]);
  assert.equal(bans.length, 1);
  assert.deepEqual(bans[0].slice(0, 2), [-100888, 333]);
  assert.ok(bans[0][2] > Math.floor(Date.now() / 1000));
  assert.deepEqual(cleared, [[-100888, 333]]);
  assert.ok(sent.some((entry) => entry.text.includes("заблокирован на 60 мин.")));
});

test("group welcome, CAPTCHA, flood, duplicate, and auto-ban actions are opt-in", async () => {
  const sent = [];
  const deleted = [];
  let duplicateChecks = 0;
  const telegram = {
    deleteMessage: async (...args) => deleted.push(args),
    sendMessage: async (...args) => sent.push(args),
  };
  const handleUpdate = createUpdateHandler(telegram, {}, {
    adminIds: new Set(),
    moderationChatId: "-100887",
    stateStore: {
      recordText: () => {
        duplicateChecks += 1;
        return { duplicate: false };
      },
    },
  });

  await handleUpdate({
    update_id: 52900,
    message: {
      chat: { id: -100887, type: "supergroup" },
      from: { id: 222 },
      new_chat_members: [{ id: 333, first_name: "New member" }],
    },
  });
  for (let index = 1; index <= 6; index += 1) {
    await handleUpdate({
      update_id: 52900 + index,
      message: {
        chat: { id: -100887, type: "supergroup" },
        from: { id: 444 },
        message_id: index,
        text: "repeated text",
      },
    });
  }

  assert.deepEqual(sent, []);
  assert.deepEqual(deleted, []);
  assert.equal(duplicateChecks, 0);
});

test("admin allowlist compares Telegram ids as strings", () => {
  assert.equal(isAdmin(12345, new Set(["12345"])), true);
  assert.equal(isAdmin(12346, new Set(["12345"])), false);
});

test("ticket requester is extracted only from a ticket header", () => {
  assert.deepEqual(
    getTicketRequester("Новая заявка\nTicket: A1B2-C3D4\nRequester ID: 12345\nDetails"),
    { ticketId: "A1B2-C3D4", requesterId: "12345" },
  );
  assert.deepEqual(
    getTicketRequester("New request\nTicket: A1B2-C3D4\nRequester ID: 12345\nRequester language: es\n\nDetails"),
    { ticketId: "A1B2-C3D4", requesterId: "12345", languageCode: "es" },
  );
  assert.equal(getTicketRequester("Requester ID: 12345"), null);
});

test("Telegram language codes normalize to supported locales with English fallback", () => {
  assert.equal(localeFor("zh-Hans"), "zh");
  assert.equal(localeFor("pt_BR"), "pt");
  assert.equal(localeFor("xx-YY"), "en");
  assert.equal(localeFor(undefined), "en");
});

test("mini-game labels and no-stakes prompt are localized for every supported language", () => {
  for (const locale of SUPPORTED_LANGUAGES) {
    if (locale === "en") continue;
    for (const key of [
      "gamesPrompt",
      "diceButton",
      "dartsButton",
      "footballButton",
      "basketballButton",
      "bowlingButton",
      "rpsButton",
      "rpsPrompt",
      "rpsWon",
      "rpsLost",
      "rpsDraw",
      "rpsResult",
      "statsButton",
      "statsUnavailable",
    ]) {
      assert.notEqual(translate(locale, key), translate("en", key), `${locale}:${key}`);
    }
  }
});

test("AI and support requests are limited per Telegram user", async () => {
  const sent = [];
  let aiCalls = 0;
  const telegram = {
    answerCallbackQuery: async () => {},
    sendMessage: async (chatId, text) => sent.push({ chatId, text }),
  };
  const ai = {
    ask: async () => {
      aiCalls += 1;
      return { provider: "Gemini", text: "Answer" };
    },
  };
  const config = { adminIds: new Set(["200"]), customCommands: [] };
  const handleUpdate = createUpdateHandler(telegram, ai, config);
  const userId = 87654321;

  for (let index = 0; index < 6; index += 1) {
    await handleUpdate({
      update_id: 100 + index,
      message: {
        chat: { id: userId, type: "private" },
        from: { id: userId, language_code: "en" },
        text: "/ask A question",
      },
    });
  }
  await handleUpdate({
    update_id: 200,
    message: {
      chat: { id: userId, type: "private" },
      from: { id: userId, language_code: "en" },
      text: "/report A support request",
    },
  });

  assert.equal(aiCalls, 5);
  assert.equal(sent.filter((entry) => String(entry.chatId) === "200").length, 0);
  assert.equal(sent.filter((entry) => entry.text.includes("Too many requests")).length, 2);
});

test("private menu and privacy notice use the Telegram profile language", async () => {
  const sent = [];
  const telegram = {
    answerCallbackQuery: async () => {},
    sendMessage: async (chatId, text, replyMarkup) => sent.push({ chatId, text, replyMarkup }),
  };
  const config = { adminIds: new Set(), customCommands: [] };
  const handleUpdate = createUpdateHandler(telegram, { ask: async () => ({ text: "" }) }, config);

  await handleUpdate({
    update_id: 3,
    message: {
      chat: { id: 100, type: "private" },
      from: { id: 100, language_code: "es-MX" },
      text: "/start",
    },
  });
  assert.match(sent[0].text, /¡Hola!/);
  assert.deepEqual(Object.keys(sent[0].replyMarkup), ["inline_keyboard"]);

  await handleUpdate({
    update_id: 4,
    message: {
      chat: { id: 100, type: "private" },
      from: { id: 100, language_code: "es-MX" },
      text: "/privacy",
    },
  });
  assert.match(sent[1].text, /^Transparencia de datos/);
});

test("support tickets reach configured admins and admin replies reach the requester", async () => {
  const sent = [];
  const telegram = {
    answerCallbackQuery: async () => {},
    sendMessage: async (chatId, text, replyMarkup) => {
      sent.push({ chatId, text, replyMarkup });
    },
  };
  const config = {
    adminIds: new Set(["200"]),
    irisBotUrl: null,
    welcomeText: "Welcome",
  };
  const handleUpdate = createUpdateHandler(telegram, { ask: async () => ({ text: "" }) }, config);

  await handleUpdate({
    update_id: 1,
    message: {
      chat: { id: 100, type: "private" },
      from: { first_name: "Requester", id: 100, language_code: "es" },
      text: "/report The service is unavailable",
    },
  });
  const ticketMessage = sent.find((entry) => String(entry.chatId) === "200");
  assert.match(ticketMessage.text, /Ticket: [A-F0-9-]+/);
  assert.match(ticketMessage.text, /Requester ID: 100/);
  assert.match(ticketMessage.text, /Requester language: es/);

  await handleUpdate({
    update_id: 2,
    message: {
      chat: { id: 200, type: "private" },
      from: { id: 200 },
      reply_to_message: { text: ticketMessage.text },
      text: "We are looking into it",
    },
  });

  assert.equal(String(sent.at(-2).chatId), "100");
  assert.match(sent.at(-2).text, /Respuesta de soporte/);
  assert.match(sent.at(-2).text, /We are looking into it/);
});

test("ban commands require both allowlisting and live Telegram rights", async () => {
  const sent = [];
  const bans = [];
  let botCanRestrict = true;
  const telegram = {
    answerCallbackQuery: async () => {},
    banChatMember: async (...args) => bans.push(args),
    editMessageReplyMarkup: async () => {},
    getChatMember: async (_chatId, userId) => {
      if (userId === 111) return { status: "administrator", can_restrict_members: true };
      if (userId === 999) return { status: "administrator", can_restrict_members: botCanRestrict };
      return { status: "member", user: { id: userId } };
    },
    sendMessage: async (chatId, text, replyMarkup) => sent.push({ chatId, text, replyMarkup }),
  };
  const config = {
    adminIds: new Set(["111"]),
    botUserId: 999,
    moderationChatId: "-100123",
    welcomeText: "Welcome",
  };
  const handleUpdate = createUpdateHandler(telegram, { ask: async () => ({ text: "" }) }, config);

  await handleUpdate({
    update_id: 10,
    message: {
      chat: { id: -100123, type: "supergroup" },
      from: { id: 111 },
      text: "/ban 333",
    },
  });
  const banPrompt = sent.at(-1);
  const banCallback = banPrompt.replyMarkup.inline_keyboard[0][0].callback_data;
  assert.match(banPrompt.text, /Заблокировать пользователя 333/);
  assert.equal(bans.length, 0);

  await handleUpdate({
    update_id: 13,
    callback_query: {
      id: "unauthorized-confirm",
      data: banCallback,
      from: { id: 222 },
      message: { chat: { id: -100123, type: "supergroup" }, message_id: 700 },
    },
  });
  assert.equal(bans.length, 0);

  await handleUpdate({
    update_id: 14,
    callback_query: {
      id: "authorized-confirm",
      data: banCallback,
      from: { id: 111 },
      message: { chat: { id: -100123, type: "supergroup" }, message_id: 700 },
    },
  });
  assert.deepEqual(bans, [[-100123, 333]]);

  await handleUpdate({
    update_id: 11,
    message: {
      chat: { id: -100123, type: "supergroup" },
      from: { id: 222 },
      text: "/ban 444",
    },
  });
  assert.equal(bans.length, 1);
  assert.match(sent.at(-1).text, /только администраторам/);

  botCanRestrict = false;
  await handleUpdate({
    update_id: 12,
    message: {
      chat: { id: -100123, type: "supergroup" },
      from: { id: 111 },
      text: "/ban 555",
    },
  });
  assert.equal(bans.length, 1);
  assert.match(sent.at(-1).text, /Блокировать пользователей/);
});

test("mute applies a bounded timed restriction and delete checks its own permission", async () => {
  const sent = [];
  const restrictions = [];
  const deleted = [];
  const telegram = {
    answerCallbackQuery: async () => {},
    deleteMessage: async (...args) => deleted.push(args),
    editMessageReplyMarkup: async () => {},
    getChatMember: async (_chatId, userId) => {
      if (userId === 111) {
        return { status: "administrator", can_restrict_members: true, can_delete_messages: true };
      }
      if (userId === 999) {
        return { status: "administrator", can_restrict_members: true, can_delete_messages: true };
      }
      return { status: "member", user: { id: userId } };
    },
    restrictChatMember: async (...args) => restrictions.push(args),
    sendMessage: async (chatId, text, replyMarkup) => sent.push({ chatId, text, replyMarkup }),
  };
  const config = {
    adminIds: new Set(["111"]),
    botUserId: 999,
    moderationChatId: "-100123",
    welcomeText: "Welcome",
  };
  const handleUpdate = createUpdateHandler(telegram, { ask: async () => ({ text: "" }) }, config);

  await handleUpdate({
    update_id: 20,
    message: {
      chat: { id: -100123, type: "supergroup" },
      from: { id: 111 },
      text: "/mute 333 60",
    },
  });
  const mutePrompt = sent.at(-1);
  await handleUpdate({
    update_id: 22,
    callback_query: {
      id: "mute-confirm",
      data: mutePrompt.replyMarkup.inline_keyboard[0][0].callback_data,
      from: { id: 111 },
      message: { chat: { id: -100123, type: "supergroup" }, message_id: 701 },
    },
  });
  assert.equal(restrictions.length, 1);
  assert.equal(restrictions[0][1], 333);
  assert.equal(restrictions[0][2].can_send_messages, false);
  assert.ok(restrictions[0][3] > Math.floor(Date.now() / 1000));

  await handleUpdate({
    update_id: 21,
    message: {
      chat: { id: -100123, type: "supergroup" },
      from: { id: 111 },
      reply_to_message: { from: { id: 333 }, message_id: 777 },
      text: "/delete",
    },
  });
  const deletePrompt = sent.at(-1);
  await handleUpdate({
    update_id: 23,
    callback_query: {
      id: "delete-confirm",
      data: deletePrompt.replyMarkup.inline_keyboard[0][0].callback_data,
      from: { id: 111 },
      message: { chat: { id: -100123, type: "supergroup" }, message_id: 702 },
    },
  });
  assert.deepEqual(deleted, [[-100123, 777]]);
  assert.match(sent.at(-1).text, /^Журнал модерации\n\n• Время: \d{4}-\d{2}-\d{2}T/);
  assert.match(sent.at(-1).text, /• Действие: удалил сообщение/);
  assert.match(sent.at(-1).text, /• Цель: сообщение/);
  assert.match(sent.at(-1).text, /• Детали: ID сообщения 777, автор ID 333/);
});

test("custom commands publish configured responses in private chat and the configured group", async () => {
  const sent = [];
  const telegram = {
    answerCallbackQuery: async () => {},
    sendMessage: async (chatId, text) => sent.push({ chatId, text }),
  };
  const config = {
    adminIds: new Set(["111"]),
    customCommands: [{ name: "rules", description: "Правила дома", response: "Текст правил дома." }],
    moderationChatId: "-100123",
    rulesPageUrl: "https://example.com/rules",
    welcomeText: "Welcome",
  };
  const handleUpdate = createUpdateHandler(telegram, { ask: async () => ({ text: "" }) }, config);

  await handleUpdate({
    update_id: 30,
    message: { chat: { id: 100, type: "private" }, from: { id: 100 }, text: "/rules" },
  });
  await handleUpdate({
    update_id: 31,
    message: { chat: { id: -100123, type: "supergroup" }, from: { id: 100 }, text: "/rules" },
  });
  await handleUpdate({
    update_id: 32,
    message: { chat: { id: 100, type: "private" }, from: { id: 100 }, text: ":minecraft:rules" },
  });

  assert.deepEqual(sent.map((entry) => entry.text), [
    "Текст правил дома.\n\nПолная версия правил: https://example.com/rules",
    "Текст правил дома.\n\nПолная версия правил: https://example.com/rules",
    "Текст правил дома.\n\nПолная версия правил: https://example.com/rules",
  ]);
});

test("private menu binds custom commands to buttons and roulette spins without betting", async () => {
  const sent = [];
  const telegram = {
    answerCallbackQuery: async () => {},
    sendMessage: async (chatId, text, replyMarkup) => sent.push({ chatId, text, replyMarkup }),
  };
  const config = {
    adminIds: new Set(["111"]),
    customCommands: [{
      name: "rules",
      description: "Правила дома",
      response: "Текст правил дома.",
      buttonLabel: "Правила",
    }],
    menuLabels: { ask: "AI", report: "Заявка", iris: "Iris" },
    moderationChatId: "-100123",
    welcomeText: "Welcome",
  };
  const handleUpdate = createUpdateHandler(telegram, { ask: async () => ({ text: "" }) }, config);

  await handleUpdate({
    update_id: 35,
    message: { chat: { id: 100, type: "private" }, from: { id: 100, language_code: "ru" }, text: "/start" },
  });
  assert.ok(sent[0].replyMarkup.inline_keyboard.flat().some((button) => button.callback_data === "custom:rules"));
  assert.deepEqual(Object.keys(sent[0].replyMarkup), ["inline_keyboard"]);

  await handleUpdate({
    update_id: 36,
    message: { chat: { id: 100, type: "private" }, from: { id: 100, language_code: "ru" }, text: "/roulette" },
  });
  assert.match(sent.at(-1).text, /Рулетка выпала на \d+ \(/);
  assert.match(sent.at(-1).text, /без ставок/);
  const result = spinRoulette();
  assert.ok(result.number >= 0 && result.number <= 36);
  assert.ok(["зелёный", "красный", "чёрный"].includes(result.color));
});

test("open-source catalog contains six MIT-compatible sources", () => {
  assert.equal(SOURCE_CATALOG.length, 6);
  assert.ok(SOURCE_CATALOG.every((source) => source.license === "MIT"));
  assert.match(getSourceCatalogSummary(), /grammyjs\/grammY/);
  assert.match(getSourceCatalogSummary(), /1inch\/shieldy/);
});

test("Telegram command menus separate private, public group, and moderation commands", () => {
  const menus = getCommandMenus({
    customCommands: [{ name: "rules", description: "Правила дома" }],
  });

  assert.ok(menus.private.some((command) => command.command === "rules"));
  assert.ok(menus.group.some((command) => command.command === "rules"));
  assert.ok(menus.publicGroup.some((command) => command.command === "commands"));
  assert.ok(menus.publicGroup.some((command) => command.command === "party"));
  assert.equal(menus.publicGroup.some((command) => command.command === "ban"), false);
  assert.ok(menus.private.some((command) => command.command === "dice"));
  assert.ok(menus.group.some((command) => command.command === "darts"));
  assert.ok(menus.private.some((command) => command.command === "football"));
  assert.ok(menus.group.some((command) => command.command === "basketball"));
  assert.ok(menus.group.some((command) => command.command === "bowling"));
  assert.ok(menus.private.some((command) => command.command === "rps"));
  assert.ok(menus.group.some((command) => command.command === "rps"));
  assert.ok(menus.private.some((command) => command.command === "stats"));
  assert.ok(menus.group.some((command) => command.command === "stats"));
  assert.equal(new Set(menus.private.map(({ command }) => command)).size, menus.private.length);
  assert.equal(new Set(menus.group.map(({ command }) => command)).size, menus.group.length);
  assert.ok(menus.group.some((command) => command.command === "ban"));
  assert.ok(menus.group.some((command) => command.command === "mafia"));
  assert.ok(menus.group.some((command) => command.command === "party"));
  assert.ok(menus.group.some((command) => command.command === "quiz"));
  assert.ok(menus.group.some((command) => command.command === "warn"));
  assert.ok(menus.group.some((command) => command.command === "poll"));
  assert.ok(menus.group.some((command) => command.command === "pin"));
  assert.ok(menus.group.some((command) => command.command === "unpin"));
  assert.equal(menus.private.some((command) => command.command === "ban"), false);
  assert.equal(menus.private.some((command) => command.command === "mafia"), false);
  const spanishMenus = getCommandMenus({ customCommands: [] }, "es");
  assert.match(spanishMenus.private.find((command) => command.command === "start").description, /¡Hola!/);
});

test("administration polls and pinning require allowlisting and Telegram rights", async () => {
  const polls = [];
  const pins = [];
  const unpins = [];
  const sent = [];
  const telegram = {
    getChatMember: async (_chatId, userId) => (
      userId === 111
        ? { status: "administrator", can_pin_messages: true }
        : { status: "administrator", can_pin_messages: true }
    ),
    sendPoll: async (...args) => polls.push(args),
    pinChatMessage: async (...args) => pins.push(args),
    unpinChatMessage: async (...args) => unpins.push(args),
    sendMessage: async (_chatId, text) => sent.push(text),
  };
  const handleUpdate = createUpdateHandler(telegram, {}, {
    adminIds: new Set(["111"]),
    botUserId: 999,
    moderationChatId: "-100123",
  });

  await handleUpdate({
    update_id: 7530,
    message: {
      chat: { id: -100123, type: "supergroup" },
      from: { id: 111 },
      text: ":poll Когда собраться? | Сегодня | Завтра",
    },
  });
  await handleUpdate({
    update_id: 7531,
    message: {
      chat: { id: -100123, type: "supergroup" },
      from: { id: 111 },
      text: ":pin",
      reply_to_message: { message_id: 700 },
    },
  });
  await handleUpdate({
    update_id: 7532,
    message: {
      chat: { id: -100123, type: "supergroup" },
      from: { id: 111 },
      text: ":unpin",
    },
  });

  assert.deepEqual(polls, [[-100123, "Когда собраться?", ["Сегодня", "Завтра"]]]);
  assert.deepEqual(pins, [[-100123, 700]]);
  assert.deepEqual(unpins, [[-100123, undefined]]);
  assert.equal(sent.includes("Сообщение закреплено."), true);
  assert.equal(sent.includes("Сообщение откреплено."), true);
});

test("moderator panel buttons collect an ID and still require explicit confirmation", async () => {
  const sent = [];
  const bans = [];
  const telegram = {
    answerCallbackQuery: async () => {},
    banChatMember: async (...args) => bans.push(args),
    editMessageReplyMarkup: async () => {},
    getChatMember: async (_chatId, userId) => {
      if (userId === 111 || userId === 999) {
        return { status: "administrator", can_restrict_members: true };
      }
      return { status: "member", user: { id: userId } };
    },
    sendMessage: async (chatId, text, replyMarkup) => sent.push({ chatId, text, replyMarkup }),
  };
  const config = {
    adminIds: new Set(["111"]),
    botUserId: 999,
    customCommands: [],
    moderationChatId: "-100123",
    welcomeText: "Welcome",
  };
  const handleUpdate = createUpdateHandler(telegram, { ask: async () => ({ text: "" }) }, config);

  await handleUpdate({
    update_id: 60,
    message: {
      chat: { id: -100123, type: "supergroup" },
      from: { id: 111 },
      text: "/modpanel",
    },
  });
  const panel = sent.at(-1);
  const banButton = panel.replyMarkup.inline_keyboard[0][0];
  assert.equal(banButton.callback_data, "modpanel:ban");

  await handleUpdate({
    update_id: 61,
    callback_query: {
      id: "panel-ban",
      data: banButton.callback_data,
      from: { id: 111 },
      message: { chat: { id: -100123, type: "supergroup" }, message_id: 900 },
    },
  });
  await handleUpdate({
    update_id: 62,
    message: {
      chat: { id: -100123, type: "supergroup" },
      from: { id: 111 },
      text: "333",
    },
  });
  const confirmation = sent.at(-1);
  assert.equal(bans.length, 0);

  await handleUpdate({
    update_id: 63,
    callback_query: {
      id: "panel-confirm",
      data: confirmation.replyMarkup.inline_keyboard[0][0].callback_data,
      from: { id: 111 },
      message: { chat: { id: -100123, type: "supergroup" }, message_id: 901 },
    },
  });
  assert.deepEqual(bans, [[-100123, 333]]);
});

test("warnings accumulate and the third warning applies a timed mute", async () => {
  const sent = [];
  const restrictions = [];
  const telegram = {
    answerCallbackQuery: async () => {},
    getChatMember: async (_chatId, userId) => {
      if (userId === 111 || userId === 999) {
        return { status: "administrator", can_restrict_members: true };
      }
      return { status: "member", user: { id: userId } };
    },
    restrictChatMember: async (...args) => restrictions.push(args),
    sendMessage: async (chatId, text) => sent.push({ chatId, text }),
  };
  const config = {
    adminIds: new Set(["111"]),
    botUserId: 999,
    autoMuteEnabled: true,
    customCommands: [],
    moderationChatId: "-100123",
  };
  const handleUpdate = createUpdateHandler(telegram, { ask: async () => ({ text: "" }) }, config);

  for (let index = 1; index <= 3; index += 1) {
    await handleUpdate({
      update_id: 70 + index,
      message: {
        chat: { id: -100123, type: "supergroup" },
        from: { first_name: "Mod", id: 111 },
        text: `/warn 333 reason ${index}`,
      },
    });
  }

  assert.equal(restrictions.length, 1);
  assert.equal(restrictions[0][1], 333);
  assert.match(sent.at(-1).text, /лимит 3 достигнут — пользователь ограничен на 10 мин/);

  await handleUpdate({
    update_id: 74,
    message: {
      chat: { id: -100123, type: "supergroup" },
      from: { id: 111 },
      text: "/warnings 333",
    },
  });
  assert.match(sent.at(-1).text, /0 предупреждений/);
});

test("third warning does not automatically mute while auto-mute is disabled", async () => {
  const sent = [];
  const restrictions = [];
  let warnings = 0;
  const telegram = {
    getChatMember: async (_chatId, userId) => userId === 111 || userId === 999
      ? { status: "administrator", can_restrict_members: true }
      : { status: "member", user: { id: userId } },
    restrictChatMember: async (...args) => restrictions.push(args),
    sendMessage: async (chatId, text) => sent.push({ chatId, text }),
  };
  const handleUpdate = createUpdateHandler(telegram, {}, {
    adminIds: new Set(["111"]),
    botUserId: 999,
    autoMuteEnabled: false,
    customCommands: [],
    moderationChatId: "-100124",
    stateStore: {
      getWarnings: () => warnings,
      setWarnings: (_chatId, _userId, count) => { warnings = count; },
    },
  });

  for (let index = 1; index <= 3; index += 1) {
    await handleUpdate({
      update_id: 79 + index,
      message: {
        chat: { id: -100124, type: "supergroup" },
        from: { id: 111 },
        text: `/warn 333 reason ${index}`,
      },
    });
  }

  assert.equal(warnings, 3);
  assert.equal(restrictions.length, 0);
  assert.match(sent.at(-1).text, /авто-мут выключен/);
});

test("privacy command discloses configured AI routing and data handling", async () => {
  const sent = [];
  const telegram = {
    answerCallbackQuery: async () => {},
    sendMessage: async (chatId, text) => sent.push({ chatId, text }),
  };
  const config = {
    adminIds: new Set(["111"]),
    customCommands: [],
    geminiApiKey: "test-key",
    hfSpaceApiUrl: null,
    moderationChatId: "-100123",
    welcomeText: "Welcome",
  };
  const handleUpdate = createUpdateHandler(telegram, { ask: async () => ({ text: "" }) }, config);

  await handleUpdate({
    update_id: 40,
    message: { chat: { id: 100, type: "private" }, from: { id: 100, language_code: "ru" }, text: "/privacy" },
  });

  assert.match(sent[0].text, /в Gemini/);
  assert.match(sent[0].text, /Заявки не сохраняются в отдельной базе/);
  assert.match(sent[0].text, /не составляет досье/);
});

test("Iris spam flags request confirmation and never directly ban a user", async () => {
  const sent = [];
  const bans = [];
  const telegram = {
    answerCallbackQuery: async () => {},
    banChatMember: async (...args) => bans.push(args),
    getChatMember: async (_chatId, userId) => {
      if (userId === 111 || userId === 999) {
        return { status: "administrator", can_restrict_members: true };
      }
      return { status: "member", user: { id: userId } };
    },
    sendMessage: async (chatId, text, replyMarkup) => sent.push({ chatId, text, replyMarkup }),
  };
  const config = {
    adminIds: new Set(["111"]),
    botUserId: 999,
    customCommands: [],
    irisBotId: "123456",
    moderationChatId: "-100123",
    welcomeText: "Welcome",
  };
  const iris = {
    configured: true,
    checkSpam: async () => ({ is_spam: true, is_scam: false, is_ignore: false }),
  };
  const handleUpdate = createUpdateHandler(telegram, { ask: async () => ({ text: "" }) }, config, iris);

  await handleUpdate({
    update_id: 50,
    message: {
      chat: { id: -100123, type: "supergroup" },
      from: { first_name: "Mod", id: 111 },
      text: "/irischeck 333",
    },
  });

  assert.equal(bans.length, 0);
  assert.match(sent.at(-1).text, /Это сигнал для проверки, а не доказательство/);
  assert.match(sent.at(-1).replyMarkup.inline_keyboard[0][0].callback_data, /mod:confirm:ban:333/);
});

test("admin IDs must be numeric and non-empty", () => {
  assert.deepEqual([...parseAdminIds("123, 456")], ["123", "456"]);
  assert.throws(() => parseAdminIds("123,abc"), /numeric Telegram user IDs/);
  assert.throws(() => parseAdminIds(" , "), /numeric Telegram user IDs/);
});

test("configuration requires an HTTPS webhook endpoint and an AI provider", () => {
  const base = {
    BOT_TOKEN: "test-token",
    ADMIN_IDS: "123",
    MODERATION_CHAT_ID: "-100123",
    WEBHOOK_URL: "https://example.com/telegram/webhook",
    WEBHOOK_SECRET: "test_secret",
    GEMINI_API_KEY: "test-key",
  };

  assert.equal(loadConfig(base).port, 8080);
  assert.equal(loadConfig(base).freeMode, true);
  assert.equal(loadConfig(base).geminiModel, "gemini-3.5-flash-lite");
  assert.equal(
    loadConfig({ ...base, GEMINI_MODEL: "gemini-2.5-flash" }).geminiModel,
    "gemini-3.5-flash-lite",
  );
  assert.equal(loadConfig(base).captchaEnabled, false);
  assert.equal(loadConfig(base).captchaTtlSeconds, 300);
  assert.equal(loadConfig(base).welcomeEnabled, false);
  assert.equal(loadConfig(base).floodProtectionEnabled, false);
  assert.equal(loadConfig(base).duplicateDetectionEnabled, false);
  assert.equal(loadConfig(base).autoMuteEnabled, false);
  assert.equal(loadConfig(base).autoBanEnabled, false);
  assert.equal(loadConfig(base).autoBanStrikes, 3);
  assert.equal(loadConfig(base).autoBanDurationMinutes, 1440);
  assert.equal(loadConfig({ ...base, AUTO_BAN_ENABLED: "true" }).autoBanEnabled, true);
  assert.equal(loadConfig({ ...base, CAPTCHA_ENABLED: "true" }).captchaEnabled, true);
  assert.equal(loadConfig({ ...base, FLOOD_PROTECTION_ENABLED: "true" }).floodProtectionEnabled, true);
  assert.equal(loadConfig({ ...base, DUPLICATE_DETECTION_ENABLED: "true" }).duplicateDetectionEnabled, true);
  assert.equal(loadConfig({ ...base, AUTO_MUTE_ENABLED: "true" }).autoMuteEnabled, true);
  assert.equal(loadConfig({ ...base, WELCOME_ENABLED: "true" }).welcomeEnabled, true);
  assert.throws(
    () => loadConfig({ ...base, AUTO_BAN_STRIKES: "1" }),
    /AUTO_BAN_STRIKES must be an integer between 2 and 10/,
  );
  assert.throws(
    () => loadConfig({ ...base, AUTO_BAN_DURATION_MINUTES: "10081" }),
    /AUTO_BAN_DURATION_MINUTES must be between 1 and 10080/,
  );
  assert.throws(
    () => loadConfig({ ...base, AUTO_BAN_ENABLED: "yes" }),
    /AUTO_BAN_ENABLED must be true or false/,
  );
  assert.equal(loadConfig(base).integrationApiToken, null);
  const integrationToken = "a".repeat(32);
  assert.equal(
    loadConfig({ ...base, INTEGRATION_API_TOKEN: integrationToken }).integrationApiToken,
    integrationToken,
  );
  assert.throws(
    () => loadConfig({ ...base, INTEGRATION_API_TOKEN: "short" }),
    /INTEGRATION_API_TOKEN must be 32-256 URL-safe characters/,
  );
  assert.ok(loadConfig(base).customCommands.some((command) => command.name === "rules"));
  assert.throws(
    () => loadConfig({ ...base, WEBHOOK_URL: "http://example.com/telegram/webhook" }),
    /must use HTTPS/,
  );
  assert.throws(() => loadConfig({ ...base, IRIS_BOT_URL: "https://not-t.me/bot" }), /must point to t.me/);
  assert.throws(() => loadConfig({ ...base, GEMINI_API_KEY: "" }), /Configure GEMINI_API_KEY/);
});

test("configuration derives a Render webhook and supports polling", () => {
  const base = {
    BOT_TOKEN: "test-token",
    ADMIN_IDS: "123",
    MODERATION_CHAT_ID: "-100123",
    GEMINI_API_KEY: "test-key",
  };

  const render = loadConfig({
    ...base,
    RENDER_EXTERNAL_URL: "https://spyders-chat.onrender.com",
  });
  assert.equal(render.webhookUrl, "https://spyders-chat.onrender.com/telegram/webhook");
  assert.equal(render.rulesPageUrl, "https://spyders-chat.onrender.com/rules");
  assert.equal(render.statsPageUrl, "https://spyders-chat.onrender.com/stats");
  assert.match(render.webhookSecret, /^[A-Fa-f0-9]{40}$/);

  const polling = loadConfig(base);
  assert.equal(polling.webhookUrl, null);
  assert.equal(polling.webhookSecret, null);
  assert.equal(polling.rulesPageUrl, null);
  assert.equal(polling.statsPageUrl, null);
});
