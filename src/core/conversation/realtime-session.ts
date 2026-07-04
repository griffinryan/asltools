import { MicStream, MicStreamError, type MicErrorReason } from '../audio/mic-stream';
import type { AnimationPlan } from './types';

export interface RealtimeSessionOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  voice?: string;
  sampleRate?: number;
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
  onAudio?: (pcm: Int16Array) => void;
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

/**
 * OpenAI Realtime websocket client, aligned to the cookbook flow.
 */
export class RealtimeSession {
  private readonly apiKey?: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly voice: string;
  private readonly sampleRate: number;
  private readonly instructions: string;
  private readonly onStatus?: (state: RealtimeStatus) => void;
  private readonly onTranscript?: RealtimeSessionOptions['onTranscript'];
  private readonly onReply?: RealtimeSessionOptions['onReply'];
  private readonly onAudio?: RealtimeSessionOptions['onAudio'];
  private readonly onError?: RealtimeSessionOptions['onError'];
  private readonly onMicError?: RealtimeSessionOptions['onMicError'];

  private ws: WebSocket | null = null;
  private mic: MicStream | null = null;
  private closing = false;
  private readyForAudio = false;
  private responseText = '';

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
    this.instructions = options.instructions ?? DEFAULT_PERSONA_INSTRUCTIONS;
    this.onStatus = options.onStatus;
    this.onTranscript = options.onTranscript;
    this.onReply = options.onReply;
    this.onAudio = options.onAudio;
    this.onError = options.onError;
    this.onMicError = options.onMicError;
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
    const mic = new MicStream({
      sampleRate: this.sampleRate,
      frameMs: 40,
      onFrame: (frame) => this.sendAudio(frame),
      onStatus: (status, reason) => {
        if (status === 'error') {
          this.onStatus?.('error');
          if (reason) this.onMicError?.(reason);
        }
      }
    });
    try {
      await mic.start();
      this.mic = mic;
    } catch (err) {
      // Keep `this.mic` unset on failure so a later retry (e.g. the
      // session.updated handler below) doesn't skip re-attempting via the
      // `if (this.mic) return;` guard above.
      this.mic = null;
      const reason = err instanceof MicStreamError ? err.reason : 'unknown';
      this.onMicError?.(reason);
      throw err;
    }
  }

  private sendSessionUpdate(): void {
    this.safeSend(
      JSON.stringify({
        type: 'session.update',
        session: {
          voice: this.voice,
          instructions: this.instructions,
          modalities: ['audio', 'text'],
          input_audio_format: 'pcm16',
          output_audio_format: 'pcm16',
          input_audio_transcription: { model: 'gpt-4o-transcribe' },
          tools: [AVATAR_EXPRESSION_TOOL],
          tool_choice: 'auto'
        }
      })
    );
  }

  sendInputText(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.safeSend(
      JSON.stringify({
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: trimmed }]
        }
      })
    );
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
        // Errors here are already surfaced via onStatus/onMicError inside
        // startMic(); this call is just a safety net in case prepareMic()
        // wasn't awaited before the session finished negotiating.
        void this.startMic().catch(() => {});
        break;
      case 'conversation.item.retrieved':
      case 'conversation.item.input_audio_transcription.completed': {
        const transcript = extractTranscript(json);
        if (transcript) {
          this.onTranscript?.({ text: transcript, isFinal: true });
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
      case 'response.text.done':
      case 'response.output_text.done': {
        const textValue = json?.text ?? json?.content ?? json?.output_text;
        if (typeof textValue === 'string') {
          this.responseText = textValue;
        }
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

  private safeSend(payload: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(payload);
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
    this.safeSend(
      JSON.stringify({
        type: 'conversation.item.create',
        item: {
          type: 'function_call_output',
          call_id: callId,
          output: '{"ok":true}'
        }
      })
    );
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
