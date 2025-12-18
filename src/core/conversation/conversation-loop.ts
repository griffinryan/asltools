import type {
  ConversationObservation,
  ConversationResponse,
  ConversationResult,
  ConversationContextTurn
} from './types';

const DEFAULT_MODEL = 'gpt-4o-mini';
const DEFAULT_ENDPOINT = 'https://api.openai.com/v1/chat/completions';

export interface ConversationLoopOptions {
  endpoint?: string;
  apiKey?: string;
  model?: string;
  persona?: string;
  temperature?: number;
}

/**
 * Builds a structured payload for the LLM, requests a JSON-mode response, and
 * returns sanitized tags for downstream animation + TTS.
 */
export class ConversationLoop {
  private history: ConversationContextTurn[] = [];
  private endpoint: string;
  private apiKey: string | undefined;
  private model: string;
  private persona: string;
  private temperature: number;

  constructor(options: ConversationLoopOptions = {}) {
    this.endpoint = options.endpoint || import.meta.env.VITE_LLM_ENDPOINT || DEFAULT_ENDPOINT;
    this.apiKey = options.apiKey || import.meta.env.VITE_LLM_API_KEY;
    this.model = options.model || import.meta.env.VITE_LLM_MODEL || DEFAULT_MODEL;
    this.persona =
      options.persona ||
      'You are an expressive, kind ASL-enabled guide. Keep replies short, friendly, and concrete.';
    this.temperature = typeof options.temperature === 'number' ? options.temperature : 0.4;
  }

  getHistory(): ConversationContextTurn[] {
    return this.history.slice(-8);
  }

  async generate(observation: ConversationObservation): Promise<ConversationResult> {
    const messages = this.buildMessages(observation);
    const started = performance.now();

    const raw = await this.invoke(messages, observation.latencyBudgetMs);
    const latencyMs = performance.now() - started;
    const response = this.sanitize(raw);

    this.appendHistory(observation, response);

    return {
      response,
      raw,
      latencyMs
    };
  }

  private buildMessages(observation: ConversationObservation) {
    const system = {
      role: 'system',
      content: [
        this.buildSystemPrompt(),
        `Persona: ${this.persona}`,
        'Return valid JSON only. Avoid prose around it.'
      ].join('\n\n')
    };
    const context = this.getHistory();
    const ctxLines = context.map(
      (turn) => `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.text}`
    );
    const observed = {
      transcript: observation.transcript,
      asrConfidence: observation.asrConfidence,
      affectObserved: observation.affect,
      motionObserved: observation.motion,
      mode: observation.mode,
      guardrailMuted: observation.guardrailMuted,
      guardrailReasons: observation.guardrailReasons,
      latencyBudgetMs: observation.latencyBudgetMs
    };
    const user = {
      role: 'user',
      content: [
        'Conversation so far:',
        ctxLines.length ? ctxLines.join('\n') : 'None yet.',
        'New observed input:',
        JSON.stringify(observed, null, 2)
      ].join('\n')
    };
    return [system, user];
  }

  private buildSystemPrompt(): string {
    return [
      'You reply concisely and emit animation/voice tags.',
      'Structured JSON keys:',
      'reply: string (what to say back, short).',
      'emotion: { primary, valence [-1..1], arousal [0..1], confidence [0..1] }',
      'prosody: { speakingRate [0.5..1.5], volumeDeltaDb [-6..6], pauses: [{pos, ms}], emphasisTokens: [string] }',
      'animation: { tempo [0..1], gestures: [{type, hand?, intensity?, durationMs?, timingHint?}], head?: {type, count?}, gaze?: {target, dwellMs?}, posture?: {openness?, lean?}, facial?: {smile?, browRaise?, frown?} }',
      'safety: { blocked: boolean, reason?, fallbackText? }',
      'debug: short rationale (optional)',
      'Rules: never output code fences; keep gestures sparse; set blocked=true if unsafe.',
      'Use the observed affect/motion hints to align tone. If muted/guardrail=true, respond with fallbackText only.'
    ].join('\n');
  }

  private async invoke(messages: Array<{ role: string; content: string }>, timeoutMs = 9000) {
    if (!this.apiKey) {
      return this.mockResponse(messages[messages.length - 1]?.content || '');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`
        },
        body: JSON.stringify({
          model: this.model,
          messages,
          temperature: this.temperature,
          response_format: { type: 'json_object' }
        }),
        signal: controller.signal
      });
      if (!res.ok) {
        console.warn('LLM endpoint failed', res.status, res.statusText);
        return this.mockResponse('LLM error fallback');
      }
      const json = await res.json();
      const content = json?.choices?.[0]?.message?.content;
      if (typeof content !== 'string') {
        return this.mockResponse('LLM empty content');
      }
      try {
        return JSON.parse(content);
      } catch {
        return this.mockResponse('LLM parse fallback');
      }
    } catch (err) {
      console.warn('LLM invoke failed', err);
      return this.mockResponse('LLM invoke exception');
    } finally {
      clearTimeout(timer);
    }
  }

  private mockResponse(hint: string): ConversationResponse {
    const upbeat = hint.toLowerCase().includes('good');
    const guarded = hint.toLowerCase().includes('guardrail');
    return {
      reply: guarded ? 'I will stay quiet for safety.' : upbeat ? 'Got it! Let’s keep going.' : 'I hear you.',
      emotion: { primary: guarded ? 'neutral' : upbeat ? 'excited' : 'calm', valence: upbeat ? 0.5 : 0, arousal: upbeat ? 0.6 : 0.25, confidence: 0.4 },
      prosody: {
        speakingRate: upbeat ? 1.05 : 0.92,
        volumeDeltaDb: upbeat ? 1.2 : -0.5,
        pauses: [{ pos: 0, ms: guarded ? 500 : 220 }],
        emphasisTokens: upbeat ? ['keep', 'going'] : []
      },
      animation: {
        tempo: upbeat ? 0.6 : 0.35,
        gestures: upbeat
          ? [{ type: 'beat', hand: 'right', intensity: 0.5, durationMs: 420, timingHint: 'sentence_start' }]
          : [],
        head: { type: guarded ? 'shake_small' : 'nod_small', count: 1 },
        gaze: { target: 'user', dwellMs: 1200 },
        posture: { openness: upbeat ? 0.65 : 0.45, lean: upbeat ? 'slight_forward' : 'neutral' },
        facial: { smile: upbeat ? 0.6 : 0.25, browRaise: guarded ? 0 : 0.15 }
      },
      safety: { blocked: false },
      debug: 'mock-response'
    };
  }

  private sanitize(raw: any): ConversationResponse {
    if (!raw || typeof raw !== 'object') return this.mockResponse('sanitize fallback');
    const safe = (n: any, min: number, max: number, fallback: number) =>
      typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
    const reply = typeof raw.reply === 'string' ? raw.reply : 'Okay.';
    const emotion = raw.emotion || {};
    const prosody = raw.prosody || {};
    const animation = raw.animation || {};
    const safety = raw.safety || { blocked: false };
    return {
      reply,
      emotion: {
        primary: typeof emotion.primary === 'string' ? emotion.primary : undefined,
        valence: safe(emotion.valence, -1, 1, 0),
        arousal: safe(emotion.arousal, 0, 1, 0.25),
        confidence: safe(emotion.confidence, 0, 1, 0.3)
      },
      prosody: {
        speakingRate: safe(prosody.speakingRate, 0.5, 1.5, 1),
        volumeDeltaDb: safe(prosody.volumeDeltaDb, -12, 12, 0),
        pauses: Array.isArray(prosody.pauses)
          ? prosody.pauses
              .map((p: any) => ({
                pos: typeof p?.pos === 'number' ? Math.max(0, p.pos) : 0,
                ms: safe(p?.ms, 50, 2000, 180)
              }))
              .slice(0, 8)
          : [],
        emphasisTokens: Array.isArray(prosody.emphasisTokens)
          ? prosody.emphasisTokens.filter((t: any) => typeof t === 'string').slice(0, 8)
          : []
      },
      animation: {
        tempo: safe(animation.tempo, 0, 1, 0.4),
        gestures: Array.isArray(animation.gestures)
          ? animation.gestures
              .map((g: any) => ({
                type: typeof g?.type === 'string' ? g.type : 'beat',
                hand:
                  g?.hand === 'left' || g?.hand === 'right' || g?.hand === 'both' ? g.hand : undefined,
                intensity: safe(g?.intensity, 0, 1, 0.4),
                durationMs: safe(g?.durationMs, 80, 1800, 420),
                timingHint: typeof g?.timingHint === 'string' ? g.timingHint : undefined
              }))
              .slice(0, 6)
          : [],
        head:
          animation.head && typeof animation.head === 'object'
            ? {
                type: typeof animation.head.type === 'string' ? animation.head.type : 'nod_small',
                count: safe(animation.head.count, 0, 4, 1)
              }
            : undefined,
        gaze:
          animation.gaze && typeof animation.gaze === 'object'
            ? {
                target: typeof animation.gaze.target === 'string' ? animation.gaze.target : 'user',
                dwellMs: safe(animation.gaze.dwellMs, 100, 4000, 1200)
              }
            : undefined,
        posture:
          animation.posture && typeof animation.posture === 'object'
            ? {
                openness: safe(animation.posture.openness, 0, 1, 0.5),
                lean: typeof animation.posture.lean === 'string' ? animation.posture.lean : undefined
              }
            : undefined,
        facial:
          animation.facial && typeof animation.facial === 'object'
            ? Object.entries(animation.facial).reduce<Record<string, number>>((acc, [k, v]) => {
                if (typeof v === 'number') {
                  acc[k] = safe(v, 0, 1, 0.3);
                }
                return acc;
              }, {})
            : undefined
      },
      safety: {
        blocked: !!safety.blocked,
        reason: typeof safety.reason === 'string' ? safety.reason : undefined,
        fallbackText:
          typeof safety.fallbackText === 'string' ? safety.fallbackText : safety.blocked ? 'Muted.' : undefined
      },
      debug: typeof raw.debug === 'string' ? raw.debug : undefined
    };
  }

  private appendHistory(observation: ConversationObservation, response: ConversationResponse): void {
    this.history.push({ role: 'user', text: observation.transcript, emotion: observation.affect?.bucket });
    this.history.push({ role: 'assistant', text: response.reply, emotion: response.emotion?.primary });
    if (this.history.length > 16) {
      this.history = this.history.slice(-16);
    }
  }
}
