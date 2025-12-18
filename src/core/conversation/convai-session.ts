import { MicStream } from '../audio/mic-stream';

export interface ConvaiSessionOptions {
  agentId: string;
  apiKey?: string;
  baseUrl?: string;
  sampleRate?: number;
  onStatus?: (state: ConvaiStatus) => void;
  onTranscript?: (update: { text: string; isFinal: boolean; confidence?: number }) => void;
  onReply?: (payload: { text: string; emotion?: EmotionPayload; prosody?: ProsodyPayload }) => void;
  onAudio?: (pcm: Int16Array) => void;
}

export type ConvaiStatus = 'idle' | 'connecting' | 'connected' | 'error';

export interface EmotionPayload {
  primary?: string;
  valence?: number;
  arousal?: number;
}

export interface ProsodyPayload {
  speakingRate?: number;
  volumeDeltaDb?: number;
}

/**
 * Thin convai websocket client. Message formats are inferred from current docs;
 * unrecognized messages are logged for inspection.
 */
export class ConvaiSession {
  private readonly agentId: string;
  private readonly apiKey?: string;
  private readonly baseUrl: string;
  private readonly sampleRate: number;
  private readonly onStatus?: (state: ConvaiStatus) => void;
  private readonly onTranscript?: ConvaiSessionOptions['onTranscript'];
  private readonly onReply?: ConvaiSessionOptions['onReply'];
  private readonly onAudio?: ConvaiSessionOptions['onAudio'];

  private ws: WebSocket | null = null;
  private mic: MicStream | null = null;
  private closing = false;

  constructor(options: ConvaiSessionOptions) {
    this.agentId = options.agentId;
    this.apiKey = options.apiKey ?? import.meta.env.VITE_ELEVEN_API_KEY;
    this.baseUrl = options.baseUrl ?? 'https://api.elevenlabs.io';
    this.sampleRate = options.sampleRate ?? 16000;
    this.onStatus = options.onStatus;
    this.onTranscript = options.onTranscript;
    this.onReply = options.onReply;
    this.onAudio = options.onAudio;
  }

  async start(): Promise<void> {
    if (!this.apiKey) throw new Error('ElevenLabs API key missing for convai');
    if (this.ws) return;
    this.onStatus?.('connecting');
    this.closing = false;
    await this.startMic();
    try {
      const signed = await this.getSignedUrl();
      await this.openWebSocket(signed);
    } catch (err) {
      console.error('convai start failed', err);
      await this.stop();
      this.onStatus?.('error');
      throw err;
    }
  }

  async stop(): Promise<void> {
    this.closing = true;
    if (this.mic) {
      await this.mic.stop();
      this.mic = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.onStatus?.('idle');
  }

  private async getSignedUrl(): Promise<string> {
    const res = await fetch(
      `${this.baseUrl}/v1/convai/conversation/get-signed-url?agent_id=${this.agentId}`,
      {
        method: 'GET',
        headers: {
          'xi-api-key': this.apiKey as string,
          Accept: 'application/json'
        }
      }
    );
    if (!res.ok) {
      throw new Error(`convai signed URL failed: ${res.status} ${res.statusText}`);
    }
    const json = await res.json();
    const url = json?.signed_url || json?.signedUrl || json?.url;
    if (typeof url !== 'string') {
      throw new Error('convai signed URL missing in response');
    }
    return url;
  }

  private async openWebSocket(url: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        this.onStatus?.('connected');
        this.sendSessionConfig();
        resolve();
      };
      ws.onerror = (ev) => {
        console.error('convai ws error', ev);
        this.onStatus?.('error');
        if (!this.closing) reject(new Error('convai websocket error'));
      };
      ws.onclose = () => {
        this.ws = null;
        if (!this.closing) {
          this.onStatus?.('error');
        } else {
          this.onStatus?.('idle');
        }
      };
      ws.onmessage = (ev) => this.handleMessage(ev);
    });
  }

  private sendSessionConfig(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const msg = {
      type: 'session_update',
      session: {
        agent_id: this.agentId,
        input_audio_format: { mime_type: 'audio/pcm', sample_rate: this.sampleRate, channels: 1 },
        output_audio_format: { mime_type: 'audio/pcm', sample_rate: this.sampleRate, channels: 1 },
        metadata: { client: 'asltools', platform: 'web' }
      }
    };
    this.safeSend(JSON.stringify(msg));
  }

  private async startMic(): Promise<void> {
    this.mic = new MicStream({
      sampleRate: this.sampleRate,
      frameMs: 40,
      onFrame: (frame) => this.sendAudio(frame),
      onStatus: (status) => {
        if (status === 'error') {
          this.onStatus?.('error');
        } else if (status === 'running') {
          // mic permission granted; keep connecting state until ws open
        }
      }
    });
    await this.mic.start();
  }

  private sendAudio(frame: Int16Array): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(frame.buffer);
    } catch (err) {
      console.warn('convai audio send failed', err);
    }
  }

  private handleMessage(ev: MessageEvent): void {
    if (typeof ev.data === 'string') {
      this.handleJson(ev.data);
      return;
    }
    if (ev.data instanceof ArrayBuffer) {
      const int16 = new Int16Array(ev.data);
      this.onAudio?.(int16);
      return;
    }
    console.debug('convai unhandled message', ev.data);
  }

  private handleJson(text: string): void {
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      console.warn('convai non-json message', text.slice(0, 200));
      return;
    }
    const type = json.type || json.event;
    switch (type) {
      case 'transcript':
      case 'transcription':
      case 'asr':
        this.onTranscript?.({
          text: json.text ?? json.transcript ?? '',
          isFinal: !!json.final,
          confidence: typeof json.confidence === 'number' ? json.confidence : undefined
        });
        break;
      case 'agent_reply':
      case 'response':
        this.onReply?.({
          text: json.text ?? json.reply ?? '',
          emotion: sanitizeEmotion(json.emotion),
          prosody: sanitizeProsody(json.prosody)
        });
        break;
      default:
        if (json.text && json.final !== undefined) {
          this.onTranscript?.({
            text: json.text,
            isFinal: !!json.final,
            confidence: typeof json.confidence === 'number' ? json.confidence : undefined
          });
        } else if (json.reply) {
          this.onReply?.({
            text: json.reply,
            emotion: sanitizeEmotion(json.emotion),
            prosody: sanitizeProsody(json.prosody)
          });
        } else {
          console.debug('convai message', json);
        }
    }
  }

  private safeSend(payload: string | ArrayBuffer): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(payload);
    } catch (err) {
      console.warn('convai send failed', err);
    }
  }
}

function sanitizeEmotion(raw: any): EmotionPayload | undefined {
  if (!raw) return undefined;
  return {
    primary: typeof raw.primary === 'string' ? raw.primary : undefined,
    valence: num(raw.valence, -1, 1),
    arousal: num(raw.arousal, 0, 1)
  };
}

function sanitizeProsody(raw: any): ProsodyPayload | undefined {
  if (!raw) return undefined;
  return {
    speakingRate: num(raw.speakingRate, 0.5, 1.5),
    volumeDeltaDb: num(raw.volumeDeltaDb, -12, 12)
  };
}

function num(v: any, min: number, max: number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  return Math.min(max, Math.max(min, v));
}
