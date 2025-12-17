# Animation Engine (lightweight scaffold)

This module is a minimal, game-style state machine for avatar animation. It is designed to stay lightweight and independent of the renderer so we can retarget to new rigs or swap renderers later.

## Concepts
- **States**: Enum-driven (`Idle`, `Gesture`, `Emote`) similar to AAA game state stacks. `Idle` currently runs a procedural layer (breath/bob/sway/head) plus a hand-authored clip (arms-down swing, foot rolls) for a readable, grounded stance.
- **Rig mapping**: A small `AvatarRig` maps high-level body parts (root, spine, chest, head) to actual scene nodes. The mapper searches by common substrings so it is resilient to naming differences.
- **Update loop**: `AnimationEngine.update(delta, elapsed)` drives procedural motions and returns `true` when it touches transforms so the renderer can choose to re-render that frame.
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
- `swayAmplitude` / `swayFrequency`: lateral hip drift with counter-head/shoulder tilt; make motion more/less dramatic.
- `bobAmplitude` / `bobFrequency`: vertical bob feeding a spring-damped hip offset for grounded feel.
- `breathScale` / `breathFrequency`: chest scale/tilt and micro head nod.
- Clip keys (in `clips/idle-relaxed.ts`): arms-down swing, elbow bend, hand roll, asymmetric foot yaw/roll.

## Future additions
- Add clip playback (GLTF animations) with `AnimationMixer`.
- Retarget Mediapipe landmarks to bones via a rig map config.
- Blend tree for emotes/gestures, and rule-based transitions (hand presence, affect).
