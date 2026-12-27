// Adapted from KROWIEL/party-helper-bot server/src/mafia.ts and game-engine.ts.
// MIT-licensed; see THIRD_PARTY_NOTICES.md.

export const MIN_MAFIA_PLAYERS = 5;
export const MAX_MAFIA_PLAYERS = 20;
export const MAFIA_SKIP = 0;

export class MafiaRuleError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "MafiaRuleError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new MafiaRuleError(code, message);
}

function clone(value) {
  return structuredClone(value);
}

function shuffle(items, random) {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
  }
  return result;
}

export const isMafia = (role) => role === "mafia" || role === "don";

export function rolesFor(count) {
  if (!Number.isInteger(count) || count < MIN_MAFIA_PLAYERS || count > MAX_MAFIA_PLAYERS) {
    throw new RangeError(`Player count must be between ${MIN_MAFIA_PLAYERS} and ${MAX_MAFIA_PLAYERS}`);
  }
  const mafia = count >= 13 ? 3 : count >= 10 ? 2 : count >= 7 ? 1 : 0;
  return [
    "don",
    ...Array(mafia).fill("mafia"),
    "sheriff",
    "doctor",
    ...Array(count - mafia - 3).fill("civilian"),
  ];
}

export function newMafia(hostId) {
  return {
    players: [{ id: hostId, role: null, alive: true, left: false }],
    phase: { kind: "lobby" },
    paused: false,
    doctor: { selfUsed: false, lastHealed: null },
    checks: [],
    nights: [],
    log: [],
  };
}

export function newMafiaGame(hostId) {
  return { hostId, state: newMafia(hostId), history: [] };
}

const living = (state) => state.players.filter((player) => player.alive);
const playerById = (state, id) => state.players.find((player) => player.id === id);
const withRole = (state, role) => living(state).find((player) => player.role === role);

export function pendingNight(state) {
  if (state.phase.kind !== "night") return 0;
  const { night, actions } = state.phase;
  let pending = 0;
  for (const player of living(state)) {
    if (player.role === "don" && actions.donCheck === null) pending += 1;
    if (player.role === "sheriff" && actions.sheriffCheck === null) pending += 1;
    if (night === 1) continue;
    if (isMafia(player.role) && actions.kills[player.id] === undefined) pending += 1;
    if (player.role === "doctor" && actions.heal === null) pending += 1;
  }
  return pending;
}

function phaseKey({ phase }) {
  return JSON.stringify([
    phase.kind,
    "night" in phase ? phase.night : null,
    "day" in phase ? phase.day : null,
    "round" in phase ? phase.round : null,
    "playerId" in phase ? phase.playerId : null,
  ]);
}

function winnerOf(state) {
  const mafia = living(state).filter((player) => isMafia(player.role)).length;
  if (mafia === 0) return "town";
  if (mafia >= living(state).length - mafia) return "mafia";
  return undefined;
}

function finishIfWon(state) {
  const winner = winnerOf(state);
  if (winner === undefined) return false;
  state.phase = { kind: "finished", winner };
  return true;
}

function startNight(state, night) {
  state.phase = {
    kind: "night",
    night,
    actions: { kills: {}, heal: null, sheriffCheck: null, donCheck: null },
  };
}

function victim(state, kills) {
  const don = withRole(state, "don");
  if (don && kills[don.id] !== undefined) return kills[don.id];
  const counts = new Map();
  for (const player of living(state).filter((member) => isMafia(member.role))) {
    const target = kills[player.id];
    if (target !== undefined) counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  const top = Math.max(0, ...counts.values());
  const leaders = [...counts].filter(([, count]) => count === top).map(([id]) => id);
  return leaders.length === 1 ? leaders[0] : null;
}

function resolveNight(state) {
  if (state.phase.kind !== "night") return;
  const { night, actions } = state.phase;
  const sheriff = withRole(state, "sheriff");
  const don = withRole(state, "don");
  if (sheriff && actions.sheriffCheck !== null) {
    state.checks.push({
      night,
      by: sheriff.id,
      target: actions.sheriffCheck,
      positive: isMafia(playerById(state, actions.sheriffCheck)?.role),
    });
  }
  if (don && actions.donCheck !== null) {
    state.checks.push({
      night,
      by: don.id,
      target: actions.donCheck,
      positive: playerById(state, actions.donCheck)?.role === "sheriff",
    });
  }
  const target = night === 1 ? null : victim(state, actions.kills);
  const killed = target !== null && target !== actions.heal ? target : null;
  const doctor = withRole(state, "doctor");
  if (night > 1) {
    state.doctor = {
      selfUsed: state.doctor.selfUsed || (doctor !== undefined && actions.heal === doctor.id),
      lastHealed: actions.heal,
    };
  }
  if (killed !== null) playerById(state, killed).alive = false;
  state.nights.push({ night, ...actions, killed });
  state.log.push({ kind: "night", night, killed });
  if (finishIfWon(state)) return;
  state.phase = killed !== null
    ? { kind: "lastword", day: night, playerId: killed, next: "day" }
    : { kind: "day", day: night, ready: [] };
}

function resolveVote(state) {
  if (state.phase.kind !== "vote") return;
  const { day, round, candidates, votes } = state.phase;
  const counts = new Map(candidates.map((id) => [id, 0]));
  for (const target of Object.values(votes)) counts.set(target, (counts.get(target) ?? 0) + 1);
  const top = Math.max(...counts.values());
  const leaders = [...counts].filter(([, count]) => count === top).map(([id]) => id);
  if (leaders.length > 1 && round === 1) {
    state.log.push({ kind: "vote", day, round, votes, eliminated: null, revote: true });
    state.phase = { kind: "vote", day, round: 2, candidates: leaders, votes: {} };
    return;
  }
  const eliminated = leaders.length === 1 && leaders[0] !== MAFIA_SKIP ? leaders[0] : null;
  state.log.push({ kind: "vote", day, round, votes, eliminated, revote: false });
  if (eliminated === null) return startNight(state, day + 1);
  playerById(state, eliminated).alive = false;
  if (finishIfWon(state)) return;
  state.phase = { kind: "lastword", day, playerId: eliminated, next: "night" };
}

function endLastWord(state) {
  if (state.phase.kind !== "lastword") return;
  if (state.phase.next === "day") state.phase = { kind: "day", day: state.phase.day, ready: [] };
  else startNight(state, state.phase.day + 1);
}

function advance(state) {
  const phase = state.phase;
  if (phase.kind === "night" && pendingNight(state) === 0) resolveNight(state);
  else if (phase.kind === "day" && phase.ready.length * 2 > living(state).length) {
    state.phase = {
      kind: "vote",
      day: phase.day,
      round: 1,
      candidates: [MAFIA_SKIP, ...living(state).map((player) => player.id)],
      votes: {},
    };
  } else if (phase.kind === "vote" && living(state).every((player) => phase.votes[player.id] !== undefined)) {
    resolveVote(state);
  }
}

function removePlayer(state, id) {
  const target = playerById(state, id);
  if (!target || !target.alive) fail("not_playing", "Этого игрока уже нет в игре");
  target.alive = false;
  target.left = true;
  state.log.push({ kind: "removed", playerId: id });
  const phase = state.phase;
  if (phase.kind === "night") {
    delete phase.actions.kills[id];
    for (const [by, victimId] of Object.entries(phase.actions.kills)) {
      if (victimId === id) delete phase.actions.kills[by];
    }
    if (phase.actions.heal === id) phase.actions.heal = null;
    if (phase.actions.sheriffCheck === id) phase.actions.sheriffCheck = null;
    if (phase.actions.donCheck === id) phase.actions.donCheck = null;
  } else if (phase.kind === "day") {
    phase.ready = phase.ready.filter((playerId) => playerId !== id);
  } else if (phase.kind === "vote") {
    phase.candidates = phase.candidates.filter((candidate) => candidate !== id);
    for (const [voter, choice] of Object.entries(phase.votes)) {
      if (Number(voter) === id || choice === id) delete phase.votes[voter];
    }
    if (phase.candidates.length < 2) {
      state.phase = {
        kind: "vote",
        day: phase.day,
        round: 1,
        candidates: [MAFIA_SKIP, ...living(state).map((player) => player.id)],
        votes: {},
      };
    }
  }
  if (finishIfWon(state)) return;
  if (phase.kind === "lastword" && phase.playerId === id) endLastWord(state);
}

function act(state, hostId, actorId, action, random) {
  const phase = state.phase;
  const me = playerById(state, actorId);
  const host = actorId === hostId;
  const hostOnly = () => host || fail("not_host", "Это может только ведущий");
  const aliveMe = () => (me?.alive ? me : fail("not_playing", "Вы не играете или уже выбыли"));
  const target = (id, predicate, message) => {
    const player = playerById(state, id);
    return player && player.alive && predicate(player)
      ? player
      : fail("bad_target", message);
  };

  if (phase.kind === "finished") fail("finished", "Игра уже закончилась");
  if (state.paused && !["pause", "resume", "remove", "undo", "end"].includes(action.type)) {
    fail("paused", "Игра на паузе");
  }

  switch (action.type) {
    case "join":
      if (phase.kind !== "lobby") fail("started", "Игра уже началась");
      if (me) return;
      if (state.players.length >= MAX_MAFIA_PLAYERS) fail("full", `Не больше ${MAX_MAFIA_PLAYERS} игроков`);
      state.players.push({ id: actorId, role: null, alive: true, left: false });
      return;
    case "leave":
      if (phase.kind !== "lobby") fail("started", "Игра уже началась");
      if (host) fail("host_stays", "Ведущий не может выйти из лобби");
      state.players = state.players.filter((player) => player.id !== actorId);
      return;
    case "start": {
      hostOnly();
      if (phase.kind !== "lobby") fail("started", "Игра уже началась");
      if (state.players.length < MIN_MAFIA_PLAYERS) fail("too_few", `Нужно хотя бы ${MIN_MAFIA_PLAYERS} игроков`);
      const roles = shuffle(rolesFor(state.players.length), random);
      state.players = state.players.map((player, index) => ({ ...player, role: roles[index] }));
      startNight(state, 1);
      return;
    }
    case "kill":
      if (phase.kind !== "night" || phase.night === 1) fail("wrong_phase", "Сейчас не время для выстрела");
      if (!isMafia(aliveMe().role)) fail("wrong_role", "Стреляет только мафия");
      phase.actions.kills[actorId] = target(
        action.target,
        (player) => !isMafia(player.role),
        "Выберите живого игрока не из мафии",
      ).id;
      break;
    case "heal": {
      if (phase.kind !== "night" || phase.night === 1) fail("wrong_phase", "Сейчас доктор не лечит");
      if (aliveMe().role !== "doctor") fail("wrong_role", "Лечит только доктор");
      const patient = target(action.target, () => true, "Выберите живого игрока").id;
      if (patient === actorId && state.doctor.selfUsed) fail("self_used", "Себя доктор уже лечил");
      if (patient === state.doctor.lastHealed) fail("same_patient", "Нельзя лечить одного игрока две ночи подряд");
      phase.actions.heal = patient;
      break;
    }
    case "check": {
      if (phase.kind !== "night") fail("wrong_phase", "Проверяют только ночью");
      const role = aliveMe().role;
      if (role === "sheriff") {
        phase.actions.sheriffCheck = target(action.target, (player) => player.id !== actorId, "Выберите другого игрока").id;
      } else if (role === "don") {
        phase.actions.donCheck = target(action.target, (player) => !isMafia(player.role), "Выберите игрока не из мафии").id;
      } else {
        fail("wrong_role", "Проверяют только комиссар и дон");
      }
      break;
    }
    case "ready":
      if (phase.kind !== "day") fail("wrong_phase", "Сейчас не день");
      aliveMe();
      if (!phase.ready.includes(actorId)) phase.ready.push(actorId);
      break;
    case "vote":
      if (phase.kind !== "vote") fail("wrong_phase", "Сейчас не голосуем");
      aliveMe();
      if (!phase.candidates.includes(action.target) || action.target === actorId) {
        fail("bad_target", "Выберите другого игрока или пропуск");
      }
      phase.votes[actorId] = action.target;
      break;
    case "done":
      if (phase.kind !== "lastword") fail("wrong_phase", "Сейчас нет последнего слова");
      if (phase.playerId !== actorId) hostOnly();
      endLastWord(state);
      return;
    case "pause":
    case "resume":
      hostOnly();
      state.paused = action.type === "pause";
      return;
    case "remove":
      hostOnly();
      if (phase.kind === "lobby") {
        if (action.playerId === hostId) fail("host_stays", "Ведущего убрать нельзя");
        state.players = state.players.filter((player) => player.id !== action.playerId);
        return;
      }
      removePlayer(state, action.playerId);
      break;
    case "end":
      hostOnly();
      state.phase = { kind: "finished", winner: null };
      return;
    case "undo":
      return;
    default:
      fail("bad_action", "Неизвестное действие");
  }
  advance(state);
}

export function applyMafia(game, actorId, action, random = Math.random) {
  if (action.type === "undo") {
    if (actorId !== game.hostId) fail("not_host", "Это может только ведущий");
    if (game.state.phase.kind === "finished") fail("finished", "Игра уже закончилась");
    if (game.history.length < 2) fail("nothing_to_undo", "Откатывать некуда");
    const history = game.history.slice(0, -1);
    return {
      ...game,
      history,
      state: { ...clone(history.at(-1)), paused: game.state.paused },
    };
  }

  const state = clone(game.state);
  act(state, game.hostId, actorId, action, random);
  const moved = phaseKey({ phase: state.phase }) !== phaseKey({ phase: game.state.phase }) &&
    state.phase.kind !== "finished";
  return {
    ...game,
    state,
    history: moved ? [...game.history, clone(state)].slice(-40) : game.history,
  };
}

export function mafiaView(state, meId) {
  const phase = state.phase;
  const me = playerById(state, meId);
  const finished = phase.kind === "finished";
  const seesAll = finished || (me !== undefined && !me.alive);
  const alivePlayers = living(state);
  const others = alivePlayers.filter((player) => player.id !== meId).map((player) => player.id);
  const visibleRole = (id, role) =>
    id === meId || seesAll || (isMafia(me?.role ?? null) && isMafia(role)) ? role : null;

  const task = {};
  if (me?.alive && !state.paused) {
    if (phase.kind === "night") {
      const { night, actions } = phase;
      const nonMafia = alivePlayers.filter((player) => !isMafia(player.role)).map((player) => player.id);
      if (me.role === "sheriff") task.check = { targets: others, choice: actions.sheriffCheck };
      if (me.role === "don") task.check = { targets: nonMafia, choice: actions.donCheck };
      if (night > 1 && isMafia(me.role)) task.kill = { targets: nonMafia, choice: actions.kills[meId] ?? null };
      if (night > 1 && me.role === "doctor") {
        task.heal = {
          targets: alivePlayers
            .map((player) => player.id)
            .filter((id) => id !== state.doctor.lastHealed && !(id === meId && state.doctor.selfUsed)),
          choice: actions.heal,
        };
      }
    }
    if (phase.kind === "day") task.ready = phase.ready.includes(meId);
    if (phase.kind === "vote") {
      task.vote = { targets: phase.candidates.filter((id) => id !== meId), choice: phase.votes[meId] ?? null };
    }
  }
  if (phase.kind === "lastword" && phase.playerId === meId && !state.paused) task.lastWord = true;

  return {
    phase: publicPhase(state),
    paused: state.paused,
    players: state.players.map((player) => ({
      id: player.id,
      alive: player.alive,
      left: player.left,
      role: visibleRole(player.id, player.role),
    })),
    me: me ? { role: me.role, alive: me.alive } : null,
    task,
    mafiaPicks: phase.kind === "night" && phase.night > 1 && isMafia(me?.role ?? null)
      ? phase.actions.kills
      : null,
    myChecks: state.checks
      .filter((check) => check.by === meId)
      .map(({ night, target, positive }) => ({ night, target, positive })),
    log: state.log,
    nights: finished ? state.nights : null,
  };
}

function publicPhase(state) {
  const phase = state.phase;
  const alive = state.players.filter((player) => player.alive).length;
  if (phase.kind === "night") return { kind: "night", night: phase.night, pending: pendingNight(state) };
  if (phase.kind === "day") {
    return { kind: "day", day: phase.day, ready: phase.ready, needed: Math.floor(alive / 2) + 1 };
  }
  if (phase.kind === "vote") {
    return {
      kind: "vote",
      day: phase.day,
      round: phase.round,
      candidates: phase.candidates,
      voted: Object.keys(phase.votes).map(Number),
    };
  }
  return phase;
}
