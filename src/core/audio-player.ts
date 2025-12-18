/**
 * Minimal audio player that decodes ArrayBuffers and plays via AudioContext.
 * Maintains a single active source; next play() stops the prior one. Also
 * supports streaming playback via MediaSource when available.
 */
export class AudioPlayer {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private source: AudioBufferSourceNode | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private mediaSource: MediaSource | null = null;
  private mediaSourceUrl: string | null = null;
  private streamReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private playing = false;
  private playingStream = false;

  async play(buffer: ArrayBuffer, volumeDb = 0): Promise<void> {
    this.ensureContext();
    if (!this.ctx || !this.gain) return;
    this.stop();
    const audioBuffer = await this.ctx.decodeAudioData(buffer.slice(0) as ArrayBuffer);
    await new Promise<void>((resolve) => {
      this.source = this.ctx!.createBufferSource();
      this.source.buffer = audioBuffer;
      this.source.connect(this.gain!);
      const gainVal = dbToGain(volumeDb);
      this.gain!.gain.setValueAtTime(gainVal, this.ctx!.currentTime);
      this.source.start();
      this.playing = true;
      this.playingStream = false;
      this.source.onended = () => {
        this.playing = false;
        this.source = null;
        resolve();
      };
    });
  }

  async playStream(stream: ReadableStream<Uint8Array>, volumeDb = 0): Promise<void> {
    this.stop();
    if (!this.supportsStreaming()) {
      const buffered = await this.collectStream(stream);
      return this.play(buffered.slice().buffer as ArrayBuffer, volumeDb);
    }
    const bufferedChunks: Uint8Array[] = [];
    let bufferedLength = 0;
    const audio = this.ensureAudioElement();
    const mediaSource = new MediaSource();
    const url = URL.createObjectURL(mediaSource);
    this.mediaSource = mediaSource;
    this.mediaSourceUrl = url;
    audio.volume = clampVolume(dbToGain(volumeDb));
    audio.src = url;
    this.playing = false;
    this.playingStream = true;

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const cleanup = (ended: boolean) => {
        if (settled) return;
        settled = true;
        if (this.streamReader) {
          try {
            this.streamReader.cancel();
          } catch {
            // ignore
          }
        }
        this.streamReader = null;
        if (this.mediaSource && this.mediaSource.readyState === 'open') {
          try {
            this.mediaSource.endOfStream();
          } catch {
            // ignore
          }
        }
        if (this.mediaSourceUrl) {
          URL.revokeObjectURL(this.mediaSourceUrl);
        }
        this.mediaSource = null;
        this.mediaSourceUrl = null;
        this.playing = false;
        this.playingStream = false;
        if (ended) {
          resolve();
        } else {
          reject(new Error('Streaming playback ended unexpectedly.'));
        }
      };

      const onEnded = () => cleanup(true);
      const onError = () => cleanup(false);

      audio.addEventListener('ended', onEnded, { once: true });
      audio.addEventListener('error', onError, { once: true });
      mediaSource.addEventListener('error', onError, { once: true });
      mediaSource.addEventListener(
        'sourceopen',
        async () => {
          try {
            const sourceBuffer = mediaSource.addSourceBuffer('audio/mpeg');
            const reader = stream.getReader();
            this.streamReader = reader;
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              if (value && value.length) {
                bufferedChunks.push(value);
                bufferedLength += value.length;
                await this.appendChunk(sourceBuffer, mediaSource, value);
                if (audio.paused) {
                  await audio.play().catch(() => {
                    // autoplay might fail; keep buffering
                  });
                }
              }
            }
            await this.waitForBuffer(sourceBuffer);
            if (mediaSource.readyState === 'open') {
              mediaSource.endOfStream();
            }
            if (audio.paused) {
              try {
                await audio.play();
              } catch {
                // Autoplay likely blocked; fall back to buffered playback.
                const merged = this.mergeChunks(bufferedChunks, bufferedLength);
                this.stop();
                await this.play(merged.buffer as ArrayBuffer, volumeDb);
                resolve();
                return;
              }
            }
            this.playing = true;
          } catch (err) {
            onError();
            console.error('Streaming audio failed', err);
            // Best-effort buffered fallback if we have data
            if (bufferedChunks.length) {
              const merged = this.mergeChunks(bufferedChunks, bufferedLength);
              this.stop();
              await this.play(merged.buffer as ArrayBuffer, volumeDb);
              resolve();
              return;
            }
          }
        },
        { once: true }
      );
    });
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
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.removeAttribute('src');
      try {
        this.audioEl.load();
      } catch {
        // ignore
      }
    }
    if (this.mediaSource && this.mediaSource.readyState === 'open') {
      try {
        this.mediaSource.endOfStream();
      } catch {
        // ignore
      }
    }
    if (this.streamReader) {
      try {
        this.streamReader.cancel();
      } catch {
        // ignore
      }
      this.streamReader = null;
    }
    if (this.mediaSourceUrl) {
      URL.revokeObjectURL(this.mediaSourceUrl);
      this.mediaSourceUrl = null;
    }
    this.mediaSource = null;
    this.playing = false;
    this.playingStream = false;
  }

  isPlaying(): boolean {
    return this.playing || this.playingStream;
  }

  supportsStreaming(): boolean {
    return typeof MediaSource !== 'undefined';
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

  private ensureAudioElement(): HTMLAudioElement {
    if (!this.audioEl) {
      this.audioEl = new Audio();
    }
    return this.audioEl;
  }

  private async collectStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.length;
      }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    return merged;
  }

  private appendChunk(
    sourceBuffer: SourceBuffer,
    mediaSource: MediaSource,
    chunk: Uint8Array
  ): Promise<void> {
    const copy = new Uint8Array(chunk);
    return new Promise((resolve, reject) => {
      const doAppend = () => {
        if (mediaSource.readyState === 'closed') {
          reject(new Error('MediaSource closed before append'));
          return;
        }
        try {
          sourceBuffer.appendBuffer(copy.buffer);
          sourceBuffer.addEventListener('updateend', () => resolve(), { once: true });
        } catch (err) {
          reject(err instanceof Error ? err : new Error('Failed to append audio chunk'));
        }
      };
      if (sourceBuffer.updating) {
        sourceBuffer.addEventListener('updateend', () => doAppend(), { once: true });
      } else {
        doAppend();
      }
    });
  }

  private waitForBuffer(sourceBuffer: SourceBuffer): Promise<void> {
    if (!sourceBuffer.updating) return Promise.resolve();
    return new Promise((resolve) =>
      sourceBuffer.addEventListener('updateend', () => resolve(), { once: true })
    );
  }

  private mergeChunks(chunks: Uint8Array[], total: number): Uint8Array {
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    return merged;
  }
}

function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

function clampVolume(val: number): number {
  return Math.min(1, Math.max(0, val));
}
