# ASL Tools (next-gen)

Guardrail-first ASL perception and expression stack. Built for WebGL2 and MediaPipe Tasks, paired with a PhraseBuilder that turns temporal cues into safe, confident phrases and an AvatarEngine that can animate the same model outputs via OpenPose.

## What we are building
- High-fidelity holistic tracking (hands, face, pose) on GPU-backed MediaPipe Tasks with a lean WebGL2 renderer.
- Guardrails + PhraseBuilder: temporal holds, multi-channel evidence (handshape, brow/mouth, torso), and hysteresis so phrasing stays confident and safe.
- API/responder bridge: metatagged prompts (OpenAI-compatible) that use recognizer output + RAG context to return signed/voiced responses.
- AvatarEngine: reuse PhraseBuilder output and retrieved responses to drive a 3D avatar; animate via OpenPose-style targets with dynamic timing.
- Extensible vocabulary/data hooks (How2Sign, ASL Citizen, custom captures) with reproducible preprocessing.
- Tasteful UI/UX and HUD: clear state, perf visibility, and future OAuth-gated sessions for deployability.

## Why this is different
- Guardrail-first pipeline: PhraseBuilder enforces temporal and modality agreement before anything leaves the box.
- Same model, two paths: text/API response on one side, AvatarEngine animation on the other, both informed by the same recognizer window.
- MediaPipe Tasks + GPU delegates by default; SharedArrayBuffer ring buffers keep tracking off the main thread.
- Ready to evolve to WebGPU/mesh shaders without dropping the WebGL2 baseline.

## Architecture snapshot
- Entry: `index.html` mounts `src/main.ts`, which boots `src/core/app.ts`.
- Tracking: `src/tracking/mediapipe-tasks-tracker.ts` writes to SharedArrayBuffer via `LandmarkBuffer`; `src/rendering/renderer.ts` + `src/rendering/hud.ts` visualize.
- Recognition: `src/recognition/asl-recognizer.worker.ts` normalizes frames and runs ONNX (or synthetic) hypotheses; `src/core/phrase-builder.ts` fuses them; `src/recognition/rag.ts` adds lightweight glossary lookups.
- UI shell: `src/core/phrase-ui.ts` presents PhraseBuilder state; `src/lib/coop-coep.ts` ensures COOP/COEP for SAB.
- Vocabulary: schema in `src/vocab/schema.ts`, samples in `src/vocab/sample.ts`.

## Getting started
- Dev server: `npm install` then `npm run dev` (Vite).
- Core scaffolding: `src/core/app.ts`, `src/tracking/mediapipe-tasks-tracker.ts`, `src/rendering/renderer.ts`, `src/rendering/hud.ts`.
- Models: served from `public/models/` (`how2sign.onnx` + labels). Set COOP/COEP headers for SAB.

## Status
- Tracking + HUD + renderer wired; TasksTracker streams pose/hand/face landmarks into SAB.
- Recognizer worker normalizes and infers (or synthesizes) gloss hypotheses; PhraseBuilder sketches temporal matching.
- RAG helper stubs glossary lookup; UI shell shows phrase/confidence with perf metrics.
- AvatarEngine and the metatagged API bridge are next—see `docs/ROADMAP.md`.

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
