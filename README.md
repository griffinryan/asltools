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

## Training a lightweight ASL model (offline, WLASL)

We keep the training/export pipeline under `model/` so the webapp stays lean. On an Apple Silicon MacBook Pro (M3 Pro), you can train a small WLASL-based classifier and export ONNX for the browser:

```bash
# create venv
uv venv .venv && source .venv/bin/activate
uv pip install -r model/requirements.txt

# download metadata (add/mirror mp4 URLs to data/raw/wlasl/videos.txt)
bash model/download_data.sh --targets wlasl

# build WLASL label manifest (labels.csv + labels.json)
python model/build_wlasl_manifest.py

# extract landmarks with MediaPipe
python model/extract_landmarks.py \
  --raw-root data/raw \
  --out-root data/processed \
  --fps 25 \
  --max-frames 256 \
  --dataset wlasl \
  --label-csv data/raw/wlasl/labels.csv

# train the sign classifier (light BiLSTM)
python model/train_sign.py \
  --data-root data/processed \
  --out-dir model/artifacts/sign \
  --labels-json data/raw/wlasl/labels.json

# export to ONNX + labels for the web runtime
python model/export_onnx.py \
  --keras-path model/artifacts/sign/sign.keras \
  --labels data/raw/wlasl/labels.json \
  --out-onnx public/models/asl-student.onnx \
  --out-labels public/models/asl-labels.txt
```

Notes:
- On Apple Silicon, if TensorFlow does not pull a metal build automatically, install `tensorflow-macos` before running.
- Keep the exported model small (<8–10 MB) for the browser; the exporter uses default quantization in TFLite and tf2onnx for ONNX.
- The web app reads `public/models/asl-student.onnx` + `public/models/asl-labels.txt`; if you change labels, update `DEFAULT_LABELS` in `src/core/app.ts` or pass labels via recognizer config.
- See `model/README.md` for deeper details, boundary detector training, and dataset notes.
