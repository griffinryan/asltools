import { MicStream } from '../audio/mic-stream';
import type { AnimationPlan } from './types';

export interface RealtimeSessionOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  voice?: string;
  sampleRate?: number;
  onStatus?: (state: RealtimeStatus) => void;
  onTranscript?: (update: { text: string; isFinal: boolean; confidence?: number }) => void;
  onReply?: (payload: {
    text: string;
    emotion?: EmotionPayload;
    prosody?: ProsodyPayload;
    animation?: AnimationPlan;
  }) => void;
  onAudio?: (pcm: Int16Array) => void;
  onError?: (err: unknown) => void;
  instructions?: string;
}

export type RealtimeStatus = 'idle' | 'connecting' | 'connected' | 'error';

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
 * OpenAI Realtime websocket client, aligned to the cookbook flow.
 */
export class RealtimeSession {
  private readonly apiKey?: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly voice: string;
  private readonly sampleRate: number;
  private readonly onStatus?: (state: RealtimeStatus) => void;
  private readonly onTranscript?: RealtimeSessionOptions['onTranscript'];
  private readonly onReply?: RealtimeSessionOptions['onReply'];
  private readonly onAudio?: RealtimeSessionOptions['onAudio'];
  private readonly onError?: RealtimeSessionOptions['onError'];
  private readonly instructions?: string;

  private ws: WebSocket | null = null;
  private mic: MicStream | null = null;
  private closing = false;
  private readyForAudio = false;
  private responseRequested = false;
  private transcriptText = '';
  private responseText = '';
  private responseTranscript = '';
  private eventSeq = 0;

  constructor(options: RealtimeSessionOptions) {
    this.apiKey = options.apiKey ?? import.meta.env.VITE_OPENAI_API_KEY;
    this.baseUrl =
      options.baseUrl ??
      `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(
        options.model ?? 'gpt-realtime'
      )}`;
    this.model = options.model ?? 'gpt-realtime';
    this.voice = options.voice ?? 'shimmer';
    this.sampleRate = options.sampleRate ?? 24000;
    this.onStatus = options.onStatus;
    this.onTranscript = options.onTranscript;
    this.onReply = options.onReply;
    this.onAudio = options.onAudio;
    this.onError = options.onError;
    this.instructions = options.instructions;
  }

  async start(): Promise<void> {
    if (!this.apiKey) throw new Error('OpenAI API key missing for realtime');
    if (this.ws) return;
    this.onStatus?.('connecting');
    this.closing = false;
    await this.openWebSocket();
  }

  async prepareMic(): Promise<void> {
    await this.startMic();
  }

  async stop(): Promise<void> {
    this.closing = true;
    this.readyForAudio = false;
    this.responseRequested = false;
    this.transcriptText = '';
    this.responseText = '';
    this.responseTranscript = '';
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

  private async openWebSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      const protocols: string[] = ['realtime', 'openai-beta.realtime-v1'];
      if (this.apiKey) {
        protocols.push(`openai-insecure-api-key.${this.apiKey}`);
      }
      const ws = new WebSocket(this.baseUrl, protocols);
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        resolve();
      };
      ws.onerror = (ev) => {
        console.error('realtime ws error', ev);
        this.onStatus?.('error');
        this.onError?.(ev);
        if (!this.closing) reject(new Error('realtime websocket error'));
      };
      ws.onclose = (ev) => {
        if (ev.code || ev.reason) {
          console.warn('realtime ws closed', { code: ev.code, reason: ev.reason });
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

  private async startMic(): Promise<void> {
    if (this.mic) return;
    this.mic = new MicStream({
      sampleRate: this.sampleRate,
      frameMs: 40,
      onFrame: (frame) => this.sendAudio(frame),
      onStatus: (status) => {
        if (status === 'error') {
          this.onStatus?.('error');
        }
      }
    });
    await this.mic.start();
  }

  private sendSessionUpdate(): void {
    const instructions =
      this.instructions ??
      'You may receive visual context tags like [[VIS ...]]. Use them to ground replies and avatar behavior. Do not respond directly to them.';
    this.sendJson({
      type: 'session.update',
      session: {
        voice: this.voice,
        instructions,
        modalities: ['audio', 'text'],
        input_audio_format: 'pcm16',
        output_audio_format: 'pcm16',
        input_audio_transcription: { model: 'gpt-4o-transcribe' },
        turn_detection: {
          type: 'server_vad',
          create_response: false,
          interrupt_response: true
        }
      }
    });
  }

  sendInputText(text: string, options?: { requestResponse?: boolean }): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.sendJson({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: trimmed }]
      }
    });
    if (options?.requestResponse ?? true) {
      this.requestResponse();
    }
  }

  sendSystemText(text: string, options?: { requestResponse?: boolean }): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.sendJson({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'system',
        content: [{ type: 'input_text', text: trimmed }]
      }
    });
    if (options?.requestResponse) {
      this.requestResponse();
    }
  }

  private sendAudio(frame: Int16Array): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.readyForAudio) return;
    const audio = encodePcmToBase64(frame);
    try {
      this.ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio }));
    } catch (err) {
      console.warn('realtime audio send failed', err);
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
    console.debug('realtime unhandled message', ev.data);
  }

  private handleJson(text: string): void {
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      console.warn('realtime non-json message', text.slice(0, 200));
      return;
    }
    const type = json.type as string | undefined;
    if (!type) return;
    switch (type) {
      case 'session.created':
        this.onStatus?.('connected');
        this.sendSessionUpdate();
        break;
      case 'session.updated':
        this.readyForAudio = true;
        void this.startMic();
        break;
      case 'input_audio_buffer.speech_started':
        this.responseRequested = false;
        this.transcriptText = '';
        break;
      case 'input_audio_buffer.speech_stopped':
        break;
      case 'conversation.item.input_audio_transcription.delta':
      case 'conversation.item.input_audio_transcription.completed': {
        const isFinal = type.endsWith('.completed');
        const transcript = extractTranscript(json);
        if (isFinal) {
          const finalText = transcript || this.transcriptText;
          if (finalText) {
            this.onTranscript?.({ text: finalText, isFinal: true });
          }
          this.transcriptText = '';
          this.requestResponse();
        } else if (transcript) {
          this.transcriptText += transcript;
          this.onTranscript?.({ text: this.transcriptText, isFinal: false });
        }
        break;
      }
      case 'response.audio.delta': {
        const base64 = json?.delta ?? json?.audio ?? json?.audio_base64;
        if (typeof base64 === 'string') {
          const pcm = decodeBase64ToPcm(base64);
          if (pcm) this.onAudio?.(pcm);
        }
        break;
      }
      case 'response.text.delta':
      case 'response.output_text.delta': {
        const delta = json?.delta ?? json?.text ?? '';
        if (typeof delta === 'string') {
          this.responseText += delta;
        }
        break;
      }
      case 'response.audio_transcript.delta':
      case 'response.output_audio_transcript.delta': {
        const delta = json?.delta ?? json?.transcript ?? '';
        if (typeof delta === 'string') {
          this.responseTranscript += delta;
        }
        break;
      }
      case 'response.text.done':
      case 'response.output_text.done': {
        const textValue = json?.text ?? json?.content ?? json?.output_text;
        if (typeof textValue === 'string') {
          this.responseText = textValue;
        }
        break;
      }
      case 'response.audio_transcript.done':
      case 'response.output_audio_transcript.done': {
        const textValue = json?.transcript ?? json?.text;
        if (typeof textValue === 'string') {
          this.responseTranscript = textValue;
        }
        break;
      }
      case 'response.done': {
        const fallbackText = extractResponseText(json);
        const finalText = this.responseText || this.responseTranscript || fallbackText;
        if (finalText) {
          this.onReply?.({ text: finalText });
        }
        this.responseText = '';
        this.responseTranscript = '';
        this.responseRequested = false;
        break;
      }
      case 'error':
        this.handleServerError(json);
        break;
      default:
        break;
    }
  }

  private safeSend(payload: string): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(payload);
      return true;
    } catch (err) {
      console.warn('realtime send failed', err);
      return false;
    }
  }

  private sendJson(message: Record<string, unknown>): string | null {
    const eventId = this.nextEventId();
    const sent = this.safeSend(JSON.stringify({ event_id: eventId, ...message }));
    return sent ? eventId : null;
  }

  private requestResponse(): void {
    if (this.responseRequested) return;
    const sent = this.sendJson({ type: 'response.create' });
    if (sent) {
      this.responseRequested = true;
    }
  }

  private nextEventId(): string {
    this.eventSeq += 1;
    return `rt_${Date.now()}_${this.eventSeq}`;
  }

  private handleServerError(json: any): void {
    const err = json?.error ?? json;
    const code = String(err?.code ?? 'unknown');
    const message = String(err?.message ?? 'Realtime error');
    const eventId = err?.event_id ?? json?.event_id;

    if (code === 'input_audio_buffer_commit_empty') {
      console.warn('Realtime non-fatal error', { code, message, eventId });
      return;
    }

    console.error('realtime server error', { code, message, eventId, raw: json });
    this.onStatus?.('error');
    this.onError?.({ code, message, eventId, raw: json });
    this.responseRequested = false;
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
    console.warn('realtime audio decode failed', err);
    return null;
  }
}

function extractTranscript(event: any): string | null {
  if (typeof event?.delta === 'string') return event.delta;
  if (typeof event?.transcript === 'string') return event.transcript;
  if (typeof event?.text === 'string') return event.text;
  const item = event?.item;
  const content = Array.isArray(item?.content) ? item.content : [];
  for (const entry of content) {
    if (typeof entry?.transcript === 'string') return entry.transcript;
    if (typeof entry?.delta === 'string') return entry.delta;
    if (entry?.type === 'input_audio' && typeof entry?.text === 'string') return entry.text;
    if (entry?.type === 'input_audio_transcription' && typeof entry?.text === 'string') {
      return entry.text;
    }
    if (entry?.type === 'text' && typeof entry?.text === 'string') return entry.text;
  }
  return null;
}

function extractResponseText(event: any): string | null {
  const response = event?.response ?? event;
  const output = Array.isArray(response?.output) ? response.output : [];
  for (const item of output) {
    const content = Array.isArray(item?.content) ? item.content : [];
    for (const entry of content) {
      if (typeof entry?.text === 'string') return entry.text;
      if (typeof entry?.transcript === 'string') return entry.transcript;
      if (typeof entry?.output_text === 'string') return entry.output_text;
    }
  }
  return null;
}
