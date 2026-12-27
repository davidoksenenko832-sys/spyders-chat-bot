export const MIN_PARTY_PLAYERS = 2;
export const MAX_PARTY_PLAYERS = 20;
export const PARTY_ROUND_OPTIONS = [3, 5, 10];

const QUESTIONS = [
  { text: "Сколько минут в одном часе?", options: ["30", "60", "90", "100"], answer: 1 },
  { text: "Какая планета известна как Красная планета?", options: ["Венера", "Марс", "Юпитер", "Меркурий"], answer: 1 },
  { text: "Сколько сторон у шестиугольника?", options: ["5", "6", "7", "8"], answer: 1 },
  { text: "Какой океан самый большой?", options: ["Атлантический", "Индийский", "Тихий", "Северный Ледовитый"], answer: 2 },
  { text: "Как называется столица Японии?", options: ["Киото", "Осака", "Токио", "Нагоя"], answer: 2 },
  { text: "Сколько цветов в радуге традиционно выделяют?", options: ["5", "6", "7", "8"], answer: 2 },
  { text: "Какое животное является самым крупным на Земле?", options: ["Африканский слон", "Синий кит", "Жираф", "Кашалот"], answer: 1 },
  { text: "Какой газ растения поглощают из воздуха?", options: ["Кислород", "Азот", "Углекислый газ", "Водород"], answer: 2 },
  { text: "Сколько будет 9 × 7?", options: ["56", "63", "72", "81"], answer: 1 },
  { text: "Какой инструмент измеряет температуру?", options: ["Барометр", "Термометр", "Компас", "Секундомер"], answer: 1 },
];

export class PartyRuleError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PartyRuleError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new PartyRuleError(code, message);
}

function clone(value) {
  return structuredClone(value);
}

function revealAnswers(game) {
  const question = partyQuestion(game.round);
  for (const [playerId, answer] of Object.entries(game.answers)) {
    if (answer === question.answer) game.scores[playerId] += 1;
  }
  game.phase = "result";
}

export function newPartyQuiz(chatId, hostId, gameId) {
  return {
    chatId,
    hostId,
    gameId,
    phase: "lobby",
    players: [hostId],
    maxPlayers: 8,
    totalRounds: 5,
    round: 0,
    answers: {},
    scores: {},
  };
}

export function partyQuestion(round) {
  return QUESTIONS[(round - 1) % QUESTIONS.length];
}

export function applyPartyAction(game, actorId, action) {
  const next = clone(game);
  const host = actorId === next.hostId;
  if (next.phase === "finished") fail("finished", "Игра уже завершена");
  if (action.type === "join") {
    if (next.phase !== "lobby") fail("started", "Игра уже началась");
    if (next.players.includes(actorId)) fail("joined", "Вы уже в лобби");
    if (next.players.length >= next.maxPlayers) fail("full", "Лобби заполнено");
    next.players.push(actorId);
    return next;
  }
  if (action.type === "leave") {
    if (next.phase !== "lobby") fail("started", "Из игры уже нельзя выйти");
    if (host) fail("host_stays", "Ведущий не может выйти из лобби");
    next.players = next.players.filter((playerId) => playerId !== actorId);
    return next;
  }
  if (action.type === "set_limit") {
    if (!host) fail("not_host", "Настройки меняет только ведущий");
    if (next.phase !== "lobby") fail("started", "Настройки лобби уже закрыты");
    if (
      !Number.isInteger(action.value) ||
      action.value < MIN_PARTY_PLAYERS ||
      action.value > MAX_PARTY_PLAYERS ||
      action.value < next.players.length
    ) fail("bad_limit", `Лимит должен быть от ${next.players.length} до ${MAX_PARTY_PLAYERS}`);
    next.maxPlayers = action.value;
    return next;
  }
  if (action.type === "set_rounds") {
    if (!host) fail("not_host", "Настройки меняет только ведущий");
    if (next.phase !== "lobby") fail("started", "Настройки лобби уже закрыты");
    if (!PARTY_ROUND_OPTIONS.includes(action.value)) fail("bad_rounds", "Выберите 3, 5 или 10 раундов");
    next.totalRounds = action.value;
    return next;
  }
  if (action.type === "start") {
    if (!host) fail("not_host", "Начать игру может только ведущий");
    if (next.phase !== "lobby") fail("started", "Игра уже началась");
    if (next.players.length < MIN_PARTY_PLAYERS) fail("too_few", "Для квиза нужны минимум 2 игрока");
    next.phase = "question";
    next.round = 1;
    next.scores = Object.fromEntries(next.players.map((playerId) => [playerId, 0]));
    return next;
  }
  if (action.type === "answer") {
    if (next.phase !== "question") fail("wrong_phase", "Сейчас нет вопроса");
    if (!next.players.includes(actorId)) fail("not_playing", "Сначала войдите в лобби");
    if (Object.hasOwn(next.answers, actorId)) fail("answered", "Вы уже ответили на этот вопрос");
    if (
      !Number.isInteger(action.value) ||
      action.value < 0 ||
      action.value >= partyQuestion(next.round).options.length
    ) fail("bad_answer", "Такого варианта ответа нет");
    next.answers[actorId] = action.value;
    if (next.players.every((playerId) => Object.hasOwn(next.answers, playerId))) {
      revealAnswers(next);
    }
    return next;
  }
  if (action.type === "next") {
    if (!host) fail("not_host", "Продолжить игру может только ведущий");
    if (next.phase !== "result") fail("wrong_phase", "Сначала дождитесь ответов игроков");
    if (next.round >= next.totalRounds) {
      next.phase = "finished";
      return next;
    }
    next.round += 1;
    next.answers = {};
    next.phase = "question";
    return next;
  }
  if (action.type === "reveal") {
    if (!host) fail("not_host", "Открыть ответ может только ведущий");
    if (next.phase !== "question") fail("wrong_phase", "Сейчас нет вопроса");
    revealAnswers(next);
    return next;
  }
  if (action.type === "end") {
    if (!host) fail("not_host", "Завершить игру может только ведущий");
    next.phase = "finished";
    return next;
  }
  fail("bad_action", "Неизвестное действие");
}
