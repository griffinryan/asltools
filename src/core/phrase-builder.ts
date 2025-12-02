import type { GlossHypothesis } from '../recognition/types';
import type { PhraseComponent, PhraseDefinition } from '../vocab/schema';
import { samplePhrases } from '../vocab/sample';

type PhraseState = 'idle' | 'holding' | 'complete';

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
}

export interface PhraseSnapshot {
  topGlosses: GlossHypothesis[];
  phrases: PhraseStatus[];
}

export interface PhraseBuilderOptions {
  windowMs?: number;
  minGlossScore?: number;
  maxPhrases?: number;
}

export class PhraseBuilder {
  private windowMs: number;
  private minGlossScore: number;
  private readonly phrases: PhraseDefinition[];
  private recentHypotheses: GlossHypothesis[] = [];

  constructor(definitions: PhraseDefinition[] = samplePhrases, options: PhraseBuilderOptions = {}) {
    this.windowMs = options.windowMs ?? 2500;
    this.minGlossScore = options.minGlossScore ?? 0.35;
    this.phrases = definitions;
  }

  configure(options: PhraseBuilderOptions): void {
    if (typeof options.windowMs === 'number') this.windowMs = options.windowMs;
    if (typeof options.minGlossScore === 'number') this.minGlossScore = options.minGlossScore;
  }

  ingest(at: number, hypotheses: GlossHypothesis[]): void {
    if (!hypotheses.length) return;
    this.recentHypotheses.push(...hypotheses);
    const oldestAllowed = at - this.windowMs;
    this.recentHypotheses = this.recentHypotheses.filter((h) => h.endedAt >= oldestAllowed);
  }

  snapshot(now: number): PhraseSnapshot {
    const recent = this.recentHypotheses
      .filter((h) => h.endedAt >= now - this.windowMs)
      .filter((h) => h.score >= this.minGlossScore);

    const topGlosses = this.pickTopGlosses(recent, 3);
    const phrases = this.phrases.map((def) => this.evaluatePhrase(def, recent, now));
    return { topGlosses, phrases };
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
    const confidence = orderedMatches.length
      ? orderedMatches.reduce((min, c) => Math.min(min, c.score), 1)
      : 0;

    let state: PhraseState = 'idle';
    if (isComplete) {
      const spanMs = orderedMatches.length
        ? orderedMatches[orderedMatches.length - 1].at - orderedMatches[0].at
        : 0;
      const withinGap = spanMs <= maxGap * def.components.length;
      state = withinGap ? 'complete' : 'holding';
    } else if (orderedMatches.length > 0) {
      state = 'holding';
    }

    return {
      id: def.id,
      title: def.title,
      state,
      confidence,
      components: orderedMatches,
      updatedAt: now
    };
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
