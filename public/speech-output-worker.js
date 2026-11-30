// The pinned browser build fetches public engine assets and dictionaries only.
// Translated text stays inside this worker and is never sent to the asset host.
const engineUrl = 'https://cdn.jsdelivr.net/npm/@spelling-creator/spellophone@0.2.1/dist/browser.js';
const voices = { en: 'en-gb', hi: 'hi', ta: 'ta', kn: 'kn' };
let engineReady;

function loadEngine() {
  if (!engineReady) {
    engineReady = import(engineUrl).then(async ({ createEspeak, encodeWav }) => ({
      engine: await createEspeak({ cdn: 'jsdelivr', languages: Object.keys(voices) }),
      encodeWav,
    })).catch(() => {
      engineReady = undefined;
      throw new Error('The spoken voice files could not load. Check the connection and try again.');
    });
  }
  return engineReady;
}

self.onmessage = async ({ data: { id, text, language } }) => {
  try {
    const { engine, encodeWav } = await loadEngine();
    if (text === undefined) {
      self.postMessage({ id });
      return;
    }
    const voice = voices[language];
    if (!voice) throw new Error('Spoken playback is unavailable for this language.');
    const { samples, sampleRate } = engine.synthesize(text, { voice, rate: 145 });
    if (!samples?.length || !samples.some((sample) => sample !== 0)) {
      throw new Error('The voice engine returned no sound. Try replaying the translation.');
    }
    const output = encodeWav(samples, sampleRate);
    const audio = output instanceof ArrayBuffer
      ? output : output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength);
    self.postMessage({ id, audio }, [audio]);
  } catch (error) {
    self.postMessage({ id, error: error.message || 'The spoken translation could not be generated.' });
  }
};
