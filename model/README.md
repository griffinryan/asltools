## How2Sign pipeline (data → landmarks → training → export)

This folder now targets How2Sign end-to-end for Apple Silicon: ingest realigned CSVs, extract MediaPipe landmarks (pose+hands+face), train a sentence-level encoder, export ONNX, and build a retrieval index.

### Prereqs (Apple Silicon-friendly)
- Python 3.10+; `ffmpeg` on PATH.
- Install deps with `uv pip install -r model/requirements.txt` (uses `tensorflow-macos` + `tensorflow-metal`).
- `huggingface_hub` included for WLASL fallback but unused in this flow.

### Raw data layout
```
data/raw/how2sign/
  train.csv
  validation.csv
  test.csv
  train/
    video/*.mp4
    json/<SENTENCE_NAME>/*_keypoints.json
  validation/
    video/*.mp4
    json/<SENTENCE_NAME>/*_keypoints.json
  test/
    video/*.mp4
    json/<SENTENCE_NAME>/*_keypoints.json
  train-original.csv (optional fallback)
  validation-original.csv (optional fallback)
  test-original.csv (optional fallback)
```

### Pipeline (OpenPose keypoints → runtime layout)
```bash
# 0) venv + deps (Apple Silicon)
uv venv .venv && source .venv/bin/activate
uv pip install -r model/requirements.txt

# 1) Run the pipeline via Makefile (manifest -> extract -> train -> export -> index)
make -C model all

# Or step-by-step:
make -C model manifest
make -C model extract-train extract-validation  # add extract-test if needed
make -C model train        # add TRAIN_EXTRA_ARGS="--allow-gpu" to enable GPU if desired
make -C model export
make -C model index

# Contrastive (RAG-friendly) pipeline:
make -C model manifest
make -C model extract-train extract-validation
make -C model train-contrastive                 # add CONTRASTIVE_EXTRA_ARGS="--epochs 5 --max-train 2000 --max-val 500" for a quick smoke
make -C model export-encoder                    # exports video encoder ONNX for webapp
make -C model index-contrastive                 # builds retrieval index with encoder
```

### Outputs
- Processed landmarks: `data/processed/how2sign/{train,validation,test}/*.npz` with `coords, deltas, mask, label, meta`.
- Classification (legacy): `model/artifacts/how2sign/{how2sign.keras, encoder.keras, labels.txt, meta.json}`; ONNX: `public/models/how2sign.onnx`.
- Contrastive (RAG): `model/artifacts/how2sign_contrastive/{video_encoder.keras, text_encoder.keras, vocab.json}`; ONNX: `public/models/how2sign-encoder.onnx`; Index: `public/models/how2sign_index/{embeddings.npy,label_ids.npy,meta.json}`.

### Notes
- Realigned CSVs are primary; `--use-original-fallback` in `build_how2sign_manifest.py` will fall back to `*-original.csv` for missing assets.
- Extraction defaults to the provided OpenPose keypoints (no MediaPipe decode needed) and maps body25 + hands into the runtime pose+hands layout with shoulder-centered normalization.
- Boundary detection is omitted since clips are sentence-level; add back only if you need over-trim/under-trim robustness.
- Keep frame caps and normalization consistent with the extraction script for best web runtime parity.
- Training runs on CPU by default for stability on Apple Silicon; pass `TRAIN_EXTRA_ARGS="--allow-gpu"` or `CONTRASTIVE_EXTRA_ARGS="--allow-gpu"` to try GPU (metal).
- Classification model uses GRUs configured to avoid CuDNN kernels so ONNX export succeeds. Prefer the contrastive pipeline for RAG/retrieval use cases.
