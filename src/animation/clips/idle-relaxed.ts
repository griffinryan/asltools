import type { PoseClip } from '../rig';

// Idle clip now provides only timing metadata; motion is driven procedurally (physics-inspired) in the engine.
export const idleRelaxed: PoseClip = {
  name: 'idle_relaxed',
  duration: 10,
  loop: true,
  tracks: []
};
