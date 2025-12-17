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

export interface PresenceSnapshot {
  handsPresent: boolean;
  facePresent: boolean;
  posePresent: boolean;
  counts: Uint32Array;
  lastUpdated: number;
}

export interface AffectState {
  bucket: string;
  confidence: number;
  updatedAt: number;
  features: Record<string, number>;
}

export interface Tracker {
  initialize(): Promise<void>;
  start(): Promise<void>;
  stop(): void;
  getMetrics(): TrackerMetrics;
  getBuffers(): TrackerBuffers;
  getPresence(): PresenceSnapshot;
  getAffect(): AffectState | null;
}
