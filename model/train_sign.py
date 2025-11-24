"""
Train a lightweight sign classifier on landmark sequences.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import List, Tuple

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
  ap.add_argument("--out-dir", type=Path, default=Path("model/artifacts/sign"), help="Output directory")
  ap.add_argument("--labels-json", type=Path, default=None, help="Optional labels.json to export gloss list")
  ap.add_argument("--epochs", type=int, default=10)
  ap.add_argument("--batch-size", type=int, default=8)
  ap.add_argument("--learning-rate", type=float, default=1e-3)
  return ap.parse_args()


def load_sequences(data_root: Path) -> Tuple[np.ndarray, np.ndarray, np.ndarray, List[int]]:
  sequences: List[np.ndarray] = []
  masks: List[np.ndarray] = []
  labels: List[int] = []
  npz_files = list(data_root.rglob("*.npz"))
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
  if not sequences:
    raise RuntimeError("No labeled sequences found. Ensure labels are present in NPZ files.")
  max_len = max(seq.shape[0] for seq in sequences)
  feat_dim = sequences[0].shape[1]
  feats = np.zeros((len(sequences), max_len, feat_dim), dtype=np.float32)
  msk = np.zeros((len(sequences), max_len), dtype=bool)
  for i, (seq, m) in enumerate(zip(sequences, masks)):
    length = seq.shape[0]
    feats[i, :length] = seq
    msk[i, :length] = m[:length]
  labels_arr = np.array(labels, dtype=np.int32)
  return feats, msk, labels_arr, feat_dim


def make_model(feat_dim: int, num_classes: int) -> keras.Model:
  inp = layers.Input(shape=(None, feat_dim))
  x = layers.Masking()(inp)
  x = layers.Bidirectional(layers.LSTM(256, return_sequences=True))(x)
  x = layers.Bidirectional(layers.LSTM(128, return_sequences=True))(x)
  x = layers.GlobalAveragePooling1D()(x)
  x = layers.Dropout(0.3)(x)
  out = layers.Dense(num_classes, activation="softmax")(x)
  model = keras.Model(inputs=inp, outputs=out)
  return model


def main() -> int:
  args = parse_args()
  args.out_dir.mkdir(parents=True, exist_ok=True)

  feats, mask, labels, feat_dim = load_sequences(args.data_root)
  num_classes = int(labels.max() + 1)
  model = make_model(feat_dim, num_classes)
  model.compile(
      optimizer=keras.optimizers.Adam(learning_rate=args.learning_rate),
      loss=keras.losses.SparseCategoricalCrossentropy(),
      metrics=["accuracy"],
  )

  sample_weight = mask.astype(np.float32).sum(axis=1)
  model.fit(
      feats,
      labels,
      sample_weight=sample_weight,
      epochs=args.epochs,
      batch_size=args.batch_size,
      verbose=2,
      validation_split=0.1,
      shuffle=True,
  )

  keras_path = args.out_dir / "sign.keras"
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

  meta = {"feat_dim": int(feat_dim), "num_classes": int(num_classes)}
  (args.out_dir / "meta.json").write_text(json.dumps(meta, indent=2))

  # Save label list if provided.
  if args.labels_json and args.labels_json.exists():
    try:
      raw_labels = json.loads(args.labels_json.read_text())
      if isinstance(raw_labels, dict):
        label_list = [raw_labels.get(str(i), f"label_{i}") for i in range(num_classes)]
      elif isinstance(raw_labels, list):
        label_list = [str(x) for x in raw_labels]
      else:
        label_list = []
      if label_list:
        (args.out_dir / "labels.txt").write_text("\n".join(label_list))
        print(f"Saved labels to {args.out_dir/'labels.txt'}")
    except Exception as exc:  # noqa: BLE001
      print(f"[warn] could not parse labels_json: {exc}")
  return 0


if __name__ == "__main__":
  raise SystemExit(main())
