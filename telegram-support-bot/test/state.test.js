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
