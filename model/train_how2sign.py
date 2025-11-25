"""
Train a full-body sentence encoder/classifier on How2Sign landmarks.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from typing import Dict, List, Tuple

# Default to CPU to avoid Metal/GPU issues on macOS; enable via --allow-gpu.
os.environ.setdefault("CUDA_VISIBLE_DEVICES", "")
os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "2")

import numpy as np
import tensorflow as tf
from tensorflow import keras
from tensorflow.keras import layers


def parse_args() -> argparse.Namespace:
  ap = argparse.ArgumentParser()
  ap.add_argument("--data-root", type=Path, default=Path("data/processed/how2sign"), help="Processed landmark root")
  ap.add_argument("--train-split", type=str, default="train", help="Train split subfolder")
  ap.add_argument("--val-split", type=str, default="validation", help="Validation split subfolder")
  ap.add_argument("--out-dir", type=Path, default=Path("model/artifacts/how2sign"), help="Output directory")
  ap.add_argument("--labels-json", type=Path, default=Path("data/raw/how2sign/labels.json"), help="Labels JSON for export")
  ap.add_argument("--epochs", type=int, default=10)
  ap.add_argument("--batch-size", type=int, default=8)
  ap.add_argument("--learning-rate", type=float, default=1e-3)
  ap.add_argument("--allow-gpu", action="store_true", help="Use GPU if available (disabled by default for stability)")
  ap.add_argument("--skip-tflite", action="store_true", help="Skip TFLite export (useful if converter crashes on this platform)")
  return ap.parse_args()


def load_split(split_dir: Path) -> Tuple[np.ndarray, np.ndarray, np.ndarray, int, List[str]]:
  npz_files = list(split_dir.rglob("*.npz"))
  if not npz_files:
    raise RuntimeError(f"No NPZ files found under {split_dir}")
  sequences: List[np.ndarray] = []
  masks: List[np.ndarray] = []
  labels: List[int] = []
  filenames: List[str] = []
  for npz_path in npz_files:
    data = np.load(npz_path, allow_pickle=True)
    label_id = int(data.get("label", -1))
    if label_id < 0:
      continue
    coords: np.ndarray = data["coords"]
    deltas: np.ndarray = data["deltas"]
    mask: np.ndarray = data["mask"]
    feat = np.concatenate([coords, deltas], axis=2)  # [T, J, 6]
    flat = feat.reshape(feat.shape[0], -1)
    sequences.append(flat)
    masks.append(mask.astype(bool))
    labels.append(label_id)
    filenames.append(npz_path.name)
  if not sequences:
    raise RuntimeError(f"No labeled sequences found under {split_dir}")
  max_len = max(seq.shape[0] for seq in sequences)
  feat_dim = sequences[0].shape[1]
  feats = np.zeros((len(sequences), max_len, feat_dim), dtype=np.float32)
  msk = np.zeros((len(sequences), max_len), dtype=bool)
  for i, (seq, m) in enumerate(zip(sequences, masks)):
    length = seq.shape[0]
    feats[i, :length] = seq
    msk[i, :length] = m[:length]
  labels_arr = np.array(labels, dtype=np.int32)
  return feats, msk, labels_arr, feat_dim, filenames


def make_model(feat_dim: int, num_classes: int) -> Tuple[keras.Model, keras.Model]:
  inp = layers.Input(shape=(None, feat_dim), name="seq")
  x = layers.Masking()(inp)
  # Force non-CuDNN kernels for ONNX export by using recurrent_dropout and reset_after=False.
  x = layers.Bidirectional(
      layers.GRU(
          256,
          return_sequences=True,
          dropout=0.2,
          recurrent_dropout=0.1,
          reset_after=False,
          implementation=2,
          activation="tanh",
          recurrent_activation="sigmoid",
      )
  )(x)
  x = layers.Bidirectional(
      layers.GRU(
          128,
          return_sequences=False,
          dropout=0.2,
          recurrent_dropout=0.1,
          reset_after=False,
          implementation=2,
          activation="tanh",
          recurrent_activation="sigmoid",
      )
  )(x)
  x = layers.Dropout(0.3)(x)
  emb = layers.Dense(256, activation="relu", name="embedding")(x)
  out = layers.Dense(num_classes, activation="softmax", name="logits")(emb)
  model = keras.Model(inputs=inp, outputs=out)
  encoder = keras.Model(inputs=inp, outputs=emb)
  return model, encoder


def maybe_load_labels(labels_json: Path, num_classes: int) -> List[str]:
  if not labels_json.exists():
    return []
  try:
    data = json.loads(labels_json.read_text())
  except Exception:  # noqa: BLE001
    return []
  if isinstance(data, list):
    labels = [str(item.get("transcript", item)) for item in data]
  elif isinstance(data, dict):
    labels = [v for _, v in sorted(((int(k), v) for k, v in data.items()), key=lambda kv: kv[0])]
  else:
    labels = []
  return labels[:num_classes]


def train() -> int:
  args = parse_args()
  args.out_dir.mkdir(parents=True, exist_ok=True)

  if not args.allow_gpu:
    try:
      tf.config.set_visible_devices([], "GPU")
      print("[info] GPU disabled; training on CPU")
    except Exception:  # noqa: BLE001
      pass

  train_feats, train_mask, train_labels, feat_dim, _ = load_split(args.data_root / args.train_split)
  val_feats, val_mask, val_labels, _, _ = load_split(args.data_root / args.val_split)
  num_classes = int(max(train_labels.max(), val_labels.max()) + 1)

  model, encoder = make_model(feat_dim, num_classes)
  model.compile(
      optimizer=keras.optimizers.Adam(learning_rate=args.learning_rate),
      loss=keras.losses.SparseCategoricalCrossentropy(),
      metrics=["accuracy"],
  )

  train_weights = train_mask.astype(np.float32).sum(axis=1)
  val_weights = val_mask.astype(np.float32).sum(axis=1)

  model.fit(
      train_feats,
      train_labels,
      sample_weight=train_weights,
      epochs=args.epochs,
      batch_size=args.batch_size,
      verbose=2,
      validation_data=(val_feats, val_labels, val_weights),
      shuffle=True,
  )

  keras_path = args.out_dir / "how2sign.keras"
  encoder_path = args.out_dir / "encoder.keras"
  model.save(keras_path)
  encoder.save(encoder_path)
  print(f"Saved classifier to {keras_path}")
  print(f"Saved encoder to {encoder_path}")

  if not args.skip_tflite:
    try:
      converter = tf.lite.TFLiteConverter.from_keras_model(model)
      converter.optimizations = [tf.lite.Optimize.DEFAULT]
      tflite_model = converter.convert()
      (args.out_dir / "model.tflite").write_bytes(tflite_model)
      print(f"Saved TFLite model to {args.out_dir/'model.tflite'}")
    except Exception as exc:  # noqa: BLE001
      print(f"[warn] TFLite conversion failed: {exc}")

  labels = maybe_load_labels(args.labels_json, num_classes)
  if labels:
    (args.out_dir / "labels.txt").write_text("\n".join(labels[:num_classes]))
    print(f"Saved labels to {args.out_dir/'labels.txt'}")
  meta = {"feat_dim": int(feat_dim), "num_classes": int(num_classes)}
  (args.out_dir / "meta.json").write_text(json.dumps(meta, indent=2))
  return 0


if __name__ == "__main__":
  raise SystemExit(train())
