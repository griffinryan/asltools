# Roadmap

Target: web-delivered, 60 FPS visual context stack that blends MediaPipe tracking with object + scene signals to feed OpenAI-compatible conversation and an avatar layer.

## Current foundation
- MediaPipe Tasks tracker (GPU) streaming pose/hand/face into a SharedArrayBuffer via `LandmarkBuffer`, surfaced to the renderer and motion estimator.
- WebGL2 HUD/renderer showing live landmarks, perf metrics, SAB availability, and tracker state.
- OpenAI Realtime websocket mic streaming (PCM16) for two-way speech with transcript + reply UI.
- Motion estimator from pose world landmarks; avatar preview hooks for animation/gesture cues.

## MediaPipe practices (kept)
- Prefer MediaPipe Tasks (`HandLandmarker`, `PoseLandmarker`, `FaceLandmarker`) with GPU delegates and SIMD; keep Holistic as a fallback only if synchronization across modalities regresses.
- Host models with COOP/COEP headers for SharedArrayBuffer; lazy-load and warm up on a static frame to stabilize timing.
- Keep world landmarks for depth-aware signing; normalize in workers; track dropped frames and throttle detectors independently when we add more modalities.

## Forward blueprint
- Tracking layer: unified `Tracker` interface to allow future Holistic/WebGPU/WebWorker experiments; keep SAB-first with structured clone fallback.
- Visual context: MediaPipe object detection or segmentation at a lower cadence; fuse with pose/face/hand presence for lightweight scene understanding.
- Emotion/intent inference: combine pose-derived motion energy, head orientation, face blendshape/expressiveness, and audio prosody; keep signal confidence explicit.
- Response bridge: metatagged prompt schema (presence, motion, affect, object labels, scene cues) for OpenAI-compatible APIs; clear abstain/redaction paths.
- AvatarEngine: drive gaze/posture/gesture plans from the same visual signals and LLM responses; safety-aware fallback animations.
- Tooling: record/replay harness, regression clips, and perf dashboards; Vitest for math/unit coverage; accessibility/keyboard-first UI polish.

## Phases
1) Visual payload schema + instrumentation
   - Define metatagged prompt schema for OpenAI-compatible calls (presence, motion, affect, object labels, scene cues).
   - Add payload logging + snapshot fixtures for deterministic inspection.
2) Object + scene signals
   - Add a lower-frequency object detector or segmenter; map detections into a stable, debounced signal stream.
   - Fuse with hand/pose proximity to express intent (e.g., “holding can” vs “can in background”).
3) Emotion + engagement inference
   - Calibrate pose motion energy, head orientation, gaze proxy, and face signals into a lightweight engagement score.
   - Expose confidence + “unknown” states to avoid overclaiming.
4) AvatarEngine + animation stack
   - Drive gaze/posture/gesture plans from visual signals + LLM responses; tune easing and timing.
   - Surface safety/abstain behaviors in the avatar output.
5) Recording/replay + perf harness
   - Record/replay of SAB streams for deterministic debugging; ship sample clips.
   - Perf dashboards (fps, latency histograms, dropped frames) and watchdogs for tracker health.
6) Productization
   - OAuth/session flow for protected endpoints; rate limits and privacy toggles.
   - Accessibility/localization polish; PWA + hosting guidance with COOP/COEP.

## Immediate next steps
- Lock the payload schema that combines presence, affect/motion, transcript, and visual context for responder + avatar.
- Prototype MediaPipe object detection or segmentation in a low-frequency worker; log detections with confidence + persistence.
- Wire responder stub (OpenAI-compatible) and surface latency/errors in the HUD + console payloads.
- Prototype avatar target builder interface that consumes the new visual payloads.

## Risks & mitigations
- SharedArrayBuffer availability: continue shipping COOP/COEP guidance and keep structured-clone fallback with reduced FPS.
- Model size/perf: benchmark ONNX vs TFJS, allow sequence length/config tuning per device class, and keep quantized exports ready.
- Data quality: enforce preprocessing hygiene, signer diversity, and train/val/test splits; store regression clips for reproducibility.
- Browser variance: guard WebGL2 features, test Chrome/Safari/Firefox, keep CPU delegate fallback alive.
