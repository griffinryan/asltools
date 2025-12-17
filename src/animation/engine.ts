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
}

const DEFAULT_IDLE: IdleConfig = {
  bobAmplitude: 0.01,
  bobFrequency: 0.5,
  breathScale: 0.008,
  breathFrequency: 0.35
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

  bindRig(model: Object3D): void {
    this.rig = mapRig(model);
    this.bindPose = captureBindPose(model);
    this.upperMask = rigMask(this.rig, 'upper');
    this.lowerMask = rigMask(this.rig, 'lower');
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
      touched = this.applyIdle(elapsed);
      touched = this.applyClip(delta) || touched;
    }
    return touched;
  }

  private applyIdle(time: number): boolean {
    if (!this.bindPose) return false;
    let touched = false;
    const { bobAmplitude, bobFrequency, breathScale, breathFrequency } = this.idle;
    const bob = Math.sin(time * Math.PI * 2 * bobFrequency) * bobAmplitude;
    if (this.rig.hips) {
      applyOffset(this.rig.hips, this.bindPose, undefined, new V3(0, bob, 0));
      touched = true;
    }
    if (this.rig.chest) {
      const scale = 1 + Math.sin(time * Math.PI * 2 * breathFrequency) * breathScale;
      applyOffset(this.rig.chest, this.bindPose, undefined, undefined, new V3(scale, scale, scale));
      touched = true;
    }
    if (this.rig.head) {
      const nod = Math.sin(time * 0.6) * 0.02;
      applyOffset(this.rig.head, this.bindPose, quatFromEuler(nod, 0, 0));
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
