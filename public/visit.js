// Visits: the list of past visits, one visit (doctor and patient views), and
// the shared patient page opened from a link. Everything is read from this
// browser (doctor's device) or from the link itself; the server stores nothing.

import { listVisits, getVisit, updateVisit, deleteVisit, packShare, unpackShare } from './visit-store.js';
import { enableSound, playSpeechAudio } from './spoken-audio.js';
import { checkPrescription } from './clinical.js';

const LANGS = {
  'en-IN': { name: 'English', native: 'English' }, 'hi-IN': { name: 'Hindi', native: 'हिन्दी' },
  'bn-IN': { name: 'Bengali', native: 'বাংলা' }, 'gu-IN': { name: 'Gujarati', native: 'ગુજરાતી' },
  'kn-IN': { name: 'Kannada', native: 'ಕನ್ನಡ' }, 'ml-IN': { name: 'Malayalam', native: 'മലയാളം' },
  'mr-IN': { name: 'Marathi', native: 'मराठी' }, 'od-IN': { name: 'Odia', native: 'ଓଡ଼ିଆ' },
  'pa-IN': { name: 'Punjabi', native: 'ਪੰਜਾਬੀ' }, 'ta-IN': { name: 'Tamil', native: 'தமிழ்' },
  'te-IN': { name: 'Telugu', native: 'తెలుగు' },
};
const SLOTS = [
  { key: 'morning', icon: '☀️', label: 'Morning' },
  { key: 'afternoon', icon: '🌤', label: 'Afternoon' },
  { key: 'night', icon: '🌙', label: 'Night' },
];
// Medicine timing words are fixed per language (never machine-translated), so
// a dose instruction can never come out wrong. Order: morning, afternoon, night,
// before food, after food, days, only when needed.
const RX_WORDS = {
  'en-IN': ['Morning', 'Afternoon', 'Night', 'Before food', 'After food', 'days', 'Only when needed', 'tablet'],
  'ta-IN': ['காலை', 'மதியம்', 'இரவு', 'சாப்பாட்டுக்கு முன்', 'சாப்பாட்டுக்குப் பின்', 'நாட்கள்', 'தேவைப்படும்போது மட்டும்', 'மாத்திரை'],
  'hi-IN': ['सुबह', 'दोपहर', 'रात', 'खाने से पहले', 'खाने के बाद', 'दिन', 'ज़रूरत होने पर ही', 'गोली'],
  'te-IN': ['ఉదయం', 'మధ్యాహ్నం', 'రాత్రి', 'భోజనానికి ముందు', 'భోజనం తర్వాత', 'రోజులు', 'అవసరమైనప్పుడు మాత్రమే', 'మాత్ర'],
  'kn-IN': ['ಬೆಳಿಗ್ಗೆ', 'ಮಧ್ಯಾಹ್ನ', 'ರಾತ್ರಿ', 'ಊಟಕ್ಕೆ ಮುಂಚೆ', 'ಊಟದ ನಂತರ', 'ದಿನಗಳು', 'ಅಗತ್ಯವಿದ್ದಾಗ ಮಾತ್ರ', 'ಮಾತ್ರೆ'],
  'ml-IN': ['രാവിലെ', 'ഉച്ചയ്ക്ക്', 'രാത്രി', 'ഭക്ഷണത്തിന് മുമ്പ്', 'ഭക്ഷണത്തിന് ശേഷം', 'ദിവസം', 'ആവശ്യമുള്ളപ്പോൾ മാത്രം', 'ഗുളിക'],
  'bn-IN': ['সকাল', 'দুপুর', 'রাত', 'খাওয়ার আগে', 'খাওয়ার পরে', 'দিন', 'প্রয়োজন হলে তবেই', 'ট্যাবলেট'],
  'mr-IN': ['सकाळी', 'दुपारी', 'रात्री', 'जेवणाआधी', 'जेवणानंतर', 'दिवस', 'गरज असेल तेव्हाच', 'गोळी'],
  'gu-IN': ['સવારે', 'બપોરે', 'રાત્રે', 'જમ્યા પહેલાં', 'જમ્યા પછી', 'દિવસ', 'જરૂર પડે ત્યારે જ', 'ગોળી'],
  'pa-IN': ['ਸਵੇਰੇ', 'ਦੁਪਹਿਰ', 'ਰਾਤ', 'ਖਾਣੇ ਤੋਂ ਪਹਿਲਾਂ', 'ਖਾਣੇ ਤੋਂ ਬਾਅਦ', 'ਦਿਨ', 'ਸਿਰਫ਼ ਲੋੜ ਪੈਣ ਤੇ', 'ਗੋਲੀ'],
  'od-IN': ['ସକାଳ', 'ମଧ୍ୟାହ୍ନ', 'ରାତି', 'ଖାଇବା ପୂର୍ବରୁ', 'ଖାଇବା ପରେ', 'ଦିନ', 'ଆବଶ୍ୟକ ହେଲେ ହିଁ', 'ଟାବଲେଟ'],
};
function rxWords(language) {
  const [morning, afternoon, night, before, after, days, whenNeeded, tablet] = RX_WORDS[language] || RX_WORDS['en-IN'];
  return { morning, afternoon, night, before, after, days, whenNeeded, tablet };
}
// "1 tablet" / "2 tabs" in the patient's words; any other dose stays as the doctor wrote it.
function doseIn(dose, words) {
  const m = String(dose || '').trim().match(/^(\d+(?:\.\d+)?|½|half)\s*(?:tab|tabs|tablet|tablets)$/i);
  if (!m || !words.tablet) return dose;
  return `${/half/i.test(m[1]) ? '½' : m[1]} ${words.tablet}`;
}
// Spoken medicine line, built from the fixed words: "Dolo 650. Morning, Night. After food. 5 days."
function rxSpoken(r, language) {
  const w = rxWords(language);
  const parts = [r.dose && !/when needed/.test(r.dose) ? `${r.name}, ${doseIn(r.dose, w)}` : r.name];
  if (/when needed/.test(r.dose || '')) parts.push(w.whenNeeded);
  if (r.slots?.length) parts.push(r.slots.map((k) => w[k]).join(', '));
  if (r.food) parts.push(w[r.food]);
  if (r.days) parts.push(`${r.days} ${w.days}`);
  return `${parts.join('. ')}.`;
}

// Words on the patient page, translated once per visit.
const LABELS = {
  title: 'Your visit summary', listen: 'Read aloud', stop: 'Stop', summary: 'What the doctor said',
  medicines: 'Your medicines', morning: 'Morning', afternoon: 'Afternoon', night: 'Night',
  before: 'Before food', after: 'After food', days: 'days', whenNeeded: 'Only when needed', none: 'No medicines were prescribed.',
  from: 'From your doctor, via CareBridge.ai', pin: 'Enter the 4-digit PIN your doctor gave you', open: 'Open', wrongPin: 'That PIN did not work. Please try again.',
};
// Live site: a patient's phone cannot open a link to this laptop's localhost.
const PUBLIC_ORIGIN = 'https://carebridge-clinic-v126.onrender.com';

const $ = (selector, root = document) => root.querySelector(selector);
const main = () => document.getElementById('v-main');
const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };

function toast(message) {
  const box = document.getElementById('v-toast');
  box.textContent = message;
  box.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { box.hidden = true; }, 2600);
}

async function post(path, body) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let value = {};
    try { value = await response.json(); } catch { /* below */ }
    if (response.status === 429 && attempt < 3) { await new Promise((r) => setTimeout(r, 500 * (attempt + 1))); continue; }
    if (!response.ok) throw new Error(value.error || 'The service is unavailable. Try again.');
    return value;
  }
}

const translate = (text, target) => (target === 'en-IN' || !text ? Promise.resolve(text) : post('/api/translate', { text, source: 'en-IN', target }).then((v) => v.text));

// ---- Dates -------------------------------------------------------------------

function dayLabel(time) {
  const date = new Date(time);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const day = new Date(date); day.setHours(0, 0, 0, 0);
  const diff = Math.round((today - day) / 86400000);
  const short = date.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' });
  if (diff === 0) return `Today, ${short}`;
  if (diff === 1) return `Yesterday, ${short}`;
  return date.toLocaleDateString('en-IN', { weekday: 'short', month: 'short', day: 'numeric' });
}
const timeOf = (time) => new Date(time).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }).toLowerCase();
const minutes = (ms) => (ms ? `${Math.max(1, Math.round(ms / 60000))} min` : '');
const pair = (v) => `${LANGS[v.doctorLanguage]?.native || 'English'} ⇄ ${LANGS[v.patientLanguage]?.native || ''}`;
const titleOf = (v) => v.summary?.title || fallbackTitle(v);

function fallbackTitle(visit) {
  const first = visit.log.find((e) => e.side === 'b');
  const english = first ? (first.language === 'en-IN' ? first.text : first.translation) : '';
  return english ? english.split(/[.?!]/)[0].slice(0, 48) : `Visit in ${LANGS[visit.patientLanguage]?.name || 'another language'}`;
}

// ---- Medicine safety checks (our data pack) -----------------------------------

function visitEnglishText(visit) {
  const lines = visit.log.filter((e) => e.side && !e.markedWrong).map((e) => {
    const english = e.language === 'en-IN' ? e.text : e.targetLanguage === 'en-IN' ? e.translation : '';
    return english ? `${e.side === 'a' ? 'Doctor' : 'Patient'}: ${english}` : '';
  });
  return [...lines, visit.notes || ''].filter(Boolean).join('\n');
}

function safetyOf(visit) {
  return checkPrescription(visit.prescription || [], visitEnglishText(visit));
}

function safetyBox(warnings) {
  const box = el('div', 'v-safety');
  if (!warnings.length) { box.hidden = true; return box; }
  box.append(el('p', 'v-safety-title', '💊 Medicine checks · decision support, you decide'));
  box.append(...warnings.map((w) => el('p', `v-warn ${w.level}`, `${w.level === 'high' ? '⛔' : '⚠️'} ${w.text}`)));
  return box;
}

// ---- Summary writing ------------------------------------------------------------

function visitText(visit) {
  const lines = [
    `Patient language: ${LANGS[visit.patientLanguage]?.name}. Doctor language: ${LANGS[visit.doctorLanguage]?.name}.`,
    'Transcript (English side of each line):',
  ];
  for (const e of visit.log) {
    if (!e.side || e.markedWrong) continue;
    const english = e.language === 'en-IN' ? e.text : e.targetLanguage === 'en-IN' ? e.translation : e.text;
    lines.push(`${e.side === 'a' ? 'Doctor' : 'Patient'}: ${english}`);
  }
  if (visit.notes) lines.push(`Doctor's notes: ${visit.notes}`);
  if (visit.prescription?.length) lines.push(`Prescription: ${visit.prescription.map(rxEnglish).join('; ')}`);
  return lines.join('\n').slice(-13000);
}

function rxEnglish(r) {
  const when = r.slots?.length ? r.slots.join(' and ') : '';
  return [r.name, r.dose, when, r.food ? `${r.food} food` : '', r.days ? `for ${r.days} days` : ''].filter(Boolean).join(', ');
}


// Rules-only summary, so the page is never empty if the AI is unavailable.
function rulesSummary(visit) {
  const english = (e) => (e.language === 'en-IN' ? e.text : e.targetLanguage === 'en-IN' ? e.translation : e.text);
  const spoken = visit.log.filter((e) => e.side && !e.markedWrong);
  return {
    title: fallbackTitle(visit), overview: `${spoken.length} messages interpreted between ${LANGS[visit.doctorLanguage]?.name} and ${LANGS[visit.patientLanguage]?.name}.`,
    reported: spoken.filter((e) => e.side === 'b').slice(0, 5).map(english),
    findings: visit.notes ? visit.notes.split(/\n+/).filter(Boolean) : [],
    plan: spoken.filter((e) => e.side === 'a').slice(-3).map(english), followUp: [],
    warnings: spoken.flatMap((e) => e.flags || []),
    patient: spoken.filter((e) => e.side === 'a').slice(-3).map(english),
    rules: true,
  };
}

async function writeSummary(visit) {
  const started = performance.now();
  let summary;
  try {
    summary = await post('/api/summary', { text: visitText(visit) });
  } catch {
    summary = rulesSummary(visit);
  }
  const name = String(summary.patientName || '').trim();
  const age = String(summary.patientAge || '').trim();
  const who = name ? (age ? `${name}, ${age}` : name) : '';
  if (who && !summary.title.toLowerCase().includes(name.toLowerCase())) summary.title = `${who} · ${summary.title}`;
  summary.ms = Math.round(performance.now() - started);
  summary.at = Date.now();
  const updated = updateVisit(visit.id, { summary, patient: null });
  return makePatient(updated);
}

// Patient version: the doctor's approved lines and the medicines, in the patient's language.
async function makePatient(visit) {
  const lang = visit.patientLanguage;
  const english = visit.summary.patient?.length ? visit.summary.patient : visit.summary.plan;
  const keys = Object.keys(LABELS);
  const [title, lines, rxLines, labelValues] = await Promise.all([
    translate(visit.summary.title, lang).catch(() => visit.summary.title),
    Promise.all(english.map((line) => translate(line, lang).catch(() => line))),
    (visit.prescription || []).filter((r) => r.name).map((r) => rxSpoken(r, lang)),
    visit.patient?.labels ? Promise.resolve(keys.map((k) => visit.patient.labels[k])) : Promise.all(keys.map((k) => translate(LABELS[k], lang).catch(() => LABELS[k]))),
  ]);
  const labels = { ...Object.fromEntries(keys.map((k, i) => [k, String(labelValues[i] || LABELS[k]).replace(/[.।]+\s*$/, '')])), ...rxWords(lang) };
  return updateVisit(visit.id, { patient: { title: String(title || '').replace(/[.।]+\s*$/, ''), lines, english, rxLines, labels, at: Date.now() } });
}

// ---- Share --------------------------------------------------------------------------

function shareData(visit) {
  return {
    v: 1, t: visit.patient?.title || visit.summary?.title || fallbackTitle(visit), d: visit.createdAt, l: visit.patientLanguage,
    s: visit.patient?.lines || [], r: visit.patient?.rxLines || [], L: visit.patient?.labels || LABELS,
    x: (visit.prescription || []).map((r) => ({ n: r.name, o: r.dose, s: r.slots, f: r.food, d: r.days })),
  };
}

const enc = new TextEncoder();
async function pinKey(pin, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function shareLink(visit, pin = '') {
  const packed = await packShare(shareData(visit));
  const origin = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) ? PUBLIC_ORIGIN : location.origin;
  if (!pin) return `${origin}/visit.html#p=${packed}`;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await pinKey(pin, salt), enc.encode(packed)));
  return `${origin}/visit.html#k=${b64(salt)}.${b64(iv)}.${b64(sealed)}`;
}

async function openSealed(token, pin) {
  const [salt, iv, sealed] = token.split('.').map(unb64);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await pinKey(pin, salt), sealed);
  return unpackShare(new TextDecoder().decode(plain));
}

function shareDialog(visit) {
  if (!visit.patient) { toast('The patient version is still being written. One moment…'); return; }
  const dialog = el('dialog', 'v-dialog');
  dialog.innerHTML = `
    <form method="dialog" class="v-share">
      <header><h2>Share with the patient</h2><button class="v-x" value="close" aria-label="Close">✕</button></header>
      <p class="v-share-sub">The link opens the <b>patient view</b> in ${LANGS[visit.patientLanguage]?.name}: summary, medicines and Read aloud. The summary travels inside the link itself.</p>
      <fieldset class="v-access">
        <legend>Who can open it</legend>
        <label><input type="radio" name="access" value="anyone" checked><span><b>🌐 Anyone with the link</b><small>Easiest for the patient and family.</small></span></label>
        <label><input type="radio" name="access" value="pin"><span><b>🔒 Protected with a PIN</b><small>They need a 4-digit PIN you tell them.</small></span></label>
      </fieldset>
      <div class="v-pin" hidden><input inputmode="numeric" maxlength="4" pattern="\\d{4}" placeholder="4-digit PIN" aria-label="PIN"><button type="button" class="v-pin-random">Make one</button></div>
      <div class="v-share-buttons">
        <button type="button" data-act="copy">🔗 Copy link</button>
        <button type="button" data-act="whatsapp">🟢 WhatsApp</button>
        <button type="button" data-act="email">✉️ Email</button>
        ${navigator.share ? '<button type="button" data-act="native">⤴ More…</button>' : ''}
      </div>
      <p class="v-share-note"></p>
    </form>`;
  document.body.append(dialog);
  const form = $('form', dialog);
  const pinBox = $('.v-pin', dialog);
  const pinInput = $('input', pinBox);
  form.addEventListener('change', () => { pinBox.hidden = form.access.value !== 'pin'; if (!pinBox.hidden) pinInput.focus(); });
  $('.v-pin-random', dialog).addEventListener('click', () => { pinInput.value = String(Math.floor(1000 + Math.random() * 9000)); });
  const link = async () => {
    const pin = form.access.value === 'pin' ? pinInput.value.trim() : '';
    if (form.access.value === 'pin' && !/^\d{4}$/.test(pin)) { pinInput.focus(); throw new Error('Enter a 4-digit PIN first.'); }
    return { url: await shareLink(getVisit(visit.id) || visit, pin), pin };
  };
  const note = $('.v-share-note', dialog);
  form.addEventListener('click', async (event) => {
    const act = event.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    let made;
    try { made = await link(); } catch (error) { note.textContent = error.message; return; }
    const message = `Your visit summary from the clinic${made.pin ? ` (PIN: ${made.pin})` : ''}: ${made.url}`;
    if (act === 'copy') {
      await navigator.clipboard.writeText(made.url).catch(() => {});
      note.textContent = made.pin ? `Link copied. Tell the patient the PIN: ${made.pin}` : 'Link copied.';
      dialog.dataset.lastLink = made.url;
    } else if (act === 'whatsapp') {
      window.open(`https://wa.me/?text=${encodeURIComponent(message)}`, '_blank', 'noopener');
    } else if (act === 'email') {
      location.href = `mailto:?subject=${encodeURIComponent('Your visit summary')}&body=${encodeURIComponent(message)}`;
    } else if (act === 'native') {
      navigator.share({ title: 'Your visit summary', text: message }).catch(() => {});
    }
  });
  dialog.addEventListener('close', () => dialog.remove());
  dialog.showModal();
}

// ---- Menu (⋯) ------------------------------------------------------------------------

function menu(anchor, visit, { onDelete } = {}) {
  document.querySelector('.v-menu')?.remove();
  const box = el('div', 'v-menu');
  box.setAttribute('role', 'menu');
  const item = (label, fn, cls = '') => { const b = el('button', `v-menu-item ${cls}`, label); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.addEventListener('click', () => { box.remove(); fn(); }); return b; };
  box.append(
    item('🔗  Copy patient link', async () => {
      const v = getVisit(visit.id);
      if (!v?.patient) { toast('Open the visit first so the patient version is written.'); return; }
      await navigator.clipboard.writeText(await shareLink(v)).catch(() => {});
      toast('Patient link copied');
    }),
    item('⤴  Share…', () => shareDialog(getVisit(visit.id) || visit)),
    item('🗑  Delete', () => {
      if (!confirm('Delete this visit from this device? This cannot be undone.')) return;
      deleteVisit(visit.id);
      toast('Visit deleted');
      onDelete?.();
    }, 'danger'),
  );
  document.body.append(box);
  const r = anchor.getBoundingClientRect();
  box.style.top = `${r.bottom + window.scrollY + 6}px`;
  box.style.left = `${Math.max(12, r.right + window.scrollX - box.offsetWidth)}px`;
  setTimeout(() => document.addEventListener('click', function off(e) { if (!box.contains(e.target)) { box.remove(); document.removeEventListener('click', off); } }), 0);
}

// ---- List ---------------------------------------------------------------------------

function renderList() {
  document.title = 'Visits · CareBridge.ai';
  const visits = listVisits();
  const root = main();
  root.replaceChildren();
  const head = el('div', 'v-list-head');
  head.append(el('h1', 'v-h1', 'Visits'));
  root.append(head);
  if (!visits.length) {
    const empty = el('div', 'v-empty');
    empty.innerHTML = '<span>🩺</span><p><b>No visits yet.</b></p><p>Start a visit with Saathi. When you tap Stop, the summary appears here.</p><a class="v-cta" href="/">Start a visit</a>';
    root.append(empty);
    return;
  }
  let lastDay = '';
  let group;
  for (const visit of visits) {
    const day = dayLabel(visit.createdAt);
    if (day !== lastDay) {
      lastDay = day;
      root.append(el('h2', 'v-day', day));
      group = el('ul', 'v-rows');
      root.append(group);
    }
    const row = el('li', 'v-row');
    const open = el('a', 'v-row-main');
    open.href = `visit.html#id=${visit.id}`;
    const icon = el('span', 'v-row-icon', '🩺');
    const text = el('span', 'v-row-text');
    const meta = el('span', 'v-row-meta');
    meta.append(`${timeOf(visit.createdAt)} · ${pair(visit)}${visit.durationMs ? ` · ${minutes(visit.durationMs)}` : ''}`);
    if (visit.prescription?.length) meta.append(` · ${visit.prescription.length} ${visit.prescription.length === 1 ? 'medicine' : 'medicines'}`);
    if (!visit.summary) { meta.append(' · '); meta.append(el('u', '', 'Generate summary')); }
    text.append(el('b', '', titleOf(visit)), meta);
    open.append(icon, text);
    const more = el('button', 'v-more', '•••');
    more.type = 'button';
    more.setAttribute('aria-label', `More for ${titleOf(visit)}`);
    more.addEventListener('click', (event) => { event.stopPropagation(); menu(more, visit, { onDelete: renderList }); });
    row.append(open, more);
    group.append(row);
  }
}

// ---- One visit -----------------------------------------------------------------------

let view = { mode: 'doctor', tab: 'summary' };
let speaking = null;

function stopReading() {
  speaking?.abort();
  speaking = null;
  document.querySelectorAll('.v-listen').forEach((b) => { b.classList.remove('on'); b.querySelector('.v-listen-label').textContent = b.dataset.label; });
}

async function readAloud(button, lines, language) {
  if (speaking) { stopReading(); return; }
  enableSound();
  const controller = new AbortController();
  speaking = controller;
  button.classList.add('on');
  button.querySelector('.v-listen-label').textContent = button.dataset.stop;
  try {
    const clips = lines.map((text) => post('/api/speak', { text, language, voice: 'female', pace: 0.9 }).then((v) => Uint8Array.from(atob(v.audio), (c) => c.charCodeAt(0)).buffer));
    clips.forEach((clip) => clip.catch(() => {}));
    for (let i = 0; i < clips.length; i++) {
      if (controller.signal.aborted) break;
      document.querySelectorAll('[data-say]').forEach((node) => node.classList.toggle('saying', Number(node.dataset.say) === i));
      await playSpeechAudio(await clips[i], { signal: controller.signal });
    }
  } catch (error) {
    if (error?.name !== 'AbortError') toast(error.message || 'Could not play the voice.');
  } finally {
    document.querySelectorAll('[data-say]').forEach((node) => node.classList.remove('saying'));
    if (speaking === controller) stopReading();
  }
}

function section(title, items, cls = '') {
  if (!items?.length) return null;
  const box = el('section', `v-sec ${cls}`);
  box.append(el('h3', '', title));
  const list = el('ul');
  list.append(...items.map((text) => el('li', '', text)));
  box.append(list);
  return box;
}

function shimmer() {
  const box = el('div', 'v-shimmer');
  box.innerHTML = '<p class="v-writing">✦ Writing the summary…</p><i></i><i></i><i></i><i></i><i></i>';
  return box;
}

function rxCards(rows, labels = LABELS, big = false) {
  if (!rows.length) return el('p', 'v-muted', labels.none);
  const list = el('ol', `v-rx${big ? ' big' : ''}`);
  list.append(...rows.map((r, i) => {
    const card = el('li', 'v-rx-card');
    const top = el('div', 'v-rx-top');
    top.append(el('span', 'v-rx-num', String(i + 1)), el('b', 'v-rx-name', r.name));
    if (r.dose) top.append(el('span', 'v-rx-dose', /when needed/.test(r.dose) ? r.dose.replace('when needed', labels.whenNeeded) : doseIn(r.dose, labels)));
    const grid = el('div', 'v-rx-slots');
    for (const s of SLOTS) {
      const on = r.slots?.includes(s.key);
      const cell = el('div', `v-slot${on ? ' on' : ''}`);
      cell.append(el('span', 'v-slot-icon', s.icon), el('span', 'v-slot-label', labels[s.key] || s.label), el('span', 'v-slot-pill', on ? '💊' : '—'));
      grid.append(cell);
    }
    const foot = el('div', 'v-rx-foot');
    if (r.food) foot.append(el('span', `v-chip ${r.food}`, r.food === 'before' ? `🍽 ${labels.before}` : `🍛 ${labels.after}`));
    if (r.days) foot.append(el('span', 'v-chip days', `📅 ${r.days} ${labels.days}`));
    card.append(top, grid);
    if (foot.childElementCount) card.append(foot);
    return card;
  }));
  return list;
}

function listenButton(labels, lines, language) {
  const button = el('button', 'v-listen');
  button.type = 'button';
  button.dataset.label = `🔊 ${labels.listen}`;
  button.dataset.stop = `■ ${labels.stop}`;
  button.innerHTML = '<span class="v-listen-wave" aria-hidden="true"><i></i><i></i><i></i><i></i></span><span class="v-listen-label"></span>';
  button.querySelector('.v-listen-label').textContent = button.dataset.label;
  button.addEventListener('click', () => readAloud(button, lines, language));
  return button;
}

// Patient view: same for the doctor's "Patient view" and for the shared link.
function patientView({ lines, rxLines, labels, rows, language, title, date, shared = false }) {
  const wrap = el('div', 'v-patient');
  wrap.lang = language.split('-')[0];
  const head = el('div', 'v-p-head');
  head.append(el('p', 'v-p-eyebrow', labels.title), el('h2', 'v-p-title', title));
  if (date) head.append(el('p', 'v-p-date', new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })));
  const all = [...lines, ...rxLines];
  head.append(listenButton(labels, all, language));
  wrap.append(head);
  const said = el('section', 'v-p-sec');
  said.append(el('h3', '', `🩺 ${labels.summary}`));
  const list = el('ul', 'v-p-lines');
  list.append(...lines.map((line) => el('li', '', line)));
  lines.forEach((_, i) => { list.children[i].dataset.say = i; });
  said.append(list);
  const meds = el('section', 'v-p-sec');
  meds.append(el('h3', '', `💊 ${labels.medicines}`), rxCards(rows, labels, true));
  meds.querySelectorAll('.v-rx-card').forEach((card, i) => { card.dataset.say = lines.length + i; });
  wrap.append(said, meds);
  if (shared) wrap.append(el('p', 'v-p-from', labels.from));
  return wrap;
}

function doctorSummary(visit, onEdited) {
  const s = visit.summary;
  const box = el('div', 'v-doc-sum');
  const bar = el('div', 'v-readbar');
  const words = [s.overview, ...s.reported, ...s.findings, ...s.plan, ...s.followUp, ...s.warnings].join(' ').split(/\s+/).length;
  bar.append(el('span', 'v-readtime', `💡 ${Math.max(1, Math.round(words / 200))} min read`), el('span', 'v-ai', s.rules ? 'Basic summary (AI was unavailable)' : '✦ AI draft · review before sharing'));
  const tools = el('span', 'v-tools');
  const copy = el('button', 'v-tool', '⧉ Copy');
  copy.type = 'button';
  copy.addEventListener('click', async () => { await navigator.clipboard.writeText(plainSummary(getVisit(visit.id))).catch(() => {}); toast('Summary copied'); });
  const edit = el('button', 'v-tool', '✎ Edit');
  edit.type = 'button';
  edit.addEventListener('click', () => { box.classList.toggle('editing'); const on = box.classList.contains('editing'); box.querySelectorAll('li, .v-overview').forEach((n) => { n.contentEditable = on ? 'plaintext-only' : 'false'; }); edit.textContent = on ? '✓ Done' : '✎ Edit'; if (!on) onEdited(readEdits(box, s)); });
  const redo = el('button', 'v-tool', '↻ Rewrite');
  redo.type = 'button';
  redo.addEventListener('click', async () => { updateVisit(visit.id, { summary: null, patient: null }); renderVisit(visit.id); });
  tools.append(edit, copy, redo);
  bar.append(tools);
  box.append(bar);
  box.append(safetyBox(safetyOf(getVisit(visit.id) || visit)));
  if (s.warnings.length) box.append(section('⚠ Warnings', s.warnings, 'warn'));
  if (s.overview) box.append(el('p', 'v-overview', s.overview));
  for (const [title, items, key] of [['What the patient reported', s.reported, 'reported'], ['Findings', s.findings, 'findings'], ['Plan and advice', s.plan, 'plan'], ['Follow-up and pending', s.followUp, 'followUp'], ['For the patient (simple words)', s.patient, 'patient']]) {
    const sec = section(title, items);
    if (sec) { sec.dataset.key = key; box.append(sec); }
  }
  return box;
}

function readEdits(box, s) {
  const next = { ...s, overview: $('.v-overview', box)?.textContent.trim() || s.overview };
  box.querySelectorAll('.v-sec[data-key]').forEach((sec) => { next[sec.dataset.key] = [...sec.querySelectorAll('li')].map((li) => li.textContent.trim()).filter(Boolean); });
  return next;
}

function plainSummary(visit) {
  const s = visit.summary;
  const block = (t, items) => (items?.length ? `\n${t}\n${items.map((i) => `• ${i}`).join('\n')}` : '');
  return `${s.title}\n${new Date(visit.createdAt).toLocaleString('en-IN')}\n\n${s.overview}${block('Warnings', s.warnings)}${block('Reported', s.reported)}${block('Findings', s.findings)}${block('Plan', s.plan)}${block('Follow-up', s.followUp)}${block('Prescription', (visit.prescription || []).map(rxEnglish))}`;
}

function transcriptView(visit) {
  const list = el('ol', 'v-talk');
  for (const e of visit.log) {
    if (!e.side) { list.append(el('li', 'v-sys', e.text)); continue; }
    const item = el('li', `v-msg side-${e.side}${e.markedWrong ? ' wrong' : ''}`);
    item.append(el('p', 'v-who', e.side === 'a' ? `🩺 Doctor · ${LANGS[e.language]?.name}` : `🙂 Patient · ${LANGS[e.language]?.name}`),
      Object.assign(el('p', 'v-said', e.text), { lang: e.language.split('-')[0] }),
      Object.assign(el('p', 'v-heard', `→ ${e.translation}`), { lang: e.targetLanguage.split('-')[0] }));
    list.append(item);
  }
  return list;
}

async function renderVisit(id) {
  stopReading();
  let visit = getVisit(id);
  const root = main();
  if (!visit) {
    root.replaceChildren(Object.assign(el('div', 'v-empty'), { innerHTML: '<span>🔎</span><p><b>This visit is not on this device.</b></p><p>It may have been deleted, or it was recorded on another device.</p><a class="v-cta" href="visit.html">All visits</a>' }));
    return;
  }
  document.title = `${titleOf(visit)} · CareBridge.ai`;
  root.replaceChildren();
  const back = el('a', 'v-back', '← All visits');
  back.href = 'visit.html';
  const top = el('div', 'v-top');
  const titles = el('div', 'v-titles');
  const h1 = el('h1', 'v-title', titleOf(visit));
  const chips = el('div', 'v-chips');
  chips.append(el('span', 'v-chip', `${dayLabel(visit.createdAt).split(',')[0]} · ${timeOf(visit.createdAt)}`), el('span', 'v-chip', pair(visit)));
  if (visit.durationMs) chips.append(el('span', 'v-chip', `⏱ ${minutes(visit.durationMs)}`));
  const titleEdit = el('button', 'v-title-edit', '✎');
  titleEdit.type = 'button';
  titleEdit.title = 'Edit the title';
  titleEdit.setAttribute('aria-label', 'Edit the title');
  const editTitle = () => {
    h1.contentEditable = 'plaintext-only';
    h1.classList.add('editing');
    h1.focus();
    getSelection().selectAllChildren(h1);
  };
  const saveTitle = () => {
    if (h1.contentEditable !== 'plaintext-only') return;
    h1.contentEditable = 'false';
    h1.classList.remove('editing');
    const text = h1.textContent.replace(/\s+/g, ' ').trim().slice(0, 90);
    const current = getVisit(id);
    if (!text || !current?.summary) { h1.textContent = titleOf(current || visit); return; }
    if (text === current.summary.title) return;
    updateVisit(id, { summary: { ...current.summary, title: text } });
    document.title = `${text} · CareBridge.ai`;
    refreshPatient(id);
  };
  titleEdit.addEventListener('click', editTitle);
  h1.addEventListener('dblclick', editTitle);
  h1.addEventListener('blur', saveTitle);
  h1.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); h1.blur(); }
    if (event.key === 'Escape') { h1.textContent = titleOf(getVisit(id)); h1.contentEditable = 'false'; h1.classList.remove('editing'); }
  });
  const titleRow = el('div', 'v-title-row');
  titleRow.append(h1, titleEdit);
  titles.append(titleRow, chips);
  const actions = el('div', 'v-actions');
  const share = el('button', 'v-share-btn', '⤴ Share with patient');
  share.type = 'button';
  share.addEventListener('click', () => shareDialog(getVisit(id)));
  const more = el('button', 'v-more', '•••');
  more.type = 'button';
  more.setAttribute('aria-label', 'More');
  more.addEventListener('click', (event) => { event.stopPropagation(); menu(more, visit, { onDelete: () => { location.hash = ''; } }); });
  actions.append(share, more);
  top.append(titles, actions);

  const modes = el('div', 'v-modes');
  modes.setAttribute('role', 'tablist');
  for (const [key, label] of [['doctor', '🩺 Doctor view'], ['patient', `🙂 Patient view · ${LANGS[visit.patientLanguage]?.native}`]]) {
    const b = el('button', 'v-mode', label);
    b.type = 'button';
    b.setAttribute('aria-selected', String(view.mode === key));
    b.addEventListener('click', () => { view.mode = key; stopReading(); renderVisit(id); });
    modes.append(b);
  }
  const body = el('div', 'v-body');
  const modeRow = el('div', 'v-mode-row');
  const sync = el('span', 'v-sync');
  sync.id = 'v-sync';
  modeRow.append(modes, sync);
  root.append(back, top, modeRow, body);
  showSync(refreshing.has(id) ? 'busy' : 'idle');

  if (!visit.summary || !visit.patient) {
    body.append(shimmer());
    try {
      visit = visit.summary ? await makePatient(visit) : await writeSummary(visit);
    } catch (error) {
      body.replaceChildren(el('p', 'v-muted', `The summary could not be written: ${error.message}`));
      return;
    }
    if (location.hash !== `#id=${id}`) return; // moved on meanwhile
    h1.textContent = titleOf(visit);
    document.title = `${titleOf(visit)} · CareBridge.ai`;
  }

  body.replaceChildren();
  if (view.mode === 'patient') {
    const p = visit.patient;
    body.append(patientView({ lines: p.lines, rxLines: p.rxLines, labels: { ...p.labels, ...rxWords(visit.patientLanguage) }, rows: visit.prescription || [], language: visit.patientLanguage, title: p.title || visit.summary.title }));
    const note = el('p', 'v-muted v-center', 'This is what the patient sees when you share the link. Tap Read aloud to play it to them now.');
    body.append(note);
    return;
  }
  const tabs = el('div', 'v-tabs');
  tabs.setAttribute('role', 'tablist');
  const panes = {
    summary: () => doctorSummary(visit, (edited) => {
      visit = updateVisit(id, { summary: edited });
      refreshPatient(id);
      renderVisit(id);
    }),
    prescription: () => rxEditor(id),
    notes: () => {
      const area = el('textarea', 'v-notes');
      area.value = visit.notes || '';
      area.placeholder = 'No notes were written during this visit.';
      area.addEventListener('input', () => { visit = updateVisit(id, { notes: area.value }); });
      return area;
    },
    transcript: () => transcriptView(visit),
  };
  const labels = { summary: '✦ Summary', prescription: `💊 Prescription${visit.prescription?.length ? ` (${visit.prescription.length})` : ''}`, notes: '✍️ My notes', transcript: '💬 Transcript' };
  for (const key of Object.keys(panes)) {
    const b = el('button', 'v-tab', labels[key]);
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(view.tab === key));
    b.addEventListener('click', () => { view.tab = key; renderVisit(id); });
    tabs.append(b);
  }
  body.append(tabs, panes[view.tab]());
}

// ---- Keep the patient version in step with the doctor's edits ------------------------------

const refreshing = new Map();
function showSync(stateName) {
  const node = document.getElementById('v-sync');
  if (!node) return;
  node.dataset.state = stateName;
  node.textContent = stateName === 'busy' ? 'Updating patient version…' : stateName === 'done' ? '✓ Patient version updated' : '';
}

function refreshPatient(id, delay = 0) {
  clearTimeout(refreshing.get(id)?.timer);
  const entry = { timer: null };
  refreshing.set(id, entry);
  showSync('busy');
  entry.timer = setTimeout(async () => {
    try {
      const visit = getVisit(id);
      if (visit?.summary) await makePatient(visit);
    } catch { /* keep the older patient version */ }
    if (refreshing.get(id) !== entry) return; // a newer edit is on its way
    refreshing.delete(id);
    showSync('done');
    setTimeout(() => { if (!refreshing.has(id)) showSync('idle'); }, 2500);
    if (view.mode === 'patient' && location.hash === `#id=${id}`) renderVisit(id);
  }, delay);
}

// ---- Prescription editor (doctor view) ------------------------------------------------------

function rxEditor(id) {
  const wrap = el('div', 'v-rx-edit');
  const list = el('ol', 'v-rx');
  const rows = () => getVisit(id)?.prescription || [];
  let checks = safetyBox(safetyOf(getVisit(id)));
  const recheck = () => { const fresh = safetyBox(safetyOf(getVisit(id))); checks.replaceWith(fresh); checks = fresh; };
  const save = (next, quick = false) => {
    updateVisit(id, { prescription: next });
    recheck();
    const tab = document.querySelectorAll('.v-tab')[1];
    if (tab) tab.textContent = `💊 Prescription${next.length ? ` (${next.length})` : ''}`;
    refreshPatient(id, quick ? 300 : 1200);
  };
  const draw = () => {
    list.replaceChildren(...rows().map((r, i) => {
      const card = el('li', 'v-rx-card editable');
      const top = el('div', 'v-rx-top');
      const name = Object.assign(el('input', 'v-in name'), { value: r.name || '', placeholder: 'Medicine', ariaLabel: 'Medicine name' });
      const dose = Object.assign(el('input', 'v-in dose'), { value: r.dose || '', placeholder: 'Dose', ariaLabel: 'Dose' });
      const del = el('button', 'v-rx-del', '✕');
      del.type = 'button';
      del.setAttribute('aria-label', `Remove ${r.name}`);
      del.addEventListener('click', () => { const next = rows().filter((_, j) => j !== i); save(next, true); draw(); });
      const edit = (key, value) => { const next = rows().map((row, j) => (j === i ? { ...row, [key]: value } : row)); save(next); };
      name.addEventListener('input', () => edit('name', name.value.trim()));
      dose.addEventListener('input', () => edit('dose', dose.value.trim()));
      top.append(el('span', 'v-rx-num', String(i + 1)), name, dose, del);
      const grid = el('div', 'v-rx-slots');
      for (const slot of SLOTS) {
        const on = r.slots?.includes(slot.key);
        const cell = el('button', `v-slot${on ? ' on' : ''}`);
        cell.type = 'button';
        cell.setAttribute('aria-pressed', String(Boolean(on)));
        cell.append(el('span', 'v-slot-icon', slot.icon), el('span', 'v-slot-label', slot.label), el('span', 'v-slot-pill', on ? '💊' : '—'));
        cell.addEventListener('click', () => {
          const slots = new Set(rows()[i].slots || []);
          slots.has(slot.key) ? slots.delete(slot.key) : slots.add(slot.key);
          edit('slots', SLOTS.map((x) => x.key).filter((k) => slots.has(k)));
          draw();
        });
        grid.append(cell);
      }
      const foot = el('div', 'v-rx-foot');
      for (const [key, label] of [['before', '🍽 Before food'], ['after', '🍛 After food']]) {
        const chip = el('button', `v-chip ${key} toggle${r.food === key ? ' on' : ''}`, label);
        chip.type = 'button';
        chip.setAttribute('aria-pressed', String(r.food === key));
        chip.addEventListener('click', () => { edit('food', rows()[i].food === key ? '' : key); draw(); });
        foot.append(chip);
      }
      const days = el('label', 'v-days');
      const daysIn = Object.assign(el('input', 'v-in days'), { type: 'number', min: 0, max: 365, value: r.days || '', placeholder: '–' });
      daysIn.addEventListener('input', () => edit('days', Math.max(0, Math.min(365, Number(daysIn.value) || 0)) || null));
      days.append('📅 ', daysIn, ' days');
      foot.append(days);
      card.append(top, grid, foot);
      return card;
    }));
    if (!rows().length) list.append(el('li', 'v-muted', 'No medicines yet.'));
  };
  const add = el('button', 'v-rx-add', '＋ Add medicine');
  add.type = 'button';
  add.addEventListener('click', () => {
    save([...rows(), { name: '', dose: '', slots: [], food: '', days: null }], true);
    draw();
    list.querySelector('.v-rx-card:last-child .v-in.name')?.focus();
  });
  const hint = el('p', 'v-muted v-rx-hint', 'Changes save automatically and update the patient view.');
  draw();
  wrap.append(hint, checks, list, add);
  return wrap;
}

// ---- Shared link (patient's phone) --------------------------------------------------------

async function renderShared(data) {
  document.body.classList.add('shared');
  document.getElementById('v-nav').hidden = true;
  document.title = `${data.L?.title || 'Your visit summary'} · CareBridge.ai`;
  const rows = (data.x || []).map((r) => ({ name: r.n, dose: r.o, slots: r.s, food: r.f, days: r.d }));
  main().replaceChildren(patientView({ lines: data.s || [], rxLines: data.r || [], labels: { ...LABELS, ...data.L, ...rxWords(data.l) }, rows, language: data.l || 'en-IN', title: data.t, date: data.d, shared: true }));
}

function askPin(token) {
  document.body.classList.add('shared');
  document.getElementById('v-nav').hidden = true;
  const box = el('form', 'v-pin-gate');
  box.innerHTML = '<span class="v-lock">🔒</span><h1>Your visit summary</h1><p>Enter the 4-digit PIN your doctor gave you.</p><input inputmode="numeric" maxlength="4" autocomplete="one-time-code" aria-label="PIN"><button>Open</button><p class="v-pin-err" role="alert" hidden>That PIN did not work. Please try again.</p>';
  const input = $('input', box);
  box.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await renderShared(await openSealed(token, input.value.trim()));
    } catch {
      $('.v-pin-err', box).hidden = false;
      input.value = '';
      input.focus();
      box.classList.remove('shake'); void box.offsetWidth; box.classList.add('shake');
    }
  });
  main().replaceChildren(box);
  input.focus();
}

// ---- Router -------------------------------------------------------------------------------

async function route() {
  const hash = location.hash.slice(1);
  document.querySelector('.v-menu')?.remove();
  if (hash.startsWith('p=')) {
    try { await renderShared(await unpackShare(hash.slice(2))); } catch { main().replaceChildren(el('p', 'v-muted', 'This link is incomplete. Ask your doctor to send it again.')); }
  } else if (hash.startsWith('k=')) {
    askPin(hash.slice(2));
  } else if (hash.startsWith('id=')) {
    view = { mode: 'doctor', tab: view.tab || 'summary' };
    await renderVisit(hash.slice(3));
  } else {
    renderList();
  }
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', route);
route();
