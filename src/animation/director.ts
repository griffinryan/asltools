import type { AnimationPlan } from '../core/conversation/types';
import type { MotionSnapshot } from '../core/motion';
import { clampScalar } from './physics';
import type { AnimatorInputs } from './engine';

type HeadGesture = {
  axis: 'pitch' | 'yaw';
  amplitude: number;
  cycles: number;
  t: number;
  duration: number;
};

type BeatCue = {
  intensity: number;
  t: number;
  duration: number;
};

type GazeState = {
  yaw: number;
  pitch: number;
  targetYaw: number;
  targetPitch: number;
  confidence: number;
  mode: 'user' | 'center';
};

type ProsodyLike = {
  speakingRate?: number;
};

const DEFAULT_TEMPO = 0.4;
const DEFAULT_ENERGY = 0.3;
const MAX_GAZE_YAW = 0.35;
const MAX_GAZE_PITCH = 0.3;

export class AnimationDirector {
  private tempoFromPlan: number | null = null;
  private tempoFromProsody: number | null = null;
  private tempo = DEFAULT_TEMPO;
  private energy = DEFAULT_ENERGY;
  private postureOpenness = 0.5;
  private postureLean = 0;
  private headGesture: HeadGesture | null = null;
  private beatCues: BeatCue[] = [];
  private gaze: GazeState = {
    yaw: 0,
    pitch: 0,
    targetYaw: 0,
    targetPitch: 0,
    confidence: 0,
    mode: 'user'
  };
  private inputs: AnimatorInputs = this.buildInputs();

  setProsody(prosody?: ProsodyLike): void {
    if (!prosody || typeof prosody.speakingRate !== 'number') return;
    const tempo = clampScalar((prosody.speakingRate - 0.5) / 1, 0, 1);
    this.tempoFromProsody = tempo;
  }

  setAnimationPlan(plan?: AnimationPlan): void {
    if (!plan) return;
    if (typeof plan.tempo === 'number') {
      this.tempoFromPlan = clampScalar(plan.tempo, 0, 1);
    }
    if (plan.posture) {
      if (typeof plan.posture.openness === 'number') {
        this.postureOpenness = clampScalar(plan.posture.openness, 0, 1);
      }
      if (typeof plan.posture.lean === 'string') {
        this.postureLean = this.mapLean(plan.posture.lean);
      }
    }
    if (plan.head) {
      const cue = this.mapHeadGesture(plan.head.type, plan.head.count ?? 1);
      if (cue) this.headGesture = cue;
    }
    if (Array.isArray(plan.gestures)) {
      plan.gestures.forEach((gesture) => {
        if (gesture.type !== 'beat') return;
        const duration = (gesture.durationMs ?? 420) / 1000;
        this.beatCues.push({
          intensity: clampScalar(gesture.intensity ?? 0.4, 0, 1),
          t: 0,
          duration: Math.max(0.1, duration)
        });
      });
    }
    if (plan.gaze?.target) {
      this.gaze.mode = plan.gaze.target === 'user' ? 'user' : 'center';
    }
  }

  setGazeFromTracking(snapshot?: MotionSnapshot | null): void {
    if (this.gaze.mode !== 'user') {
      this.gaze.targetYaw = 0;
      this.gaze.targetPitch = 0;
      this.gaze.confidence = 0;
      return;
    }
    if (!snapshot || !snapshot.visibilityOk) {
      this.gaze.confidence = 0;
      return;
    }
    this.gaze.targetYaw = clampScalar((snapshot.headTurnDeg * Math.PI) / 180, -MAX_GAZE_YAW, MAX_GAZE_YAW);
    this.gaze.targetPitch = clampScalar((snapshot.headTiltDeg * Math.PI) / 180, -MAX_GAZE_PITCH, MAX_GAZE_PITCH);
    this.gaze.confidence = 1;
  }

  update(delta: number, _elapsed: number): AnimatorInputs {
    const targetTempo = this.pickTempo();
    this.tempo = this.smooth(this.tempo, targetTempo, delta, 2.8);
    const targetEnergy = clampScalar(DEFAULT_ENERGY + (this.tempo - 0.4) * 0.5, 0.15, 0.7);
    this.energy = this.smooth(this.energy, targetEnergy, delta, 1.8);

    this.updateGaze(delta);
    const headGesture = this.updateHeadGesture(delta);
    const beat = this.updateBeats(delta);

    this.inputs = {
      motionEnergy: this.energy,
      torsoLean: this.postureLean,
      postureOpenness: this.postureOpenness,
      gestureBeat: beat,
      gazeYaw: this.gaze.yaw,
      gazePitch: this.gaze.pitch,
      headGestureYaw: headGesture.yaw,
      headGesturePitch: headGesture.pitch
    };
    return this.inputs;
  }

  getInputs(): AnimatorInputs {
    return this.inputs;
  }

  private pickTempo(): number {
    if (this.tempoFromPlan !== null && this.tempoFromProsody !== null) {
      return (this.tempoFromPlan + this.tempoFromProsody) * 0.5;
    }
    if (this.tempoFromPlan !== null) return this.tempoFromPlan;
    if (this.tempoFromProsody !== null) return this.tempoFromProsody;
    return DEFAULT_TEMPO;
  }

  private updateGaze(delta: number): void {
    const targetYaw = this.gaze.confidence > 0 ? this.gaze.targetYaw : 0;
    const targetPitch = this.gaze.confidence > 0 ? this.gaze.targetPitch : 0;
    this.gaze.yaw = this.smooth(this.gaze.yaw, targetYaw, delta, 6);
    this.gaze.pitch = this.smooth(this.gaze.pitch, targetPitch, delta, 6);
  }

  private updateHeadGesture(delta: number): { yaw: number; pitch: number } {
    if (!this.headGesture) return { yaw: 0, pitch: 0 };
    this.headGesture.t += delta;
    const progress = clampScalar(this.headGesture.t / this.headGesture.duration, 0, 1);
    const envelope = Math.sin(progress * Math.PI);
    const phase = progress * Math.PI * this.headGesture.cycles;
    const value = Math.sin(phase) * this.headGesture.amplitude * envelope;
    const axis = this.headGesture.axis;
    if (progress >= 1) this.headGesture = null;
    return axis === 'yaw' ? { yaw: value, pitch: 0 } : { yaw: 0, pitch: value };
  }

  private updateBeats(delta: number): number {
    if (!this.beatCues.length) return 0;
    let total = 0;
    this.beatCues = this.beatCues.filter((cue) => {
      cue.t += delta;
      const progress = clampScalar(cue.t / cue.duration, 0, 1);
      total += Math.sin(progress * Math.PI) * cue.intensity;
      return progress < 1;
    });
    return clampScalar(total, 0, 1);
  }

  private mapHeadGesture(type: string, count: number): HeadGesture | null {
    const cycles = Math.max(1, Math.min(4, Math.round(count)));
    if (type.includes('shake')) {
      return { axis: 'yaw', amplitude: 0.18, cycles, t: 0, duration: cycles * 0.45 };
    }
    if (type.includes('nod')) {
      const amplitude = type.includes('large') ? 0.25 : 0.18;
      return { axis: 'pitch', amplitude, cycles, t: 0, duration: cycles * 0.45 };
    }
    return { axis: 'pitch', amplitude: 0.16, cycles, t: 0, duration: cycles * 0.45 };
  }

  private mapLean(lean: string): number {
    switch (lean) {
      case 'forward':
        return 0.16;
      case 'slight_forward':
        return 0.08;
      case 'back':
        return -0.12;
      case 'slight_back':
        return -0.06;
      default:
        return 0;
    }
  }

  private smooth(current: number, target: number, delta: number, rate: number): number {
    const alpha = 1 - Math.exp(-delta * rate);
    return current + (target - current) * alpha;
  }

  private buildInputs(): AnimatorInputs {
    return {
      motionEnergy: DEFAULT_ENERGY,
      torsoLean: 0,
      postureOpenness: this.postureOpenness,
      gestureBeat: 0,
      gazeYaw: 0,
      gazePitch: 0,
      headGestureYaw: 0,
      headGesturePitch: 0
    };
  }
}
