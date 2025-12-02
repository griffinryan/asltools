## How2Sign pipeline (data → landmarks → training → export)

This folder rebuilds the end-to-end pipeline for How2Sign on Apple Silicon: ingest realigned CSVs, extract OpenPose landmarks, train a sentence-level contrastive encoder, train a classifier head for gloss logits, export ONNX, and build a retrieval index.

### Prereqs (Apple Silicon-friendly)
- Python 3.10+; `ffmpeg` on PATH (for any future video ops; not required for current extractor).
- Install deps with `uv pip install -r model/requirements.txt` (uses `tensorflow-macos` + `tensorflow-metal` where available).

### Raw data layout
```
data/raw/how2sign/
  train.csv
  validation.csv
  test.csv
  train/
    video/*.mp4
    json/<SENTENCE_NAME>/*_keypoints.json   # OpenPose body+hands+face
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

### Pipeline (one command)
```bash
# 0) venv + deps
uv venv .venv && source .venv/bin/activate
uv pip install -r model/requirements.txt

# 1) End-to-end (manifest -> extract -> train -> export -> index -> classifier)
make -C model all
```

Step-by-step targets:
```bash
make -C model manifest                      # build labels.csv/.json
make -C model extract-train extract-validation  # process JSON -> NPZ
make -C model train-contrastive             # train video encoder (contrastive)
make -C model export-encoder                # export encoder ONNX (embeddings)
make -C model index-contrastive             # build retrieval index
make -C model train-contrastive-classifier  # train softmax head on encoder
make -C model export-contrastive-classifier # export logits ONNX + labels
```

### Outputs
- Processed landmarks: `data/processed/how2sign/{train,validation,test}/*.npz` with `coords, deltas, mask, label`.
- Contrastive (RAG): `model/artifacts/how2sign_contrastive/{video_encoder.keras,text_encoder.keras,vocab.json}`; ONNX: `public/models/how2sign-encoder.onnx`; Index: `public/models/how2sign_index/{embeddings.npy,label_ids.npy,meta.json}`.
- Classification (gloss logits): `model/artifacts/how2sign_contrastive/classifier.keras`; ONNX logits: `public/models/how2sign.onnx`; Labels: `public/models/how2sign-labels.txt`.

### Notes
- Manifest filters out entries whose JSON directories are missing to avoid empty samples.
- Extraction is OpenPose JSON → normalized coords; if NPZ files already exist the extractor skips them.
- Contrastive runs on CPU by default for stability on Apple Silicon; pass `CONTRASTIVE_EXTRA_ARGS="--allow-gpu"` (not currently wired) or reduce epochs with `small` target for smoke tests.
- The classifier head reuses the trained encoder; fine-tune by adding `--unfreeze-base` to `CLASSIFIER_EXTRA_ARGS`.

### Small / smoke run
```bash
make -C model small
```

### Cleaning
```bash
make -C model clean-artifacts
```
