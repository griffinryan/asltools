import { MicStream } from '../audio/mic-stream';
import type { AnimationPlan } from './types';

export interface ConvaiSessionOptions {
  agentId: string;
  apiKey?: string;
  baseUrl?: string;
  sampleRate?: number;
  onStatus?: (state: ConvaiStatus) => void;
  onTranscript?: (update: { text: string; isFinal: boolean; confidence?: number }) => void;
  onReply?: (payload: {
    text: string;
    emotion?: EmotionPayload;
    prosody?: ProsodyPayload;
    animation?: AnimationPlan;
  }) => void;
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
  private readyForAudio = false;
  private conversationId?: string;
  private userAudioFormat?: string;
  private agentAudioFormat?: string;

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
    this.readyForAudio = false;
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
        this.sendConversationInit();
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

  private sendConversationInit(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const msg = {
      type: 'conversation_initiation_client_data',
      dynamic_variables: {
        client: 'asltools',
        platform: 'web'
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
    const audio = encodePcmToBase64(frame);
    try {
      this.logSend({ user_audio_chunk: '...' });
      this.ws.send(JSON.stringify({ user_audio_chunk: audio }));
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
    let type = json.type || json.event || json.message_type;
    if (!type) {
      if (json.conversation_initiation_metadata_event) {
        type = 'conversation_initiation_metadata';
      } else if (json.user_transcription_event) {
        type = 'user_transcript';
      } else if (json.agent_response_event) {
        type = 'agent_response';
      } else if (json.audio_event) {
        type = 'audio';
      } else if (json.ping_event) {
        type = 'ping';
      }
    }
    if (type) {
      console.debug('convai message type', type);
    }
    switch (type) {
      case 'conversation_initiation_metadata':
      case 'conversation_initiation_metadata_event':
        this.readyForAudio = true;
        this.conversationId = json?.conversation_initiation_metadata_event?.conversation_id;
        this.userAudioFormat =
          json?.conversation_initiation_metadata_event?.user_input_audio_format;
        this.agentAudioFormat =
          json?.conversation_initiation_metadata_event?.agent_output_audio_format;
        if (this.userAudioFormat && this.userAudioFormat !== 'pcm_16000') {
          console.warn('convai user audio format mismatch', this.userAudioFormat);
        }
        break;
      case 'user_transcript':
        this.onTranscript?.({
          text: json?.user_transcription_event?.user_transcript ?? '',
          isFinal: true,
          confidence: undefined
        });
        break;
      case 'agent_response':
        this.onReply?.({
          text: json?.agent_response_event?.agent_response ?? '',
          emotion: sanitizeEmotion(json.emotion),
          prosody: sanitizeProsody(json.prosody)
        });
        break;
      case 'audio': {
        const base64 = json?.audio_event?.audio_base_64 as string | undefined;
        if (base64) {
          const pcm = decodeBase64ToPcm(base64);
          if (pcm) this.onAudio?.(pcm);
        }
        break;
      }
      case 'ping':
        this.safeSend(
          JSON.stringify({ type: 'pong', event_id: json?.ping_event?.event_id })
        );
        break;
      case 'error':
        console.error('convai server error', json);
        this.onStatus?.('error');
        break;
      default:
        console.debug('convai message', json);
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
