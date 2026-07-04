# Animation Engine (lightweight scaffold)

This module is a minimal, game-style state machine for avatar animation. It is designed to stay lightweight and independent of the renderer so we can retarget to new rigs or swap renderers later.

## Concepts
- **States**: Enum-driven (`Idle`, `Locomotion`, `Emote`) with inertialized blends. `Idle` now uses COM/pelvis springs plus planted feet with contact targets and analytic 2-bone IK for legs/arms. `Locomotion` is a lightweight step cycle for fwd/back placeholders. `Emote` hosts timed beats: twirl, hip-pop, wave, shrug, point, and open-hands.
- **Rig mapping**: A small `AvatarRig` maps high-level body parts (root, spine, chest, head) to actual scene nodes. The mapper searches by common substrings so it is resilient to naming differences.
- **Inputs**: `setInputs` accepts head yaw/pitch, torso lean, motion energy, velocity intent, facial expression weights, live speech level, and emote/gesture triggers (twirl/hip-pop/wave/shrug/point/open-hands). Intended to be fed from the tracker-derived `MotionEstimator` and the LLM-driven `AnimationDirector`.
- **Update loop**: `AnimationEngine.update(delta, elapsed)` drives procedural motions and returns `true` when it touches transforms so the renderer can choose to re-render that frame. Transitions are smoothed over ~150-200ms by default (tightened from the original 250ms for a snappier feel).
- **Blinking**: an autonomous jittered blink cycle (`applyBlink`) drives `eyeBlinkLeft`/`eyeBlinkRight` morph targets independent of gaze; emote triggers also force an immediate blink for punctuation.
- **Facial expression**: `applyFacialExpression` blends a small named-channel set (`browDown`, `browUp`, `mouthSmile`, `mouthFrown`, `mouthPucker`, `jawOpen`, `squint`) driven by `AnimationDirector` from either the LLM's reported `emotion` (valence/arousal) or an explicit `AnimationPlan.facial` map, with the same alias-matching approach used for eye morphs so it degrades gracefully on rigs without those blendshapes.
- **Lip-sync**: `RealtimeSession.getOutputLevel()` exposes a live RMS amplitude (0-1) tapped via an `AnalyserNode` on the remote WebRTC audio track; `App` samples it each frame and feeds it to the director as `speechLevel`, which blends into the `jawOpen` facial channel — no viseme classification needed for a convincing "talking" mouth.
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
- Physics knobs (hard-coded for now): arm pendulum stiffness/damping, foot base toe-out (`footBaseYaw`), spring stiffness (`comSpring.k/d`, `pelvisSpring.k/d`) in `engine.ts` — tuned stiffer than the original defaults for a snappier, more responsive feel.
- Blink timing (`BLINK_MIN_INTERVAL`, `BLINK_JITTER_RANGE`, `BLINK_CLOSE_DURATION`, `BLINK_CLOSED_HOLD`, `BLINK_OPEN_DURATION` in `engine.ts`).
- Clip keys (in `clips/idle-relaxed.ts`) are intentionally empty; idle motion is procedural.

## Conversation-driven gestures
`AnimationDirector` maps `AnimationPlan.gestures[].type` from the LLM onto engine triggers:
- `beat` — generic arm-lift bump (unchanged).
- `wave` / `waving` — one-shot waving emote.
- `shrug` / `shrugging` — shoulder shrug with a questioning head tilt.
- `point` / `pointing` — brief forward point.
- `open_hands` / `open-hands` / `presenting_hands` — arms open, palms-up welcoming pose.

Unrecognized gesture types are ignored rather than throwing, so new LLM vocabulary is safe to add incrementally (extend `GESTURE_TRIGGER_ALIASES` in `director.ts`).

## Future additions
- Add clip playback (GLTF animations) with `AnimationMixer`.
- Retarget Mediapipe landmarks to bones via a rig map config.
- Blend tree for emotes/gestures, and rule-based transitions (hand presence, affect).
