// CareBridge interpreter agent ("Saathi").
// Flow: pick a voice -> Saathi introduces itself in English -> each person
// taps their button and says hello and their name (language detected from
// speech) -> Saathi greets each person by name in their own language and asks
// for consent -> tap-to-talk interpreting. Every turn is read back to its
// speaker and confirmed before the translation is spoken to the other person.
// A hands-free switch replaces taps with always-on listening. Nothing is stored.

import { LiveListener } from './live-listener.js';
import { enableSound, playSpeechAudio } from './spoken-audio.js';

const AGENT_NAME = 'Saathi';

const LANGS = {
  'en-IN': { name: 'English', native: 'English', script: 'latin' },
  'hi-IN': { name: 'Hindi', native: 'हिन्दी', script: 'deva' },
  'bn-IN': { name: 'Bengali', native: 'বাংলা', script: 'beng' },
  'gu-IN': { name: 'Gujarati', native: 'ગુજરાતી', script: 'gujr' },
  'kn-IN': { name: 'Kannada', native: 'ಕನ್ನಡ', script: 'knda' },
  'ml-IN': { name: 'Malayalam', native: 'മലയാളം', script: 'mlym' },
  'mr-IN': { name: 'Marathi', native: 'मराठी', script: 'deva' },
  'od-IN': { name: 'Odia', native: 'ଓଡ଼ିଆ', script: 'orya' },
  'pa-IN': { name: 'Punjabi', native: 'ਪੰਜਾਬੀ', script: 'guru' },
  'ta-IN': { name: 'Tamil', native: 'தமிழ்', script: 'taml' },
  'te-IN': { name: 'Telugu', native: 'తెలుగు', script: 'telu' },
};

const SCRIPT_RANGES = [
  ['deva', 0x0900, 0x097f], ['beng', 0x0980, 0x09ff], ['guru', 0x0a00, 0x0a7f],
  ['gujr', 0x0a80, 0x0aff], ['orya', 0x0b00, 0x0b7f], ['taml', 0x0b80, 0x0bff],
  ['telu', 0x0c00, 0x0c7f], ['knda', 0x0c80, 0x0cff], ['mlym', 0x0d00, 0x0d7f],
];

// English-only lines (spoken before anyone's language is known).
const INTRO = {
  tap: `Hi, I'm ${AGENT_NAME}, your interpreter in the room. I'll help you both understand each other. Please each tap your button, and say hello and your name in your own language.`,
  auto: `Hi, I'm ${AGENT_NAME}, your interpreter in the room. I'll help you both understand each other. Please each say hello and your name in your own language, one after the other.`,
  sample: `Hi, I'm ${AGENT_NAME}, your interpreter in the room.`,
  unclear: 'Sorry, I did not catch that. Please say hello and your name again.',
};

// The agent's lines, translated on demand into each person's language. They
// avoid the agent's name (Sarvam renders "Saathi" in Tamil as a word meaning
// "caste") and gendered nouns.
const LINES = {
  consent: 'Nice to meet you. I am an AI interpreter. I will translate between you both. Nothing is recorded or stored. Is that okay? Please say yes or no.',
  consentRetry: 'Sorry, please say yes or no. Is it okay to use the interpreter?',
  declined: 'Okay. I will not interpret this conversation. Thank you.',
  readyTap: 'Thank you. Tap your button whenever you want to speak.',
  readyAuto: 'Thank you. You can start speaking now.',
  check: 'Is this correct? Please say yes or no.',
  redo: 'Sorry about that. Please say it again.',
  unclear: 'Sorry, I did not catch that. Please say it again.',
  tapToSpeak: 'Tap to speak',
  yourTurn: 'Your turn. Tap to speak',
  listening: 'Listening…',
  sayYesNo: 'Say yes or no',
};
const HINT_KEYS = ['tapToSpeak', 'yourTurn', 'listening', 'sayYesNo'];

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

const NAME_STOP = new Set(['a', 'an', 'the', 'fine', 'good', 'here', 'from', 'patient', 'ok', 'okay', 'very', 'not',
  'also', 'going', 'feeling', 'having', 'your', 'his', 'her', 'their', 'sick', 'well', 'happy', 'glad', 'speaking']);

const $ = (id) => document.getElementById(id);
const state = {
  voice: localStorage.getItem('carebridge-voice') === 'male' ? 'male' : 'female',
  mode: 'tap', // tap | auto (hands-free)
  phase: 'idle', // idle | hello | consent | live | ended
  a: null, // { language, name, consented }
  b: null,
  consentSide: null,
  armed: null, // { side, purpose: hello | answer | turn | auto }
  turn: null, // side whose turn it is, for the "Your turn" highlight
  pending: null,
  queue: [],
  processing: Promise.resolve(),
  log: [],
  speaking: false,
};
const lineCache = new Map();
const audioCache = new Map();
const hintText = new Map();
let listener;
let speakingNow = null;
let armTimer = null;

class ApiError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

async function api(path, body, isForm = false) {
  const response = await fetch(path, {
    method: 'POST',
    headers: isForm ? {} : { 'Content-Type': 'application/json' },
    body: isForm ? body : JSON.stringify(body),
  });
  let value = {};
  try { value = await response.json(); } catch { /* handled below */ }
  if (!response.ok) throw new ApiError(value.error || 'The voice service is unavailable. Try again.', value.code);
  return value;
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function translate(text, source, target) {
  if (source === target) return Promise.resolve(text);
  return api('/api/translate', { text, source, target }).then((value) => value.text);
}

function line(key, language) {
  if (language === 'en-IN') return Promise.resolve(LINES[key]);
  const cacheKey = `${language}|${key}`;
  if (!lineCache.has(cacheKey)) {
    const promise = translate(LINES[key], 'en-IN', language);
    promise.catch(() => lineCache.delete(cacheKey));
    lineCache.set(cacheKey, promise);
  }
  return lineCache.get(cacheKey);
}

function synthesize(text, language) {
  const cacheKey = `${state.voice}|${language}|${text}`;
  if (!audioCache.has(cacheKey)) {
    const promise = api('/api/speak', { text, language, voice: state.voice, pace: 1 })
      .then((value) => base64ToBytes(value.audio));
    promise.catch(() => audioCache.delete(cacheKey));
    audioCache.set(cacheKey, promise);
  }
  return audioCache.get(cacheKey);
}

// Warm up the agent's lines in a language so later prompts play instantly.
function prepareLanguage(language) {
  for (const key of ['consent', 'consentRetry', 'readyTap', 'readyAuto', 'check', 'redo', 'unclear']) {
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

// ---- Screen ---------------------------------------------------------------

function setOrb(mode, status) {
  $('orb').dataset.state = mode;
  if (status) $('agent-state').textContent = status;
}

function idleOrb() {
  if (state.phase === 'ended' || state.speaking) return;
  if (state.armed) setOrb('listening', 'Listening…');
  else setOrb('idle', state.phase === 'hello' ? 'Waiting for hello' : 'Ready');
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
    const armedHere = Boolean(state.armed && state.armed.side === side && state.armed.purpose !== 'auto');
    box.querySelector('.talk-who').textContent = info?.name || (side === 'a' ? 'Person 1' : 'Person 2');
    let text;
    if (armedHere) text = state.armed.purpose === 'answer' ? hint(side, 'sayYesNo') : hint(side, 'listening');
    else if (state.phase === 'hello') text = info ? `${languageLabel(info.language)} ✓` : 'Tap and say hello';
    else if (state.phase === 'consent') text = info?.consented ? '✓' : state.consentSide === side ? hint(side, 'sayYesNo') : '';
    else if (state.turn === side) text = hint(side, 'yourTurn');
    else text = hint(side, 'tapToSpeak');
    const hintElement = box.querySelector('.talk-hint');
    hintElement.textContent = text;
    hintElement.lang = info ? info.language.split('-')[0] : 'en';
    box.classList.toggle('listening', armedHere);
    box.classList.toggle('your-turn', !armedHere && (state.turn === side
      || (state.phase === 'hello' && state.mode === 'tap' && !info)
      || (state.phase === 'consent' && state.consentSide === side)));
    box.classList.toggle('done', Boolean(info?.consented));
    box.querySelector('.talk-button').disabled = state.phase === 'ended' || (state.mode === 'auto' && state.phase === 'live');
    const select = box.querySelector('.talk-language');
    select.hidden = !info;
    if (info) select.value = info.language;
  }
}

function personName(side) {
  const info = state[side];
  return info?.name || (info ? `${LANGS[info.language].name} speaker` : side === 'a' ? 'Person 1' : 'Person 2');
}

function addLog(entry) {
  state.log.push(entry);
  const item = document.createElement('li');
  item.className = entry.side ? `side-${entry.side}` : 'system';
  if (entry.side) {
    const who = document.createElement('p');
    who.className = 'who';
    who.textContent = [state[entry.side]?.name, LANGS[entry.language].name].filter(Boolean).join(' · ');
    const said = document.createElement('p');
    said.className = 'said';
    said.lang = entry.language.split('-')[0];
    said.textContent = entry.text;
    const heard = document.createElement('p');
    heard.className = 'heard';
    heard.lang = entry.targetLanguage.split('-')[0];
    heard.textContent = entry.translation;
    item.append(who, said, heard);
  } else {
    item.textContent = entry.text;
  }
  $('agent-log').prepend(item);
}

// ---- Speaking -------------------------------------------------------------

async function playText(text, language) {
  const bytes = await synthesize(text, language);
  state.speaking = true;
  listener?.mute(true);
  setOrb('speaking', `${AGENT_NAME} is speaking`);
  const controller = new AbortController();
  speakingNow = controller;
  try {
    await playSpeechAudio(bytes, { signal: controller.signal });
  } catch (error) {
    if (error?.name !== 'AbortError') throw error;
  } finally {
    if (speakingNow === controller) speakingNow = null;
    // Let the room echo die down before listening again.
    await new Promise((resolve) => setTimeout(resolve, 250));
    state.speaking = false;
    if (state.phase !== 'ended') listener?.mute(!state.armed);
    idleOrb();
  }
}

async function sayText(text, language) {
  $('agent-caption').textContent = text;
  $('agent-caption').lang = language.split('-')[0];
  await playText(text, language);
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
  state.armed = { side, purpose };
  if (!state.speaking) listener?.mute(false);
  if (timeoutMs) {
    armTimer = setTimeout(() => {
      if (state.armed?.side === side && state.armed.purpose === purpose && !listener?.speaking) disarm();
    }, timeoutMs);
  }
  renderTalk();
  idleOrb();
}

function disarm() {
  clearTimeout(armTimer);
  state.armed = null;
  if (state.mode === 'auto' && ['hello', 'live'].includes(state.phase)) {
    state.armed = { side: null, purpose: state.phase === 'hello' ? 'hello' : 'auto' };
  }
  listener?.mute(!state.armed || state.speaking);
  renderTalk();
  idleOrb();
}

function onSpeechStart() {
  clearTimeout(armTimer);
  if (!state.speaking) setOrb('hearing', 'Hearing you…');
}

function onUtterance(blob, seconds) {
  const armed = state.armed;
  if (!armed || state.phase === 'ended') return;
  if (armed.side) disarm();
  setOrb('thinking', 'Understanding…');
  state.processing = state.processing
    .then(() => handleUtterance(blob, seconds, armed))
    .catch((error) => { showError(error.message); })
    .finally(() => idleOrb());
}

async function transcribe(blob, language = 'auto') {
  const form = new FormData();
  form.set('file', blob, 'utterance.wav');
  form.set('language', language);
  try {
    return await api('/api/transcribe', form, true);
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

// Pull a first name out of "hello, my name is ..." by translating the
// greeting to English and matching common phrasings.
async function nameFrom(text, language) {
  let english = text;
  if (language !== 'en-IN') {
    try { english = await translate(text, language, 'en-IN'); } catch { return null; }
  }
  const match = /\b(?:name is|name's|i am|i'm|this is|myself|call me)\s+((?:dr\.?\s+|doctor\s+)?[a-z][a-z.'-]*(?:\s+[A-Z][a-z.'-]*)?)/i.exec(english);
  if (!match) return null;
  const words = match[1].replace(/[.,!?]+$/, '').split(/\s+/);
  if (NAME_STOP.has(words[0].toLowerCase())) return null;
  const title = (word) => word[0].toUpperCase() + word.slice(1);
  if (/^(dr\.?|doctor)$/i.test(words[0])) return words[1] ? `Dr. ${title(words[1])}` : null;
  return words.map(title).join(' ').slice(0, 30);
}

function other(side) { return side === 'a' ? 'b' : 'a'; }

async function handleUtterance(blob, seconds, armed) {
  if (armed.purpose === 'hello') return handleHello(blob, armed.side);
  if (armed.purpose === 'answer') return handleAnswerUtterance(blob, armed.side);
  if (armed.purpose === 'turn') return handleTurn(blob, armed.side);
  return handleAuto(blob, seconds);
}

async function handleHello(blob, side) {
  if (state.phase !== 'hello') return;
  side ??= !state.a ? 'a' : 'b';
  const result = await transcribe(blob);
  const text = result.text?.trim();
  const language = text ? resolveLanguage(result.language, text) : null;
  if (!language) {
    await sayText(INTRO.unclear, 'en-IN');
    if (state.mode === 'tap') arm(side, 'hello', 10_000);
    return;
  }
  if (state[other(side)]?.language === language) {
    flash(`Both of you seem to speak ${LANGS[language].name}. Say hello again, or pick the right language under your button.`);
  }
  prepareLanguage(language);
  const name = await nameFrom(text, language);
  state[side] = { language, name, consented: false };
  addLog({ text: `${personName(side)} speaks ${LANGS[language].name}: “${text}”` });
  renderTalk();
  if (state.a && state.b && state.a.language !== state.b.language) await startConsent();
}

async function startConsent() {
  if (state.phase === 'consent' || state.phase === 'live') return;
  state.phase = 'consent';
  $('hello-strip').hidden = true;
  state.armed = null;
  await askConsent('a');
}

async function askConsent(side) {
  state.consentSide = side;
  state.armed = null;
  listener?.mute(true);
  renderTalk();
  showConsentCard(side);
  const info = state[side];
  await say('consent', info.language, info.name ? `${info.name}, ` : '');
  if (state.phase === 'consent' && state.consentSide === side) arm(side, 'answer', 9000);
}

async function consentAnswered(side, answer) {
  if (state.phase !== 'consent' || state.consentSide !== side) return;
  clearTimeout(armTimer);
  state.armed = null;
  hideCard();
  const info = state[side];
  if (answer === 'no') {
    addLog({ text: `${personName(side)} declined. Interpreting stopped.` });
    await say('declined', info.language);
    return endConversation();
  }
  info.consented = true;
  addLog({ text: `${personName(side)} agreed to use the interpreter.` });
  if (side === 'a') return askConsent('b');
  state.phase = 'live';
  state.consentSide = null;
  renderTalk();
  const key = state.mode === 'auto' ? 'readyAuto' : 'readyTap';
  await say(key, state.a.language);
  await say(key, state.b.language);
  if (state.mode === 'auto') disarm();
}

async function handleAnswerUtterance(blob, side) {
  const info = state[side];
  const result = await transcribe(blob, info.language);
  const text = result.text?.trim() || '';
  const answer = answerOf(text);
  if (state.phase === 'consent') {
    if (answer) return consentAnswered(side, answer);
    await say('consentRetry', info.language);
    if (state.phase === 'consent') arm(side, 'answer', 9000);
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

async function handleTurn(blob, side) {
  const info = state[side];
  const result = await transcribe(blob, info.language);
  const text = result.text?.trim();
  if (!text) { await say('unclear', info.language); return; }
  state.turn = null;
  setPending(side, text);
  await readBack();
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

function setPending(side, text) {
  const source = state[side].language;
  const target = state[other(side)].language;
  // Translate and voice straight away so the answer plays the moment the
  // speaker confirms.
  const translation = translate(text, source, target);
  const audio = translation.then((translated) => synthesize(translated, target));
  translation.catch(() => {});
  audio.catch(() => {});
  state.pending = { side, text, language: source, target, translation, audio };
  $('pending').hidden = false;
  $('pending').dataset.kind = 'turn';
  $('pending-label').textContent = `${personName(side)} said`;
  $('pending-text').textContent = text;
  $('pending-text').lang = source.split('-')[0];
  $('pending-text').hidden = false;
  $('pending-edit').hidden = true;
  $('pending-edit-button').hidden = false;
  $('pending-edit-button').textContent = 'Edit text';
  $('pending-yes').textContent = '✓ Correct, pass it on';
  $('pending-no').textContent = '↺ Say it again';
}

function showConsentCard(side) {
  const info = state[side];
  $('pending').hidden = false;
  $('pending').dataset.kind = 'consent';
  $('pending-label').textContent = `${personName(side)} · ${LANGS[info.language].name} · consent`;
  $('pending-text').textContent = `May ${AGENT_NAME} interpret this conversation? Nothing is recorded or stored.`;
  $('pending-text').removeAttribute('lang');
  $('pending-text').hidden = false;
  $('pending-edit').hidden = true;
  $('pending-edit-button').hidden = true;
  $('pending-yes').textContent = '✓ Yes, I agree';
  $('pending-no').textContent = '✗ No';
}

function hideCard() {
  $('pending').hidden = true;
}

function clearPending() {
  state.pending = null;
  hideCard();
}

// Read the transcript back to its speaker, then ask whether it is correct.
async function readBack() {
  const pending = state.pending;
  if (!pending) return;
  await say('check', pending.language, `${pending.text.replace(/[.।?!]*$/, '')}. `);
  if (state.pending === pending && state.mode === 'tap') arm(pending.side, 'answer', 9000);
}

async function deliver() {
  const pending = state.pending;
  if (!pending) return;
  clearTimeout(armTimer);
  if (state.armed?.purpose === 'answer') state.armed = null;
  setOrb('thinking', 'Translating…');
  try {
    const translated = await pending.translation;
    clearPending();
    addLog({ side: pending.side, language: pending.language, text: pending.text, targetLanguage: pending.target, translation: translated });
    state.turn = other(pending.side);
    renderTalk();
    await sayText(translated, pending.target);
  } catch (error) {
    showError(error.message);
  }
  renderTalk();
  nextQueued();
}

async function rejectPending() {
  const pending = state.pending;
  if (!pending) return;
  clearTimeout(armTimer);
  state.armed = state.mode === 'auto' ? state.armed : null;
  clearPending();
  await say('redo', pending.language);
  if (state.mode === 'tap') arm(pending.side, 'turn', 10_000);
  else nextQueued();
}

function nextQueued() {
  const next = state.queue.shift();
  if (!next || state.phase !== 'live') return;
  setPending(next.side, next.text);
  readBack().catch((error) => showError(error.message));
}

// ---- Controls --------------------------------------------------------------

function talkTapped(side) {
  showError('');
  if (state.phase === 'ended' || state.phase === 'idle') return;
  // Tapping your own glowing button while talking finishes the turn.
  if (state.armed?.side === side) {
    if (listener?.speaking) listener.flush();
    else disarm();
    return;
  }
  stopSpeaking();
  if (state.phase === 'hello') return arm(side, 'hello', 10_000);
  if (state.phase === 'consent') {
    if (state.consentSide === side) arm(side, 'answer', 9000);
    return;
  }
  if (state.pending) {
    if (state.pending.side === side) arm(side, 'answer', 9000);
    else flash(`Please confirm ${personName(state.pending.side)}’s sentence first.`);
    return;
  }
  arm(side, 'turn', 10_000);
}

function setMode(auto) {
  state.mode = auto ? 'auto' : 'tap';
  if (auto && ['hello', 'live'].includes(state.phase) && !state.armed) disarm();
  if (!auto && state.armed && !state.armed.side) disarm();
  renderTalk();
}

async function startAgent(voice) {
  setVoice(voice);
  showError('');
  $('agent-readiness').textContent = '';
  const unlocked = enableSound();
  listener = new LiveListener({
    onUtterance,
    onSpeechStart,
    onLevel: (rms) => {
      const level = Math.min(1, rms * 18).toFixed(3);
      $('orb').style.setProperty('--level', level);
      document.querySelectorAll('.talk.listening').forEach((box) => box.style.setProperty('--level', level));
    },
  });
  try {
    await listener.start();
  } catch (error) {
    $('agent-readiness').textContent = error.message || 'CareBridge could not open the microphone.';
    listener = null;
    return;
  }
  listener.mute(true);
  await unlocked;
  $('agent-start').hidden = true;
  $('agent-live').hidden = false;
  $('end-agent').hidden = false;
  $('auto-toggle-label').hidden = false;

  try {
    const manual = $('manual-details').open && $('manual-a').value !== $('manual-b').value;
    if (manual) {
      state.a = { language: $('manual-a').value, name: null, consented: false };
      state.b = { language: $('manual-b').value, name: null, consented: false };
      prepareLanguage(state.a.language);
      prepareLanguage(state.b.language);
      return await startConsent();
    }
    state.phase = 'hello';
    $('hello-strip').hidden = false;
    renderTalk();
    await sayText(state.mode === 'auto' ? INTRO.auto : INTRO.tap, 'en-IN');
    if (state.mode === 'auto' && !state.armed) disarm();
  } catch (error) {
    showError(error.message);
  }
}

function endConversation() {
  state.phase = 'ended';
  stopSpeaking();
  clearTimeout(armTimer);
  listener?.stop();
  $('agent-live').hidden = true;
  $('end-agent').hidden = true;
  $('auto-toggle-label').hidden = true;
  $('agent-end').hidden = false;
  $('agent-final-log').replaceChildren(...[...$('agent-log').children].reverse().map((item) => item.cloneNode(true)));
}

function transcriptText() {
  const lines = [`CareBridge interpreter transcript (${new Date().toLocaleString()})`, ''];
  for (const entry of state.log) {
    if (!entry.side) lines.push(`- ${entry.text}`);
    else lines.push(`${LANGS[entry.language].name}: ${entry.text}`, `  -> ${LANGS[entry.targetLanguage].name}: ${entry.translation}`);
  }
  return lines.join('\n');
}

function setVoice(voice) {
  state.voice = voice === 'male' ? 'male' : 'female';
  localStorage.setItem('carebridge-voice', state.voice);
}

function saveEdit() {
  const text = $('pending-edit').value.trim();
  if (state.pending && text) setPending(state.pending.side, text);
}

async function init() {
  const options = () => Object.keys(LANGS).map((code) => new Option(languageLabel(code), code));
  $('manual-a').replaceChildren(...options());
  $('manual-b').replaceChildren(...options());
  $('manual-a').value = 'en-IN';
  $('manual-b').value = 'kn-IN';
  for (const select of document.querySelectorAll('.talk-language')) {
    select.replaceChildren(...options());
    select.addEventListener('change', () => {
      const side = select.dataset.side;
      if (!state[side]) return;
      state[side].language = select.value;
      prepareLanguage(select.value);
      renderTalk();
      if (state.phase === 'hello' && state.a && state.b && state.a.language !== state.b.language) {
        startConsent().catch((error) => showError(error.message));
      }
    });
  }
  renderTalk();

  let live = false;
  try {
    const config = await fetch('/api/config').then((response) => response.json());
    live = config.live && config.transcriptionProvider === 'sarvam' && config.speechProvider !== 'local';
  } catch { /* stays false */ }
  if (!live) {
    document.querySelectorAll('.voice-start, .voice-sample').forEach((button) => { button.disabled = true; });
    $('agent-readiness').textContent = `${AGENT_NAME} needs the cloud voice service. Add a Sarvam key on the server to use it.`;
    return;
  }

  document.querySelectorAll('.voice-start').forEach((button) => {
    button.addEventListener('click', () => startAgent(button.dataset.voice));
  });
  document.querySelectorAll('.voice-sample').forEach((button) => {
    button.addEventListener('click', async () => {
      enableSound();
      setVoice(button.dataset.sample);
      button.disabled = true;
      try {
        await playSpeechAudio(await synthesize(INTRO.sample, 'en-IN'));
      } catch (error) {
        $('agent-readiness').textContent = error.message;
      } finally {
        button.disabled = false;
      }
    });
  });
  document.querySelectorAll('.talk-button').forEach((button) => {
    button.addEventListener('click', () => talkTapped(button.dataset.side));
  });
  $('auto-toggle').addEventListener('change', () => setMode($('auto-toggle').checked));
  $('pending-yes').addEventListener('click', () => {
    if (state.phase === 'consent') return consentAnswered(state.consentSide, 'yes');
    if (!$('pending-edit').hidden) saveEdit();
    deliver();
  });
  $('pending-no').addEventListener('click', () => {
    if (state.phase === 'consent') return consentAnswered(state.consentSide, 'no');
    rejectPending();
  });
  $('pending-edit-button').addEventListener('click', () => {
    if ($('pending-edit').hidden) {
      $('pending-edit').value = state.pending?.text || '';
      $('pending-edit').hidden = false;
      $('pending-text').hidden = true;
      $('pending-edit-button').textContent = 'Save text';
      $('pending-edit').focus();
    } else {
      saveEdit();
    }
  });
  $('end-agent').addEventListener('click', endConversation);
  $('agent-download').addEventListener('click', () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([transcriptText()], { type: 'text/plain' }));
    link.download = 'carebridge-transcript.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
}

init();
