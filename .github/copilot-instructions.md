# asltools — Copilot instructions

Realtime MediaPipe tracking (hands/pose/face) with a WebGL2 HUD, Three.js avatar
preview, and an OpenAI Realtime audio conversation bridge. ASL recognition
(`model/`) is a separate, currently-unwired training pipeline that exports ONNX
models for future integration.

## Build / run / test
- `npm install` — install deps.
- `npm run dev` — Vite dev server (port 5173, hot reload).
- `npm run build` — **this is the only validation step**: runs `tsc --noEmit`
  then `vite build`. There is no test suite and no linter configured; treat a
  clean `npm run build` as the bar for correctness.
- `npm run preview` — serve the production build.
- To typecheck a single file/area without a full build, run
  `npx tsc --noEmit` and inspect errors for the relevant path (there's no
  per-file test runner since there are no unit tests).
- Requires `VITE_OPENAI_API_KEY` in `.env.local` (see `.env.local.example`) for
  the realtime conversation features to activate; without it, `App` logs a
  warning and disables realtime audio but tracking/rendering still work.
- Dev/preview servers set COOP/COEP headers (`vite.config.ts`) to unlock
  `SharedArrayBuffer`; `src/lib/coop-coep.ts` also checks this at runtime and
  the code has a structured-clone (non-SAB) fallback path everywhere buffers
  are used.

## Architecture (data flow, not obvious from one file)
Entry chain: `index.html` → `src/main.ts` → `src/core/app.ts` (`App` class).
`App` is the composition root — it owns and wires every subsystem; there is no
DI framework or event bus, just direct references held on `App`.

Per-frame data path:
```
webcam <video> → TasksTracker (src/tracking/mediapipe-tasks-tracker.ts, GPU MediaPipe Tasks)
  → LandmarkBuffer (src/tracking/landmarks.ts) packs pose/hand/face landmarks into a
    single SharedArrayBuffer (or ArrayBuffer fallback) with a fixed byte layout
    (LANDMARK_LAYOUT: pose=33, hand=21×2, face=468, 4 floats/landmark)
  → consumed by: BasicRenderer (WebGL2 draw), HUD (perf/state), MotionEstimator
    (head/torso orientation + motion energy from pose world landmarks)
→ App.frame() (rAF loop) fans out per-tick to: HUD, ObjectDetectorRunner +
  ObjectOverlay (throttled MediaPipe Object Detector, maxHz-limited), StatusUI,
  AnimationDirector/AnimationEngine (avatar), and VisualContextBuilder, which
  debounces presence/affect/motion/object signals into a text summary sent to
  RealtimeSession.sendInputText().
→ RealtimeSession (src/core/conversation/realtime-session.ts) streams mic PCM16
  to OpenAI Realtime over a websocket and receives transcripts + LLM replies
  (reply text, emotion, prosody, animation plan) which drive PcmPlayer audio
  playback and AnimationDirector/AnimationEngine avatar behavior.
```
Perception payloads (presence, affect, motion, objects, transcript, LLM state)
are logged via `console.debug('payload', ...)` in `App.maybeLogPayload` — this
is the intended integration point for future downstream consumers, not
scaffolding to remove.

Key modules:
- `src/tracking/tracker.ts` — `Tracker` interface; `mediapipe-tasks-tracker.ts`
  is the only current implementation (GPU delegate, exposes presence/affect
  snapshots and metrics alongside the `LandmarkBuffer`).
- `src/rendering/renderer.ts` + `hud.ts` — WebGL2 point/connection drawing and
  perf/status HUD, driven directly off `LandmarkBufferViews`.
- `src/vision/object-detector.ts` + `object-overlay.ts` — low-cadence
  (`maxHz`) MediaPipe Object Detector plus canvas overlay; independent from the
  main tracker's frame rate by design.
- `src/core/motion.ts` — derives motion/orientation signals from pose world
  landmarks (the `world` view in `LandmarkBuffer`, not the normalized `image`
  view).
- `src/rendering/avatar-three.ts` + `src/animation/{engine,director,rig,
  bind-pose,physics}.ts` — Three.js avatar; `AnimationDirector` turns
  gaze/prosody/animation-plan inputs into `AnimationEngine` pose inputs;
  clip-based idle animation is layered under procedural rig control
  (`animator.usesClipBase()` / `enableClipBase`).
- `src/core/conversation/` — `realtime-session.ts` (websocket + PCM16 mic
  bridge), `visual-context.ts` (debounced signal→text summarizer, tunable via
  `minIntervalMs`/`maxObjects`), `types.ts` (shared payload shapes like
  `AnimationPlan`).

## Conventions
- Strict TypeScript (`strict: true`), ESNext target/module, Bundler module
  resolution, `isolatedModules`. No `any` beyond isolated MediaPipe interop
  spots (e.g. `landmarks.ts` casts for optional `visibility`).
- No framework/state-management library — plain classes with constructor-based
  wiring and callback props (`onStateChange`, `onStatus`, `onUpdate`, etc.),
  matching the style in `app.ts` and `realtime-session.ts`.
- Buffers/perf-sensitive code (`LandmarkBuffer`, renderer) always support both
  a `SharedArrayBuffer` and plain `ArrayBuffer` path — preserve this fallback
  when touching shared-memory code, and gate `Atomics` usage on
  `buffers.isShared`.
- Detector/estimator classes that run below full frame rate take an explicit
  `maxHz`/`minIntervalMs` throttle param rather than relying on external
  scheduling — follow this pattern for new low-cadence signal sources.
- `model/` (Python/TensorFlow How2Sign pipeline) is independent of the `src/`
  app; it's driven via `make -C model <target>` (see `model/README.md` and
  `model/Makefile`) and only interacts with the app by dropping exported
  artifacts into `public/models/`. Don't wire it into `src/` unless asked.
