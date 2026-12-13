// Clinical safety checks on a prescription, using our own medicine data pack.
// Decision support only: every message says "check" and the doctor decides.
//   - allergy said in the visit vs the drug class prescribed
//   - the same medicine twice (Dolo + Crocin are both paracetamol)
//   - two NSAID painkillers together
//   - over the usual adult daily maximum (dose x times a day)
//   - pregnancy cautions
// Pure functions: used by the live Notes panel, the visit page and the tests.

import { BRANDS, GENERICS, ALLERGY_RULES, PREGNANCY_CLASS_CAUTION } from './data/medicines.js';

const norm = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9./ ]+/g, ' ').replace(/\s+/g, ' ').trim();

const BRAND_INDEX = BRANDS.map(([brand, ingredients]) => ({ brand, key: norm(brand), ingredients }));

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

// "Dolo 650" / "dolo" / "Paracetamol 500 mg" / "Augmentin" -> what is in it.
export function identify(name) {
  const key = norm(name);
  if (!key) return null;
  const words = key.split(' ');
  const strength = Number((key.match(/\b(\d+(?:\.\d+)?)\b/) || [])[1]) || null;
  // 1. Exact brand, or the brand family with the strength that was said.
  let hit = BRAND_INDEX.find((b) => b.key === key)
    || BRAND_INDEX.find((b) => strength && b.key.startsWith(`${words[0]} `) && b.key.includes(String(strength)))
    || BRAND_INDEX.find((b) => b.key === words.slice(0, 2).join(' '))
    || BRAND_INDEX.find((b) => b.key.split(' ')[0] === words[0] && words[0].length >= 4);
  if (hit) return { label: hit.brand, ingredients: hit.ingredients, matched: 'brand' };
  // 2. A generic name ("paracetamol 500").
  const generic = Object.keys(GENERICS).sort((a, b) => b.length - a.length).find((g) => key.startsWith(g) || key.includes(` ${g}`));
  if (generic) return { label: generic, ingredients: { [generic]: strength }, matched: 'generic' };
  // 3. A near miss of a brand word ("Pentop" -> Pantop).
  if (words[0].length >= 4) {
    let best = null;
    for (const b of BRAND_INDEX) {
      const first = b.key.split(' ')[0];
      if (first.length < 4) continue;
      const d = editDistance(words[0], first);
      if (d <= (first.length >= 7 ? 2 : 1) && (!best || d < best.d)) best = { b, d };
    }
    if (best) return { label: best.b.brand, ingredients: best.b.ingredients, matched: 'fuzzy' };
  }
  return null;
}

// "Did you mean" for a misheard name; null when it already matches well.
export function suggestName(name) {
  const found = identify(name);
  if (!found || found.matched !== 'fuzzy') return null;
  const strength = (norm(name).match(/\b\d+(?:\.\d+)?\b/) || [])[0];
  const family = found.label.replace(/\s+\d[\d./]*.*$/, '');
  return strength ? `${family} ${strength}` : found.label;
}

function unitsPerDose(dose) {
  const text = norm(dose);
  if (!text) return 1;
  if (/\bhalf\b|½/.test(text)) return 0.5;
  const m = text.match(/^(\d+(?:\.\d+)?)\s*(?:tab|tabs|tablet|tablets|cap|caps|capsule|capsules)?$/);
  return m ? Number(m[1]) : null; // "5 ml" or free text: unknown
}

// Allergies the patient mentioned ("I am allergic to penicillin"), skipping
// "no allergies" / "not allergic".
export function allergiesIn(text) {
  const found = [];
  for (const sentence of String(text || '').split(/(?<=[.!?\n])\s+/)) {
    if (!/\ballerg/i.test(sentence) || /\b(?:no|not|none|never|nil|without)\b[^.]{0,25}\ballerg|\ballerg\w*[^.]{0,15}\b(?:none|nil|no)\b/i.test(sentence)) continue;
    for (const rule of ALLERGY_RULES) if (rule.said.test(sentence) && !found.includes(rule)) found.push(rule);
  }
  return found;
}

export function pregnancyIn(text) {
  return /\b(?:pregnan(?:t|cy)|expecting a baby|months? pregnant|weeks? pregnant)\b/i.test(text || '')
    && !/\b(?:not|never|no)\s+(?:\w+\s+){0,2}pregnan/i.test(text || '');
}

const pretty = (g) => g.replace(/\b\w/g, (c) => c.toUpperCase());
const mg = (n) => `${Math.round(n).toLocaleString('en-IN')} mg`;

// rows: [{ name, dose, slots, food, days }]; context: visit text in English.
export function checkPrescription(rows, contextText = '') {
  const items = rows
    .map((row, index) => ({ row, index, info: identify(row.name) }))
    .filter((item) => item.row.name && item.info);
  const warnings = [];
  const add = (level, kind, text, rowsHit) => warnings.push({ level, kind, text, rows: rowsHit });

  // Allergy vs drug class.
  for (const rule of allergiesIn(contextText)) {
    for (const { row, index, info } of items) {
      for (const generic of Object.keys(info.ingredients)) {
        const classes = GENERICS[generic]?.class || [];
        const direct = rule.conflict.some((c) => c === `generic:${generic}` || classes.includes(c));
        const soft = (rule.caution || []).some((c) => classes.includes(c));
        if (direct) add('high', 'allergy', `Allergy: the patient said they are allergic to ${rule.label}. ${row.name} contains ${generic}${classes.includes(rule.conflict[0]) ? ` (${rule.conflict[0]})` : ''}. Check before prescribing.`, [index]);
        else if (soft) add('check', 'allergy', `Allergy: the patient said they are allergic to ${rule.label}. ${row.name} is a ${classes[0]}; a small cross-reaction risk. Check.`, [index]);
        if (direct || soft) break;
      }
    }
  }

  // The same ingredient in two rows, and two NSAIDs.
  const byGeneric = new Map();
  for (const item of items) for (const generic of Object.keys(item.info.ingredients)) {
    if (!byGeneric.has(generic)) byGeneric.set(generic, []);
    byGeneric.get(generic).push(item);
  }
  for (const [generic, list] of byGeneric) {
    if (list.length > 1) add('high', 'duplicate', `Same medicine twice: ${list.map((i) => i.row.name).join(' and ')} both contain ${generic}. Check the total dose.`, list.map((i) => i.index));
  }
  const nsaids = items.filter((i) => Object.keys(i.info.ingredients).some((g) => GENERICS[g]?.class.includes('nsaid') && g !== 'aspirin'));
  const nsaidGenerics = new Set(nsaids.flatMap((i) => Object.keys(i.info.ingredients).filter((g) => GENERICS[g]?.class.includes('nsaid'))));
  if (nsaids.length > 1 && nsaidGenerics.size > 1) add('check', 'duplicate', `Two NSAID painkillers together: ${nsaids.map((i) => i.row.name).join(' and ')}. Check.`, nsaids.map((i) => i.index));

  // Daily maximum: strength x tablets per dose x times a day, summed per ingredient.
  const totals = new Map();
  for (const { row, index, info } of items) {
    const units = unitsPerDose(row.dose);
    const times = /when needed/.test(row.dose || '') ? 0 : (row.slots || []).length;
    if (!units || !times) continue;
    for (const [generic, strength] of Object.entries(info.ingredients)) {
      if (!strength) continue;
      const t = totals.get(generic) || { mg: 0, rows: [] };
      t.mg += strength * units * times;
      t.rows.push(index);
      totals.set(generic, t);
    }
  }
  for (const [generic, t] of totals) {
    const max = GENERICS[generic]?.maxDailyMg;
    if (max && t.mg > max) add('high', 'dose', `Daily dose: ${pretty(generic)} adds up to ${mg(t.mg)} a day, above the usual adult maximum of ${mg(max)} (${GENERICS[generic].source}). Check.`, t.rows);
  }

  // Pregnancy.
  if (pregnancyIn(contextText)) {
    for (const { row, index, info } of items) {
      for (const generic of Object.keys(info.ingredients)) {
        const g = GENERICS[generic];
        const note = g?.pregnancy || g?.class.map((c) => PREGNANCY_CLASS_CAUTION[c]).find(Boolean);
        if (note) { add('check', 'pregnancy', `Pregnancy: ${row.name}. ${note}. Check.`, [index]); break; }
      }
    }
  }
  return warnings;
}

// Names to recognise in speech and typing (lowercase single words).
export function medicineWords() {
  const words = new Set();
  for (const [brand] of BRANDS) {
    const first = norm(brand).split(' ')[0];
    if (first.length >= 4 && /^[a-z]+$/.test(first)) words.add(first);
  }
  for (const generic of Object.keys(GENERICS)) if (/^[a-z]+$/.test(generic) && generic.length >= 4) words.add(generic);
  return [...words];
}

// What each number in a line means: "5 days" is a duration, "2 times" a
// frequency. The back-translation check uses it to catch a translation that
// keeps the numbers but swaps their jobs ("5 times a day for 2 days").
const NUM_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fourteen: 14, fifteen: 15, twenty: 20, thirty: 30 };
const NATIVE_ZERO = [0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66];
export function numberRoles(text) {
  const plain = String(text).toLowerCase()
    .replace(/[\u0966-\u096f\u09e6-\u09ef\u0a66-\u0a6f\u0ae6-\u0aef\u0b66-\u0b6f\u0be6-\u0bef\u0c66-\u0c6f\u0ce6-\u0cef\u0d66-\u0d6f]/g,
      (d) => String(d.charCodeAt(0) - NATIVE_ZERO.find((z) => d.charCodeAt(0) >= z && d.charCodeAt(0) <= z + 9)))
    .replace(/\btwice\b/g, '2 times').replace(/\bthrice\b/g, '3 times').replace(/\bonce\b/g, '1 times');
  const re = new RegExp(`(\\d+(?:\\.\\d+)?|\\b(?:${Object.keys(NUM_WORDS).join('|')})\\b)[\\s-]+(?:[a-z]+\\s+)?(days?|weeks?|months?|times?)\\b`, 'g');
  const roles = [];
  for (const [, n, unit] of plain.matchAll(re)) {
    roles.push([/^\d/.test(n) ? String(parseFloat(n)) : String(NUM_WORDS[n]), unit.startsWith('time') ? 'times' : unit.replace(/s$/, '')]);
  }
  return roles;
}

// Numbers whose job changed between the doctor's words and the back-translation.
export function swappedRoles(source, back) {
  const backRoles = numberRoles(back);
  const swapped = [];
  for (const [value, role] of numberRoles(source)) {
    const there = backRoles.filter(([v]) => v === value);
    if (there.length && !there.some(([, r]) => r === role)) swapped.push(`${value} ${role === 'times' ? 'times' : `${role}s`}`);
  }
  return swapped;
}
