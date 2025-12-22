import type { ObjectDetectorResult } from '@mediapipe/tasks-vision';
import type { AffectState, PresenceSnapshot } from '../../tracking/tracker';
import type { MotionSnapshot } from '../motion';

export interface VisualContextOptions {
  minIntervalMs?: number;
  maxObjects?: number;
  minScore?: number;
  motionLow?: number;
  motionHigh?: number;
}

export interface VisualContextInput {
  now: number;
  presence: PresenceSnapshot;
  affect?: AffectState | null;
  motion?: MotionSnapshot | null;
  objects?: ObjectDetectorResult | null;
  frame: { width: number; height: number } | null;
}

export class VisualContextBuilder {
  private readonly minIntervalMs: number;
  private readonly maxObjects: number;
  private readonly minScore: number;
  private readonly motionLow: number;
  private readonly motionHigh: number;
  private lastSentAt = 0;
  private lastSummary = '';

  constructor(options: VisualContextOptions = {}) {
    this.minIntervalMs = options.minIntervalMs ?? 1250;
    this.maxObjects = options.maxObjects ?? 4;
    this.minScore = options.minScore ?? 0.45;
    this.motionLow = options.motionLow ?? 0.15;
    this.motionHigh = options.motionHigh ?? 0.4;
  }

  update(input: VisualContextInput): string | null {
    const summary = this.buildSummary(input);
    const elapsed = input.now - this.lastSentAt;
    if (elapsed < this.minIntervalMs) return null;
    if (!summary || summary === this.lastSummary) return null;
    this.lastSentAt = input.now;
    this.lastSummary = summary;
    return summary;
  }

  private buildSummary(input: VisualContextInput): string {
    const ts = Math.round(input.now);
    const parts: string[] = [];
    parts.push(`[[VIS ts=${ts}]]`);

    const objects = this.formatObjects(input.objects, input.frame);
    parts.push(`objs: ${objects}`);

    const presence = `pose=${input.presence.posePresent ? 1 : 0} face=${
      input.presence.facePresent ? 1 : 0
    } hands=${input.presence.handsPresent ? 1 : 0}`;
    parts.push(`presence: ${presence}`);

    if (input.motion) {
      parts.push(`motion: ${this.bucketMotion(input.motion.motionEnergy)}`);
    }

    if (input.affect) {
      parts.push(
        `affect: ${sanitizeLabel(input.affect.bucket)}@${input.affect.confidence.toFixed(2)}`
      );
    }

    return parts.join(' | ');
  }

  private formatObjects(
    result: ObjectDetectorResult | null | undefined,
    frame: { width: number; height: number } | null
  ): string {
    if (!result?.detections?.length) return 'none';
    const width = frame?.width ?? 0;
    const height = frame?.height ?? 0;
    const frameArea = width > 0 && height > 0 ? width * height : 0;

    const objects = result.detections
      .map((det) => {
        if (!det.categories?.length) return null;
        const best = det.categories.reduce((acc, next) => (next.score > acc.score ? next : acc), det.categories[0]);
        if (!best || best.score < this.minScore) return null;
        const name = sanitizeLabel(best.categoryName || best.displayName || 'object');
        const box = det.boundingBox;
        const location = box && width > 0 ? bucketLocation(box.originX + box.width / 2, width) : 'center';
        const size = box && frameArea > 0 ? bucketSize((box.width * box.height) / frameArea) : 'medium';
        return { label: `${name}@${best.score.toFixed(2)} ${location} ${size}`, score: best.score };
      })
      .filter((entry): entry is { label: string; score: number } => Boolean(entry))
      .sort((a, b) => b.score - a.score)
      .slice(0, this.maxObjects)
      .map((entry) => entry.label);

    return objects.length ? objects.join(', ') : 'none';
  }

  private bucketMotion(energy: number): 'low' | 'med' | 'high' {
    if (energy < this.motionLow) return 'low';
    if (energy < this.motionHigh) return 'med';
    return 'high';
  }
}

function sanitizeLabel(value: string): string {
  const cleaned = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'object';
}

function bucketLocation(centerX: number, frameWidth: number): 'left' | 'center' | 'right' {
  const x = centerX / Math.max(1, frameWidth);
  if (x < 0.33) return 'left';
  if (x < 0.66) return 'center';
  return 'right';
}

function bucketSize(areaRatio: number): 'small' | 'medium' | 'large' {
  if (areaRatio < 0.04) return 'small';
  if (areaRatio < 0.15) return 'medium';
  return 'large';
}
