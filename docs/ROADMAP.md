# Roadmap

Target: web-delivered, 60 FPS ASL perception stack with guardrail-first PhraseBuilder output that feeds both OpenAI-compatible responses and an AvatarEngine driven by the same landmarks/glosses.

## Current foundation
- MediaPipe Tasks tracker (GPU) streaming pose/hand/face into a SharedArrayBuffer via `LandmarkBuffer`, surfaced to both renderer and recognizer worker.
- WebGL2 HUD/renderer showing live landmarks, perf metrics, SAB availability, and tracker state.
- ONNX recognizer worker (onnxruntime-web) with adaptive cadence, per-modality quality, and synthetic fallback.
- PhraseBuilder with temporal windows, affect/audio weighting, hand-drop finalization, and guardrail rationales surfaced in the UI.
- ConvAI mic streaming (ElevenLabs signed URL) for two-way speech using the ElevenLabs websocket schema; motion estimator from pose world landmarks; RagHelper glossary/context for top glosses.
- Full How2Sign training/export pipeline (contrastive encoder + classifier logits + retrieval index) emitting `public/models/*` assets.

## MediaPipe practices (kept)
- Prefer MediaPipe Tasks (`HandLandmarker`, `PoseLandmarker`, `FaceLandmarker`) with GPU delegates and SIMD; keep Holistic as a fallback only if synchronization across modalities regresses.
- Host models with COOP/COEP headers for SharedArrayBuffer; lazy-load and warm up on a static frame to stabilize timing.
- Keep world landmarks for depth-aware signing; normalize in workers; track dropped frames and throttle detectors independently when we add more modalities.

## Forward blueprint
- Tracking layer: unified `Tracker` interface to allow future Holistic/WebGPU/WebWorker experiments; keep SAB-first with structured clone fallback.
- Recognition: ONNX-first worker with RAG hooks and explicit payload schema for downstream responders; add health checks and restart on failure.
- Guardrails: richer phrase metadata (handedness, facial cues, sensitivity), multi-modal agreement, hysteresis, and “muted/needs-confirmation” states surfaced to UI/API payloads.
- Response bridge: metatagged prompt schema (gloss history, confidence, safety, context, affect/motion) for OpenAI-compatible APIs; clear abstain/redaction paths.
- AvatarEngine: OpenPose/GLTF target builder consuming PhraseBuilder/RAG output; easing/dwell tuned to phrase cadence; safety-aware fallback animations.
- Tooling: record/replay harness, regression clips, and perf dashboards; Vitest for math/guardrail/unit coverage; accessibility/keyboard-first UI polish.

## Phases
1) Guardrail + payload hardening
   - Expand vocabulary/phrase metadata (handedness, affect requirements, safety sensitivity).
   - Add PhraseBuilder unit tests, regression fixtures, and payload snapshots; expose guardrail state cleanly for downstream consumers.
   - Improve motion/affect signals and tune hysteresis/cooloff defaults for noisy environments.
2) API/responder bridge
   - Define metatagged prompt schema + client stub for OpenAI-compatible calls; stream payloads via fetch/Server-Sent Events.
   - Surface responder latency/errors in the HUD; add redaction/abstain states to the UI and payloads.
3) AvatarEngine + animation stack
   - Generate OpenPose/GLTF targets from PhraseBuilder events with timed easing; map affect/mouth cues to blend shapes.
   - Keep timing aligned with recognizer windows and responder text for lip/hand sync; profile off-main-thread delivery.
4) Recording/replay + perf harness
   - Add record/replay of SAB streams and hypotheses for deterministic debugging; ship sample clips.
   - Perf dashboards (fps, latency histograms, dropped frames) and watchdogs for tracker/worker health.
5) Data/model expansion
   - Add ASL Citizen/custom capture ingestion; quantized exports; regression index for RAG/SignX.
   - Explore additional modalities (object context, segmentation) at lower cadence and fuse into guardrails.
6) Productization
   - OAuth/session flow for protected endpoints; rate limits and privacy toggles.
   - Accessibility/localization polish; PWA + hosting guidance with COOP/COEP.

## Immediate next steps
- Lock the payload schema that combines gloss/phrase stream, guardrail state, affect/motion, transcript, and context for both responder and AvatarEngine.
- Add PhraseBuilder/guardrail unit tests and snapshot fixtures; tune affect/audio weighting defaults with recorded clips.
- Wire responder stub (OpenAI-compatible) and surface latency/errors in the HUD + console payloads.
- Prototype AvatarEngine target builder interface that consumes PhraseBuilder events and RAG context.

## Risks & mitigations
- SharedArrayBuffer availability: continue shipping COOP/COEP guidance and keep structured-clone fallback with reduced FPS.
- Model size/perf: benchmark ONNX vs TFJS, allow sequence length/config tuning per device class, and keep quantized exports ready.
- Data quality: enforce preprocessing hygiene, signer diversity, and train/val/test splits; store regression clips for reproducibility.
- Browser variance: guard WebGL2 features, test Chrome/Safari/Firefox, keep CPU delegate fallback alive.
