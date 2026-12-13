// Always-on microphone for the live agent. It keeps the microphone open,
// detects when someone starts and stops talking (energy-based voice activity
// detection with an adaptive noise floor), and hands each finished utterance
// over as a 16 kHz mono WAV blob. The agent mutes it while it is speaking so
// it never transcribes its own voice.

const rate = 16_000;
const frameSize = rate / 50; // 20 ms frames
const preRollFrames = 15; // keep 300 ms before speech starts
const startFrames = 4; // voiced frames within the last 6 needed to start
const minVoicedFrames = 12; // ignore clicks and coughs under ~240 ms
const maxFrames = 20 * 50; // hand over long speech in 20 s pieces (the transcription limit is 30 s)

function frameRms(frame) {
  let sum = 0;
  let squares = 0;
  for (const sample of frame) {
    sum += sample;
    squares += sample * sample;
  }
  const mean = sum / frame.length;
  return Math.sqrt(Math.max(0, squares / frame.length - mean * mean));
}

function toWav(frames) {
  const samples = frames.length * frameSize;
  let peak = 0;
  for (const frame of frames) for (const sample of frame) peak = Math.max(peak, Math.abs(sample));
  const gain = peak > 0 ? Math.min(6, 0.9 / peak) : 1;
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const tag = (offset, value) => [...value].forEach((letter, i) => view.setUint8(offset + i, letter.charCodeAt(0)));
  tag(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, samples * 2, true);
  let offset = 44;
  for (const frame of frames) {
    for (const sample of frame) {
      const value = Math.max(-1, Math.min(1, sample * gain));
      view.setInt16(offset, value * (value < 0 ? 32768 : 32767), true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export class LiveListener {
  constructor({ onUtterance, onLevel = () => {}, onSpeechStart = () => {}, onFrame = () => {}, silenceMs = 850, pauseMs = null } = {}) {
    this.pauseMs = pauseMs; // optional function: how long a pause ends the speech right now
    this.onUtterance = onUtterance;
    this.onFrame = onFrame;
    this.onLevel = onLevel;
    this.onSpeechStart = onSpeechStart;
    this.hangoverFrames = Math.round(silenceMs / 20);
    this.muted = false;
    this.reset();
    // Start from the room noise measured in the pre-flight check, so the first
    // words in a noisy room are not mistaken for speech (and quiet rooms stay sensitive).
    const measured = Number(globalThis.sessionStorage?.getItem('carebridge-noise'));
    this.noiseFloor = Number.isFinite(measured) && measured > 0 ? Math.min(0.03, Math.max(0.003, measured * 0.5)) : 0.004;
    this.mutedLevels = [];
  }

  // While Saathi speaks the microphone is muted; a loud signal in that time
  // means the speaker is feeding back into the microphone.
  takeMutedLevel() {
    const levels = this.mutedLevels;
    this.mutedLevels = [];
    if (levels.length < 25) return null;
    levels.sort((a, b) => a - b);
    return levels[Math.floor(levels.length / 2)];
  }

  reset() {
    this.frame = new Float32Array(frameSize);
    this.frameUsed = 0;
    this.history = [];
    this.recent = [];
    this.speech = null;
  }

  // `context` may be made earlier, inside the user's tap, so Safari lets it play.
  async start(context = null) {
    if (!navigator.mediaDevices?.getUserMedia || !globalThis.AudioContext) {
      throw new Error('The microphone needs a supported browser on HTTPS or localhost.');
    }
    context ||= new AudioContext();
    this.context = context;
    const resumed = context.resume().catch(() => {});
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    this.inputRate = context.sampleRate;
    this.step = this.inputRate / rate;
    this.position = 0;
    this.accumulator = 0;
    this.accumulated = 0;
    const collect = (samples) => this.add(samples);
    if (context.audioWorklet && globalThis.AudioWorkletNode) {
      try {
        await context.audioWorklet.addModule(new URL('./recording-worklet.js', import.meta.url));
        this.processor = new AudioWorkletNode(context, 'clinic-capture', {
          channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1],
        });
        this.processor.port.onmessage = ({ data }) => { if (data instanceof Float32Array) collect(data); };
      } catch {
        this.processor = null;
      }
    }
    if (!this.processor) {
      this.processor = context.createScriptProcessor(2048, 1, 1);
      this.processor.onaudioprocess = (event) => collect(event.inputBuffer.getChannelData(0));
    }
    this.source = context.createMediaStreamSource(this.stream);
    this.source.connect(this.processor);
    this.processor.connect(context.destination);
    await resumed;
  }

  // Box-filter resampling to 16 kHz: average the input samples that fall
  // into each output sample.
  add(input) {
    for (const sample of input) {
      this.accumulator += sample;
      this.accumulated += 1;
      this.position += 1;
      if (this.position >= this.step) {
        this.position -= this.step;
        this.pushSample(this.accumulator / this.accumulated);
        this.accumulator = 0;
        this.accumulated = 0;
      }
    }
  }

  pushSample(value) {
    this.frame[this.frameUsed++] = value;
    if (this.frameUsed < frameSize) return;
    const frame = this.frame;
    this.frame = new Float32Array(frameSize);
    this.frameUsed = 0;
    this.handleFrame(frame);
  }

  handleFrame(frame) {
    const rms = frameRms(frame);
    this.onLevel(this.muted ? 0 : rms);
    if (this.muted) {
      if (this.mutedLevels.length < 3000) this.mutedLevels.push(rms);
      return;
    }
    this.onFrame(frame);
    const startLevel = Math.max(0.012, this.noiseFloor * 3.5);
    const keepLevel = Math.max(0.007, this.noiseFloor * 2.2);
    const voiced = rms >= (this.speech ? keepLevel : startLevel);

    if (!this.speech) {
      // Track background noise only while nobody is talking.
      this.noiseFloor = Math.min(0.05, Math.max(0.002, this.noiseFloor * 0.97 + rms * 0.03));
      this.history.push(frame);
      if (this.history.length > preRollFrames) this.history.shift();
      this.recent.push(voiced);
      if (this.recent.length > 6) this.recent.shift();
      if (this.recent.filter(Boolean).length >= startFrames) {
        this.speech = { frames: [...this.history], voiced: startFrames, silence: 0 };
        this.history = [];
        this.recent = [];
        this.onSpeechStart();
      }
      return;
    }

    const speech = this.speech;
    speech.frames.push(frame);
    if (voiced) {
      speech.voiced += 1;
      speech.silence = 0;
    } else {
      speech.silence += 1;
    }
    const tooLong = speech.frames.length >= maxFrames;
    const hangover = this.pauseMs ? Math.round(this.pauseMs() / 20) : this.hangoverFrames;
    if (speech.silence >= hangover || tooLong) {
      this.speech = null;
      if (speech.voiced < minVoicedFrames) return;
      const frames = speech.frames.slice(0, speech.frames.length - Math.max(0, speech.silence - 10));
      // A piece cut for length is not the end of the turn: the speaker is still talking.
      this.onUtterance?.(toWav(frames), frames.length / 50, tooLong && speech.silence < hangover);
    }
  }

  // End the current utterance now (the speaker tapped to finish).
  flush() {
    const speech = this.speech;
    this.speech = null;
    if (!speech || speech.voiced < minVoicedFrames) return false;
    this.onUtterance?.(toWav(speech.frames), speech.frames.length / 50);
    return true;
  }

  get speaking() {
    return Boolean(this.speech);
  }

  mute(value) {
    this.muted = value;
    if (value) {
      this.speech = null;
      this.history = [];
      this.recent = [];
    }
  }

  stop() {
    this.processor?.disconnect();
    this.processor?.port?.close?.();
    this.source?.disconnect();
    this.stream?.getTracks().forEach((track) => track.stop());
    this.context?.close().catch(() => {});
    this.processor = this.source = this.stream = this.context = null;
    this.reset();
  }
}
