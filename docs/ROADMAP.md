# Roadmap

Target: web-delivered, 60 FPS ASL perception stack (hands + face + pose + object context) with a guardrail-first PhraseBuilder and an AvatarEngine that can animate the same model outputs via OpenPose.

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
- Frontend shell: Vite + TypeScript. Strict lint/format; unit tests around math utilities and PhraseBuilder guardrails.
- Tracking layer: unified Tracker interface that can swap between Tasks and Holistic; manages camera, resolution policy, COOP/COEP checks, and exposes SharedArrayBuffer handles when available.
- Worker pipeline: pool for recognition and optional for preprocessing; SharedArrayBuffer ring for landmarks; message schema for metrics/errors. Include auto-restart and load balancing.
- Rendering: WebGL2 renderer with double-buffered typed arrays, BoneManager-style connection mapping, Kalman/EMA toggles, adaptive sampling hooks for face/pose/hands. Leave a switch to experiment with WebGPU later.
- PhraseBuilder guardrails: temporal window with hold/transition validation, multi-channel evidence (hands, mouth, brow, torso orientation), coarticulation filters, per-phrase hysteresis, and safety states before emitting.
- Response layer: model loader for ONNX/TFJS + label metadata, RAG glossary fetcher, and a metatagged prompt schema that can be sent to OpenAI-compatible APIs for full responses.
- AvatarEngine: OpenPose-style target builder that consumes recognizer + PhraseBuilder output and drives a 3D avatar rig with dynamic timing and safety-aware interpolation.
- Telemetry & UX: on-canvas perf HUD + console stream; tasteful UI with start/stop, quality presets, OAuth hooks, debug overlays; accessibility first (keyboard control, color-safe).

## Guardrails & PhraseBuilder direction
- Enforce agreement across modalities (hands + brow/mouth + torso) before emitting; drop/flag if any modality confidence dips.
- Hysteresis and dwell-time thresholds per phrase; configurable windowing for short vs. long phrases.
- Context gates: vocabulary metadata (handedness, facial cues, object references) plus detector context to prevent unsafe/incorrect phrases.
- Safety states: “holding”, “needs-confirmation”, “muted” modes; surface to UI and to the API payload for downstream systems.

## AvatarEngine direction
- Inputs: PhraseBuilder events + RAG/API response; align timing to recognizer window.
- Motion targets: generate OpenPose keyframes (or retarget to GLTF skeleton) with easing and dwell tuned to phrase-level cadence.
- Blend shapes: map brow/mouth flags to facial targets; support fallback “neutral” animation when modality confidence is low.
- Delivery: runs off the main thread when possible; uses the same SharedArrayBuffer-normalized landmarks for latency parity with recognition.

## Roadmap phases
1) Baseline tracker & renderer
   - Keep MediaPipe Tasks + GPU delegate with COOP/COEP checks; verify SAB path + HUD metrics.
   - Stabilize WebGL2 renderer (landmarks + connections) and target 60 FPS on sample feed.
2) Guardrail-ready recognition core
   - Harden LandmarkBuffer + worker loop; add latency/adaptive sampling policies.
   - Implement PhraseBuilder v1: modality gates, hold/transition timers, hysteresis, per-phrase metadata.
   - Add unit tests for PhraseBuilder windows, gating, and drop/emit logic.
3) Response/API bridge
   - Define metatagged prompt schema that packages gloss history, confidence, and safety state for OpenAI-compatible calls.
   - Wire RAG glossary enrichment and response templating; add clear redaction/abstain paths.
   - Plumb HUD/UI to display API latency, guardrail state, and current context.
4) AvatarEngine + animation stack
   - Build OpenPose target generator; map PhraseBuilder output to timed keyframes with easing profiles.
   - Prototype 3D avatar rig + blend shapes; add safety-aware fallback animation.
   - Sync AvatarEngine timing with recognizer window and response text for lip/hand coordination.
5) Data/audio expansion
   - Add audio input -> speech recognizer hook for non-ASL speakers feeding PhraseBuilder prompts.
   - Dataset ingestion + training scripts (How2Sign, ASL Citizen, custom captures); quantized exports and regression clips.
   - Object/context detector cadence + fusion into PhraseBuilder for referential signs.
6) Productization & hardening
   - OAuth/session flow for protected endpoints; rate limits and privacy toggles.
   - Resilience: worker restart, CPU delegate fallback, record/replay perf harness.
   - UI refinement, accessibility, localization scaffolding; PWA + hosting notes with COOP/COEP.

## Immediate next steps
- Finalize guardrail requirements and PhraseBuilder metadata (handedness, facial cues, hold times).
- Add PhraseBuilder unit tests and HUD surfacing for guardrail state.
- Define API payload schema (metatagged prompt + safety flags) and client stub for OpenAI-compatible calls.
- Draft AvatarEngine interface: inputs from PhraseBuilder/RAG, outputs as OpenPose keyframes + blend shape cues.
- Verify TasksTracker + renderer at 60 FPS with SAB path; document COOP/COEP deployment recipe.

## Risks & mitigations
- SharedArrayBuffer availability: ship COOP/COEP guidance, fallback to structured clone with reduced FPS.
- Model size/perf: prefer quantized TFJS models; keep sequence length configurable; benchmark per target device class.
- Data quality: enforce preprocessing scripts, train/val/test splits, and signer diversity; avoid overfitting to frontal poses.
- Browser variance: test Chrome/Safari/Firefox; guard WebGL2 features; keep CPU delegate path alive.
