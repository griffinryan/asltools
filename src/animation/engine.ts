import type { Object3D, Quaternion, Vector3 } from 'three';
import { Euler, Quaternion as Q, Vector3 as V3 } from 'three';
import { idleRelaxed } from './clips/idle-relaxed';
import { captureBindPose, captureBindPoseFromBones, applyOffset, type BindPose } from './bind-pose';
import { mapRig, mapRigFromBones, rigMask, type PoseClip, type PoseTrack, type RigMap } from './rig';
import { clampScalar, updateSpringVec } from './physics';

export enum AvatarState {
  Idle = 'idle',
  Locomotion = 'locomotion',
  Emote = 'emote'
}

export type FacialChannel =
  | 'browDown'
  | 'browUp'
  | 'mouthSmile'
  | 'mouthFrown'
  | 'mouthPucker'
  | 'jawOpen'
  | 'squint';

export type AnimatorInputs = {
  headYaw?: number;
  headPitch?: number;
  gazeYaw?: number;
  gazePitch?: number;
  headGestureYaw?: number;
  headGesturePitch?: number;
  torsoLean?: number;
  motionEnergy?: number;
  postureOpenness?: number;
  gestureBeat?: number;
  visibilityOk?: boolean;
  velocityZ?: number;
  triggerTwirl?: boolean;
  triggerHipPop?: boolean;
  triggerWave?: boolean;
  triggerShrug?: boolean;
  triggerPoint?: boolean;
  triggerOpenHands?: boolean;
  facial?: Partial<Record<FacialChannel, number>>;
  speechLevel?: number;
};

type Transition = {
  from: AvatarState;
  to: AvatarState;
  t: number;
  duration: number;
};

interface IdleConfig {
  bobAmplitude: number;
  bobFrequency: number;
  breathScale: number;
  breathFrequency: number;
  swayAmplitude: number;
  swayFrequency: number;
}

type LegMetrics = {
  left: { upper: number; lower: number };
  right: { upper: number; lower: number };
  footSpan: number;
};

type ArmMetrics = {
  left: { upper: number; lower: number };
  right: { upper: number; lower: number };
};

const DEFAULT_IDLE: IdleConfig = {
  bobAmplitude: 0.01,
  bobFrequency: 0.5,
  breathScale: 0.008,
  breathFrequency: 0.35,
  swayAmplitude: 0.04,
  swayFrequency: 0.2
};
const MAX_EYE_YAW = 0.35;
const MAX_EYE_PITCH = 0.3;
const BLINK_CLOSE_DURATION = 0.09;
const BLINK_CLOSED_HOLD = 0.045;
const BLINK_OPEN_DURATION = 0.12;
const BLINK_MIN_INTERVAL = 2.2;
const BLINK_JITTER_RANGE = 3.6;

export class AnimationEngine {
  private state: AvatarState = AvatarState.Idle;
  private transition: Transition | null = null;
  private rig: RigMap = {};
  private idle: IdleConfig = { ...DEFAULT_IDLE };
  private upperMask = new Set<Object3D>();
  private lowerMask = new Set<Object3D>();
  private clip: PoseClip = idleRelaxed;
  private clipTime = 0;
  private bindPose: BindPose | null = null;
  private basePose: BindPose | null = null;
  private useClipBase = false;
  private rigNodes: Object3D[] = [];
  private eyeMorphs: EyeMorphs | null = null;
  private facialMorphs: FacialMorphs | null = null;
  private blink = {
    phase: 'open' as 'open' | 'closing' | 'closed' | 'opening',
    t: 0,
    nextAt: 2.2 + Math.random() * 2.5,
    value: 0
  };
  private facialCurrent: Partial<Record<FacialChannel, number>> = {};
  private comSpring = { pos: new V3(), vel: new V3(), k: 62, d: 14 };
  private pelvisSpring = { pos: new V3(), vel: new V3(), k: 52, d: 12 };
  private leftArm = { angle: new V3(), velocity: new V3(), rest: new V3(-1.55, 0.1, 0.14) };
  private rightArm = { angle: new V3(), velocity: new V3(), rest: new V3(-1.55, -0.1, -0.14) };
  private lowerArmRest = { pitch: 0.32, yaw: 0, roll: 0 };
  private handRest = { pitch: 0.08, yaw: 0, roll: 0.1 };
  private footBaseYaw = 0.12;
  private noisePhase = Math.random() * Math.PI * 2;
  private inputs: AnimatorInputs = {};
  private gaitPhase = 0;
  private twirl = { active: false, t: 0, duration: 1.4 };
  private hipPop = { active: false, t: 0, duration: 1.1 };
  private wave = { active: false, t: 0, duration: 1.6 };
  private shrug = { active: false, t: 0, duration: 1.0 };
  private point = { active: false, t: 0, duration: 0.9 };
  private openHands = { active: false, t: 0, duration: 1.2 };
  private legMetrics: LegMetrics = {
    left: { upper: 0.45, lower: 0.45 },
    right: { upper: 0.45, lower: 0.45 },
    footSpan: 0.16
  };
  private supportFoot: 'left' | 'right' = 'left';
  private feet = {
    left: { target: new V3(), state: 'plant' as 'plant' | 'swing', t: 0 },
    right: { target: new V3(), state: 'plant' as 'plant' | 'swing', t: 0 }
  };
  private armMetrics: ArmMetrics = {
    left: { upper: 0.35, lower: 0.32 },
    right: { upper: 0.35, lower: 0.32 }
  };
  private armTargets = {
    left: new V3(-0.06, 0.08, -0.12),
    right: new V3(0.06, 0.08, -0.12)
  };

  bindRig(model: Object3D): void {
    this.rig = mapRig(model);
    this.bindPose = captureBindPose(model);
    this.rigNodes = collectRigNodes(this.rig);
    this.basePose = captureBindPoseFromBones(this.rigNodes);
    this.upperMask = rigMask(this.rig, 'upper');
    this.lowerMask = rigMask(this.rig, 'lower');
    this.comSpring.pos.set(0, 0, 0);
    this.comSpring.vel.set(0, 0, 0);
    this.pelvisSpring.pos.set(0, 0, 0);
    this.pelvisSpring.vel.set(0, 0, 0);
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
    this.logRigInfo();
  }

  bindRigFromBones(bones: Object3D[]): void {
    this.rig = mapRigFromBones(bones);
    this.bindPose = captureBindPoseFromBones(bones);
    this.rigNodes = collectRigNodes(this.rig);
    this.basePose = captureBindPoseFromBones(this.rigNodes);
    this.upperMask = rigMask(this.rig, 'upper');
    this.lowerMask = rigMask(this.rig, 'lower');
    this.comSpring.pos.set(0, 0, 0);
    this.comSpring.vel.set(0, 0, 0);
    this.pelvisSpring.pos.set(0, 0, 0);
    this.pelvisSpring.vel.set(0, 0, 0);
    this.leftArm.angle.copy(this.leftArm.rest);
    this.leftArm.velocity.set(0, 0, 0);
    this.rightArm.angle.copy(this.rightArm.rest);
    this.rightArm.velocity.set(0, 0, 0);
    this.legMetrics = this.computeLegMetrics();
    this.armMetrics = this.computeArmMetrics();
    this.armTargets = this.computeArmTargets();
    this.supportFoot = 'left';
    this.initializeFeetTargets();
    this.logRigInfo();
  }

  bindMorphTargets(root: Object3D): void {
    this.eyeMorphs = findEyeMorphTargets(root);
    this.facialMorphs = findFacialMorphTargets(root);
  }

  enableClipBase(enable: boolean): void {
    this.useClipBase = enable;
  }

  usesClipBase(): boolean {
    return this.useClipBase;
  }

  syncBasePose(): void {
    if (!this.useClipBase || !this.basePose) return;
    this.rigNodes.forEach((node) => {
      this.basePose?.set(node, {
        rotation: new Q().copy(node.quaternion),
        position: new V3().copy(node.position),
        scale: new V3().copy(node.scale)
      });
    });
  }

  setState(next: AvatarState, duration = 0.18): void {
    if (next === this.state) return;
    this.transition = { from: this.state, to: next, t: 0, duration };
  }

  setInputs(inputs: AnimatorInputs): void {
    this.inputs = { ...inputs };
    if (inputs.triggerTwirl) {
      this.twirl = { active: true, t: 0, duration: 1.4 };
      this.setState(AvatarState.Emote, 0.2);
      this.forceBlink();
    }
    if (inputs.triggerHipPop) {
      this.hipPop = { active: true, t: 0, duration: 1.1 };
      this.setState(AvatarState.Emote, 0.2);
      this.forceBlink();
    }
    if (inputs.triggerWave && !this.wave.active) {
      this.wave = { active: true, t: 0, duration: 1.6 };
      this.setState(AvatarState.Emote, 0.15);
    }
    if (inputs.triggerShrug && !this.shrug.active) {
      this.shrug = { active: true, t: 0, duration: 1.0 };
      this.setState(AvatarState.Emote, 0.15);
      this.forceBlink();
    }
    if (inputs.triggerPoint && !this.point.active) {
      this.point = { active: true, t: 0, duration: 0.9 };
      this.setState(AvatarState.Emote, 0.15);
    }
    if (inputs.triggerOpenHands && !this.openHands.active) {
      this.openHands = { active: true, t: 0, duration: 1.2 };
      this.setState(AvatarState.Emote, 0.15);
    }
    if (typeof inputs.velocityZ === 'number') {
      const speed = Math.abs(inputs.velocityZ);
      if (speed > 0.05) {
        this.setState(AvatarState.Locomotion, 0.2);
      } else if (!this.transition) {
        this.setState(AvatarState.Idle, 0.2);
      }
    }
  }

  update(delta: number, elapsed: number): boolean {
    let touched = false;
    if (this.transition) {
      this.transition.t += delta;
      if (this.transition.t >= this.transition.duration) {
        this.state = this.transition.to;
        this.transition = null;
      }
    }

    const blend =
      (this as any).stateBlend ??
      ({
        idle: this.state === AvatarState.Idle ? 1 : 0,
        loco: this.state === AvatarState.Locomotion ? 1 : 0,
        emote: this.state === AvatarState.Emote ? 1 : 0
      } as { idle: number; loco: number; emote: number });

    if (this.transition) {
      const alpha = clampScalar(this.transition.t / this.transition.duration, 0, 1);
      const smooth = alpha * alpha * (3 - 2 * alpha);
      const from = this.transition.from;
      const to = this.transition.to;
      blend.idle = from === AvatarState.Idle ? 1 - smooth : to === AvatarState.Idle ? smooth : 0;
      blend.loco = from === AvatarState.Locomotion ? 1 - smooth : to === AvatarState.Locomotion ? smooth : 0;
      blend.emote = from === AvatarState.Emote ? 1 - smooth : to === AvatarState.Emote ? smooth : 0;
      (this as any).stateBlend = blend;
    } else {
      blend.idle = this.state === AvatarState.Idle ? 1 : 0;
      blend.loco = this.state === AvatarState.Locomotion ? 1 : 0;
      blend.emote = this.state === AvatarState.Emote ? 1 : 0;
      (this as any).stateBlend = blend;
    }

    const hasEmote =
      this.twirl.active ||
      this.hipPop.active ||
      this.wave.active ||
      this.shrug.active ||
      this.point.active ||
      this.openHands.active;

    if (blend.idle > 0) {
      touched = this.applyIdle(elapsed, delta, blend.idle) || touched;
      touched = this.applyClip(delta) || touched;
    }
    if (blend.loco > 0) {
      touched = this.applyLocomotion(elapsed, delta, blend.loco) || touched;
    }
    if (blend.emote > 0 && hasEmote) {
      touched = this.applyEmote(elapsed, delta, blend.emote) || touched;
    }
    touched = this.applyEyeGaze() || touched;
    touched = this.applyBlink(delta) || touched;
    touched = this.applyFacialExpression(delta) || touched;
    return touched;
  }

  private applyIdle(time: number, delta: number, weight: number): boolean {
    if (!this.bindPose) return false;
    let touched = false;
    const pose = this.getPoseMap();
    const { bobAmplitude, bobFrequency, breathScale, breathFrequency, swayAmplitude, swayFrequency } = this.idle;
    const activity = clampScalar(this.inputs.motionEnergy ?? 0, 0, 1);
    const breath = Math.sin(time * Math.PI * 2 * breathFrequency) * breathScale * (0.6 + 0.8 * activity);
    const bobTarget = Math.sin(time * Math.PI * 2 * bobFrequency) * bobAmplitude * (0.7 + 0.8 * activity);
    const swayTarget = Math.sin(time * Math.PI * 2 * swayFrequency) * swayAmplitude * (0.8 + 0.6 * activity);
    const foreAftTarget =
      Math.sin(time * Math.PI * 2 * (swayFrequency * 0.6) + Math.PI * 0.35) * (swayAmplitude * 0.35);
    const lowFreqNoise =
      Math.sin(time * 0.7 + this.noisePhase) * 0.003 + Math.sin(time * 1.13 + this.noisePhase * 1.3) * 0.002;
    const comTarget = new V3(swayTarget + lowFreqNoise * 0.4, bobTarget, foreAftTarget + lowFreqNoise * 0.3);
    updateSpringVec(this.comSpring, comTarget, delta);
    // Keep COM within support polygon defined by feet span
    const span = this.legMetrics.footSpan || 0.18;
    const clampedX = clampScalar(comTarget.x, -span * 0.5, span * 0.5);
    const pelvisTarget = new V3(clampedX, comTarget.y * 0.4, comTarget.z * 0.6);
    updateSpringVec(this.pelvisSpring, pelvisTarget, delta);

    const com = this.comSpring.pos;
    const comVel = this.comSpring.vel;
    const swayNorm = clampScalar(swayAmplitude > 0 ? com.x / swayAmplitude : 0, -1, 1);
    const headYaw = this.inputs.headYaw ?? 0;
    const headPitch = this.inputs.headPitch ?? 0;
    const gazeYaw = this.inputs.gazeYaw ?? 0;
    const gazePitch = this.inputs.gazePitch ?? 0;
    const headGestureYaw = this.inputs.headGestureYaw ?? 0;
    const headGesturePitch = this.inputs.headGesturePitch ?? 0;
    const torsoLean = this.inputs.torsoLean ?? 0;

    if (this.rig.hips) {
      const roll = -com.x * 0.6 * weight;
      const yaw = lowFreqNoise * 0.6 * weight;
      const pelvisOffset = new V3().copy(this.pelvisSpring.pos).multiplyScalar(weight);
      applyOffset(this.rig.hips, pose, quatFromEuler(0, yaw, roll), pelvisOffset);
      touched = true;
    }
    if (this.rig.chest) {
      const scale = 1 + breath;
      const tilt = com.x * 0.25 + lowFreqNoise * 0.2 + torsoLean * 0.3 * weight;
      const chestPitch = breath * 0.4 - 0.05 + headPitch * 0.3 * weight;
      applyOffset(
        this.rig.chest,
        pose,
        quatFromEuler(chestPitch, lowFreqNoise * 0.5 + headYaw * 0.15 * weight, -tilt),
        undefined,
        new V3(scale, scale, scale)
      );
      touched = true;
    }
    if (this.rig.head) {
      const nod = breath * 1.2 + Math.sin(time * 0.6) * 0.05;
      const tilt = -com.x * 0.35 + lowFreqNoise * 0.35 + headYaw * 0.3 * weight;
      const pitch = nod + headPitch * 0.4 * weight + gazePitch + headGesturePitch;
      const yaw = lowFreqNoise * 0.25 + headYaw * 0.2 + gazeYaw + headGestureYaw;
      applyOffset(this.rig.head, pose, quatFromEuler(pitch, yaw, tilt));
      touched = true;
    }

    touched = this.applyFeet(com, time, comVel, weight) || touched;
    touched = this.applySpineAndClavicle(headYaw, headPitch, torsoLean, weight) || touched;
    touched = this.applyArms(com, comVel, lowFreqNoise, delta) || touched;
    return touched;
  }

  private applyFeet(com: Vector3, time: number, _comVel: Vector3, weight: number): boolean {
    if (!this.bindPose) return false;
    const pose = this.getPoseMap();
    const leftFoot = this.rig.leftFoot;
    const rightFoot = this.rig.rightFoot;
    if (!leftFoot && !rightFoot) return false;
    const span = this.legMetrics.footSpan || 0.18;
    const forwardBias = (this.inputs.velocityZ ?? 0) * 0.1;
    if (com.x + forwardBias > span * 0.15) this.supportFoot = 'right';
    else if (com.x + forwardBias < -span * 0.15) this.supportFoot = 'left';

    this.updateFootTargets(com, time);

    let touched = false;
    const hipHeight = (this.legMetrics.left.upper + this.legMetrics.left.lower) * 0.97;
    const hipsPos = new V3(0, hipHeight, 0).add(this.pelvisSpring.pos.clone().multiplyScalar(weight));
    if (leftFoot) {
      const solved = this.solveLegIK(
        hipsPos,
        this.feet.left.target,
        this.legMetrics.left.upper,
        this.legMetrics.left.lower,
        1
      );
      applyOffset(leftFoot, pose, solved.foot);
      if (this.rig.leftUpperLeg) applyOffset(this.rig.leftUpperLeg, pose, solved.upper);
      if (this.rig.leftLowerLeg) applyOffset(this.rig.leftLowerLeg, pose, solved.lower);
      touched = true;
    }
    if (rightFoot) {
      const solved = this.solveLegIK(
        hipsPos,
        this.feet.right.target,
        this.legMetrics.right.upper,
        this.legMetrics.right.lower,
        -1
      );
      applyOffset(rightFoot, pose, solved.foot);
      if (this.rig.rightUpperLeg) applyOffset(this.rig.rightUpperLeg, pose, solved.upper);
      if (this.rig.rightLowerLeg) applyOffset(this.rig.rightLowerLeg, pose, solved.lower);
      touched = true;
    }
    return touched;
  }

  private applyArms(com: Vector3, _comVel: Vector3, _lowFreqNoise: number, _delta: number): boolean {
    if (!this.bindPose) return false;
    const pose = this.getPoseMap();
    let touched = false;
    const swayX = clampScalar(com.x * 0.3, -0.1, 0.1);
    const fwd = clampScalar(com.z * 0.3, -0.1, 0.1);
    const openness = clampScalar(this.inputs.postureOpenness ?? 0.5, 0, 1);
    const openShift = (openness - 0.5) * 0.12;
    const beat = clampScalar(this.inputs.gestureBeat ?? 0, 0, 1);
    const beatLift = beat * 0.05;
    const beatFwd = beat * 0.03;

    const leftTarget = this.armTargets.left
      .clone()
      .add(new V3(swayX - 0.02 - openShift, beatLift, fwd * 0.4 + beatFwd - openShift * 0.2));
    const rightTarget = this.armTargets.right
      .clone()
      .add(new V3(swayX + 0.02 + openShift, beatLift, fwd * 0.4 + beatFwd - openShift * 0.2));

    const lSolve = this.solveArmIK(
      this.getBindPos(this.rig.leftUpperArm),
      leftTarget,
      this.armMetrics.left.upper,
      this.armMetrics.left.lower,
      1
    );
    const rSolve = this.solveArmIK(
      this.getBindPos(this.rig.rightUpperArm),
      rightTarget,
      this.armMetrics.right.upper,
      this.armMetrics.right.lower,
      -1
    );

    if (this.rig.leftUpperArm) {
      applyOffset(this.rig.leftUpperArm, pose, lSolve.upper);
      touched = true;
    }
    if (this.rig.rightUpperArm) {
      applyOffset(this.rig.rightUpperArm, pose, rSolve.upper);
      touched = true;
    }

    if (this.rig.leftLowerArm) {
      applyOffset(this.rig.leftLowerArm, pose, lSolve.lower);
      touched = true;
    }
    if (this.rig.rightLowerArm) {
      applyOffset(this.rig.rightLowerArm, pose, rSolve.lower);
      touched = true;
    }

    if (this.rig.leftHand) {
      applyOffset(this.rig.leftHand, pose, lSolve.hand);
      touched = true;
    }
    if (this.rig.rightHand) {
      applyOffset(this.rig.rightHand, pose, rSolve.hand);
      touched = true;
    }
    return touched;
  }

  private applySpineAndClavicle(headYaw: number, headPitch: number, torsoLean: number, weight: number): boolean {
    if (!this.bindPose) return false;
    const pose = this.getPoseMap();
    let touched = false;
    if (this.rig.spine) {
      const pitch = headPitch * 0.25 * weight + torsoLean * 0.5 * weight - 0.05;
      const yaw = headYaw * 0.12 * weight;
      const roll = -torsoLean * 0.3 * weight;
      applyOffset(this.rig.spine, pose, quatFromEuler(pitch, yaw, roll));
      touched = true;
    }
    // Clavicle lift/roll follows arm rest pose to connect shoulders
    const leftLift = clampScalar(-this.leftArm.rest.x - 1.2, 0, 0.4) * weight;
    const rightLift = clampScalar(-this.rightArm.rest.x - 1.2, 0, 0.4) * weight;
    if (this.rig.leftClavicle) {
      applyOffset(this.rig.leftClavicle, pose, quatFromEuler(leftLift * 0.6, 0, leftLift * 0.4));
      touched = true;
    }
    if (this.rig.rightClavicle) {
      applyOffset(this.rig.rightClavicle, pose, quatFromEuler(rightLift * 0.6, 0, -rightLift * 0.4));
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

  private applyLocomotion(_time: number, delta: number, weight: number): boolean {
    if (!this.bindPose) return false;
    const pose = this.getPoseMap();
    let touched = false;
    const dir = clampScalar(this.inputs.velocityZ ?? 0, -1, 1);
    const speed = Math.abs(dir);
    const stride = 0.9 * speed + 0.2;
    this.gaitPhase = (this.gaitPhase + delta * (1.6 + speed * 1.4)) % (Math.PI * 2);
    const phase = this.gaitPhase;
    const lift = Math.sin(phase) * 0.25 * stride;
    const oppose = (phase + Math.PI) % (Math.PI * 2);
    const lift2 = Math.sin(oppose) * 0.25 * stride;

    if (this.rig.hips) {
      const offset = new V3(0, lift * 0.05, dir * 0.02 * weight);
      applyOffset(this.rig.hips, pose, quatFromEuler(0, 0, 0), offset);
      touched = true;
    }
    if (this.rig.leftUpperLeg) {
      applyOffset(this.rig.leftUpperLeg, pose, quatFromEuler(lift, 0, 0));
      touched = true;
    }
    if (this.rig.rightUpperLeg) {
      applyOffset(this.rig.rightUpperLeg, pose, quatFromEuler(lift2, 0, 0));
      touched = true;
    }
    if (this.rig.leftLowerLeg) {
      applyOffset(this.rig.leftLowerLeg, pose, quatFromEuler(-Math.abs(lift) * 0.8 - 0.2, 0, 0));
      touched = true;
    }
    if (this.rig.rightLowerLeg) {
      applyOffset(this.rig.rightLowerLeg, pose, quatFromEuler(-Math.abs(lift2) * 0.8 - 0.2, 0, 0));
      touched = true;
    }
    if (this.rig.leftFoot) {
      applyOffset(this.rig.leftFoot, pose, quatFromEuler(-lift * 0.4, this.footBaseYaw, 0));
      touched = true;
    }
    if (this.rig.rightFoot) {
      applyOffset(this.rig.rightFoot, pose, quatFromEuler(-lift2 * 0.4, -this.footBaseYaw, 0));
      touched = true;
    }
    const armSwing = Math.sin(phase + Math.PI) * 0.25 * dir;
    const armSwingOpp = Math.sin(phase) * 0.25 * dir;
    if (this.rig.leftUpperArm) {
      applyOffset(this.rig.leftUpperArm, pose, quatFromEuler(-0.3 + armSwing, 0, 0));
      touched = true;
    }
    if (this.rig.rightUpperArm) {
      applyOffset(this.rig.rightUpperArm, pose, quatFromEuler(-0.3 + armSwingOpp, 0, 0));
      touched = true;
    }
    return touched;
  }

  private applyEmote(_time: number, delta: number, weight: number): boolean {
    if (!this.bindPose) return false;
    const pose = this.getPoseMap();
    let touched = false;
    if (this.twirl.active) {
      this.twirl.t += delta;
      const alpha = clampScalar(this.twirl.t / this.twirl.duration, 0, 1);
      const spin = Math.sin(alpha * Math.PI) * Math.PI * 2 * weight;
      if (this.rig.hips) {
        applyOffset(this.rig.hips, pose, quatFromEuler(0, spin, 0));
        touched = true;
      }
      if (alpha >= 1) {
        this.twirl.active = false;
        this.setState(AvatarState.Idle, 0.18);
      }
    }
    if (this.hipPop.active) {
      this.hipPop.t += delta;
      const alpha = clampScalar(this.hipPop.t / this.hipPop.duration, 0, 1);
      const ease = alpha * alpha * (3 - 2 * alpha);
      const tilt = 0.2 * ease * weight;
      const shift = 0.04 * ease * weight;
      if (this.rig.hips) {
        applyOffset(this.rig.hips, pose, quatFromEuler(0, 0, tilt), new V3(shift, 0, 0));
        touched = true;
      }
      if (this.rig.rightUpperArm) {
        applyOffset(this.rig.rightUpperArm, pose, quatFromEuler(-0.8 + 0.2 * ease, -0.6, 0.5));
        touched = true;
      }
      if (this.rig.rightLowerArm) {
        applyOffset(this.rig.rightLowerArm, pose, quatFromEuler(-0.4, 0.2, 0.3));
        touched = true;
      }
      if (this.rig.rightHand) {
        applyOffset(this.rig.rightHand, pose, quatFromEuler(0.1, -0.1, 0.15));
        touched = true;
      }
      if (alpha >= 1) {
        this.hipPop.active = false;
        this.setState(AvatarState.Idle, 0.18);
      }
    }
    if (this.wave.active) {
      this.wave.t += delta;
      const alpha = clampScalar(this.wave.t / this.wave.duration, 0, 1);
      const envelope = Math.sin(alpha * Math.PI) * weight;
      const waggle = Math.sin(this.wave.t * 9) * envelope;
      if (this.rig.rightUpperArm) {
        applyOffset(this.rig.rightUpperArm, pose, quatFromEuler(-1.1 * envelope, -0.3 * envelope, 0.3 * envelope));
        touched = true;
      }
      if (this.rig.rightLowerArm) {
        applyOffset(this.rig.rightLowerArm, pose, quatFromEuler(-0.9 * envelope, 0, 0));
        touched = true;
      }
      if (this.rig.rightHand) {
        applyOffset(this.rig.rightHand, pose, quatFromEuler(0, 0, waggle * 0.35));
        touched = true;
      }
      if (alpha >= 1) {
        this.wave.active = false;
        this.setState(AvatarState.Idle, 0.2);
      }
    }
    if (this.shrug.active) {
      this.shrug.t += delta;
      const alpha = clampScalar(this.shrug.t / this.shrug.duration, 0, 1);
      const ease = Math.sin(alpha * Math.PI) * weight;
      if (this.rig.leftUpperArm) {
        applyOffset(this.rig.leftUpperArm, pose, quatFromEuler(-0.5 * ease, 0.2 * ease, -0.3 * ease));
        touched = true;
      }
      if (this.rig.rightUpperArm) {
        applyOffset(this.rig.rightUpperArm, pose, quatFromEuler(-0.5 * ease, -0.2 * ease, 0.3 * ease));
        touched = true;
      }
      if (this.rig.leftLowerArm) {
        applyOffset(this.rig.leftLowerArm, pose, quatFromEuler(-0.6 * ease, 0, 0));
        touched = true;
      }
      if (this.rig.rightLowerArm) {
        applyOffset(this.rig.rightLowerArm, pose, quatFromEuler(-0.6 * ease, 0, 0));
        touched = true;
      }
      if (this.rig.head) {
        applyOffset(this.rig.head, pose, quatFromEuler(0.05 * ease, 0, 0.15 * ease));
        touched = true;
      }
      if (alpha >= 1) {
        this.shrug.active = false;
        this.setState(AvatarState.Idle, 0.18);
      }
    }
    if (this.point.active) {
      this.point.t += delta;
      const alpha = clampScalar(this.point.t / this.point.duration, 0, 1);
      const envelope = Math.sin(alpha * Math.PI) * weight;
      if (this.rig.rightUpperArm) {
        applyOffset(this.rig.rightUpperArm, pose, quatFromEuler(-0.9 * envelope, -0.15 * envelope, 0.1 * envelope));
        touched = true;
      }
      if (this.rig.rightLowerArm) {
        applyOffset(this.rig.rightLowerArm, pose, quatFromEuler(-0.15 * envelope, 0, 0));
        touched = true;
      }
      if (this.rig.rightHand) {
        applyOffset(this.rig.rightHand, pose, quatFromEuler(0.05 * envelope, 0, 0));
        touched = true;
      }
      if (alpha >= 1) {
        this.point.active = false;
        this.setState(AvatarState.Idle, 0.2);
      }
    }
    if (this.openHands.active) {
      this.openHands.t += delta;
      const alpha = clampScalar(this.openHands.t / this.openHands.duration, 0, 1);
      const envelope = Math.sin(alpha * Math.PI) * weight;
      if (this.rig.leftUpperArm) {
        applyOffset(this.rig.leftUpperArm, pose, quatFromEuler(-0.3 * envelope, 0.5 * envelope, -0.2 * envelope));
        touched = true;
      }
      if (this.rig.rightUpperArm) {
        applyOffset(this.rig.rightUpperArm, pose, quatFromEuler(-0.3 * envelope, -0.5 * envelope, 0.2 * envelope));
        touched = true;
      }
      if (this.rig.leftLowerArm) {
        applyOffset(this.rig.leftLowerArm, pose, quatFromEuler(-0.2 * envelope, 0, 0));
        touched = true;
      }
      if (this.rig.rightLowerArm) {
        applyOffset(this.rig.rightLowerArm, pose, quatFromEuler(-0.2 * envelope, 0, 0));
        touched = true;
      }
      if (this.rig.leftHand) {
        applyOffset(this.rig.leftHand, pose, quatFromEuler(0, 0, 0.3 * envelope));
        touched = true;
      }
      if (this.rig.rightHand) {
        applyOffset(this.rig.rightHand, pose, quatFromEuler(0, 0, -0.3 * envelope));
        touched = true;
      }
      if (alpha >= 1) {
        this.openHands.active = false;
        this.setState(AvatarState.Idle, 0.18);
      }
    }
    return touched;
  }

  private logRigInfo(): void {
    const mapped = Object.entries(this.rig)
      .map(([k, v]) => `${k}:${v?.name ?? 'none'}`)
      .join(', ');
    console.info('Rig mapped', mapped);
  }

  private initializeFeetTargets(): void {
    const l = this.rig.leftFoot ? this.getBindPos(this.rig.leftFoot) : new V3(-this.legMetrics.footSpan * 0.5, 0, 0);
    const r = this.rig.rightFoot ? this.getBindPos(this.rig.rightFoot) : new V3(this.legMetrics.footSpan * 0.5, 0, 0);
    this.feet.left.target.copy(l);
    this.feet.right.target.copy(r);
    this.feet.left.state = 'plant';
    this.feet.right.state = 'plant';
    this.feet.left.t = 0;
    this.feet.right.t = 0;
  }

  private updateFootTargets(com: Vector3, time: number): void {
    const span = this.legMetrics.footSpan || 0.18;
    const forward = clampScalar(this.inputs.velocityZ ?? 0, -1, 1);
    const swingFoot = this.supportFoot === 'left' ? 'right' : 'left';
    const plantFoot = this.supportFoot;
    const plantOffsetX = clampScalar(com.x * 0.2, -span * 0.2, span * 0.2);
    const plantOffsetZ = clampScalar(com.z * 0.18, -0.05, 0.05);
    const plantTarget =
      plantFoot === 'left'
        ? new V3(-span * 0.35 + plantOffsetX, 0, 0.02 + plantOffsetZ)
        : new V3(span * 0.35 + plantOffsetX, 0, 0.02 + plantOffsetZ);
    this.feet[plantFoot].target.lerp(plantTarget, 0.4);
    this.feet[plantFoot].state = 'plant';

    const stepDir = forward * 0.08;
    const lift = Math.sin(time * 4) * Math.max(0, Math.abs(forward) - 0.05) * 0.03;
    const swingTarget =
      swingFoot === 'left'
        ? new V3(-span * 0.35, lift, 0.02 + stepDir)
        : new V3(span * 0.35, lift, 0.02 + stepDir);
    this.feet[swingFoot].target.lerp(swingTarget, 0.35);
    this.feet[swingFoot].state = Math.abs(forward) > 0.05 ? 'swing' : 'plant';
  }

  private solveLegIK(
    hipPos: Vector3,
    target: Vector3,
    upperLen: number,
    lowerLen: number,
    poleDir: 1 | -1
  ): { upper: Quaternion; lower: Quaternion; foot: Quaternion } {
    const dist = clampScalar(target.distanceTo(hipPos), 0.25, upperLen + lowerLen - 1e-3);
    const yaw = clampScalar(Math.atan2(target.x - hipPos.x, target.z - hipPos.z), -0.6, 0.6);
    const pitchToTarget = -Math.atan2(target.y - hipPos.y, Math.abs(target.z - hipPos.z) + 1e-4);
    const a = upperLen;
    const b = lowerLen;
    const c = dist;
    const cosKnee = clampScalar((a * a + b * b - c * c) / (2 * a * b), -1, 1);
    const knee = clampScalar(Math.PI - Math.acos(cosKnee), 0, 1.6);
    const hipPitch = clampScalar(pitchToTarget - knee * 0.4, -1.2, 0.6);

    const upper = quatFromEuler(hipPitch, yaw, poleDir * 0.05);
    const lower = quatFromEuler(-knee, 0, 0);
    const foot = quatFromEuler(clampScalar(-pitchToTarget + knee * 0.2, -0.5, 0.5), yaw, 0);
    return { upper, lower, foot };
  }

  private solveArmIK(
    shoulderPos: Vector3,
    target: Vector3,
    upperLen: number,
    lowerLen: number,
    poleDir: 1 | -1
  ): { upper: Quaternion; lower: Quaternion; hand: Quaternion } {
    const dist = clampScalar(target.distanceTo(shoulderPos), 0.1, upperLen + lowerLen - 1e-3);
    const yaw = clampScalar(Math.atan2(target.x - shoulderPos.x, target.z - shoulderPos.z), -1, 1);
    const pitchToTarget = -Math.atan2(target.y - shoulderPos.y, Math.abs(target.z - shoulderPos.z) + 1e-4);
    const a = upperLen;
    const b = lowerLen;
    const c = dist;
    const cosElbow = clampScalar((a * a + b * b - c * c) / (2 * a * b), -1, 1);
    const elbow = clampScalar(Math.PI - Math.acos(cosElbow), 0, 1.4);
    const shoulderPitch = clampScalar(pitchToTarget - elbow * 0.4, -1.4, 0.4);
    const upper = quatFromEuler(shoulderPitch, yaw, poleDir * 0.2);
    const lower = quatFromEuler(-elbow, 0, 0);
    const hand = quatFromEuler(clampScalar(-pitchToTarget + elbow * 0.25, -0.5, 0.5), yaw, poleDir * 0.08);
    return { upper, lower, hand };
  }

  private getBindPos(node?: Object3D | null): Vector3 {
    if (!node || !this.bindPose) return new V3();
    const entry = this.bindPose.get(node);
    return entry ? entry.position.clone() : new V3();
  }

  private getPoseMap(): BindPose {
    if (this.useClipBase && this.basePose) return this.basePose;
    return this.bindPose as BindPose;
  }

  private computeLegMetrics(): LegMetrics {
    if (!this.bindPose) return this.legMetrics;
    const getLen = (a?: Object3D, b?: Object3D): number => {
      if (!a || !b) return 0.45;
      const aPos = this.bindPose?.get(a)?.position;
      const bPos = this.bindPose?.get(b)?.position;
      if (!aPos || !bPos) return 0.45;
      return Math.max(0.25, new V3().subVectors(bPos, aPos).length());
    };
    const footSpan = (() => {
      const lFoot = this.rig.leftFoot ? this.bindPose?.get(this.rig.leftFoot)?.position : null;
      const rFoot = this.rig.rightFoot ? this.bindPose?.get(this.rig.rightFoot)?.position : null;
      if (lFoot && rFoot) {
        return Math.max(0.12, Math.min(0.35, Math.abs(lFoot.x - rFoot.x)));
      }
      return this.legMetrics.footSpan;
    })();
    return {
      left: {
        upper: getLen(this.rig.hips, this.rig.leftUpperLeg),
        lower: getLen(this.rig.leftUpperLeg, this.rig.leftLowerLeg)
      },
      right: {
        upper: getLen(this.rig.hips, this.rig.rightUpperLeg),
        lower: getLen(this.rig.rightUpperLeg, this.rig.rightLowerLeg)
      },
      footSpan
    };
  }

  private computeArmMetrics(): ArmMetrics {
    if (!this.bindPose) return this.armMetrics;
    const getLen = (a?: Object3D, b?: Object3D): number => {
      if (!a || !b) return 0.35;
      const aPos = this.bindPose?.get(a)?.position;
      const bPos = this.bindPose?.get(b)?.position;
      if (!aPos || !bPos) return 0.35;
      return Math.max(0.18, new V3().subVectors(bPos, aPos).length());
    };
    return {
      left: {
        upper: getLen(this.rig.leftClavicle ?? this.rig.spine, this.rig.leftUpperArm),
        lower: getLen(this.rig.leftUpperArm, this.rig.leftLowerArm)
      },
      right: {
        upper: getLen(this.rig.rightClavicle ?? this.rig.spine, this.rig.rightUpperArm),
        lower: getLen(this.rig.rightUpperArm, this.rig.rightLowerArm)
      }
    };
  }

  private computeArmTargets(): { left: Vector3; right: Vector3 } {
    const left = this.rig.leftHand ? this.getBindPos(this.rig.leftHand) : new V3(-0.08, 0.08, -0.12);
    const right = this.rig.rightHand ? this.getBindPos(this.rig.rightHand) : new V3(0.08, 0.08, -0.12);
    return {
      left: left.add(new V3(-0.02, -0.02, 0.04)),
      right: right.add(new V3(0.02, -0.02, 0.04))
    };
  }

  private applyEyeGaze(): boolean {
    if (!this.eyeMorphs) return false;
    const yaw = clampScalar(this.inputs.gazeYaw ?? 0, -MAX_EYE_YAW, MAX_EYE_YAW);
    const pitch = clampScalar(this.inputs.gazePitch ?? 0, -MAX_EYE_PITCH, MAX_EYE_PITCH);
    const yawNorm = MAX_EYE_YAW > 0 ? yaw / MAX_EYE_YAW : 0;
    const pitchNorm = MAX_EYE_PITCH > 0 ? pitch / MAX_EYE_PITCH : 0;
    const lookLeft = clampScalar(-yawNorm, 0, 1);
    const lookRight = clampScalar(yawNorm, 0, 1);
    const lookUp = clampScalar(pitchNorm, 0, 1);
    const lookDown = clampScalar(-pitchNorm, 0, 1);
    let touched = false;

    this.eyeMorphs.forEach((morph) => {
      touched = applyEyeMorph(morph, 'eyeLookInLeft', lookRight) || touched;
      touched = applyEyeMorph(morph, 'eyeLookOutLeft', lookLeft) || touched;
      touched = applyEyeMorph(morph, 'eyeLookInRight', lookLeft) || touched;
      touched = applyEyeMorph(morph, 'eyeLookOutRight', lookRight) || touched;
      touched = applyEyeMorph(morph, 'eyeLookUpLeft', lookUp) || touched;
      touched = applyEyeMorph(morph, 'eyeLookUpRight', lookUp) || touched;
      touched = applyEyeMorph(morph, 'eyeLookDownLeft', lookDown) || touched;
      touched = applyEyeMorph(morph, 'eyeLookDownRight', lookDown) || touched;
    });
    return touched;
  }

  /** Forces the next blink to start almost immediately (used to punctuate emotes). */
  private forceBlink(): void {
    if (this.blink.phase === 'open') {
      this.blink.nextAt = Math.min(this.blink.nextAt, 0.05);
    }
  }

  /** Autonomous blink cycle: idle-open -> closing -> closed (brief hold) -> opening -> idle-open. */
  private applyBlink(delta: number): boolean {
    if (!this.eyeMorphs) return false;
    this.blink.t += delta;

    switch (this.blink.phase) {
      case 'open':
        if (this.blink.t >= this.blink.nextAt) {
          this.blink.phase = 'closing';
          this.blink.t = 0;
        }
        break;
      case 'closing': {
        const alpha = clampScalar(this.blink.t / BLINK_CLOSE_DURATION, 0, 1);
        this.blink.value = alpha * alpha * (3 - 2 * alpha);
        if (alpha >= 1) {
          this.blink.phase = 'closed';
          this.blink.t = 0;
        }
        break;
      }
      case 'closed':
        this.blink.value = 1;
        if (this.blink.t >= BLINK_CLOSED_HOLD) {
          this.blink.phase = 'opening';
          this.blink.t = 0;
        }
        break;
      case 'opening': {
        const alpha = clampScalar(this.blink.t / BLINK_OPEN_DURATION, 0, 1);
        this.blink.value = 1 - alpha * alpha * (3 - 2 * alpha);
        if (alpha >= 1) {
          this.blink.phase = 'open';
          this.blink.t = 0;
          this.blink.value = 0;
          this.blink.nextAt = BLINK_MIN_INTERVAL + Math.random() * BLINK_JITTER_RANGE;
        }
        break;
      }
    }

    let touched = false;
    this.eyeMorphs.forEach((morph) => {
      touched = applyEyeMorph(morph, 'eyeBlinkLeft', this.blink.value) || touched;
      touched = applyEyeMorph(morph, 'eyeBlinkRight', this.blink.value) || touched;
    });
    return touched;
  }

  /**
   * Blends emotion/plan-driven expression targets (from AnimationDirector via
   * `inputs.facial`) plus amplitude-driven lip-sync (`inputs.speechLevel`)
   * into whatever facial blendshapes the bound rig exposes.
   */
  private applyFacialExpression(delta: number): boolean {
    if (!this.facialMorphs) return false;
    const target = this.inputs.facial ?? {};
    const speech = clampScalar(this.inputs.speechLevel ?? 0, 0, 1);
    let touched = false;
    FACIAL_CHANNELS.forEach((channel) => {
      let value = clampScalar(target[channel] ?? 0, 0, 1);
      if (channel === 'jawOpen') {
        // Talking mouth movement rides on top of (doesn't fight) expression-driven jaw.
        value = clampScalar(Math.max(value, speech * 0.6), 0, 1);
      }
      const current = this.facialCurrent[channel] ?? 0;
      const rate = channel === 'jawOpen' ? 18 : 10;
      const alpha = 1 - Math.exp(-delta * rate);
      const next = current + (value - current) * alpha;
      this.facialCurrent[channel] = next;
      this.facialMorphs!.forEach((morph) => {
        touched = applyFacialChannel(morph, channel, next) || touched;
      });
    });
    return touched;
  }

  private applyClip(delta: number): boolean {
    if (!this.clip.tracks.length || !this.bindPose) return false;
    const pose = this.getPoseMap();
    this.clipTime = (this.clipTime + delta) % this.clip.duration;
    let touched = false;
    for (const track of this.clip.tracks) {
      const bone = this.rig[track.bone];
      if (!bone) continue;
      const sample = sampleTrack(track, this.clipTime, this.clip.loop);
      if (sample.rotation || sample.position || sample.scale) {
        applyOffset(bone, pose, sample.rotation, sample.position, sample.scale);
        touched = true;
      }
    }
    return touched;
  }
}

type EyeMorphKey =
  | 'eyeLookUpLeft'
  | 'eyeLookDownLeft'
  | 'eyeLookInLeft'
  | 'eyeLookOutLeft'
  | 'eyeLookUpRight'
  | 'eyeLookDownRight'
  | 'eyeLookInRight'
  | 'eyeLookOutRight'
  | 'eyeBlinkLeft'
  | 'eyeBlinkRight';

type EyeMorph = {
  influences: number[];
  indices: Partial<Record<EyeMorphKey, number>>;
};

type EyeMorphs = EyeMorph[];

const EYE_MORPH_ALIASES: Record<string, EyeMorphKey> = {
  eyelookupleft: 'eyeLookUpLeft',
  eyelookupl: 'eyeLookUpLeft',
  eyelookdownleft: 'eyeLookDownLeft',
  eyelookdownl: 'eyeLookDownLeft',
  eyelookinleft: 'eyeLookInLeft',
  eyelookinl: 'eyeLookInLeft',
  eyelookoutleft: 'eyeLookOutLeft',
  eyelookoutl: 'eyeLookOutLeft',
  eyelookupright: 'eyeLookUpRight',
  eyelookupr: 'eyeLookUpRight',
  eyelookdownright: 'eyeLookDownRight',
  eyelookdownr: 'eyeLookDownRight',
  eyelookinright: 'eyeLookInRight',
  eyelookinr: 'eyeLookInRight',
  eyelookoutright: 'eyeLookOutRight',
  eyelookoutr: 'eyeLookOutRight',
  eyeblinkleft: 'eyeBlinkLeft',
  eyeblinkl: 'eyeBlinkLeft',
  blinkleft: 'eyeBlinkLeft',
  blinkl: 'eyeBlinkLeft',
  eyeblinkright: 'eyeBlinkRight',
  eyeblinkr: 'eyeBlinkRight',
  blinkright: 'eyeBlinkRight',
  blinkr: 'eyeBlinkRight'
};

function collectRigNodes(rig: RigMap): Object3D[] {
  const set = new Set<Object3D>();
  Object.values(rig).forEach((node) => {
    if (node) set.add(node);
  });
  return Array.from(set);
}

function findEyeMorphTargets(root: Object3D): EyeMorphs | null {
  const targets: EyeMorphs = [];
  root.traverse((node) => {
    const mesh = node as {
      morphTargetDictionary?: Record<string, number>;
      morphTargetInfluences?: number[];
    };
    if (!mesh.morphTargetDictionary || !mesh.morphTargetInfluences) return;
    const indices: Partial<Record<EyeMorphKey, number>> = {};
    Object.entries(mesh.morphTargetDictionary).forEach(([name, index]) => {
      const key = EYE_MORPH_ALIASES[normalizeName(name)];
      if (key) indices[key] = index;
    });
    if (Object.keys(indices).length) {
      targets.push({ influences: mesh.morphTargetInfluences, indices });
    }
  });
  return targets.length ? targets : null;
}

function applyEyeMorph(morph: EyeMorph, key: EyeMorphKey, value: number): boolean {
  const index = morph.indices[key];
  if (typeof index !== 'number') return false;
  const clamped = clampScalar(value, 0, 1);
  if (Math.abs(morph.influences[index] - clamped) < 1e-4) return false;
  morph.influences[index] = clamped;
  return true;
}

const FACIAL_CHANNELS: FacialChannel[] = [
  'browDown',
  'browUp',
  'mouthSmile',
  'mouthFrown',
  'mouthPucker',
  'jawOpen',
  'squint'
];

type FacialMorph = {
  influences: number[];
  indices: Partial<Record<FacialChannel, number[]>>;
};

type FacialMorphs = FacialMorph[];

// Normalized (lowercased, punctuation-stripped) blendshape name -> canonical expression channel.
// Multiple morph target names (left/right variants, ARKit vs. generic naming) can map to the
// same channel; applyFacialChannel drives every mapped index with one blended value.
const FACIAL_MORPH_ALIASES: Record<string, FacialChannel> = {
  browdownleft: 'browDown',
  browdownright: 'browDown',
  browdownl: 'browDown',
  browdownr: 'browDown',
  browinnerup: 'browUp',
  browouterupleft: 'browUp',
  browouterupright: 'browUp',
  browupleft: 'browUp',
  browupright: 'browUp',
  browupl: 'browUp',
  browupr: 'browUp',
  mouthsmileleft: 'mouthSmile',
  mouthsmileright: 'mouthSmile',
  mouthsmilel: 'mouthSmile',
  mouthsmiler: 'mouthSmile',
  mouthsmile: 'mouthSmile',
  mouthfrownleft: 'mouthFrown',
  mouthfrownright: 'mouthFrown',
  mouthfrownl: 'mouthFrown',
  mouthfrownr: 'mouthFrown',
  mouthfrown: 'mouthFrown',
  mouthpucker: 'mouthPucker',
  mouthfunnel: 'mouthPucker',
  jawopen: 'jawOpen',
  eyesquintleft: 'squint',
  eyesquintright: 'squint',
  eyesquintl: 'squint',
  eyesquintr: 'squint',
  squint: 'squint'
};

function findFacialMorphTargets(root: Object3D): FacialMorphs | null {
  const targets: FacialMorphs = [];
  root.traverse((node) => {
    const mesh = node as {
      morphTargetDictionary?: Record<string, number>;
      morphTargetInfluences?: number[];
    };
    if (!mesh.morphTargetDictionary || !mesh.morphTargetInfluences) return;
    const indices: Partial<Record<FacialChannel, number[]>> = {};
    Object.entries(mesh.morphTargetDictionary).forEach(([name, index]) => {
      const channel = FACIAL_MORPH_ALIASES[normalizeName(name)];
      if (!channel) return;
      (indices[channel] ??= []).push(index);
    });
    if (Object.keys(indices).length) {
      targets.push({ influences: mesh.morphTargetInfluences, indices });
    }
  });
  return targets.length ? targets : null;
}

function applyFacialChannel(morph: FacialMorph, channel: FacialChannel, value: number): boolean {
  const indices = morph.indices[channel];
  if (!indices || !indices.length) return false;
  const clamped = clampScalar(value, 0, 1);
  let touched = false;
  indices.forEach((index) => {
    if (Math.abs(morph.influences[index] - clamped) < 1e-4) return;
    morph.influences[index] = clamped;
    touched = true;
  });
  return touched;
}

function normalizeName(str: string): string {
  return str.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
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
