export interface ElevenLabsOptions {
  apiKey?: string;
  voiceId: string;
  modelId?: string;
  stability?: number;
  similarityBoost?: number;
  style?: number;
  useSpeakerBoost?: boolean;
  optimizeStreamingLatency?: number;
  outputFormat?: string;
}

export interface SynthParams {
  text: string;
  speed?: number;
  volumeDeltaDb?: number;
}

export interface SynthResult {
  audio: ArrayBuffer;
  fromCache: boolean;
  settings: Required<Pick<ElevenLabsOptions, 'voiceId' | 'modelId' | 'stability' | 'style'>>;
}

export interface SynthStreamResult {
  stream: ReadableStream<Uint8Array>;
  fromCache: false;
  settings: Required<Pick<ElevenLabsOptions, 'voiceId' | 'modelId' | 'stability' | 'style'>>;
}

type CacheKey = string;

/**
 * Thin browser-friendly ElevenLabs TTS client with a small LRU cache.
 * Expects a server-side proxy or environment-provided key; if no key is present,
 * synth requests will throw.
 */
export class ElevenLabsTTS {
  private endpoint = 'https://api.elevenlabs.io/v1/text-to-speech';
  private apiKey?: string;
  private voiceId: string;
  private modelId: string;
  private stability: number;
  private similarityBoost: number;
  private style: number;
  private useSpeakerBoost: boolean;
  private optimizeStreamingLatency: number;
  private outputFormat: string;
  private cache = new Map<CacheKey, ArrayBuffer>();
  private maxCache = 12;

  constructor(options: ElevenLabsOptions) {
    this.apiKey = options.apiKey ?? import.meta.env.VITE_ELEVEN_API_KEY;
    this.voiceId = options.voiceId;
    this.modelId = options.modelId ?? 'eleven_turbo_v2_5';
    this.stability = clamp(options.stability ?? 0.6, 0, 1);
    this.similarityBoost = clamp(options.similarityBoost ?? 0.65, 0, 1);
    this.style = clamp(options.style ?? 0.4, 0, 1);
    this.useSpeakerBoost = options.useSpeakerBoost ?? true;
    this.optimizeStreamingLatency = clampInt(options.optimizeStreamingLatency ?? 2, 0, 4);
    this.outputFormat = options.outputFormat ?? 'mp3_44100_128';
  }

  configure(options: Partial<ElevenLabsOptions>): void {
    if (options.apiKey) this.apiKey = options.apiKey;
    if (options.voiceId) this.voiceId = options.voiceId;
    if (options.modelId) this.modelId = options.modelId;
    if (options.stability !== undefined) this.stability = clamp(options.stability, 0, 1);
    if (options.similarityBoost !== undefined)
      this.similarityBoost = clamp(options.similarityBoost, 0, 1);
    if (options.style !== undefined) this.style = clamp(options.style, 0, 1);
    if (options.useSpeakerBoost !== undefined) this.useSpeakerBoost = options.useSpeakerBoost;
    if (options.optimizeStreamingLatency !== undefined)
      this.optimizeStreamingLatency = clampInt(options.optimizeStreamingLatency, 0, 4);
    if (options.outputFormat) this.outputFormat = options.outputFormat;
  }

  async synth(params: SynthParams): Promise<SynthResult> {
    if (!this.apiKey) {
      throw new Error('ElevenLabs API key missing (VITE_ELEVEN_API_KEY)');
    }
    const body = this.buildRequestBody(params.text);
    const cacheKey = this.makeKey(body);
    if (this.cache.has(cacheKey)) {
      return {
        audio: this.cache.get(cacheKey) as ArrayBuffer,
        fromCache: true,
        settings: {
          voiceId: this.voiceId,
          modelId: this.modelId,
          stability: this.stability,
          style: this.style
        }
      };
    }
    const res = await fetch(`${this.endpoint}/${this.voiceId}`, {
      method: 'POST',
      headers: {
        'xi-api-key': this.apiKey,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg'
      },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      throw new Error(`ElevenLabs TTS failed: ${res.status} ${res.statusText}`);
    }
    const audio = await res.arrayBuffer();
    this.put(cacheKey, audio);
    return {
      audio,
      fromCache: false,
      settings: {
        voiceId: this.voiceId,
        modelId: this.modelId,
        stability: this.stability,
        style: this.style
      }
    };
  }

  async synthStream(params: SynthParams): Promise<SynthStreamResult> {
    if (!this.apiKey) {
      throw new Error('ElevenLabs API key missing (VITE_ELEVEN_API_KEY)');
    }
    const body = this.buildRequestBody(params.text);
    const res = await fetch(`${this.endpoint}/${this.voiceId}/stream`, {
      method: 'POST',
      headers: {
        'xi-api-key': this.apiKey,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg'
      },
      body: JSON.stringify(body)
    });
    if (!res.ok || !res.body) {
      throw new Error(`ElevenLabs streaming TTS failed: ${res.status} ${res.statusText}`);
    }
    return {
      stream: res.body,
      fromCache: false,
      settings: {
        voiceId: this.voiceId,
        modelId: this.modelId,
        stability: this.stability,
        style: this.style
      }
    };
  }

  private buildRequestBody(text: string) {
    return {
      text: this.injectPauses(text),
      model_id: this.modelId,
      voice_settings: {
        stability: this.stability,
        similarity_boost: this.similarityBoost,
        style: this.style,
        use_speaker_boost: this.useSpeakerBoost
      },
      optimize_streaming_latency: this.optimizeStreamingLatency,
      output_format: this.outputFormat
    };
  }

  private makeKey(body: Record<string, unknown>): CacheKey {
    return JSON.stringify(body);
  }

  private put(key: CacheKey, audio: ArrayBuffer): void {
    this.cache.set(key, audio);
    if (this.cache.size > this.maxCache) {
      const first = this.cache.keys().next().value as CacheKey | undefined;
      if (first !== undefined) {
        this.cache.delete(first);
      }
    }
  }

  /**
   * Lightweight comma insertion to hint pauses. Avoids heavy SSML.
   */
  private injectPauses(text: string): string {
    return text.replace(/\\s{2,}/g, ' ');
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function clampInt(v: number, min: number, max: number): number {
  const n = Math.round(v);
  return Math.min(max, Math.max(min, n));
}
