/* global AudioWorkletProcessor, registerProcessor, sampleRate */

// Audio-thread only: no fetch, model, microphone request or audible output.
// A phase-bank low-pass FIR prevents high-frequency input from aliasing into
// the 16 kHz speech signal. Input and output cursors span render quanta.
class SpeechResampler {
  constructor(sourceRate, targetRate, emit) {
    this.ratio = sourceRate / targetRate;
    this.emit = emit;
    this.half = Math.ceil(Math.max(32, Math.min(512, 32 * Math.max(1, this.ratio))) / 2);
    this.taps = this.half * 2;
    this.phases = 256;
    this.ring = new Float32Array(8192);
    this.inputCount = 0;
    this.outputCount = 0;
    this.bank = new Float32Array(this.phases * this.taps);
    const cutoff = 0.45 * Math.min(1, targetRate / sourceRate);
    for (let phase = 0; phase < this.phases; phase++) {
      let sum = 0;
      for (let tap = 0; tap < this.taps; tap++) {
        const distance = tap - this.half + 1 - phase / this.phases;
        const angle = 2 * Math.PI * cutoff * distance;
        const sinc = Math.abs(angle) < 1e-12 ? 1 : Math.sin(angle) / angle;
        const window = Math.abs(distance) >= this.half ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * distance / this.half);
        const value = 2 * cutoff * sinc * window;
        this.bank[phase * this.taps + tap] = value;
        sum += value;
      }
      for (let tap = 0; tap < this.taps; tap++) this.bank[phase * this.taps + tap] /= sum;
    }
  }

  push(channels) {
    const frames = channels[0]?.length || 0;
    for (let frame = 0; frame < frames; frame++) {
      let mixed = 0;
      for (const channel of channels) {
        const value = channel[frame];
        if (Number.isFinite(value)) mixed += value;
      }
      this.ring[this.inputCount % this.ring.length] = mixed / channels.length;
      this.inputCount++;
      // Also bound memory for a larger-than-normal render quantum.
      if ((frame & 127) === 127) this.drain(false);
    }
    this.drain(false);
  }

  drain(final) {
    while (this.outputCount * this.ratio < this.inputCount) {
      const position = this.outputCount * this.ratio;
      const center = Math.floor(position);
      if (!final && center + this.half >= this.inputCount) break;
      const phase = Math.min(this.phases - 1, Math.floor((position - center) * this.phases));
      let result = 0;
      for (let tap = 0; tap < this.taps; tap++) {
        const index = center - this.half + 1 + tap;
        if (index >= 0 && index < this.inputCount) result += this.ring[index % this.ring.length] * this.bank[phase * this.taps + tap];
      }
      this.emit(result);
      this.outputCount++;
    }
  }

  finishRegion() {
    this.drain(true);
    this.inputCount = 0;
    this.outputCount = 0;
    this.ring.fill(0);
  }
}

class ColdCallPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.batchSamples = this.targetRate * 8;
    this.bytes = new Uint8Array(this.batchSamples * 2);
    this.view = new DataView(this.bytes.buffer);
    this.used = 0;
    this.emittedSamples = 0;
    this.sequence = 0;
    this.running = false;
    this.started = false;
    this.stopped = false;
    this.resampler = new SpeechResampler(sampleRate, this.targetRate, value => this.append(value));
    this.port.onmessage = event => {
      const command = event.data?.type;
      if (this.stopped) return;
      if (command === "start" && !this.started) { this.started = true; this.running = true; }
      if (command === "pause" && this.running) { this.running = false; this.resampler.finishRegion(); }
      if (command === "resume" && this.started) this.running = true;
      if (command === "stop") {
        this.running = false;
        this.resampler.finishRegion();
        // A zero-length final marker is deliberate when the last 8 s batch
        // was already emitted. The local service skips its ASR invocation.
        if (this.started) this.send(true);
        this.stopped = true;
        this.port.postMessage({ type: "stopped" });
      }
    };
  }

  append(value) {
    const finite = Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
    this.view.setInt16(this.used * 2, Math.round(finite * (finite < 0 ? 32768 : 32767)), true);
    this.used++;
    if (this.used === this.batchSamples) this.send(false);
  }

  send(final) {
    const samples = this.used;
    const pcm = samples === this.batchSamples ? this.bytes.buffer : this.bytes.buffer.slice(0, samples * 2);
    const startMs = this.emittedSamples * 1000 / this.targetRate;
    this.emittedSamples += samples;
    this.sequence++;
    this.port.postMessage({ type: "batch", sequence: this.sequence, startMs, endMs: this.emittedSamples * 1000 / this.targetRate, sampleRate: this.targetRate, final, pcm }, [pcm]);
    this.bytes = new Uint8Array(this.batchSamples * 2);
    this.view = new DataView(this.bytes.buffer);
    this.used = 0;
  }

  process(inputs, outputs) {
    // The graph must reach an output to be pulled, but it must never echo.
    for (const output of outputs) for (const channel of output) channel.fill(0);
    if (this.running && inputs[0]?.length) this.resampler.push(inputs[0]);
    return !this.stopped;
  }
}

registerProcessor("caraaios-cold-call-pcm-v1", ColdCallPcmProcessor);
