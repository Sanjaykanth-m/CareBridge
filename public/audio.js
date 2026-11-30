const wavSampleRate = 16_000;
const audibleWindowRms = .0006;

function recordingError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function interrupted() {
  return recordingError('microphone_interrupted', 'The microphone stopped during recording. Reconnect it and try again.');
}

async function beforeTimeout(promise, milliseconds) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(interrupted()), milliseconds); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function signalStats(samples, start, end) {
  let sum = 0;
  let squareSum = 0;
  for (let i = start; i < end; i++) {
    const sample = samples[i];
    sum += sample;
    squareSum += sample * sample;
  }
  const length = end - start;
  const mean = sum / length;
  return Math.sqrt(Math.max(0, squareSum / length - mean * mean));
}

function waveHeader(bytes) {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const tag = (offset, value) => [...value].forEach((letter, i) => view.setUint8(offset + i, letter.charCodeAt(0)));
  tag(0, 'RIFF');
  view.setUint32(4, 36 + bytes, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, wavSampleRate, true);
  view.setUint32(28, wavSampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, bytes, true);
  return header;
}

class RecordingPcm {
  chunks = [];
  sampleCount = 0;
  peak = 0;
  clipped = 0;
  sampleSum = 0;
  window = new Float32Array(wavSampleRate / 50);
  windowLength = 0;
  audibleWindows = 0;
  strongestWindow = 0;

  constructor(inputRate) {
    this.inputRate = inputRate;
    this.sampleRemaining = inputRate;
  }

  measureWindow() {
    if (!this.windowLength) return;
    const rms = signalStats(this.window, 0, this.windowLength);
    this.strongestWindow = Math.max(this.strongestWindow, rms);
    if (rms >= audibleWindowRms) this.audibleWindows++;
    this.windowLength = 0;
  }

  add(input) {
    // Keep only 16 kHz PCM. Carry the partial resampling interval across
    // input chunks so pausing or splitting a chunk cannot alter duration.
    const output = new Uint8Array(Math.ceil((input.length + 1) * wavSampleRate / this.inputRate) * 2);
    const view = new DataView(output.buffer);
    let emitted = 0;
    for (const inputSample of input) {
      let remaining = wavSampleRate;
      while (remaining >= this.sampleRemaining) {
        this.sampleSum += inputSample * this.sampleRemaining;
        const value = Math.max(-1, Math.min(1, this.sampleSum / this.inputRate));
        view.setInt16(emitted * 2, value * (value < 0 ? 32768 : 32767), true);
        emitted++;
        this.peak = Math.max(this.peak, Math.abs(value));
        if (Math.abs(value) > .98) this.clipped++;
        this.window[this.windowLength++] = value;
        if (this.windowLength === this.window.length) this.measureWindow();
        remaining -= this.sampleRemaining;
        this.sampleRemaining = this.inputRate;
        this.sampleSum = 0;
      }
      this.sampleSum += inputSample * remaining;
      this.sampleRemaining -= remaining;
    }
    if (emitted) this.chunks.push(output.subarray(0, emitted * 2));
    this.sampleCount += emitted;
  }

  finish() {
    this.measureWindow();
    if (!this.audibleWindows) {
      throw recordingError('microphone_no_signal', 'No sound reached CareBridge. Check that the microphone is selected and unmuted.');
    }
    if (this.sampleCount < wavSampleRate / 5 || this.audibleWindows < 3) {
      throw recordingError('recording_short', 'The recording was too short. Try a short phrase and then tap Stop.');
    }
    if (this.clipped / this.sampleCount > .08) {
      throw recordingError('recording_distorted', 'The audio distorted. Move a little farther from the microphone and repeat.');
    }
    const gain = Math.max(1, Math.min(6, .018 / this.strongestWindow, .92 / this.peak));
    if (gain > 1) {
      for (const chunk of this.chunks) {
        const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        for (let i = 0; i < chunk.byteLength; i += 2) {
          view.setInt16(i, view.getInt16(i, true) * gain, true);
        }
      }
    }
    return new Blob([waveHeader(this.sampleCount * 2), ...this.chunks], { type: 'audio/wav' });
  }
}

export class ClinicRecorder {
  context = null;
  stream = null;
  paused = false;
  samples = 0;

  async start(onLevel = () => {}, limitSeconds = Infinity) {
    if (!navigator.mediaDevices?.getUserMedia || !globalThis.AudioContext) {
      throw recordingError('microphone_unavailable', 'The microphone needs a supported browser on HTTPS or localhost.');
    }
    const context = new AudioContext();
    this.context = context;
    this.pcm = new RecordingPcm(context.sampleRate);
    const sampleLimit = Math.floor(limitSeconds * context.sampleRate);
    try {
      // Preserve the click used to resume audio without blocking access
      // to the microphone on the context's state.
      const resumed = context.resume();
      resumed.catch(() => {});
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (this.context !== context) {
        stream.getTracks().forEach((track) => track.stop());
        throw interrupted();
      }
      this.stream = stream;
      this.track = stream.getAudioTracks()[0];
      if (!this.track) throw recordingError('microphone_unavailable', 'Choose an available microphone and try again.');
      if (this.track.readyState === 'ended') throw interrupted();

      const collect = (samples) => {
        if (!samples.length || this.context !== context) return;
        const remaining = sampleLimit - this.samples;
        if (remaining <= 0) return;
        if (samples.length > remaining) samples = samples.subarray(0, remaining);
        this.pcm.add(samples);
        this.samples += samples.length;
        onLevel(signalStats(samples, 0, samples.length));
      };
      if (context.audioWorklet && globalThis.AudioWorkletNode) {
        try {
          await beforeTimeout(context.audioWorklet.addModule(new URL('./recording-worklet.js', import.meta.url)), 2500);
          if (this.context !== context) throw interrupted();
          this.processor = new AudioWorkletNode(context, 'clinic-capture', {
            channelCount: 1,
            channelCountMode: 'explicit',
            outputChannelCount: [1],
          });
          this.processor.port.onmessage = ({ data }) => {
            if (data === 'complete') this.processorComplete?.();
            else collect(data);
          };
          this.processor.addEventListener('processorerror', () => {
            this.processorFailed = true;
            this.processorComplete?.();
          }, { once: true });
        } catch (error) {
          if (this.context !== context) throw error;
        }
      }
      if (!this.processor) {
        this.processor = context.createScriptProcessor(1024, 1, 1);
        this.processor.onaudioprocess = (event) => {
          if (!this.paused) collect(event.inputBuffer.getChannelData(0));
        };
      }
      this.source = context.createMediaStreamSource(stream);
      this.source.connect(this.processor);
      this.processor.connect(context.destination);
      await beforeTimeout(resumed, 2500);
      if (this.context !== context || context.state !== 'running' || this.processorFailed) throw interrupted();
    } catch (error) {
      if (this.context === context) this.cancel();
      if (['NotFoundError', 'OverconstrainedError', 'NotReadableError'].includes(error.name)) {
        throw recordingError('microphone_unavailable', 'CareBridge could not open your microphone. Check your input and try again.');
      }
      throw error;
    }
  }

  async controlProcessor(action) {
    const context = this.context;
    if (!context || context.state !== 'running' || this.track?.readyState === 'ended' || this.processorFailed) {
      throw interrupted();
    }
    const port = this.processor?.port;
    if (!port) return;
    if (this.processorComplete) throw interrupted();
    try {
      const complete = new Promise((resolve) => { this.processorComplete = resolve; });
      port.postMessage(action);
      await beforeTimeout(complete, 1200);
      if (this.context !== context || context.state !== 'running' || this.processorFailed || this.track?.readyState === 'ended') {
        throw interrupted();
      }
    } finally {
      if (this.context === context) this.processorComplete = null;
    }
  }

  async pause() {
    if (this.paused) return;
    await this.controlProcessor('pause');
    if (!this.track || this.track.readyState === 'ended') throw interrupted();
    this.track.enabled = false;
    this.paused = true;
  }

  async resume() {
    if (!this.paused) return;
    const context = this.context;
    const track = this.track;
    if (!context || !track || track.readyState === 'ended') throw interrupted();
    track.enabled = true;
    try {
      if (context.state !== 'running') await beforeTimeout(context.resume(), 2500);
      if (this.context !== context) throw interrupted();
      await this.controlProcessor('resume');
      this.paused = false;
    } catch (error) {
      track.enabled = false;
      throw error;
    }
  }

  cancel() {
    this.processorComplete?.();
    this.processorComplete = null;
    this.processor?.disconnect();
    this.processor?.port?.close();
    this.source?.disconnect();
    this.stream?.getTracks().forEach((track) => track.stop());
    this.context?.close().catch(() => {});
    this.processor = this.source = this.stream = this.track = this.context = null;
    this.processorFailed = false;
    this.paused = false;
    this.samples = 0;
    this.pcm = null;
  }

  async finish() {
    const context = this.context;
    try {
      // Pause already flushed the final audio before disabling the track.
      if (!this.paused) await this.controlProcessor('flush');
      if (!this.pcm || this.context !== context) throw interrupted();
      const { pcm } = this;
      this.cancel();
      return pcm.finish();
    } finally {
      if (this.context === context) this.cancel();
    }
  }
}
