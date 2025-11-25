PY ?= python3
ROOT := $(abspath $(dir $(lastword $(MAKEFILE_LIST)))/..)
RAW_BASE ?= $(ROOT)/data/raw
RAW_ROOT ?= $(RAW_BASE)/how2sign
PROC_ROOT ?= $(ROOT)/data/processed/how2sign
OUT_DIR ?= $(ROOT)/model/artifacts/how2sign
ONNX ?= $(ROOT)/public/models/how2sign.onnx
LABELS_TXT ?= $(ROOT)/public/models/how2sign-labels.txt
INDEX_DIR ?= $(ROOT)/public/models/how2sign_index
EXTRACT_FLAGS ?= --fps 25 --max-frames 256
EXTRACT_MODE ?= --use-openpose-json
TRAIN_EXTRA_ARGS ?=
CONTRASTIVE_EXTRA_ARGS ?=

MANIFEST_CSV := $(RAW_ROOT)/labels.csv
MANIFEST_JSON := $(RAW_ROOT)/labels.json
KERAS_MODEL := $(OUT_DIR)/how2sign.keras
ENCODER := $(OUT_DIR)/encoder.keras

.PHONY: manifest extract-train extract-validation extract-test train export index
.PHONY: train-contrastive export-encoder index-contrastive all

manifest:
	$(PY) $(ROOT)/model/build_how2sign_manifest.py --raw-root $(RAW_ROOT)

extract-train: manifest
	$(PY) $(ROOT)/model/extract_landmarks.py --raw-root $(RAW_BASE) --out-root $(ROOT)/data/processed --dataset how2sign --split train --label-csv $(MANIFEST_CSV) $(EXTRACT_MODE) $(EXTRACT_FLAGS)

extract-validation: manifest
	$(PY) $(ROOT)/model/extract_landmarks.py --raw-root $(RAW_BASE) --out-root $(ROOT)/data/processed --dataset how2sign --split validation --label-csv $(MANIFEST_CSV) $(EXTRACT_MODE) $(EXTRACT_FLAGS)

extract-test: manifest
	$(PY) $(ROOT)/model/extract_landmarks.py --raw-root $(RAW_BASE) --out-root $(ROOT)/data/processed --dataset how2sign --split test --label-csv $(MANIFEST_CSV) $(EXTRACT_MODE) $(EXTRACT_FLAGS)

train: extract-train extract-validation
	$(PY) $(ROOT)/model/train_how2sign.py --data-root $(PROC_ROOT) --train-split train --val-split validation --out-dir $(OUT_DIR) --labels-json $(MANIFEST_JSON) $(TRAIN_EXTRA_ARGS)

export: train
	$(PY) $(ROOT)/model/export_onnx.py --keras-path $(KERAS_MODEL) --labels $(MANIFEST_JSON) --out-onnx $(ONNX) --out-labels $(LABELS_TXT)

index: train
	$(PY) $(ROOT)/model/build_how2sign_index.py --data-root $(PROC_ROOT) --splits train,validation --labels-csv $(MANIFEST_CSV) --labels-json $(MANIFEST_JSON) --encoder-path $(ENCODER) --out-dir $(INDEX_DIR)

train-contrastive: extract-train extract-validation
	$(PY) $(ROOT)/model/train_how2sign_contrastive.py --data-root $(PROC_ROOT) --train-split train --val-split validation --out-dir $(ROOT)/model/artifacts/how2sign_contrastive --labels-json $(MANIFEST_JSON) $(CONTRASTIVE_EXTRA_ARGS)

export-encoder: train-contrastive
	$(PY) $(ROOT)/model/export_onnx.py --keras-path $(ROOT)/model/artifacts/how2sign_contrastive/video_encoder.keras --labels $(MANIFEST_JSON) --out-onnx $(ROOT)/public/models/how2sign-encoder.onnx --out-labels $(ROOT)/public/models/how2sign-labels.txt

index-contrastive: train-contrastive
	$(PY) $(ROOT)/model/build_how2sign_index.py --data-root $(PROC_ROOT) --splits train,validation --labels-csv $(MANIFEST_CSV) --labels-json $(MANIFEST_JSON) --encoder-path $(ROOT)/model/artifacts/how2sign_contrastive/video_encoder.keras --out-dir $(ROOT)/public/models/how2sign_index

# Default "all" runs the contrastive (RAG) pipeline end-to-end.
all: export-encoder index-contrastive

# Small pipeline with reduced dataset caps (override as needed)
.PHONY: small
small:
	$(MAKE) -C $(ROOT)/model manifest
	$(MAKE) -C $(ROOT)/model extract-train extract-validation
	$(MAKE) -C $(ROOT)/model train-contrastive CONTRASTIVE_EXTRA_ARGS="--epochs 1 --max-train 2000 --max-val 500 $(CONTRASTIVE_EXTRA_ARGS)"
	$(MAKE) -C $(ROOT)/model export-encoder
	$(MAKE) -C $(ROOT)/model index-contrastive
