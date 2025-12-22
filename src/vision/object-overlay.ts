import type { BoundingBox, Category, ObjectDetectorResult } from '@mediapipe/tasks-vision';

interface Transform {
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
}

export interface ObjectOverlayOptions {
  minScore?: number;
}

export class ObjectOverlay {
  private ctx: CanvasRenderingContext2D | null = null;
  private readonly minScore: number;

  constructor(
    private canvas: HTMLCanvasElement,
    private video: HTMLVideoElement,
    options: ObjectOverlayOptions = {}
  ) {
    this.ctx = this.canvas.getContext('2d');
    this.minScore = options.minScore ?? 0.45;
  }

  clear(): void {
    if (!this.ctx) return;
    this.resize();
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  render(result: ObjectDetectorResult | null): void {
    if (!this.ctx) return;
    this.resize();
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    if (!result || !result.detections.length) return;
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!vw || !vh) return;

    const transform = this.computeTransform(vw, vh);
    const dpr = window.devicePixelRatio || 1;
    ctx.lineWidth = 2 * dpr;
    ctx.textBaseline = 'top';
    ctx.font = `${12 * dpr}px ui-sans-serif, system-ui, -apple-system, sans-serif`;

    result.detections.forEach((det) => {
      const box = det.boundingBox;
      if (!box) return;
      const category = this.pickCategory(det.categories);
      if (!category) return;
      if (category.score < this.minScore) return;

      const { x, y, w, h } = this.mapBox(box, vw, vh, transform);
      const label = `${category.categoryName || 'Object'} ${Math.round(category.score * 100)}%`;
      const color = category.score >= 0.7 ? '#7cf2c8' : '#ffd479';

      ctx.strokeStyle = color;
      ctx.strokeRect(x, y, w, h);

      const padding = 4 * dpr;
      const textWidth = ctx.measureText(label).width;
      const textHeight = 14 * dpr;
      ctx.fillStyle = 'rgba(8, 11, 19, 0.7)';
      ctx.fillRect(x, Math.max(0, y - textHeight - padding * 2), textWidth + padding * 2, textHeight + padding * 2);
      ctx.fillStyle = color;
      ctx.fillText(label, x + padding, Math.max(0, y - textHeight - padding) + 1);
    });
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.floor(rect.width * dpr));
    const height = Math.max(1, Math.floor(rect.height * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  private computeTransform(videoW: number, videoH: number): Transform {
    const cw = this.canvas.clientWidth || videoW;
    const ch = this.canvas.clientHeight || videoH;
    const videoAspect = videoW / videoH;
    const canvasAspect = cw / ch;

    if (canvasAspect > videoAspect) {
      const scaleX = videoAspect / canvasAspect;
      return { scaleX, scaleY: 1, offsetX: (1 - scaleX) / 2, offsetY: 0 };
    }
    const scaleY = canvasAspect / videoAspect;
    return { scaleX: 1, scaleY, offsetX: 0, offsetY: (1 - scaleY) / 2 };
  }

  private mapBox(box: BoundingBox, videoW: number, videoH: number, t: Transform) {
    const xN = box.originX / videoW;
    const yN = box.originY / videoH;
    const wN = box.width / videoW;
    const hN = box.height / videoH;
    const cw = this.canvas.width;
    const ch = this.canvas.height;

    return {
      x: (xN * t.scaleX + t.offsetX) * cw,
      y: (yN * t.scaleY + t.offsetY) * ch,
      w: wN * t.scaleX * cw,
      h: hN * t.scaleY * ch
    };
  }

  private pickCategory(categories: Category[]): Category | null {
    if (!categories.length) return null;
    return categories.reduce((best, next) => (next.score > best.score ? next : best), categories[0]);
  }
}
