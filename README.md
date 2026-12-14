# Echo Vault

[![Made with pollinations.ai](https://raw.githubusercontent.com/pollinations/pollinations/main/packages/ui/src/brand/badge-made-with.svg)](https://pollinations.ai/?ref=badge)

A game you play by speaking. Five vault doors, three lives: the keeper reads
a riddle out loud, you say the answer, and the door opens — or doesn't.

**Play:** https://echo-vault.pollinations.app *(once published — see below)*

## How to play

1. Sign in with Pollinations. The game runs on your own balance
   ([Pollinations Pay](https://github.com/pollinations/pollinations/blob/main/BRING_YOUR_OWN_POLLEN.md));
   the sign-in asks for a scoped key that can only use the game's voice
   model, capped at 1 Pollen, expiring in a day. You can change both on the
   consent screen.
2. Press **Start voice game** and allow the microphone.
3. Listen to the riddle, then say the answer. Just the answer works, and so
   does "the answer is …". Slight mis-hearings usually still count.
4. Say **"hint"** for a clue (that door is then worth 30% less) or
   **"repeat"** to hear the riddle again.
5. Wrong answers and running out of time (2:30 per door) cost a life.
   Open all five doors to win; lose all three lives and the vault seals.

No microphone handy? You can type answers during a voice game, and there's
an offline practice mode that plays the full game with no account and no
balance used. Headphones help in voice mode — otherwise the keeper may hear
itself through your speakers.

## How it works

- **Voice:** one realtime WebSocket, speech in and speech out, through the
  [Pollinations SDK](https://www.npmjs.com/package/@pollinations/sdk)
  (`connectRealtime`), model `openai/gpt-realtime-2.1-mini`. That model is
  `paid_only: false` in the [model catalog](https://gen.pollinations.ai/models),
  so the complete game runs on quest credit — no paid balance needed.
  Usage is billed to the player's account when the session closes.
- **The keeper never judges.** The model hosts: it hears the player and
  speaks the lines the game engine hands it. When the player answers, the
  model calls a `submit_answer` tool with their exact words; the engine in
  `game.js` decides right or wrong (generous matching: filler words,
  aliases, singular/plural, small spelling slips on long answers) and
  returns the exact line to read next. Hints and repeats are tools too.
  Answers are never sent to the model, so it can't leak them.
- **Audio:** mic → PCM16 24 kHz → `input_audio_buffer.append`; reply audio
  plays through an `<audio>` element so the browser can use it as the
  echo-cancellation reference. Talking over the keeper drops the queued
  reply (barge-in). Same shape as the SDK's
  [realtime-voice example](https://github.com/pollinations/pollinations/blob/main/packages/sdk/examples/realtime-voice.html).
- **Sign-in:** `authorizeUrl` from the SDK; the scoped key returns in the
  URL fragment and is kept only in `sessionStorage` for the tab. Nothing is
  stored on the site — it's plain static files.

## Files

| File | What |
| --- | --- |
| `index.html` | Page, how-to-play, SDK + game scripts |
| `style.css` | Vault theme, doors, status orb |
| `game.js` | Pure game rules: riddles, matching, scoring (no DOM/network) |
| `app.js` | Sign-in, realtime session, mic/playback, UI wiring |
| `game.test.js` | Unit tests for the rules |

## Run it locally

Serve the folder over http(s) — sign-in redirects back to the page and
browsers only allow the microphone there:

```sh
npx serve .
# or: python3 -m http.server
```

Tests (game rules only, no network):

```sh
node --test
```

## Publish on Pollinations Sites

Static hosting at `https://<name>.pollinations.app`, via the
[polli CLI](https://gen.pollinations.ai/docs/tag/sites):

```sh
npm install -g @pollinations/cli
polli auth login
polli sites deploy . --name echo-vault --verify
# → https://echo-vault.pollinations.app
```

Deploying the same name again replaces the site. `polli sites list` shows
your sites, `polli sites delete echo-vault` takes it offline. (The REST/SDK
route also works: `PUT https://gen.pollinations.ai/account/sites/echo-vault`
with the files inline; API keys need the `machines` account permission.)

Built for Pollinations quest #22483.
