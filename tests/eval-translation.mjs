// Live accuracy + latency eval (uses real Sarvam credits, kept small on purpose).
// For each clinical sentence and language:
//   1. translate WITHOUT the medicine lock (plain Sarvam call)
//   2. translate WITH the lock (CareBridge's /api/translate)
//   3. check that every medicine name, strength, dose code and number survived
//   4. speak the locked translation (TTS), then transcribe that audio (STT)
// Writes output/build-depth/eval-results.md with preservation % and p50/p90.
// Run (server on :3000 with a key):  node --env-file=.env tests/eval-translation.mjs
// Size: 10 sentences x 5 languages = 50 cases, about 15-20k characters in all.
import { writeFileSync } from "node:fs";
import { protect } from "../public/term-lock.js";

const APP = process.env.APP_URL || "http://localhost:3000";
const KEY = process.env.SARVAM_API_KEY?.trim();
if (!KEY) { console.error("SARVAM_API_KEY is not set."); process.exit(1); }

const SENTENCES = [
  "Take Dolo 650 twice a day after food for 5 days.",
  "Augmentin 625, 1-0-1 for 5 days.",
  "Give 5 ml ORS after each loose stool.",
  "Pantop 40 mg before breakfast for 14 days.",
  "Take Telma 40 once daily in the morning.",
  "Metformin 500 after dinner, increase to 1000 after 2 weeks.",
  "Cetirizine 10 mg at night for 3 days.",
  "Your sugar is 240, come back after 1 week.",
  "Do not take more than 4 tablets of Crocin in a day.",
  "Azithral 500 once a day for 3 days, start today.",
];
const LANGS = ["hi-IN", "ta-IN", "te-IN", "bn-IN", "kn-IN"];

const sarvam = async (path, body) => {
  const t = performance.now();
  const r = await fetch(`https://api.sarvam.ai${path}`, { method: "POST", headers: { "api-subscription-key": KEY, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`Sarvam ${path} HTTP ${r.status}`);
  return { value: await r.json(), ms: performance.now() - t };
};
const app = async (path, body, form = false) => {
  const t = performance.now();
  const r = await fetch(`${APP}${path}`, { method: "POST", headers: { Origin: APP, ...(form ? {} : { "Content-Type": "application/json" }) }, body: form ? body : JSON.stringify(body) });
  const value = await r.json();
  if (!r.ok) throw new Error(`${path}: ${value.error}`);
  return { value, ms: performance.now() - t };
};
// A term survives if it appears exactly (Latin names, digits, dose codes).
// Native-script digits (৫, ௫, ५) count as kept: only a changed value is a miss.
const NATIVE = ["०-९", "০-৯", "੦-੯", "૦-૯", "୦-୯", "௦-௯", "౦-౯", "೦-೯", "൦-൯"];
const ascii = (text) => text.replace(/[०-९০-৯੦-੯૦-૯୦-୯௦-௯౦-౯೦-೯൦-൯]/g, (d) => {
  for (const range of NATIVE) { const start = range.charCodeAt(0); const code = d.charCodeAt(0); if (code >= start && code <= start + 9) return String(code - start); }
  return d;
});
const kept = (terms, text) => terms.filter((term) => ascii(text).includes(term)).length;
const pct = (list, p) => { if (!list.length) return 0; const s = [...list].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]); };

const rows = [];
const lat = { plain: [], locked: [], tts: [], stt: [] };
let chars = 0, totalTerms = 0, keptPlain = 0, keptLocked = 0, reviewForced = 0;
for (const language of LANGS) {
  for (const text of SENTENCES) {
    // Score only what the doctor literally said (names, strengths, digits).
    const terms = protect(text).terms.filter((term) => text.includes(term));
    const plain = await sarvam("/translate", { input: text, source_language_code: "en-IN", target_language_code: language, model: "sarvam-translate:v1", mode: "formal" });
    const locked = await app("/api/translate", { text, source: "en-IN", target: language });
    chars += text.length * 2;
    lat.plain.push(plain.ms); lat.locked.push(locked.ms);
    if (locked.value.lockFailed || (locked.value.model && locked.value.model !== "sarvam-translate:v1")) reviewForced++;
    const p = kept(terms, plain.value.translated_text), l = kept(terms, locked.value.text);
    totalTerms += terms.length; keptPlain += p; keptLocked += l;
    let ttsMs = null, sttMs = null, heard = "";
    try {
      const speech = await app("/api/speak", { text: locked.value.text, language });
      chars += locked.value.text.length;
      ttsMs = speech.ms; lat.tts.push(speech.ms);
      const form = new FormData();
      form.set("file", new Blob([Buffer.from(speech.value.audio, "base64")], { type: "audio/wav" }), "eval.wav");
      form.set("language", language);
      const heardBack = await app("/api/transcribe", form, true);
      sttMs = heardBack.ms; lat.stt.push(heardBack.ms); heard = heardBack.value.text;
    } catch (error) { heard = `(${error.message})`; }
    rows.push({ language, text, terms: terms.length, plainKept: p, lockedKept: l, plain: plain.value.translated_text, locked: locked.value.text, heard, ttsMs, sttMs });
    process.stdout.write(`${language} ${p}/${terms.length} -> ${l}/${terms.length}\n`);
  }
}

const share = (n) => `${Math.round((n / totalTerms) * 1000) / 10}%`;
const md = `# Translation eval: medicine & number lock

Run ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC · ${SENTENCES.length} clinical sentences × ${LANGS.length} languages (${LANGS.join(", ")}) · real Sarvam calls · about ${chars.toLocaleString()} characters.

## Medicine names, strengths, dose codes and numbers kept exactly

| | Terms kept | Rate |
|---|---|---|
| Plain Sarvam translation | ${keptPlain} / ${totalTerms} | **${share(keptPlain)}** |
| CareBridge (with the lock) | ${keptLocked} / ${totalTerms} | **${share(keptLocked)}** |

Lines where the lock could not be applied (plain or backup translation used, so the doctor must confirm): **${reviewForced} of ${rows.length}**. Those lines are never spoken without the doctor's tap.

## Speed (ms)

| Step | p50 | p90 |
|---|---|---|
| Translate, plain | ${pct(lat.plain, 0.5)} | ${pct(lat.plain, 0.9)} |
| Translate, with lock | ${pct(lat.locked, 0.5)} | ${pct(lat.locked, 0.9)} |
| Voice (TTS) | ${pct(lat.tts, 0.5)} | ${pct(lat.tts, 0.9)} |
| Listening (STT) | ${pct(lat.stt, 0.5)} | ${pct(lat.stt, 0.9)} |

## Every case

| Lang | Sentence | Plain kept | Locked kept | Plain output | Locked output | Heard back (STT of our voice) |
|---|---|---|---|---|---|---|
${rows.map((r) => `| ${r.language} | ${r.text} | ${r.plainKept}/${r.terms} | ${r.lockedKept}/${r.terms} | ${r.plain.replace(/\|/g, "/")} | ${r.locked.replace(/\|/g, "/")} | ${r.heard.replace(/\|/g, "/")} |`).join("\n")}
`;
writeFileSync(new URL("../output/build-depth/eval-results.md", import.meta.url), md);
console.log(`\nPlain ${share(keptPlain)} -> locked ${share(keptLocked)}. Wrote output/build-depth/eval-results.md`);
