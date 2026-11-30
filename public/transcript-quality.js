const expectedScript = {
  en: /\p{Script=Latin}/u,
  hi: /\p{Script=Devanagari}/u,
  ta: /\p{Script=Tamil}/u,
  kn: /\p{Script=Kannada}/u,
};

export function tokenBudget(language, seconds) {
  // Indic scripts often need more Whisper tokens per word than Latin text.
  return language === 'en'
    ? Math.min(160, Math.ceil(14 + seconds * 5))
    : Math.min(300, Math.ceil(24 + seconds * 10));
}

function excessiveRepetition(words) {
  for (let start = 0; start < words.length; start++) {
    for (let size = 1; size <= Math.min(8, Math.floor((words.length - start) / 3)); size++) {
      const phrase = words.slice(start, start + size);
      let repeated = 1;
      while (start + (repeated + 1) * size <= words.length
        && phrase.every((word, index) => word === words[start + repeated * size + index])) {
        repeated++;
      }
      if (size === 1 ? repeated >= 5 : repeated >= 4 || (repeated >= 3 && repeated * size >= 0.55 * words.length)) {
        return true;
      }
    }
  }
  return false;
}

export function transcriptIssue(text, language, { tokenCount = 0, maxTokens = Infinity } = {}) {
  const words = text.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) || [];
  if (!words.length) return 'no_speech';
  if (excessiveRepetition(words) || tokenCount >= maxTokens) return 'unreliable_transcript';
  const letters = text.match(/\p{L}/gu) || [];
  const script = expectedScript[language];
  if (script) {
    // Allow names and English loanwords in the middle of Indic speech.
    const unexpected = letters.filter((letter) => !script.test(letter) && !expectedScript.en.test(letter)).length;
    if (unexpected >= 10 && unexpected / letters.length >= 0.65) return 'unreliable_transcript';
  }
  return null;
}
