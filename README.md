<div align="center">

# CareBridge.ai

### Meet Saathi, your AI medical interpreter.

Doctors and patients who don't share a language can talk naturally, in English and 10 Indian languages.<br/>
One phone, two people, no app to install.

[**▶ Try the live app**](https://carebridge-clinic-v126.onrender.com) · [How it works](#how-it-works) · [Clinical safety](#clinical-safety) · [Run it locally](#run-it-locally)

![Node 22](https://img.shields.io/badge/Node-22-1D6B52) ![Zero dependencies](https://img.shields.io/badge/npm%20dependencies-0-1D6B52) ![Languages](https://img.shields.io/badge/languages-11-B5560F) ![Built for](https://img.shields.io/badge/India%20Runs%20on%20Voice-healthcare-B5560F)

<img src="docs/screenshots/home.png" alt="CareBridge.ai home page: Meet Saathi, your AI medical interpreter" width="900" />

</div>

---

## The problem

India's doctors and patients often don't speak the same language. A migrant worker in Bengaluru, an elderly parent at a Chennai hospital, a family explaining a child's speech difficulty to a therapist: today they rely on a relative, a ward attendant, or gestures. Instructions get lost, doses get misheard, and patients leave without understanding their own care.

## What Saathi does

Saathi sits between the doctor and the patient and interprets the whole visit by voice.

| | |
|---|---|
| 🎙️ **Voice first** | The patient picks their language by speaking and gives consent by voice. A typical visit takes about three taps. |
| 🔁 **Hands-free turn-taking** | Saathi listens, notices when someone has finished, translates, speaks it aloud in the other language, then opens the mic for the other person. |
| 💊 **Clinical safety built in** | Medicine names, strengths and numbers are locked so translation can't change them, and every dose line waits for the doctor's ✓ before it is spoken. |
| 📝 **Visit summary and prescription** | When the visit ends, the doctor gets an editable summary and prescription. The patient gets a version in their own language, with a picture schedule and **Read aloud**. |
| 🔗 **Share without an app** | Send the patient view as a WhatsApp link or QR code, optionally protected by a 4-digit PIN. |
| 🛟 **Keeps working when AI fails** | If the main AI provider goes down mid-visit, a backup takes over automatically. |

**Languages:** English, Hindi, Bengali, Gujarati, Kannada, Malayalam, Marathi, Odia, Punjabi, Tamil, Telugu.

## How it works

```mermaid
flowchart LR
    A[🎙️ Speaker] --> B[Turn detection<br/>in the browser]
    B --> C[Speech-to-text<br/>Sarvam Saaras v4]
    C --> D[Medicine & number lock<br/>+ safety checks]
    D --> E[Translation<br/>Sarvam-Translate]
    E --> F{Medicine or dose<br/>in the line?}
    F -- yes --> G[Doctor reviews ✓]
    F -- no --> H[Voice<br/>Sarvam Bulbul v3]
    G --> H
    H --> I[🔊 Listener]
    C -. outage .-> J[Microsoft Azure<br/>Speech + Translator]
    E -. outage .-> J
    H -. outage .-> J
```

- **Front end:** plain HTML, CSS and JavaScript. No framework, no build step.
- **Server:** a single Node 22 file (`server.mjs`) with **zero npm dependencies**. It proxies the AI providers, so API keys never reach the browser.
- **Providers:** Sarvam AI for speech-to-text, translation, voice and summaries. Microsoft Azure Speech and Translator as the automatic backup.
- **Hosting:** Docker on Render, with a `/health` check and a smoke test in GitHub Actions.

## Clinical safety

Translation models handle sentences well but slip on the details that matter most in medicine. Saathi adds its own layer on top of the APIs:

- **Medicine and number lock.** Medicine names, strengths, dose codes (like `1-0-1`) and numbers are masked before translation, restored afterwards, and checked by back-translation.
  On 50 prescription lines in 5 languages, plain machine translation kept **50.5%** of these terms exactly. With the lock, Saathi kept **99% (104/105)**. [Full results](output/build-depth/eval-results.md)
- **Indian medicine data pack.** About 160 Indian brands and 90 generics, with checks for allergy class, duplicate drugs, risky painkiller pairs, daily maximum dose and pregnancy.
- **Doctor in the loop.** Any line with a medicine, dose or duration appears on an editable card and is spoken only after the doctor's ✓. Lines translated by the backup provider always go to the doctor.

## Reliability

Saathi is tested the way real clinics break things: background noise, long silences, code-mixed speech, Wi-Fi drops, and providers going down.

- **Fallback ladder:** Sarvam (with a time limit and one retry) → Microsoft Azure → the device's own voice, a show-to-patient text card, or typing. A circuit breaker skips a failing provider for 60 seconds.
- **Chaos test:** **20 of 20** real-life scenarios pass, including "everything down at once" and "page reloaded mid-visit". [Results](output/reliability/chaos-results.md)
- **Speed (median):** listening 0.25 s · translation 0.69 s · voice 0.97 s.
- **Status page:** `/status.html` shows the health of every provider.

## Privacy

Saathi does **not keep voice recordings**. Audio goes to the speech provider to be transcribed and is not stored by CareBridge. Visit summaries are kept on the doctor's device, and share links carry the summary inside the link itself, optionally encrypted with a PIN (PBKDF2 + AES-GCM).

## Run it locally

Requires **Node.js 22+**. There is nothing to install.

```sh
git clone https://github.com/Sanjaykanth-m/CareBridge.git
cd CareBridge
cp .env.example .env      # add your keys
npm start                 # http://localhost:3000
```

Or with Docker:

```sh
docker compose up --build
```

| Variable | Purpose |
|---|---|
| `SARVAM_API_KEY` | Main provider: speech-to-text, translation, voice and summaries |
| `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION` | Backup speech-to-text and voice |
| `AZURE_TRANSLATOR_KEY`, `AZURE_TRANSLATOR_REGION` | Backup translation |

Use Chrome on `localhost` or HTTPS so the browser allows the microphone.

## Tests

```sh
npm test                  # unit tests: medicine lock, fallback ladder, Azure backup
node tests/chaos.mjs      # 20 real-life failure scenarios (mock provider, no credits used)
```

## Project structure

```
server.mjs               API proxy, provider fallback, circuit breaker, health checks
azure.mjs                Microsoft Azure backup (Speech + Translator)
public/agent.*           Saathi, the live interpreter
public/live-listener.js  Turn detection and hands-free turn-taking
public/term-lock.js      Medicine and number lock
public/clinical.js       Dose and medicine safety checks
public/data/             Indian medicine data pack
public/visit.*           Visit summary, prescription, patient view and sharing
public/status.html       Provider health page
tests/                   Unit tests, chaos test, translation eval, mock provider
output/                  Evaluation results and build notes
```

## Roadmap

- **Voice note for the patient:** one tap to hear the whole summary and prescription in their language.
- **Lifelong health record:** a family's visits, reports and prescriptions in one place, filled in automatically by voice, built on ABDM and ABHA.
- **Clinic automation:** appointments, follow-up reminders and prescriptions.
- **Insurance:** patient-controlled sharing of records for claims (NHCX).

---

<div align="center">

Built by **Sanjaykanth** for the *India Runs on Voice* hackathon (healthcare track).

<sub>CareBridge.ai is a prototype, not a certified medical device. Translations can contain mistakes, and the doctor stays responsible for clinical decisions.</sub>

</div>
