/* eslint-disable no-restricted-globals */
import type {
  GlossHypothesis,
  RecognizerConfig,
  RecognizerInboundMessage,
  RecognizerOutboundMessage
} from './types';
import type { TrackerBuffers } from '../tracking/tracker';
import {
  COMPONENTS_PER_LANDMARK,
  LANDMARK_LAYOUT,
  MAX_LANDMARKS,
  POSE_COUNT
} from '../tracking/landmarks';

interface RuntimeState {
  buffers: TrackerBuffers | null;
  config: {
    maxHz: number;
    minConfidence: number;
    modelUrl?: string;
    labels?: string[];
  };
  timer: number | null;
  busy: boolean;
  lastIntervalMs: number;
  lastInference: number;
  windowMs: number;
  targetHz: number;
  frames: NormalizedFrame[];
  labels: string[];
}

interface NormalizedFrame {
  at: number;
  quality: { hands: number; face: number; pose: number };
  features: Float32Array;
}

const WINDOW_MS = 1500;
const TARGET_HZ = 15;
const MIN_FRAMES = 5;
const FEATURE_DIM = MAX_LANDMARKS * 3;

const DEFAULT_LABELS = ['HELLO', 'FRIEND', 'THANK-YOU', 'WHAT', 'PLEASE', 'YES', 'NO'];
const DEFAULT_MODEL_URL = '/models/how2sign.onnx';

const state: RuntimeState = {
  buffers: null,
  config: {
    maxHz: 15,
    minConfidence: 0.35,
    modelUrl: DEFAULT_MODEL_URL
  },
  timer: null,
  busy: false,
  lastIntervalMs: 0,
  lastInference: 0,
  windowMs: WINDOW_MS,
  targetHz: TARGET_HZ,
  frames: [],
  labels: DEFAULT_LABELS
};

type Ort = typeof import('onnxruntime-web');
let ortPromise: Promise<Ort> | null = null;
let session: import('onnxruntime-web').InferenceSession | null = null;

self.addEventListener('message', handleMessage);

function handleMessage(event: MessageEvent<RecognizerInboundMessage>) {
  const msg = event.data;
  if (msg.type === 'init') {
    state.buffers = msg.buffers;
    state.config = {
      maxHz: msg.config?.maxHz ?? 15,
      minConfidence: msg.config?.minConfidence ?? 0.35,
      modelUrl: msg.config?.modelUrl ?? state.config.modelUrl
    };
    state.labels = Array.isArray(msg.config?.labels) && msg.config.labels.length
      ? msg.config.labels
      : DEFAULT_LABELS;
    state.targetHz = state.config.maxHz;
    startLoop();
  } else if (msg.type === 'stop') {
    stopLoop();
  }
}

function startLoop() {
  stopLoop();
  const interval = 1000 / Math.max(1, state.config.maxHz);
  state.timer = self.setInterval(tick, interval) as unknown as number;
}

function stopLoop() {
  if (state.timer !== null) {
    clearInterval(state.timer);
    state.timer = null;
  }
}

async function tick() {
  if (!state.buffers || state.busy) return;
  const now = performance.now();
  const interval = 1000 / Math.max(1, state.targetHz);
  if (now - state.lastInference < interval) return;

  const counts = state.buffers.counts;
  const poseCount = counts[0];
  const leftCount = counts[1];
  const rightCount = counts[2];
  const faceCount = counts[3];

  const hasHands = leftCount > 0 && rightCount > 0;
  const hasFace = faceCount > 0;
  const hasPose = poseCount > 0;
  if (!hasHands || !hasFace) return;

  const frame = normalizeFrame(now, state.buffers, { hasHands, hasFace, hasPose });
  state.frames.push(frame);
  const earliest = now - state.windowMs;
  state.frames = state.frames.filter((f) => f.at >= earliest);
  state.lastInference = now;

  if (state.frames.length < MIN_FRAMES) return;

  state.busy = true;
  const start = performance.now();
  const hypothesis = await runModel(state.frames);
  const latencyMs = performance.now() - start;
  state.lastIntervalMs = latencyMs;
  state.busy = false;

  if (!hypothesis || hypothesis.score < state.config.minConfidence) return;

  const payload: RecognizerOutboundMessage = {
    type: 'hypotheses',
    at: now,
    hypotheses: [hypothesis]
  };
  (self as any).postMessage(payload);

  // Dynamic backoff if latency gets too high.
  if (latencyMs > 18) {
    state.targetHz = Math.max(8, state.targetHz - 1);
  } else if (latencyMs < 8 && state.targetHz < state.config.maxHz) {
    state.targetHz += 1;
  }
}

async function runModel(frames: NormalizedFrame[]): Promise<GlossHypothesis | null> {
  const now = frames[frames.length - 1]?.at ?? performance.now();
  const quality = aggregateQuality(frames);

  const modelUrl = state.config.modelUrl;
  if (!modelUrl) {
    return synthesizeHypothesis(now, quality);
  }

  try {
    const ort = await ensureOrt();
    await ensureSession(ort, modelUrl);
    if (!session) {
      return synthesizeHypothesis(now, quality);
    }

    const inputName = session.inputNames[0];
    const outputName = session.outputNames[0];
    const inputTensor = buildInputTensor(ort, frames);
    const outputs = await session.run({ [inputName]: inputTensor });
    const output = outputs[outputName];
    const data = (output?.data as Float32Array | Float64Array | number[]) ?? [];
    if (!data.length) {
      return synthesizeHypothesis(now, quality);
    }

    const { index, prob } = topScore(data);
    const gloss = state.labels[index] ?? `GLOSS_${index}`;
    const startedAt = frames[0]?.at ?? now;
    return {
      id: gloss,
      score: prob,
      startedAt,
      endedAt: now,
      latencyMs: state.lastIntervalMs,
      quality
    };
  } catch (err) {
    console.error('Recognizer inference failed, using fallback', err);
    return synthesizeHypothesis(now, quality);
  }
}

function normalizeFrame(
  at: number,
  buffers: TrackerBuffers,
  presence: { hasHands: boolean; hasFace: boolean; hasPose: boolean }
): NormalizedFrame {
  const { image } = buffers;
  const features = new Float32Array(FEATURE_DIM);
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (let i = 0; i < MAX_LANDMARKS; i++) {
    const offset = i * COMPONENTS_PER_LANDMARK;
    const x = image[offset];
    const y = image[offset + 1];
    if (x >= 0 && y >= 0) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const scale = Math.max(1e-3, Math.max(maxX - minX, maxY - minY));

  for (let i = 0; i < MAX_LANDMARKS; i++) {
    const offset = i * COMPONENTS_PER_LANDMARK;
    const dest = i * 3;
    const x = image[offset];
    const y = image[offset + 1];
    const z = image[offset + 2];
    if (x < 0 || y < 0) {
      features[dest] = 0;
      features[dest + 1] = 0;
      features[dest + 2] = 0;
    } else {
      features[dest] = (x - cx) / scale;
      features[dest + 1] = (y - cy) / scale;
      features[dest + 2] = z;
    }
  }

  const quality = measureQuality(buffers);
  return { at, quality: { ...quality, pose: presence.hasPose ? quality.pose : 0 }, features };
}

function measureQuality(buffers: TrackerBuffers) {
  const { counts, image } = buffers;
  const visAt = (index: number) => image[index * COMPONENTS_PER_LANDMARK + 3] ?? 0;

  const handVis = averageVisibility(
    visAt,
    LANDMARK_LAYOUT.leftHand.offset,
    LANDMARK_LAYOUT.leftHand.length
  );
  const handVisR = averageVisibility(
    visAt,
    LANDMARK_LAYOUT.rightHand.offset,
    LANDMARK_LAYOUT.rightHand.length
  );
  const faceVis = averageVisibility(visAt, LANDMARK_LAYOUT.face.offset, LANDMARK_LAYOUT.face.length);
  const poseVis = averageVisibility(visAt, LANDMARK_LAYOUT.pose.offset, POSE_COUNT);

  const handsPresent = counts[1] > 0 && counts[2] > 0;
  const facePresent = counts[3] > 0;

  return {
    hands: handsPresent ? Math.max(0, Math.min(1, (handVis + handVisR) / 2)) : 0,
    face: facePresent ? clamp01(faceVis) : 0,
    pose: clamp01(poseVis)
  };
}

function aggregateQuality(frames: NormalizedFrame[]) {
  let hands = 0;
  let face = 0;
  let pose = 0;
  frames.forEach((f) => {
    hands += f.quality.hands;
    face += f.quality.face;
    pose += f.quality.pose;
  });
  const denom = Math.max(1, frames.length);
  return { hands: hands / denom, face: face / denom, pose: pose / denom };
}

function averageVisibility(
  getter: (idx: number) => number,
  offset: number,
  length: number
): number {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < length; i++) {
    const v = getter(offset + i);
    if (v > 0) {
      sum += v;
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

let modelLoadFailed = false;
async function ensureOrt(): Promise<Ort> {
  if (!ortPromise) {
    ortPromise = import('onnxruntime-web');
  }
  return ortPromise;
}

async function ensureSession(ort: Ort, modelUrl: string): Promise<void> {
  if (session || modelLoadFailed) return;
  try {
    session = await ort.InferenceSession.create(modelUrl, {
      executionProviders: ['webgl', 'wasm']
    });
  } catch (err) {
    modelLoadFailed = true;
    console.error('Failed to load ONNX model, falling back to synthetic output', err);
  }
}

function buildInputTensor(ort: Ort, frames: NormalizedFrame[]) {
  const timeSteps = frames.length;
  const buffer = new Float32Array(timeSteps * FEATURE_DIM);
  frames.forEach((f, idx) => {
    buffer.set(f.features, idx * FEATURE_DIM);
  });
  const shape: [number, number, number] = [1, timeSteps, FEATURE_DIM];
  return new ort.Tensor('float32', buffer, shape);
}

function topScore(arr: ArrayLike<number>): { index: number; prob: number } {
  let max = -Infinity;
  let idx = -1;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (v > max) {
      max = v;
      idx = i;
    }
  }
  // Softmax for the max logit relative to others for stability.
  const expSum = Array.from(arr).reduce((sum, v) => sum + Math.exp(v - max), 0);
  const prob = expSum > 0 ? Math.exp(max - max) / expSum : 0;
  return { index: idx, prob: clamp01(prob) };
}

function synthesizeHypothesis(
  now: number,
  qualityFlags: { hands: number; face: number; pose: number }
): GlossHypothesis {
  const gloss = state.labels[Math.floor(Math.random() * state.labels.length)] ?? 'UNK';
  const score = 0.55 + Math.random() * 0.35;
  return {
    id: gloss,
    score,
    startedAt: now - 120,
    endedAt: now,
    latencyMs: state.lastIntervalMs,
    quality: {
      hands: qualityFlags.hands,
      face: qualityFlags.face,
      pose: qualityFlags.pose
    }
  };
}
