class ClinicCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Float32Array(2048);
    this.used = 0;
    this.mode = 'recording';
    this.port.onmessage = ({ data }) => {
      if (data === 'pause' || data === 'flush') {
        this.sendSamples();
        this.mode = data === 'pause' ? 'paused' : 'finished';
      } else if (data === 'resume') {
        this.mode = 'recording';
      } else {
        return;
      }
      this.port.postMessage('complete');
    };
  }

  sendSamples() {
    if (!this.used) return;
    const samples = this.used === this.samples.length ? this.samples : this.samples.slice(0, this.used);
    this.port.postMessage(samples, [samples.buffer]);
    this.samples = new Float32Array(2048);
    this.used = 0;
  }

  process(inputs) {
    if (this.mode !== 'recording') return this.mode === 'paused';
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    let offset = 0;
    while (offset < channel.length) {
      const length = Math.min(this.samples.length - this.used, channel.length - offset);
      this.samples.set(channel.subarray(offset, offset + length), this.used);
      this.used += length;
      offset += length;
      if (this.used === this.samples.length) this.sendSamples();
    }
    return true;
  }
}

registerProcessor('clinic-capture', ClinicCapture);
