// Run with: node --test
const test = require("node:test");
const assert = require("node:assert/strict");
const G = require("./game.js");

// Deterministic rng so door order is stable in tests.
function seeded(seed) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

test("riddle pool is big enough and well formed", () => {
  assert.ok(G.RIDDLES.length >= 20);
  for (const r of G.RIDDLES) {
    assert.ok(r.q.length > 10, r.q);
    assert.ok(r.a.length > 0);
    assert.ok(r.hint.length > 0);
  }
});

test("a new game has 5 distinct doors, 3 lives, no score", () => {
  const game = G.createGame(seeded(7));
  assert.equal(game.riddles.length, 5);
  assert.equal(new Set(game.riddles.map((r) => r.q)).size, 5);
  assert.equal(game.lives, 3);
  assert.equal(game.score, 0);
  assert.equal(game.status, "playing");
});

test("door points climb 100..500", () => {
  assert.deepEqual([0, 1, 2, 3, 4].map(G.doorPoints), [100, 200, 300, 400, 500]);
});

test("matching accepts plain, phrased, and mis-heard answers", () => {
  const echo = G.RIDDLES[0];
  assert.equal(G.isCorrect("echo", echo), true);
  assert.equal(G.isCorrect("The answer is an echo!", echo), true);
  assert.equal(G.isCorrect("um, I think it is echo", echo), true);
  assert.equal(G.isCorrect("eko", echo), false); // too short for fuzzy
  const keyboard = G.RIDDLES[2];
  assert.equal(G.isCorrect("keybord", keyboard), true); // 1 edit, long word
  assert.equal(G.isCorrect("a keyboard", keyboard), true);
  const footsteps = G.RIDDLES[1];
  assert.equal(G.isCorrect("footstep", footsteps), true); // singular
  assert.equal(G.isCorrect("steps", footsteps), true); // alias
});

test("matching rejects wrong and empty answers", () => {
  const echo = G.RIDDLES[0];
  assert.equal(G.isCorrect("shadow", echo), false);
  assert.equal(G.isCorrect("", echo), false);
  assert.equal(G.isCorrect("   ", echo), false);
});

test("correct answers open doors, add points, and win the game", () => {
  const game = G.createGame(seeded(3));
  let verdict;
  for (let door = 0; door < 5; door++) {
    verdict = G.applyAnswer(game, G.currentRiddle(game).a);
    assert.equal(verdict.points, G.doorPoints(door));
  }
  assert.equal(game.status, "won");
  assert.equal(game.score, 1500);
  assert.equal(verdict.kind, "won");
  assert.match(verdict.say, /You win/);
});

test("wrong answers cost lives and the third one loses", () => {
  const game = G.createGame(seeded(5));
  assert.equal(G.applyAnswer(game, "banana").kind, "wrong");
  assert.equal(game.lives, 2);
  assert.equal(G.applyAnswer(game, "banana").kind, "wrong");
  const verdict = G.applyAnswer(game, "banana");
  assert.equal(verdict.kind, "lost");
  assert.equal(game.status, "lost");
  assert.match(verdict.say, /The answer was/);
  // No further play after the game ends.
  assert.equal(G.applyAnswer(game, "echo").kind, "over");
});

test("a hint cuts the door value by 30% and only charges once", () => {
  const game = G.createGame(seeded(9));
  const first = G.applyHint(game);
  assert.equal(first.kind, "hint");
  assert.equal(G.doorValue(game), 70);
  const again = G.applyHint(game);
  assert.equal(again.kind, "hint-again");
  assert.equal(G.doorValue(game), 70);
  const verdict = G.applyAnswer(game, G.currentRiddle(game).a);
  assert.equal(verdict.points, 70);
  assert.equal(G.doorValue(game), 200); // next door back to full value
});

test("timeout costs a life like a wrong answer", () => {
  const game = G.createGame(seeded(11));
  const verdict = G.applyTimeout(game);
  assert.equal(verdict.kind, "wrong");
  assert.equal(game.lives, 2);
});

test("intro and repeat lines carry the current riddle", () => {
  const game = G.createGame(seeded(13));
  assert.ok(G.introLine(game).includes(G.currentRiddle(game).q));
  assert.ok(G.repeatLine(game).includes(G.currentRiddle(game).q));
});

test("verdict lines never leak the answer while playing", () => {
  const game = G.createGame(seeded(17));
  const answer = G.currentRiddle(game).a;
  const wrong = G.applyAnswer(game, "banana");
  assert.ok(!wrong.say.toLowerCase().includes(answer.toLowerCase()));
  const hint = G.applyHint(game);
  assert.ok(!hint.say.toLowerCase().includes("answer was"));
});
