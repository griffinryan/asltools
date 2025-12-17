import { Euler, Quaternion } from 'three';
import type { PoseClip } from '../rig';

// Hand-authored idle: arms hang down with elbow bend, readable sway, and small foot rolls.
export const idleRelaxed: PoseClip = {
  name: 'idle_relaxed',
  duration: 10,
  loop: true,
  tracks: [
    {
      bone: 'leftUpperArm',
      keys: [
        { time: 0, rotation: quatFromEuler(-1.48, 0.08, 0.14) },
        { time: 2.5, rotation: quatFromEuler(-1.3, 0.05, 0.12) },
        { time: 5, rotation: quatFromEuler(-1.6, 0.12, 0.18) },
        { time: 7.5, rotation: quatFromEuler(-1.34, 0.06, 0.13) },
        { time: 10, rotation: quatFromEuler(-1.48, 0.08, 0.14) }
      ]
    },
    {
      bone: 'rightUpperArm',
      keys: [
        { time: 0, rotation: quatFromEuler(-1.48, -0.08, -0.14) },
        { time: 2.5, rotation: quatFromEuler(-1.34, -0.06, -0.13) },
        { time: 5, rotation: quatFromEuler(-1.6, -0.12, -0.18) },
        { time: 7.5, rotation: quatFromEuler(-1.3, -0.05, -0.12) },
        { time: 10, rotation: quatFromEuler(-1.48, -0.08, -0.14) }
      ]
    },
    {
      bone: 'leftLowerArm',
      keys: [
        { time: 0, rotation: quatFromEuler(0.3, 0.08, -0.04) },
        { time: 2.5, rotation: quatFromEuler(0.26, 0.05, -0.02) },
        { time: 5, rotation: quatFromEuler(0.34, 0.1, -0.06) },
        { time: 7.5, rotation: quatFromEuler(0.27, 0.06, -0.03) },
        { time: 10, rotation: quatFromEuler(0.3, 0.08, -0.04) }
      ]
    },
    {
      bone: 'rightLowerArm',
      keys: [
        { time: 0, rotation: quatFromEuler(0.3, -0.08, 0.04) },
        { time: 2.5, rotation: quatFromEuler(0.27, -0.06, 0.03) },
        { time: 5, rotation: quatFromEuler(0.34, -0.1, 0.06) },
        { time: 7.5, rotation: quatFromEuler(0.26, -0.05, 0.02) },
        { time: 10, rotation: quatFromEuler(0.3, -0.08, 0.04) }
      ]
    },
    {
      bone: 'leftHand',
      keys: [
        { time: 0, rotation: quatFromEuler(0.08, 0.02, -0.12) },
        { time: 2.5, rotation: quatFromEuler(0.06, 0.01, -0.08) },
        { time: 5, rotation: quatFromEuler(0.1, 0.02, -0.14) },
        { time: 7.5, rotation: quatFromEuler(0.07, 0.015, -0.1) },
        { time: 10, rotation: quatFromEuler(0.08, 0.02, -0.12) }
      ]
    },
    {
      bone: 'rightHand',
      keys: [
        { time: 0, rotation: quatFromEuler(0.08, -0.02, 0.12) },
        { time: 2.5, rotation: quatFromEuler(0.07, -0.015, 0.1) },
        { time: 5, rotation: quatFromEuler(0.1, -0.02, 0.14) },
        { time: 7.5, rotation: quatFromEuler(0.06, -0.01, 0.08) },
        { time: 10, rotation: quatFromEuler(0.08, -0.02, 0.12) }
      ]
    },
    {
      bone: 'leftClavicle',
      keys: [
        { time: 0, rotation: quatFromEuler(0.18, 0.05, 0.04) },
        { time: 2.5, rotation: quatFromEuler(0.16, 0.04, 0.02) },
        { time: 5, rotation: quatFromEuler(0.2, 0.06, 0.05) },
        { time: 7.5, rotation: quatFromEuler(0.17, 0.045, 0.03) },
        { time: 10, rotation: quatFromEuler(0.18, 0.05, 0.04) }
      ]
    },
    {
      bone: 'rightClavicle',
      keys: [
        { time: 0, rotation: quatFromEuler(0.18, -0.05, -0.04) },
        { time: 2.5, rotation: quatFromEuler(0.17, -0.045, -0.03) },
        { time: 5, rotation: quatFromEuler(0.2, -0.06, -0.05) },
        { time: 7.5, rotation: quatFromEuler(0.16, -0.04, -0.02) },
        { time: 10, rotation: quatFromEuler(0.18, -0.05, -0.04) }
      ]
    },
    {
      bone: 'leftFoot',
      keys: [
        { time: 0, rotation: quatFromEuler(0.08, 0.08, 0.02) },
        { time: 2, rotation: quatFromEuler(0.12, 0.12, 0.04) },
        { time: 4, rotation: quatFromEuler(0.06, 0.08, -0.02) },
        { time: 7, rotation: quatFromEuler(0.1, 0.12, 0.03) },
        { time: 10, rotation: quatFromEuler(0.08, 0.08, 0.02) }
      ]
    },
    {
      bone: 'rightFoot',
      keys: [
        { time: 0, rotation: quatFromEuler(0.08, -0.08, -0.02) },
        { time: 3, rotation: quatFromEuler(0.06, -0.1, 0.02) },
        { time: 5.5, rotation: quatFromEuler(0.12, -0.12, -0.04) },
        { time: 8, rotation: quatFromEuler(0.07, -0.08, -0.03) },
        { time: 10, rotation: quatFromEuler(0.08, -0.08, -0.02) }
      ]
    }
  ]
};

function quatFromEuler(x: number, y: number, z: number): Quaternion {
  const q = new Quaternion();
  q.setFromEuler(new Euler(x, y, z));
  return q;
}
