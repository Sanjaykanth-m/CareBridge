const maxReadbackCharacters = 1_800;
const maxExcerptCharacters = 450;
const sentenceEnd = /[.!?。！？।॥؟][”’"'»)\]]*$/u;
const abbreviationEnd = /(?:\b(?:dr|mr|mrs|ms|prof|sr|jr|vs|no|e\.g|i\.e)\.|(?:\b[A-Z]\.)+)[”’"'»)\]]*$/i;
const sectionLimits = { family: 4, clinician: 4, questions: 2 };
const courtesyTurns = new Set([
  'hello', 'hi', 'good morning', 'good afternoon', 'thank you', 'thanks',
  'नमस्ते', 'नमस्कार', 'धन्यवाद', 'शुक्रिया',
  'வணக்கம்', 'நன்றி', 'மிக்க நன்றி',
  'ನಮಸ್ಕಾರ', 'ಧನ್ಯವಾದಗಳು',
]);

const normalForm = (text) => text.normalize('NFC').toLocaleLowerCase()
  .replace(/[\p{P}\p{Z}\s]+/gu, ' ').trim();

function isQuestionOnly(text) {
  const sentences = text.split(/(?<=[.?!।॥？؟])\s+/u);
  return sentences.every((sentence) => /[?？؟][”’"'\)\]]*$/u.test(sentence.trim()));
}

function sectionFor(turn, source) {
  if (turn.speaker === 'parent') return 'family';
  return isQuestionOnly(source) ? 'questions' : 'clinician';
}

function localizedItem(turn, position, language, source, translation) {
  const useTranslation = language !== turn.sourceLang && language === turn.targetLang && translation;
  return {
    text: useTranslation ? translation : source,
    position,
    speaker: turn.speaker,
    lang: useTranslation ? turn.targetLang : turn.sourceLang,
  };
}

function leadingExcerpt(text, language) {
  if (!Intl.Segmenter) return '';
  const segmenter = new Intl.Segmenter(language, { granularity: 'sentence' });
  let end = 0;
  let count = 0;
  for (const { segment, index } of segmenter.segment(text)) {
    const sentence = segment.trimEnd();
    const boundary = index + sentence.length;
    if (boundary > maxExcerptCharacters || !sentenceEnd.test(sentence)) break;
    // Sentence segmentation may put a boundary after titles such as Dr.
    // Continue through that piece until the sentence actually ends.
    if (abbreviationEnd.test(sentence)) continue;
    end = boundary;
    if (++count === 2) break;
  }
  return text.slice(0, end);
}

export function buildConversationSummary(turns, language) {
  const groups = { family: [], clinician: [], questions: [] };
  const seen = new Map(Object.keys(groups).map((key) => [key, new Set()]));
  turns.forEach((turn, position) => {
    const source = turn.source?.trim();
    const translation = turn.translation?.trim();
    if (!source || courtesyTurns.has(normalForm(source))) return;

    const key = sectionFor(turn, source);
    const signature = `${turn.sourceLang}:${source.normalize('NFC').replace(/\s+/gu, ' ')}`;
    if (seen.get(key).has(signature)) return;
    seen.get(key).add(signature);

    const excerpt = Math.max(source.length, translation?.length || 0) + 2 > maxReadbackCharacters;
    const sourceQuote = excerpt ? leadingExcerpt(source, turn.sourceLang) : source;
    const translatedQuote = excerpt && translation ? leadingExcerpt(translation, turn.targetLang) : translation;
    if (!sourceQuote || (translation && !translatedQuote)) return;

    const item = {
      ...localizedItem(turn, position, language, sourceQuote, translatedQuote),
      ...(excerpt ? { excerpt: true } : {}),
    };
    // Use both lengths so each language view selects the same turns. Never
    // cut inside a quote, which could remove a qualification or negation.
    const characters = Math.max(sourceQuote.length, translatedQuote?.length || 0) + 2;
    groups[key].push({ item, characters });
  });

  const sections = [];
  let remaining = maxReadbackCharacters;
  let included = 0;
  // Keep the opening family account and recent details. For clinician
  // remarks, favor the end of the visit, where follow-up is often discussed.
  const opening = groups.family.shift();
  groups.family.reverse();
  if (opening) groups.family.unshift(opening);
  groups.clinician.reverse();
  for (const [key, candidates] of Object.entries(groups)) {
    const items = [];
    const limit = sectionLimits[key];
    // Reserve room for a clinician remark when both sides contributed,
    // while allowing shorter family reports to fill the rest.
    const reserve = key === 'family' ? Math.min(600, groups.clinician[0]?.characters || 0) : 0;
    for (const { item, characters } of candidates) {
      if (items.length === limit) break;
      if (characters > remaining - reserve) continue;
      remaining -= characters;
      items.push(item);
    }
    if (!items.length) continue;
    included += items.length;
    items.sort((first, second) => first.position - second.position);
    sections.push({ key, items });
  }
  return { sections, omittedCount: turns.length - included };
}

export function buildDetailedVisitSummary(turns, language) {
  const groups = { family: [], clinician: [], questions: [] };
  let omittedCount = 0;
  turns.forEach((turn, position) => {
    const source = turn.source?.trim();
    if (!source || courtesyTurns.has(normalForm(source))) {
      omittedCount++;
      return;
    }
    // A repeated phrase can answer a different question. Preserve it and
    // its original position so the clinician can recover the context.
    const key = sectionFor(turn, source);
    groups[key].push({
      ...localizedItem(turn, position, language, source, turn.translation?.trim()),
      excerpt: false,
    });
  });
  const sections = Object.entries(groups)
    .filter(([, items]) => items.length)
    .map(([key, items]) => ({ key, items }));
  return { sections, omittedCount };
}
