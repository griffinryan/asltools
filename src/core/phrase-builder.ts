import type { TrackerBuffers } from '../tracking/tracker';

type PhraseId = 'hello' | 'friend';
type PhraseState = 'idle' | 'holding' | 'complete';

interface PhraseStatus {
  id: PhraseId;
  confidence: number;
  state: PhraseState;
  holdStart: number | null;
}

export interface PhraseSnapshot {
  phrases: PhraseStatus[];
}

const HOLD_THRESHOLDS: Record<PhraseId, number> = {
  hello: 450,
  friend: 550
};

export class PhraseBuilder {
  private status: Record<PhraseId, PhraseStatus> = {
    hello: { id: 'hello', confidence: 0, state: 'idle', holdStart: null },
    friend: { id: 'friend', confidence: 0, state: 'idle', holdStart: null }
  };

  constructor(private buffers: TrackerBuffers) {}

  update(nowMs: number): PhraseSnapshot {
    const counts = this.buffers.counts;
    const hasLeft = counts[1] > 0;
    const hasRight = counts[2] > 0;
    const hasFace = counts[3] > 0;

    this.stepPhrase('hello', nowMs, hasRight && hasFace);
    this.stepPhrase('friend', nowMs, hasLeft && hasRight);

    return { phrases: [this.status.hello, this.status.friend] };
  }

  private stepPhrase(id: PhraseId, now: number, active: boolean): void {
    const state = this.status[id];
    if (active) {
      if (state.holdStart === null) {
        state.holdStart = now;
      }
      const timeSinceActivation = Math.max(0, now - state.holdStart);
      const holdMs = HOLD_THRESHOLDS[id];
      const progress = Math.min(1, timeSinceActivation / holdMs);
      state.confidence = Math.max(state.confidence, progress);
      state.state = progress >= 1 ? 'complete' : 'holding';
    } else {
      state.holdStart = null;
      // Decay confidence steadily when inactive
      state.confidence = Math.max(0, state.confidence - 0.02);
      if (state.confidence === 0) {
        state.state = 'idle';
      } else if (state.state === 'complete' && state.confidence < 0.6) {
        state.state = 'holding';
      }
    }
  }
}
