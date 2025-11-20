export type TrackerState = 'idle' | 'initializing' | 'running' | 'error';

export interface TrackerMetrics {
  landmarks: number;
  maxLandmarks: number;
  fps: number;
}

export interface TrackerOptions {
  video: HTMLVideoElement;
  onStateChange?: (state: TrackerState) => void;
}

export interface Tracker {
  initialize(): Promise<void>;
  start(): Promise<void>;
  stop(): void;
  getMetrics(): TrackerMetrics;
}
