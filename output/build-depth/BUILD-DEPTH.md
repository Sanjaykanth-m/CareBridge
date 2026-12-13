# CareBridge: what we built beyond the APIs

Sarvam gives us speech-to-text, translation and voice. Everything below is CareBridge's own logic, data and fallbacks, built around those calls so a doctor can trust a live visit.

## Headline numbers (live eval, 10 prescription sentences × 5 languages, real Sarvam)
- **Medicine names, strengths and numbers kept exactly: 50.5% with plain machine translation → 99% with CareBridge's lock** (104 of 105). The 1 line the lock could not hold was translated plainly and held for the doctor's tap, never spoken unchecked.
- Speed per step (p50 / p90): listening 0.25 / 0.36 s · translation with lock 0.69 / 0.75 s · voice 0.97 / 1.32 s.
- Backup provider live-checked: Azure translation 0.45 s with the lock kept, Azure Tamil voice 0.95 s, Azure listening 1.4 s; female + male neural voices confirmed for all 11 languages in Central India.
- 42 automated tests, run with `npm test`, no credits needed.
- Full table: `eval-results.md`.

## 1. Medicine & number lock (`public/term-lock.js`)
- Before translation, medicine names (≈160 Indian brands + ≈90 generics), strengths ("650", "40 mg"), dose codes ("1-0-1") and every number are swapped for tokens the translator cannot touch, then put back.
- If a token is lost or duplicated, we retry; if it fails twice we translate plainly and **force the doctor to review** that line.
- We tested which token shapes survive Sarvam in Tamil/Hindi/Telugu/Bengali (`⟦n⟧` does; `XQ1` gets transliterated, `ZZ1ZZ` makes the model loop).

## 2. Medicine data pack + safety checks (`public/data/medicines.js`, `public/clinical.js`)
- Brand → generic + strength map (Dolo 650 → paracetamol 650 mg; Combiflam → ibuprofen + paracetamol), fuzzy match for misheard names ("Pentop" → Pantop 40).
- Checks, as decision support (the doctor decides):
  - **Allergy**: the patient's own words ("I am allergic to penicillin", negations ignored) vs. the prescription (Augmentin → ⛔; cephalosporin → check).
  - **Duplicate medicine**: same generic in two rows (Dolo + Crocin), two NSAIDs together.
  - **Daily maximum**: strength × tablets × times a day (paracetamol 4,000 mg, ibuprofen 3,200 mg, and others; sources noted).
  - **Pregnancy**: ARBs, ACE inhibitors, statins, quinolones, NSAIDs, and others.
- Shown live on the doctor's review card, in Notes, and on the visit page; checks run again after every edit.

## 3. Back-translation check
- Each doctor line with medicines or numbers is translated back to English and its facts (names, strengths, counts, days) are compared. A mismatch holds the line for the doctor.
- It also checks each number's job: "for 5 days" coming back as "5 times" is caught (a real Hindi case from our eval).
- Spoken numbers and frequency words ("five days", "twice a day", "thrice") become digits and are locked too.

## 4. Fallback ladder (`server.mjs`, `azure.mjs`, `public/agent.js`)
| Step | 1st | 2nd | 3rd | Last resort |
|---|---|---|---|---|
| Listening | Sarvam Saaras (15 s limit, 1 retry) | Microsoft Azure Speech* | | Typing box for that person |
| Translation | Sarvam-Translate (10 s, 1 retry) | Microsoft Azure Translator* | Sarvam Mayura | Clear error, never invented text |
| Voice | Sarvam Bulbul (12 s, 1 retry) | Azure neural voice* (all 11 languages) | Browser voice | Big "show this to the patient" card |
- Circuit breaker: after 2 Sarvam failures in a row, that step goes straight to the backup for 60 s, then Sarvam is tried again.
- Billing/key errors are never retried and never waste a call on a second Sarvam model.
- A small "🛟 Backup (Azure): translation · voice" pill tells the doctor when a backup is in use.
- \*Azure is used only when keys are in `.env` (now set up and live-checked).
- A slow reply on a locked line (the model looping on the tokens) is cut at 4 s and translated plainly for doctor review, instead of waiting 20 s.
- Any line translated by a backup (Azure or Mayura) always goes to the doctor's review card.

## 5. Visible proof: "Under the hood" + outage switch (`public/hood.js`)
- ⚙ menu → live panel: per-step milliseconds, locked terms, checks fired, fallbacks used, median timings.
- ⚙ menu → "Simulate a Sarvam outage" per service, so judges can watch the backups take over live.

## 6. Tests (`npm test`, 42 tests, no credits)
- `tests/unit.test.mjs`: lock, restore, medicine lookup, allergy/pregnancy parsing, all prescription checks, notes parser.
- `tests/fallback.test.mjs`: retry, backup model, lock failure, 402 handling, simulated outages (fake Sarvam).
- `tests/azure-backup.test.mjs`: Azure takes over for all three steps with the lock kept; circuit breaker (fake Sarvam + fake Azure).
- `tests/eval-translation.mjs`: live accuracy/latency eval (10 sentences × 5 languages) → `eval-results.md`.

## Screenshots
1 review-card allergy check · 2 prescription checks · 3 visit-page checks · 4 ⚙ outage switch · 5 under the hood · 6 show-text card · 7 typing fallback · 8 Azure backup (live) · 9 backup-translated line held for review.
