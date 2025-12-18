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
  private lastCommit = 0;
  private bufferedMs = 0;
  private readyForAudio = false;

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
    this.lastCommit = performance.now();
    this.bufferedMs = 0;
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
    this.readyForAudio = false;
    if (this.mic) {
      await this.mic.stop();
      this.mic = null;
    }
    if (this.ws) {
      try {
        this.ws.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
        this.ws.send(JSON.stringify({ type: 'input_audio_buffer.clear' }));
      } catch {
        // ignore
      }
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
    const requestUrl = `${this.baseUrl}/v1/convai/conversation/get-signed-url?agent_id=${this.agentId}`;
    const res = await fetch(requestUrl, {
      method: 'GET',
      headers: {
        'xi-api-key': this.apiKey as string,
        Accept: 'application/json'
      }
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      console.error('convai signed URL fetch failed', res.status, res.statusText, body.slice(0, 200));
      throw new Error(`convai signed URL failed: ${res.status} ${res.statusText}`);
    }
    const json = await res.json();
    const signedUrl = json?.signed_url || json?.signedUrl || json?.url;
    if (typeof signedUrl !== 'string') {
      throw new Error('convai signed URL missing in response');
    }
    return signedUrl;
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
      ws.onclose = (ev) => {
        if (ev.code || ev.reason) {
          console.warn('convai ws closed', { code: ev.code, reason: ev.reason });
        }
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
      // The convai websocket mirrors the OpenAI realtime schema: use session.update
      type: 'session.update',
      session: {
        agent_id: this.agentId,
        user_input_audio_format: 'pcm_16000',
        agent_output_audio_format: 'pcm_16000',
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
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.readyForAudio) return;
    const now = performance.now();
    const audio = encodePcmToBase64(frame);
    try {
      this.logSend({ type: 'input_audio_buffer.append' });
      this.ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio }));
      this.bufferedMs += (frame.length / this.sampleRate) * 1000;
      if (now - this.lastCommit > 320 || this.bufferedMs > 640) {
        this.logSend({ type: 'input_audio_buffer.commit' });
        this.ws.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
        this.lastCommit = now;
        this.bufferedMs = 0;
      }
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
    const type = json.type || json.event || json.message_type;
    if (type) {
      console.debug('convai message type', type);
    }
    switch (type) {
      case 'conversation_initiation_metadata':
      case 'conversation_initiation_metadata_event':
        // Session metadata; no UI action needed but avoid spurious logs.
        this.readyForAudio = true;
        break;
      case 'transcript':
      case 'transcription':
      case 'asr':
      case 'user_transcript':
        this.onTranscript?.({
          text: json.text ?? json.transcript ?? '',
          isFinal: !!json.final || type === 'user_transcript',
          confidence: typeof json.confidence === 'number' ? json.confidence : undefined
        });
        break;
      case 'tentative_user_transcript':
        this.onTranscript?.({
          text: json.text ?? json.transcript ?? '',
          isFinal: false,
          confidence: typeof json.confidence === 'number' ? json.confidence : undefined
        });
        break;
      case 'agent_reply':
      case 'response':
      case 'agent_response':
        this.onReply?.({
          text: json.text ?? json.reply ?? '',
          emotion: sanitizeEmotion(json.emotion),
          prosody: sanitizeProsody(json.prosody)
        });
        break;
      case 'conversation_response':
      case 'agent_response_chunk':
        if (json.text || json.reply) {
          this.onReply?.({
            text: json.text ?? json.reply ?? '',
            emotion: sanitizeEmotion(json.emotion),
            prosody: sanitizeProsody(json.prosody)
          });
        }
        if (json.audio_base64 || json.output_audio || json.output_audio_base64) {
          const base64 = (json.audio_base64 ?? json.output_audio ?? json.output_audio_base64) as
            | string
            | undefined;
          if (base64) {
            const pcm = decodeBase64ToPcm(base64);
            if (pcm) this.onAudio?.(pcm);
          }
        }
        break;
      case 'ping':
        this.safeSend(JSON.stringify({ type: 'pong' }));
        break;
      case 'error':
        console.error('convai server error', json);
        this.onStatus?.('error');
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
        } else if (json.audio_base64 || json.audio || json.output_audio || json.output_audio_base64) {
          const base64 = (json.audio_base64 ?? json.output_audio_base64 ?? json.output_audio ?? json.audio) as string;
          const pcm = decodeBase64ToPcm(base64);
          if (pcm) this.onAudio?.(pcm);
        } else {
          console.debug('convai message', json);
        }
    }
  }

  private safeSend(payload: string | ArrayBuffer): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.logSend(payload);
      this.ws.send(payload);
    } catch (err) {
      console.warn('convai send failed', err);
    }
  }

  private logSend(payload: string | ArrayBuffer | Record<string, unknown>): void {
    try {
      const obj =
        typeof payload === 'string'
          ? JSON.parse(payload)
          : payload instanceof ArrayBuffer
            ? { type: 'binary', bytes: payload.byteLength }
            : payload;
      if (obj && typeof obj === 'object' && 'type' in obj) {
        console.debug('convai send', (obj as any).type);
      }
    } catch {
      // ignore log errors
    }
  }
}

function encodePcmToBase64(frame: Int16Array): string {
  const view = new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength);
  let str = '';
  for (let i = 0; i < view.length; i++) {
    str += String.fromCharCode(view[i]);
  }
  return btoa(str);
}

function decodeBase64ToPcm(base64: string): Int16Array | null {
  try {
    const binary = atob(base64);
    const buf = new ArrayBuffer(binary.length);
    const view = new Uint8Array(buf);
    for (let i = 0; i < binary.length; i++) {
      view[i] = binary.charCodeAt(i);
    }
    return new Int16Array(buf);
  } catch (err) {
    console.warn('convai audio decode failed', err);
    return null;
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
