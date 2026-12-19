// Echo Vault — browser side: Pollinations sign-in (Pollinations Pay), the
// realtime voice session through the SDK, microphone capture, audio playback,
// and the page UI. The rules live in game.js; this file only moves words
// between the player, the voice model, and the game engine.
//
// The model is the vault keeper: it hears the player and speaks the lines the
// engine hands it. It never judges answers itself — when the player says an
// answer it calls the submit_answer tool, the engine decides, and the tool
// result contains the exact line to read aloud next.
(function () {
  "use strict";

  const G = window.EchoVaultGame;
  const P = window.Pollinations;
  // Default (and only) model: realtime speech in + out, paid_only=false in
  // the catalog, so the whole game runs on quest credit.
  const MODEL = "openai/gpt-realtime-2.1-mini";
  const $ = (id) => document.getElementById(id);

  // ---- Sign-in: key comes back in the URL fragment, then lives in this tab.
  const back = new URLSearchParams(location.hash.slice(1));
  let apiKey = back.get("api_key") || sessionStorage.getItem("echo-vault-key");
  if (back.get("api_key")) sessionStorage.setItem("echo-vault-key", apiKey);
  if (back.get("error")) setStatus("Sign-in failed: " + back.get("error") + ". Try again.");
  history.replaceState(null, "", location.pathname + location.search);

  let game = null;
  let mode = "idle"; // idle | voice | practice
  let session = null;
  let mic = null;
  let ctx = null;
  let timerId = null;
  let secondsLeft = 0;
  const handledCalls = new Set();

  // ---- UI helpers ----
  function setStatus(text) { $("status").textContent = text; }
  function setOrb(state) { $("orb").className = "orb " + state; }

  function log(kind, text) {
    const p = document.createElement("p");
    p.className = kind;
    p.textContent = (kind === "host" ? "Keeper: " : kind === "you" ? "You: " : "") + text;
    $("log").append(p);
    $("log").scrollTop = $("log").scrollHeight;
  }

  function renderDoors() {
    const wrap = $("doors");
    wrap.textContent = "";
    for (let i = 0; i < G.DOORS; i++) {
      const d = document.createElement("div");
      let cls = "door";
      if (game && i < game.door) cls += " open";
      else if (game && game.status === "lost" && i === game.door) cls += " sealed";
      else if (game && game.status === "playing" && i === game.door) cls += " current";
      d.className = cls;
      const num = document.createElement("span");
      num.className = "num";
      num.textContent = game && i < game.door ? "🔓" : String(i + 1);
      const pts = document.createElement("span");
      pts.className = "pts";
      pts.textContent = G.doorPoints(i) + " pts";
      d.append(num, pts);
      wrap.append(d);
    }
  }

  function renderHud() {
    $("score").textContent = game ? String(game.score) : "0";
    $("lives").textContent = game
      ? "♥".repeat(Math.max(0, game.lives)) + "♡".repeat(Math.max(0, G.LIVES - game.lives))
      : "♥♥♥";
    $("door-label").textContent = game
      ? Math.min(game.door + 1, G.DOORS) + " / " + G.DOORS
      : "– / " + G.DOORS;
    renderDoors();
  }

  function showRiddle() {
    const riddle = game && game.status === "playing" ? G.currentRiddle(game) : null;
    $("riddle").textContent = riddle ? "“" + riddle.q + "”" : "";
  }

  function refreshButtons() {
    const playing = mode !== "idle";
    $("signin").disabled = playing || !P;
    $("signin").textContent = apiKey ? "Signed in ✓ (switch account)" : "Sign in with Pollinations";
    $("start").disabled = playing || !apiKey || !P;
    $("start").textContent = game && game.status !== "playing" ? "🎙️ Play again (voice)" : "🎙️ Start voice game";
    $("stop").disabled = !playing;
    $("practice").disabled = playing;
    $("typed").disabled = !playing;
    $("typed-send").disabled = !playing;
  }

  // ---- Door timer (generous: voice turns take a few seconds) ----
  function startTimer() {
    stopTimer();
    secondsLeft = G.DOOR_SECONDS;
    paintTimer();
    timerId = setInterval(() => {
      secondsLeft -= 1;
      paintTimer();
      if (secondsLeft <= 0) {
        stopTimer();
        log("sys", "Time ran out on this door.");
        handleVerdict(G.applyTimeout(game), true);
      }
    }, 1000);
  }
  function stopTimer() {
    if (timerId) clearInterval(timerId);
    timerId = null;
    $("timer").textContent = "–";
    $("timer").className = "";
  }
  function paintTimer() {
    const m = Math.floor(secondsLeft / 60);
    const s = String(secondsLeft % 60).padStart(2, "0");
    $("timer").textContent = m + ":" + s;
    $("timer").className = secondsLeft <= 20 ? "low" : "";
  }

  // ---- Verdicts from the engine ----
  // Returns the line for the keeper to speak. In practice mode (or for typed
  // answers) there is no tool call in flight, so we ask the keeper to narrate.
  function handleVerdict(verdict, narrate) {
    if (!verdict || verdict.kind === "over") return "";
    // In voice mode the keeper's transcript is logged as it speaks.
    if (verdict.say && mode !== "voice") log("host", verdict.say);
    renderHud();
    showRiddle();
    if (game.status === "playing") {
      if (verdict.kind === "correct") startTimer();
      setStatus(mode === "voice" ? "Listening… say your answer." : "Type your answer.");
      if (mode === "voice") setOrb("listening");
    } else {
      stopTimer();
      setOrb("idle");
      setStatus(
        game.status === "won"
          ? "🏆 You cracked the Echo Vault with " + game.score + " points!" +
            (mode === "voice" ? " Press Stop, then Play again for fresh doors." : "")
          : "🔒 The vault sealed shut. Final score " + game.score + "." +
            (mode === "voice" ? " Press Stop, then Play again for fresh doors." : ""),
      );
      if (mode === "practice") endGame("Practice game over.");
      else refreshButtons();
    }
    if (narrate && mode === "voice" && session && verdict.say) {
      sendGameEvent("Read this line to the player, exactly as written, then wait: " + verdict.say);
    }
    return verdict.say || "";
  }

  function judgeSpoken(answer) {
    log("you", answer);
    return handleVerdict(G.applyAnswer(game, answer), false);
  }

  // ---- Realtime session ----
  const TOOLS = [
    {
      type: "function",
      name: "submit_answer",
      description:
        "Call this the moment the player says an answer to the current riddle. " +
        "Pass their exact words. The game engine judges it and returns the line to read aloud.",
      parameters: {
        type: "object",
        properties: {
          answer: { type: "string", description: "The player's answer, in their exact words." },
        },
        required: ["answer"],
      },
    },
    {
      type: "function",
      name: "ask_hint",
      description: "Call this when the player asks for a hint or a clue.",
      parameters: { type: "object", properties: {} },
    },
    {
      type: "function",
      name: "repeat_riddle",
      description: "Call this when the player asks you to repeat the riddle or says they did not hear it.",
      parameters: { type: "object", properties: {} },
    },
  ];

  const INSTRUCTIONS = [
    "You are the keeper of the Echo Vault, hosting a spoken riddle game.",
    "The game engine (not you) decides whether answers are right.",
    "Rules you must follow:",
    "- When the player says an answer to the riddle, immediately call submit_answer with their exact words. Never judge the answer yourself, never say whether it is right or wrong before the tool result comes back.",
    "- When the player asks for a hint, call ask_hint. When they ask you to repeat, call repeat_riddle.",
    "- After every tool result, read its 'say' text aloud warmly, exactly as written, then stop and wait for the player.",
    "- Messages starting with [GAME] are instructions from the engine: follow them, do not call tools for them.",
    "- Never invent riddles, hints, scores, or answers. Never reveal an answer the engine has not revealed.",
    "- If the player says something unrelated, gently steer them back: they can answer, say hint, or say repeat.",
    "- Keep your own words to the 'say' text. Short, friendly, a little theatrical.",
  ].join("\n");

  function sendGameEvent(text) {
    if (!session) return;
    session.send({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "[GAME] " + text }],
      },
    });
    session.send({ type: "response.create" });
  }

  function onToolCall(name, args, callId) {
    if (!callId || handledCalls.has(callId)) return;
    handledCalls.add(callId);
    let say = "";
    if (!game || game.status !== "playing") {
      say = "The game is over. Tell the player to press play again for a fresh set of doors.";
    } else if (name === "submit_answer") {
      say = judgeSpoken(String((args && args.answer) || ""));
    } else if (name === "ask_hint") {
      say = handleVerdict(G.applyHint(game), false);
    } else if (name === "repeat_riddle") {
      say = G.repeatLine(game);
    } else {
      say = "Unknown command. Ask the player to answer, or say hint, or repeat.";
    }
    session.send({
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: callId,
        output: JSON.stringify({ say: say || "Wait for the player." }),
      },
    });
    session.send({ type: "response.create" });
  }

  async function startVoiceGame() {
    if (!P) {
      setStatus("The Pollinations SDK did not load (network?). Check your connection and reload, or play practice mode.");
      return;
    }
    if (!apiKey) {
      setStatus("Sign in first — the game runs on your own Pollinations balance.");
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setStatus("This browser cannot use a microphone here (needs https and mic permission). Typed answers and practice mode still work.");
      return;
    }
    game = G.createGame();
    handledCalls.clear();
    mode = "voice";
    renderHud();
    showRiddle();
    refreshButtons();
    setOrb("thinking");
    setStatus("Connecting to the vault keeper…");

    ctx = new AudioContext({ sampleRate: 24000 }); // PCM16 at 24 kHz both ways
    const out = ctx.createMediaStreamDestination();
    $("speaker").srcObject = out.stream;
    const playing = new Set();
    let playAt = 0;
    let replyLine = null;
    let micSource = null;

    try {
      mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      const source = ctx.createMediaStreamSource(mic); // before connecting, so a mic failure costs nothing
      session = await P.connectRealtime({
        apiKey,
        model: MODEL,
        session: { type: "realtime", instructions: INSTRUCTIONS, tools: TOOLS, tool_choice: "auto" },
      });
      micSource = source;
    } catch (err) {
      const hint = /permission|denied|notallowed/i.test(String(err && err.message))
        ? "Microphone permission was refused. Allow the mic, or use typed answers / practice mode."
        : "Could not start the voice session: " + (err && err.message ? err.message : err) +
          " Check your balance and sign-in, then try again — or play practice mode.";
      endGame(hint);
      return;
    }

    const current = session;
    setOrb("listening");
    setStatus("Connected. The keeper is speaking — then answer out loud.");
    startTimer();

    current.on("response.created", () => { replyLine = null; setOrb("thinking"); });
    current.on("response.output_audio_transcript.delta", (e) => {
      if (!replyLine) { replyLine = document.createElement("p"); replyLine.className = "host"; $("log").append(replyLine); }
      replyLine.textContent = "Keeper: " + (replyLine.dataset.text = (replyLine.dataset.text || "") + e.delta);
      $("log").scrollTop = $("log").scrollHeight;
    });
    current.on("response.output_audio.delta", (e) => {
      setOrb("speaking");
      const samples = P.base64ToPcm16(e.delta);
      const buffer = ctx.createBuffer(1, samples.length, 24000);
      buffer.copyToChannel(samples, 0);
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(out);
      node.onended = () => {
        playing.delete(node);
        if (playing.size === 0 && game && game.status === "playing") {
          setOrb("listening");
          setStatus("Listening… say your answer, or say hint / repeat.");
        }
      };
      playing.add(node);
      playAt = Math.max(playAt, ctx.currentTime);
      node.start(playAt);
      playAt += buffer.duration;
    });
    // Barge-in: talking over the keeper drops the queued reply audio.
    current.on("input_audio_buffer.speech_started", () => {
      for (const node of playing) { try { node.stop(); } catch (_) { /* already stopped */ } }
      playing.clear();
      playAt = 0;
      setOrb("listening");
      setStatus("Listening…");
    });
    current.on("response.function_call_arguments.done", (e) => {
      let args = {};
      try { args = JSON.parse(e.arguments || "{}"); } catch (_) { args = {}; }
      onToolCall(e.name, args, e.call_id);
    });
    // Fallback: some gateways only surface the call in the final response.
    current.on("response.done", (e) => {
      const items = (e.response && e.response.output) || [];
      for (const item of items) {
        if (item.type === "function_call") {
          let args = {};
          try { args = JSON.parse(item.arguments || "{}"); } catch (_) { args = {}; }
          onToolCall(item.name, args, item.call_id);
        }
      }
    });
    current.on("error", (e) => {
      const message = (e.error && e.error.message) || "The voice session hit an error.";
      log("sys", message);
      setStatus(message + " You can keep typing answers, or stop and restart.");
    });
    current.closed.then(({ reason }) => {
      if (session === current && mode === "voice") {
        endGame(reason ? "Voice session closed: " + reason : "Voice session closed. Usage is billed to your account now.");
      }
    });

    // Mic capture. ScriptProcessorNode is deprecated but needs no worklet
    // file, which keeps this a plain static site (same as the SDK example).
    const tap = ctx.createScriptProcessor(4096, 1, 1);
    tap.onaudioprocess = (e) => {
      if (session !== current) return;
      current.send({
        type: "input_audio_buffer.append",
        audio: P.pcm16ToBase64(e.inputBuffer.getChannelData(0)),
      });
    };
    micSource.connect(tap);
    tap.connect(ctx.destination); // outputs silence; keeps the processor running

    log("sys", "Voice game started. Model " + MODEL + " (quest credit).");
    sendGameEvent("Start the game. Read this line to the player, exactly as written, then wait: " + G.introLine(game));
  }

  // ---- Practice mode: full game, typed, no account or network needed ----
  function startPractice() {
    game = G.createGame();
    mode = "practice";
    renderHud();
    showRiddle();
    refreshButtons();
    setOrb("idle");
    setStatus("Practice mode — type your answers. No voice, no balance used.");
    log("host", G.introLine(game));
    startTimer();
    $("typed").focus();
  }

  function endGame(message) {
    if (session) { try { session.close(); } catch (_) { /* already closed */ } }
    session = null;
    if (mic) for (const track of mic.getTracks()) track.stop();
    mic = null;
    if (ctx) ctx.close();
    ctx = null;
    stopTimer();
    mode = "idle";
    setOrb("idle");
    if (message) setStatus(message);
    refreshButtons();
  }

  // ---- Typed answers (work in both modes) ----
  $("typed-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const text = $("typed").value.trim();
    if (!text || !game || game.status !== "playing") return;
    $("typed").value = "";
    const command = G.normalize(text);
    if (command === "hint" || command === "a hint" || command === "clue") {
      log("you", text);
      handleVerdict(G.applyHint(game), true);
    } else if (command === "repeat" || command === "repeat please" || command === "say it again") {
      log("you", text);
      const say = G.repeatLine(game);
      if (mode !== "voice") log("host", say);
      if (mode === "voice" && session) {
        sendGameEvent("Read this line to the player, exactly as written, then wait: " + say);
      }
    } else {
      log("you", text);
      handleVerdict(G.applyAnswer(game, text), true);
    }
  });

  // ---- Buttons ----
  $("signin").onclick = () => {
    if (!P) {
      setStatus("The Pollinations SDK did not load (network?). Reload the page, or play practice mode.");
      return;
    }
    // Scoped key: only this model, 1 Pollen budget, expires in a day.
    // The player sees and can change these on the consent screen.
    location.href = P.authorizeUrl({
      redirectUrl: location.href.split("#")[0],
      models: [MODEL],
      budget: 1,
      expiry: 1,
    });
  };
  $("start").onclick = startVoiceGame;
  $("practice").onclick = startPractice;
  $("stop").onclick = () =>
    endGame(
      mode === "voice"
        ? "Stopped. Usage is billed to your account when the session closes."
        : "Stopped.",
    );

  if (!P) {
    setStatus("The Pollinations SDK did not load (network?). Voice is unavailable, but practice mode works.");
  } else if (apiKey) {
    setStatus("Signed in. Press Start voice game and speak your answers.");
  }
  renderHud();
  refreshButtons();
})();
