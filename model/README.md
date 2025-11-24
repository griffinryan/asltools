## Model pipeline (data → landmarks → training → export)

This folder keeps the offline pipelines so we can download datasets, extract landmarks, and train/export light models without touching `src/` until artifacts are ready.

### Prereqs
- Python 3.10+ recommended.
- `ffmpeg` available on PATH (decode videos, downsample).
- `bash`, `curl`, `unzip`.
- (Optional GPU) NVIDIA/CUDA for faster TF training; otherwise CPU works, slower.

### Quickstart
```bash
# with uv (preferred)
uv venv .venv
source .venv/bin/activate
uv pip install -r model/requirements.txt

# alternatively, plain venv/pip:
# python -m venv .venv && source .venv/bin/activate
# pip install -r model/requirements.txt

# 1) Download datasets (pick targets to keep downloads lean)
#    WLASL uses Hugging Face by default (Voxel51/WLASL); set WLASL_HF_REPO to override.
bash model/download_data.sh --targets wlasl,fingerspelling,sample

# 2) Build WLASL label manifest (labels.csv + labels.json)
python model/build_wlasl_manifest.py

# 3) Extract landmarks to NPZ/MSGPack
python model/extract_landmarks.py \
  --raw-root data/raw \
  --out-root data/processed \
  --fps 25 \
  --max-frames 256 \
  --dataset wlasl \
  --label-csv data/raw/wlasl/labels.csv

# 4) Train boundary detector (streaming TCN-lite)
python model/train_boundary.py \
  --data-root data/processed \
  --out-dir model/artifacts/boundary

# 5) Train sign classifier (shallow transformer/BiLSTM)
python model/train_sign.py \
  --data-root data/processed \
  --out-dir model/artifacts/sign \
  --labels-json data/raw/wlasl/labels.json

# 6) Export to ONNX for the web runtime (+ labels.txt)
python model/export_onnx.py \
  --keras-path model/artifacts/sign/sign.keras \
  --labels data/raw/wlasl/labels.json \
  --out-onnx public/models/asl-student.onnx \
  --out-labels public/models/asl-labels.txt

# 7) Copy/commit exported models (ONNX/TF.js/TFLite) + vocab/lm JSONs to public/models.
```

### Data layout
- Raw downloads: `data/raw/{wlasl,how2sign,fingerspelling,sample}/...`
- Processed (landmarks): `data/processed/{split}/clip-id.npz` with keys:
  - `coords`: float32 `[T, J, 3]` normalized (root at wrist/neck; scale by shoulder width)
  - `deltas`: float32 `[T, J, 3]` velocity/accel
  - `mask`: bool `[T]`
  - `label`: int gloss id
  - `meta`: JSON-serialized bytes (fps, source clip)
- Artifacts: `model/artifacts/{boundary,sign}/` containing:
  - `model.json`, `weights.bin` (TF.js graph model)
  - `model.tflite` (int8 optional)
  - `vocab.json`, `lm.json` (shared between models)
  - `labels.txt` (ordered class labels for ONNX/web)

### Notes
- Downloads are large; use `--targets sample` first to validate the pipeline.
- WLASL videos are pulled from Hugging Face by default (`Voxel51/WLASL`). Install `huggingface-cli` or `pip install huggingface_hub` before running the downloader; override the mirror with `WLASL_HF_REPO` and `WLASL_HF_REVISION` if desired.
- Kaggle fingerspelling needs `KAGGLE_USERNAME` and `KAGGLE_KEY` env vars set.
- We purposely keep training scripts minimal and light (<5M params) for browser use.
