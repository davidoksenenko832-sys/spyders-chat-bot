import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStateStore } from "../src/state.js";

test("state store applies a daily Gemini budget and clears selected state", () => {
  const directory = mkdtempSync(join(tmpdir(), "spyders-budget-"));
  const path = join(directory, "state.json");

  try {
    const state = createStateStore(path);
    state.setWarnings(-100123, 333, 2);
    state.recordText("same message");

    assert.equal(state.reserveGeminiBudget(1).reserved, true);
    assert.equal(state.reserveGeminiBudget(1).reserved, false);

    state.clear("warnings");
    assert.equal(state.getWarnings(-100123, 333), 0);
    assert.equal(state.snapshot().dedupeKeys, 1);

    state.clear("dedupe");
    assert.equal(state.snapshot().dedupeKeys, 0);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("state store persists ticket status and assignee", () => {
  const directory = mkdtempSync(join(tmpdir(), "spyders-tickets-"));
  const path = join(directory, "state.json");

  try {
    const state = createStateStore(path);
    state.createTicket({
      id: "ABCD1234",
      requesterId: 333,
      text: "The entrance is broken.",
    });
    state.updateTicket("ABCD1234", { status: "in_progress", assigneeId: 111 });

    const reloaded = createStateStore(path);
    const ticket = reloaded.getTicket("ABCD1234");
    assert.equal(ticket.id, "ABCD1234");
    assert.equal(ticket.requesterId, 333);
    assert.equal(ticket.text, "The entrance is broken.");
    assert.equal(ticket.status, "in_progress");
    assert.equal(ticket.assigneeId, 111);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("state store persists Mafia sessions and can clear them", () => {
  const directory = mkdtempSync(join(tmpdir(), "spyders-mafia-"));
  const path = join(directory, "state.json");

  try {
    const state = createStateStore(path);
    const game = { chatId: -100123, state: { phase: { kind: "lobby" } } };
    state.createMafiaGame(-100123, game);
    game.state.phase.kind = "night";

    const reloaded = createStateStore(path);
    assert.deepEqual(reloaded.getMafiaGame(-100123), {
      chatId: -100123,
      state: { phase: { kind: "lobby" } },
    });
    assert.equal(reloaded.snapshot().mafiaGames, 1);
    assert.equal(reloaded.saveMafiaGame(-100123, game), true);
    reloaded.clear("games");
    assert.equal(reloaded.getMafiaGame(-100123), null);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("state store persists party quiz sessions and clears them with games", () => {
  const directory = mkdtempSync(join(tmpdir(), "spyders-party-"));
  const path = join(directory, "state.json");

  try {
    const state = createStateStore(path);
    const game = { chatId: -100123, gameId: "quiz-1", phase: "lobby" };
    state.createPartyGame(-100123, game);
    const reloaded = createStateStore(path);
    assert.deepEqual(reloaded.getPartyGame(-100123), game);
    assert.equal(reloaded.snapshot().partyGames, 1);
    game.phase = "question";
    assert.equal(reloaded.savePartyGame(-100123, game), true);
    assert.equal(reloaded.getPartyGame(-100123).phase, "question");
    reloaded.clear("games");
    assert.equal(reloaded.getPartyGame(-100123), null);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("state store tracks and cools down repeated flood incidents", () => {
  const directory = mkdtempSync(join(tmpdir(), "spyders-floods-"));
  const path = join(directory, "state.json");

  try {
    const state = createStateStore(path);
    assert.deepEqual(state.recordFloodIncident(-100123, 333, 1_000), {
      count: 1,
      recorded: true,
    });
    assert.deepEqual(state.recordFloodIncident(-100123, 333, 60_000), {
      count: 1,
      recorded: false,
    });
    assert.deepEqual(state.recordFloodIncident(-100123, 333, 11 * 60_000), {
      count: 2,
      recorded: true,
    });

    const reloaded = createStateStore(path);
    assert.equal(reloaded.snapshot().floodStrikeUsers, 1);
    assert.deepEqual(reloaded.recordFloodIncident(-100123, 333, 25 * 60 * 60_000), {
      count: 1,
      recorded: true,
    });
    reloaded.clear("floods");
    assert.equal(reloaded.snapshot().floodStrikeUsers, 0);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("state store persists warnings and normalized duplicate text", () => {
  const directory = mkdtempSync(join(tmpdir(), "spyders-state-"));
  const path = join(directory, "state.json");

  try {
    const state = createStateStore(path);
    assert.equal(state.getWarnings(-100123, 333), 0);

    state.setWarnings(-100123, 333, 2);
    assert.equal(state.getWarnings(-100123, 333), 2);

    const first = state.recordText("  Повторный   текст ");
    const second = state.recordText("повторный текст");
    assert.equal(first.duplicate, false);
    assert.equal(second.duplicate, true);
    assert.equal(second.reportsCount, 2);

    const reloaded = createStateStore(path);
    assert.equal(reloaded.getWarnings(-100123, 333), 2);
    assert.equal(reloaded.snapshot().dedupeKeys, 1);
  } finally {
    rmSync(directory, { recursive: true });
  }
});
