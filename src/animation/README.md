# Animation Engine (lightweight scaffold)

This module is a minimal, game-style state machine for avatar animation. It is designed to stay lightweight and independent of the renderer so we can retarget to new rigs or swap renderers later.

## Concepts
- **States**: Enum-driven (`Idle`, `Gesture`, `Emote`) similar to AAA game state stacks. For now only `Idle` is active with subtle breathing/bobbing.
- **Rig mapping**: A small `AvatarRig` maps high-level body parts (root, spine, chest, head) to actual scene nodes. The mapper searches by common substrings so it is resilient to naming differences.
- **Update loop**: `AnimationEngine.update(delta, elapsed)` drives procedural motions and returns `true` when it touches transforms so the renderer can choose to re-render that frame.
- **Extensibility**: Add clips or procedural layers per state; blend by time/weight; layer on top of procedural breathing.

## Usage
```ts
import { AnimationEngine } from './engine';

const animator = new AnimationEngine();
animator.bind(modelScene); // after GLB load

function tick(delta: number, elapsed: number) {
  return animator.update(delta, elapsed);
}
```

## Future additions
- Add clip playback (GLTF animations) with `AnimationMixer`.
- Retarget Mediapipe landmarks to bones via a rig map config.
- Blend tree for emotes/gestures, and rule-based transitions (hand presence, affect).
