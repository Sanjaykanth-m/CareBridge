const supportedLanguages = new Set(['en', 'hi', 'ta', 'kn']);
const jobs = new Map();
let speechWorker;
let preparation;
let jobId = 0;

function endWorker(error) {
  speechWorker?.terminate();
  speechWorker = undefined;
  preparation = undefined;
  for (const settle of jobs.values()) settle(error);
}

function getWorker() {
  if (speechWorker) return speechWorker;
  speechWorker = new Worker(new URL('./speech-output-worker.js', import.meta.url), { type: 'module' });
  speechWorker.onmessage = ({ data }) => {
    const error = data.error ? new Error(data.error) : null;
    jobs.get(data.id)?.(error, data.audio);
  };
  speechWorker.onerror = () => endWorker(new Error('The local voice could not start. Try Replay.'));
  speechWorker.onmessageerror = () => endWorker(new Error('The local voice could not return audio. Try Replay.'));
  return speechWorker;
}

async function send(data, signal) {
  signal?.throwIfAborted();
  const target = getWorker();
  return new Promise((resolve, reject) => {
    const id = ++jobId;
    const timer = setTimeout(() => endWorker(new Error('The local voice took too long to load. Try Replay.')), 30_000);
    const abort = () => settle(signal.reason ?? new DOMException('Cancelled', 'AbortError'));
    function settle(error, audio) {
      clearTimeout(timer);
      jobs.delete(id);
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve(audio);
    }
    jobs.set(id, settle);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      target.postMessage({ id, ...data });
    } catch (error) {
      settle(error);
    }
  });
}

export function prepareLocalSpeech() {
  if (!preparation) {
    const attempt = send({});
    preparation = attempt;
    attempt.catch(() => { if (preparation === attempt) preparation = undefined; });
  }
  return preparation;
}

export async function synthesizeSpeech(text, language, signal) {
  const locale = language?.toLowerCase().split('-')[0];
  if (!supportedLanguages.has(locale)) throw new Error('Spoken playback is unavailable for this language.');
  if (typeof text !== 'string' || !text.trim()) throw new Error('There is no translated text to play.');
  signal?.throwIfAborted();
  const audio = await send({ text: text.trim(), language: locale }, signal);
  if (!(audio instanceof ArrayBuffer) || audio.byteLength <= 44) throw new Error('The voice engine returned no playable audio.');
  return audio;
}
