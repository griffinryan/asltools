PY ?= python3
RAW_BASE ?= data/raw
RAW_ROOT ?= $(RAW_BASE)/how2sign
PROC_ROOT ?= data/processed/how2sign
OUT_DIR ?= model/artifacts/how2sign
ONNX ?= public/models/how2sign.onnx
LABELS_TXT ?= public/models/how2sign-labels.txt
INDEX_DIR ?= public/models/how2sign_index
EXTRACT_FLAGS ?= --fps 25 --max-frames 256

MANIFEST_CSV := $(RAW_ROOT)/labels.csv
MANIFEST_JSON := $(RAW_ROOT)/labels.json
KERAS_MODEL := $(OUT_DIR)/how2sign.keras
ENCODER := $(OUT_DIR)/encoder.keras

.PHONY: manifest extract-train extract-validation extract-test train export index all

manifest:
	$(PY) model/build_how2sign_manifest.py --raw-root $(RAW_ROOT)

extract-train: manifest
	$(PY) model/extract_landmarks.py --raw-root $(RAW_BASE) --out-root data/processed --dataset how2sign --split train --label-csv $(MANIFEST_CSV) $(EXTRACT_FLAGS)

extract-validation: manifest
	$(PY) model/extract_landmarks.py --raw-root $(RAW_BASE) --out-root data/processed --dataset how2sign --split validation --label-csv $(MANIFEST_CSV) $(EXTRACT_FLAGS)

extract-test: manifest
	$(PY) model/extract_landmarks.py --raw-root $(RAW_BASE) --out-root data/processed --dataset how2sign --split test --label-csv $(MANIFEST_CSV) $(EXTRACT_FLAGS)

train: extract-train extract-validation
	$(PY) model/train_how2sign.py --data-root $(PROC_ROOT) --train-split train --val-split validation --out-dir $(OUT_DIR) --labels-json $(MANIFEST_JSON)

export: train
	$(PY) model/export_onnx.py --keras-path $(KERAS_MODEL) --labels $(MANIFEST_JSON) --out-onnx $(ONNX) --out-labels $(LABELS_TXT)

index: train
	$(PY) model/build_how2sign_index.py --data-root $(PROC_ROOT) --splits train,validation --labels-csv $(MANIFEST_CSV) --labels-json $(MANIFEST_JSON) --encoder-path $(ENCODER) --out-dir $(INDEX_DIR)

all: export index
