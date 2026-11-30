const recordingLimit = 31 * 16_000;
const allowedLanguages = new Set(['en', 'hi', 'ta', 'kn']);
const jobs = new Map();
const progressListeners = new Set();
let worker;
let preparation;
let lastProgress;
let nextId = 0;

function stopWorker(error) {
  worker?.terminate();
  worker = undefined;
  preparation = undefined;
  lastProgress = undefined;
  for (const job of jobs.values()) job.settle(error);
}

function getWorker() {
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./transcription-worker.js', import.meta.url), { type: 'module' });
  } catch {
    throw new Error('The local voice model is unavailable in this browser. Try desktop Chrome or type instead.');
  }
  worker.onmessage = ({ data }) => {
    if (data.type === 'progress') {
      lastProgress = data.progress;
      for (const listener of progressListeners) listener(lastProgress);
      return;
    }
    const error = data.type === 'error' ? new Error(data.message) : null;
    if (error && data.code) error.code = data.code;
    jobs.get(data.id)?.settle(error, data.text);
  };
  worker.onerror = () => stopWorker(new Error('The local speech model could not start. Reload the page or type instead.'));
  worker.onmessageerror = () => stopWorker(new Error('The local speech model stopped. Try again or type instead.'));
  return worker;
}

function run(type, data, timeout, signal) {
  signal?.throwIfAborted();
  const target = getWorker();
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => stopWorker(new Error(type === 'prepare'
      ? 'The voice model download timed out. Check your connection, then try again or type instead.'
      : 'Transcription took too long. Try a shorter sentence or type instead.')), timeout);
    const abort = () => stopWorker(signal.reason ?? new DOMException('Cancelled', 'AbortError'));
    const settle = (error, value) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      jobs.delete(id);
      if (error) reject(error);
      else resolve(value);
    };
    jobs.set(id, { settle });
    signal?.addEventListener('abort', abort, { once: true });
    const transfer = data.samples ? [data.samples.buffer] : [];
    try {
      target.postMessage({ id, type, ...data }, transfer);
    } catch (error) {
      settle(error);
    }
  });
}

export async function prepareLocalTranscription(onProgress = () => {}) {
  progressListeners.add(onProgress);
  try {
    if (lastProgress) onProgress(lastProgress);
    if (!preparation) {
      const attempt = run('prepare', {}, 180_000);
      preparation = attempt;
      attempt.catch(() => {
        if (preparation === attempt) {
          preparation = undefined;
          lastProgress = undefined;
        }
      });
    }
    await preparation;
  } finally {
    progressListeners.delete(onProgress);
  }
}

// ClinicRecorder emits mono 16-bit PCM at Whisper's 16 kHz sample rate.
async function decodeRecording(file) {
  const buffer = await file.arrayBuffer();
  const view = new DataView(buffer);
  const tag = (offset) => String.fromCharCode(...new Uint8Array(buffer, offset, 4));
  const valid = buffer.byteLength >= 44 && tag(0) === 'RIFF' && tag(8) === 'WAVE'
    && tag(12) === 'fmt ' && view.getUint32(16, true) === 16
    && view.getUint16(20, true) === 1 && view.getUint16(22, true) === 1
    && view.getUint32(24, true) === 16_000 && view.getUint16(34, true) === 16
    && tag(36) === 'data';
  if (!valid) throw new Error('The recorded audio could not be read. Record the turn again or type instead.');
  const length = view.getUint32(40, true);
  if (length % 2 || length > buffer.byteLength - 44 || length / 2 > recordingLimit) {
    throw new Error('Try a recording under 30 seconds.');
  }
  const samples = new Float32Array(length / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(44 + i * 2, true) / 32768;
  return samples;
}

export async function transcribeLocally(file, language, signal) {
  const locale = language.split('-')[0].toLowerCase();
  if (!allowedLanguages.has(locale)) throw new Error('Choose English, Hindi, Tamil, or Kannada.');
  signal?.throwIfAborted();
  const voiceReady = prepareLocalTranscription();
  if (signal) {
    await new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      voiceReady.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  } else await voiceReady;
  signal?.throwIfAborted();
  const samples = await decodeRecording(file);
  if (!samples.length) {
    const error = new Error('No speech was recorded. Please try again.');
    error.code = 'no_speech';
    throw error;
  }
  return run('transcribe', { samples, language: locale }, 70_000, signal);
}
