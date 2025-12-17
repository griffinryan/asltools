import { Quaternion, Vector3 } from 'three';
import type { PoseClip } from '../rig';

// Simple hand-authored idle: arms relax from T, slight sway, small foot shift.
export const idleRelaxed: PoseClip = {
  name: 'idle_relaxed',
  duration: 6,
  loop: true,
  tracks: [
    {
      bone: 'leftUpperArm',
      keys: [
        { time: 0, rotation: quatFromEuler(-0.3, 0.05, 0.05) },
        { time: 3, rotation: quatFromEuler(-0.4, 0.1, 0.08) },
        { time: 6, rotation: quatFromEuler(-0.3, 0.05, 0.05) }
      ]
    },
    {
      bone: 'rightUpperArm',
      keys: [
        { time: 0, rotation: quatFromEuler(-0.3, -0.05, -0.05) },
        { time: 3, rotation: quatFromEuler(-0.4, -0.1, -0.08) },
        { time: 6, rotation: quatFromEuler(-0.3, -0.05, -0.05) }
      ]
    },
    {
      bone: 'leftLowerArm',
      keys: [
        { time: 0, rotation: quatFromEuler(0.08, 0, 0) },
        { time: 3, rotation: quatFromEuler(0.02, 0, 0) },
        { time: 6, rotation: quatFromEuler(0.08, 0, 0) }
      ]
    },
    {
      bone: 'rightLowerArm',
      keys: [
        { time: 0, rotation: quatFromEuler(0.08, 0, 0) },
        { time: 3, rotation: quatFromEuler(0.02, 0, 0) },
        { time: 6, rotation: quatFromEuler(0.08, 0, 0) }
      ]
    },
    {
      bone: 'leftClavicle',
      keys: [
        { time: 0, rotation: quatFromEuler(0.05, 0.02, 0) },
        { time: 3, rotation: quatFromEuler(0.1, 0.05, 0.02) },
        { time: 6, rotation: quatFromEuler(0.05, 0.02, 0) }
      ]
    },
    {
      bone: 'rightClavicle',
      keys: [
        { time: 0, rotation: quatFromEuler(0.05, -0.02, 0) },
        { time: 3, rotation: quatFromEuler(0.1, -0.05, -0.02) },
        { time: 6, rotation: quatFromEuler(0.05, -0.02, 0) }
      ]
    },
    {
      bone: 'leftFoot',
      keys: [
        { time: 0, rotation: quatFromEuler(0, 0, 0) },
        { time: 2, rotation: quatFromEuler(0.04, 0.04, 0) },
        { time: 4, rotation: quatFromEuler(0, 0, 0) },
        { time: 6, rotation: quatFromEuler(0, 0, 0) }
      ]
    },
    {
      bone: 'rightFoot',
      keys: [
        { time: 0, rotation: quatFromEuler(0, 0, 0) },
        { time: 3, rotation: quatFromEuler(0.04, -0.04, 0) },
        { time: 5, rotation: quatFromEuler(0, 0, 0) },
        { time: 6, rotation: quatFromEuler(0, 0, 0) }
      ]
    }
  ]
};

function quatFromEuler(x: number, y: number, z: number): Quaternion {
  const q = new Quaternion();
  q.setFromEuler({ x, y, z, order: 'XYZ' } as any);
  return q;
}
