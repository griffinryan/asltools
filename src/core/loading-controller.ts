type PhaseState = {
  weight: number;
  progress: number;
  label?: string;
  done: boolean;
};

export interface LoadingControllerOptions {
  screen: HTMLElement | null;
  percentEl: HTMLElement | null;
  labelEl: HTMLElement | null;
  detailEl?: HTMLElement | null;
  barFillEl?: HTMLElement | null;
  minDurationMs?: number;
}

export class LoadingController {
  private phases = new Map<string, PhaseState>();
  private totalWeight = 0;
  private progress = 0;
  private target = 0;
  private rafId: number | null = null;
  private lastFrame = 0;
  private started = false;
  private allDone = false;
  private startTime = 0;
  private minDurationMs: number;

  private screen: HTMLElement | null;
  private percentEl: HTMLElement | null;
  private labelEl: HTMLElement | null;
  private detailEl: HTMLElement | null;
  private barFillEl: HTMLElement | null;

  constructor(options: LoadingControllerOptions) {
    this.screen = options.screen;
    this.percentEl = options.percentEl;
    this.labelEl = options.labelEl;
    this.detailEl = options.detailEl ?? null;
    this.barFillEl = options.barFillEl ?? null;
    this.minDurationMs = options.minDurationMs ?? 700;
  }

  definePhase(id: string, weight: number, label?: string): void {
    if (this.phases.has(id)) return;
    this.phases.set(id, {
      weight: Math.max(0.01, weight),
      progress: 0,
      label,
      done: false
    });
    this.totalWeight += Math.max(0.01, weight);
    this.updateTarget();
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.startTime = performance.now();
    document.body.classList.add('is-loading');
    this.queueFrame();
  }

  setLabel(text: string): void {
    if (this.labelEl) this.labelEl.textContent = text;
  }

  setDetail(text: string): void {
    if (this.detailEl) this.detailEl.textContent = text;
  }

  updatePhase(id: string, progress: number, label?: string): void {
    const phase = this.phases.get(id);
    if (!phase) return;
    phase.progress = clamp(progress, 0, 1);
    if (label) phase.label = label;
    this.updateTarget();
  }

  completePhase(id: string, label?: string): void {
    const phase = this.phases.get(id);
    if (!phase) return;
    phase.progress = 1;
    phase.done = true;
    if (label) phase.label = label;
    this.updateTarget();
  }

  finish(label = 'Ready'): void {
    this.phases.forEach((phase) => {
      phase.progress = 1;
      phase.done = true;
    });
    this.allDone = true;
    this.setLabel(label);
    this.updateTarget();
  }

  private updateTarget(): void {
    let weighted = 0;
    let total = 0;
    let doneCount = 0;
    this.phases.forEach((phase) => {
      weighted += phase.weight * phase.progress;
      total += phase.weight;
      if (phase.done) doneCount += 1;
    });
    this.totalWeight = total || this.totalWeight;
    if (total > 0) {
      this.target = weighted / total;
    } else {
      this.target = 0;
    }
    this.allDone = this.phases.size > 0 && doneCount === this.phases.size;
    if (this.allDone) {
      this.target = 1;
    }
  }

  private queueFrame(): void {
    if (this.rafId) return;
    this.rafId = requestAnimationFrame(this.tick);
  }

  private tick = (now: number): void => {
    this.rafId = null;
    if (!this.started) return;
    if (!this.lastFrame) this.lastFrame = now;
    const delta = Math.min(0.06, (now - this.lastFrame) / 1000);
    this.lastFrame = now;

    const ease = 1 - Math.exp(-delta * 6);
    this.progress += (this.target - this.progress) * ease;
    this.applyProgress(now);

    if (!this.shouldRelease(now)) {
      this.queueFrame();
    }
  };

  private applyProgress(now: number): void {
    const percent = this.allDone && this.progress >= 0.995 ? 100 : Math.min(99, Math.floor(this.progress * 100));
    if (this.percentEl) this.percentEl.textContent = `${percent}%`;
    if (this.barFillEl) this.barFillEl.style.width = `${percent}%`;

    if (!this.labelEl) return;
    const label =
      this.allDone && percent === 100
        ? 'Ready'
        : this.getActiveLabel() ?? this.labelEl.textContent ?? 'Loading';
    this.labelEl.textContent = label;
  }

  private getActiveLabel(): string | undefined {
    for (const phase of this.phases.values()) {
      if (phase.progress < 1 && phase.label) return phase.label;
    }
    return undefined;
  }

  private shouldRelease(now: number): boolean {
    if (!this.allDone) return false;
    if (this.progress < 0.995) return false;
    if (now - this.startTime < this.minDurationMs) return false;
    this.release();
    return true;
  }

  private release(): void {
    this.started = false;
    document.body.classList.remove('is-loading');
    document.body.classList.add('is-ready');
    if (this.screen) {
      this.screen.setAttribute('aria-hidden', 'true');
    }
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
