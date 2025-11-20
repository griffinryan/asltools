import { BasicRenderer } from '../rendering/renderer';
import { HUD } from '../rendering/hud';
import { ensureCrossOriginIsolation } from '../lib/coop-coep';
import { TasksTracker } from '../tracking/mediapipe-tasks-tracker';
import type { Tracker } from '../tracking/tracker';
import { sampleVocabulary } from '../vocab/sample';
import { PhraseBuilder } from './phrase-builder';
import { PhraseUI } from './phrase-ui';

export class App {
  private videoEl: HTMLVideoElement | null = null;
  private canvasEl: HTMLCanvasElement | null = null;
  private renderer: BasicRenderer | null = null;
  private hud: HUD | null = null;
  private tracker: Tracker | null = null;
  private phraseBuilder: PhraseBuilder | null = null;
  private phraseUI: PhraseUI | null = null;

  private rafId: number | null = null;
  private lastFrame = performance.now();
  private running = false;

  async initialize(): Promise<void> {
    this.videoEl = document.getElementById('webcam') as HTMLVideoElement | null;
    this.canvasEl = document.getElementById('canvas') as HTMLCanvasElement | null;

    if (!this.videoEl || !this.canvasEl) {
      throw new Error('Canvas or video element missing from DOM');
    }

    ensureCrossOriginIsolation();

    this.tracker = new TasksTracker({
      video: this.videoEl,
      onStateChange: (state) => this.hud?.setTrackerState(state)
    });

    this.renderer = new BasicRenderer(this.canvasEl, this.videoEl, this.tracker.getBuffers());
    this.hud = new HUD({
      fpsEl: document.getElementById('fps'),
      frameTimeEl: document.getElementById('frameTime'),
      landmarkEl: document.getElementById('landmarkCount'),
      sabEl: document.getElementById('sab'),
      trackerStateEl: document.getElementById('trackerState')
    });
    this.phraseBuilder = new PhraseBuilder(this.tracker.getBuffers());
    this.phraseUI = new PhraseUI();

    await this.tracker.initialize();
    this.hud.setSharedArrayBufferStatus(
      typeof SharedArrayBuffer !== 'undefined' && crossOriginIsolated
    );

    // Surface initial vocab size to console for now
    console.info('Vocabulary entries loaded:', sampleVocabulary.length);
  }

  async start(): Promise<void> {
    if (!this.renderer || !this.tracker || !this.videoEl) return;
    if (this.running) return;

    await this.tracker.start();
    this.running = true;
    this.lastFrame = performance.now();
    this.hud?.setTrackerState('running');
    this.rafId = requestAnimationFrame(this.frame);
  }

  stop(): void {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.tracker?.stop();
    this.hud?.setTrackerState('idle');
  }

  private frame = (timestamp: number) => {
    if (!this.running || !this.renderer || !this.hud || !this.tracker) return;

    const delta = timestamp - this.lastFrame;
    this.lastFrame = timestamp;

    const metrics = this.tracker.getMetrics();
    const fps = delta > 0 ? 1000 / delta : 0;
    this.hud.update({
      fps: metrics.fps || fps,
      frameTime: delta,
      landmarks: metrics.landmarks,
      maxLandmarks: metrics.maxLandmarks
    });

    const drawStats = this.renderer.draw();
    if (drawStats.points === 0 && metrics.landmarks === 0) {
      this.hud.setTrackerState('warming up');
    }

    if (this.phraseBuilder && this.phraseUI) {
      const snapshot = this.phraseBuilder.update(timestamp);
      this.phraseUI.render(snapshot);
    }
    this.rafId = requestAnimationFrame(this.frame);
  };
}
