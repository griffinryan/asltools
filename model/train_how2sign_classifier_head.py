"""
Train a lightweight gloss classifier head on top of the contrastive video encoder.
Outputs a Keras classification model suitable for ONNX export (logits -> gloss).
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from typing import Dict, List, Tuple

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
  ap.add_argument(
      "--encoder-path",
      type=Path,
      default=Path("model/artifacts/how2sign_contrastive/video_encoder.keras"),
      help="Trained video encoder from contrastive pipeline",
  )
  ap.add_argument(
      "--out-model",
      type=Path,
      default=Path("model/artifacts/how2sign_contrastive/classifier.keras"),
      help="Output Keras classification model",
  )
  ap.add_argument("--labels-json", type=Path, default=Path("data/raw/how2sign/labels.json"), help="Labels JSON with transcripts")
  ap.add_argument("--epochs", type=int, default=3)
  ap.add_argument("--batch-size", type=int, default=64)
  ap.add_argument("--learning-rate", type=float, default=1e-3)
  ap.add_argument("--max-len", type=int, default=48, help="Max frames after padding/truncation (must match extraction cap)")
  ap.add_argument("--freeze-base", action="store_true", default=True, help="Freeze encoder weights while training head")
  ap.add_argument("--unfreeze-base", action="store_true", help="Override to fine-tune encoder")
  ap.add_argument("--max-train", type=int, default=0, help="Optional cap on training samples (0 = all)")
  ap.add_argument("--max-val", type=int, default=0, help="Optional cap on validation samples (0 = all)")
  return ap.parse_args()


def load_labels(labels_json: Path) -> Dict[int, str]:
  data = json.loads(labels_json.read_text())
  lookup: Dict[int, str] = {}
  if isinstance(data, list):
    for item in data:
      if isinstance(item, dict):
        lid = int(item.get("label_id", -1))
        if lid >= 0:
          lookup[lid] = item.get("transcript", "")
  elif isinstance(data, dict):
    for k, v in data.items():
      lookup[int(k)] = v
  return lookup


def list_split(split_dir: Path) -> List[Tuple[Path, int]]:
  npz_files = sorted(split_dir.glob("*.npz"))
  entries: List[Tuple[Path, int]] = []
  for npz_path in npz_files:
    data = np.load(npz_path, allow_pickle=True)
    lid = int(data.get("label", -1))
    if lid < 0:
      continue
    entries.append((npz_path, lid))
  return entries


def build_classifier(base: keras.Model, num_labels: int, freeze_base: bool) -> keras.Model:
  base.trainable = not freeze_base
  inp = keras.Input(shape=base.input_shape[1:], name="seq")
  x = base(inp)
  x = layers.Dropout(0.3)(x)
  out = layers.Dense(num_labels, activation="softmax", name="logits")(x)
  return keras.Model(inputs=inp, outputs=out, name="video_classifier")


def train_classifier() -> int:
  args = parse_args()
  freeze_base = args.freeze_base and not args.unfreeze_base

  label_lookup = load_labels(args.labels_json)
  num_labels = len(label_lookup)
  if num_labels == 0:
    raise RuntimeError(f"No labels found in {args.labels_json}")

  train_entries = list_split(args.data_root / args.train_split)
  val_entries = list_split(args.data_root / args.val_split)

  if args.max_train > 0:
    train_entries = train_entries[: args.max_train]
  if args.max_val > 0:
    val_entries = val_entries[: args.max_val]

  if not train_entries or not val_entries:
    raise RuntimeError("No NPZ files found for training/validation.")

  peek = np.load(train_entries[0][0], allow_pickle=True)
  feat_dim = np.concatenate([peek["coords"], peek["deltas"]], axis=2).reshape(peek["coords"].shape[0], -1).shape[1]

  def load_npz_tf(path: tf.Tensor) -> tf.Tensor:
    def _py(path_tensor: tf.Tensor) -> np.ndarray:
      path_str = (
          path_tensor.decode() if isinstance(path_tensor, (bytes, bytearray)) else path_tensor.numpy().decode("utf-8")
      )
      data = np.load(path_str, allow_pickle=True)
      coords: np.ndarray = data["coords"]
      deltas: np.ndarray = data["deltas"]
      feat = np.concatenate([coords, deltas], axis=2)
      flat = feat.reshape(feat.shape[0], -1)
      length = min(flat.shape[0], args.max_len)
      padded = np.zeros((args.max_len, feat_dim), dtype=np.float32)
      if length > 0:
        padded[:length] = flat[:length]
      return padded

    feat = tf.py_function(_py, [path], tf.float32)
    feat.set_shape([args.max_len, feat_dim])
    return feat

  def make_ds(entries: List[Tuple[Path, int]]) -> tf.data.Dataset:
    paths = [str(p) for p, _ in entries]
    labels = [lid for _, lid in entries]
    ds = tf.data.Dataset.from_tensor_slices((paths, labels))
    ds = ds.shuffle(len(paths))
    ds = ds.map(lambda p, l: (load_npz_tf(p), l), num_parallel_calls=tf.data.AUTOTUNE)
    ds = ds.batch(args.batch_size).prefetch(tf.data.AUTOTUNE)
    return ds

  train_ds = make_ds(train_entries)
  val_ds = make_ds(val_entries)

  print(
      f"Loaded train {len(train_entries)} samples, val {len(val_entries)} samples; "
      f"feat_dim={feat_dim}, max_len={args.max_len}, labels={num_labels}"
  )

  base_encoder = keras.models.load_model(args.encoder_path)
  classifier = build_classifier(base_encoder, num_labels, freeze_base)

  classifier.compile(
      optimizer=keras.optimizers.Adam(learning_rate=args.learning_rate),
      loss=keras.losses.SparseCategoricalCrossentropy(),
      metrics=[keras.metrics.SparseCategoricalAccuracy(name="acc")],
  )

  history = classifier.fit(
      train_ds,
      validation_data=val_ds,
      epochs=args.epochs,
  )
  print("Training complete. Final val_acc:", history.history.get("val_acc", [None])[-1])

  args.out_model.parent.mkdir(parents=True, exist_ok=True)
  classifier.save(args.out_model)
  print(f"Saved classifier model to {args.out_model}")
  return 0


if __name__ == "__main__":
  raise SystemExit(train_classifier())
