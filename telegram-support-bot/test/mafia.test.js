import test from "node:test";
import assert from "node:assert/strict";
import {
  applyMafia,
  mafiaView,
  newMafia,
  pendingNight,
  rolesFor,
} from "../src/mafia.js";

function createGame(count) {
  let game = { hostId: 1, state: newMafia(1), history: [] };
  for (let id = 2; id <= count; id += 1) {
    game = applyMafia(game, id, { type: "join" });
  }
  return applyMafia(game, 1, { type: "start" }, () => 0.9999);
}

test("Mafia roles scale with player count", () => {
  assert.deepEqual(rolesFor(5), ["don", "sheriff", "doctor", "civilian", "civilian"]);
  assert.equal(rolesFor(10).filter((role) => role === "mafia").length, 2);
  assert.equal(rolesFor(13).filter((role) => role === "mafia").length, 3);
  assert.throws(() => rolesFor(4), /between 5 and 20/);
});

test("roles stay private and the game advances through first night and day vote", () => {
  let game = createGame(5);
  assert.equal(game.state.phase.kind, "night");
  assert.equal(pendingNight(game.state), 2);
  assert.deepEqual(
    mafiaView(game.state, 4).players.map((player) => player.role),
    [null, null, null, "civilian", null],
  );

  game = applyMafia(game, 1, { type: "check", target: 4 });
  game = applyMafia(game, 2, { type: "check", target: 1 });
  assert.equal(game.state.phase.kind, "day");
  assert.equal(mafiaView(game.state, 2).myChecks[0].positive, true);

  game = applyMafia(game, 1, { type: "ready" });
  game = applyMafia(game, 2, { type: "ready" });
  game = applyMafia(game, 3, { type: "ready" });
  assert.equal(game.state.phase.kind, "vote");
  for (const id of [1, 2, 3, 4, 5]) {
    game = applyMafia(game, id, { type: "vote", target: id === 1 ? 2 : 1 });
  }
  assert.deepEqual(game.state.phase, { kind: "finished", winner: "town" });
  assert.ok(mafiaView(game.state, 4).players.every((player) => player.role !== null));
});

test("doctor can prevent a night elimination and cannot repeat a heal", () => {
  let game = createGame(5);
  game = applyMafia(game, 1, { type: "check", target: 4 });
  game = applyMafia(game, 2, { type: "check", target: 1 });
  for (const id of [1, 2, 3]) game = applyMafia(game, id, { type: "ready" });
  for (const id of [1, 2, 3, 4, 5]) game = applyMafia(game, id, { type: "vote", target: 0 });
  assert.equal(game.state.phase.kind, "night");

  game = applyMafia(game, 1, { type: "check", target: 4 });
  game = applyMafia(game, 1, { type: "kill", target: 5 });
  game = applyMafia(game, 2, { type: "check", target: 4 });
  game = applyMafia(game, 3, { type: "heal", target: 5 });
  assert.equal(game.state.phase.kind, "day");
  assert.equal(game.state.log.at(-1).killed, null);

  game = applyMafia(game, 1, { type: "ready" });
  game = applyMafia(game, 2, { type: "ready" });
  game = applyMafia(game, 3, { type: "ready" });
  for (const id of [1, 2, 3, 4, 5]) game = applyMafia(game, id, { type: "vote", target: 0 });
  assert.throws(
    () => applyMafia(game, 3, { type: "heal", target: 5 }),
    (error) => error.code === "same_patient",
  );
});
