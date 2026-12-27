import test from "node:test";
import assert from "node:assert/strict";
import {
  applyPartyAction,
  newPartyQuiz,
  partyQuestion,
} from "../src/party.js";

test("party quiz lobby supports player and round settings before starting", () => {
  let game = newPartyQuiz(-100123, 1, "game-1");
  game = applyPartyAction(game, 2, { type: "join" });
  game = applyPartyAction(game, 1, { type: "set_limit", value: 12 });
  game = applyPartyAction(game, 1, { type: "set_rounds", value: 10 });
  game = applyPartyAction(game, 1, { type: "start" });

  assert.equal(game.maxPlayers, 12);
  assert.equal(game.totalRounds, 10);
  assert.equal(game.phase, "question");
  assert.equal(game.round, 1);
  assert.throws(
    () => applyPartyAction(game, 1, { type: "set_rounds", value: 3 }),
    (error) => error.code === "finished" || error.code === "started",
  );
});

test("quiz awards points only after all players answer and progresses to the score", () => {
  let game = newPartyQuiz(-100123, 1, "game-2");
  game = applyPartyAction(game, 2, { type: "join" });
  game = applyPartyAction(game, 1, { type: "start" });
  const correct = partyQuestion(1).answer;
  game = applyPartyAction(game, 1, { type: "answer", value: correct });
  assert.equal(game.phase, "question");
  game = applyPartyAction(game, 2, { type: "answer", value: correct });
  assert.equal(game.phase, "result");
  assert.deepEqual(game.scores, { 1: 1, 2: 1 });
  assert.throws(
    () => applyPartyAction(game, 1, { type: "answer", value: correct }),
    (error) => error.code === "wrong_phase",
  );
  game = applyPartyAction(game, 1, { type: "next" });
  assert.equal(game.phase, "question");
  assert.equal(game.round, 2);
  game = applyPartyAction(game, 1, { type: "end" });
  assert.equal(game.phase, "finished");
});

test("party quiz rejects unauthorized settings, answers, and invalid player limits", () => {
  const game = newPartyQuiz(-100123, 1, "game-3");
  assert.throws(
    () => applyPartyAction(game, 2, { type: "set_limit", value: 8 }),
    (error) => error.code === "not_host",
  );
  assert.throws(
    () => applyPartyAction(game, 1, { type: "set_limit", value: 1 }),
    (error) => error.code === "bad_limit",
  );
  assert.throws(
    () => applyPartyAction(game, 1, { type: "start" }),
    (error) => error.code === "too_few",
  );
});
