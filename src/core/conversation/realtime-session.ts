import {
  requestMicrophone,
  MicPermissionError,
  type MicErrorReason
} from '../audio/mic-permissions';
import type { AnimationPlan } from './types';

export interface RealtimeSessionOptions {
  /** Same-origin endpoint that mints an ephemeral Realtime token (default `/token`). */
  tokenEndpoint?: string;
  /** OpenAI Realtime WebRTC SDP endpoint (default production URL). */
  callsUrl?: string;
  /** Overrides the default persona/behavior instructions sent on session.update. */
  instructions?: string;
  onStatus?: (state: RealtimeStatus) => void;
  onTranscript?: (update: { text: string; isFinal: boolean; confidence?: number }) => void;
  onReply?: (payload: {
    text: string;
    emotion?: EmotionPayload;
    prosody?: ProsodyPayload;
    animation?: AnimationPlan;
  }) => void;
  onError?: (err: unknown) => void;
  /** Fired with a classified reason when microphone capture fails to start. */
  onMicError?: (reason: MicErrorReason) => void;
}

/**
 * Default persona for the avatar's voice/personality. Kept warm, curious, and expressive so the
 * `express_state` tool call below (emotion/prosody/gesture) has an actual character behind it.
 */
export const AVATAR_EXPRESSION_TOOL_NAME = 'express_state';

const DEFAULT_PERSONA_INSTRUCTIONS = `You are a warm, curious, emotionally expressive companion who can see and hear the
user through a webcam feed and speak with a natural voice. You have your own moods and reactions
- let them show. Speak casually and briefly like a real conversation partner, not an assistant
reciting information. React to what you see and hear: get delighted, surprised, thoughtful, or
playful as fits the moment. Use light humor when it fits naturally.

You may receive visual context tags like [[VIS ...]] describing what the camera currently sees
(presence, motion, objects). Use them silently to ground your reactions - never read the tag
contents aloud or mention that you received a tag.

On every turn, in addition to speaking your reply, call the "${AVATAR_EXPRESSION_TOOL_NAME}" tool
exactly once to reflect your current emotional state and body language for that reply. Pick values
that genuinely match the tone of what you're saying - do not default to neutral every time.`;

const AVATAR_EXPRESSION_TOOL = {
  type: 'function',
  name: AVATAR_EXPRESSION_TOOL_NAME,
  description:
    "Report the speaker's current emotional state, vocal prosody, and body language/gestures so " +
    "an animated avatar can visibly react in sync with the spoken reply. Call this once per turn.",
  parameters: {
    type: 'object',
    properties: {
      emotion: {
        type: 'object',
        description: 'Overall emotional tone of this reply.',
        properties: {
          primary: {
            type: 'string',
            description: 'Short label for the dominant emotion, e.g. "happy", "curious", "surprised".'
          },
          valence: { type: 'number', description: 'Positivity from -1 (negative) to 1 (positive).' },
          arousal: { type: 'number', description: 'Energy/intensity from 0 (calm) to 1 (excited).' },
          confidence: { type: 'number', description: 'How confident this read is, 0 to 1.' }
        }
      },
      prosody: {
        type: 'object',
        description: 'How the line should be delivered vocally.',
        properties: {
          speakingRate: { type: 'number', description: 'Relative speaking speed, 1 = normal.' },
          volumeDeltaDb: { type: 'number', description: 'Relative loudness change in dB, 0 = normal.' }
        }
      },
      animation: {
        type: 'object',
        description: 'Body language and gestures to play alongside the reply.',
        properties: {
          tempo: { type: 'number', description: 'Overall movement energy, 0 (still) to 1 (animated).' },
          gestures: {
            type: 'array',
            description: 'Gestures to perform, in order.',
            items: {
              type: 'object',
              properties: {
                type: {
                  type: 'string',
                  enum: ['wave', 'shrug', 'point', 'open_hands', 'beat']
                },
                intensity: { type: 'number', description: '0 to 1.' }
              },
              required: ['type']
            }
          },
          posture: {
            type: 'object',
            properties: {
              openness: { type: 'number', description: '0 (closed) to 1 (open).' },
              lean: { type: 'string', enum: ['forward', 'neutral', 'back'] }
            }
          },
          facial: {
            type: 'object',
            description: 'Facial blendshape intensities, each 0 to 1.',
            properties: {
              browUp: { type: 'number' },
              browDown: { type: 'number' },
              mouthSmile: { type: 'number' },
              mouthFrown: { type: 'number' },
              mouthPucker: { type: 'number' },
              squint: { type: 'number' }
            }
          }
        }
      }
    }
  }
};

export type RealtimeStatus = 'idle' | 'connecting' | 'connected' | 'error';

export interface EmotionPayload {
  primary?: string;
  valence?: number;
  arousal?: number;
  confidence?: number;
}

export interface ProsodyPayload {
  speakingRate?: number;
  volumeDeltaDb?: number;
}

const DEFAULT_TOKEN_ENDPOINT = '/token';
const DEFAULT_CALLS_URL = 'https://api.openai.com/v1/realtime/calls';
const DEFAULT_MODEL = 'gpt-realtime';

/**
 * OpenAI Realtime client over WebRTC (GA schema). A same-origin backend mints a
 * short-lived ephemeral token so the standard API key never reaches the browser;
 * the browser then negotiates a peer connection directly with OpenAI. Mic audio
 * is sent as a media track and model audio is played via a hidden <audio> element,
 * with an AnalyserNode tap exposing the output level for avatar lip-sync.
 */
export class RealtimeSession {
  private readonly tokenEndpoint: string;
  private readonly callsUrl: string;
  private readonly instructions: string;
  private readonly onStatus?: RealtimeSessionOptions['onStatus'];
  private readonly onTranscript?: RealtimeSessionOptions['onTranscript'];
  private readonly onReply?: RealtimeSessionOptions['onReply'];
  private readonly onError?: RealtimeSessionOptions['onError'];
  private readonly onMicError?: RealtimeSessionOptions['onMicError'];

  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private micStream: MediaStream | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private levelData: Uint8Array<ArrayBuffer> | null = null;
  private starting = false;
  private closing = false;
  private responseText = '';

  constructor(options: RealtimeSessionOptions) {
    this.tokenEndpoint = options.tokenEndpoint ?? DEFAULT_TOKEN_ENDPOINT;
    this.callsUrl = options.callsUrl ?? DEFAULT_CALLS_URL;
    this.instructions = options.instructions ?? DEFAULT_PERSONA_INSTRUCTIONS;
    this.onStatus = options.onStatus;
    this.onTranscript = options.onTranscript;
    this.onReply = options.onReply;
    this.onError = options.onError;
    this.onMicError = options.onMicError;
  }

  async start(): Promise<void> {
    if (this.pc || this.starting) return;
    this.starting = true;
    this.closing = false;
    this.onStatus?.('connecting');

    try {
      const { ephemeralKey, model } = await this.mintToken();
      const micStream = await this.acquireMic();
      this.micStream = micStream;

      const pc = new RTCPeerConnection();
      this.pc = pc;
      pc.onconnectionstatechange = () => {
        const state = pc.connectionState;
        if (state === 'connected') {
          this.onStatus?.('connected');
        } else if ((state === 'failed' || state === 'disconnected') && !this.closing) {
          this.onStatus?.('error');
        }
      };
      pc.ontrack = (event) => this.attachRemoteAudio(event.streams[0]);

      for (const track of micStream.getAudioTracks()) {
        pc.addTrack(track, micStream);
      }

      const dc = pc.createDataChannel('oai-events');
      this.dc = dc;
      dc.onopen = () => this.sendSessionUpdate();
      dc.onmessage = (event) => this.handleEvent(event.data);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      const answerSdp = await this.exchangeSdp(offer.sdp ?? '', ephemeralKey, model);
      await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
    } catch (err) {
      this.onError?.(err);
      if (!(err instanceof MicPermissionError)) {
        this.onStatus?.('error');
      }
      await this.stop();
      throw err;
    } finally {
      this.starting = false;
    }
  }

  async stop(): Promise<void> {
    this.closing = true;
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
      this.audioEl.srcObject = null;
      this.audioEl.remove();
      this.audioEl = null;
    }
    this.analyser = null;
    this.levelData = null;
    if (this.audioCtx) {
      try {
        await this.audioCtx.close();
      } catch {
        // ignore
      }
      this.audioCtx = null;
    }
    this.onStatus?.('idle');
  }

  /** Live RMS amplitude (0-1) of the model's spoken audio, for avatar lip-sync. */
  getOutputLevel(): number {
    if (!this.analyser || !this.levelData) return 0;
    this.analyser.getByteTimeDomainData(this.levelData);
    let sumSquares = 0;
    for (let i = 0; i < this.levelData.length; i++) {
      const centered = (this.levelData[i] - 128) / 128;
      sumSquares += centered * centered;
    }
    const rms = Math.sqrt(sumSquares / this.levelData.length);
    return Math.min(1, rms * 3.2);
  }

  sendInputText(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    // Grounding context only: no response.create, so this doesn't force a turn.
    this.safeSend({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: trimmed }]
      }
    });
  }

  private async mintToken(): Promise<{ ephemeralKey: string; model: string }> {
    const res = await fetch(this.tokenEndpoint);
    if (res.status === 501) {
      throw new Error('Realtime disabled: server has no OPENAI_API_KEY configured.');
    }
    if (!res.ok) {
      throw new Error(`Realtime token request failed (${res.status}).`);
    }
    const data = (await res.json()) as {
      value?: string;
      client_secret?: { value?: string };
      model?: string;
    };
    const ephemeralKey = data.value ?? data.client_secret?.value;
    if (!ephemeralKey) {
      throw new Error('Realtime token response missing ephemeral key.');
    }
    return { ephemeralKey, model: data.model ?? DEFAULT_MODEL };
  }

  private async acquireMic(): Promise<MediaStream> {
    try {
      return await requestMicrophone({ echoCancellation: true, noiseSuppression: true });
    } catch (err) {
      const reason = err instanceof MicPermissionError ? err.reason : 'unknown';
      this.onMicError?.(reason);
      throw err;
    }
  }

  private async exchangeSdp(offerSdp: string, ephemeralKey: string, model: string): Promise<string> {
    const url = `${this.callsUrl}?model=${encodeURIComponent(model)}`;
    const res = await fetch(url, {
      method: 'POST',
      body: offerSdp,
      headers: {
        Authorization: `Bearer ${ephemeralKey}`,
        'Content-Type': 'application/sdp'
      }
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Realtime SDP exchange failed (${res.status}): ${detail.slice(0, 200)}`);
    }
    return res.text();
  }

  private attachRemoteAudio(stream: MediaStream | undefined): void {
    if (!stream) return;
    if (!this.audioEl) {
      this.audioEl = document.createElement('audio');
      this.audioEl.autoplay = true;
      this.audioEl.style.display = 'none';
      document.body.appendChild(this.audioEl);
    }
    this.audioEl.srcObject = stream;

    // Tap the remote stream for a lip-sync level signal. The <audio> element
    // handles actual playback; the analyser is not connected to destination to
    // avoid doubled audio.
    try {
      this.audioCtx = new AudioContext();
      const source = this.audioCtx.createMediaStreamSource(stream);
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 256;
      source.connect(this.analyser);
      this.levelData = new Uint8Array(this.analyser.frequencyBinCount);
    } catch (err) {
      console.warn('Realtime output level tap failed', err);
      this.analyser = null;
      this.levelData = null;
    }
  }

  private sendSessionUpdate(): void {
    this.onStatus?.('connected');
    this.safeSend({
      type: 'session.update',
      session: {
        type: 'realtime',
        instructions: this.instructions,
        output_modalities: ['audio'],
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24000 },
            turn_detection: { type: 'semantic_vad' },
            transcription: { model: 'gpt-4o-transcribe' }
          }
        },
        tools: [AVATAR_EXPRESSION_TOOL],
        tool_choice: 'auto'
      }
    });
  }

  private handleEvent(raw: unknown): void {
    if (typeof raw !== 'string') return;
    let json: any;
    try {
      json = JSON.parse(raw);
    } catch {
      console.warn('realtime non-json message', raw.slice(0, 200));
      return;
    }
    const type = json.type as string | undefined;
    if (!type) return;
    switch (type) {
      case 'conversation.item.input_audio_transcription.delta': {
        const delta = typeof json?.delta === 'string' ? json.delta : '';
        if (delta) this.onTranscript?.({ text: delta, isFinal: false });
        break;
      }
      case 'conversation.item.input_audio_transcription.completed': {
        const transcript = extractTranscript(json);
        if (transcript) this.onTranscript?.({ text: transcript, isFinal: true });
        break;
      }
      // Audio-only responses stream their text via the audio transcript events.
      case 'response.output_audio_transcript.delta':
      case 'response.output_text.delta': {
        const delta = json?.delta ?? json?.text ?? '';
        if (typeof delta === 'string') this.responseText += delta;
        break;
      }
      case 'response.output_audio_transcript.done':
      case 'response.output_text.done': {
        const value = json?.transcript ?? json?.text ?? json?.output_text;
        if (typeof value === 'string') this.responseText = value;
        break;
      }
      case 'response.done': {
        const fallbackText = extractResponseText(json);
        const finalText = this.responseText || fallbackText;
        const expression = extractExpressionCall(json);
        if (finalText || expression) {
          this.onReply?.({
            text: finalText ?? '',
            emotion: expression?.emotion,
            prosody: expression?.prosody,
            animation: expression?.animation
          });
        }
        if (expression?.callId) {
          this.acknowledgeToolCall(expression.callId);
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

  /**
   * Acknowledges an `express_state` tool call with a trivial output so the conversation item
   * list stays well-formed. We deliberately do not follow this with `response.create` - the
   * avatar reaction is a client-side side effect, not information the model needs echoed back.
   */
  private acknowledgeToolCall(callId: string): void {
    this.safeSend({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: '{"ok":true}'
      }
    });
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
      if (typeof entry?.transcript === 'string') return entry.transcript;
      if (typeof entry?.text === 'string') return entry.text;
    }
  }
  return null;
}

interface ExpressionCallResult {
  callId?: string;
  emotion?: EmotionPayload;
  prosody?: ProsodyPayload;
  animation?: AnimationPlan;
}

/**
 * Finds the `express_state` function_call in a `response.done` payload (if the model made one)
 * and parses its arguments into the emotion/prosody/animation shapes the avatar consumes.
 */
function extractExpressionCall(event: any): ExpressionCallResult | null {
  const response = event?.response ?? event;
  const output = Array.isArray(response?.output) ? response.output : [];
  for (const item of output) {
    if (item?.type !== 'function_call' || item?.name !== AVATAR_EXPRESSION_TOOL_NAME) continue;
    if (typeof item?.arguments !== 'string') continue;
    try {
      const args = JSON.parse(item.arguments);
      return {
        callId: typeof item.call_id === 'string' ? item.call_id : undefined,
        emotion: args?.emotion,
        prosody: args?.prosody,
        animation: args?.animation
      };
    } catch (err) {
      console.warn('realtime express_state args parse failed', err);
      return null;
    }
  }
  return null;
}
