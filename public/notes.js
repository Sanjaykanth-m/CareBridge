// Saathi Notes: a doctor-only side panel during the visit.
// Tabs: Prescription (default), My notes, Transcript, Summary (filled at the end).
// Nothing here talks to the microphone or the server: it only reads the
// conversation log and keeps what the doctor writes in memory for the summary.

const SLOTS = [
  { key: 'morning', icon: '☀️', label: 'Morning' },
  { key: 'afternoon', icon: '🌤', label: 'Afternoon' },
  { key: 'night', icon: '🌙', label: 'Night' },
];
const FOOD = [
  { key: 'before', label: 'Before food' },
  { key: 'after', label: 'After food' },
];
const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fourteen: 14, fifteen: 15, twenty: 20, thirty: 30, a: 1 };

const notes = { rx: [], text: '', suggestions: [], dismissed: new Set(), open: false, tab: 'rx', seen: 0 };
let opts = {};
let uid = 0;
const noteItems = new WeakMap();
const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
const cap = (word) => word.charAt(0).toUpperCase() + word.slice(1);
const num = (word) => (/^\d+$/.test(word) ? Number(word) : WORDS[word.toLowerCase()] ?? null);

// ---- Reading prescriptions --------------------------------------------------
// Understands spoken English ("twice a day after food for five days") and the
// shorthand doctors write ("1-0-1", "BD", "TDS", "HS", "SOS", "AC/PC", "x5d").

// Words that are never a medicine name: timing, meals and speech filler.
const NOT_NAME = new Set(('uh um umm hmm ok okay so and then also take give start continue plus please the a an it this that ' +
  'morning afternoon evening night bedtime dinner breakfast lunch food meal meals before after with empty stomach daily once twice thrice ' +
  'for days day week weeks month months tablet tablets tab tabs capsule capsules dose doses times time when if needed check review come back ' +
  'od bd bid tds tid qid hs sos ac pc yes no fine good').split(' '));

const FILLER = /^(?:uh+|um+|okay|ok|so|and|then|also|take|tab(?:let)?s?\.?|cap(?:sule)?s?\.?|syp\.?|syrup|inj\.?|give|start|continue|plus|one)\s+/i;

function slotsOf(part) {
  const grid = /(?:^|[^\d])([01½])\s*-\s*([01½])\s*-\s*([01½])(?!\s*-?\s*\d)/.exec(part);
  if (grid) return SLOTS.map((s, i) => (grid[i + 1] !== '0' ? s.key : null)).filter(Boolean);
  if (/\b(?:qid|qds|four times)\b/.test(part)) return ['morning', 'afternoon', 'night'];
  if (/\b(?:tds|tid|thrice|three times)\b/.test(part)) return ['morning', 'afternoon', 'night'];
  if (/\b(?:bd|bid|twice|two times)\b/.test(part)) return ['morning', 'night'];
  const named = SLOTS.map((s) => s.key).filter((k) => new RegExp(`\\b${k === 'night' ? '(?:night|bedtime|hs|evening|dinner)' : k === 'morning' ? '(?:morning|breakfast)' : '(?:afternoon|lunch)'}\\b`).test(part));
  if (named.length) return named;
  if (/\b(?:od|once|one time|daily|a day)\b/.test(part)) return ['morning'];
  return [];
}

function foodOf(part) {
  if (/\b(?:ac|empty stomach)\b|\bbefore\b[^.]{0,14}\b(?:food|meals?|breakfast|lunch|dinner|eating)\b/.test(part)) return 'before';
  if (/\b(?:pc)\b|\b(?:after|with)\b[^.]{0,14}\b(?:food|meals?|breakfast|lunch|dinner|eating)\b/.test(part)) return 'after';
  return '';
}

function daysOf(part) {
  const re = /(?:[x×]\s*(\d+)\s*(d|days?|w|wks?|weeks?|m|months?)?\b)|(?:\b(for\s+)?(\d+|one|two|three|four|five|six|seven|eight|nine|ten|fourteen|fifteen|twenty|thirty|a)\s*(d|days?|w|wks?|weeks?|months?)\b)/g;
  for (const m of part.matchAll(re)) {
    if (m[4] === 'a' && !m[3]) continue; // "twice a day" is a frequency, not a duration
    if (/\b(?:after|in|within|every|next)\s*$/.test(part.slice(0, m.index))) continue; // "check sugar after two weeks" is not a course length
    const n = m[1] ? Number(m[1]) : num(m[4]);
    if (!n) continue;
    const unit = (m[2] || m[5] || 'd')[0];
    return String(unit === 'w' ? n * 7 : unit === 'm' ? n * 30 : n);
  }
  return '';
}

function doseOf(part) {
  const d = /(\d+(?:\.\d+)?|½|half|one|two|a)\s*(mg|mcg|ml|tablets?|tabs?|capsules?|caps?|drops?|puffs?|spoons?|teaspoons?|tsp|sachets?|units?)\b/.exec(part);
  if (!d) return '';
  const amount = d[1] === 'a' || d[1] === 'one' ? '1' : d[1] === 'two' ? '2' : d[1] === 'half' ? '½' : d[1];
  return `${amount} ${d[2].replace(/^tabs?$/, 'tablet').replace(/^caps?$/, 'capsule').replace(/^tsp$/, 'teaspoon')}`;
}

function rowOf(part, knownName = '') {
  const lower = part.toLowerCase().trim();
  let name = knownName;
  let rest = lower;
  if (!name) {
    // Unknown medicine: the words before the first number or timing word.
    const cleaned = lower.replace(FILLER, '').replace(FILLER, '');
    const head = /^([a-z][a-z.\-]*(?:\s+[a-z][a-z.\-]*){0,2}?)(?=\s*(?:\d|[x×]\d|\b(?:od|bd|bid|tds|tid|qid|hs|sos|ac|pc|once|twice|thrice|daily|morning|night|before|after|for|every|at)\b|$))/.exec(cleaned);
    if (!head) return null;
    const words = head[1].split(/\s+/);
    if (NOT_NAME.has(words[0]) || words.every((w) => NOT_NAME.has(w))) return null;
    words[0] = snapName(words[0]);
    name = words.map(cap).join(' ');
    rest = cleaned.slice(head[0].length);
  } else {
    rest = lower.slice(lower.indexOf(name.toLowerCase()) + name.length);
  }
  const strength = /^\s*(\d{1,4}(?:\.\d+)?)\s*(mg|mcg|ml|g)?\b(?!\s*(?:-|days?|d\b|weeks?|times?|tablets?|tabs?))/.exec(rest);
  const restAfter = strength ? rest.slice(strength[0].length) : rest;
  let dose = doseOf(restAfter);
  if (/\bsos\b|when needed|if needed|as needed/.test(lower)) dose = [dose, 'when needed'].filter(Boolean).join(' · ');
  return {
    name: cap(name.toLowerCase()).replace(/\b\w/g, (c) => c.toUpperCase()) + (strength ? ` ${strength[1]}${strength[2] ? ` ${strength[2]}` : ''}` : ''),
    dose,
    slots: slotsOf(lower),
    food: foodOf(lower),
    days: daysOf(restAfter),
  };
}

function knownIn(lower) {
  const found = [];
  for (const name of opts.medicines || []) {
    const re = new RegExp(`\\b${name}\\b`, 'gi');
    let m;
    while ((m = re.exec(lower))) found.push({ name, index: m.index });
  }
  const generic = new Set(['antibiotic', 'steroid', 'vitamin', 'painkiller', 'inhaler', 'ointment', 'antacid', 'iron', 'calcium', 'insulin', 'ors']);
  const named = found.filter((f) => !generic.has(f.name));
  return (named.length ? named : found).sort((a, b) => a.index - b.index);
}

// Conversation lines: only known medicine names become suggestions.
export function parseMedicines(raw) {
  const lower = spokenNumbers((opts.asciiDigits ? opts.asciiDigits(raw) : raw).replace(/\s+/g, ' ')).toLowerCase();
  const list = knownIn(lower);
  return list.map(({ name, index }, i) => rowOf(lower.slice(index, list[i + 1]?.index ?? lower.length), name)).filter(Boolean);
}

// Speech gives "six fifty" or "forty": turn spoken numbers into digits.
const ONES = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS_W = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
export function spokenNumbers(text) {
  return text.replace(/\b(?:(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)(?:[\s-]+(?:and\s+)?|\b))+/gi, (match, offset, full) => {
    const words = match.toLowerCase().split(/[\s-]+/).filter((w) => w && w !== 'and');
    // "six fifty one tablet": the last small number is the count, not part of the strength.
    const next = full.slice(offset + match.length);
    let tail = '';
    if (words.length > 1 && ONES[words.at(-1)] !== undefined && ONES[words.at(-1)] < 10 && /^\s*(?:tablets?|tabs?|capsules?|caps?|spoons?|teaspoons?|drops?|puffs?|sachets?)\b/i.test(next)) {
      tail = ` ${ONES[words.pop()]} `;
    }
    if (words.length === 1 && ONES[words[0]] !== undefined && ONES[words[0]] < 10) return match; // "one tablet" stays readable
    let total = 0; let current = 0; let lastSmall = null;
    for (const w of words) {
      if (w in ONES) { current += ONES[w]; lastSmall = ONES[w]; }
      else if (w in TENS_W) {
        // "six fifty" = 650
        if (lastSmall !== null && current === lastSmall && current < 10) current = current * 100 + TENS_W[w]; else current += TENS_W[w];
        lastSmall = null;
      } else if (w === 'hundred') { current = (current || 1) * 100; lastSmall = null; }
      else if (w === 'thousand') { total += (current || 1) * 1000; current = 0; lastSmall = null; }
    }
    return tail ? `${total + current}${tail}` : `${total + current}${/\s$/.test(match) ? ' ' : ''}`;
  });
}

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]; row[0] = i;
    for (let j = 1; j <= b.length; j++) { const keep = row[j]; row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = keep; }
  }
  return row[b.length];
}

// "Pentop" heard for "Pantop": snap to a known medicine when it is one letter or two away.
function snapName(word) {
  const w = word.toLowerCase();
  if (w.length < 4) return word;
  let best = null;
  for (const m of opts.medicines || []) {
    if (m.includes(' ')) continue;
    const d = editDistance(w, m);
    if (d <= (m.length >= 6 ? 2 : 1) && (!best || d < best.d)) best = { m, d };
  }
  return best ? cap(best.m) : word;
}

// Typed or dictated by the doctor: any medicine name, several per line.
export function parsePrescription(raw) {
  const text = spokenNumbers((opts.asciiDigits ? opts.asciiDigits(raw) : raw).replace(/\s+/g, ' ').trim());
  const segments = text.split(/\s*(?:[,;\n]|\.\s+|\band then\b|\bthen\b|\band\b(?=\s+(?:tab|cap|syp|syrup|inj|[a-z]{3,}\s+\d)))\s*/i).filter((x) => x && /[a-z]/i.test(x));
  // Glue pieces that carry no medicine ("after food", "for 5 days") onto the one before.
  const merged = [];
  for (const seg of segments) {
    const lower = seg.toLowerCase();
    const first = lower.replace(/^[^a-z0-9]+/, '').split(/\s+/)[0] || '';
    const bare = /^(?:and\s+)?(?:\d|[x×]\d|(?:od|bd|bid|tds|tid|qid|hs|sos|ac|pc|once|twice|thrice|daily|morning|afternoon|night|before|after|with|for|every|at|empty|when|if|as|a day|per day)\b)/.test(lower)
      || (NOT_NAME.has(first) && !knownIn(lower).length);
    if (bare && merged.length) merged[merged.length - 1] += ` ${seg}`; else merged.push(seg);
  }
  const rows = [];
  for (const seg of merged) {
    const lower = seg.toLowerCase();
    const known = knownIn(lower);
    if (known.length > 1) {
      known.forEach(({ name, index }, i) => { const r = rowOf(lower.slice(index, known[i + 1]?.index ?? lower.length), name); if (r) rows.push(r); });
    } else {
      const r = known.length ? rowOf(lower.slice(known[0].index), known[0].name) : rowOf(seg);
      if (r) rows.push(r);
    }
  }
  return rows;
}

export function configureNotes(o) { opts = o; }

// Best reading: a fast AI model finds the medicines; our own rules re-check the
// timing words in each medicine's part of the sentence. Rules alone if AI is slow.
export async function readPrescription(raw) {
  const text = spokenNumbers((opts.asciiDigits ? opts.asciiDigits(raw) : raw).replace(/\s+/g, ' ').trim());
  let ai = null;
  try {
    const response = await fetch('/api/prescription', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }), signal: AbortSignal.timeout?.(5000),
    });
    if (response.ok) ai = (await response.json()).medicines;
  } catch { /* fall back to rules */ }
  if (!ai?.length) return parsePrescription(text);
  const lower = text.toLowerCase();
  const positions = ai.map((m) => {
    const word = m.name.toLowerCase().split(/\s+/)[0];
    let at = lower.indexOf(word);
    if (at < 0) {
      const near = (lower.match(/[a-z]{3,}/g) || []).find((w) => editDistance(w, word) <= (word.length >= 6 ? 2 : 1));
      at = near ? lower.indexOf(near) : -1;
    }
    return at;
  });
  const rows = ai.map((m, i) => {
    const start = positions[i];
    const ends = positions.filter((p) => p > start).sort((a, b) => a - b);
    const part = start >= 0 ? lower.slice(start, ends[0] ?? lower.length) : '';
    const ruleSlots = part ? slotsOf(part) : [];
    const name = snapName(m.name.split(/\s+/)[0]) + m.name.split(/\s+/).slice(1).map((w) => ` ${cap(w)}`).join('');
    return {
      name: `${name.length <= 3 ? name.toUpperCase() : cap(name)}${m.strength ? ` ${m.strength}` : ''}`.trim(),
      dose: [m.dose, m.whenNeeded ? 'when needed' : ''].filter(Boolean).join(' · '),
      slots: ruleSlots.length ? ruleSlots : m.slots,
      food: m.food || (part && foodOf(part)) || '',
      days: m.days ? String(m.days) : (part && daysOf(part)) || '',
    };
  });
  // A known medicine the AI skipped still gets a row from the rules.
  const have = rows.map((r) => r.name.toLowerCase().split(/\s+/)[0]);
  for (const r of parsePrescription(text)) {
    const first = r.name.toLowerCase().split(/\s+/)[0];
    if (knownIn(first).length && !have.some((h) => h === first || editDistance(h, first) <= 1)) rows.push(r);
  }
  return rows;
}

function rowKey(row) { return `${row.name}|${row.slots.join(',')}|${row.food}|${row.days}`.toLowerCase(); }

// ---- DOM ---------------------------------------------------------------------

function build() {
  const pill = el('button', 'notes-pill');
  pill.id = 'notes-pill';
  pill.type = 'button';
  pill.setAttribute('aria-controls', 'notes-panel');
  pill.setAttribute('aria-expanded', 'false');
  pill.innerHTML = '<span class="np-dot" aria-hidden="true"></span><span class="np-label">Notes</span><span class="np-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><span class="np-badge" hidden></span>';
  pill.addEventListener('click', () => setOpen(!notes.open));

  const panel = el('aside', 'notes-panel');
  panel.id = 'notes-panel';
  panel.setAttribute('aria-label', 'Doctor notes');
  panel.innerHTML = `
    <header class="nt-head">
      <div><p class="nt-eyebrow">Only the doctor sees this</p><h2>Visit notes</h2>
        <p class="nt-live"><span class="np-dot" aria-hidden="true"></span><span class="nt-live-text">Taking notes live</span><span class="np-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span></p></div>
      <button type="button" class="nt-close" aria-label="Close notes">✕</button>
    </header>
    <nav class="nt-tabs" role="tablist">
      <button role="tab" data-tab="rx" type="button"><i aria-hidden="true">💊</i>Prescription<b class="nt-count" hidden></b></button>
      <button role="tab" data-tab="notes" type="button"><i aria-hidden="true">✍️</i>My notes</button>
      <button role="tab" data-tab="talk" type="button"><i aria-hidden="true">💬</i>Transcript</button>
    </nav>
    <div class="nt-body">
      <section class="nt-pane" data-pane="rx">
        <div class="rx-quick">
          <button type="button" class="rx-add">＋ Add medicine</button>
          <button type="button" class="rx-mode rx-mic" aria-label="Speak the prescription" title="Speak the prescription">🎙</button>
          <button type="button" class="rx-mode rx-type" aria-label="Type the prescription" title="Type the prescription">⌨️</button>
        </div>
        <div class="rx-dictate" hidden>
          <div class="rx-dict-live">
            <span class="rx-dict-mic" aria-hidden="true">🎙</span>
            <span class="rx-dict-wave" aria-hidden="true">${'<i></i>'.repeat(14)}</span>
          </div>
          <p class="rx-dict-title">Listening… say the medicines</p>
          <p class="rx-dict-sub">Interpreting is paused. The patient hears nothing.</p>
          <p class="rx-dict-eg">e.g. “Dolo 650 twice a day after food for 5 days, and Pantop 40 before breakfast for a week”</p>
          <div class="rx-dict-buttons"><button type="button" class="rx-dict-done">✓ Done</button><button type="button" class="rx-dict-cancel">Cancel</button></div>
        </div>
        <form class="rx-typebox" hidden>
          <input class="rx-type-input" autocomplete="off" spellcheck="false" placeholder="Dolo 650 1-0-1 PC x5d" aria-label="Type a prescription">
          <button type="submit" class="rx-type-go">Add</button>
          <p class="rx-type-hint">Write it your way: <b>1-0-1</b> · <b>OD/BD/TDS</b> · <b>HS</b> · <b>SOS</b> · <b>AC/PC</b> · <b>x5d</b>. Several medicines? Separate with commas.</p>
        </form>
        <p class="rx-status" role="status" hidden></p>
        <div class="nt-suggest" hidden></div>
        <div class="rx-safety" aria-live="polite" hidden></div>
        <ol class="rx-list"></ol>
        <p class="rx-empty">No medicines yet. Add one, speak 🎙 or type ⌨️, or tap a ⚡ suggestion when Saathi hears one.</p>
      </section>
      <section class="nt-pane" data-pane="notes" hidden>
        <button type="button" class="nt-dict" aria-pressed="false"><span aria-hidden="true">🎙</span> Speak a note</button>
        <div class="rx-dictate nt-dictate" hidden>
          <div class="rx-dict-live">
            <span class="rx-dict-mic" aria-hidden="true">🎙</span>
            <span class="rx-dict-wave" aria-hidden="true">${'<i></i>'.repeat(14)}</span>
          </div>
          <p class="rx-dict-title">Listening… speak your note</p>
          <p class="rx-dict-sub">Interpreting is paused. The patient hears nothing.</p>
          <p class="rx-dict-eg">e.g. “BP 130 by 85, throat is red, review blood sugar next visit”</p>
          <div class="rx-dict-buttons"><button type="button" class="rx-dict-done">✓ Done</button><button type="button" class="rx-dict-cancel">Cancel</button></div>
        </div>
        <p class="nt-status" role="status" hidden></p>
        <textarea class="nt-text" rows="10" placeholder="Type, or tap 🎙 Speak a note. BP, observations, tests to order, follow-up date…"></textarea>
        <p class="nt-hint">Saved for the end-of-visit summary. Never spoken to the patient.</p>
      </section>
      <section class="nt-pane" data-pane="talk" hidden>
        <ol class="nt-log"></ol>
        <p class="nt-log-empty">The conversation will appear here as Saathi interprets.</p>
      </section>
    </div>`;
  panel.querySelector('.nt-close').addEventListener('click', () => setOpen(false));
  panel.querySelectorAll('.nt-tabs button').forEach((button) => button.addEventListener('click', () => setTab(button.dataset.tab)));
  panel.querySelector('.rx-add').addEventListener('click', () => {
    addRow({ name: '', dose: '', slots: [], food: '', days: '' }, true);
  });
  panel.querySelector('.rx-mic').addEventListener('click', () => (dictating ? stopDictation() : beginDictation('rx')));
  panel.querySelector('.nt-dict').addEventListener('click', () => (dictating ? stopDictation() : beginDictation('notes')));
  panel.querySelectorAll('.nt-dictate .rx-dict-done').forEach((b) => b.addEventListener('click', () => stopDictation()));
  panel.querySelectorAll('.nt-dictate .rx-dict-cancel').forEach((b) => b.addEventListener('click', () => stopDictation(true)));
  panel.querySelector('.rx-type').addEventListener('click', () => toggleType());
  panel.querySelector('.rx-dictate:not(.nt-dictate) .rx-dict-done').addEventListener('click', () => stopDictation());
  panel.querySelector('.rx-dictate:not(.nt-dictate) .rx-dict-cancel').addEventListener('click', () => stopDictation(true));
  panel.querySelector('.rx-typebox').addEventListener('submit', (event) => { event.preventDefault(); submitTyped(); });
  const area = panel.querySelector('.nt-text');
  area.addEventListener('input', () => { notes.text = area.value; });
  panel.addEventListener('keydown', (event) => {
    event.stopPropagation(); // typing here never reaches the app's shortcuts
    if (event.key === 'Escape') setOpen(false);
  });
  document.body.append(pill, panel);
}

function setOpen(open) {
  if (!open && dictating) stopDictation();
  notes.open = open;
  document.body.classList.toggle('notes-open', open);
  $p().classList.toggle('open', open);
  $pill().setAttribute('aria-expanded', String(open));
  if (open) {
    setTab(notes.tab);
    notes.seen = notes.suggestions.length;
    badge();
  } else {
    $pill().focus({ preventScroll: true });
  }
  opts.onOpenChange?.(open);
}

function setTab(tab) {
  notes.tab = tab;
  const panel = $p();
  panel.querySelectorAll('.nt-tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  panel.querySelectorAll('.nt-pane').forEach((p) => { p.hidden = p.dataset.pane !== tab; });
  if (tab === 'talk') panel.querySelector('.nt-body').scrollTop = 1e6;
}

const $p = () => document.getElementById('notes-panel');
const $pill = () => document.getElementById('notes-pill');

function badge() {
  const fresh = notes.suggestions.length - notes.seen;
  const b = $pill().querySelector('.np-badge');
  b.hidden = fresh <= 0 || notes.open;
  b.textContent = fresh > 0 ? `⚡ ${fresh}` : '';
  $pill().classList.toggle('has-new', fresh > 0 && !notes.open);
  const count = $p().querySelector('.nt-count');
  count.hidden = !notes.rx.length;
  count.textContent = notes.rx.length;
  $p().querySelector('.rx-empty').hidden = notes.rx.length > 0;
}

function chip(label, on, onClick, extraClass = '') {
  const b = el('button', `rx-chip ${extraClass}`, label);
  b.type = 'button';
  b.setAttribute('aria-pressed', String(on));
  b.addEventListener('click', onClick);
  return b;
}

function addRow(data, focus = false) {
  const row = { id: ++uid, ...data, slots: [...data.slots] };
  notes.rx.push(row);
  renderRx();
  if (focus) $p().querySelector(`.rx-item[data-id="${row.id}"] .rx-name`)?.focus();
  return row;
}

// ---- Quick add: speak or type --------------------------------------------------

let dictating = false;

function status(text, tone = '') {
  const box = $p().querySelector('.rx-status');
  box.hidden = !text;
  box.textContent = text;
  box.dataset.tone = tone;
}

function addParsed(rows, heard) {
  if (!rows.length) {
    status(heard ? `I heard “${heard}” but couldn’t find a medicine in it. Try “Dolo 650 1-0-1 PC x5d”.` : 'I couldn’t find a medicine. Try “Dolo 650 1-0-1 PC x5d”.', 'warn');
    return;
  }
  const added = rows.map((r) => addRow(r));
  renderSuggestions();
  status(`✓ Added ${added.length} ${added.length === 1 ? 'medicine' : 'medicines'}. Check and edit below.`, 'ok');
  for (const r of added) $p().querySelector(`.rx-item[data-id="${r.id}"]`)?.classList.add('fresh');
}

function toggleType(force) {
  const box = $p().querySelector('.rx-typebox');
  const show = force ?? box.hidden;
  box.hidden = !show;
  $p().querySelector('.rx-type').setAttribute('aria-pressed', String(show));
  if (show) { if (dictating) stopDictation(true); box.querySelector('input').focus(); }
}

async function submitTyped() {
  const input = $p().querySelector('.rx-type-input');
  const text = input.value.trim();
  if (!text) return;
  status('Reading…');
  const english = await (opts.toEnglish ? opts.toEnglish(text) : text);
  const rows = await readPrescription(english);
  addParsed(rows, '');
  if (rows.length) input.value = '';
  input.focus();
}

// One dictation at a time: into the prescription ('rx') or into My notes ('notes').
const DICT = {
  rx: { button: '.rx-mic', card: '.rx-dictate:not(.nt-dictate)' },
  notes: { button: '.nt-dict', card: '.nt-dictate' },
};

function noteStatus(text, tone = '') {
  const box = $p().querySelector('.nt-status');
  box.hidden = !text;
  box.textContent = text;
  box.dataset.tone = tone;
}

async function beginDictation(kind = 'rx') {
  toggleType(false);
  status('');
  noteStatus('');
  const button = $p().querySelector(DICT[kind].button);
  button.disabled = true;
  const ok = await opts.startDictation?.();
  button.disabled = false;
  if (!ok) { (kind === 'rx' ? status : noteStatus)('The microphone isn’t ready yet. Try again in a moment.', 'warn'); return; }
  dictating = kind;
  button.setAttribute('aria-pressed', 'true');
  $p().querySelector(DICT[kind].card).hidden = false;
  $p().classList.add('dictating');
}

async function stopDictation(cancel = false) {
  if (!dictating) return;
  const kind = dictating;
  dictating = false;
  $p().querySelector(DICT[kind].button).setAttribute('aria-pressed', 'false');
  $p().querySelector(DICT[kind].card).hidden = true;
  $p().classList.remove('dictating');
  const say = kind === 'rx' ? status : noteStatus;
  if (!cancel) say('Writing it down…');
  const text = await opts.finishDictation?.(cancel);
  if (cancel) { say(''); return; }
  if (!text) { say('I didn’t hear anything. Tap 🎙 and speak again.', 'warn'); return; }
  if (kind === 'notes') {
    const area = $p().querySelector('.nt-text');
    let line = text.trim().replace(/\s*,\s*/g, ', ').replace(/[,\s]+$/, '').replace(/([^.!?])$/, '$1.');
    // Speech-to-text sometimes Capitalises Every Word: calm it down, keep acronyms (BP, ECG).
    const words = line.split(/\s+/);
    if (words.filter((w) => /^[A-Z][a-z]/.test(w)).length > words.length * 0.6) line = words.map((w, i) => (i && /^[A-Z][a-z]/.test(w) ? w.toLowerCase() : w)).join(' ');
    line = line.replace(/^./, (c) => c.toUpperCase());
    area.value = area.value.trim() ? `${area.value.replace(/\s+$/, '')}\n${line}` : line;
    notes.text = area.value;
    area.scrollTop = area.scrollHeight;
    say('✓ Added to your notes. Edit freely.', 'ok');
    return;
  }
  say('Reading the prescription…');
  addParsed(await readPrescription(text), text);
}

function renderRx() {
  const list = $p().querySelector('.rx-list');
  list.replaceChildren(...notes.rx.map((row, i) => {
    const item = el('li', 'rx-item');
    item.dataset.id = row.id;
    const top = el('div', 'rx-top');
    const n = el('span', 'rx-num', String(i + 1));
    const name = el('input', 'rx-name');
    name.placeholder = 'Medicine name';
    name.value = row.name;
    name.setAttribute('aria-label', 'Medicine name');
    name.addEventListener('input', () => { row.name = name.value; safetySoon(); });
    const dose = el('input', 'rx-dose');
    dose.placeholder = 'Dose';
    dose.value = row.dose;
    dose.setAttribute('aria-label', 'Dose');
    dose.addEventListener('input', () => { row.dose = dose.value; safetySoon(); });
    const del = el('button', 'rx-del', '✕');
    del.type = 'button';
    del.setAttribute('aria-label', `Remove ${row.name || 'medicine'}`);
    del.addEventListener('click', () => { notes.rx = notes.rx.filter((r) => r !== row); renderRx(); renderSuggestions(); });
    top.append(n, name, dose, del);

    const when = el('div', 'rx-line');
    when.append(el('span', 'rx-label', 'When'), ...SLOTS.map((s) => chip(`${s.icon} ${s.label}`, row.slots.includes(s.key), (e) => {
      row.slots = row.slots.includes(s.key) ? row.slots.filter((k) => k !== s.key) : SLOTS.map((x) => x.key).filter((k) => k === s.key || row.slots.includes(k));
      e.currentTarget.setAttribute('aria-pressed', String(row.slots.includes(s.key)));
      safetySoon();
    })));
    const food = el('div', 'rx-line');
    food.append(el('span', 'rx-label', 'Food'), ...FOOD.map((f) => chip(f.label, row.food === f.key, () => {
      row.food = row.food === f.key ? '' : f.key;
      food.querySelectorAll('.rx-chip').forEach((b, k) => b.setAttribute('aria-pressed', String(row.food === FOOD[k].key)));
    })));
    const days = el('div', 'rx-line');
    const minus = el('button', 'rx-step', '−');
    const plus = el('button', 'rx-step', '+');
    minus.type = plus.type = 'button';
    minus.setAttribute('aria-label', 'Fewer days');
    plus.setAttribute('aria-label', 'More days');
    const count = el('input', 'rx-days');
    count.inputMode = 'numeric';
    count.value = row.days;
    count.placeholder = '–';
    count.setAttribute('aria-label', 'Number of days');
    count.addEventListener('input', () => { row.days = count.value.replace(/\D/g, ''); count.value = row.days; });
    const step = (d) => { row.days = String(Math.max(1, (Number(row.days) || 0) + d)); count.value = row.days; };
    minus.addEventListener('click', () => step(-1));
    plus.addEventListener('click', () => step(1));
    days.append(el('span', 'rx-label', 'Days'), minus, count, plus);
    item.append(top, when, food, days);
    return item;
  }));
  badge();
  renderSafety();
}

// Safety checks from our medicine data (allergy, same medicine twice, daily
// maximum, pregnancy). Shown above the list; the rows involved get a red edge.
let safetyTimer = null;
function safetySoon() {
  clearTimeout(safetyTimer);
  safetyTimer = setTimeout(renderSafety, 350);
}
function renderSafety() {
  const box = $p()?.querySelector('.rx-safety');
  if (!box || !opts.safety) return;
  const warnings = opts.safety(notes.rx);
  notes.warnings = warnings;
  box.hidden = !warnings.length;
  box.replaceChildren(...warnings.map((w) => {
    const item = el('p', `rx-warn ${w.level}`);
    item.append(el('span', 'rx-warn-icon', w.level === 'high' ? '⛔' : '⚠️'), el('span', '', w.text));
    return item;
  }));
  const flagged = new Set(warnings.flatMap((w) => w.rows));
  $p().querySelectorAll('.rx-item').forEach((item, i) => item.classList.toggle('flagged', flagged.has(i)));
}

function describe(row) {
  const parts = [row.dose, row.slots.length ? row.slots.map((k) => SLOTS.find((s) => s.key === k).icon).join(' ') : '',
    row.food ? (row.food === 'before' ? 'before food' : 'after food') : '', row.days ? `${row.days} days` : ''].filter(Boolean);
  return parts.join(' · ');
}

function renderSuggestions() {
  const box = $p().querySelector('.nt-suggest');
  const open = notes.suggestions.filter((s) => !notes.dismissed.has(s.key) && !notes.rx.some((r) => rowKey(r) === s.key));
  box.hidden = !open.length;
  box.replaceChildren(...(open.length ? [el('p', 'nt-suggest-title', '⚡ Heard in the conversation')] : []), ...open.map((s) => {
    const card = el('div', 'nt-sug');
    const text = el('div', 'nt-sug-text');
    text.append(el('b', '', s.row.name), el('span', '', describe(s.row) || s.source));
    const add = el('button', 'nt-sug-add', '＋ Add');
    add.type = 'button';
    add.addEventListener('click', () => { addRow(s.row); renderSuggestions(); });
    const skip = el('button', 'nt-sug-skip', '✕');
    skip.type = 'button';
    skip.setAttribute('aria-label', `Dismiss ${s.row.name}`);
    skip.addEventListener('click', () => { notes.dismissed.add(s.key); renderSuggestions(); });
    card.append(text, add, skip);
    return card;
  }));
}

// ---- Public ------------------------------------------------------------------

export function initNotes(options) {
  opts = options;
  build();
  renderRx();
}

// Tiny live waveform on the pill and panel, fed by the voice level the app already measures.
let smooth = 0;
let loop = 0;
function tick() {
  const target = Math.min(1, opts.level?.() || 0);
  smooth += (target - smooth) * (target > smooth ? 0.5 : 0.15);
  const value = smooth.toFixed(3);
  $pill()?.style.setProperty('--lv', value);
  $p()?.style.setProperty('--lv', value);
  const paused = Boolean(opts.paused?.());
  $pill()?.classList.toggle('is-paused', paused);
  $p()?.classList.toggle('is-paused', paused);
  const label = $p()?.querySelector('.nt-live-text');
  if (label) label.textContent = dictating === 'rx' ? 'Listening to your prescription' : dictating === 'notes' ? 'Listening to your note' : paused ? 'Paused' : 'Taking notes live';
  loop = requestAnimationFrame(tick);
}

// Called for each interpreted message.
export function notesEntry(entry) {
  if (!document.getElementById('notes-panel') || !entry.side) return;
  const log = $p().querySelector('.nt-log');
  const item = el('li', `nt-msg side-${entry.side}`);
  item.append(el('p', 'nt-who', `${entry.side === 'a' ? '🩺 Doctor' : '🙂 Patient'}`),
    Object.assign(el('p', 'nt-said', entry.text), { lang: entry.language.split('-')[0] }),
    Object.assign(el('p', 'nt-heard', entry.translation), { lang: entry.targetLanguage.split('-')[0] }));
  log.append(item);
  noteItems.set(entry, item);
  safetySoon(); // an allergy or pregnancy may just have been mentioned
  $p().querySelector('.nt-log-empty').hidden = true;
  if (notes.open && notes.tab === 'talk') $p().querySelector('.nt-body').scrollTop = 1e6;

  // Medicine lines the doctor said become one-tap suggestions.
  if (entry.side !== 'a') return;
  const english = entry.language === 'en-IN' ? entry.text : entry.targetLanguage === 'en-IN' ? entry.translation : entry.text;
  for (const row of parseMedicines(english)) {
    const key = rowKey(row);
    if (notes.suggestions.some((s) => s.key === key)) continue;
    notes.suggestions.push({ key, row, source: english });
  }
  renderSuggestions();
  badge();
}

export function notesMarkedWrong(entry) {
  noteItems.get(entry)?.classList.add('wrong');
}

export function showNotesPill(show) {
  $pill()?.classList.toggle('show', show);
  cancelAnimationFrame(loop);
  if (show) loop = requestAnimationFrame(tick);
  if (!show && notes.open) setOpen(false);
}

// Raw state, for saving a visit in progress and putting it back after a reload.
export function notesSnapshot() {
  return { rx: notes.rx.map((r) => ({ ...r })), text: notes.text, dismissed: [...notes.dismissed] };
}
export function restoreNotes(saved) {
  if (!saved) return;
  notes.rx = Array.isArray(saved.rx) ? saved.rx.map((r) => ({ ...r })) : [];
  notes.text = String(saved.text || '');
  notes.dismissed = new Set(saved.dismissed || []);
  const area = $p()?.querySelector('.nt-text');
  if (area) area.value = notes.text;
  renderRx();
}

export function getNotes() {
  return {
    prescription: notes.rx.filter((r) => r.name.trim()).map((r) => ({ ...r, summary: describe(r) })),
    text: notes.text.trim(),
  };
}

export { describe as describeMedicine, SLOTS };
