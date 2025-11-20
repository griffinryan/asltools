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

export interface TrackerBuffers {
  image: Float32Array;
  world: Float32Array;
  counts: Uint32Array;
  meta: Int32Array;
  isShared: boolean;
}

export interface Tracker {
  initialize(): Promise<void>;
  start(): Promise<void>;
  stop(): void;
  getMetrics(): TrackerMetrics;
  getBuffers(): TrackerBuffers;
}
