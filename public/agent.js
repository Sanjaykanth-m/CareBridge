// CareBridge live interpreter agent ("Saathi").
// Flow: introduce itself -> each person says hello (language detected from
// speech) -> spoken consent from both -> always-on interpreting where every
// utterance is checked with its speaker ("Did I get that right?") before the
// translation is spoken to the other person. Nothing is stored.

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

// The agent's own lines, written once in English and translated on demand
// into each person's language with the same translation service.
const LINES = {
  intro: `Hello, I'm ${AGENT_NAME}, an AI interpreter. I'll help you both understand each other. To begin, please say hello in your own language.`,
  // Lines below are translated, so they avoid the agent's name (Sarvam
  // renders "Saathi" in Tamil as a word meaning "caste") and gendered nouns.
  askOther: 'Thank you. Now I will listen to the other person.',
  consent: 'Hello, I am an AI interpreter. I will listen and translate what you both say. Nothing is recorded or stored. Do you agree? Please say yes or no.',
  consentRetry: 'Sorry, please say yes or no. Do you agree to use the interpreter?',
  declined: 'Okay. I will not interpret this conversation. Thank you.',
  ready: 'Thank you. Please go ahead and speak. After you speak, I will check with you before I pass it on.',
  check: 'Is this correct? Please say yes or no.',
  redo: 'Sorry about that. Please say it again.',
  unclear: 'Sorry, I did not catch that. Please say it again.',
  sameLanguage: 'That sounds like the same language. Now I will listen to the other person.',
};

const YES = new Set(('yes yeah yep yup yess correct right ok okay sure fine haan han haa ha ji theek sahi aamaa amma aama sari houdu avunu athe ' +
  'हाँ हां हा जी ठीक सही बिल्कुल हो होय बरोबर चालेल ' +
  'হ্যাঁ হাঁ হ্যা ঠিক আছে আচ্ছা ' +
  'હા હાં બરાબર સાચું ' +
  'ਹਾਂ ਜੀ ਠੀਕ ਸਹੀ ' +
  'ହଁ ହଉ ଠିକ ହଁ ' +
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
  phase: 'idle', // idle | detectA | detectB | consentB | consentA | live | ended
  a: null, // { language, consented }
  b: null,
  pending: null, // { side, text, language, translation: Promise }
  queue: [],
  processing: Promise.resolve(),
  log: [],
  lastAddressed: 'en-IN',
  retries: 0,
};
const lineCache = new Map(); // `${language}|${key}` -> Promise<string>
const audioCache = new Map(); // `${voice}|${language}|${text}` -> Promise<ArrayBuffer>
let listener;
let speakingNow = null;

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

// Warm up translations and voice for the agent's lines in a language so later
// prompts play instantly.
function prepareLanguage(language) {
  for (const key of ['consent', 'consentRetry', 'ready', 'check', 'redo', 'unclear']) {
    line(key, language).then((text) => synthesize(text, language)).catch(() => {});
  }
}

function setOrb(mode, status) {
  $('orb').dataset.state = mode;
  if (status) $('agent-state').textContent = status;
}

function showError(message) {
  $('agent-error').textContent = message;
  $('agent-error').hidden = !message;
}

async function playText(text, language) {
  const bytes = await synthesize(text, language);
  listener?.mute(true);
  setOrb('speaking', `${AGENT_NAME} is speaking`);
  const controller = new AbortController();
  speakingNow = controller;
  try {
    await playSpeechAudio(bytes, { signal: controller.signal });
  } finally {
    if (speakingNow === controller) speakingNow = null;
    // Give the room echo a moment to die down before listening again.
    await new Promise((resolve) => setTimeout(resolve, 280));
    if (state.phase !== 'ended') {
      listener?.mute(false);
      setOrb('listening', 'Listening…');
    }
  }
}

async function say(key, language, prefix = '') {
  state.lastAddressed = language;
  setOrb('thinking', 'Preparing…');
  const text = `${prefix}${await line(key, language)}`;
  $('agent-caption').textContent = text;
  $('agent-caption').lang = language.split('-')[0];
  await playText(text, language);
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

// Work out which supported language an utterance is in: the service's
// detection first, then the writing system of the transcript.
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

function sideFor(language) {
  if (state.a?.language === language) return 'a';
  if (state.b?.language === language) return 'b';
  return null;
}

function other(side) { return side === 'a' ? 'b' : 'a'; }
function person(side) { return state[side]; }
function languageLabel(code) { return !code ? '' : code === 'en-IN' ? 'English' : `${LANGS[code].native} · ${LANGS[code].name}`; }

function renderPeople(activeSide = null) {
  for (const side of ['a', 'b']) {
    const element = $(`person-${side}`);
    const info = state[side];
    element.querySelector('.person-language').textContent = info ? languageLabel(info.language)
      : (state.phase === 'detectA' && side === 'a') || (state.phase === 'detectB' && side === 'b') ? 'Say hello…' : 'Waiting';
    element.classList.toggle('active', activeSide === side);
    element.classList.toggle('consented', Boolean(info?.consented));
  }
}

function addLog(entry) {
  state.log.push(entry);
  const item = document.createElement('li');
  item.className = entry.side ? `side-${entry.side}` : 'system';
  if (entry.side) {
    const who = document.createElement('p');
    who.className = 'who';
    who.textContent = LANGS[entry.language].name;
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

async function transcribe(blob, language = 'auto') {
  const form = new FormData();
  form.set('file', blob, 'utterance.wav');
  form.set('language', language);
  return api('/api/transcribe', form, true);
}

// ---- Utterance handling -------------------------------------------------

function onUtterance(blob, seconds) {
  if (state.phase === 'idle' || state.phase === 'ended') return;
  setOrb('thinking', 'Understanding…');
  state.processing = state.processing.then(() => handleUtterance(blob, seconds)).catch((error) => {
    showError(error.message);
    if (state.phase !== 'ended') setOrb('listening', 'Listening…');
  });
}

// Which language a short yes/no answer is expected in, if any. Single words
// are too short for reliable language detection ("இல்லை" can come back as
// English "Inlay"), so these are transcribed in the expected language first.
function expectedAnswerLanguage() {
  if (state.phase === 'consentA') return state.a.language;
  if (state.phase === 'consentB') return state.b.language;
  if (state.phase === 'live' && state.pending) return state.pending.language;
  return null;
}

async function handleUtterance(blob, seconds = Infinity) {
  const expected = expectedAnswerLanguage();
  if (expected && seconds <= 2.2) {
    try {
      const quick = await transcribe(blob, expected);
      const answer = quick.text ? answerOf(quick.text) : null;
      if (answer) return handleAnswer(answer);
    } catch (error) {
      if (error.code !== 'no_speech') throw error;
    }
  }
  let result;
  try {
    result = await transcribe(blob);
  } catch (error) {
    if (error.code === 'no_speech') { setOrb('listening', 'Listening…'); return; }
    throw error;
  }
  showError('');
  const text = result.text?.trim();
  if (!text) { setOrb('listening', 'Listening…'); return; }

  if (state.phase === 'detectA') {
    const language = resolveLanguage(result.language, text);
    if (!language) return say('unclear', 'en-IN');
    state.a = { language, consented: false };
    prepareLanguage(language);
    addLog({ text: `First person speaks ${LANGS[language].name}: “${text}”` });
    state.phase = 'detectB';
    renderPeople('b');
    await say('askOther', language);
    return;
  }

  if (state.phase === 'detectB') {
    const language = resolveLanguage(result.language, text);
    if (!language) return say('unclear', state.a.language);
    if (language === state.a.language) return say('sameLanguage', state.a.language);
    state.b = { language, consented: false };
    prepareLanguage(language);
    addLog({ text: `Second person speaks ${LANGS[language].name}: “${text}”` });
    state.phase = 'consentB';
    renderPeople('b');
    await say('consent', language);
    return;
  }

  const language = resolveLanguage(result.language, text, [state.a.language, state.b.language]);
  const side = language ? sideFor(language) : null;

  if (state.phase === 'consentB' || state.phase === 'consentA') {
    const expected = state.phase === 'consentB' ? 'b' : 'a';
    const answer = answerOf(text);
    if (answer) return handleAnswer(answer);
    if (side && side !== expected) { setOrb('listening', 'Listening…'); return; } // the other person chatting
    return say('consentRetry', person(expected).language);
  }

  if (state.phase !== 'live') return;
  if (state.pending && answerOf(text)) return handleAnswer(answerOf(text));
  if (!side) { setOrb('listening', 'Listening…'); flash(`I couldn't tell who said “${text}”. Please say it again.`); return; }

  if (state.pending) {
    if (state.pending.side === side) {
      // The speaker kept talking: add it to what they are saying.
      setPending(side, `${state.pending.text} ${text}`);
      await readBack();
      return;
    }
    state.queue.push({ side, text });
    flash(`Waiting for the ${LANGS[state.pending.language].name} speaker to confirm first.`);
    setOrb('listening', 'Listening…');
    return;
  }

  setPending(side, text);
  await readBack();
}

// Read the transcript back to its speaker, then ask whether it is correct.
function readBack() {
  const pending = state.pending;
  if (!pending) return Promise.resolve();
  return say('check', pending.language, `${pending.text.replace(/[.।?!]*$/, '')}. `);
}

function handleAnswer(answer) {
  if (state.phase === 'consentA' || state.phase === 'consentB') {
    const side = state.phase === 'consentB' ? 'b' : 'a';
    return answer === 'yes' ? consentGiven(side) : consentDeclined(side);
  }
  if (state.phase === 'live' && state.pending) return answer === 'yes' ? deliver() : rejectPending();
  setOrb('listening', 'Listening…');
}

function flash(message) {
  $('agent-caption').textContent = message;
}

async function consentGiven(side) {
  person(side).consented = true;
  addLog({ text: `${LANGS[person(side).language].name} speaker agreed to use the interpreter.` });
  renderPeople();
  if (side === 'b') {
    state.phase = 'consentA';
    renderPeople('a');
    await say('consent', state.a.language);
    return;
  }
  state.phase = 'live';
  renderPeople();
  await say('ready', state.a.language);
  await say('ready', state.b.language);
}

async function consentDeclined(side) {
  addLog({ text: `${LANGS[person(side).language].name} speaker declined. Interpreting stopped.` });
  await say('declined', person(side).language);
  endConversation();
}

// ---- Pending turn: confirm before translating ----------------------------

function setPending(side, text) {
  const source = person(side).language;
  const target = person(other(side)).language;
  // Start translating and voicing straight away so the answer plays the
  // moment the speaker confirms.
  const translation = translate(text, source, target);
  const audio = translation.then((translated) => synthesize(translated, target));
  translation.catch(() => {});
  audio.catch(() => {});
  state.pending = { side, text, language: source, target, translation, audio };
  $('pending').hidden = false;
  $('pending-label').textContent = `${LANGS[source].name} speaker said`;
  $('pending-text').textContent = text;
  $('pending-text').lang = source.split('-')[0];
  $('pending-text').hidden = false;
  $('pending-edit').hidden = true;
  $('pending-edit-button').textContent = 'Edit text';
  renderPeople(side);
}

function clearPending() {
  state.pending = null;
  $('pending').hidden = true;
  renderPeople();
}

async function deliver() {
  const pending = state.pending;
  if (!pending) return;
  setOrb('thinking', 'Translating…');
  try {
    const translated = await pending.translation;
    clearPending();
    addLog({ side: pending.side, language: pending.language, text: pending.text, targetLanguage: pending.target, translation: translated });
    $('agent-caption').textContent = translated;
    $('agent-caption').lang = pending.target.split('-')[0];
    renderPeople(other(pending.side));
    state.lastAddressed = pending.target;
    await playText(translated, pending.target);
  } catch (error) {
    showError(error.message);
    setOrb('listening', 'Listening…');
  }
  renderPeople();
  nextQueued();
}

async function rejectPending() {
  const pending = state.pending;
  if (!pending) return;
  clearPending();
  await say('redo', pending.language);
  nextQueued();
}

function nextQueued() {
  const next = state.queue.shift();
  if (!next || state.phase !== 'live') return;
  setPending(next.side, next.text);
  readBack().catch((error) => showError(error.message));
}

// ---- Setup and controls --------------------------------------------------

async function startAgent({ a, b } = {}) {
  showError('');
  $('agent-readiness').textContent = '';
  const unlocked = enableSound();
  listener = new LiveListener({
    onUtterance,
    onLevel: (rms) => $('orb').style.setProperty('--level', Math.min(1, rms * 18).toFixed(3)),
    onSpeechStart: () => { if (!speakingNow) setOrb('hearing', 'Hearing you…'); },
  });
  try {
    await listener.start();
  } catch (error) {
    $('agent-readiness').textContent = error.message || 'CareBridge could not open the microphone.';
    listener = null;
    return;
  }
  await unlocked;
  listener.mute(true);
  $('agent-start').hidden = true;
  $('agent-live').hidden = false;
  $('end-agent').hidden = false;

  try {
    if (a && b) {
      state.a = { language: a, consented: false };
      state.b = { language: b, consented: false };
      prepareLanguage(a);
      prepareLanguage(b);
      state.phase = 'consentB';
      renderPeople('b');
      await say('consent', b);
      return;
    }
    state.phase = 'detectA';
    renderPeople('a');
    await say('intro', 'en-IN');
  } catch (error) {
    showError(error.message);
    listener.mute(false);
    setOrb('listening', 'Listening…');
  }
}

function endConversation() {
  state.phase = 'ended';
  speakingNow?.abort();
  listener?.stop();
  $('agent-live').hidden = true;
  $('end-agent').hidden = true;
  $('agent-end').hidden = false;
  $('agent-final-log').replaceChildren(...[...$('agent-log').children].reverse().map((item) => item.cloneNode(true)));
}

function transcriptText() {
  const lines = [`CareBridge live interpreter transcript (${new Date().toLocaleString()})`, ''];
  for (const entry of state.log) {
    if (!entry.side) lines.push(`- ${entry.text}`);
    else lines.push(`${LANGS[entry.language].name}: ${entry.text}`, `  -> ${LANGS[entry.targetLanguage].name}: ${entry.translation}`);
  }
  return lines.join('\n');
}

function changeLanguage(side) {
  const info = state[side];
  if (!info || state.phase === 'ended') return;
  const codes = Object.keys(LANGS).filter((code) => code !== state[other(side)]?.language);
  const current = codes.indexOf(info.language);
  info.language = codes[(current + 1) % codes.length];
  prepareLanguage(info.language);
  renderPeople(side);
}

function setVoice(voice) {
  state.voice = voice;
  localStorage.setItem('carebridge-voice', voice);
  for (const button of document.querySelectorAll('[data-voice]')) {
    button.setAttribute('aria-pressed', String(button.dataset.voice === voice));
  }
}

async function init() {
  setVoice(state.voice);
  for (const button of document.querySelectorAll('[data-voice]')) {
    button.addEventListener('click', () => setVoice(button.dataset.voice));
  }
  for (const id of ['manual-a', 'manual-b']) {
    $(id).replaceChildren(...Object.entries(LANGS).map(([code, info]) => new Option(`${info.native} · ${info.name}`, code)));
  }
  $('manual-a').value = 'en-IN';
  $('manual-b').value = 'kn-IN';

  let live = false;
  try {
    const config = await fetch('/api/config').then((response) => response.json());
    live = config.live && config.transcriptionProvider === 'sarvam' && config.speechProvider !== 'local';
  } catch { /* stays false */ }
  if (!live) {
    $('agent-go').disabled = true;
    $('agent-manual').disabled = true;
    $('agent-readiness').textContent = 'The live interpreter needs the cloud voice service. Add a Sarvam key on the server to use it.';
    return;
  }

  $('agent-go').addEventListener('click', () => {
    if ($('manual-languages').hidden) return startAgent();
    const a = $('manual-a').value;
    const b = $('manual-b').value;
    if (a === b) { $('agent-readiness').textContent = 'Choose two different languages.'; return; }
    startAgent({ a, b });
  });
  $('agent-manual').addEventListener('click', () => {
    $('manual-languages').hidden = !$('manual-languages').hidden;
    $('agent-manual').textContent = $('manual-languages').hidden ? 'Choose languages myself' : 'Let Saathi detect languages';
  });
  $('pending-yes').addEventListener('click', () => {
    if (!$('pending-edit').hidden) saveEdit();
    deliver();
  });
  $('pending-no').addEventListener('click', () => rejectPending());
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
  $('person-a').addEventListener('click', () => changeLanguage('a'));
  $('person-b').addEventListener('click', () => changeLanguage('b'));
  $('end-agent').addEventListener('click', endConversation);
  $('agent-download').addEventListener('click', () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([transcriptText()], { type: 'text/plain' }));
    link.download = 'carebridge-transcript.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
}

function saveEdit() {
  const text = $('pending-edit').value.trim();
  if (state.pending && text) setPending(state.pending.side, text);
}

init();
