import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";

const DEDUPE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function emptyState() {
  return {
    dedupe: {},
    warnings: {},
    tickets: {},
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
        budgetDate: data.budget.utcDate,
        usedToday: data.budget.usedToday,
      };
    },
    clear(selection) {
      if (selection === "dedupe" || selection === "all") data.dedupe = {};
      if (selection === "warnings" || selection === "all") data.warnings = {};
      if (selection === "tickets" || selection === "all") data.tickets = {};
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
  };
}
