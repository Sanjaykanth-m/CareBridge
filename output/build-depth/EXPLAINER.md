# CareBridge: what we built, in plain words (notes for the slides)

## 1. The medicine & number lock

**The problem.** Machine translation sometimes changes the most important words in a prescription. In our live test, plain translation kept medicine names, strengths and numbers exactly only **50.5%** of the time. Examples of what goes wrong:
- "Dolo 650" comes out in local script as "டோலோ" or as a different-sounding word.
- "5 days" becomes "five" written as a word, or the number moves to the wrong place ("5 times a day").
- "1-0-1" (morning–none–night) gets mangled.

A wrong medicine name or number in a doctor's instruction is dangerous.

**What the lock does.** Before a sentence is sent for translation, CareBridge finds every:
- medicine name with its strength (Dolo 650, Augmentin 625, Pantop 40 mg), from our list of about 160 Indian brands and 90 generic medicines;
- dose code (1-0-1);
- amount with a unit (5 ml);
- number, including spoken ones ("five days", "twice a day").

It swaps each one for a sealed placeholder that the translator cannot change, translates the rest, then puts the exact original words back in place.

Example: the doctor says "Take Dolo 650 twice a day for 5 days."
- The translator only sees: "Take [1] [2] times a day for [3] days."
- The patient hears it in Tamil, with "Dolo 650", "2" and "5" exactly as the doctor said.

**Safety nets on top of the lock**
- If a placeholder goes missing, we try once more. If it fails again, the sentence is translated normally, but the doctor must confirm it before it is spoken.
- **Back-check:** each doctor line with a medicine or number is translated back into English and compared with what the doctor said (names, numbers, and what each number means: "5 days" must not come back as "5 times"). If anything changed, the doctor sees it highlighted before it is spoken.

**Result (live test, 10 prescription sentences × 5 languages):** 50.5% kept with plain translation, **99%** with the lock. The one line the lock could not hold was sent to the doctor's review card, not spoken.

**One line for the slide:** "We lock medicine names and numbers so translation can never change them: 50% → 99% kept exactly."

## 2. The fallback: how it works in real time

**It is fully automatic. Nobody changes anything by hand.**

Each of the three steps in every turn (listening, translating, speaking) goes through this ladder, on our server, on every single request:

1. **Try Sarvam** (our main provider), with a time limit (for example, 7 s for translation). If there's a brief blip, retry once quietly.
2. **If Sarvam is down, slow or out of credits, use Microsoft Azure** for that step. It covers all 11 languages, with female and male voices. The medicine lock and the checks still apply.
3. **If Sarvam fails twice in a row, skip it for 60 seconds.** This "circuit breaker" means patients don't wait for a dead service. After 60 seconds Sarvam is tried again, and we switch back on our own when it recovers.
4. **If Azure also fails, the app never gets stuck:**
   - Voice: the browser's own voice, or a big "please show this to the patient" card.
   - Listening: a typing box opens for that person.
   - Translation: a clear message; nothing is ever made up.

**What the doctor sees:** a small pill, "🛟 Backup (Azure): translation · voice", so they know a backup is in use. Any doctor's line translated by a backup waits for the doctor's tap before it's spoken, because backups are a bit less accurate.

**For the demo:** the ⚙ menu has a hidden "Simulate a Sarvam outage" switch. Turn it on mid-visit and the judges see the visit continue on Azure live. The "Under the hood" panel lists each step, its speed, and every switch to a backup.

**One line for the slide:** "If Sarvam goes down mid-visit, CareBridge switches to Azure in under a second, automatically, in all 11 languages."

## 3. The medicine safety data and checks

**What we created.** A medicine data pack built into the app (`medicines.js`):
- **About 160 common Indian brands** mapped to what's inside them and how strong. Examples: Dolo 650 = paracetamol 650 mg; Combiflam = ibuprofen 400 + paracetamol 325; Augmentin 625 = amoxicillin (a penicillin) + clavulanate.
- **About 90 generic medicines** with their drug family (penicillin, NSAID painkiller, cephalosporin, and so on), the maximum safe dose per day for common ones (paracetamol 4,000 mg, ibuprofen 3,200 mg, and others, from WHO/FDA/EMA guidance), and pregnancy cautions.
- **Allergy rules:** which drug families clash with which allergy (penicillin allergy → Augmentin is a conflict; cephalosporins need a check).

**What it checks, live, while the doctor prescribes:**
1. **Allergy.** If the patient says, in their own language, "I'm allergic to penicillin" and the doctor then says "Augmentin", a red warning appears: "Augmentin 625 contains amoxicillin (penicillin). Check before prescribing." It understands negatives ("no allergies" is ignored).
2. **Duplicate medicine.** Dolo 650 + Crocin are both paracetamol; two different painkillers of the same family are flagged.
3. **Too much per day.** It adds up strength × tablets × times per day across all rows. For example, Dolo 650 two tablets three times a day plus Crocin twice a day = 4,900 mg paracetamol, over the 4,000 mg daily limit.
4. **Pregnancy.** If the patient says she is pregnant, medicines to avoid (certain blood-pressure drugs, statins, some antibiotics, painkillers late in pregnancy) are flagged.
5. **Misheard names.** "Pentop 40" is recognised as Pantop 40.

**Where it shows:** on the doctor's review card during the visit, in the Notes/Prescription panel, and on the visit summary page. It checks again after every edit.

**How it helps:** in India, the same molecule is sold under dozens of brand names, so double doses (Dolo + Crocin) and allergy clashes are easy to miss in a busy, multilingual clinic. CareBridge listens to what the patient says in their own language and warns the doctor at the moment of prescribing. It is **decision support**: it warns, the doctor decides.

**One line for the slide:** "CareBridge hears 'I'm allergic to penicillin' in Tamil and warns the doctor before Augmentin is prescribed."

## 4. Live reliability: what happens when real life gets messy

**Off-script speech.** Each turn is transcribed with language detection, so:
- A patient who chose Tamil but answers in English is understood. Since the doctor speaks English, nothing needs translating and nothing is voiced twice.
- Code-mixed speech ("cough syrup குடிச்சேன்") is translated as normal.
- If the patient keeps speaking another Indian language (say Telugu, twice in a row), Saathi switches the patient's language to it and answers in it.
- One-word answers ("ok", "yes") keep the chosen language.

**Noisy room.** The start-up check listens to the room for about a second and sets the microphone's sensitivity from it. In a loud room it says "move closer or use a headset". If the speaker's sound keeps leaking into the microphone, Saathi suggests lowering the volume or using headphones. The ✓ button always ends a turn by hand.

**Reload or crash.** The visit in progress is saved in the browser tab as it goes. After a reload or crash the start screen shows "A visit was in progress → Resume visit", and the conversation and notes come back as they were.

**Wi-Fi drops.** The turn is not lost. A banner says "Connection lost. Reconnecting… nothing said is lost", and the turn is sent again by itself as soon as the network is back (it waits up to about 45 s).

**Other guards.**
- An unexpected error shows "Something went wrong, but your visit is safe [Continue]" instead of a blank or frozen screen.
- A double tap on a button counts once.
- Audio wakes up again after a tab switch or phone lock.
- The screen stays on during a visit.

**Phones.** Mentors will open the link on their own phones, so every screen was checked on a phone-sized screen (390×844). The ⚙ menu and the "Under the hood" panel were redrawn to fit, and audio wakes on the first tap (the rule on iPhones). Still to check on a real iPhone and Android after deploy: the mic prompt and the first sound.

**One line for the slide:** "Off-script, noisy, offline or reloaded, the visit keeps going."

## 5. "Is it ready?": status check and keep-awake

- **Start screen:** a small "● All systems ready" in the bottom corner, checked live with a tiny request to each service. It only turns orange or red, with a short note, when something needs attention. Tap it for the full status page.
- **Demo tools hidden:** the ⚙ menu (Under the hood, simulated outages) is only for presenting. Normal users never see it. Open the app with `?demo=1`, or press Shift+D, to show it.
- **Status page (`/status.html`):** shows green, orange or red for Sarvam (main), Azure (backup), automatic switching (whether any step is on the backup right now), this device's network speed, the microphone permission, the demo outage switches (warns if any is left on), whether the screen can stay on, and the server's version, uptime and counters (quiet retries, backup translations, locked terms).
- **Keep-awake:** Render's free plan puts the server to sleep after 15 minutes with no visitors, and waking it takes 30 to 60 seconds. On Render, the server now visits its own public address every 10 minutes, so it never sleeps and the first mentor to open the link gets an instant start. It is off when running locally, and `KEEP_AWAKE=off` turns it off on Render.

**One line for the slide:** "One glance tells you it's ready; the cloud server never sleeps."

## 6. Chaos test: we tried to break it

`tests/chaos.mjs` opens Saathi in a real browser with a fake microphone and a fake Sarvam (so it uses no credits), and plays 20 messy, real-life situations: silence, noise, the wrong language, a patient who switches to Telugu, Tanglish, one-word answers, a 60-second monologue, a "break it" sentence, native-script numbers, the network cutting out mid-turn, each service going down mid-visit, everything down at once, a page refresh mid-visit, a double tap on Send, an unexpected error, the tab going to the background, and stopping mid-visit.

**Result: 20 of 20 passed.** In every case the visit kept going, with the right fallback and no crash. Full table: `output/reliability/chaos-results.md`.

**One line for the slide:** "We threw 20 real-world failures at it. It recovered from all 20."

## 7. Voice-first flow: hands-free from hello to goodbye

Turn-taking is hands-free: Saathi hears when someone stops talking, translates, speaks, and opens the other person's mic by itself, back and forth. The set-up is voice too:

| Step | How it works |
|---|---|
| Start | 1 tap on "Start with Saathi" (browsers need one tap before they allow the mic and sound) |
| Patient's language | The patient just says hello; Saathi recognises the language and picks it. Tiles still work. |
| Consent | Saathi reads the notice aloud in the patient's language; the patient says yes or no in their own words (11 languages) |
| Talking | Hands-free, both directions |
| A medicine line held for the doctor's check | The doctor taps ✓ Send (a deliberate safety step) |
| Hear it again | 🔈 Again on the listener's side |
| End | ■ Stop: the visit summary opens |

**Taps in a typical visit (4 turns, 1 medicine line):** before: 5 (Start, language, consent, Send, Stop) · now: **3** (Start, Send for the medicine, Stop). Everything said in between is only voice.

We tried spoken commands ("Saathi, send") and dropped them: in a live interpreter, any word said is meant for the other person, so commands got translated as speech. Taps are kept only where a person must decide.

Tested on the fake Sarvam: the patient picks Tamil by speaking and consents by voice (pass), and the core visit checks still pass.

**One line for the slide:** "One tap to start. Language, consent and the whole conversation run by voice."

## 8. User fit: why voice is right for these users

**Patients (often elderly, low-literacy, speaking one Indian language):**
- They never need to read: everything is spoken to them in their language, in a natural voice (female or male, their choice).
- Consent is read aloud and answered by voice, in their own words; a family member can agree for them.
- If they missed something, 🔈 Again replays it in their language.
- They can speak the way they really talk: mixed Tamil-English, switching languages, short answers, long stories. All of it works.
- After the visit: a summary in their language with "Read aloud", and medicine times shown as pictures (☀️ morning, afternoon, 🌙 night, before/after food), so the schedule works even for someone who can't read.

**Doctors (busy, often typing notes at the same time):**
- Hands-free: no buttons to press during the conversation; a tap only for the safety check on a medicine line, and to end.
- Saathi stops only where safety needs it: a medicine line is checked and held for the doctor.
- Notes are taken as they talk (prescription, transcript).
- Clinics are noisy: the noise check, the feedback warning and typing as a backup keep it usable.

**One line for the slide:** "Built for people who talk, not type: the patient never has to read, and the doctor never has to stop."

## 9. Demo script: "What if Sarvam goes down?" (about 60 seconds)

1. Before the judges arrive: open the app, press **Shift+D** (or open `agent.html?demo=1`). The ⚙ appears next to Visits. Turn on **🔍 Under the hood** so the panel shows every step live.
2. Start a visit and do one normal turn. The panel shows "Sarvam" with timings.
3. Say: "Let's pull the plug on our main AI provider." In ⚙, tick **Speech-to-text**, **Translation (main model)** and **Voice (Bulbul)**.
4. Do the next turn as normal. The conversation simply carries on. Point at the green pill "🛟 Backup (Azure): listening · translation · voice" and at the panel lines that show the switch.
5. Doctor says a medicine line ("Take Dolo 650 twice a day for 5 days"). Because a backup model translated it, Saathi holds it for the doctor to check. Say: "Even on the backup, a dose is never spoken without the doctor's check."
6. Untick everything in ⚙. The next turn is back on Sarvam. Press Shift+D to hide the tools.

**Line to say:** "No single provider can stop a visit: if Sarvam fails, Microsoft Azure takes over within a second, and the doctor still checks every dose."
