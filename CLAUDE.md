# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

CareBridge is a voice-first bilingual clinic visit prototype (hackathon entry, "India Runs on Voice", healthcare track). A clinician and a patient/caregiver take turns on one device: record → transcribe → speaker confirms the transcript → translate → speak the translation to the other person. Ending the visit produces a source-linked summary the clinician approves before sharing/downloading. Exposed languages: `en-IN`, `hi-IN`, `ta-IN`, `kn-IN` (defaults: clinician English, patient Tamil).

`output/CareBridge-Handoff.md` is the full project handoff (hackathon context, provider matrix, deployment, what was tested, known gaps). Read it before larger changes.

## Commands

```sh
docker compose up --build      # main way to run; http://localhost:3000, no .env or keys needed
npm start                      # node >=22; loads .env only if present
npm run check                  # node --check server.mjs (syntax only)
for f in server.mjs public/*.js; do node --check "$f"; done   # syntax-check everything
```

There are **zero npm dependencies**, no build step, no bundler, no linter and no unit tests. Do not add dependencies or a build step casually; "starts with no secrets and no install" is a hackathon requirement.

The only automated test is `.github/workflows/smoke.yml`: it runs `docker compose up --wait` with both keys unset, then checks the page, every JS asset, `/health`, `/api/config` (`live: false`, providers `local`), and that `POST /api/translate` returns 503 `key_not_set`. Reproduce it locally by running the same compose command and the inline Python script.

Browser recording needs `localhost` or HTTPS. Don't open `public/index.html` as a file.

## Architecture

**Server (`server.mjs`)**: single-file Node HTTP server using only built-ins. Serves `public/` statically and proxies three cloud endpoints (`/api/transcribe` multipart WAV, `/api/translate` JSON, `/api/speak` JSON → base64 audio or streamed MP3) to Sarvam and/or ElevenLabs. `/api/config` tells the browser which providers are active. Provider selection happens once at startup from env vars:

| Keys set | STT | Translate | TTS |
|---|---|---|---|
| none | local Whisper (browser) | Chrome Translator API | local eSpeak |
| `SARVAM_API_KEY` | Sarvam Saaras v4 | Sarvam Translate | Sarvam Bulbul v3 |
| `ELEVENLABS_API_KEY` | ElevenLabs Scribe v2 | Chrome Translator API | ElevenLabs v3 |
| both | Sarvam | Sarvam | ElevenLabs |

`config.live` is `Boolean(SARVAM_API_KEY)`, i.e. tied to having cloud *translation*. Adding a new translation provider means changing that check and the setup flow in `public/app.js`. Live routes return 503 `key_not_set` when their provider is local, enforce same-origin, and cap concurrency at 4.

**Browser (`public/`)**: plain ES modules, no framework. `app.js` (~1.4k lines) is the orchestrator holding all visit state (setup, recording, drafts, confirmed turns, playback, tabs, summary approval, export). It decides per stage whether to call the server or the in-browser path:
- Recording: `audio.js` (`ClinicRecorder`, AudioWorklet in `recording-worklet.js` with ScriptProcessor fallback, 16 kHz mono WAV); `long-turn.js` splits long recordings/text to fit provider limits.
- Local STT: `local-transcription.js` → `transcription-worker.js` (Transformers.js Whisper-base, WASM, fetched from CDN on first use).
- Local translation: `browser-voice.js` (desktop Chrome Translator API only, so phones need Sarvam).
- Local TTS: `local-speech.js` → `speech-output-worker.js` (Spellophone/eSpeak). Setup instructions always use local TTS even in cloud mode.
- `spoken-audio.js` handles playback incl. MP3 streaming; `transcript-quality.js` rejects empty/repetitive/unreliable transcripts.
- `conversation-summary.js` builds the summary with **deterministic keyword/regex rules** (no LLM), keeping each item's source turn reference. `visit-summary-export.js` handles text format, share, clipboard, download.
- `visit-copy.js` holds all localized UI strings for the four languages. New UI text needs entries for every language. `scenario.js` defines `LANGUAGES`.

All visit data lives in browser memory only. There is no database, accounts or EHR integration.

## Coupling to keep in mind

- **GitHub Pages deploy (`pages.yml`)** copies `public/` and rewrites exact strings: `href="/styles.css"`, `src="/app.js"`, `href="/"` in `index.html`, and `request('/api/config')` in `app.js` (replaced with a static `api-config.json`). Changing those literals silently breaks the Pages demo.
- **Smoke test** hard-codes the list of JS files and asserts `index.html` contains `<title>CareBridge`, `Set up live visit`, and no `id="start-demo"`. Add any new `public/*.js` file to that list. The `Dockerfile` copies only `package.json`, `server.mjs` and `public/`.
- Preserve the product invariants: the speaker confirms before anything is translated, summary items link back to source turns, editing a turn resets summary approval, and the app starts and works with no credentials.

## Deployments

- Render (Docker, `/health` check, Sarvam key in dashboard): https://carebridge-clinic-v126.onrender.com/ . Live voice needs Sarvam credits; a page load succeeding doesn't prove provider calls work.
- GitHub Pages (key-free, desktop Chrome only): auto-deploys on push to `main` touching `public/**`.
