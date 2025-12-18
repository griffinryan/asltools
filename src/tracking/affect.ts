import type { Category } from '@mediapipe/tasks-vision';

export type AffectBucket = 'neutral' | 'question' | 'positive' | 'emphasis';

export interface AffectSnapshot {
  bucket: AffectBucket;
  confidence: number;
  features: Record<string, number>;
  updatedAt: number;
}

interface AffectTrackerOptions {
  smoothing?: number;
  minConfidence?: number;
}

/**
 * Lightweight affect classifier derived from MediaPipe FaceLandmarker blendshapes.
 * Keeps a tiny EMA across a handful of shapes to avoid jitter.
 */
export class AffectTracker {
  private readonly smoothing: number;
  private readonly minConfidence: number;
  private features: Record<string, number> = {};
  private snapshot: AffectSnapshot | null = null;

  constructor(options: AffectTrackerOptions = {}) {
    this.smoothing = options.smoothing ?? 0.6;
    this.minConfidence = options.minConfidence ?? 0.15;
  }

  update(blendshapes: Category[] | undefined, at: number): AffectSnapshot | null {
    if (!blendshapes || !blendshapes.length) {
      return this.snapshot;
    }
    // Track only a few high-signal shapes.
    const picks = new Map<string, number>();
    blendshapes.forEach((shape) => {
      const name = shape.categoryName;
      if (!name) return;
      if (FEATURE_NAMES.has(name)) {
        picks.set(name, shape.score ?? 0);
      }
    });
    // Smooth values.
    const next: Record<string, number> = { ...this.features };
    for (const name of FEATURE_NAMES) {
      const val = picks.get(name) ?? 0;
      const prev = this.features[name] ?? 0;
      next[name] = prev * this.smoothing + val * (1 - this.smoothing);
    }
    this.features = next;

    const bucket = classify(next);
    const confidence = bucket.confidence;
    const snap: AffectSnapshot = {
      bucket: bucket.bucket,
      confidence: Math.max(confidence, 0),
      features: { ...next },
      updatedAt: at
    };
    this.snapshot = snap.confidence >= this.minConfidence ? snap : { ...snap, bucket: 'neutral', confidence: 0 };
    return this.snapshot;
  }

  getSnapshot(): AffectSnapshot | null {
    return this.snapshot;
  }
}

const FEATURE_NAMES = new Set<string>([
  'browInnerUp',
  'browOuterUpLeft',
  'browOuterUpRight',
  'eyeSquintLeft',
  'eyeSquintRight',
  'mouthSmileLeft',
  'mouthSmileRight',
  'mouthPucker',
  'mouthFunnel',
  'jawOpen'
]);

function classify(features: Record<string, number>): { bucket: AffectBucket; confidence: number } {
  const brow = avg(features['browInnerUp'], features['browOuterUpLeft'], features['browOuterUpRight']);
  const smile = avg(features['mouthSmileLeft'], features['mouthSmileRight']);
  const pucker = avg(features['mouthPucker'], features['mouthFunnel']);
  const squint = avg(features['eyeSquintLeft'], features['eyeSquintRight']);
  const jaw = features['jawOpen'] ?? 0;

  const questionScore = brow * 0.7 + jaw * 0.2;
  const positiveScore = smile * 0.8 + pucker * 0.1;
  const emphasisScore = (jaw + squint) * 0.5 + brow * 0.2;

  const neutralScore = 1 - Math.max(questionScore, positiveScore, emphasisScore);

  const best = Math.max(questionScore, positiveScore, emphasisScore, neutralScore);
  let bucket: AffectBucket = 'neutral';
  if (best === questionScore) bucket = 'question';
  else if (best === positiveScore) bucket = 'positive';
  else if (best === emphasisScore) bucket = 'emphasis';

  return { bucket, confidence: best };
}

function avg(...vals: Array<number | undefined>): number {
  const filtered = vals.filter((v): v is number => typeof v === 'number');
  if (!filtered.length) return 0;
  return filtered.reduce((sum, v) => sum + v, 0) / filtered.length;
}
