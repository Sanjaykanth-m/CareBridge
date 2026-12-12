// Live transcription for one turn: streams 16 kHz microphone frames to the
// server's /api/live relay (Sarvam realtime speech-to-text) and reports the
// text as it is recognised. finish() ends the stream and resolves with the
// final transcript, or null if live transcription failed so the caller can
// fall back to uploading the recording.

const chunkSamples = 1600; // 100 ms at 16 kHz

function base64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export class LiveTranscriber {
  constructor(language, { onText = () => {}, onSpeechStart = () => {}, onSpeechEnd = () => {} } = {}) {
    this.language = language;
    this.onText = onText;
    this.onSpeechStart = onSpeechStart;
    this.onSpeechEnd = onSpeechEnd;
    this.finals = [];
    this.partial = '';
    this.failed = false;
    this.ended = false;
    this.queue = [];
    this.chunk = new Int16Array(chunkSamples);
    this.used = 0;
    this.waiters = [];
    const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
    try {
      this.socket = new WebSocket(`${protocol}://${location.host}/api/live?language=${encodeURIComponent(language)}`);
    } catch {
      this.fail();
      return;
    }
    this.socket.onopen = () => {
      for (const message of this.queue.splice(0)) this.socket.send(message);
    };
    this.socket.onmessage = ({ data }) => {
      let value;
      try { value = JSON.parse(data); } catch { return; }
      if (value.event === 'transcript.partial') {
        this.partial = value.text || '';
        this.onText(this.text);
      } else if (value.event === 'transcript.final') {
        if (value.text?.trim()) this.finals.push(value.text.trim());
        this.partial = '';
        this.onText(this.text);
        if (this.ended) this.settle(); // the last words are in
      } else if (value.event === 'vad.speech_start') {
        this.onSpeechStart();
      } else if (value.event === 'vad.speech_end') {
        this.onSpeechEnd();
      } else if (value.event === 'error' && value.fatal) {
        this.fail();
      } else if (value.event === 'session.end' || value.event === 'closed') {
        this.settle();
      }
    };
    this.socket.onerror = () => this.fail();
    this.socket.onclose = () => this.settle();
  }

  get text() {
    return [...this.finals, this.partial].filter(Boolean).join(' ').trim();
  }

  send(value) {
    const message = JSON.stringify(value);
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(message);
    else if (this.socket?.readyState === WebSocket.CONNECTING && this.queue.length < 120) this.queue.push(message);
  }

  // One 20 ms frame of Float32 samples at 16 kHz.
  push(frame) {
    if (this.ended || this.failed) return;
    for (const sample of frame) {
      const value = Math.max(-1, Math.min(1, sample));
      this.chunk[this.used++] = value * (value < 0 ? 32768 : 32767);
      if (this.used === chunkSamples) this.sendChunk();
    }
  }

  sendChunk() {
    if (!this.used) return;
    const samples = this.chunk.subarray(0, this.used);
    this.send({ event: 'audio_input', audio: base64(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)) });
    this.chunk = new Int16Array(chunkSamples);
    this.used = 0;
  }

  fail() {
    this.failed = true;
    this.settle();
  }

  settle() {
    for (const resolve of this.waiters.splice(0)) resolve();
  }

  // End the stream and wait briefly for the last words.
  async finish(timeoutMs = 2500) {
    if (!this.ended && !this.failed) {
      this.ended = true;
      this.sendChunk();
      this.send({ event: 'end' });
      // Nothing left to recognise if the last final is in and no partial is pending.
      const settled = this.finals.length && !this.partial;
      if (!settled && this.socket?.readyState <= WebSocket.OPEN) {
        await new Promise((resolve) => {
          this.waiters.push(resolve);
          setTimeout(resolve, timeoutMs);
        });
      }
    }
    this.close();
    if (this.failed && !this.finals.length) return null;
    return this.finals.join(' ').trim() || (this.failed ? null : this.partial.trim());
  }

  close() {
    this.ended = true;
    try { this.socket?.close(); } catch { /* already closed */ }
  }
}
