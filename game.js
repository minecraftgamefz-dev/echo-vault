// Echo Vault — pure game logic. No DOM, no network: the page (app.js) owns
// the microphone and the realtime session, this file owns the rules.
// Loaded as a plain script in the browser and required by game.test.js in Node.
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.EchoVaultGame = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // Each riddle: spoken question, canonical answer, accepted aliases, hint.
  // Answers are single words or short phrases on purpose — they have to
  // survive speech recognition.
  const RIDDLES = [
    { q: "I speak without a mouth and hear without ears. I have no body, but I come alive with wind. What am I?", a: "echo", aliases: ["an echo", "the echo"], hint: "You are standing in my vault." },
    { q: "The more of me you take, the more you leave behind. What am I?", a: "footsteps", aliases: ["footstep", "steps", "foot prints", "footprints"], hint: "Think about walking." },
    { q: "I have keys but open no locks. I have space but no room. You can enter, but you cannot go inside. What am I?", a: "keyboard", aliases: ["a keyboard", "computer keyboard"], hint: "You might be looking at one right now." },
    { q: "What has a head and a tail, but no body?", a: "coin", aliases: ["a coin"], hint: "Flip me to decide." },
    { q: "What gets wetter the more it dries?", a: "towel", aliases: ["a towel"], hint: "You use me after a shower." },
    { q: "What has many teeth but cannot bite?", a: "comb", aliases: ["a comb", "hair comb"], hint: "I run through hair." },
    { q: "What runs but never walks, has a mouth but never talks, has a bed but never sleeps?", a: "river", aliases: ["a river", "stream"], hint: "I flow to the sea." },
    { q: "What has one eye but cannot see?", a: "needle", aliases: ["a needle", "sewing needle"], hint: "Thread goes through me." },
    { q: "What belongs to you, but everyone else uses it more than you do?", a: "name", aliases: ["your name", "my name"], hint: "People call you by it." },
    { q: "What has hands but cannot clap?", a: "clock", aliases: ["a clock", "watch", "a watch"], hint: "I tell you the time." },
    { q: "What can you catch, but never throw?", a: "cold", aliases: ["a cold", "the cold"], hint: "It makes you sneeze." },
    { q: "What has a neck but no head?", a: "bottle", aliases: ["a bottle"], hint: "You drink from me." },
    { q: "What goes up but never comes down?", a: "age", aliases: ["your age", "my age"], hint: "It increases every birthday." },
    { q: "What has words but never speaks?", a: "book", aliases: ["a book"], hint: "You read me." },
    { q: "What is full of holes but still holds water?", a: "sponge", aliases: ["a sponge"], hint: "I live by the sink." },
    { q: "What question can you never answer yes to?", a: "are you asleep", aliases: ["are you sleeping", "are you asleep yet"], hint: "Answering it proves the opposite." },
    { q: "What has a thumb and four fingers but is not alive?", a: "glove", aliases: ["a glove", "gloves"], hint: "Wear me in winter." },
    { q: "What can travel all around the world without leaving its corner?", a: "stamp", aliases: ["a stamp", "postage stamp"], hint: "I ride on envelopes." },
    { q: "What has thirteen hearts but no other organs?", a: "deck of cards", aliases: ["cards", "a deck of cards", "playing cards", "deck"], hint: "Shuffle me." },
    { q: "What breaks the moment you say its name?", a: "silence", aliases: ["the silence"], hint: "Saying anything ends it." },
    { q: "What can fill a room without taking up any space?", a: "light", aliases: ["sunlight"], hint: "Flip a switch." },
    { q: "What has legs but does not walk?", a: "table", aliases: ["a table", "chair", "a chair"], hint: "You eat at me, or sit on me." },
    { q: "What is always in front of you but cannot be seen?", a: "future", aliases: ["the future", "tomorrow"], hint: "It has not happened yet." },
    { q: "What gets bigger the more you take away from it?", a: "hole", aliases: ["a hole"], hint: "Digging makes me grow." },
  ];

  const DOORS = 5;
  const LIVES = 3;
  const DOOR_SECONDS = 150;
  const HINT_COST = 0.3; // fraction of the door's points

  function doorPoints(doorIndex) {
    return 100 * (doorIndex + 1); // 100, 200, 300, 400, 500
  }

  // --- Answer matching: generous on purpose, voice transcripts are noisy. ---
  function normalize(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/['’]/g, "")
      .replace(/[^a-z0-9 ]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  const FILLER = [
    "the answer is", "answer is", "i think it is", "i think its", "it is",
    "its", "is it", "maybe", "um", "uh", "hmm", "please", "the", "a", "an",
  ];

  function stripFiller(text) {
    let out = " " + normalize(text) + " ";
    for (const phrase of FILLER) {
      out = out.split(" " + phrase + " ").join(" ");
    }
    return out.replace(/\s+/g, " ").trim();
  }

  function levenshtein(a, b) {
    const rows = a.length + 1;
    const cols = b.length + 1;
    const dist = Array.from({ length: rows }, (_, i) =>
      Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
    );
    for (let i = 1; i < rows; i++) {
      for (let j = 1; j < cols; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        dist[i][j] = Math.min(
          dist[i - 1][j] + 1,
          dist[i][j - 1] + 1,
          dist[i - 1][j - 1] + cost,
        );
      }
    }
    return dist[a.length][b.length];
  }

  function singular(word) {
    return word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word;
  }

  function closeEnough(spoken, target) {
    if (!spoken || !target) return false;
    if (spoken === target) return true;
    if (singular(spoken) === singular(target)) return true;
    // The answer spoken inside a longer sentence still counts.
    if ((" " + spoken + " ").includes(" " + target + " ")) return true;
    if ((" " + spoken + " ").includes(" " + singular(target) + " ")) return true;
    // Small recognition slips on longer answers.
    const limit = target.length >= 9 ? 2 : target.length >= 5 ? 1 : 0;
    return limit > 0 && levenshtein(spoken, target) <= limit;
  }

  function isCorrect(spoken, riddle) {
    const cleaned = stripFiller(spoken);
    if (!cleaned) return false;
    const targets = [riddle.a, ...(riddle.aliases || [])].map(stripFiller);
    return targets.some((target) => closeEnough(cleaned, target));
  }

  // --- Game state ---
  function shuffled(items, rng) {
    const out = items.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  function createGame(rng) {
    const random = typeof rng === "function" ? rng : Math.random;
    return {
      riddles: shuffled(RIDDLES, random).slice(0, DOORS),
      door: 0, // index of the door being attempted
      lives: LIVES,
      score: 0,
      hintUsed: false,
      wrongOnDoor: 0,
      status: "playing", // playing | won | lost
      history: [],
    };
  }

  function currentRiddle(game) {
    return game.riddles[game.door] || null;
  }

  function doorValue(game) {
    const base = doorPoints(game.door);
    return game.hintUsed ? Math.round(base * (1 - HINT_COST)) : base;
  }

  // Returns a verdict object; `say` is the exact line the voice host reads.
  function applyAnswer(game, spoken) {
    if (game.status !== "playing") return { kind: "over", say: "" };
    const riddle = currentRiddle(game);
    if (isCorrect(spoken, riddle)) {
      const points = doorValue(game);
      game.score += points;
      game.history.push({ door: game.door, result: "opened", points });
      const openedDoor = game.door + 1;
      game.door += 1;
      game.hintUsed = false;
      game.wrongOnDoor = 0;
      if (game.door >= DOORS) {
        game.status = "won";
        return {
          kind: "won",
          points,
          say:
            "Correct! The final door swings open. You cracked the Echo Vault " +
            "with " + game.score + " points and " + game.lives +
            (game.lives === 1 ? " life" : " lives") + " to spare. You win!",
        };
      }
      return {
        kind: "correct",
        points,
        say:
          "Correct! Door " + openedDoor + " opens. Plus " + points +
          " points, score " + game.score + ". Door " + (game.door + 1) +
          " of " + DOORS + ". " + currentRiddle(game).q,
      };
    }
    game.lives -= 1;
    game.wrongOnDoor += 1;
    game.history.push({ door: game.door, result: "wrong", spoken: String(spoken || "") });
    if (game.lives <= 0) {
      game.status = "lost";
      return {
        kind: "lost",
        say:
          "That is not it, and that was your last life. The vault seals shut. " +
          "The answer was " + riddle.a + ". Final score " + game.score +
          ". Press play again to try a fresh set of doors.",
      };
    }
    return {
      kind: "wrong",
      say:
        "Not quite. You have " + game.lives +
        (game.lives === 1 ? " life" : " lives") +
        " left. Listen again: " + riddle.q +
        " Say hint if you want a clue.",
    };
  }

  function applyHint(game) {
    if (game.status !== "playing") return { kind: "over", say: "" };
    const riddle = currentRiddle(game);
    if (game.hintUsed) {
      return { kind: "hint-again", say: "Your hint was: " + riddle.hint };
    }
    game.hintUsed = true;
    return {
      kind: "hint",
      say:
        "Hint: " + riddle.hint + " This door is now worth " +
        doorValue(game) + " points.",
    };
  }

  function applyTimeout(game) {
    if (game.status !== "playing") return { kind: "over", say: "" };
    // Time running out costs a life, same as a wrong answer.
    return applyAnswer(game, "");
  }

  function introLine(game) {
    return (
      "Welcome to the Echo Vault. Five doors, three lives. I read a riddle, " +
      "you say the answer out loud. Say hint for a clue, or repeat to hear " +
      "the riddle again. Door 1 of " + DOORS + ", worth " +
      doorPoints(0) + " points. " + currentRiddle(game).q
    );
  }

  function repeatLine(game) {
    if (game.status !== "playing") return "";
    return "Door " + (game.door + 1) + " of " + DOORS + ". " + currentRiddle(game).q;
  }

  return {
    RIDDLES,
    DOORS,
    LIVES,
    DOOR_SECONDS,
    HINT_COST,
    doorPoints,
    normalize,
    stripFiller,
    levenshtein,
    isCorrect,
    createGame,
    currentRiddle,
    doorValue,
    applyAnswer,
    applyHint,
    applyTimeout,
    introLine,
    repeatLine,
  };
});
