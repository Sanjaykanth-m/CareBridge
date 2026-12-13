// CareBridge interpreter agent ("Saathi").
// Flow: tap Start -> Saathi welcomes the doctor -> the patient taps their
// language (or just speaks and Saathi detects it) -> Saathi shows and speaks a
// short consent notice in that language -> the patient taps Yes (or says yes)
// -> tap-to-talk interpreting between "Doctor" and "Patient". Every turn is
// read back to its speaker and confirmed before the translation is spoken.
// Turns alternate on their own: after a translation plays, the other
// person's microphone opens automatically (taps are optional). Nothing is
// stored on the server; the consent record lives in the downloadable transcript.

import { initResilience, keepAwake } from './resilience.js';
import { LiveListener } from './live-listener.js';
import { LiveTranscriber } from './live-stream.js';
import { enableSound, playSpeechAudio, outputLevel } from './spoken-audio.js';
import { initLanding, launch, enterLive } from './landing-motion.js';
import * as motion from './live-motion.js';
import { preflight, micLost } from './preflight.js';
import { initNotes, notesEntry, notesMarkedWrong, showNotesPill, getNotes, notesSnapshot, restoreNotes } from './notes.js';
import { saveVisit, newVisitId } from './visit-store.js';
import { checkPrescription, medicineWords, swappedRoles } from './clinical.js';
import { initHood, hood, hoodLocked, outageHeader, backupPill } from './hood.js';

const AGENT_NAME = 'Saathi';

const LANGS = {
  'en-IN': { name: 'English', native: 'English', script: 'latin', greeting: 'Hello' },
  'hi-IN': { name: 'Hindi', native: 'हिन्दी', script: 'deva', greeting: 'नमस्ते' },
  'bn-IN': { name: 'Bengali', native: 'বাংলা', script: 'beng', greeting: 'নমস্কার' },
  'gu-IN': { name: 'Gujarati', native: 'ગુજરાતી', script: 'gujr', greeting: 'નમસ્તે' },
  'kn-IN': { name: 'Kannada', native: 'ಕನ್ನಡ', script: 'knda', greeting: 'ನಮಸ್ಕಾರ' },
  'ml-IN': { name: 'Malayalam', native: 'മലയാളം', script: 'mlym', greeting: 'നമസ്കാരം' },
  'mr-IN': { name: 'Marathi', native: 'मराठी', script: 'deva', greeting: 'नमस्कार' },
  'od-IN': { name: 'Odia', native: 'ଓଡ଼ିଆ', script: 'orya', greeting: 'ନମସ୍କାର' },
  'pa-IN': { name: 'Punjabi', native: 'ਪੰਜਾਬੀ', script: 'guru', greeting: 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ' },
  'ta-IN': { name: 'Tamil', native: 'தமிழ்', script: 'taml', greeting: 'வணக்கம்' },
  'te-IN': { name: 'Telugu', native: 'తెలుగు', script: 'telu', greeting: 'నమస్కారం' },
};

const SCRIPT_RANGES = [
  ['deva', 0x0900, 0x097f], ['beng', 0x0980, 0x09ff], ['guru', 0x0a00, 0x0a7f],
  ['gujr', 0x0a80, 0x0aff], ['orya', 0x0b00, 0x0b7f], ['taml', 0x0b80, 0x0bff],
  ['telu', 0x0c00, 0x0c7f], ['knda', 0x0c80, 0x0cff], ['mlym', 0x0d00, 0x0d7f],
];

// Shown with the consent record so it is clear which wording was agreed to.
const CONSENT_VERSION = 'Notice v1 (2026-12-09)';

// English-only lines.
const INTRO = {
  welcome: `Hi, I'm ${AGENT_NAME}, an AI medical interpreter that helps patients and care teams understand each other. Please ask the patient to tap their language.`,
  sample: `Hi, I'm ${AGENT_NAME}, an AI medical interpreter that helps patients and care teams understand each other.`,
};

// The agent's lines, translated on demand into each person's language. They
// avoid the agent's name (Sarvam renders "Saathi" in Tamil as a word meaning
// "caste") and gendered nouns.
const LINES = {
  welcome: 'Hello. I am an AI medical interpreter that helps patients and care teams understand each other. Please ask the patient to tap their language.',
  notice: 'Hello. This is an AI interpreter. It translates between you and the doctor. Your voice is sent securely for translation and is not saved. Translations can have mistakes, so the doctor will check important points. It does not give medical advice. You can stop at any time. Do you agree? Tap yes, or say yes.',
  consentYes: 'Yes, I agree',
  consentNo: 'No',
  caregiver: 'I am a family member or caregiver, agreeing for the patient',
  consentRetry: 'Sorry, please say yes or no.',
  declined: 'Okay. I will not interpret this conversation. Thank you.',
  readyPatient: 'Thank you. The doctor will speak first.',
  readyDoctor: 'Ready. Doctor, please tap your button and start speaking.',
  readyAuto: 'Thank you. You can start speaking now.',
  check: 'Is this correct? Please say yes or no.',
  redo: 'Sorry about that. Please say it again.',
  unclear: 'Sorry, I did not catch that. Please say it again.',
  tapToSpeak: 'Tap to speak',
  yourTurn: 'Your turn. Please tap to speak',
  listening: 'Listening… tap here when done ✓',
  sayYesNo: 'Say yes or no',
  send: 'Send',
  sayAgain: 'Say it again',
  edit: 'Edit',
  hearIt: 'Hear it',
  type: 'Type',
  typeHere: 'Type your message',
  sendHint: 'Tap Send, or say yes',
  riskHint: 'Tap a highlighted word to fix it. Then tap Send, or say yes.',
  again: 'Again',
  ignore: 'Sorry, please ignore that last sentence. It will be said again.',
  wrong: 'Wrong',
};
const HINT_KEYS = ['riskHint', 'wrong', 'again', 'tapToSpeak', 'yourTurn', 'listening', 'sayYesNo', 'send', 'sayAgain', 'edit', 'hearIt', 'type', 'typeHere', 'sendHint'];

const YES = new Set(('yes yeah yep yup yess correct right ok okay sure fine haan han haa ha ji theek sahi aamaa amma aama sari houdu avunu athe ' +
  'हाँ हां हा जी ठीक सही बिल्कुल हो होय बरोबर चालेल ' +
  'হ্যাঁ হাঁ হ্যা ঠিক আছে আচ্ছা ' +
  'હા હાં બરાબર સાચું ' +
  'ਹਾਂ ਜੀ ਹਾਂਜੀ ਠੀਕ ਸਹੀ ' +
  'ହଁ ହଉ ଠିକ ' +
  'ஆமா ஆமாம் சரி ஆம் ' +
  'అవును సరే అవునండి ఔను ' +
  'ಹೌದು ಸರಿ ಹೂಂ ಹಾ ' +
  'അതെ ശരി ഉവ്വ് ഓക്കെ').split(/\s+/));
const NO = new Set(('no nope nah na naa nai nahi nahin naahi nako illa illai ille illah ledu kadu wrong galat ' +
  'नहीं नही ना गलत ग़लत नाही नको चूक ' +
  'না নাহ ভুল ' +
  'ના ન નહીં ખોટું ' +
  'ਨਹੀਂ ਨਾ ਗਲਤ ' +
  'ନା ନାହିଁ ଭୁଲ ' +
  'இல்லை இல்ல தப்பு ' +
  'లేదు కాదు తప్పు ' +
  'ಇಲ್ಲ ಬೇಡ ತಪ್ಪು ' +
  'ഇല്ല അല്ല തെറ്റ്').split(/\s+/));

const $ = (id) => document.getElementById(id);
const state = {
  voice: localStorage.getItem('carebridge-voice') === 'male' ? 'male' : 'female',
  mode: 'tap', // tap | auto (hands-free)
  phase: 'idle', // idle | setup | consent | live | ended
  a: null, // doctor / care team: { language }
  b: null, // patient: { language }
  consent: null, // consent record once the patient agrees
  armed: null, // { side, purpose: detect | answer | turn | auto }
  turn: null, // side whose turn it is, for the "Your turn" highlight
  pending: null,
  queue: [],
  processing: Promise.resolve(),
  rhythm: { a: 1500, b: 1500 }, // each person's end-of-speech pause; grows if they often continue
  grace: null, // the short "keep talking to add more" window after someone stops
  forceSend: false,
  replaying: false, replayId: 0,
  held: null, // words spoken before ⏸, kept for when they resume
  pausing: false,
  gen: 0, // bumped by "Wrong": anything started before it is dropped
  pieces: [], // earlier pieces of a long turn, still being spoken
  heardLangs: [], // detected language of each piece of the current turn
  log: [],
  speaking: false,
};
const lineCache = new Map();
const audioCache = new Map();
const hintText = new Map();
let listener;
let liveStream = null; // live transcription for the open turn
const USE_LIVE_STREAM = false;
let speakingNow = null;
let armTimer = null;

class ApiError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

// ---- Network drops ---------------------------------------------------------
// A dropped connection never loses a turn: the request waits, shows
// "Reconnecting…", and is sent again by itself when the network is back.
function netBanner(show) {
  let banner = document.getElementById('net-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'net-banner';
    banner.className = 'net-banner';
    banner.setAttribute('role', 'status');
    banner.textContent = '📶 Connection lost. Reconnecting… nothing said is lost.';
    document.body.append(banner);
  }
  banner.hidden = !show;
}
function backOnline(ms) {
  return new Promise((resolve) => {
    const done = () => { removeEventListener('online', done); clearTimeout(timer); resolve(); };
    const timer = setTimeout(done, ms);
    addEventListener('online', done);
  });
}
let netDownSince = 0;
async function sendWithReconnect(path, init) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(path, init);
      if (netDownSince) {
        hood('fallback', `Network back after ${Math.round((Date.now() - netDownSince) / 1000)} s → request re-sent`, { tone: 'ok' });
        netDownSince = 0;
        netBanner(false);
      }
      return response;
    } catch (error) {
      // Offline or the connection dropped: wait, then try again (up to ~45 s).
      if (attempt >= 12) { netBanner(false); netDownSince = 0; throw new ApiError('The connection is down. Check the Wi-Fi, then try again.', 'offline'); }
      if (!netDownSince) { netDownSince = Date.now(); hood('fallback', 'Connection lost → waiting to re-send', { tone: 'warn' }); }
      netBanner(true);
      await backOnline(navigator.onLine ? Math.min(6000, 800 * (attempt + 1)) : 8000);
      void error;
    }
  }
}
addEventListener('offline', () => netBanner(true));
addEventListener('online', () => { if (!netDownSince) netBanner(false); });

async function api(path, body, isForm = false) {
  // A busy server (429) is retried quietly a few times before showing an error.
  for (let attempt = 0; ; attempt++) {
    const outage = outageHeader();
    const response = await sendWithReconnect(path, {
      method: 'POST',
      headers: { ...(isForm ? {} : { 'Content-Type': 'application/json' }), ...(outage ? { 'X-Simulate-Outage': outage } : {}) },
      body: isForm ? body : JSON.stringify(body),
    });
    let value = {};
    try { value = await response.json(); } catch { /* handled below */ }
    if (response.status === 429 && attempt < 3) {
      hood('fallback', `Service busy, retrying quietly (${attempt + 1}/3)`);
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1) + Math.random() * 300));
      continue;
    }
    if (!response.ok) throw new ApiError(value.error || 'The voice service is unavailable. Try again.', value.code);
    return value;
  }
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

// What the server did for each translation (locked terms, fallback, time),
// for the safety check and the "Under the hood" panel.
const translationMeta = new Map();
function translate(text, source, target, { quiet = false } = {}) {
  if (source === target) return Promise.resolve(text);
  const started = performance.now();
  return api('/api/translate', { text, source, target }).then((value) => {
    translationMeta.set(value.text, { locked: value.locked || 0, terms: value.terms || [], lockFailed: Boolean(value.lockFailed), ms: value.ms, model: value.model || '' });
    if (!quiet) {
      const short = (code) => LANGS[code]?.name || code;
      if (value.locked) hoodLocked(value.locked);
      hood('translate', `${short(source)} → ${short(target)}${value.locked ? ` · 🔒 locked ${value.terms.map((t) => `“${t}”`).join(' ')}` : ''}`, { ms: Math.round(performance.now() - started) });
      if (value.model === 'azure-translator') { hood('fallback', 'Sarvam translation unavailable → Microsoft Azure Translator (backup)', { tone: 'warn' }); backupPill('Backup translation (Azure)'); }
      else if (value.model && value.model !== 'sarvam-translate:v1') { hood('fallback', `Main translation model unavailable → Sarvam ${value.model.replace(':v1', '')} (backup model)`, { tone: 'warn' }); backupPill('Backup translation (Sarvam Mayura)'); }
      if (value.lockFailed) hood('fallback', 'Medicine lock did not survive twice → plain translation, doctor review forced', { tone: 'warn' });
    }
    if (translationMeta.size > 200) translationMeta.delete(translationMeta.keys().next().value);
    return value.text;
  });
}

function line(key, language) {
  if (language === 'en-IN') return Promise.resolve(LINES[key]);
  const cacheKey = `${language}|${key}`;
  if (!lineCache.has(cacheKey)) {
    const promise = translate(LINES[key], 'en-IN', language, { quiet: true });
    promise.catch(() => lineCache.delete(cacheKey));
    lineCache.set(cacheKey, promise);
  }
  return lineCache.get(cacheKey);
}

function synthesize(text, language) {
  const cacheKey = `${state.voice}|${language}|${text}`;
  if (!audioCache.has(cacheKey)) {
    const promise = api('/api/speak', { text, language, voice: state.voice, pace: 1 })
      .then((value) => {
        if (value.provider === 'azure') { hood('fallback', `Sarvam voice unavailable → Microsoft Azure neural voice (${LANGS[language]?.name})`, { tone: 'warn' }); backupPill('Backup voice (Azure)'); }
        return base64ToBytes(value.audio);
      });
    promise.catch(() => audioCache.delete(cacheKey));
    audioCache.set(cacheKey, promise);
  }
  return audioCache.get(cacheKey);
}

// Warm up the agent's lines in a language so later prompts play instantly.
function prepareLanguage(language) {
  for (const key of ['consentRetry', 'readyPatient', 'readyAuto', 'check', 'redo', 'unclear', 'ignore']) {
    line(key, language).then((text) => synthesize(text, language)).catch(() => {});
  }
  for (const key of HINT_KEYS) {
    line(key, language).then((text) => { hintText.set(`${language}|${key}`, text); renderTalk(); }).catch(() => {});
  }
}

function hint(side, key) {
  const language = state[side]?.language;
  return (language && hintText.get(`${language}|${key}`)) || LINES[key];
}

// ---- Clinical safety: lines worth a second look ------------------------------
// A doctor's sentence with a number, a dose or a medicine name is shown for a
// quick check before it is spoken; everything else is sent straight away.
// Deterministic rules: instant, free and predictable.

const MEDICINES = ['paracetamol', 'dolo', 'crocin', 'calpol', 'ibuprofen', 'brufen', 'combiflam', 'aspirin', 'ecosprin',
  'diclofenac', 'voveran', 'amoxicillin', 'augmentin', 'azithromycin', 'azee', 'cefixime', 'ciprofloxacin', 'doxycycline',
  'metronidazole', 'flagyl', 'metformin', 'glycomet', 'glimepiride', 'insulin', 'amlodipine', 'telmisartan', 'losartan',
  'atenolol', 'atorvastatin', 'rosuvastatin', 'clopidogrel', 'pantoprazole', 'pantop', 'omeprazole', 'rabeprazole',
  'ranitidine', 'ondansetron', 'domperidone', 'cetirizine', 'levocetirizine', 'montelukast', 'salbutamol', 'asthalin',
  'prednisolone', 'dexamethasone', 'thyroxine', 'thyronorm', 'eltroxin', 'warfarin', 'heparin', 'antibiotic', 'steroid',
  'penicillin', 'ors', 'iron', 'folic acid', 'calcium', 'vitamin', 'inhaler', 'ointment', 'antacid', 'painkiller',
  // + every brand and generic in our medicine data pack (public/data/medicines.js)
  ...medicineWords()].filter((m, i, all) => all.indexOf(m) === i);
const DIGIT = '[0-9०-९০-৯੦-੯૦-૯୦-୯௦-௯౦-౯೦-೯൦-൯]';
const NUMBER_WORDS = 'zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|hundred|thousand|half|once|twice|thrice|double';
const UNITS = 'mg|mcg|ml|milligrams?|micrograms?|grams?|units?|tablets?|tabs?|capsules?|drops?|doses?|injections?|syrup|spoons?|teaspoons?|puffs?|sachets?';
const RISKY = new RegExp(`${DIGIT}+(?:[.,/]${DIGIT}+)*|\\b(?:${NUMBER_WORDS}|${UNITS}|${MEDICINES.join('|')})\\b`, 'gi');

const DOSING = new RegExp(`\\b(?:${UNITS}|${MEDICINES.join('|')}|times? a day|times? daily|a day|per day|daily|twice|thrice|once a day|every ${DIGIT}+ hours?|every (?:\\w+ )?hours?|every (?:morning|night|evening|day)|(?:before|after|with) (?:food|meals?|breakfast|lunch|dinner)|empty stomach|at bedtime|at night|for (?:\\w+ ){1,2}(?:days?|weeks?|months?))\\b`, 'i');

// Only a sentence about medicine is checked: a medicine name, a dose unit or
// a dosing phrase. "Hey, 1 minute" is not a prescription.
function isPrescription(text) {
  return DOSING.test(asciiDigits(text));
}

// A number matters only next to a dose word ("650 mg", "for 5 days").
function nearDose(text, start, end) {
  const around = text.slice(Math.max(0, start - 30), end + 30);
  return new RegExp(`\\b(?:${UNITS}|${MEDICINES.join('|')}|days?|weeks?|months?|hours?|times?|daily|a day|morning|night|food|meals?)\\b`, 'i').test(around);
}

function riskOf(text) {
  const reasons = new Set();
  for (const match of text.matchAll(RISKY)) {
    const word = match[0].toLowerCase();
    if (new RegExp(`^${DIGIT}`).test(word) || new RegExp(`^(?:${NUMBER_WORDS})$`).test(word)) reasons.add('a number');
    else if (new RegExp(`^(?:${UNITS})$`).test(word)) reasons.add('a dose');
    else reasons.add('a medicine');
  }
  return [...reasons];
}

const NATIVE_DIGITS = ['०१२३४५६७८९', '০১২৩৪৫৬৭৮৯', '੦੧੨੩੪੫੬੭੮੯', '૦૧૨૩૪૫૬૭૮૯', '୦୧୨୩୪୫୬୭୮୯', '௦௧௨௩௪௫௬௭௮௯', '౦౧౨౩౪౫౬౭౮౯', '೦೧೨೩೪೫೬೭೮೯', '൦൧൨൩൪൫൬൭൮൯'];
const SMALL = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, once: 1, twice: 2, thrice: 3, half: 0.5 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

function asciiDigits(text) {
  return text.replace(/[^\x00-\x7F]/g, (ch) => {
    for (const set of NATIVE_DIGITS) { const i = set.indexOf(ch); if (i >= 0) return String(i); }
    return ch;
  });
}

// One risky word as a comparable fact: a number, or a medicine name.
function factOf(word) {
  const w = asciiDigits(word.toLowerCase());
  if (/^[0-9]/.test(w)) return String(parseFloat(w.replace(',', '')));
  if (w in SMALL) return String(SMALL[w]);
  if (w in TENS) return String(TENS[w]);
  const medicine = MEDICINES.find((m) => m === w);
  return medicine || null;
}

// Numbers (digits or English words: "six hundred and fifty" = 650,
// "twice" = 2) and medicine names in a sentence.
function factsOf(text) {
  const plain = asciiDigits(text.toLowerCase()).replace(/(\d),(\d{3})/g, '$1$2');
  const numbers = [];
  // Word numbers are ambiguous ("six hundred and fifty two times" may be 650
  // and 2): keep the split reading as an alternative.
  const alts = [];
  const tokens = plain.match(/[a-z]+|\d+(?:\.\d+)?/g) || [];
  let current = null;
  let lastUnit = null;
  const flush = () => {
    if (current !== null) {
      numbers.push(String(current));
      if (lastUnit && current > lastUnit) alts.push([String(current), String(current - lastUnit), String(lastUnit)]);
    }
    current = null;
    lastUnit = null;
  };
  for (const token of tokens) {
    if (/^\d/.test(token)) { flush(); numbers.push(String(parseFloat(token))); continue; }
    if (token in SMALL) {
      if (['once', 'twice', 'thrice', 'half'].includes(token)) { flush(); numbers.push(String(SMALL[token])); continue; }
      lastUnit = SMALL[token] < 10 && current ? SMALL[token] : null;
      current = (current || 0) + SMALL[token];
    } else if (token in TENS) { lastUnit = null; current = (current || 0) + TENS[token]; }
    else if (token === 'hundred' && current !== null) { lastUnit = null; current *= 100; }
    else if (token === 'thousand' && current !== null) { lastUnit = null; current *= 1000; }
    else if (token === 'and' && current !== null) continue;
    else flush();
  }
  flush();
  const medicines = MEDICINES.filter((m) => new RegExp(`\\b${m}\\b`).test(plain));
  return { numbers, medicines, alts };
}

function compareFacts(source, back) {
  const a = factsOf(doseParts(source));
  const b = factsOf(back);
  const left = [...b.numbers];
  const missing = [];
  for (const n of a.numbers) {
    const i = left.indexOf(n);
    if (i >= 0) left.splice(i, 1); else missing.push(n);
  }
  for (const [joined, first, second] of b.alts) {
    const i = left.indexOf(joined);
    if (i >= 0 && missing.includes(first) && missing.includes(second)) {
      left.splice(i, 1);
      missing.splice(missing.indexOf(first), 1);
      missing.splice(missing.indexOf(second), 1);
    }
  }
  // Brand names come back spelt a little differently ("Dolo" → "Tolo", "Dollo"):
  // a near match still counts, a different medicine does not.
  const backWords = back.toLowerCase().match(/[a-z]+/g) || [];
  const near = (m) => b.medicines.includes(m) || backWords.some((w) => w.length >= 3 && editDistance(w, m) <= (m.length >= 6 ? 2 : 1) && !MEDICINES.some((other) => other !== m && other === w));
  for (const m of a.medicines) if (!near(m)) missing.push(m);
  // Same number, different job: flag it ("5 days" came back as "5 times").
  missing.push(...swappedRoles(doseParts(source), back));
  const summary = [...a.medicines.map((m) => m[0].toUpperCase() + m.slice(1)), ...a.numbers].join(' · ');
  const facts = a.numbers.length + a.medicines.length;
  return { ok: missing.length === 0, missing, summary: facts ? summary : null, facts };
}

// Keep only the clauses that carry dosing, so "Hey, 1 minute" is not compared.
function doseParts(text) {
  return text.split(/(?<=[.?!;।])\s+|,\s+/).filter((part) => isPrescription(part)).join('. ') || text;
}

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return row[b.length];
}

// Medicine names that look like a (possibly misheard) word.
function medicineSuggestions(word, limit = 3) {
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (w.length < 3) return [];
  return MEDICINES.filter((m) => m.length > 3)
    .map((m) => {
      let prefix = 0;
      while (prefix < Math.min(w.length, m.length) && w[prefix] === m[prefix]) prefix += 1;
      return { m, score: prefix * 2 - editDistance(w, m) };
    })
    .filter((x) => x.score > 0 || editDistance(w, x.m) <= 2)
    .sort((x, y) => y.score - x.score)
    .slice(0, limit)
    .map((x) => x.m[0].toUpperCase() + x.m.slice(1));
}

const NOT_MEDICINE = new Set(('this that these those the a an one two three your my his her their it its them him me us some any all more less ' +
  'medicine medicines tablet tablets tab tabs capsule capsules syrup injection injections dose doses care rest food water plenty bath ' +
  'it\'s off out up in at for every each only after before with morning night daily regularly properly slowly deep breath breaths ' +
  'blood test tests scan sugar pressure walk exercise sleep fluids juice milk tea it a time times note').split(/\s+/));

// Words in a medicine slot ("take ___", "tablet ___") that are not a medicine
// we know: probably misheard, e.g. "dollars" for "Dolo".
function suspectWords(text) {
  const found = [];
  for (const match of text.matchAll(/\b(?:take|taking|tablet|tab|syrup|start|give|continue|capsule|injection)\s+([A-Za-z][A-Za-z-]{2,})/gi)) {
    const word = match[1];
    const w = word.toLowerCase();
    if (NOT_MEDICINE.has(w) || MEDICINES.includes(w) || SMALL[w] !== undefined || TENS[w] !== undefined) continue;
    const suggest = medicineSuggestions(word);
    if (!suggest.length) continue;
    const start = match.index + match[0].lastIndexOf(word);
    found.push({ start, end: start + word.length, suggest });
  }
  return found;
}

// Things a patient says that the doctor must not miss.
const RED_FLAGS = [
  ['Allergy', /\ballerg(?:y|ic|ies)\b(?:\s+to\s+([a-z][a-z -]{2,25}?)(?=[.,;!?]|\s+and\b|$))?/i],
  ['Pregnancy', /\b(?:pregnan(?:t|cy)|expecting a baby|missed (?:my )?period)\b/i],
  ['Chest pain', /\b(?:chest pain|pain in (?:my |the )?chest|heart attack)\b/i],
  ['Breathing', /\b(?:breathless|short(?:ness)? of breath|can(?:no|')t breathe|difficulty (?:in )?breathing|trouble breathing)\b/i],
  ['Bleeding', /\b(?:bleed(?:ing)?|blood in (?:my )?(?:urine|stool|vomit|cough))\b/i],
  ['Fainting', /\b(?:faint(?:ed|ing)?|unconscious|passed out|black(?:ed)? out)\b/i],
  ['Seizure', /\b(?:seizures?|fits|convulsions?)\b/i],
  ['Already took medicine', /\b(?:already (?:took|taken|had)|took (?:\w+ ){0,3}(?:tablets?|pills?|medicines?|doses?))\b/i],
  ['Blood thinner', /\b(?:blood thinners?|warfarin|clopidogrel|aspirin)\b/i],
  ['Self-harm', /\b(?:suicid\w*|kill myself|end my life|harm myself)\b/i],
];

function redFlags(english) {
  if (!english) return [];
  const flags = [];
  for (const [label, pattern] of RED_FLAGS) {
    const match = english.match(pattern);
    if (!match) continue;
    flags.push(match[1] ? `${label}: ${match[1].trim()}` : label);
  }
  return flags;
}

// The text with the risky words wrapped in <mark>, built without innerHTML.
function highlighted(text) {
  const fragment = document.createDocumentFragment();
  let last = 0;
  for (const match of text.matchAll(RISKY)) {
    fragment.append(text.slice(last, match.index));
    const mark = document.createElement('mark');
    mark.textContent = match[0];
    fragment.append(mark);
    last = match.index + match[0].length;
  }
  fragment.append(text.slice(last));
  return fragment;
}

// Everything said in the visit, in English, for the safety checks.
function visitEnglish() {
  const lines = state.log.filter((e) => e.side && !e.markedWrong).map((e) => {
    const english = e.language === 'en-IN' ? e.text : e.targetLanguage === 'en-IN' ? e.translation : '';
    return english ? `${e.side === 'a' ? 'Doctor' : 'Patient'}: ${english}` : '';
  });
  return [...lines, getNotes().text].filter(Boolean).join('\n');
}

// Medicines named in a doctor's line, checked against allergies or pregnancy
// already mentioned in this visit.
const MED_IN_LINE = new RegExp(`\\b(${MEDICINES.filter((m) => m.length >= 4).join('|')})\\b(?:\\s+(?:[a-z]{1,2}\\s+)?(\\d+(?:\\.\\d+)?))?`, 'gi');
function lineSafety(text) {
  const rows = [...String(text).matchAll(MED_IN_LINE)].map((m) => ({ name: m[2] ? `${m[1]} ${m[2]}` : m[1], dose: '', slots: [] }));
  if (!rows.length) return [];
  return checkPrescription(rows, visitEnglish()).filter((w) => w.kind === 'allergy' || w.kind === 'pregnancy');
}

function showLineSafety(text) {
  const box = $('pending-safety');
  if (!box) return;
  const warnings = lineSafety(text);
  for (const w of warnings) hood('safety', w.text, { tone: w.level });
  box.hidden = !warnings.length;
  box.replaceChildren(...warnings.map((w) => Object.assign(document.createElement('p'), { className: `rx-warn ${w.level}`, textContent: `${w.level === 'high' ? '⛔' : '⚠️'} ${w.text}` })));
}

// ---- Dose check card ---------------------------------------------------------

function showCheckCard(pending, check, suspects, status = 'done') {
  state.inflight = null;
  renderTalk();
  const text = pending.text;
  const missing = new Set(check.missing);
  const ranges = [];
  for (const match of text.matchAll(RISKY)) {
    const value = factOf(match[0]);
    const isNumber = /^[0-9]/.test(asciiDigits(match[0])) || /^(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|hundred|thousand|half|double)$/i.test(match[0]);
    if (isNumber && !nearDose(text, match.index, match.index + match[0].length)) continue;
    ranges.push({ start: match.index, end: match.index + match[0].length, problem: value !== null && missing.has(value) });
  }
  for (const suspect of suspects) {
    if (!ranges.some((r) => suspect.start < r.end && r.start < suspect.end)) ranges.push({ ...suspect, problem: true, suggest: suspect.suggest });
  }
  ranges.sort((a, b) => a.start - b.start);
  // "six hundred and fifty" is one number: one highlight.
  for (let i = ranges.length - 1; i > 0; i--) {
    const gap = text.slice(ranges[i - 1].end, ranges[i].start);
    const words = /^(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)$/i;
    if (/^\s+(?:and\s+)?$/i.test(gap) && words.test(text.slice(ranges[i - 1].start, ranges[i - 1].end)) && words.test(text.slice(ranges[i].start, ranges[i].end))) {
      ranges[i - 1] = { ...ranges[i - 1], end: ranges[i].end, problem: ranges[i - 1].problem || ranges[i].problem };
      ranges.splice(i, 1);
    }
  }
  const fragment = document.createDocumentFragment();
  let last = 0;
  for (const range of ranges) {
    if (range.start < last) continue;
    fragment.append(text.slice(last, range.start));
    const word = document.createElement('button');
    word.type = 'button';
    word.className = `word-fix${range.problem ? ' problem' : ''}`;
    word.textContent = text.slice(range.start, range.end);
    word.title = 'Tap to fix this word';
    word.addEventListener('click', () => openFix(pending, range, word));
    fragment.append(word);
    last = range.end;
  }
  fragment.append(text.slice(last));
  $('pending').hidden = false;
  $('pending').classList.add('risky');
  $('pending').classList.toggle('checked', status === 'done' && check.ok && !check.backup && !suspects.length);
  $('pending-label').textContent = suspects.length
    ? `🩺 Is this the right medicine: “${suspects.map((s) => text.slice(s.start, s.end)).join('”, “')}”?`
    : `🩺 Doctor, please review before ${AGENT_NAME} says this`;
  setCheckStatus(check, status);
  showLineSafety(text);
  $('pending-text').replaceChildren(fragment);
  $('pending-text').lang = pending.language.split('-')[0];
  $('pending-text').hidden = false;
  $('pending-text').dataset.length = $('pending-text').textContent.length > 220 ? 'long' : $('pending-text').textContent.length > 120 ? 'mid' : '';
  $('pending-edit').hidden = true;
  $('pending-edit-button').hidden = true;
  $('pending-hear').hidden = true;
  $('fix-pop').hidden = true;
  $('pending-hint').textContent = hint(pending.side, 'riskHint');
  $('pending-yes').textContent = `✓ ${hint(pending.side, 'send')}`;
  $('pending-no').textContent = `↺ ${hint(pending.side, 'sayAgain')}`;
}

let fixing = null;
function openFix(pending, range, word) {
  if (state.pending !== pending) return;
  fixing = { pending, range };
  const pop = $('fix-pop');
  $('fix-input').value = pending.text.slice(range.start, range.end);
  const suggestions = range.suggest || medicineSuggestions(pending.text.slice(range.start, range.end));
  $('fix-chips').replaceChildren(...suggestions.map((name) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.textContent = name;
    chip.addEventListener('click', () => { $('fix-input').value = name; applyFix(); });
    return chip;
  }));
  pop.hidden = false;
  const card = $('pending').getBoundingClientRect();
  const box = word.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(box.left - card.left, card.width - 280))}px`;
  pop.style.top = `${box.bottom - card.top + 6}px`;
  // Keep listening for "yes" off while the doctor is fixing a word.
  clearTimeout(armTimer);
  if (state.armed?.purpose === 'answer') disarm();
  $('fix-input').focus();
  $('fix-input').select();
}

function closeFix() {
  fixing = null;
  $('fix-pop').hidden = true;
}

function applyFix() {
  if (!fixing) return;
  const { pending, range } = fixing;
  const value = $('fix-input').value.trim();
  closeFix();
  if (!value || state.pending !== pending) return;
  const text = `${pending.text.slice(0, range.start)}${value}${pending.text.slice(range.end)}`;
  // Re-translate and re-check the corrected sentence; the doctor then taps Send.
  verifyAndSend(pending.side, text).catch((error) => showError(error.message));
}

// ---- Screen ---------------------------------------------------------------

function setOrb(mode, status) {
  $('orb').dataset.state = mode;
  $('orb-stage').dataset.state = mode;
  $('consent-reading')?.classList.toggle('on', mode === 'speaking' && state.phase === 'consent');
  $('orb-stage').dataset.side = state.armed?.side || state.inflight?.side || '';
  if (status) $('agent-state').textContent = status;
}

function idleOrb() {
  if (state.phase === 'ended' || state.speaking) return;
  if (state.armed) setOrb('listening', 'Listening…');
  else if (state.phase === 'setup') setOrb('idle', 'Waiting for the patient’s language');
  else if (state.phase === 'consent') setOrb('idle', 'Waiting for the patient’s answer');
  else if (state.paused) setOrb('idle', 'Paused');
  else if (state.stopped) setOrb('idle', 'Stopped · tap to speak');
  else setOrb('idle', 'Ready');
}

function showError(message) {
  $('agent-error').textContent = message;
  $('agent-error').hidden = !message;
}

function flash(message) {
  $('agent-caption').textContent = message;
  $('agent-caption').removeAttribute('lang');
}

function languageLabel(code) {
  return code === 'en-IN' ? 'English' : `${LANGS[code].native} · ${LANGS[code].name}`;
}

function renderTalk() {
  for (const side of ['a', 'b']) {
    const box = $(`talk-${side}`);
    const info = state[side];
    const armedHere = Boolean(state.armed && state.armed.side === side && ['answer', 'turn'].includes(state.armed.purpose));
    box.querySelector('.talk-who').textContent = info ? `${personName(side)} · ${LANGS[info.language].native}` : personName(side);
    let text;
    if ((state.paused || state.stopped) && !armedHere) text = `${state.paused ? '⏸ ' : ''}${hint(side, 'tapToSpeak')}`;
    else if (armedHere) text = state.armed.purpose === 'answer' ? hint(side, 'sayYesNo') : hint(side, 'listening');
    else if (state.turn === side) text = hint(side, 'yourTurn');
    else text = hint(side, 'tapToSpeak');
    const hintElement = box.querySelector('.talk-hint');
    hintElement.textContent = text;
    hintElement.lang = info ? info.language.split('-')[0] : 'en';
    box.classList.toggle('listening', armedHere);
    const cancelOrb = $('orb-cancel');
    if (cancelOrb) cancelOrb.hidden = !(state.speaking && state.phase === 'live' && state.sayingTranslation);
    box.classList.toggle('active', armedHere || state.inflight?.side === side || (state.turn === side && state.phase === 'live'));
    const turnHere = Boolean(state.armed?.side === side && state.armed.purpose === 'turn');
    const busy = state.inflight?.side === side;
    const pausedHere = Boolean(state.paused && state.phase === 'live' && (state.turn || 'a') === side && !busy);
    const bar = box.querySelector('.dictation');
    // The bar belongs to the speaker's turn only: it closes as soon as they finish.
    bar.hidden = !(turnHere || pausedHere);
    bar.classList.toggle('is-paused', pausedHere);
    const graceHere = state.grace?.side === side;
    if (graceHere && !bar.classList.contains('grace')) {
      bar.classList.remove('grace');
      void bar.offsetWidth; // restart the ring animation
    }
    bar.classList.toggle('grace', graceHere);
    bar.style.setProperty('--grace-ms', `${GRACE_MS}ms`);
    box.classList.toggle('dictating', !bar.hidden);
    bar.querySelector('.dict-done').hidden = !turnHere;
    bar.querySelector('.dict-cancel').hidden = pausedHere;
    const pause = bar.querySelector('.dict-pause');
    pause.hidden = !(turnHere || pausedHere);
    pause.textContent = pausedHere ? '▶' : '⏸';
    pause.setAttribute('aria-label', pausedHere ? 'Resume listening' : 'Pause listening');
    const outgoing = Boolean(busy && state.inflight.entry);
    bar.classList.toggle('outgoing', outgoing);
    bar.querySelector('.wave').hidden = !(turnHere || outgoing);
    const status = bar.querySelector('.dict-status');
    status.textContent = pausedHere ? (dictation ? '📝 Dictating prescription…' : 'Paused · tap ▶ to continue') : busy && !outgoing ? 'Translating…' : '';
    status.hidden = turnHere || outgoing;
    box.classList.toggle('your-turn', !armedHere && state.turn === side);
    box.querySelector('.talk-button').disabled = state.phase !== 'live' || state.mode === 'auto';
    const again = box.querySelector('.again-chip');
    again.hidden = !(state.phase === 'live' && state.latest && other(state.latest.entry.side) === side);
    again.querySelector('span').textContent = hint(side, 'again');
    box.classList.toggle('paused', Boolean(state.paused));
    const chip = box.querySelector('.type-chip');
    chip.hidden = state.phase !== 'live' || side === 'b'; // the device stays with the doctor
    chip.querySelector('span').textContent = hint(side, 'type');
    chip.querySelector('span').lang = info ? info.language.split('-')[0] : 'en';
    const select = box.querySelector('.talk-language');
    select.hidden = !info || state.phase !== 'live';
    if (info) select.value = info.language;
  }
}

function personName(side) {
  if (side === 'a') return 'Doctor';
  return state.consent?.byCaregiver ? 'Patient (family)' : 'Patient';
}

function addLog(entry, { restoring = false } = {}) {
  state.log.push(entry);
  if (!restoring) { notesEntry(entry); saveLive(); }
  const item = document.createElement('li');
  item.className = entry.side ? `side-${entry.side}` : 'system';
  if (entry.side) {
    const who = document.createElement('p');
    who.className = 'who';
    who.textContent = `${entry.typed ? '⌨️ ' : ''}${personName(entry.side)} · ${LANGS[entry.language].name}${entry.typed ? ' · typed' : ''}`;
    const said = document.createElement('p');
    said.className = 'said';
    said.lang = entry.language.split('-')[0];
    said.textContent = entry.text;
    const heard = document.createElement('p');
    heard.className = 'heard';
    heard.lang = entry.targetLanguage.split('-')[0];
    heard.textContent = entry.translation;
    item.append(who, said, heard);
    const chips = badges(entry);
    if (chips.childElementCount) item.append(chips);
  } else {
    item.textContent = entry.text;
  }
  $('agent-log').prepend(item);
  const count = state.log.filter((e) => e.side && !e.markedWrong).length;
  $('history-summary').textContent = `Conversation (${count})`;
  if (entry.side) showLatest(entry, item);
}

// Green "dose verified" and red safety chips for a message.
function badges(entry) {
  const box = document.createElement('div');
  box.className = 'flags';
  if (entry.verified && entry.showVerified) {
    const chip = document.createElement('span');
    chip.className = 'flag ok';
    chip.textContent = `✓ Dose verified${entry.verified === true ? '' : ` · ${entry.verified}`}`;
    box.append(chip);
  }
  for (const flag of entry.flags || []) {
    const chip = document.createElement('span');
    chip.className = 'flag alert';
    chip.textContent = `⚠ ${flag}`;
    box.append(chip);
  }
  return box;
}

// The one card on screen: the latest message, its translation large in the
// listener's script, with "Again" and "Wrong".
function showLatest(entry, item) {
  state.latest = { entry, item };
  // No transcript strip: only safety chips under the orb (dose verified,
  // patient red flags), and "Again" on the listener's own side.
  $('safety-chips').replaceChildren(...badges(entry).children);
  motion.chipsIn();
  renderTalk();
}

async function playAgain() {
  const entry = state.latest?.entry;
  if (!entry || state.phase !== 'live') return;
  const replay = ++state.replayId;
  state.replaying = true;
  // Close the mic bar while it repeats; it reopens when the repeat ends.
  if (state.armed?.purpose === 'turn') {
    state.gen += 1;
    clearTimeout(armTimer);
    state.pieces = [];
    state.grace = null;
    state.armed = null;
    listener?.mute(true);
    renderTalk();
  }
  stopSpeaking();
  try {
    await speakTranslation(entry.translation, entry.targetLanguage, other(entry.side));
  } finally {
    if (replay === state.replayId) {
      state.replaying = false;
      if (state.phase === 'live' && !state.inflight && !state.armed) openTurn(state.turn || other(entry.side));
    }
  }
}

// ---- Turn-taking -----------------------------------------------------------

let chimeContext = null;
// A soft two-note chime that says "your microphone is open".
function chime() {
  try {
    chimeContext ??= new AudioContext();
    const now = chimeContext.currentTime;
    [[660, 0], [880, 0.12]].forEach(([frequency, offset]) => {
      const tone = chimeContext.createOscillator();
      const gain = chimeContext.createGain();
      tone.type = 'sine';
      tone.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.18, now + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.22);
      tone.connect(gain).connect(chimeContext.destination);
      tone.start(now + offset);
      tone.stop(now + offset + 0.25);
    });
  } catch { /* sound is a nicety */ }
}

// Open the microphone for whoever's turn it is, with no tap needed. If they
// stay silent the microphone closes after a while and their button says
// "Tap to speak".
function openTurn(side, retry = false) {
  if (state.phase !== 'live' || state.pending || state.composerSide) return;
  if (state.paused) { state.turn = side; renderTalk(); return; } // wait for a tap
  if (state.replaying) { state.turn = side; return; } // opens after "Again" finishes
  if (state.stopped) { state.turn = side; renderTalk(); return; } // ✕ was tapped: wait for a tap
  state.turn = side;
  state.retry = retry;
  chime();
  arm(side, 'turn', 10_000);
}

// ---- Speaking -------------------------------------------------------------

// Voice fallback ladder: Sarvam Bulbul -> the browser's own voice for that
// language -> a big text card the doctor shows to the patient.
function browserVoiceFor(language) {
  const voices = globalThis.speechSynthesis?.getVoices?.() || [];
  const root = language.split('-')[0];
  return voices.find((v) => v.lang?.toLowerCase() === language.toLowerCase()) || voices.find((v) => v.lang?.toLowerCase().startsWith(root));
}

function speakWithBrowser(text, language, voice) {
  return new Promise((resolve) => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = 0.95;
    utterance.onend = utterance.onerror = () => resolve();
    speechSynthesis.cancel();
    speechSynthesis.speak(utterance);
    setTimeout(resolve, Math.min(30_000, 2_000 + text.length * 120));
  });
}

function showTextCard(text, language) {
  return new Promise((resolve) => {
    const card = $('show-text');
    $('show-text-body').textContent = text;
    $('show-text-body').lang = language.split('-')[0];
    $('show-text-lang').textContent = `${LANGS[language]?.native || ''} · please show this to the ${language === state.b?.language ? 'patient' : 'doctor'}`;
    card.hidden = false;
    const done = () => { card.hidden = true; $('show-text-done').removeEventListener('click', done); resolve(); };
    $('show-text-done').addEventListener('click', done);
  });
}

async function fallbackVoice(text, language, error) {
  const voice = browserVoiceFor(language);
  listener?.mute(true);
  state.speaking = true;
  renderTalk();
  try {
    if (voice) {
      hood('fallback', `Voice services unavailable → browser voice (${voice.name})`, { tone: 'warn' });
      backupPill('Backup voice (this browser)');
      setOrb('speaking', `${AGENT_NAME} is speaking (backup voice)`);
      await speakWithBrowser(text, language, voice);
    } else if (state.sayingTranslation) {
      hood('fallback', `Voice services unavailable, no ${LANGS[language]?.name} voice in this browser → text card shown`, { tone: 'warn' });
      setOrb('thinking', 'Voice unavailable: showing the text');
      await showTextCard(text, language);
    } else {
      $('agent-caption').textContent = text;
    }
  } finally {
    state.speaking = false;
    if (state.phase !== 'ended') listener?.mute(!state.armed);
    idleOrb();
    renderTalk();
  }
  void error;
}

async function playText(text, language, stillWanted = () => true) {
  const gen = state.gen;
  const voiceStarted = performance.now();
  let bytes;
  try {
    bytes = await synthesize(text, language);
  } catch (error) {
    if (!stillWanted() || gen !== state.gen || state.phase === 'ended') return;
    if (!/unavailable|reached|could not complete|took too long/i.test(error.message)) throw error;
    return fallbackVoice(text, language, error);
  }
  if (state.sayingTranslation) {
    const ms = Math.round(performance.now() - voiceStarted);
    hood('tts', `Voice (${LANGS[language]?.name})${ms < 40 ? ' · ready in advance' : ''}`, { ms });
  }
  // Things moved on while the audio was being made (e.g. "Wrong" was tapped):
  // never play it late.
  if (!stillWanted() || gen !== state.gen || state.phase === 'ended') return;
  stopSpeaking(); // never two voices at once
  state.speaking = true;
  listener?.mute(true);
  listener?.takeMutedLevel?.(); // start a fresh measure for this playback
  setOrb('speaking', `${AGENT_NAME} is speaking`);
  renderTalk();
  const controller = new AbortController();
  speakingNow = controller;
  try {
    await playSpeechAudio(bytes, { signal: controller.signal });
  } catch (error) {
    if (error?.name !== 'AbortError') throw error;
  } finally {
    if (speakingNow === controller) speakingNow = null;
    checkFeedback();
    // Let the room echo die down before listening again.
    await new Promise((resolve) => setTimeout(resolve, 250));
    // A newer voice (e.g. "Again" tapped twice) is already playing: leave it be.
    if (speakingNow && speakingNow !== controller) return;
    state.speaking = false;
    if (state.phase !== 'ended') listener?.mute(!state.armed);
    idleOrb();
  }
}

// The speaker's sound is reaching the microphone strongly: Saathi could hear
// itself. Warn once, with the fix, after it happens twice.
function checkFeedback() {
  const level = listener?.takeMutedLevel?.();
  if (level == null) return;
  const loud = level > Math.max(0.025, (listener.noiseFloor || 0) * 5);
  state.feedbackHits = loud ? (state.feedbackHits || 0) + 1 : Math.max(0, (state.feedbackHits || 0) - 1);
  if (state.feedbackHits >= 2 && !state.feedbackWarned) {
    state.feedbackWarned = true;
    hood('fallback', `Speaker is feeding into the microphone (level ${level.toFixed(3)}): suggested lower volume or headphones`, { tone: 'warn' });
    flash('🔊 The speaker is loud in the microphone. Lower the volume a little, or use headphones.');
  }
}

async function sayText(text, language, { caption = true } = {}) {
  if (caption) {
    $('agent-caption').textContent = text;
    $('agent-caption').lang = language.split('-')[0];
  }
  await playText(text, language);
}

// Translations are spoken, not shown: the screen stays calm during the
// conversation and the full record appears in the summary at the end.
async function speakTranslation(text, language, listenerSide) {
  flash(`🔊 Speaking to the ${personName(listenerSide).toLowerCase()} in ${LANGS[language].name}…`);
  state.sayingTranslation = (state.sayingTranslation || 0) + 1;
  try {
    await sayText(text, language, { caption: false });
  } finally {
    state.sayingTranslation -= 1;
    renderTalk();
  }
}

async function say(key, language, prefix = '') {
  setOrb('thinking', 'Preparing…');
  await sayText(`${prefix}${await line(key, language)}`, language);
}

function stopSpeaking() {
  speakingNow?.abort();
}

// ---- Listening ------------------------------------------------------------

function arm(side, purpose, timeoutMs = 0) {
  clearTimeout(armTimer);
  const kept = purpose === 'turn' && state.held?.side === side ? state.held.pieces : null;
  state.held = null;
  state.pieces = kept || [];
  if (!kept) state.heardLangs = [];
  state.grace = null;
  state.armed = { side, purpose };
  liveStream?.close();
  liveStream = null;
  state.liveText = '';
  if (purpose === 'turn') flash(kept ? 'Go on… your earlier words are kept' : `Listening to the ${personName(side).toLowerCase()}…`);
  // The realtime stream is switched off: its auto-punctuation ends sentences
  // early ("Take this tablet."), so it cannot tell a pause from an ending.
  if (purpose === 'turn' && USE_LIVE_STREAM) {
    try {
      liveStream = new LiveTranscriber(state[side].language, {
        onText: (text) => showLive(side, text),
        onSpeechStart: () => { if (state.armed?.side === side) onSpeechStart(); },
      });
    } catch { liveStream = null; }
  }
  if (!state.speaking) listener?.mute(false);
  if (timeoutMs) {
    armTimer = setTimeout(() => {
      if (state.armed?.side !== side || state.armed.purpose !== purpose || listener?.speaking) return;
      // Resumed after ⏸ but said nothing more: send what they said before.
      if (purpose === 'turn' && state.pieces.length) {
        state.grace = { side, armed: state.armed };
        return finishGrace();
      }
      disarm();
    }, timeoutMs);
  }
  renderTalk();
  idleOrb();
}

function disarm() {
  clearTimeout(armTimer);
  state.armed = null;
  liveStream?.close();
  liveStream = null;
  if (state.mode === 'auto' && state.phase === 'live') state.armed = { side: null, purpose: 'auto' };
  listener?.mute(!state.armed || state.speaking);
  renderTalk();
  idleOrb();
}

function onSpeechStart() {
  if (dictation) return;
  clearTimeout(armTimer);
  if (state.grace && state.armed === state.grace.armed) graceContinued();
  if (!state.speaking && state.armed?.purpose !== 'discard') setOrb('hearing', 'Hearing you…');
}

// Words appear under the orb while the person is still talking.
function showLive(side, text) {
  // Quiet mode: the words are not shown (they flicker and distract); they are
  // only used to judge whether the sentence sounds finished.
  if (state.armed?.side === side) state.liveText = text || '';
}

// How long a pause ends someone's turn. A sentence that sounds finished ends
// quickly; one that stops mid-way ("Take this tablet…") gets more time.
function pauseMs() {
  // Short answers ("yes") end quickly; a turn allows the person's own
  // thinking pause (2 s, growing to 4 s for people who often continue).
  return state.armed?.purpose === 'turn' ? (state.rhythm[state.armed.side] || 1500) : 1200;
}

// ---- Waiting like a human interpreter -------------------------------------
// When someone stops, Saathi does not send at once: a short countdown runs on
// the ✓ button. Speaking again inside it joins the new words to the same
// sentence. The words are transcribed during the countdown, so little time
// is lost. A sentence that is clearly unfinished ("…and", "take…") gets one
// extra countdown.
const GRACE_MS = 1500;
const UNFINISHED = /(?:\b(?:and|but|so|because|also|or|then|with|the|a|an|to|of|for|take|give|um+|uh+|hmm+|aur|phir|matlab|lekin|ki|toh|apram|appuram|athu|matrum|aana|mattu|mariyu)|और|फिर|मतलब|लेकिन|तो|அப்புறம்|மற்றும்|ஆனா|அது|ಮತ್ತು|ಆಮೇಲೆ|మరియు|తర్వాత|आणि|मग|এবং|তারপর)[\s,.…?!।-]*$/i;

// Join speech pieces; a piece cut at "…and." or "அப்புறம்." loses the full stop.
function joinPieces(parts) {
  return parts.filter(Boolean).map((part) => (UNFINISHED.test(part) ? part.replace(/[.?!।…]+\s*$/, '') : part)).join(' ');
}

function startGrace(armed, extended = false) {
  state.grace = { side: armed.side, armed, extended };
  renderTalk();
  $('agent-state').textContent = extended ? 'Still listening…' : 'Keep talking to add more';
  clearTimeout(armTimer);
  armTimer = setTimeout(async () => {
    if (state.grace?.armed !== armed || state.armed !== armed) return;
    // (the extended wait for an unfinished sentence is longer)
    if (!extended) {
      const sofar = joinPieces(await Promise.all(state.pieces));
      if (state.grace?.armed !== armed || state.armed !== armed) return; // they spoke again
      if (UNFINISHED.test(sofar.trim())) return startGrace(armed, true);
    }
    finishGrace();
  }, extended ? 2500 : GRACE_MS);
}

function finishGrace() {
  if (!state.grace) return;
  clearTimeout(armTimer);
  state.grace = null;
  state.forceSend = true;
  try { onUtterance(null, 0); } finally { state.forceSend = false; }
}

// They spoke again during the countdown: keep listening, and give this person
// a little more time from now on.
function graceContinued() {
  const side = state.grace.side;
  state.grace = null;
  state.rhythm[side] = Math.min(3500, (state.rhythm[side] || 1500) + 1000);
  flash(`Listening to the ${personName(side).toLowerCase()}…`);
  renderTalk();
}

// Off-script speech: each piece is transcribed with language detection, so a
// patient who answers in English (or another language than the one chosen)
// is still understood. heardLangs collects what each piece was spoken in.
function heardPiece(result) {
  const text = result?.text?.trim() || '';
  if (text) state.heardLangs.push({ language: result.language, p: result.languageProbability, words: text.split(/\s+/).length });
  return text;
}

// The language a turn was really spoken in: the detected one when it is clear
// and plausible, otherwise the language chosen for that person.
function spokenLanguage(side) {
  const expected = state[side].language;
  const votes = {};
  for (const { language, p, words } of state.heardLangs) {
    const code = language === 'or-IN' ? 'od-IN' : language;
    if (!LANGS[code]) continue;
    const plausible = code === state.a.language || code === state.b.language || code === 'en-IN';
    if (!plausible && (p ?? 0) < 0.9) continue;
    if ((p ?? 1) < 0.6) continue;
    votes[code] = (votes[code] || 0) + Math.max(1, words);
  }
  const [best] = Object.entries(votes).sort((x, y) => y[1] - x[1]);
  // One or two words ("ok", "yes") say little about the language: keep the chosen one.
  if (!best || best[1] < 3) return expected;
  return best[0];
}

// A piece of speech could not be transcribed because the service is down
// (not because it was silence): remembered so the turn falls back to typing.
let sttDownAt = 0;
function sttFailed(error) {
  if (/unavailable|reached|could not complete|took too long/i.test(error?.message || '')) sttDownAt = Date.now();
  return '';
}

function onUtterance(blob, seconds, more = false) {
  if (dictation) {
    // Prescription dictation: transcribe each piece as it arrives, never interpret it.
    if (blob) dictation.parts.push(transcribe(blob, state.a.language).then((r) => r.text?.trim() || '').catch(() => ''));
    return;
  }
  const armed = state.armed;
  if (!armed || state.phase === 'ended') return;
  if (armed.purpose === 'discard') {
    if (!more) openTurn(armed.side);
    return;
  }
  if (more && armed.purpose === 'turn') {
    // Long speech: transcribe this piece now and keep listening for the rest.
    const gen = state.gen;
    const language = state[armed.side].language;
    state.pieces.push(transcribe(blob, 'auto', language).then((r) => (gen === state.gen ? heardPiece(r) : '')).catch(sttFailed));
    // If they stopped right at the cut, finish the turn with what we have.
    clearTimeout(armTimer);
    armTimer = setTimeout(() => {
      if (state.armed === armed && !listener?.speaking) onUtterance(null, 0);
    }, 2500);
    return;
  }
  if (armed.purpose === 'turn' && state.pausing) {
    if (blob) {
      const gen = state.gen;
      state.pieces.push(transcribe(blob, 'auto', state[armed.side].language).then((r) => (gen === state.gen ? heardPiece(r) : '')).catch(sttFailed));
    }
    return;
  }
  if (armed.purpose === 'turn' && !state.forceSend) {
    // End of speech: transcribe now, but wait briefly in case they go on.
    if (blob) {
      const gen = state.gen;
      const language = state[armed.side].language;
      state.pieces.push(transcribe(blob, 'auto', language).then((r) => (gen === state.gen ? heardPiece(r) : '')).catch(sttFailed));
    }
    startGrace(armed);
    return;
  }
  if (armed.purpose === 'turn') {
    armed.stream = liveStream;
    liveStream = null;
  }
  if (armed.side) disarm();
  if (armed.purpose === 'turn') state.inflight = { side: armed.side, gen: state.gen };
  renderTalk();
  setOrb('thinking', 'Understanding…');
  armed.gen = state.gen;
  armed.pieces = state.pieces.splice(0);
  state.processing = state.processing
    .then(() => (armed.gen === state.gen ? handleUtterance(blob, seconds, armed) : null))
    .catch((error) => {
      endInflight();
      // Speech-to-text is down: never stall the visit, offer typing for this person.
      if (armed.side && state.phase === 'live' && /unavailable|reached|could not complete/i.test(error.message)) {
        hood('fallback', `Speech-to-text unavailable → typing offered to the ${personName(armed.side).toLowerCase()}`, { tone: 'warn' });
        flash('Speech service is down. Please type instead.');
        openComposer(armed.side);
        return;
      }
      showError(error.message);
    })
    .finally(() => idleOrb());
}

// The dictation wave scrolls like a voice-note recorder: each bar is a
// recent slice of the real microphone level.
const WAVE_BARS = 28;
const waveLevels = new Array(WAVE_BARS).fill(0);
let wavePeak = 0;
let waveCount = 0;
function pushWave(rms) {
  wavePeak = Math.max(wavePeak, rms);
  if (++waveCount < 3) return; // one bar per ~60 ms
  waveCount = 0;
  waveLevels.push(Math.min(1, Math.sqrt(wavePeak) * 2.6));
  waveLevels.shift();
  wavePeak = 0;
  const bars = document.querySelector('.talk.listening .wave:not([hidden])')?.children;
  if (!bars) return;
  for (let i = 0; i < bars.length; i++) bars[i].style.height = `${4 + waveLevels[i] * 26}px`;
}

function endInflight() {
  state.inflight = null;
  renderTalk();
}

// ✕ on the dictation bar: throw this sentence away, whatever stage it is at.
async function cancelSide(side) {
  if (state.phase !== 'live') return;
  const latest = state.latest?.entry;
  // Already spoken (or being spoken) to the listener: ask them to ignore it.
  if (state.inflight?.side === side && state.inflight.entry && latest === state.inflight.entry) {
    state.inflight = null;
    return markWrong(state.latest.entry, state.latest.item);
  }
  // Still listening or still translating: nothing reached the listener yet.
  state.gen += 1;
  state.pieces = [];
  state.grace = null;
  state.inflight = null;
  stopSpeaking();
  if (state.pending?.side === side) clearPending();
  listener?.mute(true); // drops the speech captured so far
  clearTimeout(armTimer);
  state.armed = null;
  // ✕ means stop: the mic stays off until someone taps a card.
  state.held = null;
  state.turn = side;
  stopListening();
}

// After ✕: nothing is kept and nobody is listened to until a card is tapped.
function stopListening() {
  state.stopped = true;
  clearTimeout(armTimer);
  state.armed = null;
  state.grace = null;
  state.pieces = [];
  listener?.mute(true);
  idleOrb();
  setOrb('idle', 'Stopped · tap to speak');
  renderTalk();
}

// ✓ on the dictation bar: finished, translate now.
function doneSide(side) {
  if (state.armed?.side !== side || state.armed.purpose !== 'turn') return;
  if (state.grace?.side === side) return finishGrace();
  if (listener?.speaking) {
    state.forceSend = true;
    try { listener.flush(); } finally { state.forceSend = false; }
  }
}

async function transcribe(blob, language = 'auto', hint = '') {
  const form = new FormData();
  form.set('file', blob, 'utterance.wav');
  form.set('language', language);
  if (hint) form.set('hint', hint);
  const started = performance.now();
  try {
    const value = await api('/api/transcribe', form, true);
    if (value.provider === 'azure') { hood('fallback', 'Sarvam speech-to-text unavailable → Microsoft Azure Speech (backup)', { tone: 'warn' }); backupPill('Backup listening (Azure)'); }
    hood('stt', `Heard${value.language ? ` (${LANGS[value.language]?.name || value.language})` : ''}: “${String(value.text || '').slice(0, 60)}”`, { ms: Math.round(performance.now() - started) });
    return value;
  } catch (error) {
    if (error.code === 'no_speech') return { text: '' };
    throw error;
  }
}

function scriptOf(text) {
  const counts = {};
  for (const char of text) {
    const code = char.codePointAt(0);
    const range = SCRIPT_RANGES.find(([, from, to]) => code >= from && code <= to);
    const script = range ? range[0] : /[a-z]/i.test(char) ? 'latin' : null;
    if (script) counts[script] = (counts[script] || 0) + 1;
  }
  return Object.entries(counts).sort((x, y) => y[1] - x[1])[0]?.[0] || null;
}

// Which supported language an utterance is in: the service's detection
// first, then the writing system of the transcript.
function resolveLanguage(detected, text, candidates = Object.keys(LANGS)) {
  if (detected === 'or-IN') detected = 'od-IN';
  if (detected && candidates.includes(detected)) return detected;
  const script = scriptOf(text);
  const matches = candidates.filter((code) => LANGS[code].script === script);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) return matches.includes('hi-IN') ? 'hi-IN' : matches[0];
  return null;
}

function answerOf(text) {
  const words = text.toLowerCase().replace(/[.,!?।॥"“”'‘’:;-]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 5) return null;
  const yes = words.some((word) => YES.has(word));
  const no = words.some((word) => NO.has(word));
  if (yes && !no) return 'yes';
  if (no && !yes) return 'no';
  return null;
}

function other(side) { return side === 'a' ? 'b' : 'a'; }


async function handleUtterance(blob, seconds, armed) {
  if (armed.purpose === 'detect') return handleDetect(blob);
  if (armed.purpose === 'answer') return handleAnswerUtterance(blob, armed.side);
  if (armed.purpose === 'turn') return handleTurn(blob, armed.side, armed.stream, armed.gen, armed.pieces);
  return handleAuto(blob, seconds);
}

async function handleAnswerUtterance(blob, side) {
  const info = state[side];
  const result = await transcribe(blob, info.language);
  const text = result.text?.trim() || '';
  const answer = answerOf(text);
  if (state.phase === 'consent') {
    if (answer === 'yes') return consentGiven('voice');
    if (answer === 'no') return consentDeclined();
    await say('consentRetry', info.language);
    if (state.phase === 'consent') arm(side, 'answer', 12_000);
    return;
  }
  if (!state.pending || state.pending.side !== side) return;
  if (answer === 'yes') return deliver();
  if (answer === 'no') return rejectPending();
  if (!text) { arm(side, 'answer', 9000); return; }
  // The speaker kept talking: add it to what they are saying.
  setPending(side, `${state.pending.text} ${text}`);
  await readBack();
}

async function handleTurn(blob, side, stream = null, gen = state.gen, pieces = []) {
  const info = state[side];
  state.processingSide = side;
  let text = null;
  try {
    // The live words are only a preview. The whole recording is transcribed in
    // one go, which is more accurate, and that is what gets translated.
    stream?.close();
    const [earlier, last] = await Promise.all([Promise.all(pieces), blob ? transcribe(blob, 'auto', info.language) : null]);
    if (last) heardPiece(last);
    text = joinPieces([...earlier, last?.text?.trim() || '']) || null;
  } finally {
    state.processingSide = null;
  }
  if (gen !== state.gen) return; // "Wrong" was tapped meanwhile
  if (!text && Date.now() - sttDownAt < 15_000 && state.phase === 'live') {
    endInflight();
    hood('fallback', `Speech-to-text unavailable → typing offered to the ${personName(side).toLowerCase()}`, { tone: 'warn' });
    flash('The speech service is down. Please type instead.');
    openComposer(side);
    return;
  }
  if (!text) {
    endInflight();
    // Probably noise: listen once more without talking, then wait for a tap.
    flash('I didn’t catch that.');
    if (!state.retry) openTurn(side, true);
    return;
  }
  state.turn = null;
  const source = spokenLanguage(side);
  state.heardLangs = [];
  // The patient keeps speaking another Indian language than the one chosen:
  // after two turns in it, switch to it so Saathi also answers in it.
  const otherIndic = side === 'b' && source !== info.language && source !== 'en-IN' && source !== state.a.language;
  if (side === 'b') state.offLang = otherIndic ? { code: source, count: state.offLang?.code === source ? state.offLang.count + 1 : 1 } : null;
  if (state.offLang?.count >= 2) {
    state.b.language = source;
    const select = document.querySelector('.talk-language[data-side="b"]');
    if (select) select.value = source;
    prepareLanguage(source);
    addLog({ text: `Saathi switched the patient's language to ${LANGS[source].name} (they kept speaking it).` });
    hood('info', `Patient language switched to ${LANGS[source].name}`, { tone: 'warn' });
    state.offLang = null;
    renderTalk();
  }
  if (source !== info.language) {
    hood('info', `${personName(side)} spoke ${LANGS[source].name} (chosen: ${LANGS[info.language].name}): translating from ${LANGS[source].name}`, { tone: 'warn' });
    flash(source === state[other(side)].language
      ? `${personName(side)} spoke ${LANGS[source].name}: no translation needed`
      : `${personName(side)} spoke ${LANGS[source].name}: translating from it`);
  }
  // A doctor's line with a dose or medicine is checked before it is spoken.
  if (side === 'a' && (isPrescription(text) || suspectWords(text).length)) return verifyAndSend(side, text, { source });
  // Ordinary sentences go straight through; "↺ Wrong" undoes one.
  setPending(side, text, false, null, false, source);
  await deliver();
}

// Translate, translate back, and compare the numbers and medicine names. If
// they survive the round trip, send at once ("Dose verified"); if not, or a
// word looks like a misheard medicine, show the check card.
// Clinical safety, two layers. 1: the doctor reviews every medical line
// (medicine, dose, frequency, duration) and can fix any highlighted word
// before it is spoken. 2: in the background Saathi translates the line back
// and checks that the numbers and medicine names survived the translation.
// A backup translator (Sarvam Mayura or Azure) is less accurate than the main
// model: the doctor always confirms those lines before they are spoken.
function byBackupModel(translated) {
  const model = translationMeta.get(translated)?.model;
  return Boolean(model) && model !== 'sarvam-translate:v1';
}

async function verifyAndSend(side, text, { keep = false, source = null } = {}) {
  if (!keep) setPending(side, text, false, null, false, source);
  const pending = state.pending;
  pending.reviewed = true;
  const suspects = suspectWords(text);
  const fresh = $('pending').hidden;
  showCheckCard(pending, { ok: false, missing: [] }, suspects, 'checking');
  if (fresh) motion.reviewIn();
  readBack().catch(() => {});
  let check = null;
  try {
    const translated = await pending.translation;
    const back = await translate(translated, pending.target, pending.language);
    check = compareFacts(text, back);
    // The medicine & number lock could not be applied: never pass silently.
    if (translationMeta.get(translated)?.lockFailed && check) check = { ...check, ok: false, missing: [...check.missing, 'the medicine/number lock'] };
    if (byBackupModel(translated) && check) check = { ...check, backup: true };
  } catch {
    check = null;
  }
  if (state.pending !== pending || pending.gen !== state.gen) return;
  hood('check', check ? (check.ok ? `Back-translation check passed${check.summary ? `: ${check.summary}` : ''}` : `Back-translation changed ${check.missing.join(', ')}: held for the doctor`) : 'Back-translation check unavailable: doctor review', { tone: check?.ok ? 'ok' : 'warn' });
  if (check?.backup) hood('fallback', 'Backup translator used → held for the doctor to confirm', { tone: 'warn' });
  pending.verified = check?.ok && check.facts && !check.backup ? (check.summary || true) : null;
  // Do not redraw the words while the doctor is fixing one.
  if ($('fix-pop').hidden) showCheckCard(pending, check || { ok: false, missing: [] }, suspects, check ? 'done' : 'failed');
  else setCheckStatus(check, check ? 'done' : 'failed');
}

function setCheckStatus(check, status) {
  const line = $('pending-check');
  line.className = 'pending-check';
  if (status === 'checking') {
    line.textContent = '⏳ Checking the translation…';
  } else if (status === 'failed') {
    line.textContent = 'Could not double-check the translation. Please review carefully.';
    line.classList.add('warn');
  } else if (check.ok && check.backup) {
    line.textContent = `⚠ Backup translator in use${check.summary ? `: ${check.summary} kept` : ''}. Please confirm before sending.`;
    line.classList.add('warn');
  } else if (check.ok) {
    line.textContent = `Translation matches${check.summary ? `: ${check.summary}` : ''}`;
    line.classList.add('ok');
    motion.tick(line);
  } else {
    line.textContent = `⚠ The translation changed ${check.missing.join(', ')}. Please check or say it again.`;
    line.classList.add('bad');
  }
}

// Hands-free: work out who spoke from the language.
async function handleAuto(blob, seconds) {
  if (state.phase !== 'live') return;
  const expected = state.pending?.language;
  if (expected && seconds <= 2.2) {
    const quick = await transcribe(blob, expected);
    const answer = quick.text ? answerOf(quick.text) : null;
    if (answer) return answer === 'yes' ? deliver() : rejectPending();
  }
  const result = await transcribe(blob);
  const text = result.text?.trim();
  if (!text) return;
  if (state.pending && answerOf(text)) return answerOf(text) === 'yes' ? deliver() : rejectPending();
  const language = resolveLanguage(result.language, text, [state.a.language, state.b.language]);
  const side = language === state.a.language ? 'a' : language === state.b.language ? 'b' : null;
  if (!side) { flash(`I couldn't tell who said “${text}”. Please say it again.`); return; }
  if (state.pending) {
    if (state.pending.side === side) {
      setPending(side, `${state.pending.text} ${text}`);
      await readBack();
      return;
    }
    state.queue.push({ side, text });
    flash(`Waiting for ${personName(state.pending.side)} to confirm first.`);
    return;
  }
  setPending(side, text);
  await readBack();
}

// ---- Pending turn: confirm before translating ------------------------------

function setPending(side, text, typed = false, risks = null, show = true, spoken = null) {
  const source = spoken || state[side].language;
  const target = state[other(side)].language;
  // Translate and voice straight away so the answer plays the moment the
  // speaker confirms.
  const translation = translate(text, source, target);
  // Spoken in the listener's own language: nothing to translate or voice.
  const audio = source === target ? Promise.resolve(null) : translation.then((translated) => synthesize(translated, target));
  translation.catch(() => {});
  audio.catch(() => {});
  state.pending = { side, text, language: source, target, translation, audio, typed, gen: state.gen };
  if (!show) return;
  $('pending').hidden = false;
  $('pending').classList.toggle('risky', Boolean(risks?.length));
  $('pending').dataset.kind = 'turn';
  $('pending-label').textContent = risks?.length
    ? `⚠️ Check before sending: this has ${risks.join(', ')}`
    : `${personName(side)} said`;
  $('pending-text').replaceChildren(risks?.length ? highlighted(text) : text);
  $('pending-text').lang = source.split('-')[0];
  $('pending-text').hidden = false;
  $('pending-text').dataset.length = $('pending-text').textContent.length > 220 ? 'long' : $('pending-text').textContent.length > 120 ? 'mid' : '';
  $('pending-edit').hidden = true;
  $('pending-edit-button').hidden = false;
  $('pending-hint').textContent = hint(side, risks?.length ? 'riskHint' : 'sendHint');
  $('pending-hint').lang = source.split('-')[0];
  $('pending-yes').textContent = `✓ ${hint(side, 'send')}`;
  $('pending-no').textContent = `↺ ${hint(side, 'sayAgain')}`;
  $('pending-edit-button').textContent = hint(side, 'edit');
  $('pending-hear').textContent = `🔊 ${hint(side, 'hearIt')}`;
  for (const id of ['pending-yes', 'pending-no', 'pending-edit-button', 'pending-hear']) $(id).lang = source.split('-')[0];
}

function hideCard() {
  $('pending').hidden = true;
}

function clearPending() {
  state.pending = null;
  hideCard();
}

// Read the transcript back to its speaker, then ask whether it is correct.
// The speaker sees their words on the card; Saathi stays silent (no read-back)
// and listens for a spoken "yes" while they look. Send plays the translation.
async function readBack() {
  const pending = state.pending;
  if (!pending) return;
  idleOrb();
  if (state.mode === 'tap') arm(pending.side, 'answer', 12_000);
}

// Optional spoken read-back, for speakers who cannot read the card.
async function hearPending() {
  const pending = state.pending;
  if (!pending) return;
  clearTimeout(armTimer);
  state.armed = null;
  await say('check', pending.language, `${pending.text.replace(/[.।?!]*$/, '')}. `);
  if (state.pending === pending && state.mode === 'tap') arm(pending.side, 'answer', 12_000);
}

async function deliver() {
  const pending = state.pending;
  if (!pending) return;
  clearTimeout(armTimer);
  if (state.armed?.purpose === 'answer') state.armed = null;
  setOrb('thinking', 'Translating…');
  try {
    const translated = await pending.translation;
    if (pending.gen !== state.gen || state.pending !== pending) return;
    if (pending.side === 'a' && !pending.reviewed && byBackupModel(translated)) {
      idleOrb();
      return verifyAndSend(pending.side, pending.text, { keep: true });
    }
    clearPending();
    const english = pending.target === 'en-IN' ? translated : pending.language === 'en-IN' ? pending.text : '';
    const flags = pending.side === 'b' ? redFlags(english) : [];
    addLog({ side: pending.side, language: pending.language, text: pending.text, targetLanguage: pending.target, translation: translated, typed: pending.typed, verified: pending.verified, flags });
    state.turn = other(pending.side);
    renderTalk();
    if (state.inflight?.side === pending.side) state.inflight.entry = state.log[state.log.length - 1];
    renderTalk();
    motion.handover(pending.side, other(pending.side));
    if (pending.language === pending.target) flash(`${personName(other(pending.side))} understood directly: same language`);
    else await speakTranslation(translated, pending.target, other(pending.side));
  } catch (error) {
    // Keep the card so Send can be tapped again once the network is back.
    showError(error.message);
    idleOrb();
    renderTalk();
    return;
  }
  if (pending.gen !== state.gen) return; // "Wrong" was tapped while it played
  state.inflight = null;
  renderTalk();
  if (state.queue.length) return nextQueued();
  if (!state.armed && !state.speaking) openTurn(other(pending.side));
}

async function rejectPending() {
  const pending = state.pending;
  if (!pending) return;
  clearTimeout(armTimer);
  state.armed = state.mode === 'auto' ? state.armed : null;
  clearPending();
  await say('redo', pending.language);
  if (state.mode === 'tap') openTurn(pending.side);
  else nextQueued();
}

// The last message came out wrong: tell the listener to ignore it and let the
// speaker say it again.
async function markWrong(entry, item) {
  if (state.phase !== 'live') return;
  notesMarkedWrong(entry);
  // Cancel everything in flight (a translation still playing, the other
  // side's words being transcribed) so nothing else gets through.
  state.gen += 1;
  state.stopped = true; // nothing reopens the mic until a card is tapped
  state.pieces = [];
  state.queue = [];
  state.inflight = null;
  entry.markedWrong = true;
  // Take the line off the screen; the saved transcript keeps it, marked wrong.
  item.remove();
  state.latest = null;
  $('safety-chips').replaceChildren();
  renderTalk();
  $('history-summary').textContent = `Conversation (${state.log.filter((e) => e.side && !e.markedWrong).length})`;
  stopSpeaking();
  clearTimeout(armTimer);
  state.armed = null;
  liveStream?.close();
  liveStream = null;
  listener?.mute(true);
  if (state.pending) clearPending();
  state.turn = entry.side;
  renderTalk();
  const gen = state.gen;
  await say('ignore', entry.targetLanguage);
  if (gen !== state.gen || state.phase !== 'live') return;
  // Stay stopped until someone taps a card.
  stopListening();
}

function nextQueued() {
  const next = state.queue.shift();
  if (!next || state.phase !== 'live') return;
  setPending(next.side, next.text);
  readBack().catch((error) => showError(error.message));
}

// ---- Typing instead of speaking ------------------------------------------------

function openComposer(side) {
  if (state.phase !== 'live') return;
  if (state.pending && state.pending.side !== side) {
    flash(`Please confirm the ${personName(state.pending.side).toLowerCase()}’s sentence first.`);
    return;
  }
  stopSpeaking();
  clearTimeout(armTimer);
  if (state.armed?.side) disarm();
  const lang = state[side].language.split('-')[0];
  state.composerSide = side;
  $('composer').hidden = false;
  $('composer').dataset.side = side;
  $('composer-label').textContent = `⌨️ ${personName(side)} · ${LANGS[state[side].language].native}`;
  $('composer-text').lang = lang;
  $('composer-text').placeholder = hint(side, 'typeHere');
  $('composer-send-text').textContent = hint(side, 'send');
  $('composer-send-text').lang = lang;
  $('composer-text').value = '';
  $('composer-text').focus();
}

function closeComposer() {
  state.composerSide = null;
  $('composer').hidden = true;
}

// Typed messages are deliberate, so they go straight to the other person.
async function sendTyped() {
  const side = state.composerSide;
  const text = $('composer-text').value.trim();
  if (!side || !text || state.phase !== 'live') return;
  closeComposer();
  if (state.pending?.side === side) clearPending();
  setPending(side, text, true, null, false);
  await deliver();
}

// ---- Controls --------------------------------------------------------------

// Pause: the microphone stays off until someone taps their side (or Resume).
// For a phone call, writing notes, or talking to someone else in the room.
function setPaused(paused, reopen = true) {
  if (state.phase !== 'live') return;
  if (!paused && dictation) return; // ▶ waits until the prescription dictation is done
  state.paused = paused;
  if (paused) {
    clearTimeout(armTimer);
    if (state.armed?.purpose === 'turn') {
      // Keep what they said so far; it joins what they say after ▶.
      const side = state.armed.side;
      if (listener?.speaking) {
        state.pausing = true;
        try { listener.flush(); } finally { state.pausing = false; }
      }
      state.held = state.pieces.length ? { side, pieces: state.pieces } : null;
      state.pieces = [];
      state.grace = null;
      state.armed = null;
    } else if (state.armed?.purpose === 'discard') {
      state.gen += 1; // drop anything half-heard
      state.pieces = [];
      state.grace = null;
      state.armed = null;
      liveStream?.close();
      liveStream = null;
    }
    listener?.mute(true);
    flash('⏸ Listening paused');
    idleOrb();
    renderTalk();
  } else {
    flash('');
    renderTalk();
    if (reopen && !state.pending && !state.speaking) openTurn(state.turn || 'a');
  }
}

function talkTapped(side) {
  showError('');
  if (state.phase === 'ended' || state.phase === 'idle') return;
  if (state.paused) setPaused(false, false); // tapping a side resumes and gives it the turn
  state.stopped = false;
  // Tapping your own glowing button while talking finishes the turn.
  if (state.armed?.side === side) {
    if (state.armed.purpose === 'turn') doneSide(side);
    else if (listener?.speaking) listener.flush();
    else disarm();
    return;
  }
  stopSpeaking();
  if (state.phase !== 'live') return;
  if (state.pending) {
    if (state.pending.side === side) arm(side, 'answer', 9000);
    else flash(`Please confirm ${personName(state.pending.side)}’s sentence first.`);
    return;
  }
  arm(side, 'turn', 10_000);
}

function setMode(auto) {
  state.mode = auto ? 'auto' : 'tap';
  if (auto && state.phase === 'live' && !state.armed) disarm();
  if (!auto && state.armed && !state.armed.side) disarm();
  renderTalk();
}

// ---- Prescription dictation (Notes panel) -----------------------------------
// Interpreting pauses while the doctor dictates; the patient hears nothing.
let dictation = null;

async function startDictation() {
  if (state.phase !== 'live' || !listener || dictation) return false;
  for (let i = 0; i < 60 && state.speaking; i++) await new Promise((r) => setTimeout(r, 150));
  const wasPaused = state.paused;
  if (!wasPaused) setPaused(true, false);
  dictation = { parts: [], wasPaused };
  flash('');
  setOrb('idle', 'Doctor is dictating · patient hears nothing');
  listener.mute(false);
  return true;
}

async function finishDictation(cancel = false) {
  if (!dictation) return '';
  if (!cancel && listener?.speaking) listener.flush();
  const job = dictation;
  dictation = null;
  listener?.mute(true);
  let text = cancel ? '' : (await Promise.all(job.parts)).filter(Boolean).join(' ');
  if (!job.wasPaused) setPaused(false); else idleOrb();
  if (text && state.a.language !== 'en-IN') text = await translate(text, state.a.language, 'en-IN').catch(() => text);
  return text;
}

function toEnglish(text) {
  if (!text || state.a?.language === 'en-IN' || !state.a) return Promise.resolve(text);
  return translate(text, state.a.language, 'en-IN').catch(() => text);
}

// If the microphone is switched off mid-visit, show the fix-it help and reconnect.
function watchMic() {
  const track = listener?.stream?.getAudioTracks?.()[0];
  if (!track) return;
  track.addEventListener('ended', async () => {
    if (!listener || state.phase === 'ended' || state.phase === 'idle') return;
    const ok = await micLost();
    if (!ok || !listener) { showError('The microphone is off. Allow it and tap Try again to continue.'); return; }
    showError('');
    const muted = listener.muted;
    listener.stop();
    try {
      await listener.start();
      listener.mute(muted);
      watchMic();
    } catch (error) {
      showError(error.message || 'CareBridge could not open the microphone.');
    }
  }, { once: true });
}

let starting = false;
let micLevel = 0;

async function startAgent() {
  if (starting) return;
  starting = true;
  try { await startAgentInner(); } finally { starting = false; }
}

async function startAgentInner() {
  showError('');
  $('agent-readiness').textContent = '';
  const unlocked = enableSound();
  // Made inside the tap, so browsers let the microphone audio run.
  let context = null;
  try { context = new AudioContext(); } catch { /* listener makes its own */ }
  if (!(await preflight())) {
    context?.close().catch(() => {});
    $('agent-readiness').textContent = 'Saathi needs the microphone. Tap Start Saathi when you are ready.';
    return;
  }
  listener = new LiveListener({
    silenceMs: 1800,
    pauseMs, // smart end of speech; tap the button to finish sooner
    onUtterance,
    onSpeechStart,
    onFrame: (frame) => { if (liveStream && state.armed?.purpose === 'turn') liveStream.push(frame); },
    onLevel: (rms) => {
      micLevel = Math.min(1, rms * 18);
      const level = micLevel.toFixed(3);
      $('orb').style.setProperty('--level', level);
      $('orb-stage').style.setProperty('--level', level);
      document.querySelectorAll('.talk.listening').forEach((box) => box.style.setProperty('--level', level));
      pushWave(rms);
    },
  });
  try {
    await listener.start(context);
  } catch (error) {
    $('agent-readiness').textContent = error.message || 'CareBridge could not open the microphone.';
    listener = null;
    return;
  }
  watchMic();
  listener.mute(true);
  await unlocked;
  await launch();
  $('agent-start').hidden = true;
  $('voice-switch').hidden = true;
  $('agent-live').hidden = false;
  enterLive();
  $('end-agent').hidden = false;

  state.a = { language: doctorLanguage() };
  if (resumeSnapshot) {
    const saved = resumeSnapshot;
    resumeSnapshot = null;
    try { await resumeVisit(saved); } catch (error) { showError(error.message); }
    return;
  }
  try {
    await openSetup();
  } catch (error) {
    showError(error.message);
  }
}

// ---- Language and consent ---------------------------------------------------

function doctorLanguage() {
  const saved = localStorage.getItem('carebridge-doctor-language');
  return LANGS[saved] ? saved : 'en-IN';
}

function ackNeeded() {
  return !localStorage.getItem('carebridge-doctor-ack');
}

function renderSetup() {
  const blocked = ackNeeded();
  $('ack').hidden = !blocked;
  $('tiles').classList.toggle('blocked', blocked);
  for (const tile of $('tiles').children) {
    const same = tile.dataset.language === state.a?.language;
    tile.disabled = blocked || same;
    tile.classList.toggle('same', same);
    tile.title = same ? 'Same language as the doctor' : '';
  }
  $('detect').disabled = blocked;
}

async function openSetup() {
  state.phase = 'setup';
  state.b = null;
  state.consent = null;
  $('setup').hidden = false;
  $('consent').hidden = true;
  $('doctor-language').value = state.a.language;
  prepareLanguage(state.a.language);
  renderSetup();
  idleOrb();
  // Fetch the notice in every other language now, so a tap shows it at once;
  // two at a time, so the server is never flooded.
  const codes = Object.keys(LANGS).filter((code) => code !== state.a.language);
  const next = () => { const code = codes.shift(); if (code) line('notice', code).catch(() => {}).finally(next); };
  next(); next();
  // No spoken intro: the doctor knows the app, so the tiles are ready at once.
  motion.tilesIn();
  // Voice first: listen for the patient's language right away (tiles still work).
  state.detectTries = 0;
  if (!ackNeeded()) setTimeout(() => startDetect(true), 600);
  else flash('Ask the patient to tap their language.');
}

function startDetect(auto = false) {
  if (state.phase !== 'setup' || ackNeeded()) return;
  if (!auto) state.detectTries = 0;
  stopSpeaking();
  flash('Patient: say hello in your language, or tap it below.');
  arm('b', 'detect', auto ? 20_000 : 10_000);
}

async function handleDetect(blob) {
  if (state.phase !== 'setup') return;
  const result = await transcribe(blob);
  const text = result.text?.trim();
  const language = text ? resolveLanguage(result.language, text) : null;
  if ((!language || language === state.a.language) && (state.detectTries = (state.detectTries || 0) + 1) < 3) {
    // Probably the doctor talking, or noise: keep listening for the patient.
    flash(language ? 'That was the doctor’s language. Patient: say hello in your language, or tap it.' : 'Patient: say hello in your language, or tap it below.');
    arm('b', 'detect', 20_000);
    return;
  }
  if (!language || language === state.a.language) {
    flash(language ? `That sounded like ${LANGS[language].name}, the doctor’s language. Please tap the patient’s language.` : 'I could not tell the language. Please tap the patient’s language.');
    return;
  }
  addLog({ text: `Saathi detected the patient’s language from speech: ${LANGS[language].name}.` });
  await chooseLanguage(language);
}

async function chooseLanguage(code) {
  if (!['setup', 'consent'].includes(state.phase) || ackNeeded() || code === state.a.language) return;
  stopSpeaking();
  clearTimeout(armTimer);
  state.armed = null;
  listener?.mute(true);
  state.phase = 'consent';
  state.b = { language: code };
  prepareLanguage(code);
  $('setup').hidden = true;
  $('consent').hidden = false;
  motion.consentIn();
  $('caregiver').checked = false;
  const lang = code.split('-')[0];
  $('agent-caption').textContent = '';
  $('consent-language').textContent = `${LANGS[code].native} · ${LANGS[code].name}`;
  $('consent-english').textContent = code === 'en-IN' ? '' : `For the doctor, in English: “${LINES.notice}”`;
  for (const id of ['consent-text', 'consent-yes-text', 'consent-no-text', 'caregiver-text']) $(id).lang = lang;
  $('consent-text').textContent = '…';
  $('consent').setAttribute('aria-busy', 'true');
  setOrb('thinking', 'Preparing…');
  const [notice, yes, no, caregiver] = await Promise.all(['notice', 'consentYes', 'consentNo', 'caregiver'].map((key) => line(key, code)));
  if (state.phase !== 'consent' || state.b?.language !== code) return;
  $('consent-text').textContent = notice;
  $('consent-yes-text').textContent = yes;
  $('consent-no-text').textContent = no;
  $('caregiver-text').textContent = code === 'en-IN' ? caregiver : `${caregiver} · ${LINES.caregiver}`;
  $('consent').removeAttribute('aria-busy');
  await playNotice();
}

async function playNotice() {
  if (state.phase !== 'consent') return;
  const code = state.b.language;
  // If the patient taps Yes before the audio arrives, never play it late
  // (it would talk over the doctor and mute the microphone).
  const wanted = () => state.phase === 'consent' && state.b?.language === code;
  await playText(await line('notice', code), code, wanted);
  if (state.phase === 'consent' && state.b?.language === code) arm('b', 'answer', 12_000);
}

function backToTiles() {
  if (state.phase !== 'consent') return;
  stopSpeaking();
  clearTimeout(armTimer);
  state.armed = null;
  state.phase = 'setup';
  state.b = null;
  listener?.mute(true);
  $('consent').hidden = true;
  $('setup').hidden = false;
  renderSetup();
  idleOrb();
}

async function consentGiven(method) {
  if (state.phase !== 'consent') return;
  stopSpeaking();
  clearTimeout(armTimer);
  state.armed = null;
  const now = new Date();
  state.consent = {
    time: now.toISOString(),
    patientLanguage: state.b.language,
    doctorLanguage: state.a.language,
    method, // tap | voice
    byCaregiver: $('caregiver').checked,
    notice: CONSENT_VERSION,
    doctorAcknowledged: localStorage.getItem('carebridge-doctor-ack'),
  };
  const who = state.consent.byCaregiver ? 'A family member, for the patient,' : 'The patient';
  addLog({ text: `Doctor / care team acknowledgement on this device: ${new Date(state.consent.doctorAcknowledged).toLocaleDateString()}.` });
  addLog({ text: `Consent: ${who} agreed in ${LANGS[state.b.language].name} by ${method === 'tap' ? 'tapping Yes' : 'saying yes'} at ${now.toLocaleTimeString()}. ${CONSENT_VERSION}.` });
  $('consent').hidden = true;
  await startLive();
}

async function consentDeclined() {
  if (state.phase !== 'consent') return;
  stopSpeaking();
  clearTimeout(armTimer);
  state.armed = null;
  addLog({ text: `The patient said no at ${new Date().toLocaleTimeString()}. Interpreting did not start.` });
  $('consent').hidden = true;
  await say('declined', state.b.language);
  endConversation();
}

let sessionTimer = null;
function startSessionPill() {
  const started = state.startedAt || Date.now();
  $('session-langs').textContent = `${LANGS[state.a.language].native} ⇄ ${LANGS[state.b.language].native}`;
  $('session-pill').hidden = false;
  clearInterval(sessionTimer);
  sessionTimer = setInterval(() => {
    if (state.phase !== 'live') return clearInterval(sessionTimer);
    const s = Math.floor((Date.now() - started) / 1000);
    $('session-time').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }, 1000);
}

async function startLive({ resumed = null } = {}) {
  state.phase = 'live';
  state.startedAt = resumed || Date.now();
  clearInterval(state.saveTimer);
  state.saveTimer = setInterval(saveLive, 5000);
  saveLive();
  keepAwake(true);
  showNotesPill(true);
  startSessionPill();
  document.body.classList.add('in-session');
  window.__lenis?.destroy();
  window.__lenis = null;
  motion.entrance();
  motion.startVoiceLoop();
  state.turn = 'a';
  $('talk-pad').hidden = false;
  renderTalk();
  if (state.mode === 'auto') {
    await say('readyAuto', state.b.language);
    await say('readyAuto', state.a.language);
    if (!state.armed) disarm();
    return;
  }
  if (resumed) {
    flash('Visit resumed. Doctor, go ahead.');
    openTurn('a');
    return;
  }
  await say('readyPatient', state.b.language);
  flash('Doctor, go ahead and speak.');
  openTurn('a');
}

function endConversation() {
  document.body.classList.remove('in-session');
  if (state.phase === 'ended') return;
  if (state.phase === 'live') addLog({ text: `Stopped at ${new Date().toLocaleTimeString()}. Interpreting ended and nothing more was sent.` });
  state.phase = 'ended';
  clearInterval(state.saveTimer);
  clearLive();
  keepAwake(false);
  showNotesPill(false);
  stopSpeaking();
  clearTimeout(armTimer);
  listener?.stop();
  closeComposer();
  $('agent-live').hidden = true;
  $('setup').hidden = true;
  $('consent').hidden = true;
  $('end-agent').hidden = true;
  $('agent-end').hidden = false;
  $('agent-final-log').replaceChildren(...[...$('agent-log').children].reverse().map((item) => item.cloneNode(true)));
  renderSummary();
  // Save the visit on this device and open its page; the AI summary is written there.
  const id = storeVisit();
  if (id) location.assign(`visit.html#id=${id}`);
}

// ---- Crash-safe visit ------------------------------------------------------
// The visit in progress is kept in this tab's session storage as it goes, so a
// reload or a browser crash reopens it where it was (conversation and notes).
const LIVE_KEY = 'carebridge-live-visit';
let resumeSnapshot = null;
function saveLive() {
  if (state.phase !== 'live' || !state.b) return;
  try {
    sessionStorage.setItem(LIVE_KEY, JSON.stringify({
      v: 1, savedAt: Date.now(), startedAt: state.startedAt, a: state.a.language, b: state.b.language,
      voice: state.voice, consent: state.consent,
      log: state.log.map((e) => ({ side: e.side, text: e.text, translation: e.translation, language: e.language, targetLanguage: e.targetLanguage, typed: e.typed, verified: e.verified, flags: e.flags, markedWrong: e.markedWrong, at: e.at })),
      notes: notesSnapshot(),
    }));
  } catch { /* storage full or blocked: the visit simply is not resumable */ }
}
function clearLive() { try { sessionStorage.removeItem(LIVE_KEY); } catch { /* ignore */ } }
function savedLive() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(LIVE_KEY) || 'null');
    if (!saved || saved.v !== 1 || Date.now() - saved.savedAt > 2 * 3600_000 || !LANGS[saved.b]) return null;
    return saved;
  } catch { return null; }
}
function offerResume() {
  const saved = savedLive();
  if (!saved) return;
  const card = document.createElement('div');
  card.className = 'resume-card';
  card.setAttribute('role', 'region');
  card.setAttribute('aria-label', 'Visit in progress');
  const lines = saved.log.filter((e) => e.side).length;
  const minutes = Math.round((Date.now() - saved.savedAt) / 60000);
  const ago = minutes < 1 ? 'just now' : `${minutes} min ago`;
  card.innerHTML = `<p><b>A visit was in progress</b><span>${LANGS[saved.a].name} ⇄ ${LANGS[saved.b].name} · ${lines} line${lines === 1 ? '' : 's'} · ${ago}</span></p>
    <div><button type="button" class="button" id="resume-visit">↻ Resume visit</button><button type="button" class="link-button" id="discard-visit">Start new</button></div>`;
  $('start-saathi').closest('.hero-fade').before(card);
  $('resume-visit').addEventListener('click', () => { resumeSnapshot = saved; card.remove(); startAgent(); });
  $('discard-visit').addEventListener('click', () => { clearLive(); card.remove(); });
}
async function resumeVisit(saved) {
  state.a = { language: saved.a };
  state.b = { language: saved.b };
  state.consent = saved.consent;
  if (saved.voice) setVoice(saved.voice);
  for (const entry of saved.log) addLog(entry, { restoring: true });
  restoreNotes(saved.notes);
  document.querySelectorAll('.talk-language').forEach((select) => { const side = select.dataset.side; if (state[side]) select.value = state[side].language; });
  prepareLanguage(saved.b);
  addLog({ text: `Visit resumed at ${new Date().toLocaleTimeString()} after the page was reloaded.` });
  hood('fallback', 'Page reloaded mid-visit → visit restored (conversation and notes)', { tone: 'warn' });
  await startLive({ resumed: saved.startedAt });
}

// A small status dot in the corner of the start screen: quiet when all is
// well, a clear note only when something needs attention. Details: /status.html.
async function showStatusLine() {
  const dot = document.createElement('a');
  dot.className = 'status-dot';
  dot.href = 'status.html';
  dot.textContent = 'Checking…';
  document.body.append(dot);
  try {
    const t = performance.now();
    const status = await fetch('/api/status', { cache: 'no-store' }).then((r) => r.json());
    const rtt = performance.now() - t;
    const azureOk = status.azure.translate.ok && status.azure.speech.ok;
    const azureSet = status.azure.translate.error !== 'not_configured';
    const problems = [
      !status.sarvam.ok && (azureOk ? 'Sarvam down, backup in use' : 'Voice service down'),
      status.sarvam.ok && azureSet && !azureOk && 'Backup unavailable',
      (!navigator.onLine || rtt > 2500) && 'Slow network',
    ].filter(Boolean);
    dot.classList.add(problems.length ? (status.sarvam.ok || azureOk ? 'warn' : 'bad') : 'ok');
    dot.textContent = problems.length ? problems.join(' · ') : 'All systems ready';
    dot.title = `Sarvam ${status.sarvam.ok ? '✓' : '✕'} · Azure backup ${azureOk ? '✓' : azureSet ? '✕' : 'not set up'} · Network ${Math.round(rtt)} ms. Tap for details.`;
  } catch {
    dot.classList.add('warn');
    dot.textContent = 'Status unknown';
  }
}

function storeVisit() {
  const spoken = state.log.filter((e) => e.side);
  if (!spoken.length || !state.b) return null;
  const written = getNotes();
  const visit = {
    id: newVisitId(),
    createdAt: Date.now(),
    doctorLanguage: state.a.language,
    patientLanguage: state.b.language,
    durationMs: state.startedAt ? Date.now() - state.startedAt : null,
    log: state.log.map((e) => (e.side
      ? { side: e.side, text: e.text, translation: e.translation, language: e.language, targetLanguage: e.targetLanguage,
        typed: Boolean(e.typed), markedWrong: Boolean(e.markedWrong), flags: e.flags || [], at: e.at || null }
      : { text: e.text })),
    prescription: written.prescription.map(({ name, dose, slots, food, days }) => ({ name, dose, slots, food, days })),
    notes: written.text,
    safety: checkPrescription(written.prescription, visitEnglish()),
    consent: state.consent ? { time: state.consent.time, byCaregiver: state.consent.byCaregiver, method: state.consent.method } : null,
    summary: null,
  };
  return saveVisit(visit) ? visit.id : null;
}

// End-of-conversation summary: safety notes and checked doses first, then
// the full conversation.
function renderSummary() {
  const spoken = state.log.filter((e) => e.side && !e.markedWrong);
  const notes = spoken.flatMap((e) => (e.flags || []).map((flag) => `⚠ ${flag} (${personName(e.side).toLowerCase()} said: “${e.translation}”)`));
  const doses = spoken.filter((e) => e.verified).map((e) => `✓ ${e.text} → ${e.translation}`);
  const wrong = state.log.filter((e) => e.side && e.markedWrong).length;
  const section = (title, items, cls) => {
    if (!items.length) return null;
    const box = document.createElement('section');
    box.className = `summary-block ${cls}`;
    const h = document.createElement('h2');
    h.textContent = title;
    const list = document.createElement('ul');
    list.append(...items.map((text) => { const li = document.createElement('li'); li.textContent = text; return li; }));
    box.append(h, list);
    return box;
  };
  const stats = document.createElement('p');
  stats.className = 'summary-stats';
  stats.innerHTML = `<b class="count">${spoken.length}</b> `;
  stats.append(`${spoken.length === 1 ? 'message' : 'messages'} interpreted${state.b ? ` · ${LANGS[state.a.language].name} ↔ ${LANGS[state.b.language].name}` : ''}${wrong ? ` · ${wrong} marked wrong and repeated` : ''}`);
  const written = getNotes();
  $('agent-summary').replaceChildren(stats, ...[
    section('💊 Prescription', written.prescription.map((r) => `${r.name}${r.summary ? ` · ${r.summary}` : ''}`), 'rx'),
    section('Safety notes for the doctor', notes, 'alert'),
    section('Medicines and doses (checked by back-translation)', doses, 'ok'),
    section('✍️ Doctor’s notes', written.text ? written.text.split(/\n+/).filter(Boolean) : [], 'notes'),
  ].filter(Boolean));
  motion.summaryIn();
}

function transcriptText() {
  const lines = [`CareBridge interpreter transcript (${new Date().toLocaleString()})`, ''];
  const consent = state.consent;
  if (consent) {
    lines.push('Consent record',
      `  Time: ${consent.time}`,
      `  Patient language: ${LANGS[consent.patientLanguage].name}; doctor language: ${LANGS[consent.doctorLanguage].name}`,
      `  Agreed by: ${consent.byCaregiver ? 'family member or caregiver, for the patient' : 'patient'}, by ${consent.method === 'tap' ? 'tapping Yes' : 'saying yes'}`,
      `  Notice shown and spoken: ${consent.notice}: "${LINES.notice}"`,
      `  Doctor / care team acknowledgement on this device: ${consent.doctorAcknowledged}`, '');
  }
  for (const entry of state.log) {
    if (!entry.side) lines.push(`- ${entry.text}`);
    else lines.push(`${personName(entry.side)} (${LANGS[entry.language].name}${entry.typed ? ', typed' : ''}${entry.markedWrong ? ', MARKED WRONG' : ''}): ${entry.text}`, `  -> ${LANGS[entry.targetLanguage].name}: ${entry.translation}`);
    if (entry.verified) lines.push(`  Dose verified by back-translation${entry.verified === true ? '' : `: ${entry.verified}`}`);
    if (entry.flags?.length) lines.push(`  Safety notes: ${entry.flags.join('; ')}`);
  }
  const written = getNotes();
  if (written.prescription.length) {
    lines.push('', 'Prescription');
    written.prescription.forEach((r, i) => lines.push(`  ${i + 1}. ${r.name}${r.dose ? `, ${r.dose}` : ''}${r.slots.length ? `, ${r.slots.join(' + ')}` : ''}${r.food ? `, ${r.food} food` : ''}${r.days ? `, ${r.days} days` : ''}`));
  }
  if (written.text) lines.push('', 'Doctor’s notes', ...written.text.split('\n').map((l) => `  ${l}`));
  return lines.join('\n');
}

function setVoice(voice) {
  state.voice = voice === 'male' ? 'male' : 'female';
  localStorage.setItem('carebridge-voice', state.voice);
  $('voice-switch').dataset.voice = state.voice;
  for (const button of $('voice-switch').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.voice === state.voice));
  }
}

function saveEdit() {
  const text = $('pending-edit').value.trim();
  if (state.pending && text) setPending(state.pending.side, text);
}

async function init() {
  initLanding();
  initHood();
  initNotes({ medicines: MEDICINES, asciiDigits, safety: (rows) => checkPrescription(rows, visitEnglish()), startDictation, finishDictation, toEnglish,
    level: () => Math.max(micLevel, Math.min(1, outputLevel() * 4)), paused: () => state.paused && !dictation });
  const options = () => Object.keys(LANGS).map((code) => new Option(languageLabel(code), code));
  $('doctor-language').replaceChildren(...options());
  $('doctor-language').addEventListener('change', () => {
    localStorage.setItem('carebridge-doctor-language', $('doctor-language').value);
    if (state.a) state.a.language = $('doctor-language').value;
    renderSetup();
  });
  $('ack-box').addEventListener('change', () => {
    if ($('ack-box').checked) localStorage.setItem('carebridge-doctor-ack', new Date().toISOString());
    else localStorage.removeItem('carebridge-doctor-ack');
    renderSetup();
  });
  $('tiles').replaceChildren(...Object.keys(LANGS).map((code) => {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'tile';
    tile.dataset.language = code;
    tile.setAttribute('role', 'listitem');
    tile.setAttribute('aria-label', `${LANGS[code].name} (${LANGS[code].native})`);
    const native = document.createElement('span');
    native.className = 'tile-native';
    native.lang = code.split('-')[0];
    native.textContent = LANGS[code].native;
    const greeting = document.createElement('span');
    greeting.className = 'tile-greeting';
    greeting.lang = code.split('-')[0];
    greeting.textContent = LANGS[code].greeting;
    const english = document.createElement('span');
    english.className = 'tile-english';
    english.textContent = LANGS[code].name;
    tile.append(native, greeting, english);
    tile.addEventListener('click', () => chooseLanguage(code).catch((error) => showError(error.message)));
    return tile;
  }));
  $('detect').addEventListener('click', startDetect);
  $('consent-yes').addEventListener('click', () => consentGiven('tap'));
  $('consent-no').addEventListener('click', () => consentDeclined());
  $('consent-replay').addEventListener('click', () => { stopSpeaking(); playNotice().catch((error) => showError(error.message)); });
  $('consent-back').addEventListener('click', backToTiles);
  for (const select of document.querySelectorAll('.talk-language')) {
    select.replaceChildren(...options());
    select.addEventListener('change', () => {
      const side = select.dataset.side;
      if (!state[side]) return;
      state[side].language = select.value;
      prepareLanguage(select.value);
      renderTalk();
    });
  }
  renderTalk();
  setVoice(state.voice);

  let live = false;
  try {
    const config = await fetch('/api/config').then((response) => response.json());
    live = config.live && config.transcriptionProvider === 'sarvam' && config.speechProvider !== 'local';
  } catch { /* stays false */ }
  if (!live) {
    document.querySelectorAll('#start-saathi, #voice-switch button').forEach((button) => { button.disabled = true; });
    $('agent-readiness').textContent = `${AGENT_NAME} needs the cloud voice service. Add a Sarvam key on the server to use it.`;
    return;
  }

  $('start-saathi').addEventListener('click', () => startAgent());
  addEventListener('pagehide', saveLive);
  showStatusLine();
  initResilience({
    onError: (message) => hood('fallback', `Unexpected error caught: ${message.slice(0, 80)}`, { tone: 'warn' }),
    // "Continue": get the conversation moving again from where it was.
    onContinue: () => {
      showError('');
      if (state.phase !== 'live') return;
      if (state.inflight) endInflight();
      if (!state.pending && !state.speaking && !state.armed && !state.composerSide) openTurn(state.turn || 'a');
      else { idleOrb(); renderTalk(); }
    },
  });
  offerResume();
  let sampleBusy = false;
  for (const button of $('voice-switch').querySelectorAll('button')) {
    button.addEventListener('click', async () => {
      if (button.dataset.voice === state.voice) return;
      setVoice(button.dataset.voice);
      if (sampleBusy) return;
      sampleBusy = true;
      enableSound();
      try {
        await playSpeechAudio(await synthesize(INTRO.sample, 'en-IN'));
      } catch (error) {
        $('agent-readiness').textContent = error.message;
      } finally {
        sampleBusy = false;
      }
    });
  }
  document.querySelectorAll('.talk-button').forEach((button) => {
    button.addEventListener('click', () => talkTapped(button.dataset.side));
  });
  $('pending-yes').addEventListener('click', () => {
    if (!$('pending-edit').hidden) saveEdit();
    deliver();
  });
  $('pending-no').addEventListener('click', () => {
    rejectPending();
  });
  $('latest-again').addEventListener('click', () => playAgain().catch((error) => showError(error.message)));
  document.querySelectorAll('.dict-cancel').forEach((button) => button.addEventListener('click', (event) => {
    event.stopPropagation();
    cancelSide(button.dataset.side).catch((error) => showError(error.message));
  }));
  document.querySelectorAll('.dict-done').forEach((button) => button.addEventListener('click', (event) => {
    event.stopPropagation();
    doneSide(button.dataset.side);
  }));
  $('fix-ok').addEventListener('click', applyFix);
  $('fix-cancel').addEventListener('click', closeFix);
  $('fix-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); applyFix(); }
    if (event.key === 'Escape') closeFix();
  });
  $('pending-hear').addEventListener('click', () => hearPending().catch((error) => showError(error.message)));
  document.querySelectorAll('.type-chip').forEach((chip) => {
    chip.addEventListener('click', () => openComposer(chip.dataset.side));
  });
  $('composer').addEventListener('submit', (event) => {
    event.preventDefault();
    sendTyped().catch((error) => showError(error.message));
  });
  $('composer-text').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      $('composer').requestSubmit();
    }
  });
  $('composer-cancel').addEventListener('click', closeComposer);
  $('pending-edit-button').addEventListener('click', () => {
    if ($('pending-edit').hidden) {
      $('pending-edit').value = state.pending?.text || '';
      $('pending-edit').hidden = false;
      $('pending-text').hidden = true;
      $('pending-edit-button').textContent = '✓';
      $('pending-edit').focus();
    } else {
      saveEdit();
    }
  });
  $('end-agent').addEventListener('click', endConversation);
  $('orb-cancel').addEventListener('click', () => {
    if (state.latest) markWrong(state.latest.entry, state.latest.item).catch((error) => showError(error.message));
  });
  document.querySelectorAll('.dict-pause').forEach((button) => button.addEventListener('click', (event) => {
    event.stopPropagation();
    if (state.paused) {
      setPaused(false, false);
      openTurn(button.dataset.side);
    } else {
      setPaused(true);
    }
  }));
  document.querySelectorAll('.again-chip').forEach((button) => button.addEventListener('click', () => playAgain().catch((error) => showError(error.message))));
  $('agent-download').addEventListener('click', () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([transcriptText()], { type: 'text/plain' }));
    link.download = 'carebridge-transcript.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
}

init();
