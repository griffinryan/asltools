/**
 * Minimal PCM16 (mono, 16k) enqueuing player. Converts to AudioContext sample rate
 * and schedules buffers back-to-back for low-latency playback.
 */
export class PcmPlayer {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private nextTime = 0;

  enqueue(int16: Int16Array, sampleRate = 16000, volumeDb = 0): void {
    this.ensure();
    if (!this.ctx || !this.gain) return;
    const ctx = this.ctx;
    const targetRate = ctx.sampleRate;
    const floatData = resample(int16, sampleRate, targetRate);
    const buffer = ctx.createBuffer(1, floatData.length, targetRate);
    const copy = new Float32Array(floatData.length);
    copy.set(floatData);
    buffer.copyToChannel(copy, 0);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.gain);
    const gainVal = dbToGain(volumeDb);
    this.gain.gain.setValueAtTime(gainVal, ctx.currentTime);
    const startAt = Math.max(this.nextTime, ctx.currentTime + 0.01);
    src.start(startAt);
    this.nextTime = startAt + buffer.duration;
    src.onended = () => {
      if (ctx.currentTime + 0.2 > this.nextTime) {
        this.nextTime = ctx.currentTime;
      }
    };
  }

  stop(): void {
    if (this.ctx) {
      try {
        this.ctx.close();
      } catch {
        // ignore
      }
    }
    this.ctx = null;
    this.gain = null;
    this.nextTime = 0;
  }

  private ensure(): void {
    if (!this.ctx) {
      this.ctx = new AudioContext();
    }
    if (!this.gain && this.ctx) {
      this.gain = this.ctx.createGain();
      this.gain.gain.value = 1;
      this.gain.connect(this.ctx.destination);
    }
  }
}

function resample(int16: Int16Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) {
    const out = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      out[i] = int16[i] / 32768;
    }
    return out;
  }
  const ratio = fromRate / toRate;
  const length = Math.floor(int16.length / ratio);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const idx = i * ratio;
    const i0 = Math.floor(idx);
    const i1 = Math.min(int16.length - 1, i0 + 1);
    const t = idx - i0;
    const sample = int16[i0] * (1 - t) + int16[i1] * t;
    out[i] = sample / 32768;
  }
  return out;
}

function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}
