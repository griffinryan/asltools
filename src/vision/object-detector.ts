import {
  FilesetResolver,
  ObjectDetector,
  type ObjectDetectorResult
} from '@mediapipe/tasks-vision';

export interface ObjectDetectorRunnerOptions {
  maxHz?: number;
  scoreThreshold?: number;
  maxResults?: number;
  wasmPath?: string;
  modelPath?: string;
  onResults?: (result: ObjectDetectorResult) => void;
}

const DEFAULT_WASM_PATH =
  (import.meta as any).env?.VITE_TASKS_WASM_PATH ??
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.12/wasm';

const DEFAULT_MODEL_PATH =
  (import.meta as any).env?.VITE_OBJECT_DETECTOR_MODEL ??
  'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/latest/efficientdet_lite0.tflite';

export class ObjectDetectorRunner {
  private detector: ObjectDetector | null = null;
  private status: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  private lastRun = 0;
  private running = false;
  private lastResult: ObjectDetectorResult | null = null;
  private readonly minIntervalMs: number;
  private readonly onResults?: (result: ObjectDetectorResult) => void;
  private readonly wasmPath: string;
  private readonly modelPath: string;
  private readonly scoreThreshold?: number;
  private readonly maxResults?: number;

  constructor(private video: HTMLVideoElement, options: ObjectDetectorRunnerOptions = {}) {
    const maxHz = options.maxHz ?? 3;
    this.minIntervalMs = maxHz > 0 ? 1000 / maxHz : 0;
    this.onResults = options.onResults;
    this.wasmPath = options.wasmPath ?? DEFAULT_WASM_PATH;
    this.modelPath = options.modelPath ?? DEFAULT_MODEL_PATH;
    this.scoreThreshold = options.scoreThreshold;
    this.maxResults = options.maxResults;
  }

  getStatus(): 'idle' | 'loading' | 'ready' | 'error' {
    return this.status;
  }

  getLastResult(): ObjectDetectorResult | null {
    return this.lastResult;
  }

  async initialize(): Promise<void> {
    if (this.status !== 'idle') return;
    this.status = 'loading';
    try {
      const fileset = await FilesetResolver.forVisionTasks(this.wasmPath);
      this.detector = await ObjectDetector.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: this.modelPath,
          delegate: 'GPU'
        },
        runningMode: 'VIDEO',
        scoreThreshold: this.scoreThreshold,
        maxResults: this.maxResults
      });
      this.status = 'ready';
    } catch (err) {
      console.error('Failed to initialize object detector', err);
      this.status = 'error';
    }
  }

  update(now: number): void {
    if (!this.detector || this.status !== 'ready') return;
    if (!this.video.videoWidth || !this.video.videoHeight) return;
    if (this.running) return;
    if (this.minIntervalMs > 0 && now - this.lastRun < this.minIntervalMs) return;

    this.running = true;
    try {
      const result = this.detector.detectForVideo(this.video, now);
      this.lastResult = result;
      this.onResults?.(result);
    } catch (err) {
      console.error('Object detector failed', err);
    } finally {
      this.running = false;
      this.lastRun = now;
    }
  }

  clear(): void {
    this.lastResult = null;
  }
}
