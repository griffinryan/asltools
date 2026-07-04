/** Classifies why mic capture failed to start, so callers can show an actionable message. */
export type MicErrorReason =
  | 'permission-denied'
  | 'no-device'
  | 'not-readable'
  | 'insecure-context'
  | 'unknown';

export class MicStreamError extends Error {
  readonly reason: MicErrorReason;

  constructor(reason: MicErrorReason, cause?: unknown) {
    super(`MicStream failed to start: ${reason}`);
    this.name = 'MicStreamError';
    this.reason = reason;
    if (cause !== undefined) {
      (this as { cause?: unknown }).cause = cause;
    }
  }
}

function classifyMicError(err: unknown): MicErrorReason {
  if (err instanceof MicStreamError) return err.reason;
  const name = err instanceof DOMException ? err.name : undefined;
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'permission-denied';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'no-device';
    case 'NotReadableError':
    case 'AbortError':
      return 'not-readable';
    default:
      return 'unknown';
  }
}

export interface MicStreamOptions {
  sampleRate?: number;
  frameMs?: number;
  onFrame: (frame: Int16Array) => void;
  onStatus?: (status: 'idle' | 'starting' | 'running' | 'error', reason?: MicErrorReason) => void;
}

/**
 * Lightweight microphone PCM streamer using ScriptProcessor.
 * Emits mono Int16 frames at the target sample rate.
 */
export class MicStream {
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private media: MediaStream | null = null;
  private readonly targetRate: number;
  private readonly frameMs: number;
  private readonly onFrame: (frame: Int16Array) => void;
  private readonly onStatus?: (
    status: 'idle' | 'starting' | 'running' | 'error',
    reason?: MicErrorReason
  ) => void;

  constructor(options: MicStreamOptions) {
    this.targetRate = options.sampleRate ?? 16000;
    this.frameMs = options.frameMs ?? 40;
    this.onFrame = options.onFrame;
    this.onStatus = options.onStatus;
  }

  async start(): Promise<void> {
    if (this.ctx) return;
    this.onStatus?.('starting');
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new MicStreamError('insecure-context');
      }
      this.media = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      this.ctx = new AudioContext();
      // Some browsers create AudioContext in a 'suspended' state until an
      // explicit resume(); without this, onaudioprocess never fires and mic
      // permission can appear granted while zero audio is actually captured.
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      this.source = this.ctx.createMediaStreamSource(this.media);
      const bufferSize = 2048;
      this.processor = this.ctx.createScriptProcessor(bufferSize, 1, 1);
      this.processor.onaudioprocess = (event) => {
        const input = event.inputBuffer.getChannelData(0);
        const down = downsample(input, this.ctx?.sampleRate ?? 48000, this.targetRate);
        if (down.length) {
          this.onFrame(down);
        }
      };
      this.source.connect(this.processor);
      this.processor.connect(this.ctx.destination);
      this.onStatus?.('running');
    } catch (err) {
      const reason = classifyMicError(err);
      console.error(`MicStream start failed (${reason})`, err);
      this.onStatus?.('error', reason);
      await this.stop();
      throw err instanceof MicStreamError ? err : new MicStreamError(reason, err);
    }
  }

  async stop(): Promise<void> {
    if (this.processor) {
      try {
        this.processor.disconnect();
      } catch {
        // ignore
      }
      this.processor.onaudioprocess = null;
      this.processor = null;
    }
    if (this.source) {
      try {
        this.source.disconnect();
      } catch {
        // ignore
      }
      this.source = null;
    }
    if (this.ctx) {
      try {
        await this.ctx.close();
      } catch {
        // ignore
      }
      this.ctx = null;
    }
    if (this.media) {
      for (const t of this.media.getTracks()) {
        try {
          t.stop();
        } catch {
          // ignore
        }
      }
      this.media = null;
    }
    this.onStatus?.('idle');
  }
}

function downsample(input: Float32Array, inputRate: number, targetRate: number): Int16Array {
  if (targetRate === inputRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      out[i] = clampInt(input[i] * 32768, -32768, 32767);
    }
    return out;
  }
  const ratio = inputRate / targetRate;
  const length = Math.floor(input.length / ratio);
  const out = new Int16Array(length);
  let idx = 0;
  let i = 0;
  while (idx < length) {
    const next = Math.floor((idx + 1) * ratio);
    let sum = 0;
    let count = 0;
    for (; i < next && i < input.length; i++) {
      sum += input[i];
      count++;
    }
    const sample = count ? sum / count : 0;
    out[idx] = clampInt(sample * 32768, -32768, 32767);
    idx++;
  }
  return out;
}

function clampInt(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(v)));
}
