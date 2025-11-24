"""
Train a lightweight temporal boundary detector (sign start/end) on landmark-derived features.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Iterable, List, Tuple

import numpy as np
import tensorflow as tf
from tensorflow import keras
from tensorflow.keras import layers

try:
  import tensorflowjs as tfjs  # type: ignore
except Exception:  # noqa: BLE001
  tfjs = None


def parse_args() -> argparse.Namespace:
  ap = argparse.ArgumentParser()
  ap.add_argument("--data-root", type=Path, default=Path("data/processed"), help="Processed landmark root")
  ap.add_argument("--out-dir", type=Path, default=Path("model/artifacts/boundary"), help="Output directory for models")
  ap.add_argument("--epochs", type=int, default=5)
  ap.add_argument("--batch-size", type=int, default=8)
  ap.add_argument("--learning-rate", type=float, default=1e-3)
  return ap.parse_args()


def load_sequences(data_root: Path) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
  sequences: List[np.ndarray] = []
  masks: List[np.ndarray] = []
  labels: List[np.ndarray] = []
  npz_files = list(data_root.rglob("*.npz"))
  for npz_path in npz_files:
    data = np.load(npz_path, allow_pickle=True)
    coords: np.ndarray = data["coords"]
    deltas: np.ndarray = data["deltas"]
    mask: np.ndarray = data["mask"]
    label_id = int(data.get("label", -1))
    # Simple heuristic: derive pseudo-boundary from motion; in real training use annotated boundaries.
    speed = np.linalg.norm(deltas[:, :, :2], axis=2).mean(axis=1)
    thr = np.percentile(speed, 80)
    pseudo = (speed > thr).astype(np.int32)  # 1 = active, 0 = idle
    feat = np.concatenate([coords, deltas], axis=2)  # [T, J, 6]
    flat = feat.reshape(feat.shape[0], -1)
    sequences.append(flat)
    masks.append(mask.astype(bool))
    labels.append(pseudo)
  # Pad sequences to max length
  max_len = max(seq.shape[0] for seq in sequences)
  feat_dim = sequences[0].shape[1]
  feats = np.zeros((len(sequences), max_len, feat_dim), dtype=np.float32)
  lbls = np.zeros((len(sequences), max_len), dtype=np.int32)
  msk = np.zeros((len(sequences), max_len), dtype=bool)
  for i, (seq, m, lab) in enumerate(zip(sequences, masks, labels)):
    length = seq.shape[0]
    feats[i, :length] = seq
    lbls[i, :length] = lab
    msk[i, :length] = m[:length]
  return feats, lbls, msk


def make_model(feat_dim: int) -> keras.Model:
  inp = layers.Input(shape=(None, feat_dim))
  x = layers.Masking()(inp)
  x = layers.Conv1D(128, 5, padding="same", activation="relu")(x)
  x = layers.SeparableConv1D(128, 5, padding="same", activation="relu")(x)
  x = layers.Dropout(0.2)(x)
  x = layers.SeparableConv1D(64, 3, padding="same", activation="relu")(x)
  out = layers.Dense(2, activation="softmax")(x)
  model = keras.Model(inputs=inp, outputs=out)
  return model


def main() -> int:
  args = parse_args()
  args.out_dir.mkdir(parents=True, exist_ok=True)

  feats, labels, mask = load_sequences(args.data_root)
  feat_dim = feats.shape[2]
  model = make_model(feat_dim)
  model.compile(
      optimizer=keras.optimizers.Adam(learning_rate=args.learning_rate),
      loss=keras.losses.SparseCategoricalCrossentropy(),
      sample_weight_mode="temporal",
      metrics=["accuracy"],
  )

  sample_weight = mask.astype(np.float32)
  model.fit(
      feats,
      labels,
      sample_weight=sample_weight,
      epochs=args.epochs,
      batch_size=args.batch_size,
      verbose=2,
  )

  keras_path = args.out_dir / "boundary.keras"
  model.save(keras_path)
  print(f"Saved Keras model to {keras_path}")

  if tfjs:
    tfjs_dir = args.out_dir / "tfjs"
    tfjs_dir.mkdir(parents=True, exist_ok=True)
    tfjs.converters.save_keras_model(model, str(tfjs_dir))
    print(f"Saved TF.js model to {tfjs_dir}")

  converter = tf.lite.TFLiteConverter.from_keras_model(model)
  converter.optimizations = [tf.lite.Optimize.DEFAULT]
  tflite_model = converter.convert()
  (args.out_dir / "model.tflite").write_bytes(tflite_model)
  print(f"Saved TFLite model to {args.out_dir/'model.tflite'}")
  meta = {"feat_dim": int(feat_dim)}
  (args.out_dir / "meta.json").write_text(json.dumps(meta, indent=2))
  return 0


if __name__ == "__main__":
  raise SystemExit(main())
