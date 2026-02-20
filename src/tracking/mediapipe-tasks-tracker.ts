import {
  FaceLandmarker,
  FilesetResolver,
  HandLandmarker,
  PoseLandmarker,
  type Category,
  type FaceLandmarkerResult,
  type HandLandmarkerResult,
  type Landmark,
  type NormalizedLandmark,
  type PoseLandmarkerResult
} from '@mediapipe/tasks-vision';
import { LandmarkBuffer, MAX_LANDMARKS } from './landmarks';
import {
  type AffectState,
  type PresenceSnapshot,
  Tracker,
  TrackerBuffers,
  TrackerMetrics,
  TrackerOptions,
  TrackerState
} from './tracker';
import { AffectTracker } from './affect';

interface TasksTrackerConfig extends TrackerOptions {
  maxFPS?: number;
  wasmPath?: string;
  modelAssets?: Partial<ModelAssetPaths>;
}

interface ModelAssetPaths {
  hand: string;
  pose: string;
  face: string;
}

const DEFAULT_WASM_PATH =
  (import.meta as any).env?.VITE_TASKS_WASM_PATH ??
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.12/wasm';

const DEFAULT_MODELS: ModelAssetPaths = {
  hand: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
  pose: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
  face: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task'
};

export class TasksTracker implements Tracker {
  private video: HTMLVideoElement;
  private state: TrackerState = 'idle';
  private metrics: TrackerMetrics = {
    landmarks: 0,
    maxLandmarks: MAX_LANDMARKS,
    fps: 0
  };
  private onStateChange?: (state: TrackerState) => void;
  private stream: MediaStream | null = null;
  private lastFpsSample = performance.now();
  private frameCount = 0;
  private loopHandle: number | null = null;
  private processing = false;
  private maxFrameInterval: number | null = null;
  private lastProcessTimestamp = 0;

  private fileset: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>> | null = null;
  private handLandmarker: HandLandmarker | null = null;
  private poseLandmarker: PoseLandmarker | null = null;
  private faceLandmarker: FaceLandmarker | null = null;

  private readonly buffer = new LandmarkBuffer(true);
  private readonly modelPaths: ModelAssetPaths;
  private readonly wasmPath: string;
  private readonly affect = new AffectTracker();
  private lastPresenceUpdate = 0;
  private handsPresent = false;
  private facePresent = false;
  private posePresent = false;

  constructor(options: TasksTrackerConfig) {
    this.video = options.video;
    this.onStateChange = options.onStateChange;
    this.modelPaths = { ...DEFAULT_MODELS, ...(options.modelAssets ?? {}) };
    this.wasmPath = options.wasmPath ?? DEFAULT_WASM_PATH;
    if (options.maxFPS && options.maxFPS > 0) {
      this.maxFrameInterval = 1000 / options.maxFPS;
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
      await this.loadTasks();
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
    if (!this.handLandmarker || !this.poseLandmarker || !this.faceLandmarker) {
      await this.loadTasks();
    }

    this.setState('running');
    this.lastFpsSample = performance.now();
    this.frameCount = 0;
    this.loopHandle = requestAnimationFrame(this.processFrame);
  }

  stop(): void {
    this.setState('idle');
    if (this.loopHandle) cancelAnimationFrame(this.loopHandle);
    this.loopHandle = null;
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
  }

  getMetrics(): TrackerMetrics {
    return { ...this.metrics };
  }

  getBuffers(): TrackerBuffers {
    return this.buffer.buffers;
  }

  private async loadTasks(): Promise<void> {
    if (this.fileset) return;
    try {
      this.fileset = await FilesetResolver.forVisionTasks(this.wasmPath);

      this.handLandmarker = await HandLandmarker.createFromOptions(this.fileset, {
        baseOptions: {
          modelAssetPath: this.modelPaths.hand,
          delegate: 'GPU'
        },
        runningMode: 'VIDEO',
        numHands: 2
      });

      this.poseLandmarker = await PoseLandmarker.createFromOptions(this.fileset, {
        baseOptions: {
          modelAssetPath: this.modelPaths.pose,
          delegate: 'GPU'
        },
        runningMode: 'VIDEO',
        outputSegmentationMasks: false
      });

      this.faceLandmarker = await FaceLandmarker.createFromOptions(this.fileset, {
        baseOptions: {
          modelAssetPath: this.modelPaths.face,
          delegate: 'GPU'
        },
        runningMode: 'VIDEO',
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: false
      });
    } catch (err) {
      console.error('Failed to initialize MediaPipe tasks', {
        error: err,
        wasmPath: this.wasmPath,
        models: this.modelPaths,
        delegate: 'GPU'
      });
      throw err;
    }
  }

  private processFrame = (): void => {
    if (this.state !== 'running') return;
    if (!this.handLandmarker || !this.poseLandmarker || !this.faceLandmarker) {
      this.loopHandle = requestAnimationFrame(this.processFrame);
      return;
    }

    const now = performance.now();
    if (this.maxFrameInterval && this.loopHandle !== null) {
      const delta = now - this.lastProcessTimestamp;
      if (delta < this.maxFrameInterval) {
        this.loopHandle = requestAnimationFrame(this.processFrame);
        return;
      }
    }

    if (this.processing) {
      this.loopHandle = requestAnimationFrame(this.processFrame);
      return;
    }

    this.processing = true;
    try {
      const pose = this.poseLandmarker.detectForVideo(this.video, now);
      const hands = this.handLandmarker.detectForVideo(this.video, now);
      const face = this.faceLandmarker.detectForVideo(this.video, now);

      this.buffer.writeFrame(now, mapResultsToPayload(pose, hands, face));
      this.updatePresence(now, pose, hands, face);
      this.updateMetrics(now);
    } catch (err) {
      console.error('Failed to run tasks', err);
      this.setState('error');
    } finally {
      this.processing = false;
      this.lastProcessTimestamp = now;
      this.loopHandle = requestAnimationFrame(this.processFrame);
    }
  };

  private updateMetrics(timestamp: number): void {
    this.frameCount += 1;
    const elapsed = timestamp - this.lastFpsSample;
    if (elapsed >= 1000) {
      this.metrics.fps = (this.frameCount / elapsed) * 1000;
      this.frameCount = 0;
      this.lastFpsSample = timestamp;
    }

    const counts = this.buffer.buffers.counts;
    this.metrics.landmarks = counts[0] + counts[1] + counts[2] + counts[3];
  }

  private updatePresence(
    timestamp: number,
    pose: PoseLandmarkerResult | undefined,
    hands: HandLandmarkerResult | undefined,
    face: FaceLandmarkerResult | undefined
  ): void {
    const counts = this.buffer.buffers.counts;
    this.posePresent = (pose?.landmarks?.[0]?.length ?? 0) > 0 || counts[0] > 0;
    this.handsPresent = (counts[1] > 0 && counts[2] > 0) || (hands?.landmarks?.length ?? 0) > 0;
    this.facePresent = (face?.faceLandmarks?.[0]?.length ?? 0) > 0 || counts[3] > 0;
    this.lastPresenceUpdate = timestamp;

    const blend = face?.faceBlendshapes?.[0] as Category[] | undefined;
    if (blend && blend.length) {
      this.affect.update(blend, timestamp);
    }
  }

  private setState(next: TrackerState): void {
    this.state = next;
    this.onStateChange?.(next);
  }

  getPresence(): PresenceSnapshot {
    return {
      handsPresent: this.handsPresent,
      facePresent: this.facePresent,
      posePresent: this.posePresent,
      counts: this.buffer.buffers.counts,
      lastUpdated: this.lastPresenceUpdate
    };
  }

  getAffect(): AffectState | null {
    const snap = this.affect.getSnapshot();
    if (!snap) return null;
    return {
      bucket: snap.bucket,
      confidence: snap.confidence,
      updatedAt: snap.updatedAt,
      features: snap.features
    };
  }
}

function mapResultsToPayload(
  pose: PoseLandmarkerResult | undefined,
  hands: HandLandmarkerResult | undefined,
  face: FaceLandmarkerResult | undefined
) {
  const payload: {
    pose?: NormalizedLandmark[];
    poseWorld?: Landmark[];
    leftHand?: NormalizedLandmark[];
    leftHandWorld?: Landmark[];
    rightHand?: NormalizedLandmark[];
    rightHandWorld?: Landmark[];
    face?: NormalizedLandmark[];
  } = {};

  if (pose?.landmarks?.[0]) {
    payload.pose = pose.landmarks[0];
    payload.poseWorld = pose.worldLandmarks?.[0];
  }

  if (hands?.landmarks?.length) {
    hands.landmarks.forEach((lm, idx) => {
      const handedness = hands.handedness?.[idx]?.[0]?.categoryName ?? '';
      if (handedness.toLowerCase() === 'left') {
        payload.leftHand = lm;
        payload.leftHandWorld = hands.worldLandmarks?.[idx];
      } else {
        payload.rightHand = lm;
        payload.rightHandWorld = hands.worldLandmarks?.[idx];
      }
    });
  }

  if (face?.faceLandmarks?.[0]) {
    payload.face = face.faceLandmarks[0];
  }

  return payload;
}
