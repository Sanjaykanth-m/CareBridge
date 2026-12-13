// "Under the hood": a small live panel that shows what CareBridge does on
// every turn beyond the APIs (timings, locked terms, safety checks, fallbacks),
// plus a hidden demo menu that simulates a Sarvam outage so the fallbacks can
// be seen working. Opened from the ⚙ button in the header.

const OUTAGE_KEY = 'carebridge-outage';
const SHOW_KEY = 'carebridge-hood';
const OUTAGES = [
  ['stt', 'Speech-to-text', 'Azure Speech if set up, else typing'],
  ['translate', 'Translation (main model)', 'Azure Translator if set up, else Sarvam Mayura'],
  ['translate-backup', 'Translation (backup model)', 'Turn this on too for a full outage'],
  ['tts', 'Voice (Bulbul)', 'Azure voice if set up, else browser voice or text card'],
];

const events = [];
const totals = { turns: 0, stt: [], translate: [], tts: [], locked: 0, checks: 0, fallbacks: 0, retries: 0 };

// The ⚙ demo tools are for presenting only: hidden unless the page was opened
// with ?demo=1 (kept for this tab) or Shift+D was pressed. ?demo=0 turns it off.
const DEMO_KEY = 'carebridge-demo';
{
  const q = new URLSearchParams(location.search).get('demo');
  if (q === '1') sessionStorage.setItem(DEMO_KEY, '1');
  if (q === '0') sessionStorage.removeItem(DEMO_KEY);
}
export function demoMode() { return sessionStorage.getItem(DEMO_KEY) === '1'; }

export function outageHeader() {
  if (!demoMode()) return '';
  try { return (JSON.parse(localStorage.getItem(OUTAGE_KEY) || '[]') || []).join(','); } catch { return ''; }
}

function outages() {
  try { return new Set(JSON.parse(localStorage.getItem(OUTAGE_KEY) || '[]')); } catch { return new Set(); }
}

// kind: stt | translate | tts | check | safety | fallback | lock | info
export function hood(kind, text, { ms = null, tone = '' } = {}) {
  if (kind === 'stt' && ms != null) { totals.stt.push(ms); totals.turns++; }
  if (kind === 'translate' && ms != null) totals.translate.push(ms);
  if (kind === 'tts' && ms != null) totals.tts.push(ms);
  if (kind === 'safety' || kind === 'check') totals.checks++;
  if (kind === 'fallback') totals.fallbacks++;
  events.push({ kind, text, ms, tone, at: Date.now() });
  if (events.length > 80) events.shift();
  render();
}

// A small pill that says a backup provider is speaking or listening.
let pillTimer = null;
export function backupPill(text) {
  let pill = document.getElementById('backup-pill');
  if (!pill) {
    pill = el('div', 'backup-pill');
    pill.id = 'backup-pill';
    pill.setAttribute('role', 'status');
    document.body.append(pill);
  }
  // Several backups in one turn read as one pill: "Backup (Azure): listening · translation · voice".
  const [, what, who] = /^Backup (\w+)(?: model)? \((.+)\)$/.exec(text) || [];
  if (what && pill.dataset.who === who && !pill.hidden) {
    const parts = new Set(pill.dataset.parts.split(',')); parts.add(what);
    pill.dataset.parts = [...parts].join(',');
  } else {
    pill.dataset.who = who || '';
    pill.dataset.parts = what || '';
  }
  pill.textContent = what ? `🛟 Backup (${who}): ${pill.dataset.parts.split(',').join(' · ')}` : `🛟 ${text}`;
  pill.hidden = false;
  clearTimeout(pillTimer);
  pillTimer = setTimeout(() => { pill.hidden = true; }, 9000);
}

export function hoodLocked(count) {
  totals.locked += count;
}

const ICON = { stt: '🎙', translate: '🌐', tts: '🔊', check: '🧪', safety: '⛔', fallback: '🛟', lock: '🔒', info: '•' };
const median = (list) => {
  if (!list.length) return '–';
  const sorted = [...list].sort((a, b) => a - b);
  return `${(sorted[Math.floor(sorted.length / 2)] / 1000).toFixed(1)} s`;
};

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function render() {
  const panel = document.getElementById('hood');
  if (!panel || panel.hidden) return;
  const stats = panel.querySelector('.hood-stats');
  stats.replaceChildren(...[
    ['Turns', String(totals.turns)],
    ['Hear', median(totals.stt)],
    ['Translate', median(totals.translate)],
    ['Voice', median(totals.tts)],
    ['Locked terms', String(totals.locked)],
    ['Checks', String(totals.checks)],
    ['Fallbacks', String(totals.fallbacks)],
  ].map(([label, value]) => { const b = el('div', 'hood-stat'); b.append(el('b', '', value), el('span', '', label)); return b; }));
  const list = panel.querySelector('.hood-log');
  list.replaceChildren(...events.slice(-40).reverse().map((e) => {
    const item = el('li', `hood-ev ${e.kind} ${e.tone}`);
    item.append(el('span', 'hood-ic', ICON[e.kind] || '•'), el('span', 'hood-tx', e.text));
    if (e.ms != null) item.append(el('span', 'hood-ms', `${e.ms} ms`));
    return item;
  }));
  if (!events.length) list.append(el('li', 'hood-empty', 'Start talking: every step of each turn shows here.'));
}

function setShown(shown) {
  const panel = document.getElementById('hood');
  panel.hidden = !shown;
  localStorage.setItem(SHOW_KEY, shown ? '1' : '');
  document.getElementById('hood-toggle').setAttribute('aria-checked', String(shown));
  render();
}

export function initHood() {
  const actions = document.querySelector('.agent-top-actions');
  if (!actions || document.getElementById('gear')) return;
  const gear = el('button', 'gear-button', '⚙');
  gear.id = 'gear';
  gear.type = 'button';
  gear.title = 'Under the hood and demo tools';
  gear.setAttribute('aria-label', 'Under the hood and demo tools');
  gear.setAttribute('aria-expanded', 'false');
  actions.prepend(gear);
  gear.hidden = !demoMode();

  const menu = el('div', 'gear-menu');
  menu.id = 'gear-menu';
  menu.hidden = true;
  menu.innerHTML = `
    <button type="button" class="gear-row" id="hood-toggle" role="switch" aria-checked="false">
      <span><b>🔍 Under the hood</b><small>Timings, locked terms, checks and fallbacks, live</small></span><i class="gear-switch"></i>
    </button>
    <p class="gear-title">Demo: simulate a Sarvam outage</p>
    ${OUTAGES.map(([key, label, note]) => `<label class="gear-row"><span><b>${label}</b><small>${note}</small></span><input type="checkbox" data-outage="${key}"></label>`).join('')}
    <p class="gear-foot">Only affects this browser. Turn off before a real visit.</p>`;
  document.body.append(menu);
  const sync = () => {
    const on = outages();
    menu.querySelectorAll('[data-outage]').forEach((box) => { box.checked = on.has(box.dataset.outage); });
    gear.classList.toggle('outage', on.size > 0);
  };
  sync();
  menu.addEventListener('change', (event) => {
    const box = event.target.closest('[data-outage]');
    if (!box) return;
    const on = outages();
    box.checked ? on.add(box.dataset.outage) : on.delete(box.dataset.outage);
    localStorage.setItem(OUTAGE_KEY, JSON.stringify([...on]));
    hood('info', on.size ? `Simulated outage: ${[...on].join(', ')}` : 'Simulated outage off', { tone: on.size ? 'warn' : '' });
    sync();
  });
  gear.addEventListener('click', (event) => {
    event.stopPropagation();
    menu.hidden = !menu.hidden;
    gear.setAttribute('aria-expanded', String(!menu.hidden));
    const r = gear.getBoundingClientRect();
    // Keep the whole menu on screen, also on a narrow phone.
    const width = menu.offsetWidth || 340;
    menu.style.top = `${r.bottom + 8}px`;
    menu.style.left = `${Math.max(12, Math.min(r.right - width, innerWidth - width - 12))}px`;
    menu.style.right = 'auto';
  });
  document.addEventListener('click', (event) => {
    if (!menu.hidden && !menu.contains(event.target) && event.target !== gear) { menu.hidden = true; gear.setAttribute('aria-expanded', 'false'); }
  });

  const panel = el('aside', 'hood');
  panel.id = 'hood';
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Under the hood');
  panel.innerHTML = '<header class="hood-head"><b>🔍 Under the hood</b><button type="button" class="hood-close" aria-label="Close">✕</button></header><div class="hood-stats"></div><ol class="hood-log"></ol>';
  document.body.append(panel);
  panel.querySelector('.hood-close').addEventListener('click', () => setShown(false));
  menu.querySelector('#hood-toggle').addEventListener('click', () => setShown(panel.hidden));
  if (demoMode() && localStorage.getItem(SHOW_KEY)) setShown(true);
  // Shift+D shows or hides the demo tools (not while typing).
  document.addEventListener('keydown', (event) => {
    if (!event.shiftKey || event.key.toLowerCase() !== 'd' || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    const on = !demoMode();
    on ? sessionStorage.setItem(DEMO_KEY, '1') : sessionStorage.removeItem(DEMO_KEY);
    gear.hidden = !on;
    if (!on) { menu.hidden = true; panel.hidden = true; }
  });
}
