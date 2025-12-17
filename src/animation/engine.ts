import type { Object3D, Quaternion, Vector3 } from 'three';
import { Euler, Quaternion as Q, Vector3 as V3 } from 'three';
import { idleRelaxed } from './clips/idle-relaxed';
import { captureBindPose, captureBindPoseFromBones, applyOffset, type BindPose } from './bind-pose';
import { mapRig, mapRigFromBones, rigMask, type PoseClip, type PoseTrack, type RigMap } from './rig';

export enum AvatarState {
  Idle = 'idle',
  Gesture = 'gesture',
  Emote = 'emote'
}

interface IdleConfig {
  bobAmplitude: number;
  bobFrequency: number;
  breathScale: number;
  breathFrequency: number;
  swayAmplitude: number;
  swayFrequency: number;
}

const DEFAULT_IDLE: IdleConfig = {
  bobAmplitude: 0.01,
  bobFrequency: 0.5,
  breathScale: 0.008,
  breathFrequency: 0.35,
  swayAmplitude: 0.04,
  swayFrequency: 0.2
};

export class AnimationEngine {
  private state: AvatarState = AvatarState.Idle;
  private rig: RigMap = {};
  private idle: IdleConfig = { ...DEFAULT_IDLE };
  private upperMask = new Set<Object3D>();
  private lowerMask = new Set<Object3D>();
  private clip: PoseClip = idleRelaxed;
  private clipTime = 0;
  private bindPose: BindPose | null = null;
  private hipOffsetY = 0;
  private hipSpringVel = 0;
  private noisePhase = Math.random() * Math.PI * 2;

  bindRig(model: Object3D): void {
    this.rig = mapRig(model);
    this.bindPose = captureBindPose(model);
    this.upperMask = rigMask(this.rig, 'upper');
    this.lowerMask = rigMask(this.rig, 'lower');
    this.hipOffsetY = 0;
    this.hipSpringVel = 0;
    const missing = Object.keys(this.rig).length < 6;
    if (missing) {
      const needed = ['hips', 'spine', 'chest', 'leftUpperArm', 'rightUpperArm', 'head'];
      const absent = needed.filter((k) => !(this.rig as any)[k]);
      if (absent.length) {
        console.warn('Rig mapping missing bones', absent);
      }
    }
    console.info(
      'Rig mapped',
      Object.entries(this.rig)
        .map(([k, v]) => `${k}:${v?.name ?? 'none'}`)
        .join(', ')
    );
  }

  bindRigFromBones(bones: Object3D[]): void {
    this.rig = mapRigFromBones(bones);
    this.bindPose = captureBindPoseFromBones(bones);
    this.upperMask = rigMask(this.rig, 'upper');
    this.lowerMask = rigMask(this.rig, 'lower');
    this.hipOffsetY = 0;
    this.hipSpringVel = 0;
    console.info(
      'Rig mapped (bones)',
      Object.entries(this.rig)
        .map(([k, v]) => `${k}:${v?.name ?? 'none'}`)
        .join(', ')
    );
  }

  setState(next: AvatarState): void {
    this.state = next;
  }

  update(delta: number, elapsed: number): boolean {
    let touched = false;
    if (this.state === AvatarState.Idle) {
      touched = this.applyIdle(elapsed, delta);
      touched = this.applyClip(delta) || touched;
    }
    return touched;
  }

  private applyIdle(time: number, delta: number): boolean {
    if (!this.bindPose) return false;
    let touched = false;
    const { bobAmplitude, bobFrequency, breathScale, breathFrequency, swayAmplitude, swayFrequency } = this.idle;
    const bob = Math.sin(time * Math.PI * 2 * bobFrequency) * bobAmplitude;
    const sway = Math.sin(time * Math.PI * 2 * swayFrequency) * swayAmplitude;
    const foreAft = Math.sin(time * Math.PI * 2 * (swayFrequency * 0.5) + Math.PI / 3) * (swayAmplitude * 0.35);
    const lowFreqNoise =
      Math.sin(time * 0.7 + this.noisePhase) * 0.004 + Math.sin(time * 1.13 + this.noisePhase * 1.3) * 0.003;

    const targetHipY = bob;
    const k = 55;
    const damping = 10;
    const accel = k * (targetHipY - this.hipOffsetY) - damping * this.hipSpringVel;
    this.hipSpringVel += accel * delta;
    this.hipOffsetY += this.hipSpringVel * delta;

    if (this.rig.hips) {
      const roll = -sway * 0.4;
      const yaw = lowFreqNoise * 0.6;
      applyOffset(this.rig.hips, this.bindPose, quatFromEuler(0, yaw, roll), new V3(sway, this.hipOffsetY, foreAft));
      touched = true;
    }
    if (this.rig.chest) {
      const breath = Math.sin(time * Math.PI * 2 * breathFrequency) * breathScale;
      const scale = 1 + breath;
      const tilt = sway * 0.15 + lowFreqNoise * 0.2;
      applyOffset(
        this.rig.chest,
        this.bindPose,
        quatFromEuler(breath * 0.4 - 0.05, lowFreqNoise * 0.5, -tilt),
        undefined,
        new V3(scale, scale, scale)
      );
      touched = true;
    }
    if (this.rig.head) {
      const nod = Math.sin(time * 0.6) * 0.08 + Math.sin(time * 0.18) * 0.05;
      const tilt = -sway * 0.3 + lowFreqNoise * 0.4;
      applyOffset(this.rig.head, this.bindPose, quatFromEuler(nod, lowFreqNoise * 0.25, tilt));
      touched = true;
    }
    if (this.rig.leftUpperLeg) {
      const bend = -Math.abs(sway) * 0.25;
      applyOffset(this.rig.leftUpperLeg, this.bindPose, quatFromEuler(bend, 0, 0));
      touched = true;
    }
    if (this.rig.rightUpperLeg) {
      const bend = -Math.abs(sway) * 0.25;
      applyOffset(this.rig.rightUpperLeg, this.bindPose, quatFromEuler(bend, 0, 0));
      touched = true;
    }
    return touched;
  }

  private applyClip(delta: number): boolean {
    if (!this.clip.tracks.length || !this.bindPose) return false;
    this.clipTime = (this.clipTime + delta) % this.clip.duration;
    let touched = false;
    for (const track of this.clip.tracks) {
      const bone = this.rig[track.bone];
      if (!bone) continue;
      const sample = sampleTrack(track, this.clipTime, this.clip.loop);
      if (sample.rotation || sample.position || sample.scale) {
        applyOffset(bone, this.bindPose, sample.rotation, sample.position, sample.scale);
        touched = true;
      }
    }
    return touched;
  }
}

function sampleTrack(track: PoseTrack, time: number, loop: boolean): {
  rotation?: Quaternion;
  position?: Vector3;
  scale?: Vector3;
} {
  const keys = track.keys;
  if (keys.length === 0) return {};
  const duration = keys[keys.length - 1].time;
  let t = time;
  if (loop && duration > 0) {
    t = time % duration;
  }
  let a = keys[0];
  let b = keys[keys.length - 1];
  for (let i = 0; i < keys.length - 1; i++) {
    if (t >= keys[i].time && t <= keys[i + 1].time) {
      a = keys[i];
      b = keys[i + 1];
      break;
    }
  }
  const span = b.time - a.time || 1;
  const alpha = Math.min(1, Math.max(0, (t - a.time) / span));

  const rot = a.rotation && b.rotation ? slerp(a.rotation, b.rotation, alpha) : a.rotation || b.rotation;
  const pos = a.position && b.position ? lerpVec(a.position, b.position, alpha) : a.position || b.position;
  const scl = a.scale && b.scale ? lerpVec(a.scale, b.scale, alpha) : a.scale || b.scale;
  return { rotation: rot, position: pos, scale: scl };
}

function slerp(a: Quaternion, b: Quaternion, t: number): Quaternion {
  const q = new Q().copy(a);
  q.slerp(b, t);
  return q;
}

function lerpVec(a: Vector3, b: Vector3, t: number): Vector3 {
  const v = new V3().copy(a);
  v.lerp(b, t);
  return v;
}

function quatFromEuler(x: number, y: number, z: number): Quaternion {
  const q = new Q();
  q.setFromEuler(new Euler(x, y, z));
  return q;
}
