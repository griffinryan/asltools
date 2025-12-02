PY ?= python3
ROOT := $(abspath $(dir $(lastword $(MAKEFILE_LIST)))/..)
RAW_BASE ?= $(ROOT)/data/raw
RAW_ROOT ?= $(RAW_BASE)/how2sign
PROC_ROOT ?= $(ROOT)/data/processed/how2sign
OUT_DIR ?= $(ROOT)/model/artifacts/how2sign
EXTRACT_FLAGS ?= --fps 25 --max-frames 256
EXTRACT_MODE ?= --use-openpose-json
TRAIN_EXTRA_ARGS ?=
CONTRASTIVE_EXTRA_ARGS ?=
CLASSIFIER_EXTRA_ARGS ?=

MANIFEST_CSV := $(RAW_ROOT)/labels.csv
MANIFEST_JSON := $(RAW_ROOT)/labels.json
CONTRASTIVE_DIR := $(ROOT)/model/artifacts/how2sign_contrastive
ENCODER := $(CONTRASTIVE_DIR)/video_encoder.keras
CLASSIFIER := $(CONTRASTIVE_DIR)/classifier.keras
ONNX := $(ROOT)/public/models/how2sign.onnx
LABELS_TXT := $(ROOT)/public/models/how2sign-labels.txt
ENCODER_ONNX := $(ROOT)/public/models/how2sign-encoder.onnx
INDEX_DIR := $(ROOT)/public/models/how2sign_index

.PHONY: manifest extract-train extract-validation extract-test train export index \
	train-contrastive export-encoder index-contrastive \
	train-contrastive-classifier export-contrastive-classifier all small clean-artifacts

manifest:
	$(PY) $(ROOT)/model/build_how2sign_manifest.py --raw-root $(RAW_ROOT)

extract-train: manifest
	$(PY) $(ROOT)/model/extract_landmarks.py --raw-root $(RAW_BASE) --out-root $(ROOT)/data/processed --dataset how2sign --split train --label-csv $(MANIFEST_CSV) $(EXTRACT_MODE) $(EXTRACT_FLAGS)

extract-validation: manifest
	$(PY) $(ROOT)/model/extract_landmarks.py --raw-root $(RAW_BASE) --out-root $(ROOT)/data/processed --dataset how2sign --split validation --label-csv $(MANIFEST_CSV) $(EXTRACT_MODE) $(EXTRACT_FLAGS)

extract-test: manifest
	$(PY) $(ROOT)/model/extract_landmarks.py --raw-root $(RAW_BASE) --out-root $(ROOT)/data/processed --dataset how2sign --split test --label-csv $(MANIFEST_CSV) $(EXTRACT_MODE) $(EXTRACT_FLAGS)

train-contrastive: extract-train extract-validation
	$(PY) $(ROOT)/model/train_how2sign_contrastive.py --data-root $(PROC_ROOT) --train-split train --val-split validation --out-dir $(CONTRASTIVE_DIR) --labels-json $(MANIFEST_JSON) $(CONTRASTIVE_EXTRA_ARGS)

export-encoder: train-contrastive
	$(PY) $(ROOT)/model/export_onnx.py --keras-path $(CONTRASTIVE_DIR)/video_encoder.keras --labels $(MANIFEST_JSON) --out-onnx $(ENCODER_ONNX) --out-labels $(LABELS_TXT)

index-contrastive: train-contrastive
	$(PY) $(ROOT)/model/build_how2sign_index.py --data-root $(PROC_ROOT) --splits train,validation --labels-csv $(MANIFEST_CSV) --labels-json $(MANIFEST_JSON) --encoder-path $(CONTRASTIVE_DIR)/video_encoder.keras --out-dir $(INDEX_DIR)

train-contrastive-classifier: train-contrastive
	$(PY) $(ROOT)/model/train_how2sign_classifier_head.py --data-root $(PROC_ROOT) --train-split train --val-split validation --encoder-path $(CONTRASTIVE_DIR)/video_encoder.keras --out-model $(CLASSIFIER) --labels-json $(MANIFEST_JSON) $(CLASSIFIER_EXTRA_ARGS)

export-contrastive-classifier: train-contrastive-classifier
	$(PY) $(ROOT)/model/export_onnx.py --keras-path $(CLASSIFIER) --labels $(MANIFEST_JSON) --out-onnx $(ONNX) --out-labels $(LABELS_TXT)

# Default runs the full RAG + classifier pipeline end-to-end.
all: export-encoder index-contrastive export-contrastive-classifier

# Small pipeline with reduced caps for smoke tests
.PHONY: small
small:
	$(MAKE) -C $(ROOT)/model manifest
	$(MAKE) -C $(ROOT)/model extract-train extract-validation
	$(MAKE) -C $(ROOT)/model train-contrastive CONTRASTIVE_EXTRA_ARGS="--epochs 1 --max-train 2000 --max-val 500 $(CONTRASTIVE_EXTRA_ARGS)"
	$(MAKE) -C $(ROOT)/model export-encoder
	$(MAKE) -C $(ROOT)/model index-contrastive
	$(MAKE) -C $(ROOT)/model train-contrastive-classifier CLASSIFIER_EXTRA_ARGS="--epochs 1"
	$(MAKE) -C $(ROOT)/model export-contrastive-classifier

.PHONY: clean-artifacts
clean-artifacts:
	rm -rf $(CONTRASTIVE_DIR) $(INDEX_DIR) $(ONNX) $(ENCODER_ONNX) $(LABELS_TXT)
