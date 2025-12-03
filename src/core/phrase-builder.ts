import type { GlossHypothesis } from '../recognition/types';
import type {
  AffectExpectation,
  PhraseComponent,
  PhraseDefinition,
  Sensitivity
} from '../vocab/schema';
import { samplePhrases } from '../vocab/sample';
import type { AffectState } from '../tracking/tracker';

export type PhraseState = 'idle' | 'holding' | 'complete' | 'finalized' | 'muted';

export interface PhraseComponentMatch {
  gloss: string;
  score: number;
  at: number;
}

export interface PhraseStatus {
  id: string;
  title: string;
  state: PhraseState;
  confidence: number;
  components: PhraseComponentMatch[];
  updatedAt: number;
  rationale?: string[];
}

export interface FinalizedPhrase {
  id: string;
  title: string;
  confidence: number;
  at: number;
}

export interface PhraseSnapshot {
  topGlosses: GlossHypothesis[];
  phrases: PhraseStatus[];
  affect: AffectState | null;
  handPresence: { present: boolean; lastSeen: number };
  finalized: FinalizedPhrase | null;
  guardrail: { muted: boolean; reasons: string[] };
}

export interface AudioBias {
  keywords: string[];
  confidence: number;
}

export interface PhraseBuilderOptions {
  windowMs?: number;
  minGlossScore?: number;
  maxPhrases?: number;
  handDropWindowMs?: number;
  silenceAfterDropMs?: number;
  affectWeight?: number;
  minAffectConfidence?: number;
  cooloffMs?: number;
}

export interface PhraseBuilderContext {
  handsPresent: boolean;
  affect?: AffectState | null;
  audioBias?: AudioBias;
}

export class PhraseBuilder {
  private windowMs: number;
  private minGlossScore: number;
  private readonly phrases: PhraseDefinition[];
  private recentHypotheses: GlossHypothesis[] = [];
  private handsPresent = false;
  private lastHandSeenAt = 0;
  private affect: AffectState | null = null;
  private audioBias: AudioBias | null = null;
  private lastHypothesisAt: number | null = null;
  private finalized: FinalizedPhrase | null = null;
  private guardrailMuted = false;
  private guardrailReasons: string[] = [];
  private handDropWindowMs: number;
  private silenceAfterDropMs: number;
  private affectWeight: number;
  private minAffectConfidence: number;
  private cooloffMs: number;
  private cooloffUntil = 0;

  constructor(definitions: PhraseDefinition[] = samplePhrases, options: PhraseBuilderOptions = {}) {
    this.windowMs = options.windowMs ?? 2500;
    this.minGlossScore = options.minGlossScore ?? 0.35;
    this.handDropWindowMs = options.handDropWindowMs ?? 800;
    this.silenceAfterDropMs = options.silenceAfterDropMs ?? 350;
    this.affectWeight = options.affectWeight ?? 0.2;
    this.minAffectConfidence = options.minAffectConfidence ?? 0.15;
    this.cooloffMs = options.cooloffMs ?? 900;
    this.phrases = definitions;
  }

  configure(options: PhraseBuilderOptions): void {
    if (typeof options.windowMs === 'number') this.windowMs = options.windowMs;
    if (typeof options.minGlossScore === 'number') this.minGlossScore = options.minGlossScore;
    if (typeof options.handDropWindowMs === 'number') this.handDropWindowMs = options.handDropWindowMs;
    if (typeof options.silenceAfterDropMs === 'number')
      this.silenceAfterDropMs = options.silenceAfterDropMs;
    if (typeof options.affectWeight === 'number') this.affectWeight = options.affectWeight;
    if (typeof options.minAffectConfidence === 'number')
      this.minAffectConfidence = options.minAffectConfidence;
    if (typeof options.cooloffMs === 'number') this.cooloffMs = options.cooloffMs;
  }

  updateContext(now: number, context: PhraseBuilderContext): void {
    this.handsPresent = context.handsPresent;
    if (context.handsPresent) {
      this.lastHandSeenAt = now;
    }
    if (context.affect !== undefined) {
      this.affect = context.affect;
    }
    if (context.audioBias) {
      this.audioBias = context.audioBias;
    }
    // If we are back in motion after a finalized phrase, drop cooloff when elapsed.
    if (this.finalized && now > this.cooloffUntil && this.handsPresent) {
      this.finalized = null;
    }
  }

  ingest(at: number, hypotheses: GlossHypothesis[]): void {
    if (!hypotheses.length) return;
    this.recentHypotheses.push(...hypotheses);
    const oldestAllowed = at - this.windowMs;
    this.recentHypotheses = this.recentHypotheses.filter((h) => h.endedAt >= oldestAllowed);
    this.lastHypothesisAt = at;
    if (this.finalized && at > this.cooloffUntil) {
      this.finalized = null;
    }
  }

  snapshot(now: number): PhraseSnapshot {
    const recent = this.recentHypotheses
      .filter((h) => h.endedAt >= now - this.windowMs)
      .filter((h) => h.score >= this.minGlossScore);

    const topGlosses = this.pickTopGlosses(recent, 5);
    const guardrailReasons: string[] = [];
    let phrases = this.phrases.map((def) => {
      const status = this.evaluatePhrase(def, recent, now);
      if (status.state === 'muted' && status.rationale) {
        guardrailReasons.push(...status.rationale);
      }
      return status;
    });

    const finalized = this.maybeFinalize(now, phrases);
    if (finalized) {
      phrases = phrases.map((p) =>
        p.id === finalized.id ? { ...p, state: 'finalized' as PhraseState } : p
      );
    }
    this.guardrailMuted = guardrailReasons.length > 0;
    this.guardrailReasons = guardrailReasons;
    const guardrail = { muted: this.guardrailMuted, reasons: guardrailReasons };

    return {
      topGlosses,
      phrases,
      affect: this.affect,
      handPresence: { present: this.handsPresent, lastSeen: this.lastHandSeenAt },
      finalized,
      guardrail
    };
  }

  private evaluatePhrase(
    def: PhraseDefinition,
    recent: GlossHypothesis[],
    now: number
  ): PhraseStatus {
    const orderedMatches: PhraseComponentMatch[] = [];
    const maxGap = def.maxGapMs ?? 700;
    let searchBefore = now + 1;

    for (let idx = def.components.length - 1; idx >= 0; idx--) {
      const component = def.components[idx];
      const found = this.findLatest(recent, component, searchBefore);
      if (!found) break;
      orderedMatches.unshift(found);
      searchBefore = found.at;
    }

    const isComplete = orderedMatches.length === def.components.length;
    const baseConfidence = orderedMatches.length
      ? orderedMatches.reduce((min, c) => Math.min(min, c.score), 1)
      : 0;

    const affectAdj = this.scoreAffect(def.affect, baseConfidence);
    const audioAdj = this.scoreAudio(def.sensitivity);
    const confidence = Math.max(0, Math.min(1, baseConfidence * affectAdj * audioAdj));

    let state: PhraseState = 'idle';
    const rationale: string[] = [];
    if (isComplete) {
      const spanMs = orderedMatches.length
        ? orderedMatches[orderedMatches.length - 1].at - orderedMatches[0].at
        : 0;
      const withinGap = spanMs <= maxGap * def.components.length;
      state = withinGap ? 'complete' : 'holding';
    } else if (orderedMatches.length > 0) {
      state = 'holding';
    }

    if (affectAdj === 0) {
      state = 'muted';
      rationale.push('Affect mismatch');
    }

    const muted = this.isSensitive(def.sensitivity) && confidence < 0.2;
    if (muted) {
      state = 'muted';
      rationale.push('Confidence below safety threshold');
    }

    return {
      id: def.id,
      title: def.title,
      state,
      confidence,
      components: orderedMatches,
      updatedAt: now,
      rationale: rationale.length ? rationale : undefined
    };
  }

  private scoreAffect(
    expectation: PhraseDefinition['affect'],
    baseConfidence: number
  ): number {
    if (!expectation) return 1;
    if (!this.affect) return expectation.required?.length ? 0.4 : 1;
    if (this.affect.confidence < (expectation.minConfidence ?? this.minAffectConfidence)) {
      return 0.6;
    }
    const bucket = this.affect.bucket as AffectExpectation;
    if (expectation.forbid?.includes(bucket)) return 0;
    if (expectation.required && !expectation.required.includes(bucket)) return 0.4;
    if (expectation.allowed && !expectation.allowed.includes(bucket)) return 0.6;
    const weight = expectation.weight ?? this.affectWeight;
    return Math.max(0, Math.min(1, weight + baseConfidence * (1 - weight)));
  }

  private scoreAudio(sensitivity: Sensitivity | undefined): number {
    if (!this.audioBias || !this.audioBias.keywords.length) return 1;
    if (sensitivity === 'high') return 1;
    const boost = Math.min(0.2, this.audioBias.confidence * 0.2);
    return 1 + boost;
  }

  private isSensitive(level: Sensitivity | undefined): boolean {
    return level === 'high' || level === 'low';
  }

  private maybeFinalize(now: number, phrases: PhraseStatus[]): FinalizedPhrase | null {
    const handGone = !this.handsPresent && now - this.lastHandSeenAt >= this.handDropWindowMs;
    const silent = this.lastHypothesisAt
      ? now - this.lastHypothesisAt >= this.silenceAfterDropMs
      : false;

    if (!handGone || !silent || now < this.cooloffUntil) {
      return this.finalized;
    }

    const best = phrases
      .filter((p) => p.state === 'complete' || p.state === 'holding')
      .sort((a, b) => b.confidence - a.confidence)[0];
    if (!best) return this.finalized;

    this.finalized = {
      id: best.id,
      title: best.title,
      confidence: best.confidence,
      at: now
    };
    this.cooloffUntil = now + this.cooloffMs;

    // Mark the guardrail state to reset on next ingest/context update.
    this.guardrailMuted = false;
    this.guardrailReasons = [];
    return this.finalized;
  }

  private findLatest(
    recent: GlossHypothesis[],
    component: PhraseComponent,
    before: number
  ): PhraseComponentMatch | null {
    const { gloss } = component;
    for (let i = recent.length - 1; i >= 0; i--) {
      const h = recent[i];
      if (h.id !== gloss) continue;
      if (h.endedAt >= before) continue;
      return {
        gloss,
        score: h.score,
        at: h.endedAt
      };
    }
    return null;
  }

  private pickTopGlosses(recent: GlossHypothesis[], limit: number): GlossHypothesis[] {
    const latestPerId = new Map<string, GlossHypothesis>();
    for (let i = recent.length - 1; i >= 0; i--) {
      const h = recent[i];
      if (!latestPerId.has(h.id)) {
        latestPerId.set(h.id, h);
      }
    }
    return Array.from(latestPerId.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}
