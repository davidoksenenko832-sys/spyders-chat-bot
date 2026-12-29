import { randomInt, randomUUID } from "node:crypto";
import { localeFor, translate } from "./i18n.js";
import { getSourceCatalogSummary } from "./source-catalog.js";
import {
  applyMafia,
  MafiaRuleError,
  mafiaView,
  newMafiaGame,
  pendingNight,
} from "./mafia.js";
import {
  applyPartyAction,
  newPartyQuiz,
  partyQuestion,
  PARTY_ROUND_OPTIONS,
  PartyRuleError,
} from "./party.js";

const MAX_PROMPT_LENGTH = 3000;
const MAX_REPORT_LENGTH = 2500;
const MAX_MESSAGE_LENGTH = 3900;
const REQUEST_WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 5;
const MAX_TRACKED_REQUESTERS = 10_000;
const PUBLIC_GROUP_COMMANDS = new Set([
  "commands",
  "dice",
  "darts",
  "football",
  "games",
  "privacy",
  "rps",
  "roulette",
  "stats",
  "basketball",
  "bowling",
]);
const ANIMATED_GAMES = {
  basketball: "🏀",
  bowling: "🎳",
  darts: "🎯",
  dice: "🎲",
  football: "⚽",
};
const RPS_CHOICES = ["rock", "paper", "scissors"];
const pendingAction = new Map();
const pendingModerationAction = new Map();
const requestAttempts = new Map();
const warningCounts = new Map();
const recentMessages = new Map();
const pendingCaptchas = new Map();
const gameUpdateQueues = new Map();
const RED_ROULETTE_NUMBERS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);

function allowUserRequest(userId) {
  const now = Date.now();
  const cutoff = now - REQUEST_WINDOW_MS;
  const key = String(userId);
  const attempts = (requestAttempts.get(key) ?? []).filter((timestamp) => timestamp > cutoff);
  const allowed = attempts.length < MAX_REQUESTS_PER_WINDOW;
  if (allowed) attempts.push(now);

  requestAttempts.delete(key);
  if (attempts.length) requestAttempts.set(key, attempts);

  if (requestAttempts.size > MAX_TRACKED_REQUESTERS) {
    for (const [requesterId, timestamps] of requestAttempts) {
      if (!timestamps.some((timestamp) => timestamp > cutoff)) {
        requestAttempts.delete(requesterId);
      }
      if (requestAttempts.size <= MAX_TRACKED_REQUESTERS) break;
    }
    while (requestAttempts.size > MAX_TRACKED_REQUESTERS) {
      requestAttempts.delete(requestAttempts.keys().next().value);
    }
  }
  return allowed;
}

export function isAdmin(userId, adminIds) {
  return adminIds.has(String(userId));
}

export function getTicketRequester(text) {
  const match = text?.match(/^Ticket: ([A-Fa-f0-9-]+)\nRequester ID: (\d+)(?:\nRequester language: ([A-Za-z-]+))?/m);
  if (!match) return null;
  return {
    ticketId: match[1],
    requesterId: match[2],
    ...(match[3] ? { languageCode: match[3] } : {}),
  };
}

function mainMenu(config, locale) {
  const labels = config.menuLabels ?? {};
  const rows = [
    [
      { text: labels.ask ?? translate(locale, "askButton"), callback_data: "ask" },
      { text: labels.report ?? translate(locale, "reportButton"), callback_data: "report" },
    ],
    [
      { text: translate(locale, "gamesButton"), callback_data: "games" },
      { text: translate(locale, "commandsButton"), callback_data: "commands" },
    ],
    [{ text: translate(locale, "privacyButton"), callback_data: "privacy" }],
  ];
  const commandButtons = (config.customCommands ?? [])
    .filter((command) => command.buttonLabel)
    .map((command) => ({ text: command.buttonLabel, callback_data: `custom:${command.name}` }));
  for (let index = 0; index < commandButtons.length; index += 2) {
    rows.push(commandButtons.slice(index, index + 2));
  }
  if (config.irisBotUrl) {
    rows.push([{ text: labels.iris ?? translate(locale, "irisButton"), url: config.irisBotUrl }]);
  }
  return { inline_keyboard: rows };
}

function getWelcomeText(config, locale) {
  return config.welcomeText ?? translate(locale, "welcome");
}

function parseCommand(text) {
  const match = text?.trim().match(
    /^(?:\/|:)(?:minecraft:)?([a-z][a-z0-9_]*)(?:@(\w+))?(?:\s+([\s\S]*))?$/i,
  );
  if (!match) return null;
  return {
    name: match[1].toLowerCase(),
    argument: match[3]?.trim() ?? "",
  };
}

export function createCaptchaChallenge() {
  const left = randomInt(1, 10);
  const right = randomInt(1, 10);
  const answer = left + right;
  const wrongAnswers = new Set();
  while (wrongAnswers.size < 3) {
    const offset = randomInt(-4, 5);
    const value = answer + offset;
    if (value !== answer && value > 0) wrongAnswers.add(value);
  }

  const choices = [answer, ...wrongAnswers];
  for (let index = choices.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1);
    [choices[index], choices[swapIndex]] = [choices[swapIndex], choices[index]];
  }

  return {
    question: `${left} + ${right} = ?`,
    answer,
    choices,
  };
}

function splitMessage(text) {
  const chunks = [];
  for (let offset = 0; offset < text.length; offset += MAX_MESSAGE_LENGTH) {
    chunks.push(text.slice(offset, offset + MAX_MESSAGE_LENGTH));
  }
  return chunks.length ? chunks : ["Пустой ответ."];
}

export function spinRoulette(locale = "ru") {
  const number = randomInt(37);
  return {
    number,
    color: translate(
      locale,
      number === 0 ? "green" : RED_ROULETTE_NUMBERS.has(number) ? "red" : "black",
    ),
  };
}

function rouletteKeyboard(locale) {
  return {
    inline_keyboard: [
      [{ text: translate(locale, "spinAgainButton"), callback_data: "roulette" }],
      [{ text: translate(locale, "homeButton"), callback_data: "home" }],
    ],
  };
}

function gamesKeyboard(locale) {
  return {
    inline_keyboard: [
      [{ text: translate(locale, "rouletteButton"), callback_data: "roulette" }],
      [
        { text: translate(locale, "diceButton"), callback_data: "dice" },
        { text: translate(locale, "dartsButton"), callback_data: "darts" },
      ],
      [
        { text: translate(locale, "footballButton"), callback_data: "football" },
        { text: translate(locale, "basketballButton"), callback_data: "basketball" },
      ],
      [{ text: translate(locale, "bowlingButton"), callback_data: "bowling" }],
      [{ text: translate(locale, "rpsButton"), callback_data: "rps" }],
      [{ text: translate(locale, "homeButton"), callback_data: "home" }],
    ],
  };
}

function rpsKeyboard(locale) {
  return {
    inline_keyboard: [[
      { text: "🪨", callback_data: "rps:rock" },
      { text: "📄", callback_data: "rps:paper" },
      { text: "✂️", callback_data: "rps:scissors" },
    ]],
  };
}

function playRockPaperScissors(playerChoice, locale) {
  const botChoice = RPS_CHOICES[randomInt(RPS_CHOICES.length)];
  const difference = (RPS_CHOICES.indexOf(playerChoice) - RPS_CHOICES.indexOf(botChoice) + 3) % 3;
  const outcome = difference === 0 ? "rpsDraw" : difference === 1 ? "rpsWon" : "rpsLost";
  return translate(locale, "rpsResult", {
    player: { rock: "🪨", paper: "📄", scissors: "✂️" }[playerChoice],
    bot: { rock: "🪨", paper: "📄", scissors: "✂️" }[botChoice],
    outcome: translate(locale, outcome),
  });
}

async function sendRouletteResult(telegram, chatId, locale) {
  const result = spinRoulette(locale);
  await telegram.sendMessage(
    chatId,
    translate(locale, "rouletteResult", { number: result.number, color: result.color }),
    rouletteKeyboard(locale),
  );
}

async function sendLongMessage(telegram, chatId, text) {
  for (const chunk of splitMessage(text)) {
    await telegram.sendMessage(chatId, chunk);
  }
}

async function deliverTicketReply(telegram, message, config, locale) {
  if (!isAdmin(message.from.id, config.adminIds) || !message.reply_to_message?.text) {
    return false;
  }
  const ticket = getTicketRequester(message.reply_to_message.text);
  if (!ticket) return false;
  const reply = message.text?.trim();
  if (!reply) {
    await telegram.sendMessage(message.chat.id, translate(locale, "ticketReplyPrompt"));
    return true;
  }
  config.stateStore?.updateTicket(ticket.ticketId, {
    status: "in_progress",
    assigneeId: message.from.id,
  });
  const requesterLocale = localeFor(ticket.languageCode);
  await telegram.sendMessage(
    ticket.requesterId,
    translate(requesterLocale, "ticketReplyToUser", { ticketId: ticket.ticketId, reply }),
  );
  await telegram.sendMessage(
    message.chat.id,
    translate(locale, "ticketReplySent", { ticketId: ticket.ticketId }),
  );
  return true;
}

export function ticketKeyboard(ticketId, status = "new") {
  const rows = [];
  if (status === "new") {
    rows.push([{ text: "Взять в работу", callback_data: `ticket:start:${ticketId}` }]);
  }
  if (status !== "resolved") {
    rows.push([{ text: "Решена", callback_data: `ticket:resolve:${ticketId}` }]);
  }
  rows.push([{ text: "Список заявок", callback_data: "ticket:list" }]);
  return { inline_keyboard: rows };
}

function formatTicket(ticket) {
  const labels = { new: "Новая", in_progress: "В работе", resolved: "Решена" };
  return [
    `Заявка ${ticket.id}`,
    `Статус: ${labels[ticket.status] ?? ticket.status}`,
    ticket.assigneeId ? `Оператор: ${ticket.assigneeId}` : "Оператор: не назначен",
  ].join("\n");
}

async function submitTicket(telegram, message, config, locale) {
  if (message.text.trim().length > MAX_REPORT_LENGTH) {
    await telegram.sendMessage(
      message.chat.id,
      translate(locale, "ticketTooLong", { limit: MAX_REPORT_LENGTH }),
    );
    return;
  }
  if (!allowUserRequest(message.from.id)) {
    await telegram.sendMessage(message.chat.id, translate(locale, "rateLimitExceeded"));
    return;
  }

  const ticketId = randomUUID().slice(0, 8).toUpperCase();
  const from = message.from;
  const requester = [
    from.username ? `@${from.username}` : [from.first_name, from.last_name].filter(Boolean).join(" "),
    `ID ${from.id}`,
  ].join(" · ");
  const ticketText = translate(locale, "ticketToAdmins", {
    requester,
    ticketId,
    userId: from.id,
    locale,
    body: message.text.trim(),
  });
  config.stateStore?.createTicket({
    id: ticketId,
    requesterId: from.id,
    text: message.text.trim(),
  });

  const results = await Promise.allSettled(
    [...config.adminIds].map((adminId) =>
      telegram.sendMessage(adminId, `${ticketText}\n\nСтатус: Новая`, ticketKeyboard(ticketId, "new")),
    ),
  );
  if (results.every((result) => result.status === "rejected")) {
    throw new Error("Could not deliver the support ticket to any configured admin");
  }
  await telegram.sendMessage(
    message.chat.id,
    translate(locale, "ticketSent", { ticketId }),
    mainMenu(config, locale),
  );
}

async function answerQuestion(telegram, ai, message, prompt, provider = "auto", locale) {
  if (prompt.length > MAX_PROMPT_LENGTH) {
    await telegram.sendMessage(
      message.chat.id,
      translate(locale, "questionTooLong", { limit: MAX_PROMPT_LENGTH }),
    );
    return;
  }
  if (!allowUserRequest(message.from.id)) {
    await telegram.sendMessage(message.chat.id, translate(locale, "rateLimitExceeded"));
    return;
  }
  const result = await ai.ask(prompt, provider, locale);
  await sendLongMessage(telegram, message.chat.id, `[${result.provider}]\n\n${result.text}`);
}

function formatCommandList(config, chatType, locale) {
  const builtInCommands = chatType === "private"
    ? [
        [":ask <question>", translate(locale, "helpAsk")],
        [":hf <question>", translate(locale, "helpHf")],
        [":report <description>", translate(locale, "helpReport")],
        [":commands", translate(locale, "helpCommands")],
        [":privacy", translate(locale, "helpPrivacy")],
        [":menu", translate(locale, "helpMenu")],
        [":dashboard", "панель оператора"],
        [":tickets", "очередь заявок"],
        [":stats", translate(locale, "statsButton")],
        [":games", translate(locale, "gamesPrompt")],
        [":dice", translate(locale, "diceButton")],
        [":darts", translate(locale, "dartsButton")],
        [":football", translate(locale, "footballButton")],
        [":basketball", translate(locale, "basketballButton")],
        [":bowling", translate(locale, "bowlingButton")],
        [":rps", translate(locale, "rpsButton")],
      ]
    : chatType === "public_group"
      ? [
          ["/commands", translate(locale, "helpCommands")],
          ["/party", "создать пати-лобби с квизом"],
          ["/quiz", "то же, что /party"],
          ["/mafia", "создать игру «Мафия» в группе"],
          ["/games", translate(locale, "gamesPrompt")],
          ["/dice", translate(locale, "diceButton")],
          ["/darts", translate(locale, "dartsButton")],
          ["/football", translate(locale, "footballButton")],
          ["/basketball", translate(locale, "basketballButton")],
          ["/bowling", translate(locale, "bowlingButton")],
          ["/rps", translate(locale, "rpsButton")],
          ["/roulette", "запустить рулетку без ставок"],
          ["/stats", translate(locale, "statsButton")],
          ["/privacy", translate(locale, "helpPrivacy")],
        ]
    : [
        [":modhelp", translate(locale, "groupModHelp")],
        [":modpanel", translate(locale, "groupModPanel")],
        [":poll Вопрос | Вариант 1 | Вариант 2", "создать общий опрос"],
        [":pin", "закрепить сообщение, на которое ответили"],
        [":unpin", "открепить закреплённое сообщение"],
        [":ban <user_id>", translate(locale, "groupBan")],
        [":unban <user_id>", translate(locale, "groupUnban")],
        [":mute <user_id> <minutes>", translate(locale, "groupMute")],
        [":delete", translate(locale, "groupDelete")],
        [":user <user_id>", translate(locale, "groupUser")],
        [":warn <user_id> [reason]", "выдать предупреждение"],
        [":warnings <user_id>", "показать предупреждения"],
        [":unwarn <user_id>", "снять одно предупреждение"],
        [":mafia", "создать игру «Мафия» в группе"],
        [":party", "создать пати-лобби с настройками и квизом"],
        [":quiz", "то же, что :party"],
        [":dice", translate(locale, "diceButton")],
        [":darts", translate(locale, "dartsButton")],
        [":football", translate(locale, "footballButton")],
        [":basketball", translate(locale, "basketballButton")],
        [":bowling", translate(locale, "bowlingButton")],
        [":rps", translate(locale, "rpsButton")],
        ...(config.irisBotId ? [[":irischeck <user_id>", translate(locale, "groupIris")]] : []),
        [":games", translate(locale, "gamesPrompt")],
        [":stats", translate(locale, "statsButton")],
      ];
  return [
    translate(locale, "commandsTitle"),
    chatType === "public_group"
      ? "В обычной группе используйте /команда; Telegram может не передать боту команды с двоеточием."
      : "Основной формат: :команда (например, :minecraft:party). Также работают /команда и /minecraft:команда.",
    ...builtInCommands.map(([name, description]) => `${name} — ${description}`),
    ...(chatType === "public_group" ? [] : config.customCommands ?? []).map(
      ({ name, description }) => `:${name} — ${description}`,
    ),
  ].join("\n");
}

export function dashboardKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: "Состояние", callback_data: "dashboard:status" },
        { text: "Бюджет AI", callback_data: "dashboard:budget" },
      ],
      [{ text: "Компоненты", callback_data: "dashboard:sources" }],
    ],
  };
}

export function formatDashboard(config) {
  const snapshot = config.stateStore?.snapshot();
  if (!snapshot) return "Постоянное состояние недоступно.";
  return [
    "Панель оператора",
    "",
    `• Повторяющиеся тексты: ${snapshot.dedupeKeys}`,
    `• Активные записи предупреждений: ${snapshot.warnings}`,
    `• Заявки в очереди: ${snapshot.tickets ?? 0}`,
    `• Сессии «Мафия»: ${snapshot.mafiaGames ?? 0}`,
    `• Пати-сессии: ${snapshot.partyGames ?? 0}`,
    `• Пользователи с отметками флуда: ${snapshot.floodStrikeUsers ?? 0}`,
    `• Gemini за ${snapshot.budgetDate}: ${snapshot.usedToday}/${config.geminiDailyCap ?? 100}`,
  ].join("\n");
}

function formatPrivacyNotice(config, locale = "ru") {
  const askProvider = config.geminiApiKey ? "Gemini" : "Hugging Face Space";
  return [
    translate(locale, "privacyTitle"),
    translate(locale, "privacyAsk", { provider: askProvider }),
    translate(locale, config.hfSpaceApiUrl ? "privacyHf" : "privacyNoHf"),
    translate(locale, "privacyReport"),
    translate(locale, "privacyTickets"),
    translate(locale, "privacyModeration"),
    translate(locale, "privacyUser"),
    ...(config.irisBotId ? [translate(locale, "privacyIris")] : []),
    translate(locale, "privacyNoDossier"),
  ].join("\n");
}

export function getCommandMenus(config, locale = "en") {
  const customCommands = (config.customCommands ?? []).map(({ name, description }) => ({
    command: name,
    description,
  }));
  return {
    private: [
      { command: "start", description: translate(locale, "welcome") },
      { command: "help", description: translate(locale, "commandsTitle") },
      { command: "sources", description: "Open-source components and licenses" },
      { command: "dashboard", description: "Панель оператора" },
      { command: "tickets", description: "Очередь заявок" },
      { command: "stats", description: translate(locale, "statsButton") },
      { command: "menu", description: translate(locale, "helpMenu") },
      { command: "panel", description: translate(locale, "helpMenu") },
      { command: "ask", description: translate(locale, "askButton") },
      { command: "hf", description: translate(locale, "helpHf") },
      { command: "report", description: translate(locale, "reportButton") },
      { command: "games", description: translate(locale, "gamesButton") },
      { command: "roulette", description: translate(locale, "rouletteButton") },
      { command: "dice", description: translate(locale, "diceButton") },
      { command: "darts", description: translate(locale, "dartsButton") },
      { command: "football", description: translate(locale, "footballButton") },
      { command: "basketball", description: translate(locale, "basketballButton") },
      { command: "bowling", description: translate(locale, "bowlingButton") },
      { command: "rps", description: translate(locale, "rpsButton") },
      { command: "commands", description: translate(locale, "commandsTitle") },
      { command: "privacy", description: translate(locale, "privacyButton") },
      { command: "status", description: "Состояние бота" },
      { command: "budget", description: "Суточный лимит Gemini" },
      { command: "clear", description: "Очистить состояние" },
      ...customCommands,
    ],
    group: [
      { command: "modhelp", description: translate(locale, "groupModHelp") },
      { command: "modpanel", description: translate(locale, "groupModPanel") },
      { command: "poll", description: "Создать опрос в группе" },
      { command: "pin", description: "Закрепить ответное сообщение" },
      { command: "unpin", description: "Открепить сообщение" },
      { command: "ban", description: translate(locale, "groupBan") },
      { command: "unban", description: translate(locale, "groupUnban") },
      { command: "mute", description: translate(locale, "groupMute") },
      { command: "warn", description: "Выдать предупреждение" },
      { command: "warnings", description: "Показать предупреждения" },
      { command: "unwarn", description: "Снять предупреждение" },
      ...(config.irisBotId ? [{ command: "irischeck", description: translate(locale, "groupIris") }] : []),
      { command: "delete", description: translate(locale, "groupDelete") },
      { command: "user", description: translate(locale, "groupUser") },
      { command: "mafia", description: "Начать игру «Мафия» в группе" },
      { command: "party", description: "Создать лобби группового квиза" },
      { command: "quiz", description: "Открыть пати-квиз" },
      { command: "commands", description: translate(locale, "commandsTitle") },
      { command: "stats", description: translate(locale, "statsButton") },
      { command: "privacy", description: translate(locale, "privacyButton") },
      { command: "games", description: translate(locale, "gamesButton") },
      { command: "roulette", description: translate(locale, "rouletteButton") },
      { command: "dice", description: translate(locale, "diceButton") },
      { command: "darts", description: translate(locale, "dartsButton") },
      { command: "football", description: translate(locale, "footballButton") },
      { command: "basketball", description: translate(locale, "basketballButton") },
      { command: "bowling", description: translate(locale, "bowlingButton") },
      { command: "rps", description: translate(locale, "rpsButton") },
      ...customCommands,
    ],
    publicGroup: [
      { command: "commands", description: translate(locale, "commandsTitle") },
      { command: "party", description: "Создать пати-квиз" },
      { command: "quiz", description: "Открыть пати-квиз" },
      { command: "mafia", description: "Начать игру «Мафия» в группе" },
      { command: "games", description: translate(locale, "gamesButton") },
      { command: "roulette", description: translate(locale, "rouletteButton") },
      { command: "dice", description: translate(locale, "diceButton") },
      { command: "darts", description: translate(locale, "dartsButton") },
      { command: "football", description: translate(locale, "footballButton") },
      { command: "basketball", description: translate(locale, "basketballButton") },
      { command: "bowling", description: translate(locale, "bowlingButton") },
      { command: "rps", description: translate(locale, "rpsButton") },
      { command: "stats", description: translate(locale, "statsButton") },
      { command: "privacy", description: translate(locale, "privacyButton") },
    ],
  };
}

async function handleCustomCommand(telegram, message, config, locale) {
  const command = parseCommand(message.text);
  if (!command) return false;

  const { name } = command;
  const isModerationGroup = String(message.chat.id) === config.moderationChatId;
  if (
    message.chat.type !== "private" &&
    !isModerationGroup &&
    !PUBLIC_GROUP_COMMANDS.has(name)
  ) {
    return false;
  }
  if (name === "games") {
    await telegram.sendMessage(
      message.chat.id,
      translate(locale, "gamesPrompt"),
      gamesKeyboard(locale),
    );
    return true;
  }
  if (name === "stats") {
    await telegram.sendMessage(
      message.chat.id,
      config.statsPageUrl
        ? config.statsPageUrl
        : translate(locale, "statsUnavailable"),
    );
    return true;
  }
  if (name === "rps") {
    await telegram.sendMessage(message.chat.id, translate(locale, "rpsPrompt"), rpsKeyboard(locale));
    return true;
  }
  if (name === "roulette") {
    await sendRouletteResult(telegram, message.chat.id, locale);
    return true;
  }
  if (Object.hasOwn(ANIMATED_GAMES, name)) {
    await telegram.sendDice(message.chat.id, ANIMATED_GAMES[name]);
    return true;
  }
  if (name === "privacy") {
    await sendLongMessage(telegram, message.chat.id, formatPrivacyNotice(config, locale));
    return true;
  }
  if (name === "commands" || (name === "help" && message.chat.type !== "private")) {
    await sendLongMessage(
      telegram,
      message.chat.id,
      formatCommandList(
        config,
        message.chat.type === "private"
          ? "private"
          : isModerationGroup
            ? "group"
            : "public_group",
        locale,
      ),
    );
    return true;
  }
  const customCommand = config.customCommands?.find((item) => item.name === name);
  if (!customCommand) return false;

  const response = name === "rules" && config.rulesPageUrl
    ? `${customCommand.response}\n\nПолная версия правил: ${config.rulesPageUrl}`
    : customCommand.response;
  await sendLongMessage(telegram, message.chat.id, response);
  return true;
}

function hasTelegramRight(member, right) {
  return member.status === "creator" || (member.status === "administrator" && member[right] === true);
}

function warningKey(chatId, userId) {
  return `${chatId}:${userId}`;
}

async function handleFloodAutoBan(telegram, message, config) {
  if (
    !config.autoBanEnabled ||
    !message.from ||
    config.adminIds?.has(String(message.from.id))
  ) return;

  const stateStore = config.stateStore;
  if (!stateStore?.recordFloodIncident || !stateStore.clearFloodIncidents) {
    console.error("Flood auto-ban is enabled but persistent incident tracking is unavailable");
    return;
  }
  const incident = stateStore.recordFloodIncident(message.chat.id, message.from.id);
  if (!incident.recorded || incident.count < config.autoBanStrikes) return;

  try {
    const target = await telegram.getChatMember(message.chat.id, message.from.id);
    if (target.status === "creator" || target.status === "administrator") {
      stateStore.clearFloodIncidents(message.chat.id, message.from.id);
      console.warn(`Flood auto-ban skipped for group administrator ${message.from.id}`);
      return;
    }
    if (target.status !== "member" && !(target.status === "restricted" && target.is_member)) {
      stateStore.clearFloodIncidents(message.chat.id, message.from.id);
      return;
    }

    const botMember = await telegram.getChatMember(message.chat.id, config.botUserId);
    if (!hasTelegramRight(botMember, "can_restrict_members")) {
      console.error("Flood auto-ban reached its strike threshold, but the bot lacks ban permissions");
      return;
    }

    const untilDate = Math.floor(Date.now() / 1000) + config.autoBanDurationMinutes * 60;
    await telegram.banChatMember(message.chat.id, message.from.id, untilDate);
    stateStore.clearFloodIncidents(message.chat.id, message.from.id);
    console.log(JSON.stringify({
      event: "moderation_action",
      action: "flood_auto_ban",
      chatId: message.chat.id,
      targetId: message.from.id,
      strikes: incident.count,
      durationMinutes: config.autoBanDurationMinutes,
    }));
    await telegram.sendMessage(
      message.chat.id,
      `Автобан: пользователь ${message.from.id} заблокирован на ${config.autoBanDurationMinutes} мин. после ${incident.count} повторных эпизодов флуда.`,
    );
  } catch (error) {
    console.error("Flood auto-ban failed:", error.message);
  }
}

async function handleWelcomeAndFlood(telegram, message, config) {
  if (String(message.chat.id) !== config.moderationChatId) return;

  if (message.new_chat_members?.length) {
    for (const member of message.new_chat_members) {
      if (member.is_bot) continue;
      const name = [member.first_name, member.last_name].filter(Boolean).join(" ") || "участник";
      if (!config.captchaEnabled) {
        if (config.welcomeEnabled) {
          await telegram.sendMessage(
            message.chat.id,
            `Добро пожаловать, ${name}!\n${config.welcomeText ?? "Пожалуйста, соблюдайте правила группы."}`,
          );
        }
        continue;
      }

      const challenge = createCaptchaChallenge();
      const nonce = randomUUID();
      pendingCaptchas.set(nonce, {
        chatId: message.chat.id,
        userId: member.id,
        answer: challenge.answer,
        expiresAt: Date.now() + (config.captchaTtlSeconds ?? 300) * 1000,
      });
      const permissions = {
        can_send_messages: false,
        can_send_audios: false,
        can_send_documents: false,
        can_send_photos: false,
        can_send_videos: false,
        can_send_video_notes: false,
        can_send_voice_notes: false,
        can_send_polls: false,
        can_send_other_messages: false,
        can_add_web_page_previews: false,
      };
      try {
        await telegram.restrictChatMember(
          message.chat.id,
          member.id,
          permissions,
          Math.floor(Date.now() / 1000) + (config.captchaTtlSeconds ?? 300),
        );
        await telegram.sendMessage(
          message.chat.id,
          `Добро пожаловать, ${name}! Пройдите CAPTCHA за 5 минут:\n<b>${challenge.question}</b>`,
          {
            inline_keyboard: [
              challenge.choices.map((choice) => ({
                text: String(choice),
                callback_data: `captcha:${nonce}:${choice}`,
              })),
            ],
          },
        );
      } catch (error) {
        pendingCaptchas.delete(nonce);
        await telegram.sendMessage(
          message.chat.id,
          `Добро пожаловать, ${name}! CAPTHA не была включена: боту нужно право «Ограничивать участников».`,
        );
      }
    }
  }

  if (!message.from || message.from.is_bot) return;

  if (config.floodProtectionEnabled || config.autoBanEnabled) {
    const key = `${message.chat.id}:${message.from.id}`;
    const now = Date.now();
    const timestamps = (recentMessages.get(key) ?? []).filter((timestamp) => now - timestamp < 10_000);
    timestamps.push(now);
    recentMessages.set(key, timestamps);

    if (timestamps.length > 5) {
      recentMessages.set(key, timestamps.slice(-5));
      if (config.floodProtectionEnabled) {
        try {
          await telegram.deleteMessage(message.chat.id, message.message_id);
        } catch (error) {
          console.warn("Anti-flood could not delete message:", error.message);
        }
      }
      if (config.autoBanEnabled) await handleFloodAutoBan(telegram, message, config);
    }

    if (recentMessages.size > 10_000) {
      for (const [trackedKey, trackedTimestamps] of recentMessages) {
        if (!trackedTimestamps.some((timestamp) => now - timestamp < 10_000)) {
          recentMessages.delete(trackedKey);
        }
        if (recentMessages.size <= 10_000) break;
      }
    }
  }

  if (config.duplicateDetectionEnabled && message.text && !parseCommand(message.text)) {
    if (config.stateStore) {
      const duplicate = config.stateStore.recordText(message.text);
      if (duplicate.duplicate) {
        await telegram.sendMessage(
          message.chat.id,
          `[flagged] Обнаружен повторяющийся текст. Дублей/репортов: ${duplicate.reportsCount}`,
          undefined,
        );
      }
    }
  }
}

function moderationPanelKeyboard(config) {
  const rows = [
    [
      { text: "Бан", callback_data: "modpanel:ban" },
      { text: "Разбан", callback_data: "modpanel:unban" },
    ],
    [
      { text: "Мут", callback_data: "modpanel:mute" },
      { text: "Профиль", callback_data: "modpanel:user" },
    ],
    [{ text: "Удалить по ответу", callback_data: "modpanel:delete" }],
  ];
  if (config.irisBotId) {
    rows.push([{ text: "Проверка Iris", callback_data: "modpanel:irischeck" }]);
  }
  return { inline_keyboard: rows };
}

function isTelegramAdmin(member) {
  return member.status === "creator" || member.status === "administrator";
}

async function logModerationAction(telegram, action, message, targetId, detail = "") {
  const timestamp = new Date().toISOString();
  console.log(
    JSON.stringify({
      event: "moderation_action",
      timestamp,
      action,
      chatId: message.chat.id,
      moderatorId: message.from.id,
      targetId,
      ...(detail ? { detail } : {}),
    }),
  );
  const actionLabels = {
    ban: "заблокировал участника",
    delete: "удалил сообщение",
    mute: "ограничил участника",
    unban: "снял блокировку",
    warn: "выдал предупреждение",
    unwarn: "снял предупреждение",
  };
  const moderatorName = [message.from.first_name, message.from.last_name].filter(Boolean).join(" ");
  const moderator = `${moderatorName || "Администратор"} (ID ${message.from.id})`;
  const target = targetId === null ? "сообщение" : `пользователь с ID ${targetId}`;
  const lines = [
    "Журнал модерации",
    "",
    `• Время: ${timestamp}`,
    `• Действие: ${actionLabels[action]}`,
    `• Модератор: ${moderator}`,
    `• Цель: ${target}`,
  ];
  if (detail) lines.push(`• Детали: ${detail}`);
  await telegram.sendMessage(
    message.chat.id,
    lines.join("\n"),
  );
}

async function requestModerationConfirmation(telegram, message, action, targetId, extra = 0, notice = "") {
  const labels = {
    ban: `Заблокировать пользователя ${targetId}?`,
    delete: "Удалить выбранное сообщение?",
    mute: `Ограничить пользователя ${targetId} на ${extra} мин.?`,
    unban: `Снять блокировку с пользователя ${targetId}?`,
  };
  const confirmData = `mod:confirm:${action}:${targetId}:${extra}:${message.from.id}`;
  const cancelData = `mod:cancel:${message.from.id}`;
  if (confirmData.length > 64 || cancelData.length > 64) {
    throw new Error("Moderation confirmation payload exceeds Telegram callback_data limit");
  }
  await telegram.sendMessage(message.chat.id, `${notice ? `${notice}\n\n` : ""}${labels[action]}`, {
    inline_keyboard: [[
      { text: "Подтвердить", callback_data: confirmData },
      { text: "Отмена", callback_data: cancelData },
    ]],
  });
}

async function handleModerationCommand(telegram, message, config, iris) {
  if (
    String(message.chat.id) !== config.moderationChatId ||
    !["group", "supergroup"].includes(message.chat.type)
  ) {
    return false;
  }

  const text = message.text?.trim();
  const command = parseCommand(text);
  if (!command) return false;

  const { name, argument } = command;
  if (!["modhelp", "modpanel", "poll", "pin", "unpin", "ban", "unban", "mute", "delete", "user", "warn", "warnings", "unwarn", "irischeck"].includes(name)) {
    return false;
  }

  if (name === "modhelp") {
    const irisCommand = config.irisBotId
      ? "\n:irischeck <user_id> — проверить флаги Iris и запросить подтверждение бана при наличии spam/scam"
      : "";
    await telegram.sendMessage(
      message.chat.id,
      `Команды модератора:\n:poll Вопрос | Вариант 1 | Вариант 2\n:pin — закрепить сообщение, на которое вы ответили\n:unpin — открепить закреплённое сообщение\n:ban <user_id>\n:unban <user_id>\n:mute <user_id> <минуты>\n:warn <user_id> [причина]\n:warnings <user_id>\n:unwarn <user_id>\n:delete — удалить сообщение, на которое вы ответили\n:user <user_id>${irisCommand}\nДоступны только в настроенной группе при наличии соответствующих прав Telegram.`,
    );
    return true;
  }

  if (!isAdmin(message.from.id, config.adminIds)) {
    await telegram.sendMessage(message.chat.id, "Команда доступна только администраторам поддержки.");
    return true;
  }

  if (name === "poll") {
    const parts = argument.split("|").map((part) => part.trim()).filter(Boolean);
    if (parts.length < 3) {
      await telegram.sendMessage(
        message.chat.id,
        "Использование: :poll Вопрос | Вариант 1 | Вариант 2",
      );
      return true;
    }
    const [question, ...options] = parts;
    if (question.length > 300 || options.length > 10 || options.some((option) => option.length > 100)) {
      await telegram.sendMessage(
        message.chat.id,
        "Вопрос до 300 символов, от 2 до 10 вариантов до 100 символов.",
      );
      return true;
    }
    await telegram.sendPoll(message.chat.id, question, options);
    return true;
  }

  if (name === "pin" || name === "unpin") {
    const actor = await telegram.getChatMember(message.chat.id, message.from.id);
    if (!isTelegramAdmin(actor)) {
      await telegram.sendMessage(message.chat.id, "Закреплять может только администратор Telegram этой группы.");
      return true;
    }
    const botMember = await telegram.getChatMember(message.chat.id, config.botUserId);
    if (!hasTelegramRight(botMember, "can_pin_messages")) {
      await telegram.sendMessage(message.chat.id, "Боту нужно выдать право Telegram «Закреплять сообщения».");
      return true;
    }
    if (name === "pin") {
      if (!message.reply_to_message?.message_id) {
        await telegram.sendMessage(message.chat.id, "Ответьте командой :pin на сообщение, которое нужно закрепить.");
        return true;
      }
      await telegram.pinChatMessage(message.chat.id, message.reply_to_message.message_id);
      await telegram.sendMessage(message.chat.id, "Сообщение закреплено.");
    } else {
      await telegram.unpinChatMessage(
        message.chat.id,
        message.reply_to_message?.message_id,
      );
      await telegram.sendMessage(message.chat.id, "Сообщение откреплено.");
    }
    return true;
  }

  if (name === "modpanel") {
    const actor = await telegram.getChatMember(message.chat.id, message.from.id);
    if (!isTelegramAdmin(actor)) {
      await telegram.sendMessage(message.chat.id, "Панель доступна только администраторам Telegram этой группы.");
      return true;
    }
    await telegram.sendMessage(message.chat.id, "Панель модерации — выберите действие:", moderationPanelKeyboard(config));
    return true;
  }

  if (name === "delete") {
    if (argument || !message.reply_to_message) {
      await telegram.sendMessage(message.chat.id, "Ответьте командой :delete на сообщение, которое нужно удалить.");
      return true;
    }

    const actor = await telegram.getChatMember(message.chat.id, message.from.id);
    if (!hasTelegramRight(actor, "can_delete_messages")) {
      await telegram.sendMessage(message.chat.id, "У вас нет права Telegram «Удалять сообщения» в этой группе.");
      return true;
    }
    const botMember = await telegram.getChatMember(message.chat.id, config.botUserId);
    if (!hasTelegramRight(botMember, "can_delete_messages")) {
      await telegram.sendMessage(message.chat.id, "Боту нужно выдать право Telegram «Удалять сообщения».");
      return true;
    }
    await requestModerationConfirmation(
      telegram,
      message,
      "delete",
      message.reply_to_message.message_id,
      message.reply_to_message.from?.id ?? 0,
    );
    return true;
  }

  const parts = argument.split(/\s+/).filter(Boolean);
  const rawTargetId = parts.shift();
  const targetId = Number(rawTargetId);
  if (!rawTargetId || !/^\d+$/.test(rawTargetId) || !Number.isSafeInteger(targetId)) {
    await telegram.sendMessage(
      message.chat.id,
      name === "mute"
        ? "Использование: :mute <user_id> <минуты>"
        : `Использование: :${name} <user_id>`,
    );
    return true;
  }
  if (targetId === message.from.id || targetId === config.botUserId) {
    await telegram.sendMessage(message.chat.id, "Нельзя применить эту команду к себе или боту.");
    return true;
  }

  const actor = await telegram.getChatMember(message.chat.id, message.from.id);
  if (!isTelegramAdmin(actor)) {
    await telegram.sendMessage(message.chat.id, "Ваш статус администратора Telegram в этой группе не подтверждён.");
    return true;
  }
  const botMember = await telegram.getChatMember(message.chat.id, config.botUserId);
  if (!isTelegramAdmin(botMember)) {
    await telegram.sendMessage(message.chat.id, "Бот не является администратором этой группы.");
    return true;
  }

  const target = await telegram.getChatMember(message.chat.id, targetId);
  if (target.status === "creator" || target.status === "administrator") {
    await telegram.sendMessage(message.chat.id, "Нельзя применить эту команду к администратору или владельцу группы.");
    return true;
  }

  if (name === "user") {
    if (parts.length) {
      await telegram.sendMessage(message.chat.id, "Использование: :user <user_id>");
      return true;
    }
    const identity = target.user;
    const displayName = [identity.first_name, identity.last_name].filter(Boolean).join(" ");
    await telegram.sendMessage(
      message.chat.id,
      `ID: ${identity.id}\nИмя: ${displayName || "не указано"}\nUsername: ${identity.username ? `@${identity.username}` : "не указан"}\nСтатус: ${target.status}`,
    );
    return true;
  }

  if (name === "warnings" || name === "unwarn" || name === "warn") {
    if (name === "warnings" && parts.length) {
      await telegram.sendMessage(message.chat.id, "Использование: :warnings <user_id>");
      return true;
    }
    const key = warningKey(message.chat.id, targetId);
    const count = config.stateStore
      ? config.stateStore.getWarnings(message.chat.id, targetId)
      : warningCounts.get(key) ?? 0;

    if (name === "warnings") {
      await telegram.sendMessage(message.chat.id, `У пользователя ${targetId}: ${count} предупреждений.`);
      return true;
    }
    if (name === "unwarn") {
      if (parts.length) {
        await telegram.sendMessage(message.chat.id, "Использование: :unwarn <user_id>");
        return true;
      }
      if (count === 0) {
        await telegram.sendMessage(message.chat.id, "У пользователя нет предупреждений.");
        return true;
      }
      const nextCount = count - 1;
      if (config.stateStore) {
        config.stateStore.setWarnings(message.chat.id, targetId, nextCount);
      } else if (nextCount) {
        warningCounts.set(key, nextCount);
      } else {
        warningCounts.delete(key);
      }
      await logModerationAction(
        telegram,
        "unwarn",
        message,
        targetId,
        `осталось предупреждений: ${nextCount}`,
      );
      return true;
    }

    if (!hasTelegramRight(actor, "can_restrict_members")) {
      await telegram.sendMessage(message.chat.id, "У вас нет права Telegram «Блокировать пользователей» в этой группе.");
      return true;
    }
    if (!hasTelegramRight(botMember, "can_restrict_members")) {
      await telegram.sendMessage(message.chat.id, "Боту нужно выдать право Telegram «Блокировать пользователей».");
      return true;
    }
    if (target.status !== "member" && !(target.status === "restricted" && target.is_member)) {
      await telegram.sendMessage(message.chat.id, "Предупреждать можно только участника этой группы.");
      return true;
    }

    const nextCount = count + 1;
    if (config.stateStore) {
      config.stateStore.setWarnings(message.chat.id, targetId, nextCount);
    } else {
      warningCounts.set(key, nextCount);
    }
    const reason = parts.join(" ").trim();
    const reasonDetail = reason ? `Причина: ${reason}` : "Причина не указана";
    if (nextCount >= 3 && config.autoMuteEnabled) {
      const permissions = {
        can_send_messages: false,
        can_send_audios: false,
        can_send_documents: false,
        can_send_photos: false,
        can_send_videos: false,
        can_send_video_notes: false,
        can_send_polls: false,
        can_send_other_messages: false,
        can_add_web_page_previews: false,
      };
      await telegram.restrictChatMember(
        message.chat.id,
        targetId,
        permissions,
        Math.floor(Date.now() / 1000) + 10 * 60,
      );
      if (config.stateStore) {
        config.stateStore.setWarnings(message.chat.id, targetId, 0);
      } else {
        warningCounts.delete(key);
      }
      await logModerationAction(
        telegram,
        "warn",
        message,
        targetId,
        `${reasonDetail}; лимит 3 достигнут — пользователь ограничен на 10 мин.`,
      );
    } else {
      await logModerationAction(
        telegram,
        "warn",
        message,
        targetId,
        `${reasonDetail}; предупреждений: ${nextCount}/3${nextCount >= 3 ? "; авто-мут выключен" : ""}`,
      );
    }
    return true;
  }

  if (name === "irischeck") {
    if (parts.length) {
      await telegram.sendMessage(message.chat.id, "Использование: :irischeck <user_id>");
      return true;
    }
    if (!iris?.configured) {
      await telegram.sendMessage(message.chat.id, "Iris Connect не настроен. Проверка недоступна.");
      return true;
    }
    let flags;
    try {
      flags = await iris.checkSpam(targetId);
    } catch (error) {
      console.error("Iris spam check failed:", error.message);
      await telegram.sendMessage(message.chat.id, "Не удалось получить проверку Iris. Проверьте подключение и доступность API.");
      return true;
    }

    await telegram.sendMessage(
      message.chat.id,
      `Проверка Iris для ID ${targetId}: spam — ${flags.is_spam ? "да" : "нет"}, scam — ${flags.is_scam ? "да" : "нет"}, ignore — ${flags.is_ignore ? "да" : "нет"}. Флаги могут ошибаться.`,
    );
    if (flags.is_spam || flags.is_scam) {
      await requestModerationConfirmation(
        telegram,
        message,
        "ban",
        targetId,
        1,
        "Iris отметил пользователя как spam/scam. Это сигнал для проверки, а не доказательство.",
      );
    }
    return true;
  }

  if (name === "mute") {
    const minutes = Number(parts[0]);
    if (
      parts.length !== 1 ||
      !/^\d+$/.test(parts[0]) ||
      !Number.isSafeInteger(minutes) ||
      minutes < 1 ||
      minutes > 10080
    ) {
      await telegram.sendMessage(message.chat.id, "Укажите срок от 1 до 10080 минут. Пример: /mute 123456 60");
      return true;
    }
    if (!hasTelegramRight(actor, "can_restrict_members")) {
      await telegram.sendMessage(message.chat.id, "У вас нет права Telegram «Блокировать пользователей» в этой группе.");
      return true;
    }
    if (!hasTelegramRight(botMember, "can_restrict_members")) {
      await telegram.sendMessage(message.chat.id, "Боту нужно выдать право Telegram «Блокировать пользователей».");
      return true;
    }
    if (target.status !== "member") {
      await telegram.sendMessage(message.chat.id, "Ограничить можно только участника без действующих ограничений.");
      return true;
    }
    await requestModerationConfirmation(telegram, message, "mute", targetId, minutes);
    return true;
  }

  if (parts.length) {
    await telegram.sendMessage(message.chat.id, `Использование: :${name} <user_id>`);
    return true;
  }
  if (!hasTelegramRight(actor, "can_restrict_members")) {
    await telegram.sendMessage(message.chat.id, "У вас нет права Telegram «Блокировать пользователей» в этой группе.");
    return true;
  }
  if (!hasTelegramRight(botMember, "can_restrict_members")) {
    await telegram.sendMessage(message.chat.id, "Боту нужно выдать право Telegram «Блокировать пользователей».");
    return true;
  }

  if (name === "ban") {
    if (target.status !== "member" && !(target.status === "restricted" && target.is_member)) {
      await telegram.sendMessage(message.chat.id, "Можно заблокировать только участника этой группы.");
      return true;
    }
    await requestModerationConfirmation(telegram, message, "ban", targetId);
    return true;
  }

  if (target.status !== "kicked") {
    await telegram.sendMessage(message.chat.id, "Пользователь не находится в списке заблокированных.");
    return true;
  }
  await requestModerationConfirmation(telegram, message, "unban", targetId);
  return true;
}

async function handleModerationPanelCallback(telegram, query, config) {
  const action = query.data.slice("modpanel:".length);
  const chat = query.message?.chat;
  const allowedActions = ["ban", "unban", "mute", "delete", "user", "irischeck"];
  if (
    !chat ||
    String(chat.id) !== config.moderationChatId ||
    !["group", "supergroup"].includes(chat.type) ||
    !allowedActions.includes(action) ||
    (action === "irischeck" && !config.irisBotId)
  ) {
    await telegram.answerCallbackQuery(query.id, "Действие недоступно.", true);
    return;
  }
  if (!isAdmin(query.from.id, config.adminIds)) {
    await telegram.answerCallbackQuery(query.id, "Панель доступна только операторам.", true);
    return;
  }

  const actor = await telegram.getChatMember(chat.id, query.from.id);
  if (!isTelegramAdmin(actor)) {
    await telegram.answerCallbackQuery(query.id, "Нужны права администратора Telegram.", true);
    return;
  }
  await telegram.answerCallbackQuery(query.id);

  const key = `${chat.id}:${query.from.id}`;
  pendingModerationAction.set(key, action);
  const instructions = {
    ban: "Отправьте Telegram ID участника для бана.",
    delete: "Ответьте на сообщение, которое нужно удалить. Затем подтвердите действие.",
    irischeck: "Отправьте Telegram ID для проверки Iris.",
    mute: "Отправьте Telegram ID и длительность в минутах через пробел, например: 123456 60.",
    unban: "Отправьте Telegram ID для разблокировки.",
    user: "Отправьте Telegram ID участника для просмотра профиля.",
  };
  await telegram.sendMessage(chat.id, instructions[action] + "\n:cancel — отменить ввод.");
}

async function handlePendingModerationInput(telegram, message, config, iris) {
  const key = `${message.chat.id}:${message.from.id}`;
  const action = pendingModerationAction.get(key);
  if (!action) return false;

  const input = message.text?.trim() ?? "";
  if (input === "/cancel" || input === ":cancel" || input.toLowerCase() === "cancel") {
    pendingModerationAction.delete(key);
    await telegram.sendMessage(message.chat.id, "Ввод отменён.");
    return true;
  }

  let commandText;
  if (action === "delete") {
    if (!message.reply_to_message) {
      await telegram.sendMessage(message.chat.id, "Для удаления ответьте на сообщение; ввод отменён.");
      pendingModerationAction.delete(key);
      return true;
    }
    commandText = ":delete";
  } else if (action === "mute") {
    if (!/^\d+\s+\d+$/.test(input)) {
      await telegram.sendMessage(message.chat.id, "Нужны только ID и минуты через пробел; ввод отменён.");
      pendingModerationAction.delete(key);
      return true;
    }
    commandText = `:mute ${input}`;
  } else {
    if (!/^\d+$/.test(input)) {
      await telegram.sendMessage(message.chat.id, "Нужен числовой Telegram ID; ввод отменён.");
      pendingModerationAction.delete(key);
      return true;
    }
    commandText = `:${action} ${input}`;
  }

  pendingModerationAction.delete(key);
  await handleModerationCommand(telegram, { ...message, text: commandText }, config, iris);
  return true;
}

async function handleOperationalCommand(telegram, message, config) {
  const command = parseCommand(message.text);
  if (!command) return false;

  const { name, argument } = command;
  if (!["status", "budget", "clear"].includes(name)) return false;
  if (!isAdmin(message.from.id, config.adminIds)) {
    await telegram.sendMessage(message.chat.id, "Команда доступна только администраторам.");
    return true;
  }

  const state = config.stateStore;
  if (!state) {
    await telegram.sendMessage(message.chat.id, "Постоянное состояние недоступно.");
    return true;
  }

  if (name === "status") {
    const snapshot = state.snapshot();
    await telegram.sendMessage(
      message.chat.id,
      `Состояние:\ndedupe: ${snapshot.dedupeKeys}\nпредупреждения: ${snapshot.warnings}\nзаявки: ${snapshot.tickets}\nсессии «Мафия»: ${snapshot.mafiaGames}\nпати-сессии: ${snapshot.partyGames}\nпользователи с отметками флуда: ${snapshot.floodStrikeUsers}\nбюджет UTC ${snapshot.budgetDate}: ${snapshot.usedToday}/${config.geminiDailyCap ?? 100}`,
    );
    return true;
  }
  if (name === "budget") {
    const snapshot = state.snapshot();
    await telegram.sendMessage(
      message.chat.id,
      `Бюджет UTC ${snapshot.budgetDate}: ${snapshot.usedToday}/${config.geminiDailyCap ?? 100}`,
    );
    return true;
  }

  const selection = argument.toLowerCase();
  if (!["dedupe", "warnings", "tickets", "games", "floods", "all"].includes(selection)) {
    await telegram.sendMessage(message.chat.id, "Использование: :clear <dedupe|warnings|tickets|games|floods|all>");
    return true;
  }
  state.clear(selection);
  await telegram.sendMessage(message.chat.id, `Очистка ${selection}: выполнено.`);
  return true;
}

function mafiaKeyboard(game) {
  const chatId = game.chatId;
  const phase = game.state.phase;
  if (phase.kind === "lobby") {
    return {
      inline_keyboard: [
        [
          { text: "Войти", callback_data: `mafia:${chatId}:${game.gameId}:join` },
          { text: "Выйти", callback_data: `mafia:${chatId}:${game.gameId}:leave` },
        ],
        [{ text: "Начать", callback_data: `mafia:${chatId}:${game.gameId}:start` }],
      ],
    };
  }
  if (phase.kind === "finished") return { inline_keyboard: [] };
  return {
    inline_keyboard: [[
      {
        text: game.state.paused ? "Продолжить" : "Пауза",
        callback_data: `mafia:${chatId}:${game.gameId}:${game.state.paused ? "resume" : "pause"}`,
      },
      { text: "Завершить", callback_data: `mafia:${chatId}:${game.gameId}:end` },
    ]],
  };
}

async function withGameLock(chatId, operation) {
  const key = String(chatId);
  const previous = gameUpdateQueues.get(key) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  gameUpdateQueues.set(key, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (gameUpdateQueues.get(key) === current) gameUpdateQueues.delete(key);
  }
}

function mafiaGroupText(game) {
  const phase = game.state.phase;
  const players = game.state.players
    .map((player) => `${player.alive ? "🟢" : "⚫"} ${player.id}${player.id === game.hostId ? " (ведущий)" : ""}`)
    .join("\n");
  let status;
  if (phase.kind === "lobby") {
    status = `Лобби «Мафия»: ${game.state.players.length}/20. Нужно минимум 5 игроков.\n`;
  } else if (phase.kind === "night") {
    status = `Ночь ${phase.night}. Необходимых действий: ${game.state.phase.actions ? pendingNight(game.state) : 0}.\n`;
  } else if (phase.kind === "day") {
    status = `День ${phase.day}. Готовы: ${phase.ready.length}/${phase.needed}.\n`;
  } else if (phase.kind === "vote") {
    status = `Голосование ${phase.round === 2 ? "(переголосование)" : ""}. Проголосовали: ${Object.keys(phase.votes).length}.\n`;
  } else if (phase.kind === "lastword") {
    status = `Последнее слово игрока ${phase.playerId}.\n`;
  } else {
    status = phase.winner
      ? `Игра окончена. Победила ${phase.winner === "town" ? "мирная команда" : "мафия"}.\n`
      : "Игра завершена ведущим.\n";
  }
  const revealed = phase.kind === "finished"
    ? `\n\nРоли:\n${game.state.players.map((player) => `${player.id}: ${player.role ?? "—"}`).join("\n")}`
    : "";
  return `${status}${game.state.paused ? "Игра на паузе.\n" : ""}\nИгроки:\n${players}${revealed}`;
}

function mafiaTaskMessage(game, playerId) {
  const view = mafiaView(game.state, playerId);
  const role = view.me?.role ?? "наблюдатель";
  const phase = view.phase;
  let text = `Ваша роль: ${role}.\n`;
  if (view.paused) return { text: `${text}Игра на паузе. Дождитесь ведущего.` };
  if (phase.kind === "night") {
    const canAct = view.task.check || view.task.kill || view.task.heal;
    text += canAct
      ? `Ночь ${phase.night}. Выберите действие:`
      : `Ночь ${phase.night}. Дождитесь рассвета.`;
  }
  else if (phase.kind === "day") text += `День ${phase.day}. Нажмите, когда готовы голосовать:`;
  else if (phase.kind === "vote") text += "Выберите игрока для исключения или пропуск:";
  else if (phase.kind === "lastword") text += "У вас последнее слово. Нажмите, когда закончите:";
  else if (phase.kind === "finished") {
    text += `Игра окончена. Победила ${phase.winner === "town" ? "мирная команда" : phase.winner === "mafia" ? "мафия" : "никто"}.`;
  } else return null;

  const rows = [];
  const addTargets = (task, action, label) => {
    if (!task) return;
    for (let index = 0; index < task.targets.length; index += 3) {
      rows.push(task.targets.slice(index, index + 3).map((id) => ({
        text: `${label} ${id}${task.choice === id ? " ✓" : ""}`,
        callback_data: `mafia:${game.chatId}:${game.gameId}:${action}:${id}`,
      })));
    }
  };
  addTargets(view.task.check, "check", "Проверить");
  addTargets(view.task.kill, "kill", "Цель");
  addTargets(view.task.heal, "heal", "Лечить");
  addTargets(view.task.vote, "vote", "Голос");
  if (view.task.vote?.targets.includes(0)) {
    rows.push([{ text: "Пропустить", callback_data: `mafia:${game.chatId}:${game.gameId}:vote:0` }]);
  }
  if (view.task.ready === false) {
    rows.push([{ text: "Я готов", callback_data: `mafia:${game.chatId}:${game.gameId}:ready` }]);
  }
  if (view.task.lastWord) {
    rows.push([{ text: "Закончить последнее слово", callback_data: `mafia:${game.chatId}:${game.gameId}:done` }]);
  }
  return { text, replyMarkup: rows.length ? { inline_keyboard: rows } : undefined };
}

async function editMafiaGroup(telegram, game, previous) {
  if (!game.messageId) return;
  if (
    previous &&
    mafiaGroupText(previous) === mafiaGroupText(game) &&
    JSON.stringify(mafiaKeyboard(previous)) === JSON.stringify(mafiaKeyboard(game))
  ) return;
  await telegram.editMessageText(
    game.chatId,
    game.messageId,
    mafiaGroupText(game),
    mafiaKeyboard(game),
  );
}

async function sendMafiaTask(telegram, game, playerId) {
  const task = mafiaTaskMessage(game, playerId);
  if (task) await telegram.sendMessage(playerId, task.text, task.replyMarkup);
}

async function notifyMafiaPhase(telegram, game) {
  const phase = game.state.phase;
  if (phase.kind === "finished") {
    const results = await Promise.allSettled(
      game.state.players.map((player) => sendMafiaTask(telegram, game, player.id)),
    );
    const failed = results.filter((result) => result.status === "rejected").length;
    if (failed) console.error(`Could not send Mafia result to ${failed} player(s) in chat ${game.chatId}`);
    return;
  }
  if (phase.kind === "lastword") {
    await sendMafiaTask(telegram, game, phase.playerId);
    return;
  }
  const participants = game.state.players.filter((player) => player.alive);
  const results = await Promise.allSettled(
    participants.map(async (player) => {
      const task = mafiaTaskMessage(game, player.id);
      if (task?.replyMarkup) await telegram.sendMessage(player.id, task.text, task.replyMarkup);
    }),
  );
  const failed = results.filter((result) => result.status === "rejected").length;
  if (failed) {
    console.error(`Could not send Mafia phase prompt to ${failed} player(s) in chat ${game.chatId}`);
  }
}

async function startMafiaGame(telegram, game, stateStore) {
  let started;
  try {
    started = applyMafia(game, game.hostId, { type: "start" });
  } catch (error) {
    if (error instanceof MafiaRuleError) {
      await telegram.sendMessage(game.chatId, error.message);
      return false;
    }
    throw error;
  }

  const preflight = await Promise.allSettled(
    game.state.players.map((player) =>
      telegram.sendMessage(player.id, "Проверка личных сообщений для игры «Мафия»."),
    ),
  );
  if (preflight.some((result) => result.status === "rejected")) {
    await telegram.sendMessage(
      game.chatId,
      "Не удалось написать одному или нескольким игрокам. Пусть каждый сначала откроет личный чат с ботом и нажмёт /start; игра не началась.",
    );
    return false;
  }

  const deliveries = await Promise.allSettled(
    started.state.players.map((player) => sendMafiaTask(telegram, started, player.id)),
  );
  if (deliveries.some((result) => result.status === "rejected")) {
    await Promise.allSettled(
      started.state.players.map((player) =>
        telegram.sendMessage(player.id, "Игра «Мафия» отменена: не удалось доставить роли всем игрокам."),
      ),
    );
    await telegram.sendMessage(game.chatId, "Не удалось отправить все роли. Игра отменена; не используйте полученные роли.");
    return false;
  }
  stateStore.saveMafiaGame(game.chatId, started);
  await editMafiaGroup(telegram, started, game);
  return true;
}

async function handleMafiaCommand(telegram, message, config) {
  if (parseCommand(message.text)?.name !== "mafia") return false;
  return withGameLock(message.chat.id, () =>
    handleMafiaCommandLocked(telegram, message, config),
  );
}

async function handleMafiaCommandLocked(telegram, message, config) {
  const command = parseCommand(message.text);
  if (command?.name !== "mafia") return false;
  if (!["group", "supergroup"].includes(message.chat.type)) {
    await telegram.sendMessage(message.chat.id, "Создать игру «Мафия» можно в группе.");
    return true;
  }
  const store = config.stateStore;
  if (!store) {
    await telegram.sendMessage(message.chat.id, "Постоянное хранилище игры недоступно.");
    return true;
  }
  const partyGame = store.getPartyGame?.(message.chat.id);
  if (partyGame && partyGame.phase !== "finished") {
    await telegram.sendMessage(message.chat.id, "Сначала завершите текущую пати-игру в этом чате.");
    return true;
  }
  const argument = command.argument.toLowerCase();
  let game = store.getMafiaGame(message.chat.id);
  if (argument === "end") {
    if (!game) {
      await telegram.sendMessage(message.chat.id, "В этом чате нет активной игры.");
      return true;
    }
    const previous = game;
    try {
      game = applyMafia(game, message.from.id, { type: "end" });
    } catch (error) {
      if (error instanceof MafiaRuleError) {
        await telegram.sendMessage(message.chat.id, error.message);
        return true;
      }
      throw error;
    }
    store.saveMafiaGame(message.chat.id, game);
    await editMafiaGroup(telegram, game, previous);
    return true;
  }
  if (game && game.state.phase.kind !== "finished") {
    await telegram.sendMessage(message.chat.id, mafiaGroupText(game), mafiaKeyboard(game));
    return true;
  }
  game = {
    ...newMafiaGame(message.from.id),
    chatId: message.chat.id,
    gameId: randomUUID().slice(0, 8),
  };
  const sent = await telegram.sendMessage(message.chat.id, mafiaGroupText(game), mafiaKeyboard(game));
  game.messageId = sent.message_id;
  store.createMafiaGame(message.chat.id, game);
  return true;
}

async function handleMafiaCallback(telegram, query, config) {
  if (!query.data?.startsWith("mafia:")) return false;
  const chatId = query.data.split(":")[1] ?? "invalid";
  return withGameLock(chatId, () => handleMafiaCallbackLocked(telegram, query, config));
}

async function handleMafiaCallbackLocked(telegram, query, config) {
  if (!query.data?.startsWith("mafia:")) return false;
  const [, rawChatId, gameId, action, rawTarget] = query.data.split(":");
  const chatId = Number(rawChatId);
  const target = rawTarget === undefined ? undefined : Number(rawTarget);
  const store = config.stateStore;
  const game = Number.isSafeInteger(chatId) ? store?.getMafiaGame(chatId) : null;
  if (!game) {
    await telegram.answerCallbackQuery(query.id, "Игра не найдена или уже удалена.", true);
    return true;
  }
  if (game.gameId !== gameId) {
    await telegram.answerCallbackQuery(query.id, "Эта кнопка относится к предыдущей игре.", true);
    return true;
  }
  const publicAction = ["join", "leave", "start", "pause", "resume", "end"].includes(action);
  const callbackChat = query.message?.chat;
  if (
    !callbackChat ||
    (publicAction
      ? !["group", "supergroup"].includes(callbackChat.type) ||
        String(callbackChat.id) !== String(chatId)
      : callbackChat.type !== "private" || String(callbackChat.id) !== String(query.from.id))
  ) {
    await telegram.answerCallbackQuery(query.id, "Это игровое действие недоступно в этом чате.", true);
    return true;
  }
  const actorId = query.from.id;
  let updated;
  try {
    if (action === "start" && game.state.phase.kind === "lobby") {
      if (actorId !== game.hostId) {
        await telegram.answerCallbackQuery(query.id, "Начать игру может только ведущий.", true);
        return true;
      }
      await telegram.answerCallbackQuery(query.id);
      await startMafiaGame(telegram, game, store);
      return true;
    }
    updated = applyMafia(
      game,
      actorId,
      { type: action, ...(target === undefined ? {} : { target }) },
    );
  } catch (error) {
    if (error instanceof MafiaRuleError) {
      await telegram.answerCallbackQuery(query.id, error.message, true);
      return true;
    }
    throw error;
  }
  store.saveMafiaGame(chatId, updated);
  await telegram.answerCallbackQuery(query.id);
  await editMafiaGroup(telegram, updated, game);

  const privateQuery = query.message?.chat?.type === "private";
  if (privateQuery) {
    const task = mafiaTaskMessage(updated, actorId);
    if (task) {
      await telegram.editMessageText(
        query.message.chat.id,
        query.message.message_id,
        task.text,
        task.replyMarkup,
      );
    }
  }
  const priorPhase = JSON.stringify(game.state.phase);
  const nextPhase = JSON.stringify(updated.state.phase);
  if (
    priorPhase !== nextPhase ||
    game.state.paused !== updated.state.paused ||
    updated.state.phase.kind === "finished"
  ) {
    await notifyMafiaPhase(telegram, updated);
  }
  return true;
}

function partyCallback(game, action, value) {
  return `party:${game.chatId}:${game.gameId}:${action}${value === undefined ? "" : `:${value}`}`;
}

function partyScoreboard(game) {
  return game.players
    .map((playerId) => ({ playerId, score: game.scores[playerId] ?? 0 }))
    .sort((left, right) => right.score - left.score || left.playerId - right.playerId)
    .map((entry, index) => `${index + 1}. ${entry.playerId} — ${entry.score}`)
    .join("\n");
}

function partyGameText(game) {
  const players = game.players.map((id) => `${id}${id === game.hostId ? " (ведущий)" : ""}`).join(", ");
  if (game.phase === "lobby") {
    return [
      "🎉 Пати-квиз — лобби",
      `Игроки: ${game.players.length}/${game.maxPlayers}`,
      `Раундов: ${game.totalRounds}`,
      `Ведущий: ${game.hostId}`,
      `Участники: ${players}`,
      "Настройте игру и нажмите «Старт».",
    ].join("\n");
  }
  if (game.phase === "question" || game.phase === "result") {
    const question = partyQuestion(game.round);
    const options = question.options.map((option, index) => `${String.fromCharCode(65 + index)}. ${option}`).join("\n");
    const answered = Object.keys(game.answers).length;
    const status = game.phase === "result"
      ? `Ответ: ${String.fromCharCode(65 + question.answer)}. ${question.options[question.answer]}\n\nСчёт:\n${partyScoreboard(game)}`
      : `Ответили: ${answered}/${game.players.length}`;
    return `Раунд ${game.round}/${game.totalRounds}\n\n${question.text}\n\n${options}\n\n${status}`;
  }
  return `🎉 Квиз завершён!\n\nИтоговый счёт:\n${partyScoreboard(game)}`;
}

function partyGameKeyboard(game) {
  if (game.phase === "lobby") {
    const rows = [
      [
        { text: "Войти", callback_data: partyCallback(game, "join") },
        { text: "Выйти", callback_data: partyCallback(game, "leave") },
      ],
      [
        {
          text: `Игроков: ${game.maxPlayers} −`,
          callback_data: partyCallback(game, "set_limit", Math.max(game.players.length, 2, game.maxPlayers - 1)),
        },
        {
          text: `Игроков: ${game.maxPlayers} +`,
          callback_data: partyCallback(game, "set_limit", Math.min(20, game.maxPlayers + 1)),
        },
      ],
      PARTY_ROUND_OPTIONS.map((rounds) => ({
        text: `${rounds} раундов${rounds === game.totalRounds ? " ✓" : ""}`,
        callback_data: partyCallback(game, "set_rounds", rounds),
      })),
      [
        { text: "Старт", callback_data: partyCallback(game, "start") },
        { text: "Закрыть", callback_data: partyCallback(game, "end") },
      ],
    ];
    return { inline_keyboard: rows };
  }
  if (game.phase === "question") {
    const question = partyQuestion(game.round);
    const rows = [
      [
        { text: `A. ${question.options[0]}`, callback_data: partyCallback(game, "answer", 0) },
        { text: `B. ${question.options[1]}`, callback_data: partyCallback(game, "answer", 1) },
      ],
      [
        { text: `C. ${question.options[2]}`, callback_data: partyCallback(game, "answer", 2) },
        { text: `D. ${question.options[3]}`, callback_data: partyCallback(game, "answer", 3) },
      ],
      [
        { text: "Открыть ответ", callback_data: partyCallback(game, "reveal") },
        { text: "Завершить", callback_data: partyCallback(game, "end") },
      ],
    ];
    return { inline_keyboard: rows };
  }
  if (game.phase === "result") {
    return {
      inline_keyboard: [[
        { text: game.round === game.totalRounds ? "Итоги" : "Следующий раунд", callback_data: partyCallback(game, "next") },
        { text: "Завершить", callback_data: partyCallback(game, "end") },
      ]],
    };
  }
  return { inline_keyboard: [] };
}

async function editPartyGame(telegram, game, previous) {
  if (!game.messageId) return;
  if (
    previous &&
    partyGameText(previous) === partyGameText(game) &&
    JSON.stringify(partyGameKeyboard(previous)) === JSON.stringify(partyGameKeyboard(game))
  ) return;
  await telegram.editMessageText(
    game.chatId,
    game.messageId,
    partyGameText(game),
    partyGameKeyboard(game),
  );
}

async function handlePartyCommand(telegram, message, config) {
  if (!["party", "quiz"].includes(parseCommand(message.text)?.name)) return false;
  return withGameLock(message.chat.id, async () => {
    if (!["group", "supergroup"].includes(message.chat.type)) {
      await telegram.sendMessage(message.chat.id, "Пати-квиз можно создать в группе.");
      return true;
    }
    const store = config.stateStore;
    if (!store?.getPartyGame || !store.createPartyGame) {
      await telegram.sendMessage(message.chat.id, "Хранилище пати-игр недоступно.");
      return true;
    }
    const existing = store.getPartyGame(message.chat.id);
    if (existing && existing.phase !== "finished") {
      await telegram.sendMessage(message.chat.id, partyGameText(existing), partyGameKeyboard(existing));
      return true;
    }
    const mafiaGame = store.getMafiaGame?.(message.chat.id);
    if (mafiaGame && mafiaGame.state.phase.kind !== "finished") {
      await telegram.sendMessage(message.chat.id, "Сначала завершите текущую игру «Мафия» в этом чате.");
      return true;
    }
    const game = newPartyQuiz(message.chat.id, message.from.id, randomUUID().slice(0, 8));
    const sent = await telegram.sendMessage(message.chat.id, partyGameText(game), partyGameKeyboard(game));
    game.messageId = sent.message_id;
    store.createPartyGame(message.chat.id, game);
    return true;
  });
}

async function handlePartyCallback(telegram, query, config) {
  if (!query.data?.startsWith("party:")) return false;
  const [, rawChatId] = query.data.split(":");
  return withGameLock(rawChatId, async () => {
    const [, chatIdText, gameId, action, rawValue] = query.data.split(":");
    const chatId = Number(chatIdText);
    const value = rawValue === undefined ? undefined : Number(rawValue);
    const store = config.stateStore;
    const game = Number.isSafeInteger(chatId) ? store?.getPartyGame(chatId) : null;
    const callbackChat = query.message?.chat;
    if (
      !game ||
      game.gameId !== gameId ||
      !callbackChat ||
      !["group", "supergroup"].includes(callbackChat.type) ||
      String(callbackChat.id) !== String(chatId)
    ) {
      await telegram.answerCallbackQuery(query.id, "Эта пати-сессия уже недоступна.", true);
      return true;
    }
    const previous = game;
    let updated;
    try {
      updated = applyPartyAction(game, query.from.id, {
        type: action,
        ...(value === undefined ? {} : { value }),
      });
    } catch (error) {
      if (error instanceof PartyRuleError) {
        await telegram.answerCallbackQuery(query.id, error.message, true);
        return true;
      }
      throw error;
    }
    store.savePartyGame(chatId, updated);
    await telegram.answerCallbackQuery(
      query.id,
      action === "answer" ? "Ответ принят." : undefined,
    );
    await editPartyGame(telegram, updated, previous);
    return true;
  });
}

async function handleMessage(telegram, ai, message, config, iris) {
  if (!message.from) return;
  const locale = localeFor(message.from.language_code);
  if (message.chat.type !== "private") {
    if (config.captchaEnabled) {
      for (const [nonce, challenge] of pendingCaptchas) {
        if (
          challenge.chatId === message.chat.id &&
          challenge.userId === message.from.id
        ) {
          if (challenge.expiresAt <= Date.now()) pendingCaptchas.delete(nonce);
          return;
        }
      }
    }
    await handleWelcomeAndFlood(telegram, message, config);
    if (await handlePartyCommand(telegram, message, config)) return;
    if (await handleMafiaCommand(telegram, message, config)) return;
    if (await handleOperationalCommand(telegram, message, config)) return;
    if (await handlePendingModerationInput(telegram, message, config, iris)) return;
    if (!(await handleModerationCommand(telegram, message, config, iris))) {
      const customHandled = await handleCustomCommand(telegram, message, config, locale);
      if (!customHandled && ai.classifyMessage && message.text && !parseCommand(message.text)) {
        const addressedByReply =
          message.reply_to_message?.from?.id === config.botUserId;
        const addressedByName =
          Boolean(config.botUsername) &&
          message.text.toLocaleLowerCase().includes(`@${String(config.botUsername).toLocaleLowerCase()}`);
        if (addressedByReply || addressedByName) {
          const result = await ai.classifyMessage(message.text);
          if (result.verdict === "review") {
            await telegram.sendMessage(
              message.chat.id,
              `[flagged] ⚠️ Потенциально опасная\n\n${result.reply}`,
              undefined,
            );
          } else if (result.reply) {
            await telegram.sendMessage(message.chat.id, result.reply);
          }
        }
      }
    }
    return;
  }
  if (await handlePartyCommand(telegram, message, config)) return;
  if (await handleMafiaCommand(telegram, message, config)) return;
  if (await handleOperationalCommand(telegram, message, config)) return;
  if (await deliverTicketReply(telegram, message, config, locale)) return;

  const text = message.text?.trim();
  if (!text) return;

  const command = parseCommand(text);
  if (command) {
    const { name, argument } = command;

    if (name === "start" || name === "menu" || name === "panel") {
      pendingAction.delete(message.from.id);
      await telegram.sendMessage(
        message.chat.id,
        getWelcomeText(config, locale),
        mainMenu(config, locale),
      );
      return;
    }
    if (name === "help") {
      await sendLongMessage(
        telegram,
        message.chat.id,
        [
          formatCommandList(config, "private", locale),
        ].join("\n"),
      );
      return;
    }
    if (name === "sources") {
      await sendLongMessage(
        telegram,
        message.chat.id,
        `Open-source compatibility catalog:\n${getSourceCatalogSummary()}`,
      );
      return;
    }
    if (name === "tickets") {
      if (!isAdmin(message.from.id, config.adminIds)) {
        await telegram.sendMessage(message.chat.id, "Команда доступна только администраторам.");
        return;
      }
      const tickets = config.stateStore?.listTickets() ?? [];
      if (!tickets.length) {
        await telegram.sendMessage(message.chat.id, "Активных заявок нет.");
        return;
      }
      for (const ticket of tickets.slice(0, 20)) {
        await telegram.sendMessage(
          message.chat.id,
          `${formatTicket(ticket)}\n${ticket.text.slice(0, 500)}`,
          ticketKeyboard(ticket.id, ticket.status),
        );
      }
      return;
    }
    if (name === "dashboard") {
      if (!isAdmin(message.from.id, config.adminIds)) {
        await telegram.sendMessage(message.chat.id, "Панель доступна только администраторам.");
        return;
      }
      await telegram.sendMessage(
        message.chat.id,
        formatDashboard(config),
        dashboardKeyboard(),
      );
      return;
    }
    if (name === "admin") {
      if (!isAdmin(message.from.id, config.adminIds)) {
        await telegram.sendMessage(message.chat.id, "Команда доступна только администраторам поддержки.");
        return;
      }
      await telegram.sendMessage(message.chat.id, translate(locale, "ticketReplyPrompt"));
      return;
    }
    if (name === "report") {
      if (argument) {
        await submitTicket(telegram, { ...message, text: argument }, config, locale);
      } else {
        pendingAction.set(message.from.id, "report");
        await telegram.sendMessage(message.chat.id, translate(locale, "reportPrompt"));
      }
      return;
    }
    if (name === "ask" || name === "hf") {
      if (!argument) {
        pendingAction.set(message.from.id, name === "hf" ? "hf" : "ask");
        await telegram.sendMessage(message.chat.id, translate(locale, "askPrompt"));
        return;
      }
      await answerQuestion(
        telegram,
        ai,
        message,
        argument,
        name === "hf" ? "hf" : "auto",
        locale,
      );
      return;
    }
    if (await handleCustomCommand(telegram, message, config, locale)) return;
  }

  const action = pendingAction.get(message.from.id);
  if (action) {
    pendingAction.delete(message.from.id);
    if (action === "report") {
      await submitTicket(telegram, message, config, locale);
    } else {
      await answerQuestion(
        telegram,
        ai,
        message,
        text,
        action === "hf" ? "hf" : "auto",
        locale,
      );
    }
  }
}

async function handleTicketCallback(telegram, query, config) {
  if (!query.data?.startsWith("ticket:")) return false;
  if (!isAdmin(query.from.id, config.adminIds)) {
    await telegram.answerCallbackQuery(query.id, "Только оператор может управлять заявками.", true);
    return true;
  }

  await telegram.answerCallbackQuery(query.id);
  if (query.data === "ticket:list") {
    if (!config.stateStore) {
      await telegram.sendMessage(query.message.chat.id, "Очередь заявок недоступна.");
      return true;
    }
    const tickets = config.stateStore.listTickets();
    if (!tickets.length) {
      await telegram.sendMessage(query.message.chat.id, "Активных заявок нет.");
      return true;
    }
    for (const ticket of tickets.slice(0, 20)) {
      await telegram.sendMessage(
        query.message.chat.id,
        `${formatTicket(ticket)}\n${ticket.text.slice(0, 500)}`,
        ticketKeyboard(ticket.id, ticket.status),
      );
    }
    return true;
  }

  const [, action, ticketId] = query.data.split(":");
  const ticket = config.stateStore?.getTicket(ticketId);
  if (!ticket) {
    await telegram.answerCallbackQuery(query.id, "Заявка не найдена.", true);
    return true;
  }
  const updated = action === "resolve"
    ? config.stateStore.updateTicket(ticketId, { status: "resolved" })
    : config.stateStore.updateTicket(ticketId, {
        status: "in_progress",
        assigneeId: query.from.id,
      });
  await telegram.editMessageReplyMarkup(
    query.message.chat.id,
    query.message.message_id,
    ticketKeyboard(ticketId, updated.status),
  );
  await telegram.sendMessage(
    query.message.chat.id,
    formatTicket(updated),
  );
  return true;
}

async function handleCaptchaCallback(telegram, query) {
  if (!query.data?.startsWith("captcha:")) return false;

  const parts = query.data.split(":");
  const nonce = parts[1];
  const answer = parts[2];
  const challenge = pendingCaptchas.get(nonce);
  if (
    !challenge ||
    challenge.chatId !== query.message?.chat.id ||
    challenge.userId !== query.from.id
  ) {
    await telegram.answerCallbackQuery(query.id, "Эта CAPTCHA доступна только новому участнику.", true);
    return true;
  }
  if (challenge.expiresAt <= Date.now()) {
    pendingCaptchas.delete(nonce);
    await telegram.answerCallbackQuery(query.id, "Время проверки истекло.", true);
    await telegram.editMessageReplyMarkup(
      challenge.chatId,
      query.message.message_id,
      { inline_keyboard: [] },
    );
    return true;
  }
  if (Number(answer) !== challenge.answer) {
    await telegram.answerCallbackQuery(query.id, "Неверный ответ. Попробуйте ещё раз.", true);
    return true;
  }

  const permissions = {
    can_send_messages: true,
    can_send_audios: true,
    can_send_documents: true,
    can_send_photos: true,
    can_send_videos: true,
    can_send_video_notes: true,
    can_send_voice_notes: true,
    can_send_polls: true,
    can_send_other_messages: true,
    can_add_web_page_previews: true,
  };
  await telegram.restrictChatMember(challenge.chatId, challenge.userId, permissions, 0);
  pendingCaptchas.delete(nonce);
  await telegram.answerCallbackQuery(query.id, "Проверка пройдена.");
  await telegram.editMessageReplyMarkup(
    challenge.chatId,
    query.message.message_id,
    { inline_keyboard: [] },
  );
  await telegram.sendMessage(challenge.chatId, "CAPTCHA пройдена. Добро пожаловать!");
  return true;
}

async function handleCallback(telegram, query, config) {
  if (query.data?.startsWith("party:")) {
    await handlePartyCallback(telegram, query, config);
    return;
  }
  if (query.data?.startsWith("mafia:")) {
    await handleMafiaCallback(telegram, query, config);
    return;
  }
  if (query.data?.startsWith("ticket:")) {
    await handleTicketCallback(telegram, query, config);
    return;
  }
  if (query.data?.startsWith("captcha:")) {
    await handleCaptchaCallback(telegram, query);
    return;
  }
  if (query.data?.startsWith("dashboard:")) {
    if (!isAdmin(query.from.id, config.adminIds)) {
      await telegram.answerCallbackQuery(query.id, "Панель доступна только администраторам.", true);
      return;
    }
    await telegram.answerCallbackQuery(query.id);
    const action = query.data.slice("dashboard:".length);
    if (action === "sources") {
      await sendLongMessage(
        telegram,
        query.message.chat.id,
        `Open-source compatibility catalog:\n${getSourceCatalogSummary()}`,
      );
      return;
    }
    await telegram.sendMessage(
      query.message.chat.id,
      action === "budget"
        ? `Бюджет AI:\n${formatDashboard(config).split("\n").at(-1)}`
        : formatDashboard(config),
      dashboardKeyboard(),
    );
    return;
  }
  if (query.data?.startsWith("mod:")) {
    await handleModerationCallback(telegram, query, config);
    return;
  }
  if (query.data?.startsWith("modpanel:")) {
    await handleModerationPanelCallback(telegram, query, config);
    return;
  }
  if (query.data?.startsWith("modpanel:")) {
    await handleModerationPanelCallback(telegram, query, config);
    return;
  }

  await telegram.answerCallbackQuery(query.id);
  const chat = query.message?.chat;
  if (!chat) return;
  const locale = localeFor(query.from?.language_code);
  const privateChat = chat.type === "private";
  const configuredGroup =
    ["group", "supergroup"].includes(chat.type) && String(chat.id) === config.moderationChatId;
  if (!privateChat && !configuredGroup) return;

  if (query.data === "ask" || query.data === "report") {
    if (!privateChat) {
      await telegram.sendMessage(chat.id, translate(locale, "privateChatRequired"));
      return;
    }
    pendingAction.set(query.from.id, query.data);
    await telegram.sendMessage(
      chat.id,
      translate(locale, query.data === "ask" ? "askPrompt" : "reportPrompt"),
    );
    return;
  }
  if (query.data === "games") {
    await telegram.sendMessage(chat.id, translate(locale, "gamesPrompt"), gamesKeyboard(locale));
    return;
  }
  if (query.data === "rps") {
    await telegram.sendMessage(chat.id, translate(locale, "rpsPrompt"), rpsKeyboard(locale));
    return;
  }
  if (query.data?.startsWith("rps:")) {
    const playerChoice = query.data.slice("rps:".length);
    if (!RPS_CHOICES.includes(playerChoice)) return;
    await telegram.sendMessage(chat.id, playRockPaperScissors(playerChoice, locale));
    return;
  }
  if (query.data === "roulette") {
    await sendRouletteResult(telegram, chat.id, locale);
    return;
  }
  if (Object.hasOwn(ANIMATED_GAMES, query.data)) {
    await telegram.sendDice(chat.id, ANIMATED_GAMES[query.data]);
    return;
  }
  if (query.data === "commands") {
    await sendLongMessage(telegram, chat.id, formatCommandList(config, chat.type, locale));
    return;
  }
  if (query.data === "privacy") {
    await sendLongMessage(telegram, chat.id, formatPrivacyNotice(config, locale));
    return;
  }
  if (query.data === "home") {
    await telegram.sendMessage(
      chat.id,
      privateChat ? getWelcomeText(config, locale) : translate(locale, "gamesPrompt"),
      privateChat ? mainMenu(config, locale) : gamesKeyboard(locale),
    );
    return;
  }
  if (query.data?.startsWith("custom:")) {
    const name = query.data.slice("custom:".length);
    const customCommand = config.customCommands?.find((item) => item.name === name);
    if (customCommand) {
      const response = name === "rules" && config.rulesPageUrl
        ? `${customCommand.response}\n\nПолная версия правил: ${config.rulesPageUrl}`
        : customCommand.response;
      await sendLongMessage(telegram, chat.id, response);
    }
    return;
  }
}

async function closeConfirmation(telegram, query) {
  try {
    await telegram.editMessageReplyMarkup(query.message.chat.id, query.message.message_id, {
      inline_keyboard: [],
    });
  } catch (error) {
    console.error("Could not clear moderation confirmation buttons:", error.message);
  }
}

async function handleModerationCallback(telegram, query, config) {
  const { message, from } = query;
  const parts = query.data.split(":");
  if (
    !message ||
    !from ||
    String(message.chat.id) !== config.moderationChatId ||
    !["group", "supergroup"].includes(message.chat.type)
  ) {
    await telegram.answerCallbackQuery(query.id, "Это подтверждение недоступно.", true);
    return;
  }

  if (parts[1] === "cancel") {
    const requesterId = Number(parts[2]);
    if (from.id !== requesterId || !isAdmin(from.id, config.adminIds)) {
      await telegram.answerCallbackQuery(query.id, "Отменить может только автор команды.", true);
      return;
    }
    await telegram.answerCallbackQuery(query.id, "Действие отменено.");
    await closeConfirmation(telegram, query);
    return;
  }

  const [prefix, mode, action, rawTarget, rawExtra, rawRequester] = parts;
  const targetId = Number(rawTarget);
  const extra = Number(rawExtra);
  const requesterId = Number(rawRequester);
  if (
    prefix !== "mod" ||
    mode !== "confirm" ||
    !["ban", "unban", "mute", "delete"].includes(action) ||
    !Number.isSafeInteger(targetId) ||
    targetId < 1 ||
    !Number.isSafeInteger(extra) ||
    extra < 0 ||
    !Number.isSafeInteger(requesterId)
  ) {
    await telegram.answerCallbackQuery(query.id, "Некорректное подтверждение.", true);
    return;
  }
  if (from.id !== requesterId || !isAdmin(from.id, config.adminIds)) {
    await telegram.answerCallbackQuery(query.id, "Подтвердить может только автор команды.", true);
    return;
  }

  await telegram.answerCallbackQuery(query.id, "Проверяю права и выполняю действие.");
  const chatId = message.chat.id;
  const actor = await telegram.getChatMember(chatId, from.id);
  const botMember = await telegram.getChatMember(chatId, config.botUserId);
  if (!isTelegramAdmin(actor) || !isTelegramAdmin(botMember)) {
    await telegram.sendMessage(chatId, "Подтверждение отклонено: статус администратора изменился.");
    await closeConfirmation(telegram, query);
    return;
  }

  const requiredRight = action === "delete" ? "can_delete_messages" : "can_restrict_members";
  if (!hasTelegramRight(actor, requiredRight) || !hasTelegramRight(botMember, requiredRight)) {
    await telegram.sendMessage(chatId, "Подтверждение отклонено: у оператора или бота нет нужного права Telegram.");
    await closeConfirmation(telegram, query);
    return;
  }

  const actionMessage = { chat: message.chat, from };
  if (action === "delete") {
    await telegram.deleteMessage(chatId, targetId);
    await logModerationAction(
      telegram,
      "delete",
      actionMessage,
      null,
      `ID сообщения ${targetId}${extra ? `, автор ID ${extra}` : ""}`,
    );
    await closeConfirmation(telegram, query);
    return;
  }

  const target = await telegram.getChatMember(chatId, targetId);
  if (target.status === "creator" || target.status === "administrator") {
    await telegram.sendMessage(chatId, "Подтверждение отклонено: нельзя применить действие к администратору.");
    await closeConfirmation(telegram, query);
    return;
  }

  if (action === "ban") {
    if (target.status !== "member" && !(target.status === "restricted" && target.is_member)) {
      await telegram.sendMessage(chatId, "Подтверждение отклонено: пользователь больше не является участником.");
      await closeConfirmation(telegram, query);
      return;
    }
    await telegram.banChatMember(chatId, targetId);
    await logModerationAction(
      telegram,
      action,
      actionMessage,
      targetId,
      extra === 1 ? "по флагу Iris, бан подтверждён модератором" : "",
    );
  } else if (action === "unban") {
    if (target.status !== "kicked") {
      await telegram.sendMessage(chatId, "Подтверждение отклонено: пользователь больше не заблокирован.");
      await closeConfirmation(telegram, query);
      return;
    }
    await telegram.unbanChatMember(chatId, targetId);
    await logModerationAction(telegram, action, actionMessage, targetId);
  } else {
    if (extra < 1 || extra > 10080 || target.status !== "member") {
      await telegram.sendMessage(chatId, "Подтверждение отклонено: срок или статус участника больше не подходит.");
      await closeConfirmation(telegram, query);
      return;
    }
    const permissions = {
      can_send_messages: false,
      can_send_audios: false,
      can_send_documents: false,
      can_send_photos: false,
      can_send_videos: false,
      can_send_video_notes: false,
      can_send_voice_notes: false,
      can_send_polls: false,
      can_send_other_messages: false,
      can_add_web_page_previews: false,
    };
    const untilDate = Math.floor(Date.now() / 1000) + extra * 60;
    await telegram.restrictChatMember(chatId, targetId, permissions, untilDate);
    await logModerationAction(telegram, action, actionMessage, targetId, `${extra} мин.`);
  }
  await closeConfirmation(telegram, query);
}

export function createUpdateHandler(telegram, ai, config, iris) {
  const completedUpdates = new Set();
  const inFlightUpdates = new Map();

  return async function handleUpdate(update) {
    if (completedUpdates.has(update.update_id)) return;
    if (inFlightUpdates.has(update.update_id)) return inFlightUpdates.get(update.update_id);

    const processing = (async () => {
      if (update.message) await handleMessage(telegram, ai, update.message, config, iris);
      if (update.callback_query) await handleCallback(telegram, update.callback_query, config);
      completedUpdates.add(update.update_id);
      if (completedUpdates.size > 2000) {
        completedUpdates.delete(completedUpdates.values().next().value);
      }
    })();

    inFlightUpdates.set(update.update_id, processing);
    try {
      await processing;
    } finally {
      inFlightUpdates.delete(update.update_id);
    }
  };
}
