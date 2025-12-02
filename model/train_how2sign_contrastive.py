"""
Train a video-text contrastive encoder on How2Sign for retrieval/RAG.
Outputs: video encoder (Keras) + ONNX-ready architecture.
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
  ap.add_argument("--out-dir", type=Path, default=Path("model/artifacts/how2sign_contrastive"), help="Output directory")
  ap.add_argument("--labels-json", type=Path, default=Path("data/raw/how2sign/labels.json"), help="Labels JSON with transcripts")
  ap.add_argument("--epochs", type=int, default=5)
  ap.add_argument("--batch-size", type=int, default=32)
  ap.add_argument("--learning-rate", type=float, default=1e-3)
  ap.add_argument("--text-dim", type=int, default=256)
  ap.add_argument("--emb-dim", type=int, default=256)
  ap.add_argument("--max-len", type=int, default=48, help="Max frames after padding/truncation (must match extraction cap)")
  ap.add_argument("--max-train", type=int, default=0, help="Optional cap on number of training samples (0 = all)")
  ap.add_argument("--max-val", type=int, default=0, help="Optional cap on number of validation samples (0 = all)")
  ap.add_argument("--max-tokens", type=int, default=32, help="Max tokens for text side")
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


def tokenize_text(text: str, vocab: Dict[str, int], max_tokens: int) -> List[int]:
  toks = np.zeros((max_tokens,), dtype=np.int32)
  for j, tok in enumerate(text.lower().split()[:max_tokens]):
    toks[j] = vocab.setdefault(tok, len(vocab) + 1)
  return toks.tolist()


def build_text_encoder(vocab_size: int, max_tokens: int, emb_dim: int, out_dim: int) -> keras.Model:
  inp = layers.Input(shape=(max_tokens,), dtype="int32", name="text_tokens")
  x = layers.Embedding(vocab_size + 1, emb_dim, mask_zero=True)(inp)
  x = layers.GlobalAveragePooling1D()(x)
  x = layers.Dense(out_dim, activation="tanh")(x)
  model = keras.Model(inputs=inp, outputs=x, name="text_encoder")
  return model


def build_video_encoder(feat_dim: int, out_dim: int) -> keras.Model:
  inp = layers.Input(shape=(None, feat_dim), name="seq")
  x = layers.Masking()(inp)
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
  out = layers.Dense(out_dim, activation="tanh", name="video_embedding")(x)
  return keras.Model(inputs=inp, outputs=out, name="video_encoder")


def info_nce_loss(video_emb: tf.Tensor, text_emb: tf.Tensor, temperature: float = 0.07) -> tf.Tensor:
  video_emb = tf.math.l2_normalize(video_emb, axis=1)
  text_emb = tf.math.l2_normalize(text_emb, axis=1)
  logits = tf.matmul(video_emb, text_emb, transpose_b=True) / temperature
  labels = tf.range(tf.shape(logits)[0])
  loss_v2t = tf.nn.sparse_softmax_cross_entropy_with_logits(labels, logits)
  loss_t2v = tf.nn.sparse_softmax_cross_entropy_with_logits(labels, tf.transpose(logits))
  return tf.reduce_mean(loss_v2t + loss_t2v) * 0.5


def train_contrastive() -> int:
  args = parse_args()
  args.out_dir.mkdir(parents=True, exist_ok=True)

  label_lookup = load_labels(args.labels_json)

  def list_split(split: str) -> List[Tuple[Path, int]]:
    npz_files = sorted((args.data_root / split).glob("*.npz"))
    entries: List[Tuple[Path, int]] = []
    for npz_path in npz_files:
      data = np.load(npz_path, allow_pickle=True)
      lid = int(data.get("label", -1))
      if lid < 0:
        continue
      entries.append((npz_path, lid))
    return entries

  train_entries = list_split(args.train_split)
  val_entries = list_split(args.val_split)

  if args.max_train > 0:
    train_entries = train_entries[: args.max_train]
  if args.max_val > 0:
    val_entries = val_entries[: args.max_val]

  if not train_entries or not val_entries:
    raise RuntimeError("No NPZ files found for training/validation.")

  # Peek feature dim from first file.
  peek = np.load(train_entries[0][0], allow_pickle=True)
  feat_dim = np.concatenate([peek["coords"], peek["deltas"]], axis=2).reshape(peek["coords"].shape[0], -1).shape[1]

  # Build vocab from transcripts of labels present.
  vocab: Dict[str, int] = {}
  def build_tokens_for(entries: List[Tuple[Path, int]]) -> List[List[int]]:
    toks: List[List[int]] = []
    for _, lid in entries:
      text = label_lookup.get(lid, "")
      toks.append(tokenize_text(text, vocab, args.max_tokens))
    return toks

  train_tokens_list = build_tokens_for(train_entries)
  val_tokens_list = build_tokens_for(val_entries)
  max_tokens = args.max_tokens

  # Create a tokens lookup table for all label_ids seen.
  max_label_id = max([lid for _, lid in train_entries + val_entries])
  tokens_lookup = np.zeros((max_label_id + 1, max_tokens), dtype=np.int32)
  for (_, lid), toks in zip(train_entries, train_tokens_list):
    tokens_lookup[lid] = toks
  for (_, lid), toks in zip(val_entries, val_tokens_list):
    tokens_lookup[lid] = toks

  tokens_lookup_const = tf.constant(tokens_lookup, dtype=tf.int32)

  def load_npz_tf(path: tf.Tensor, label_id: tf.Tensor):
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
    tokens = tf.gather(tokens_lookup_const, label_id)
    return feat, tokens

  def make_ds(entries: List[Tuple[Path, int]]) -> tf.data.Dataset:
    paths = [str(p) for p, _ in entries]
    labels = [lid for _, lid in entries]
    ds = tf.data.Dataset.from_tensor_slices((paths, labels))
    shuffle_buf = min(len(paths), 2048)
    ds = ds.shuffle(shuffle_buf)
    ds = ds.map(load_npz_tf, num_parallel_calls=tf.data.AUTOTUNE)
    ds = ds.batch(args.batch_size).prefetch(tf.data.AUTOTUNE)
    return ds

  train_ds = make_ds(train_entries)
  val_ds = make_ds(val_entries)

  print(
      f"Loaded train {len(train_entries)} samples, val {len(val_entries)} samples; "
      f"feat_dim={feat_dim}, max_len={args.max_len}, vocab={len(vocab)}"
  )
  print(f"Shuffle buffer: {min(len(train_entries), 2048)}, batch_size={args.batch_size}")

  text_encoder = build_text_encoder(len(vocab) + 1, max_tokens, args.text_dim, args.emb_dim)
  video_encoder = build_video_encoder(feat_dim, args.emb_dim)

  v_inp = keras.Input(shape=(args.max_len, feat_dim), name="video_in")
  t_inp = keras.Input(shape=(max_tokens,), dtype="int32", name="text_in")
  v_emb = video_encoder(v_inp)
  t_emb = text_encoder(t_inp)
  model = keras.Model(inputs=[v_inp, t_inp], outputs=[v_emb, t_emb])

  optimizer = keras.optimizers.Adam(learning_rate=args.learning_rate)

  @tf.function
  def train_step(v_batch, t_batch):
    with tf.GradientTape() as tape:
      v_e, t_e = model([v_batch, t_batch], training=True)
      loss = info_nce_loss(v_e, t_e)
    grads = tape.gradient(loss, model.trainable_variables)
    optimizer.apply_gradients(zip(grads, model.trainable_variables))
    return loss

  def run_epoch(ds: tf.data.Dataset, name: str) -> float:
    losses: List[float] = []
    for step, (v_batch, t_batch) in enumerate(ds):
      loss = train_step(v_batch, t_batch)
      losses.append(float(loss.numpy()))
      if step % 200 == 0:
        print(f"  [{name}] step {step}: loss={losses[-1]:.4f}")
    return float(np.mean(losses)) if losses else float("nan")

  for epoch in range(args.epochs):
    train_loss = run_epoch(train_ds, "train")
    val_loss = run_epoch(val_ds, "val")
    print(f"Epoch {epoch+1}/{args.epochs} train_loss={train_loss:.4f} val_loss={val_loss:.4f}")

  # Save encoders
  video_encoder.save(args.out_dir / "video_encoder.keras")
  text_encoder.save(args.out_dir / "text_encoder.keras")
  (args.out_dir / "vocab.json").write_text(json.dumps({"vocab": vocab, "max_tokens": max_tokens, "emb_dim": args.emb_dim}))
  print(f"Saved encoders to {args.out_dir}")
  return 0


if __name__ == "__main__":
  raise SystemExit(train_contrastive())
