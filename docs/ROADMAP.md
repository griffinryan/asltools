# Roadmap

Target: web-delivered, 60 FPS ASL perception stack (hands + face + pose + object context) with a lean UI and PhraseBuilder that emits confident phrases with low latency.

## Key takeaways from `janietools`
- Performance tricks worth keeping: SharedArrayBuffer ring buffers for landmarks, worker pool for recognition, Kalman filtering, adaptive landmark sampling, zero-allocation WebGL2 renderer with pre-packed buffers.
- Architecture issues to avoid: tightly coupled UI, duplicated configs between tracker/recognizer, and sparse testing around worker failure/recovery.
- Useful utilities: LandmarkPacker, BoneManager connection map, PriorityManager + ViewportImportanceCalculator, DWT compressors for bandwidth trimming, PerformanceMonitor for per-stage FPS.
- Bottlenecks: MediaPipe Holistic on main thread, ad-hoc model loading, minimal dataset hygiene, and gesture validation logic that could be stronger for phrase-level output.

## MediaPipe practices (current snapshot)
- Use MediaPipe Tasks (JS): `HandLandmarker`, `PoseLandmarker`, `FaceLandmarker`, `ImageSegmenter`, `ObjectDetector`. They run via Wasm + WebGL; keep Holistic as a fallback when synchronization across modalities needs to be simpler.
- Configuration: enable SIMD, set `delegate: "GPU"` when available; pin model complexity per surface (higher for hands, medium for pose, tuned face subsets for ASL cues). Keep 1–2 hands max for latency; face landmarks can be subsetted to brow/eyes/mouth indices.
- Delivery: host models with COOP/COEP headers for SharedArrayBuffer; lazy-load models and warm up on a static frame to stabilize timing.
- Data handling: keep world landmarks where available (pose/hand world coords) for depth-aware signing; normalize landmarks in workers, not on the main thread.
- Reliability: track dropped frames and health-check tasks; fall back to CPU delegate gracefully; throttle object detector to a lower cadence than hands/pose.

## Architecture blueprint
- Frontend shell: Vite + TypeScript. Strict lint/format; unit tests around math utilities and PhraseBuilder logic.
- Tracking layer: unified Tracker interface that can swap between Tasks and Holistic; manages camera, resolution policy, COOP/COEP checks, and exposes SharedArrayBuffer handles when available.
- Worker pipeline: pool for recognition and optional for preprocessing; SharedArrayBuffer ring for landmarks; message schema for metrics/errors. Include auto-restart and load balancing.
- Rendering: WebGL2 renderer with double-buffered typed arrays, BoneManager-style connection mapping, Kalman/EMA toggles, adaptive sampling hooks for face/pose/hands. Leave a switch to experiment with WebGPU later.
- PhraseBuilder: temporal window with sign-hold validation, multi-channel evidence (hands, mouth, brow, torso orientation), and per-phrase hysteresis. Emits gloss-level events plus phrase confidence.
- Model handling: ModelLoader that supports cached TFJS models, quantized variants, and metadata for vocabulary; training pipeline kept out-of-app but with reproducible preprocessing scripts.
- Telemetry & UX: on-canvas perf HUD + console stream; tasteful UI with start/stop, quality presets, and debug overlays; accessibility first (keyboard control, color-safe).

## Roadmap phases
1) Baseline tracker & renderer
   - Scaffold repo, lint/tests, basic Vite page.
   - Integrate MediaPipe Tasks (hands, pose, face) with GPU delegate; add health checks and COOP/COEP guardrails.
   - Port lean WebGL2 renderer (landmarks + connections) and FPS HUD; verify 60 FPS on a sample feed.
2) Workerized recognition core
   - Implement SharedArrayBuffer ring buffers + LandmarkPacker, worker pool with load balancing and warmup.
   - Port Kalman filter, adaptive sampling (PriorityManager), and temporal buffers.
   - Connect recognizer stub that outputs top-k gestures with temporal smoothing; keep PhraseBuilder stubbed.
3) PhraseBuilder & vocabulary
   - Define ASL vocabulary schema (gloss, English, category, handedness requirements, facial cues).
   - Implement PhraseBuilder (hold-time, coarticulation handling, mouth/brow gating, pose gating).
   - Add confidence calculator with per-channel weights; surface phrase events to UI.
4) Dataset + training tooling
   - Add data ingestion scripts (How2Sign, ASL Citizen, custom captures); normalize landmarks; store splits.
   - Baseline TFJS models (LSTM/GRU) with quantized exports; training notebooks/scripts with eval metrics.
   - Add on-device fine-tune hooks (optional) and regression tests on canned sequences.
5) Object/context layer
   - Integrate MediaPipe ObjectDetector at a lower cadence; fuse outputs into PhraseBuilder context (e.g., referential signs).
   - UI overlays for detected objects with latency budgeting.
6) Polish & hardening
   - Resilience tests (worker restart, task fallback to CPU); record/replay harness for perf regression.
   - UI refinement, accessibility, internationalization scaffolding.
   - Packaging: PWA shell option, documented COOP/COEP deployment recipe, versioned model hosting.

## Immediate next steps
- Stand up repo scaffolding (Vite + TS + lint/test). 
- Implement Tracker abstraction that can swap Tasks/Holistic; include camera + COOP/COEP check.
- Port minimal LandmarkPacker + SharedArrayBuffer ring buffer + WebGL2 renderer from `janietools`.
- Build a tiny HUD showing FPS, frame time, and active landmark counts; wire start/stop controls.
- Draft vocabulary/phrase JSON schema to unblock PhraseBuilder work.

## Risks & mitigations
- SharedArrayBuffer availability: ship COOP/COEP guidance, fallback to structured clone with reduced FPS.
- Model size/perf: prefer quantized TFJS models; keep sequence length configurable; benchmark per target device class.
- Data quality: enforce preprocessing scripts, train/val/test splits, and signer diversity; avoid overfitting to frontal poses.
- Browser variance: test Chrome/Safari/Firefox; guard WebGL2 features; keep CPU delegate path alive.
