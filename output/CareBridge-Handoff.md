# CareBridge project and hackathon handoff

Prepared on 8 December 2026. Use this document with the public repository to continue the work in another AI assistant or evaluate a change to the app’s voice provider.

## The project in one paragraph

CareBridge is a working voice-first prototype for multilingual clinic visits in India. A clinician and a patient or adult caregiver take turns speaking on a shared device. Each speaker checks and confirms the transcript before CareBridge translates it and plays the translation aloud for the other person. At the end, the clinician reviews a structured summary, checks its sources in the original-language transcript, and approves the summary for sharing or download. The initial scenario is a Tamil-speaking caregiver meeting an English-speaking speech-language therapist about a child’s communication concerns. The workflow can also serve other outpatient intake and follow-up visits.

## Where to find it

| Item | Location and status |
|---|---|
| Public source code | [Sanjaykanth-m/CareBridge](https://github.com/Sanjaykanth-m/CareBridge), default branch `main`. |
| Verified app revision | [`b771ec7` — Organize visit summaries and add confirmed transcripts](https://github.com/Sanjaykanth-m/CareBridge/commit/b771ec7050061b6ff83a39c724ecadcfe721811b). This revision passed the Docker startup check. |
| Live cloud demo | [CareBridge on Render](https://carebridge-clinic-v126.onrender.com/). Use this address for the hosted voice workflow on phones and desktop browsers. The 8 December configuration check returned `live: true` with Sarvam for recognition and playback. Live requests require available provider credits. |
| Key-free demo | [CareBridge on GitHub Pages](https://sanjaykanth-m.github.io/CareBridge/). Use supported desktop Chrome for live translation and allow the initial public model downloads. |
| Final pitch deck | `CareBridge-Pitch-Deck-Submission.pdf`, a project artifact supplied separately by the owner. The cover links to the Render demo. |
| Three-minute video | The project owner reported uploading it. Suggested title is **CareBridge \| Voice-First Multilingual Clinic Visits \| 3-Minute Demo**. The YouTube URL, visibility and duration need the owner’s confirmation. |

The public repository contains the application source. Clone it for version control or a judge-style clean run. The owner’s hackathon dashboard or organizer communication is the source for submission and shortlisting status.

## Hackathon context

**India Runs on Voice** is the 2026 Scaler × Wispr Flow hackathon. Its purpose is to build tools for India where speaking is the primary way people get things done. The five tracks were civic services, healthcare, education, small business, and everyday access. **CareBridge fits healthcare**, particularly the regional-language intake problem. The official schedule describes an online warm-up with Idea, Prompt and Impact activities, an online build round, and an on-campus finale planned for 13 December for shortlisted teams. The rules allow solo entries or teams of up to three and permit different editors and AI development tools. Wispr Flow is an organizer’s building and dictation tool. The running CareBridge app uses its own speech pipeline. [Official hackathon page and FAQ](https://hackos.scaler.com/wispr/)

The build checklist shared in the project conversation asked for the following deliverables.

1. **Public GitHub code.** Include `docker-compose.yml`, publish a port that serves the app, start and show the main screen with no secrets or `.env`, provide `.env.example` for optional configuration, and have roughly 300 or more lines of custom code.
2. **Short YouTube demonstration.** A public or unlisted video at most three minutes long that shows the working product.
3. **PDF pitch deck.** Put the important points in selectable text. Cover the problem and solution, intended users and potential reach, technology dependencies with a cost or outage plan, and a launch plan.
4. **Optional hosted application.** Offer a working link for reviewers. The project prepared both a cloud demo and a desktop fallback.

The verified GitHub revision contains **3,658 nonblank lines in 18 application source files**, excluding deployment configuration and documentation. The matching Docker workflow passed on GitHub Actions. It started a clean checkout with no `.env` and both cloud keys unset, then checked the CareBridge page, scripts, stylesheet, health and configuration on port `3000`. A cloud translation request returned the expected `key_not_set` response. [Exact-commit Docker startup check](https://github.com/Sanjaykanth-m/CareBridge/actions/runs/46425894447) · [GitHub Pages deployment run](https://github.com/Sanjaykanth-m/CareBridge/actions/runs/46425894508)

## Problem, users and scope

- **Problem.** A clinician and the person describing a health concern may understand different languages. Intake becomes slower and important information can be lost, including when something started, where it happens and whether a symptom is present. A person can speak in a familiar language without navigating a long form.
- **First users.** Speech-language therapists and other outpatient clinicians on one side, with adult patients, parents or caregivers who are more comfortable in a regional language on the other. Clinic owners and managers would typically decide whether to adopt the tool.
- **First scenario.** The pitch deck calls the fictional therapy intake scenario **Wondermind**. A Tamil-speaking parent describes a child’s communication at home and at school. An English-speaking therapist clarifies the history and discusses next steps. That scenario is an illustration for the prototype.
- **Current languages.** English (`en-IN`), Hindi (`hi-IN`), Tamil (`ta-IN`) and Kannada (`kn-IN`). The setup defaults to English for the clinician and Tamil for the patient or caregiver. The code includes wider provider language lists, while these four are the choices exposed by the product.
- **Clinical scope.** CareBridge helps people communicate and review the conversation. Assessment, diagnosis and care decisions remain with the clinician. The current public build is a prototype for fictional visits. Real clinic use would need a separate review of consent, privacy, provider handling, clinical workflow and escalation to an interpreter.

## What the working application does

1. **Set up a live visit.** Choose a language for each adult. A consent step explains the selected processing mode and offers instructions in the selected languages. Recording requires browser microphone permission. The current landing page opens into live setup. The earlier scripted practice option was removed.
2. **Capture one speaker at a time.** The clinician and caregiver have separate microphone controls. Each displays a timer and input level and supports pause, resume, stop and cancel. CareBridge transcribes after Stop. Long recordings are processed in parts within the provider’s limits and returned as one draft. A speaker can also type a turn.
3. **Review before sending.** The speaker can replay their recording, type corrections, dictate a replacement or record the turn again. CareBridge catches some empty, repetitive or otherwise unreliable transcripts. The speaker confirms the text explicitly, since a plausible transcript can still be wrong.
4. **Translate and hand off.** Confirmation translates the text into the other person’s selected language. CareBridge displays the original and the translation, plays the translation aloud, and cues the listener to reply. If translation fails, the draft stays available for retry. Existing translated text stays readable if playback fails, with replay available.
5. **Review the visit.** During a visit the **Summary** tab offers a short preview. **End visit** opens a structured summary of confirmed details, including concerns, background or timeline, daily life and communication, clinician observations and guidance, questions, and follow-up where discussed. Each summary item links to its source turn.
6. **Inspect the transcript.** **Transcript** shows both speakers’ exact confirmed text in chronological order in the language each spoke. Translations expand separately. Recorded audio can be replayed when available. Correcting and reconfirming a turn updates the summary and resets approval.
7. **Approve, export and clear.** The clinician can listen to the summary in the patient’s language. After approval, the clinician can download a `.txt` copy in their selected language or share the approved patient-language text using the device’s share sheet, clipboard or manual copy. **Finish and clear visit** clears the in-app conversation and recordings. Copies already downloaded or shared remain with their recipients.

## Technology stack

| Layer | Implementation |
|---|---|
| Interface | Plain HTML, CSS and JavaScript ES modules. `public/index.html` and `public/styles.css` define the screens. `public/app.js` coordinates setup, language choice, recording, confirmed turns, playback, tabs, exports and state. `public/visit-copy.js` contains localized controls and instructions. |
| Recording and playback | Browser `getUserMedia` and Web Audio, with an AudioWorklet and a ScriptProcessor fallback. `public/audio.js` encodes mono 16-bit PCM WAV at 16 kHz. `public/long-turn.js` splits long recordings. `public/transcript-quality.js` checks some recognition failures. `public/spoken-audio.js` handles playback and optional MP3 streaming where supported. |
| Server | Node.js 22 or later using native HTTP and web APIs for JSON, forms, upstream requests and streaming. `server.mjs` serves the UI and voice endpoints. `package.json` declares zero npm dependencies. |
| Cloud pipeline | The verified Render configuration used **Sarvam AI**. **Saaras v4** recognizes speech using `codemix`, **Sarvam Translate v1** translates confirmed text, and **Bulbul v3** generates spoken WAV replies. ElevenLabs support remains optional. [Sarvam models](https://docs.sarvam.ai/api/getting-started/models) |
| Local browser pipeline | `public/transcription-worker.js` runs quantized multilingual Xenova Whisper-base in Transformers.js 3.8.1 using WASM. `public/browser-voice.js` uses desktop Chrome’s built-in Translator API. `public/speech-output-worker.js` uses Spellophone 0.2.1 and eSpeak to synthesize audio in a worker. First use can require downloads of the public assets. [Chrome Translator](https://developer.chrome.com/docs/ai/translator-api) · [Whisper-base model](https://huggingface.co/Xenova/whisper-base) · [Spellophone browser guide](https://spellophone.spellingcreator.org/guide/browser) |
| Summary and export | `public/conversation-summary.js` uses deterministic JavaScript rules to select excerpts from confirmed text, group them and keep source-turn references. `public/visit-summary-export.js` builds the plain-text output and handles share, clipboard and download. The app needs no separate summarization model. |
| Visit storage | Transcripts, draft state and playback clips live in browser memory for the visit. The application has no database, accounts or electronic health record write-back. With cloud processing enabled, the recording or the relevant text passes through the Node server to the configured provider. Provider retention depends on account settings and terms. |
| Packaging and operations | Docker with `node:22-alpine`, a non-root runtime and Docker Compose binding `3000:3000`. A GitHub Actions job checks key-free Docker startup. A second workflow publishes the static version to GitHub Pages. Render runs the Docker backend from the repository. Codex helped build the application and submission materials. |

### Which voice provider is used under each configuration

| Server configuration | Speech recognition | Translation | Speech playback |
|---|---|---|---|
| Neither key set | Local Whisper-base | Chrome Translator | Local eSpeak |
| Sarvam key only, the verified Render setup | Sarvam Saaras v4 | Sarvam Translate v1 | Sarvam Bulbul v3 |
| ElevenLabs key only | ElevenLabs Scribe v2 | Chrome Translator | ElevenLabs Eleven v3 |
| Both keys | Sarvam Saaras v4 | Sarvam Translate v1 | ElevenLabs Eleven v3 |

ElevenLabs Eleven v3 is enabled as the cloud playback choice when its key is configured. Its voice can be overridden globally or for each of the four languages. The Chrome Translator paths still need desktop Chrome. Phone translation requires a cloud translation provider in the current setup. Visit setup instructions use local Spellophone/eSpeak playback even when live replies use a cloud provider. [CareBridge voice configuration](https://github.com/Sanjaykanth-m/CareBridge#voice-connections) · [ElevenLabs models](https://elevenlabs.io/docs/overview/models)

## Running and deploying

Run this from the repository root and open `http://localhost:3000`.

```sh
docker compose up --build
```

With Node.js 22 or later, `npm start` runs the server directly and loads `.env` only if it exists. `npm run check` checks server syntax. Do not open `public/index.html` directly as a file. The app expects to load assets and APIs over an HTTP origin, and browser recording requires HTTPS or localhost.

`.env.example` documents optional settings with empty values. Server environment variables include `SARVAM_API_KEY`, `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, and the `_EN`, `_HI`, `_TA` and `_KN` overrides. Set `PORT` only to change the listening port. Keep actual keys in local secret storage or Render’s environment settings. A new AI assistant only needs this handoff and the public GitHub repository for an initial review.

| Endpoint | Contract |
|---|---|
| `GET /health` | Service health. Also exposed at `/healthz` and `/api/health`. |
| `GET /api/config` | Public capabilities. Includes `live`, `speechProvider`, `transcriptionProvider`, supported languages and recording limits. It returns no credentials. |
| `POST /api/transcribe` | Multipart request with WAV `file` and `language`. Returns transcript `text`. |
| `POST /api/translate` | JSON `{text, source, target}`. Returns translated `text`. |
| `POST /api/speak` | JSON `{text, language}`. Returns base64 `audio` with `mimeType`. ElevenLabs can stream MP3 when requested by the browser. |

GitHub Pages publishes `public/` and generates static local-provider config. It cannot call the Node cloud endpoints. Render runs the root `Dockerfile` as an HTTPS web service with `/health` for its health check. The service was created from the public GitHub URL and deployed with **Deploy latest commit** in Render. Confirm the deployed revision after future changes. [Render web services](https://render.com/docs/web-services)

## What was tested and what to carry forward

- **Startup.** The exact-commit GitHub Actions run verified key-free Docker startup. Server and browser JavaScript syntax checks passed on the current source snapshot.
- **Cloud voice.** The hosted flow was exercised with fictional English–Tamil examples, including recognition on generated Tamil audio, translation in both directions, and speech generation in both languages. When the Sarvam balance was empty the app showed the provider error. After credits were added, voice worked again. Treat a successful page load and a successful provider request as separate checks.
- **Summary and transcript.** The redesigned workflow was exercised on Render with a bilingual visit. A summary link opened the precise original Tamil turn and its expandable English translation. Local UI testing verified that correcting a turn updated the summary and that approval enabled share and download.
- **Accuracy.** In one test, an ambiguous source phrase about a child became more specific in translation. Check that both the transcript and translation preserve ages, numbers, time ranges, uncertainty, and negation. A separate bilingual evaluation is needed to measure accuracy across visits.
- **Phone testing.** The cloud configuration removes the dependency on desktop Chrome’s Translator API. Live microphone capture and playback on physical iPhone and Android devices remain acceptance tests. Use the top-level HTTPS link and fictional details. The static Pages version is meant for supported desktop Chrome.
- **Fallback and costs.** Monitor provider credits and cost per completed visit, including retries. If the cloud provider is unavailable or too costly, open the key-free desktop version on supported equipment after its downloads. There is no transparent provider failover during a visit. Use a qualified interpreter or the clinic’s normal workflow whenever the meaning remains unclear. [Sarvam credits and errors](https://docs.sarvam.ai/api/getting-started/errors-troubleshooting)

## Pitch and rollout plan

The seven-slide deck covers the healthcare language gap, the live visit workflow, users and potential reach, technology dependencies and fallback, a 60-day pilot, and expansion. The pilot starts with three independent Tamil Nadu clinics that handle Tamil–English visits. Recruit through therapist contacts and local referrals. Rehearse with fictional visits, record a baseline for the existing intake process, and use supervised consented sessions only once pilot requirements are agreed.

The deck estimates **24 to 80 eligible visits per month** across three to ten clinics at eight visits per clinic. It proposes measuring clinician approval of the summary, match rates for key facts in bilingual review, repeat use, time per visit, unit cost and willingness to pay. The proposed pilot targets are **80% of enrolled visits reaching a clinician-approved summary** and **95% of checked key facts matching the source**. These figures are planning assumptions and targets. Clinical adoption and measured outcomes are still to be established.

The growth plan moves from small clinics to medium and multi-site clinics, then hospital outpatient departments and selected international settings. A key roadmap item is to **pilot an integration with existing clinic software** so staff can open CareBridge from their existing workflow and place the clinician-approved summary into the patient record. Today the handoff is through text sharing and download. The deck proposes testing a clinic subscription with an included visit allowance and pricing against real voice and support costs.

## Continuing with a different AI provider

**For a new development assistant**, provide this file and the public repository. Ask it to inspect the code and the Docker workflow before changing anything. When working on the app, preserve the confirmed-turn flow, source-linked review and the ability to start without credentials.

**For a new runtime voice provider**, first define which stage to replace. Transcription, translation and playback can use different providers. The current upstream integrations are implemented directly in `server.mjs`. To keep the browser flow working, preserve the endpoint contracts and update `/api/config` consistently. The current mobile `live` capability is tied to a configured Sarvam translation key, so a new translation provider also needs a deliberate change to that capability check and the setup flow in `public/app.js`.

Validate both speaking directions, all four exposed languages, mixed speech, longer recordings and retries, transcript correction, source-linked summaries, playback, exports and phone microphone permission. Keep the no-key Docker smoke test passing. Verify the live app using a small fictional visit before changing demo links or pitch claims.
