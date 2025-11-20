import type { Landmark, NormalizedLandmark } from '@mediapipe/tasks-vision';

export const POSE_COUNT = 33;
export const HAND_COUNT = 21;
export const FACE_COUNT = 468;
export const MAX_LANDMARKS = POSE_COUNT + HAND_COUNT * 2 + FACE_COUNT;
export const COMPONENTS_PER_LANDMARK = 4; // x, y, z, visibility

export const LANDMARK_LAYOUT = {
  pose: { offset: 0, length: POSE_COUNT },
  leftHand: { offset: POSE_COUNT, length: HAND_COUNT },
  rightHand: { offset: POSE_COUNT + HAND_COUNT, length: HAND_COUNT },
  face: { offset: POSE_COUNT + HAND_COUNT * 2, length: FACE_COUNT }
} as const;

export type LandmarkSource = 'pose' | 'leftHand' | 'rightHand' | 'face';

export interface LandmarkBufferViews {
  image: Float32Array;
  world: Float32Array;
  counts: Uint32Array;
  meta: Int32Array;
  isShared: boolean;
}

export interface LandmarkWritePayload {
  pose?: NormalizedLandmark[];
  poseWorld?: Landmark[];
  leftHand?: NormalizedLandmark[];
  leftHandWorld?: Landmark[];
  rightHand?: NormalizedLandmark[];
  rightHandWorld?: Landmark[];
  face?: NormalizedLandmark[];
}

export class LandmarkBuffer {
  readonly buffers: LandmarkBufferViews;
  private frameId = 0;

  constructor(useShared = typeof SharedArrayBuffer !== 'undefined') {
    const totalBytes = this.computeByteSize();
    const BufferCtor = this.resolveBufferCtor(useShared);
    const backing = BufferCtor === SharedArrayBuffer
      ? new SharedArrayBuffer(totalBytes)
      : new ArrayBuffer(totalBytes);

    let offset = 0;
    const meta = new Int32Array(backing, offset, 3); // frameId, timestamp (ms), flags
    offset += meta.byteLength;
    const counts = new Uint32Array(backing, offset, 4); // pose, left, right, face
    offset += counts.byteLength;
    const image = new Float32Array(backing, offset, MAX_LANDMARKS * COMPONENTS_PER_LANDMARK);
    offset += image.byteLength;
    const world = new Float32Array(backing, offset, MAX_LANDMARKS * COMPONENTS_PER_LANDMARK);

    image.fill(-1);
    world.fill(-1);

    this.buffers = {
      image,
      world,
      counts,
      meta,
      isShared: BufferCtor === SharedArrayBuffer
    };
  }

  writeFrame(timestampMs: number, payload: LandmarkWritePayload): void {
    this.frameId += 1;
    this.writeSegment('pose', payload.pose, payload.poseWorld);
    this.writeSegment('leftHand', payload.leftHand, payload.leftHandWorld);
    this.writeSegment('rightHand', payload.rightHand, payload.rightHandWorld);
    this.writeSegment('face', payload.face);

    const { counts, meta } = this.buffers;
    if (this.buffers.isShared) {
      Atomics.store(meta, 0, this.frameId);
      Atomics.store(meta, 1, Math.floor(timestampMs));
    } else {
      meta[0] = this.frameId;
      meta[1] = Math.floor(timestampMs);
    }

    counts[0] = payload.pose?.length ?? 0;
    counts[1] = payload.leftHand?.length ?? 0;
    counts[2] = payload.rightHand?.length ?? 0;
    counts[3] = payload.face?.length ?? 0;
  }

  private writeSegment(
    source: LandmarkSource,
    normalized?: NormalizedLandmark[],
    world?: Landmark[]
  ): void {
    const layout = LANDMARK_LAYOUT[source];
    const { image, world: worldBuf } = this.buffers;
    const start = layout.offset * COMPONENTS_PER_LANDMARK;
    const stride = COMPONENTS_PER_LANDMARK;

    for (let i = 0; i < layout.length; i++) {
      const dest = start + i * stride;
      const norm = normalized?.[i] ?? null;
      const worldLm = world?.[i] ?? null;

      if (norm) {
        image[dest] = norm.x ?? -1;
        image[dest + 1] = norm.y ?? -1;
        image[dest + 2] = norm.z ?? 0;
        image[dest + 3] = typeof (norm as any).visibility === 'number' ? (norm as any).visibility : 1;
      } else {
        image[dest] = -1;
        image[dest + 1] = -1;
        image[dest + 2] = 0;
        image[dest + 3] = 0;
      }

      if (worldLm) {
        worldBuf[dest] = worldLm.x ?? 0;
        worldBuf[dest + 1] = worldLm.y ?? 0;
        worldBuf[dest + 2] = worldLm.z ?? 0;
        worldBuf[dest + 3] = 1;
      } else {
        worldBuf[dest] = -1;
        worldBuf[dest + 1] = -1;
        worldBuf[dest + 2] = -1;
        worldBuf[dest + 3] = 0;
      }
    }
  }

  private computeByteSize(): number {
    const metaBytes = 3 * Int32Array.BYTES_PER_ELEMENT;
    const countBytes = 4 * Uint32Array.BYTES_PER_ELEMENT;
    const imageBytes = MAX_LANDMARKS * COMPONENTS_PER_LANDMARK * Float32Array.BYTES_PER_ELEMENT;
    const worldBytes = imageBytes;
    return metaBytes + countBytes + imageBytes + worldBytes;
  }

  private resolveBufferCtor(
    preferShared: boolean
  ): typeof SharedArrayBuffer | typeof ArrayBuffer {
    if (!preferShared || typeof SharedArrayBuffer === 'undefined') return ArrayBuffer;
    try {
      // Will throw if crossOriginIsolated is false.
      // eslint-disable-next-line no-new
      new SharedArrayBuffer(8);
      return SharedArrayBuffer;
    } catch {
      return ArrayBuffer;
    }
  }
}
