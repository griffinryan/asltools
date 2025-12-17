import type { Object3D, Quaternion, Vector3 } from 'three';
import { Euler, Quaternion as Q, Vector3 as V3 } from 'three';
import { idleRelaxed } from './clips/idle-relaxed';
import { captureBindPose, captureBindPoseFromBones, applyOffset, type BindPose } from './bind-pose';
import { mapRig, mapRigFromBones, rigMask, type PoseClip, type PoseTrack, type RigMap } from './rig';
import { clampScalar, updateSpringVec } from './physics';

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
  private comSpring = { pos: new V3(), vel: new V3(), k: 45, d: 12 };
  private leftArm = { angle: new V3(), velocity: new V3(), rest: new V3(-1.55, 0.1, 0.14) };
  private rightArm = { angle: new V3(), velocity: new V3(), rest: new V3(-1.55, -0.1, -0.14) };
  private lowerArmRest = { pitch: 0.32, yaw: 0, roll: 0 };
  private handRest = { pitch: 0.08, yaw: 0, roll: 0.1 };
  private footBaseYaw = 0.12;
  private noisePhase = Math.random() * Math.PI * 2;

  bindRig(model: Object3D): void {
    this.rig = mapRig(model);
    this.bindPose = captureBindPose(model);
    this.upperMask = rigMask(this.rig, 'upper');
    this.lowerMask = rigMask(this.rig, 'lower');
    this.comSpring.pos.set(0, 0, 0);
    this.comSpring.vel.set(0, 0, 0);
    this.leftArm.angle.copy(this.leftArm.rest);
    this.leftArm.velocity.set(0, 0, 0);
    this.rightArm.angle.copy(this.rightArm.rest);
    this.rightArm.velocity.set(0, 0, 0);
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
    this.comSpring.pos.set(0, 0, 0);
    this.comSpring.vel.set(0, 0, 0);
    this.leftArm.angle.copy(this.leftArm.rest);
    this.leftArm.velocity.set(0, 0, 0);
    this.rightArm.angle.copy(this.rightArm.rest);
    this.rightArm.velocity.set(0, 0, 0);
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
    const breath = Math.sin(time * Math.PI * 2 * breathFrequency) * breathScale;
    const bobTarget = Math.sin(time * Math.PI * 2 * bobFrequency) * bobAmplitude;
    const swayTarget = Math.sin(time * Math.PI * 2 * swayFrequency) * swayAmplitude;
    const foreAftTarget =
      Math.sin(time * Math.PI * 2 * (swayFrequency * 0.6) + Math.PI * 0.35) * (swayAmplitude * 0.35);
    const lowFreqNoise =
      Math.sin(time * 0.7 + this.noisePhase) * 0.004 + Math.sin(time * 1.13 + this.noisePhase * 1.3) * 0.003;
    const comTarget = new V3(swayTarget + lowFreqNoise * 0.4, bobTarget, foreAftTarget + lowFreqNoise * 0.3);
    updateSpringVec(this.comSpring, comTarget, delta);

    const com = this.comSpring.pos;
    const comVel = this.comSpring.vel;
    const swayNorm = clampScalar(swayAmplitude > 0 ? com.x / swayAmplitude : 0, -1, 1);

    if (this.rig.hips) {
      const roll = -com.x * 0.6;
      const yaw = lowFreqNoise * 0.6;
      applyOffset(this.rig.hips, this.bindPose, quatFromEuler(0, yaw, roll), com);
      touched = true;
    }
    if (this.rig.chest) {
      const scale = 1 + breath;
      const tilt = com.x * 0.25 + lowFreqNoise * 0.2;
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
      const nod = breath * 1.2 + Math.sin(time * 0.6) * 0.05;
      const tilt = -com.x * 0.35 + lowFreqNoise * 0.35;
      applyOffset(this.rig.head, this.bindPose, quatFromEuler(nod, lowFreqNoise * 0.25, tilt));
      touched = true;
    }

    const kneeBend = -Math.abs(swayNorm) * 0.25;
    if (this.rig.leftUpperLeg) {
      applyOffset(this.rig.leftUpperLeg, this.bindPose, quatFromEuler(kneeBend, 0, 0));
      touched = true;
    }
    if (this.rig.rightUpperLeg) {
      applyOffset(this.rig.rightUpperLeg, this.bindPose, quatFromEuler(kneeBend, 0, 0));
      touched = true;
    }

    touched = this.applyFeet(com, time) || touched;
    touched = this.applyArms(com, comVel, lowFreqNoise, delta) || touched;
    return touched;
  }

  private applyFeet(com: Vector3, time: number): boolean {
    if (!this.bindPose) return false;
    const leftFoot = this.rig.leftFoot;
    const rightFoot = this.rig.rightFoot;
    if (!leftFoot && !rightFoot) return false;
    const swayNorm = clampScalar(this.idle.swayAmplitude > 0 ? com.x / this.idle.swayAmplitude : 0, -1, 1);
    const noise = Math.sin(time * 1.7 + this.noisePhase) * 0.01;
    const baseYawL = this.footBaseYaw;
    const baseYawR = -this.footBaseYaw;
    const rollAmp = 0.08;
    const pitchAmp = 0.05;
    const leftRoll = clampScalar(-swayNorm * rollAmp + noise, -0.14, 0.14);
    const rightRoll = clampScalar(swayNorm * rollAmp - noise * 0.8, -0.14, 0.14);
    const leftPitch = clampScalar(-com.z * 0.5 + Math.sin(time * 2.2) * pitchAmp * 0.2, -0.12, 0.12);
    const rightPitch = clampScalar(-com.z * 0.5 + Math.sin(time * 1.9 + 1) * pitchAmp * 0.2, -0.12, 0.12);
    if (leftFoot) {
      applyOffset(leftFoot, this.bindPose, quatFromEuler(leftPitch, baseYawL, leftRoll));
    }
    if (rightFoot) {
      applyOffset(rightFoot, this.bindPose, quatFromEuler(rightPitch, baseYawR, rightRoll));
    }
    return true;
  }

  private applyArms(com: Vector3, comVel: Vector3, lowFreqNoise: number, delta: number): boolean {
    if (!this.bindPose) return false;
    let touched = false;

    const leftDrive = new V3(-comVel.x * 0.6 + lowFreqNoise * 0.3, comVel.z * 0.25, -comVel.x * 0.4);
    const rightDrive = new V3(comVel.x * 0.6 + lowFreqNoise * 0.3, comVel.z * 0.25, comVel.x * 0.4);
    const lQuat = this.updateArmPendulum(this.leftArm, leftDrive, delta);
    const rQuat = this.updateArmPendulum(this.rightArm, rightDrive, delta);

    if (this.rig.leftUpperArm) {
      applyOffset(this.rig.leftUpperArm, this.bindPose, lQuat);
      touched = true;
    }
    if (this.rig.rightUpperArm) {
      applyOffset(this.rig.rightUpperArm, this.bindPose, rQuat);
      touched = true;
    }

    const leftLower = this.sampleLowerArm(this.leftArm.angle);
    const rightLower = this.sampleLowerArm(this.rightArm.angle);
    if (this.rig.leftLowerArm) {
      applyOffset(this.rig.leftLowerArm, this.bindPose, leftLower);
      touched = true;
    }
    if (this.rig.rightLowerArm) {
      applyOffset(this.rig.rightLowerArm, this.bindPose, rightLower);
      touched = true;
    }

    const leftHand = this.sampleHand(this.leftArm.velocity, true);
    const rightHand = this.sampleHand(this.rightArm.velocity, false);
    if (this.rig.leftHand) {
      applyOffset(this.rig.leftHand, this.bindPose, leftHand);
      touched = true;
    }
    if (this.rig.rightHand) {
      applyOffset(this.rig.rightHand, this.bindPose, rightHand);
      touched = true;
    }
    return touched;
  }

  private updateArmPendulum(
    arm: { angle: Vector3; velocity: Vector3; rest: Vector3 },
    drive: Vector3,
    delta: number
  ): Quaternion {
    const k = 22;
    const damping = 6;
    const gravityBias = new V3(-0.9, 0, 0);
    const toRest = new V3().subVectors(arm.rest, arm.angle).multiplyScalar(k);
    const dampingForce = new V3().copy(arm.velocity).multiplyScalar(damping);
    const torque = new V3().addVectors(toRest, drive).add(gravityBias).sub(dampingForce);
    arm.velocity.addScaledVector(torque, delta);
    arm.angle.addScaledVector(arm.velocity, delta);
    arm.angle.x = clampScalar(arm.angle.x, -1.85, -1.1);
    arm.angle.y = clampScalar(arm.angle.y, -0.35, 0.35);
    arm.angle.z = clampScalar(arm.angle.z, -0.35, 0.35);
    return quatFromEuler(arm.angle.x, arm.angle.y, arm.angle.z);
  }

  private sampleLowerArm(upperAngles: Vector3): Quaternion {
    const follow = clampScalar((-upperAngles.x - 1.5) * 0.35, -0.15, 0.25);
    const pitch = this.lowerArmRest.pitch + follow;
    const yaw = this.lowerArmRest.yaw;
    const roll = this.lowerArmRest.roll + clampScalar(upperAngles.z * 0.2, -0.1, 0.1);
    return quatFromEuler(pitch, yaw, roll);
  }

  private sampleHand(upperVelocity: Vector3, left: boolean): Quaternion {
    const rollFollow = clampScalar(upperVelocity.x * 0.3, -0.12, 0.12);
    const yaw = this.handRest.yaw + (left ? 0.02 : -0.02);
    const roll = this.handRest.roll * (left ? -1 : 1) + rollFollow;
    return quatFromEuler(this.handRest.pitch, yaw, roll);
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
