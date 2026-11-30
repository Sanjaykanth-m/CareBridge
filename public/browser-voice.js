const browserLanguages = new Set(['en', 'hi', 'ta', 'kn']);
const translators = new Map();
const downloads = new Map();

const rootLanguage = (code) => code.toLowerCase().split('-')[0];
const pairKey = (source, target) => `${source}:${target}`;

export function browserVisitAvailable() {
  return typeof globalThis.Translator?.create === 'function';
}

function loadTranslator(sourceLanguage, targetLanguage, onProgress) {
  const key = pairKey(sourceLanguage, targetLanguage);
  const ready = translators.get(key);
  if (ready) {
    onProgress(1);
    return Promise.resolve(ready);
  }
  let download = downloads.get(key);
  if (!download) {
    const pending = { progress: 0, listeners: new Set() };
    pending.promise = (async () => {
      try {
        const translator = await globalThis.Translator.create({
          sourceLanguage,
          targetLanguage,
          monitor(monitor) {
            monitor.addEventListener('downloadprogress', (event) => {
              pending.progress = event.loaded;
              for (const listener of pending.listeners) listener(event.loaded);
            });
          },
        });
        translators.set(key, translator);
        return translator;
      } catch (error) {
        if (error?.name === 'NotAllowedError') throw error;
        const availability = await globalThis.Translator.availability?.({
          sourceLanguage,
          targetLanguage,
        }).catch(() => undefined);
        if (availability === 'unavailable' || error?.name === 'NotSupportedError') {
          throw new Error('This language pair is unavailable in this browser. Choose another pair or use the clinic voice service.');
        }
        throw new Error('The language download did not finish. Check your connection and try again.');
      }
    })().finally(() => downloads.delete(key));
    download = pending;
    downloads.set(key, pending);
  }
  download.listeners.add(onProgress);
  onProgress(download.progress);
  return download.promise.then((translator) => {
    onProgress(1);
    return translator;
  }).finally(() => download.listeners.delete(onProgress));
}

export async function prepareTranslation(source, target, onProgress = () => {}) {
  if (!browserVisitAvailable()) {
    throw new Error('Browser voice mode needs desktop Chrome with built-in translation.');
  }
  const sourceLanguage = rootLanguage(source);
  const targetLanguage = rootLanguage(target);
  if (!browserLanguages.has(sourceLanguage) || !browserLanguages.has(targetLanguage)) {
    throw new Error('Choose English, Hindi, Tamil, or Kannada for browser translation.');
  }
  if (sourceLanguage === targetLanguage) {
    onProgress(1);
    return translators;
  }

  const progress = [0, 0];
  const update = (index, value) => {
    progress[index] = Math.max(progress[index], Math.min(1, value));
    onProgress((progress[0] + progress[1]) / 2);
  };
  // Start downloads from this click so Chrome can use its user activation.
  // If it requires a new click for one direction, the ready direction stays cached.
  const results = await Promise.allSettled([
    loadTranslator(sourceLanguage, targetLanguage, (value) => update(0, value)),
    loadTranslator(targetLanguage, sourceLanguage, (value) => update(1, value)),
  ]);
  const failures = results.filter((result) => result.status === 'rejected');
  const failure = failures.find((result) => result.reason?.name !== 'NotAllowedError');
  if (failure) throw failure.reason;
  if (failures.length) {
    throw new Error('Chrome needs another click to prepare translation. Press Start live visit again.');
  }
  return translators;
}

export async function translateOnDevice(text, source, target) {
  const sourceLanguage = rootLanguage(source);
  const targetLanguage = rootLanguage(target);
  if (sourceLanguage === targetLanguage) return text;
  const translator = translators.get(pairKey(sourceLanguage, targetLanguage));
  if (!translator) throw new Error('Start a live visit to prepare translation for these languages.');
  try {
    const translation = (await translator.translate(text)).trim();
    if (translation) return translation;
  } catch {
    throw new Error('Chrome could not translate this turn. Your transcript is still available to retry.');
  }
  throw new Error('Chrome returned no translation. Try a shorter turn.');
}
