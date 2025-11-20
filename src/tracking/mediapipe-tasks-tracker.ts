import { Tracker, TrackerMetrics, TrackerOptions, TrackerState } from './tracker';

interface TasksTrackerConfig extends TrackerOptions {
  maxFPS?: number;
}

export class TasksTracker implements Tracker {
  private video: HTMLVideoElement;
  private state: TrackerState = 'idle';
  private metrics: TrackerMetrics = {
    landmarks: 0,
    maxLandmarks: 543,
    fps: 0
  };
  private onStateChange?: (state: TrackerState) => void;
  private stream: MediaStream | null = null;
  private lastFrame = performance.now();
  private frameCount = 0;

  constructor(options: TasksTrackerConfig) {
    this.video = options.video;
    this.onStateChange = options.onStateChange;
    if (options.maxFPS) {
      this.metrics.fps = options.maxFPS;
    }
  }

  async initialize(): Promise<void> {
    this.setState('initializing');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 1280, height: 720, facingMode: 'user' },
        audio: false
      });

      this.stream = stream;
      this.video.srcObject = stream;
      await this.video.play();
      this.setState('idle');
    } catch (err) {
      console.error('Failed to start camera', err);
      this.setState('error');
      throw err;
    }
  }

  async start(): Promise<void> {
    if (!this.video.srcObject) {
      await this.initialize();
    }
    this.setState('running');
    this.lastFrame = performance.now();
    this.frameCount = 0;
  }

  stop(): void {
    this.setState('idle');
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
  }

  getMetrics(): TrackerMetrics {
    return { ...this.metrics };
  }

  // Placeholder for future MediaPipe Tasks results
  updateFrameMetadata(): void {
    const now = performance.now();
    this.frameCount += 1;
    const delta = now - this.lastFrame;

    if (delta >= 1000) {
      this.metrics.fps = (this.frameCount / delta) * 1000;
      this.frameCount = 0;
      this.lastFrame = now;
    }
  }

  private setState(next: TrackerState): void {
    this.state = next;
    this.onStateChange?.(next);
  }
}
