// Medicine & number lock for machine translation.
// Before a line is translated, every medicine name (with its strength), dose
// code (1-0-1), amount with a unit (5 ml) and number is swapped for a locked
// token ⟦n⟧ that the translator copies through unchanged. After translation the
// exact original text is put back, so "Dolo 650, 2 tablets for 5 days" can
// never come out as a different medicine or number. If any token goes missing
// or is duplicated, the lock reports it and the caller retries or falls back.
// Shared by the server (/api/translate) and the unit tests.

import { BRANDS, GENERICS } from './data/medicines.js';

// Words that are both a brand's first word and ordinary English stay unlocked.
const TOO_COMMON = new Set(['pan', 'mox', 'met', 'p', 'ors', 'vicks', 'crocin advance']);

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

const names = new Set();
for (const [brand] of BRANDS) {
  const lower = brand.toLowerCase();
  names.add(lower.replace(/\s+\d[\d./]*(?:\s*\w*)?$/, '').trim() || lower);
  const first = lower.split(/[\s-]/)[0];
  if (first.length >= 4 && !TOO_COMMON.has(first)) names.add(first);
}
for (const generic of Object.keys(GENERICS)) names.add(generic);
for (const word of TOO_COMMON) names.delete(word);
names.add('ors');

const NAME_LIST = [...names].filter(Boolean).sort((a, b) => b.length - a.length).map(escape);
const DIGIT = '[0-9०-९০-৯੦-੯૦-૯୦-୯௦-௯౦-౯೦-೯൦-൯]';
const NUMBER = `${DIGIT}+(?:[.,/]${DIGIT}+)?`;
const UNIT = '(?:mg|mcg|ml|gm?|iu|units?|%|k)\\b';

// Order matters: a medicine with its strength first, then dose codes, then
// amounts with units, then any other number.
const LOCK = new RegExp([
  `\\b(?:${NAME_LIST.join('|')})(?:[\\s-]+(?:(?:sr|xl|cv|o|d|h|lc|ls|p|dt|ds|av|oz|gp)\\b[\\s-]*)?${NUMBER}(?:\\s*${UNIT})?)?(?![\\w])`,
  `\\b[0-2½](?:\\s*-\\s*[0-2½]){2,3}\\b`,
  `${NUMBER}\\s*${UNIT}`,
  NUMBER,
].join('|'), 'gi');

export const TOKEN = /⟦\s*(\d+)\s*⟧/g;

// Spoken English numbers and frequency words ("five days", "twice a day",
// "three times") become digits first, so they are locked like any number and
// cannot be changed by the translator. Digits read the same in every script.
const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const NUMBER_WORD = `(?:(?:${Object.keys(TENS).join('|')})(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|${UNITS.join('|')})`;
const COUNTED = '(?:days?|weeks?|months?|years?|hours?|hrs?|minutes?|mins?|times?|tablets?|tabs?|capsules?|caps?|pills?|ml|mg|drops?|spoons?|teaspoons?|tablespoons?|puffs?|sachets?|injections?|doses?|units?)';
const SPOKEN = new RegExp(`\\b(${NUMBER_WORD})(?=\\s+${COUNTED}\\b)`, 'gi');
function wordValue(words) {
  const [tens, unit] = words.toLowerCase().split(/[\s-]/);
  if (tens in TENS) return TENS[tens] + (unit ? UNITS.indexOf(unit) : 0);
  return UNITS.indexOf(tens);
}
export function digitizeSpoken(text) {
  return String(text)
    .replace(/\btwice\b/gi, '2 times')
    .replace(/\bthrice\b/gi, '3 times')
    .replace(/\bonce(?=\s+(?:a|per|every|in\s+a)\s+(?:day|week|month|night)\b|\s+daily\b|\s+weekly\b)/gi, '1 time')
    .replace(SPOKEN, (words) => String(wordValue(words)));
}

export function protect(text) {
  const terms = [];
  const masked = digitizeSpoken(text).replace(LOCK, (match) => {
    terms.push(match);
    return `⟦${terms.length}⟧`;
  });
  // Two tokens side by side ("Dolo 650 2 times") confuse the translator, which
  // then swaps their jobs; a comma between them keeps each one in its place.
  return { masked: masked.replace(/(⟦\d+⟧)\s+(?=⟦\d+⟧)/g, '$1, '), terms };
}

export function restore(translated, terms) {
  const seen = new Array(terms.length).fill(0);
  let unknown = 0;
  const text = String(translated).replace(TOKEN, (_, n) => {
    const index = Number(n) - 1;
    if (index < 0 || index >= terms.length) { unknown++; return ''; }
    seen[index]++;
    // Pad so neighbouring tokens never glue together ("Dolo 650" + "2").
    return ` ${terms[index]} `;
  });
  const missing = terms.filter((_, i) => seen[i] === 0);
  const repeated = terms.filter((_, i) => seen[i] > 1);
  const tidy = text.replace(/\s{2,}/g, ' ').replace(/\s+([,.;:!?।)\]])/g, '$1').replace(/([(\[])\s+/g, '$1').trim();
  return { text: tidy, ok: !missing.length && !repeated.length && !unknown, missing, repeated };
}

export function lockedNames() {
  return [...names];
}
