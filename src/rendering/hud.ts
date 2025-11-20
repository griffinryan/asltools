interface HudElements {
  fpsEl: HTMLElement | null;
  frameTimeEl: HTMLElement | null;
  landmarkEl: HTMLElement | null;
  sabEl: HTMLElement | null;
  trackerStateEl: HTMLElement | null;
}

interface HudMetrics {
  fps: number;
  frameTime: number;
  landmarks: number;
  maxLandmarks: number;
}

export class HUD {
  constructor(private els: HudElements) {}

  update(metrics: HudMetrics) {
    const { fpsEl, frameTimeEl, landmarkEl } = this.els;
    if (fpsEl) fpsEl.textContent = metrics.fps.toFixed(0);
    if (frameTimeEl) frameTimeEl.textContent = `${metrics.frameTime.toFixed(1)} ms`;
    if (landmarkEl) {
      landmarkEl.textContent = `${metrics.landmarks} / ${metrics.maxLandmarks}`;
    }
  }

  setSharedArrayBufferStatus(enabled: boolean) {
    if (this.els.sabEl) {
      this.els.sabEl.textContent = enabled ? 'available' : 'unavailable';
    }
  }

  setTrackerState(state: string) {
    if (this.els.trackerStateEl) {
      this.els.trackerStateEl.textContent = state;
    }
  }
}
