/**
 * Minimal audio player that decodes ArrayBuffers and plays via AudioContext.
 * Maintains a single active source; next play() stops the prior one.
 */
export class AudioPlayer {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private source: AudioBufferSourceNode | null = null;
  private playing = false;

  async play(buffer: ArrayBuffer, volumeDb = 0): Promise<void> {
    this.ensureContext();
    if (!this.ctx || !this.gain) return;
    this.stop();
    const audioBuffer = await this.ctx.decodeAudioData(buffer.slice(0));
    this.source = this.ctx.createBufferSource();
    this.source.buffer = audioBuffer;
    this.source.connect(this.gain);
    const gainVal = dbToGain(volumeDb);
    this.gain.gain.setValueAtTime(gainVal, this.ctx.currentTime);
    this.source.start();
    this.playing = true;
    this.source.onended = () => {
      this.playing = false;
      this.source = null;
    };
  }

  stop(): void {
    if (this.source) {
      try {
        this.source.stop();
      } catch {
        // ignore
      }
      this.source.disconnect();
      this.source = null;
    }
    this.playing = false;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  private ensureContext(): void {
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

function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}
