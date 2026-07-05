import type { AnimationPlan } from './types';

export interface RealtimeSessionOptions {
  apiKey?: string;
  model?: string;
  voice?: string;
  /** Optional override for the client-secret mint endpoint. */
  clientSecretUrl?: string;
  /** Optional override for the WebRTC calls (SDP exchange) endpoint. */
  callsUrl?: string;
  sampleRate?: number;
  audioElement?: HTMLAudioElement;
  onStatus?: (state: RealtimeStatus) => void;
  onTranscript?: (update: { text: string; isFinal: boolean; confidence?: number }) => void;
  onReply?: (payload: {
    text: string;
    emotion?: EmotionPayload;
    prosody?: ProsodyPayload;
    animation?: AnimationPlan;
  }) => void;
  onError?: (err: unknown) => void;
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

const DEFAULT_CLIENT_SECRET_URL = 'https://api.openai.com/v1/realtime/client_secrets';
const DEFAULT_CALLS_URL = 'https://api.openai.com/v1/realtime/calls';

/**
 * OpenAI Realtime client using the modern (GA) WebRTC transport.
 *
 * Flow (fully client-side):
 *  1. Mint an ephemeral client secret via POST /v1/realtime/client_secrets
 *     using the standard API key (browser-exposed; local-dev trade-off).
 *  2. Build an RTCPeerConnection, attach the mic track, route the remote
 *     audio track to an <audio> element, and open the "oai-events" data channel.
 *  3. Exchange SDP with POST /v1/realtime/calls using the ephemeral key.
 *  4. Send/receive JSON events over the data channel.
 *
 * WebRTC handles mic capture and audio playback natively, so no manual PCM16
 * encode/decode is required.
 */
export class RealtimeSession {
  private readonly apiKey?: string;
  private readonly model: string;
  private readonly voice: string;
  private readonly clientSecretUrl: string;
  private readonly callsUrl: string;
  private readonly sampleRate: number;
  private readonly onStatus?: (state: RealtimeStatus) => void;
  private readonly onTranscript?: RealtimeSessionOptions['onTranscript'];
  private readonly onReply?: RealtimeSessionOptions['onReply'];
  private readonly onError?: RealtimeSessionOptions['onError'];

  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private micStream: MediaStream | null = null;
  private audioEl: HTMLAudioElement | null;
  private ownsAudioEl = false;
  private closing = false;
  private responseText = '';
  private sessionConfigured = false;

  constructor(options: RealtimeSessionOptions) {
    this.apiKey = options.apiKey ?? import.meta.env.VITE_OPENAI_API_KEY;
    this.model = options.model ?? 'gpt-realtime';
    this.voice = options.voice ?? 'marin';
    this.clientSecretUrl = options.clientSecretUrl ?? DEFAULT_CLIENT_SECRET_URL;
    this.callsUrl = options.callsUrl ?? DEFAULT_CALLS_URL;
    this.sampleRate = options.sampleRate ?? 24000;
    this.audioEl = options.audioElement ?? null;
    this.onStatus = options.onStatus;
    this.onTranscript = options.onTranscript;
    this.onReply = options.onReply;
    this.onError = options.onError;
  }

  async start(): Promise<void> {
    if (!this.apiKey) throw new Error('OpenAI API key missing for realtime');
    if (this.pc) return;
    this.onStatus?.('connecting');
    this.closing = false;
    try {
      await this.connect();
    } catch (err) {
      this.onStatus?.('error');
      this.onError?.(err);
      await this.stop();
      throw err;
    }
  }

  /**
   * Acquire the microphone before the SDP negotiation so permission prompts
   * surface early. Safe to call multiple times.
   */
  async prepareMic(): Promise<void> {
    if (this.micStream) return;
    this.micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  }

  async stop(): Promise<void> {
    this.closing = true;
    this.sessionConfigured = false;
    this.responseText = '';

    if (this.dc) {
      try {
        this.dc.close();
      } catch {
        // ignore
      }
      this.dc = null;
    }
    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // ignore
      }
      this.pc = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.micStream = null;
    }
    if (this.audioEl) {
      try {
        this.audioEl.srcObject = null;
      } catch {
        // ignore
      }
      if (this.ownsAudioEl) {
        this.audioEl.remove();
        this.audioEl = null;
        this.ownsAudioEl = false;
      }
    }
    this.onStatus?.('idle');
  }

  private async connect(): Promise<void> {
    const ephemeralKey = await this.mintEphemeralKey();

    const pc = new RTCPeerConnection();
    this.pc = pc;

    this.ensureAudioElement();
    pc.ontrack = (event) => {
      if (this.audioEl && event.streams[0]) {
        this.audioEl.srcObject = event.streams[0];
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.closing) return;
      const state = pc.connectionState;
      if (state === 'connected') {
        this.onStatus?.('connected');
      } else if (state === 'failed' || state === 'disconnected' || state === 'closed') {
        this.onStatus?.('error');
      }
    };

    await this.prepareMic();
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        pc.addTrack(track, this.micStream);
      }
    }

    const dc = pc.createDataChannel('oai-events');
    this.dc = dc;
    dc.onopen = () => {
      this.onStatus?.('connected');
      this.sendSessionUpdate();
    };
    dc.onmessage = (event) => this.handleEvent(event);
    dc.onerror = (event) => {
      console.error('realtime data channel error', event);
      if (!this.closing) {
        this.onStatus?.('error');
        this.onError?.(event);
      }
    };
    dc.onclose = () => {
      if (!this.closing) this.onStatus?.('error');
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    const answerSdp = await this.exchangeSdp(offer.sdp ?? '', ephemeralKey);
    await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
  }

  private async mintEphemeralKey(): Promise<string> {
    const sessionConfig = {
      session: {
        type: 'realtime',
        model: this.model,
        audio: {
          output: { voice: this.voice }
        }
      }
    };
    const res = await fetch(this.clientSecretUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(sessionConfig)
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Failed to mint realtime client secret (${res.status}): ${detail.slice(0, 300)}`);
    }
    const data = await res.json();
    const value = data?.value ?? data?.client_secret?.value;
    if (typeof value !== 'string' || !value) {
      throw new Error('Realtime client secret response missing token value');
    }
    return value;
  }

  private async exchangeSdp(offerSdp: string, ephemeralKey: string): Promise<string> {
    const url = `${this.callsUrl}?model=${encodeURIComponent(this.model)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ephemeralKey}`,
        'Content-Type': 'application/sdp'
      },
      body: offerSdp
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Realtime SDP exchange failed (${res.status}): ${detail.slice(0, 300)}`);
    }
    return res.text();
  }

  private ensureAudioElement(): void {
    if (this.audioEl) return;
    const el = document.createElement('audio');
    el.autoplay = true;
    el.setAttribute('playsinline', '');
    el.style.display = 'none';
    document.body.appendChild(el);
    this.audioEl = el;
    this.ownsAudioEl = true;
  }

  private sendSessionUpdate(): void {
    if (this.sessionConfigured) return;
    this.sessionConfigured = true;
    this.safeSend({
      type: 'session.update',
      session: {
        type: 'realtime',
        output_modalities: ['audio', 'text'],
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: this.sampleRate },
            turn_detection: { type: 'semantic_vad' },
            transcription: { model: 'gpt-4o-transcribe' }
          },
          output: {
            format: { type: 'audio/pcm' },
            voice: this.voice
          }
        },
        instructions:
          'You may receive visual context tags like [[VIS ...]]. Use them to ground replies and avatar behavior. Do not respond directly to them.'
      }
    });
  }

  sendInputText(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.safeSend({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: trimmed }]
      }
    });
  }

  private handleEvent(ev: MessageEvent): void {
    if (typeof ev.data !== 'string') return;
    let json: any;
    try {
      json = JSON.parse(ev.data);
    } catch {
      console.warn('realtime non-json event', String(ev.data).slice(0, 200));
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
        break;
      case 'conversation.item.retrieved':
      case 'conversation.item.input_audio_transcription.completed': {
        const transcript = extractTranscript(json);
        if (transcript) {
          this.onTranscript?.({ text: transcript, isFinal: true });
        }
        break;
      }
      case 'response.output_text.delta':
      case 'response.text.delta': {
        const delta = json?.delta ?? json?.text ?? '';
        if (typeof delta === 'string') {
          this.responseText += delta;
        }
        break;
      }
      case 'response.output_text.done':
      case 'response.text.done': {
        const textValue = json?.text ?? json?.content ?? json?.output_text;
        if (typeof textValue === 'string') {
          this.responseText = textValue;
        }
        break;
      }
      case 'response.done': {
        const fallbackText = extractResponseText(json);
        const finalText = this.responseText || fallbackText;
        if (finalText) {
          this.onReply?.({ text: finalText });
        }
        this.responseText = '';
        break;
      }
      case 'error':
        console.error('realtime server error', json);
        this.onStatus?.('error');
        this.onError?.(json);
        break;
      default:
        break;
    }
  }

  private safeSend(payload: unknown): void {
    if (!this.dc || this.dc.readyState !== 'open') return;
    try {
      this.dc.send(JSON.stringify(payload));
    } catch (err) {
      console.warn('realtime send failed', err);
    }
  }
}

function extractTranscript(event: any): string | null {
  if (typeof event?.transcript === 'string') return event.transcript;
  const item = event?.item;
  const content = Array.isArray(item?.content) ? item.content : [];
  for (const entry of content) {
    if (typeof entry?.transcript === 'string') return entry.transcript;
    if (entry?.type === 'input_audio' && typeof entry?.text === 'string') return entry.text;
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
    }
  }
  return null;
}
