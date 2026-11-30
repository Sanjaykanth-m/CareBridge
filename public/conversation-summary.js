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

const detailedSectionRules = {
  en: {
    questions: /^(?:please\s+)?(?:(?:can|could|would) you (?:tell|describe|explain)\b|(?:who|what|when|where|why|how|which) (?:can|could|do|does|did|is|are|has|have|will|should)\b)|(?:^|\band )tell (?:me|us) (?:about|whether|when|what|how)\b/i,
    history: /\b(?:age|years? old|months? old|weeks? old|days? old|since|ago|previously|began|started|onset|history|born|birth)\b|\bmy (?:name|(?:child|son|daughter)[’']s name) is\b/i,
    dailyLife: /\b(?:home|school|classroom|daycare|nursery|playtime|mealtimes?|everyday|daily life|while playing|during meals)\b/i,
    nextSteps: /\b(?:follow[ -]?up|next (?:step|visit|appointment|session)|come back|return (?:in|on|next|for)|see you (?:in|on|next)|(?:book|schedule|arrange) (?:an?|the|your|our) (?:appointment|visit|assessment|session)|(?:we|i) (?:will|can|should) (?:check|review|assess|reassess|monitor|refer|schedule|arrange|meet|see)\b)/i,
    qualification: /^(?:but\b|however\b|although\b|unless\b|except\b|instead\b|only (?:if|when|at|in)\b)/i,
  },
  hi: {
    questions: /^(?:क्या (?:आप|हमें|करना चाहिए|कर सकते हैं)|कब से|कैसे मदद)|बताइए/u,
    history: /उम्र|वर्ष|साल|महीन|सप्ताह|हफ़्त|हफ्त|दिन पहले|शुरू|जन्म/u,
    dailyLife: /घर पर|स्कूल|विद्यालय|कक्षा|खेलते समय|रोज़मर्रा|दैनिक/u,
    nextSteps: /अगली मुलाक़ात|अगली मुलाकात|अगली बार|अगले हफ्ते|फिर से आइए|दोबारा आइए|जाँच कराएँ|हम जाँच करेंगे|फ़ॉलो[ -]?अप|फॉलो[ -]?अप/u,
    qualification: /^(?:लेकिन|मगर|हालाँकि|हालांकि|सिर्फ अगर|केवल अगर)/u,
  },
  ta: {
    questions: /என்ன செய்யலாம்|என்ன செய்ய வேண்டும்|எப்போது தொடங்கியது|எப்படி உதவலாம்|சொல்ல முடியுமா/u,
    history: /வயது|வயதாக|ஆண்டு|வருட|மாத|வார(?:ம்|ங்|த்)|நாட்களுக்கு முன்|தொடங்க|பிறந்த/u,
    dailyLife: /வீட்டில்|பள்ளி|வகுப்பில்|அன்றாட|விளையாடும் போது/u,
    nextSteps: /அடுத்த (?:முறை|சந்திப்ப|வார)|மீண்டும் வாருங்கள்|பரிசோதனை செய்வோம்|மதிப்பீடு செய்வோம்|பின்தொடர்/u,
    qualification: /^(?:ஆனால்|இருப்பினும்|என்றாலும்|மட்டுமே|தவிர)/u,
  },
  kn: {
    questions: /ಏನು ಮಾಡಬಹುದು|ಏನು ಮಾಡಬೇಕು|ಹೇಗೆ ಸಹಾಯ|ಯಾವಾಗ ಪ್ರಾರಂಭ|ಹೇಳಬಹುದೇ/u,
    history: /ವಯಸ್ಸು|ವರ್ಷ|ತಿಂಗಳ|ವಾರ|ದಿನಗಳ ಹಿಂದೆ|ಪ್ರಾರಂಭ|ಜನನ|ಹುಟ್ಟಿ/u,
    dailyLife: /ಮನೆಯಲ್ಲಿ|ಶಾಲೆ|ತರಗತಿ|ದೈನಂದಿನ|ಆಡುವಾಗ/u,
    nextSteps: /ಮುಂದಿನ (?:ಬಾರಿ|ಭೇಟಿ|ವಾರ)|ಮತ್ತೆ ಬನ್ನಿ|ಪರೀಕ್ಷೆ ಮಾಡೋಣ|ಮೌಲ್ಯಮಾಪನ ಮಾಡೋಣ|ಫಾಲೋ[ -]?ಅಪ್/u,
    qualification: /^(?:ಆದರೆ|ಆದಾಗ್ಯೂ|ಹೊರತು|ಮಾತ್ರ)/u,
  },
};
const questionEnd = /[?？؟][”’"'»)\]]*$/u;
const spokenFiller = new Set(['um', 'uh', 'hmm', 'mm', 'er']);
const clinicianIntroduction = /^(?:i am|i m) (?:a|the|your) (?:speech(?: language)? (?:therapist|pathologist)|therapist|clinician|doctor)(?: and my name is(?: [\p{L}\p{M}]+){1,4})?$/u;

function summarySentences(text, rules, segmenter) {
  if (!segmenter) return [text];
  const sentences = [];
  for (const { segment } of segmenter.segment(text)) {
    const previous = sentences.at(-1);
    // A qualification belongs with the preceding text so it does not lose
    // its meaning when the summary puts statements into different sections.
    const connected = previous && (abbreviationEnd.test(previous.trimEnd()) ||
      (rules.qualification?.test(segment.trimStart()) && !questionEnd.test(segment.trimEnd())));
    if (connected) sentences[sentences.length - 1] += segment;
    else sentences.push(segment);
  }
  return sentences.map((sentence) => sentence.trim()).filter(Boolean);
}

function detailedSection(speaker, text, rules) {
  if (questionEnd.test(text) || rules.questions?.test(text)) return 'questions';
  if (speaker === 'therapist') return rules.nextSteps?.test(text) ? 'nextSteps' : 'clinician';
  if (rules.history?.test(text)) return 'history';
  return rules.dailyLife?.test(text) ? 'dailyLife' : 'family';
}

export function buildDetailedVisitSummary(turns, language) {
  const groups = { family: [], history: [], dailyLife: [], clinician: [], questions: [], nextSteps: [] };
  const segmenters = new Map();
  let omittedCount = 0;
  turns.forEach((turn, position) => {
    const source = turn.source?.trim();
    if (!source) {
      omittedCount++;
      return;
    }
    const item = localizedItem(turn, position, language, source, turn.translation?.trim());
    const locale = item.lang?.split('-')[0];
    const rules = detailedSectionRules[locale] ?? {};
    // Keep mixed-in English phrases eligible for a category on Indic turns.
    const englishRules = detailedSectionRules.en;
    if (Intl.Segmenter && !segmenters.has(locale)) {
      segmenters.set(locale, new Intl.Segmenter(locale, { granularity: 'sentence' }));
    }
    const seen = new Set();
    for (const text of summarySentences(item.text, rules, segmenters.get(locale))) {
      const plain = normalForm(text);
      if (!plain || courtesyTurns.has(plain) || spokenFiller.has(plain) || seen.has(plain) ||
        (turn.speaker === 'therapist' && clinicianIntroduction.test(plain))) continue;
      seen.add(plain);
      let key = detailedSection(turn.speaker, text, rules);
      if (locale !== 'en' && (key === 'family' || key === 'clinician')) {
        key = detailedSection(turn.speaker, text, englishRules);
      }
      groups[key].push({ ...item, text, excerpt: text !== item.text });
    }
    if (!seen.size) omittedCount++;
  });
  const sections = Object.entries(groups)
    .filter(([, items]) => items.length)
    .map(([key, items]) => ({ key, items }));
  return { sections, omittedCount };
}
