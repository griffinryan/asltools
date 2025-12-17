# Animation Engine (lightweight scaffold)

This module is a minimal, game-style state machine for avatar animation. It is designed to stay lightweight and independent of the renderer so we can retarget to new rigs or swap renderers later.

## Concepts
- **States**: Enum-driven (`Idle`, `Locomotion`, `Emote`) with inertialized blends. `Idle` now uses COM/pelvis springs plus planted feet with contact targets and analytic 2-bone IK for legs/arms. `Locomotion` is a lightweight step cycle for fwd/back placeholders. `Emote` hosts timed beats like twirl and hip-pop.
- **Rig mapping**: A small `AvatarRig` maps high-level body parts (root, spine, chest, head) to actual scene nodes. The mapper searches by common substrings so it is resilient to naming differences.
- **Inputs**: `setInputs` accepts head yaw/pitch, torso lean, motion energy, velocity intent, and triggers (twirl/hip-pop). Intended to be fed from the tracker-derived `MotionEstimator`.
- **Update loop**: `AnimationEngine.update(delta, elapsed)` drives procedural motions and returns `true` when it touches transforms so the renderer can choose to re-render that frame. Transitions are smoothed over ~250 ms by default.
- **Extensibility**: Add clips or procedural layers per state; blend by time/weight; layer on top of procedural breathing and springy grounding.

## Usage
```ts
import { AnimationEngine } from './engine';

const animator = new AnimationEngine();
animator.bind(modelScene); // after GLB load

function tick(delta: number, elapsed: number) {
  return animator.update(delta, elapsed);
}
```

## Idle tuning knobs
- `swayAmplitude` / `swayFrequency`: lateral hip drift into a COM/pelvis spring with counter-head/shoulder tilt; make motion more/less dramatic.
- `bobAmplitude` / `bobFrequency`: vertical bob feeding the COM spring for grounded feel.
- `breathScale` / `breathFrequency`: chest scale/tilt and micro head nod.
- Physics knobs (hard-coded for now): arm pendulum stiffness/damping, foot base toe-out (`footBaseYaw`), spring stiffness (`comSpring.k/d`, `pelvisSpring.k/d`) in `engine.ts`.
- Clip keys (in `clips/idle-relaxed.ts`) are intentionally empty; idle motion is procedural.

## Future additions
- Add clip playback (GLTF animations) with `AnimationMixer`.
- Retarget Mediapipe landmarks to bones via a rig map config.
- Blend tree for emotes/gestures, and rule-based transitions (hand presence, affect).
