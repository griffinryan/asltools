import type { TrackerBuffers } from '../tracking/tracker';
import { COMPONENTS_PER_LANDMARK, POSE_COUNT } from '../tracking/landmarks';

export interface MotionSnapshot {
  headTiltDeg: number;
  headTurnDeg: number;
  torsoLeanDeg: number;
  motionEnergy: number;
  visibilityOk: boolean;
  velocityZ: number;
  velocityX: number;
}

interface Point {
  x: number;
  y: number;
  z: number;
  valid: boolean;
}

/**
  * Lightweight pose-derived motion/orientation estimator.
  * Uses pose world landmarks when available, falls back to zeros when not present.
  */
export class MotionEstimator {
  private prev: { head: Point; lw: Point; rw: Point; at: number | null } = {
    head: { x: 0, y: 0, z: 0, valid: false },
    lw: { x: 0, y: 0, z: 0, valid: false },
    rw: { x: 0, y: 0, z: 0, valid: false },
    at: null
  };
  private prevHip: { x: number; z: number; at: number | null } = { x: 0, z: 0, at: null };

  constructor(private buffers: TrackerBuffers) {}

  update(now: number): MotionSnapshot {
    const posePresent = this.buffers.counts[0] > 0;
    const facePresent = this.buffers.counts[3] > 0;
    const visibilityOk = posePresent && facePresent;

    const nose = this.worldPoint(0);
    const lShoulder = this.worldPoint(11);
    const rShoulder = this.worldPoint(12);
    const lHip = this.worldPoint(23);
    const rHip = this.worldPoint(24);
    const lWrist = this.worldPoint(15);
    const rWrist = this.worldPoint(16);

    const shoulderMid = midpoint(lShoulder, rShoulder);
    const hipMid = midpoint(lHip, rHip);

    const headTurnDeg = visibilityOk
      ? radToDeg(Math.atan2(nose.x - shoulderMid.x, Math.abs(shoulderMid.z - nose.z) + 1e-3))
      : 0;
    const headTiltDeg = visibilityOk
      ? radToDeg(Math.atan2(nose.y - shoulderMid.y, Math.abs(shoulderMid.z - nose.z) + 1e-3))
      : 0;

    const torsoVec = {
      x: shoulderMid.x - hipMid.x,
      y: shoulderMid.y - hipMid.y,
      z: shoulderMid.z - hipMid.z
    };
    const torsoLeanDeg = visibilityOk
      ? radToDeg(Math.atan2(Math.hypot(torsoVec.x, torsoVec.z), Math.abs(torsoVec.y) + 1e-3))
      : 0;

    const motionEnergy = this.computeEnergy(now, nose, lWrist, rWrist);
    const { velocityZ, velocityX } = this.estimateVelocity(now, hipMid);

    return {
      headTiltDeg,
      headTurnDeg,
      torsoLeanDeg,
      motionEnergy,
      visibilityOk,
      velocityZ,
      velocityX
    };
  }

  private computeEnergy(now: number, head: Point, lw: Point, rw: Point): number {
    const prevAt = this.prev.at;
    if (prevAt === null) {
      this.prev = { head, lw, rw, at: now };
      return 0;
    }
    const dt = Math.max(1, now - prevAt);
    const headV = velocity(head, this.prev.head, dt);
    const lwV = velocity(lw, this.prev.lw, dt);
    const rwV = velocity(rw, this.prev.rw, dt);
    this.prev = { head, lw, rw, at: now };
    // Normalize a bit: typical small motions ~0.01, fast ~0.1; scale accordingly.
    const energy = (headV + lwV + rwV) / 3;
    return Math.max(0, Math.min(1, energy * 10)); // heuristic scaling
  }

  private estimateVelocity(now: number, hip: Point): { velocityZ: number; velocityX: number } {
    const prevAt = this.prevHip.at;
    if (!hip.valid || prevAt === null) {
      this.prevHip = { x: hip.x, z: hip.z, at: now };
      return { velocityZ: 0, velocityX: 0 };
    }
    const dt = Math.max(1, now - prevAt);
    const vx = (hip.x - this.prevHip.x) / dt;
    const vz = (hip.z - this.prevHip.z) / dt;
    this.prevHip = { x: hip.x, z: hip.z, at: now };
    // Normalize: typical idle drift ~0.001; scale to -1..1
    const scale = 120; // heuristic
    return {
      velocityZ: Math.max(-1, Math.min(1, vz * scale)),
      velocityX: Math.max(-1, Math.min(1, vx * scale))
    };
  }

  private worldPoint(index: number): Point {
    if (index < 0 || index >= POSE_COUNT) {
      return { x: 0, y: 0, z: 0, valid: false };
    }
    const { world } = this.buffers;
    const base = index * COMPONENTS_PER_LANDMARK;
    const x = world[base];
    const y = world[base + 1];
    const z = world[base + 2];
    const valid = !(x === -1 && y === -1 && z === -1);
    return { x: valid ? x : 0, y: valid ? y : 0, z: valid ? z : 0, valid };
  }
}

function midpoint(a: Point, b: Point): Point {
  const valid = a.valid && b.valid;
  return {
    x: valid ? (a.x + b.x) / 2 : 0,
    y: valid ? (a.y + b.y) / 2 : 0,
    z: valid ? (a.z + b.z) / 2 : 0,
    valid
  };
}

function velocity(curr: Point, prev: Point, dtMs: number): number {
  if (!curr.valid || !prev.valid) return 0;
  const dx = curr.x - prev.x;
  const dy = curr.y - prev.y;
  const dz = curr.z - prev.z;
  return Math.hypot(dx, dy, dz) / dtMs;
}

function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}
