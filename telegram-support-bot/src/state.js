import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";

const DEDUPE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const FLOOD_INCIDENT_WINDOW_MS = 24 * 60 * 60 * 1000;
const FLOOD_INCIDENT_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_FLOOD_TRACKED_USERS = 10_000;

function emptyState() {
  return {
    dedupe: {},
    warnings: {},
    tickets: {},
    mafiaGames: {},
    partyGames: {},
    floodIncidents: {},
    budget: {
      utcDate: new Date().toISOString().slice(0, 10),
      usedToday: 0,
    },
  };
}

export function createStateStore(path) {
  let data = emptyState();

  function load() {
    try {
      const loaded = JSON.parse(readFileSync(path, "utf8"));
      data = {
        dedupe: loaded.dedupe && typeof loaded.dedupe === "object" ? loaded.dedupe : {},
        warnings: loaded.warnings && typeof loaded.warnings === "object" ? loaded.warnings : {},
        tickets: loaded.tickets && typeof loaded.tickets === "object" ? loaded.tickets : {},
        mafiaGames:
          loaded.mafiaGames && typeof loaded.mafiaGames === "object" ? loaded.mafiaGames : {},
        partyGames:
          loaded.partyGames && typeof loaded.partyGames === "object" ? loaded.partyGames : {},
        floodIncidents:
          loaded.floodIncidents && typeof loaded.floodIncidents === "object"
            ? loaded.floodIncidents
            : {},
        budget:
          loaded.budget && typeof loaded.budget === "object"
            ? {
                utcDate: loaded.budget.utcDate ?? new Date().toISOString().slice(0, 10),
                usedToday: Number.isSafeInteger(loaded.budget.usedToday)
                  ? loaded.budget.usedToday
                  : 0,
              }
            : emptyState().budget,
      };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  function save() {
    mkdirSync(dirname(path), { recursive: true });
    const temporaryPath = `${path}.tmp`;
    writeFileSync(temporaryPath, JSON.stringify(data, null, 2), "utf8");
    renameSync(temporaryPath, path);
  }

  load();

  return {
    recordText(text) {
      const normalized = text.toLocaleLowerCase("ru").replace(/\s+/g, " ").trim();
      const fingerprint = createHash("sha256").update(normalized).digest("hex");
      const now = Date.now();

      for (const [key, record] of Object.entries(data.dedupe)) {
        if (now - record.lastSeen > DEDUPE_RETENTION_MS) delete data.dedupe[key];
      }

      const prior = data.dedupe[fingerprint];
      const reportsCount = prior ? prior.reportsCount + 1 : 1;
      data.dedupe[fingerprint] = {
        reportsCount,
        firstSeen: prior?.firstSeen ?? now,
        lastSeen: now,
      };
      save();

      return {
        fingerprint,
        reportsCount,
        duplicate: Boolean(prior),
      };
    },

    getWarnings(chatId, userId) {
      return data.warnings[`${chatId}:${userId}`] ?? 0;
    },

    setWarnings(chatId, userId, count) {
      const key = `${chatId}:${userId}`;
      if (count > 0) data.warnings[key] = count;
      else delete data.warnings[key];
      save();
    },

    snapshot() {
      return {
        dedupeKeys: Object.keys(data.dedupe).length,
        warnings: Object.keys(data.warnings).length,
        tickets: Object.keys(data.tickets).length,
        mafiaGames: Object.keys(data.mafiaGames).length,
        partyGames: Object.keys(data.partyGames).length,
        floodStrikeUsers: Object.keys(data.floodIncidents).length,
        budgetDate: data.budget.utcDate,
        usedToday: data.budget.usedToday,
      };
    },
    clear(selection) {
      if (selection === "dedupe" || selection === "all") data.dedupe = {};
      if (selection === "warnings" || selection === "all") data.warnings = {};
      if (selection === "tickets" || selection === "all") data.tickets = {};
      if (selection === "games" || selection === "all") {
        data.mafiaGames = {};
        data.partyGames = {};
      }
      if (selection === "floods" || selection === "all") data.floodIncidents = {};
      save();
    },
    reserveGeminiBudget(dailyCap) {
      const utcDate = new Date().toISOString().slice(0, 10);
      if (data.budget.utcDate !== utcDate) {
        data.budget = { utcDate, usedToday: 0 };
      }
      if (data.budget.usedToday >= dailyCap) {
        save();
        return { reserved: false, utcDate, usedToday: data.budget.usedToday };
      }
      data.budget.usedToday += 1;
      save();
      return { reserved: true, utcDate, usedToday: data.budget.usedToday };
    },
    createTicket(ticket) {
      data.tickets[ticket.id] = {
        id: ticket.id,
        requesterId: ticket.requesterId,
        text: ticket.text,
        status: "new",
        assigneeId: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      save();
      return data.tickets[ticket.id];
    },
    getTicket(ticketId) {
      return data.tickets[ticketId] ? { ...data.tickets[ticketId] } : null;
    },
    updateTicket(ticketId, updates) {
      const ticket = data.tickets[ticketId];
      if (!ticket) return null;
      Object.assign(ticket, updates, { updatedAt: Date.now() });
      save();
      return { ...ticket };
    },
    listTickets(status) {
      return Object.values(data.tickets)
        .filter((ticket) => !status || ticket.status === status)
        .sort((left, right) => right.createdAt - left.createdAt)
        .map((ticket) => ({ ...ticket }));
    },
    createMafiaGame(chatId, game) {
      data.mafiaGames[String(chatId)] = game;
      save();
      return structuredClone(game);
    },
    getMafiaGame(chatId) {
      const game = data.mafiaGames[String(chatId)];
      return game ? structuredClone(game) : null;
    },
    saveMafiaGame(chatId, game) {
      if (!Object.hasOwn(data.mafiaGames, String(chatId))) return false;
      data.mafiaGames[String(chatId)] = game;
      save();
      return true;
    },
    deleteMafiaGame(chatId) {
      delete data.mafiaGames[String(chatId)];
      save();
    },
    createPartyGame(chatId, game) {
      data.partyGames[String(chatId)] = game;
      save();
      return structuredClone(game);
    },
    getPartyGame(chatId) {
      const game = data.partyGames[String(chatId)];
      return game ? structuredClone(game) : null;
    },
    savePartyGame(chatId, game) {
      if (!Object.hasOwn(data.partyGames, String(chatId))) return false;
      data.partyGames[String(chatId)] = game;
      save();
      return true;
    },
    recordFloodIncident(chatId, userId, now = Date.now()) {
      const key = `${chatId}:${userId}`;
      const stored = data.floodIncidents[key];
      const recent = (Array.isArray(stored) ? stored : [])
        .filter((timestamp) => Number.isSafeInteger(timestamp) && now - timestamp < FLOOD_INCIDENT_WINDOW_MS);
      if (recent.length && now - recent.at(-1) < FLOOD_INCIDENT_COOLDOWN_MS) {
        data.floodIncidents[key] = recent;
        return { count: recent.length, recorded: false };
      }
      recent.push(now);
      data.floodIncidents[key] = recent;
      if (Object.keys(data.floodIncidents).length > MAX_FLOOD_TRACKED_USERS) {
        for (const [trackedKey, timestamps] of Object.entries(data.floodIncidents)) {
          const active = timestamps.filter((timestamp) => now - timestamp < FLOOD_INCIDENT_WINDOW_MS);
          if (active.length) data.floodIncidents[trackedKey] = active;
          else delete data.floodIncidents[trackedKey];
          if (Object.keys(data.floodIncidents).length <= MAX_FLOOD_TRACKED_USERS) break;
        }
        for (const trackedKey of Object.keys(data.floodIncidents)) {
          if (Object.keys(data.floodIncidents).length <= MAX_FLOOD_TRACKED_USERS) break;
          if (trackedKey !== key) delete data.floodIncidents[trackedKey];
        }
      }
      save();
      return { count: recent.length, recorded: true };
    },
    clearFloodIncidents(chatId, userId) {
      delete data.floodIncidents[`${chatId}:${userId}`];
      save();
    },
  };
}
