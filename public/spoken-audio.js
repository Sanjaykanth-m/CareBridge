// Reuse an output context so a click can unlock playback before translation
// or voice generation finishes. The microphone has its own input context.
let outputContext;

let analyser = null;
let levelData = null;
// Loudness of whatever Saathi is saying right now (0..1), for the orb.
export function outputLevel() {
  if (!analyser) return 0;
  analyser.getFloatTimeDomainData(levelData);
  let sum = 0;
  for (const v of levelData) sum += v * v;
  return Math.sqrt(sum / levelData.length);
}

function outputNode(context) {
  if (!analyser || analyser.context !== context) {
    analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    levelData = new Float32Array(analyser.fftSize);
    analyser.connect(context.destination);
  }
  return analyser;
}

function contextForOutput() {
  const AudioOutput = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (!AudioOutput) throw new Error('Audio playback is unavailable in this browser.');
  if (!outputContext || outputContext.state === 'closed') outputContext = new AudioOutput();
  return outputContext;
}

function abortReason(signal) {
  return signal?.reason ?? new DOMException('Playback cancelled.', 'AbortError');
}

function waitFor(promise, limit, timeoutMessage, signal) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cancel = () => finish(abortReason(signal));
    const timer = setTimeout(() => finish(new Error(timeoutMessage)), limit);

    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (error) reject(error);
      else resolve(result);
    }

    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    Promise.resolve(promise).then((result) => finish(null, result), finish);
  });
}

export function enableSound() {
  try {
    const context = contextForOutput();
    if (context.state === 'running') return Promise.resolve(true);
    // Do not defer this call. Browsers expect it within the user action.
    return waitFor(context.resume(), 2000, 'Audio was blocked by the browser.')
      .then(() => context.state === 'running', () => false);
  } catch {
    return Promise.resolve(false);
  }
}

function copyAudioBytes(bytes) {
  if (bytes instanceof ArrayBuffer) return bytes.slice(0);
  if (ArrayBuffer.isView(bytes)) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice().buffer;
  }
  throw new Error('The speech audio could not be read.');
}

function hasSpeechSignal(audio) {
  if (!Number.isFinite(audio.duration) || audio.duration < 0.1) return false;
  const requiredSamples = Math.ceil(audio.sampleRate * 0.025);
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const samples = audio.getChannelData(channel);
    let audible = 0;
    for (const sample of samples) {
      if (Math.abs(sample) > 0.001 && ++audible >= requiredSamples) return true;
    }
  }
  return false;
}

const streamedFormat = 'audio/mpeg';

export function canStreamSpeech() {
  return globalThis.MediaSource?.isTypeSupported(streamedFormat) === true;
}

function mediaEvent(target, event, signal) {
  return new Promise((resolve, reject) => {
    function finish(error) {
      target.removeEventListener(event, ready);
      target.removeEventListener('error', failed);
      signal.removeEventListener('abort', cancelled);
      if (error) reject(error);
      else resolve();
    }

    const ready = () => finish();
    const failed = () => finish(new Error('The speech stream could not be played.'));
    const cancelled = () => finish(abortReason(signal));
    target.addEventListener(event, ready, { once: true });
    target.addEventListener('error', failed, { once: true });
    signal.addEventListener('abort', cancelled, { once: true });
    if (signal.aborted) cancelled();
  });
}

export async function playStreamingSpeech(fetchAudio, { signal, onStart, onLoaded }) {
  signal.throwIfAborted();
  const work = new AbortController();
  const active = AbortSignal.any([signal, work.signal]);
  const media = new MediaSource();
  const audio = new Audio();
  const url = URL.createObjectURL(media);
  const opened = mediaEvent(media, 'sourceopen', active);
  const ended = mediaEvent(audio, 'ended', active);
  audio.addEventListener('playing', onStart, { once: true, signal: active });
  audio.src = url;

  async function download() {
    const [response] = await waitFor(
      Promise.all([fetchAudio(active), opened]), 30_000, 'The speech stream took too long to open.', active,
    );
    if (!response.body) throw new Error('The speech service returned no audio.');
    const buffer = media.addSourceBuffer(streamedFormat);
    const reader = response.body.getReader();
    const chunks = [];
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        active.throwIfAborted();
        buffer.appendBuffer(value);
        await waitFor(mediaEvent(buffer, 'updateend', active), 10_000, 'The speech stream could not be buffered.', active);
        chunks.push(value);
      }
      if (!chunks.length || !buffer.buffered.length) throw new Error('The speech service returned no playable audio.');
      media.endOfStream();
      onLoaded(await new Blob(chunks, { type: streamedFormat }).arrayBuffer());
    } finally {
      reader.releaseLock();
    }
  }

  try {
    await Promise.all([
      download(),
      Promise.resolve().then(() => audio.play()),
      waitFor(ended, 360_000, 'Playback was interrupted. Tap Replay to listen.', active),
    ]);
  } finally {
    work.abort();
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    URL.revokeObjectURL(url);
  }
}

export async function playSpeechAudio(bytes, { signal, onStart } = {}) {
  if (signal?.aborted) throw abortReason(signal);
  const context = contextForOutput();
  if (context.state !== 'running') {
    const allowed = await waitFor(enableSound(), 2500, 'Audio was blocked. Tap Replay to listen.', signal);
    if (!allowed) throw new Error('Audio was blocked. Tap Replay to listen.');
  }
  let audio;
  try {
    audio = await waitFor(context.decodeAudioData(copyAudioBytes(bytes)), 12_000,
      'Speech audio took too long to decode.', signal);
  } catch (error) {
    if (signal?.aborted) throw abortReason(signal);
    throw new Error('The speech audio could not be decoded. Tap Replay to try again.', { cause: error });
  }
  if (!hasSpeechSignal(audio)) {
    throw new Error('The voice returned no audible speech. Tap Replay to try again.');
  }
  if (signal?.aborted) throw abortReason(signal);
  if (context.state !== 'running') throw new Error('Audio was interrupted. Tap Replay to listen.');

  return new Promise((resolve, reject) => {
    const source = context.createBufferSource();
    let settled = false;
    let started = false;
    const cancel = () => finish(abortReason(signal));
    const timer = setTimeout(() => finish(new Error('Playback was interrupted. Tap Replay to listen.')),
      Math.ceil(audio.duration * 1000) + 4000);

    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      source.onended = null;
      if (error && started) {
        try { source.stop(); } catch { /* Source may already have stopped. */ }
      }
      source.disconnect();
      if (error) reject(error);
      else resolve();
    }

    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) return cancel();
    try {
      source.buffer = audio;
      source.connect(outputNode(context));
      source.onended = () => finish();
      source.start();
      started = true;
      onStart?.();
    } catch (error) {
      finish(error);
    }
  });
}
