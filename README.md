# ASL Tools

Guardrail-first ASL perception and response stack. GPU MediaPipe tracking feeds a SharedArrayBuffer ring buffer, the ONNX recognizer worker scores glosses, PhraseBuilder enforces temporal/affect guardrails, and the WebGL2 HUD renders the same stream the model consumes.

## What works today
- GPU-backed MediaPipe Tasks tracker (hands, face, pose) with SharedArrayBuffer packing and a WebGL2 renderer/HUD running at interactive rates.
- Recognizer worker normalizes landmark windows, runs ONNX (`how2sign.onnx`) or synthetic fallback, and emits gloss hypotheses with per-modality quality + latency.
- PhraseBuilder fuses gloss stream, hand presence, affect, motion, and speech bias; finalizes phrases on hand drop with hysteresis and guardrail rationales.
- OpenAI Realtime websocket mic bridge for two-way speech (PCM16 streaming + transcripts); RagHelper surfaces glossary/context for top glosses.
- Full training/export pipeline for How2Sign (contrastive encoder + classifier logits + index) under `model/`, emitting web-ready assets in `public/models/`.

## System architecture
- Entry shell: `index.html` → `src/main.ts` → `src/core/app.ts` wires tracker, renderer, HUD, recognizer worker, PhraseBuilder, RAG, speech, and motion estimator.
- Tracking: `src/tracking/mediapipe-tasks-tracker.ts` runs MediaPipe Tasks on the GPU, writes landmarks to `LandmarkBuffer` (SAB when available), and exposes presence/affect snapshots.
- Rendering: `src/rendering/renderer.ts` draws pose/hand/face points + connections; `src/rendering/hud.ts` shows FPS, frame time, landmark counts, SAB availability, and tracker state.
- Recognition: `src/recognition/asl-recognizer.worker.ts` consumes the SAB, normalizes windows, runs ONNX via `onnxruntime-web`, and emits `GlossHypothesis` frames; `src/recognition/types.ts` documents the message schema.
- Guardrails/UI: `src/core/phrase-builder.ts` keeps a temporal window with affect/audio weighting and hand-drop finalization; `src/core/phrase-ui.ts` surfaces glosses, phrases, guardrail reasons, mic/mode, motion, and RAG context.
- Audio/context: `src/core/speech.ts` wraps the Web Speech API for transcript biasing; `src/recognition/rag.ts` loads `/rag/asl-lex.json` for lightweight glossary/context enrichment.
- Vocabulary: schema in `src/vocab/schema.ts` and seed data in `src/vocab/sample.ts` for phrase definitions and gloss metadata.

Data path (simplified):
Camera → MediaPipe Tasks → `LandmarkBuffer` (SAB) → {WebGL HUD, recognizer worker} → gloss hypotheses → PhraseBuilder guardrails → Phrase UI + RAG → payload for downstream API/AvatarEngine.

## Run locally
- Install deps: `npm install`
- Dev server: `npm run dev` (Vite, hot reload)
- Typecheck/build: `npm run build`
- Preview build: `npm run preview`

Models are served from `public/models/` by default (`how2sign.onnx`, `how2sign-labels.txt`, `how2sign-encoder.onnx`, `how2sign_index/...`). Enable COOP/COEP headers (or equivalent `<meta>` during local dev) to unlock SharedArrayBuffer; see `src/lib/coop-coep.ts`.

## Realtime audio config
- `VITE_OPENAI_API_KEY` (required): OpenAI API key with Realtime access.
- `VITE_OPENAI_REALTIME_MODEL` (optional): defaults to `gpt-realtime`.
- `VITE_OPENAI_REALTIME_VOICE` (optional): defaults to `shimmer`.
- `VITE_OPENAI_REALTIME_URL` (optional): full websocket URL override for the Realtime endpoint.

## Training pipeline
- Everything lives under `model/` and is Apple Silicon-friendly (TensorFlow Metal + CPU fallbacks). See `model/README.md` for the full walkthrough.
- One-shot run: `uv venv .venv && source .venv/bin/activate && uv pip install -r model/requirements.txt && make -C model all`
- Key artifacts (written to `public/models/`):
  - `how2sign.onnx` + `how2sign-labels.txt`: classifier logits for the web worker.
  - `how2sign-encoder.onnx` + `how2sign_index/{embeddings.npy,label_ids.npy,meta.json}`: contrastive encoder + retrieval index for RAG/SignX.
- Intermediate artifacts stay under `model/artifacts/how2sign_contrastive/`; use `make -C model small` for smoke runs.

## Working with the app
- Use the UI `Start/Stop` controls to toggle tracking/recognition; the HUD shows perf + SAB status.
- Guardrail payloads (mode, affect, motion, transcript, glosses/phrases, safety state) are logged to `console.debug` for downstream API or AvatarEngine integration.
- When hands are absent but audio is present, the app runs in `audio-only` mode; hand return reactivates `asl+audio` guardrails.

## Next steps
We’re ready to build upward: OpenAI-compatible responder bridge, avatar/animation targets, richer vocab + safety metadata, and recording/replay + perf harnesses. See `docs/ROADMAP.md` for the forward plan.
