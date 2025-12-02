# ASL Tools (next-gen)

High-performance, WebGL2-first ASL perception stack inspired by the previous `janietools` prototype. The goal is a clean, measurable pipeline that pairs MediaPipe’s latest tasks with our own PhraseBuilder logic for reliable ASL phrase detection at 60 FPS. Foundational model for true visual recognition.

## What we are building
- Ultra-smooth holistic tracking (hands, face, pose) with MediaPipe Tasks and our own WebGL2 renderer.
- Worker-driven inference and filtering (SharedArrayBuffer where available) to keep the main thread free for UI.
- PhraseBuilder that fuses temporal handshapes, mouth/eyebrow cues, and body pose into confident ASL units.
- Extensible vocabulary and dataset hooks (How2Sign, ASL Citizen, custom captures) with reproducible preprocessing.
- Tasteful UI/UX: minimal chrome, clear state, and tooling to debug timing/latency.

## Why this is different
- Lessons from `janietools`: zero-copy shared buffers, Kalman smoothing, adaptive sampling, and GPU-friendly landmark packing will be reused without the legacy noise.
- MediaPipe roadmap aware: modern Tasks (Hand/Pose/Face/Detector) with WebAssembly + WebGL backends, fallbacks for Holistic where it is still stronger.
- Designed for future WebGPU/mesh shaders while shipping a performant WebGL2 baseline.

## Getting started
- Dev server: `npm install` then `npm run dev` (Vite).
- Entry points: `index.html` + `src/main.ts`.
- Core scaffolding: `src/core/app.ts`, `src/tracking/mediapipe-tasks-tracker.ts`, `src/rendering/renderer.ts`, `src/rendering/hud.ts`.
- Vocabulary schema: `src/vocab/schema.ts` with sample entries in `src/vocab/sample.ts`.

## Status
Scaffolding is in place with UI shell, tracker/renderer stubs, and HUD wiring. No MediaPipe or inference code has been ported yet—follow `docs/ROADMAP.md` for the phased plan.

## Training a How2Sign model (contrastive + logits)

We keep the full training/export pipeline under `model/`. On Apple Silicon:

```bash
# create venv
uv venv .venv && source .venv/bin/activate
uv pip install -r model/requirements.txt

# end-to-end: manifest -> extract -> train -> export encoder + logits -> index
make -C model all
```

Key outputs (written to `public/models/` for the webapp):
- `how2sign.onnx` + `how2sign-labels.txt`: classifier logits for gloss IDs (webapp worker expects this).
- `how2sign-encoder.onnx`: contrastive encoder for embeddings.
- `how2sign_index/{embeddings.npy,label_ids.npy,meta.json}`: retrieval index for RAG/SignX.

Artifacts stay under `model/artifacts/how2sign_contrastive/` for reuse. See `model/README.md` for details and a `small` target to sanity check with fewer samples/epochs.
