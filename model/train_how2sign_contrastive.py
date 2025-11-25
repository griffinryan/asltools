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
  ap.add_argument("--batch-size", type=int, default=64)
  ap.add_argument("--learning-rate", type=float, default=1e-3)
  ap.add_argument("--text-dim", type=int, default=256)
  ap.add_argument("--emb-dim", type=int, default=256)
  ap.add_argument("--max-len", type=int, default=48, help="Max frames after padding/truncation (must match extraction cap)")
  ap.add_argument("--max-train", type=int, default=0, help="Optional cap on number of training samples (0 = all)")
  ap.add_argument("--max-val", type=int, default=0, help="Optional cap on number of validation samples (0 = all)")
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


def load_split(split_dir: Path, label_to_text: Dict[int, str], max_len: int) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
  npz_files = list(split_dir.glob("*.npz"))
  if not npz_files:
    raise RuntimeError(f"No NPZ files found under {split_dir}")
  sequences: List[np.ndarray] = []
  masks: List[np.ndarray] = []
  texts: List[str] = []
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
    length = min(flat.shape[0], max_len)
    padded = np.zeros((max_len, flat.shape[1]), dtype=np.float32)
    padded[:length] = flat[:length]
    msk = np.zeros((max_len,), dtype=bool)
    msk[:length] = mask[:length]
    sequences.append(padded)
    masks.append(msk)
    texts.append(label_to_text.get(label_id, ""))
  if not sequences:
    raise RuntimeError(f"No labeled sequences found under {split_dir}")
  feats = np.stack(sequences, axis=0)
  msk = np.stack(masks, axis=0)
  return feats, msk, np.array(texts, dtype=object)


def tokenize_text(texts: np.ndarray, vocab: Dict[str, int], max_tokens: int = 32) -> np.ndarray:
  tokenized = np.zeros((len(texts), max_tokens), dtype=np.int32)
  for i, t in enumerate(texts):
    tokens = t.lower().split()
    for j, tok in enumerate(tokens[:max_tokens]):
      tokenized[i, j] = vocab.setdefault(tok, len(vocab) + 1)
  return tokenized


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
  train_feats, train_mask, train_texts = load_split(args.data_root / args.train_split, label_lookup, args.max_len)
  val_feats, val_mask, val_texts = load_split(args.data_root / args.val_split, label_lookup, args.max_len)

  if args.max_train > 0:
    train_feats = train_feats[: args.max_train]
    train_mask = train_mask[: args.max_train]
    train_texts = train_texts[: args.max_train]
  if args.max_val > 0:
    val_feats = val_feats[: args.max_val]
    val_mask = val_mask[: args.max_val]
    val_texts = val_texts[: args.max_val]

  feat_dim = train_feats.shape[2]

  vocab: Dict[str, int] = {}
  train_tokens = tokenize_text(train_texts, vocab)
  val_tokens = tokenize_text(val_texts, vocab)
  max_tokens = train_tokens.shape[1]

  print(
      f"Loaded train {train_feats.shape[0]} samples, val {val_feats.shape[0]} samples; "
      f"feat_dim={feat_dim}, max_len={args.max_len}, vocab={len(vocab)}"
  )

  text_encoder = build_text_encoder(len(vocab) + 1, max_tokens, args.text_dim, args.emb_dim)
  video_encoder = build_video_encoder(feat_dim, args.emb_dim)

  v_inp = keras.Input(shape=train_feats.shape[1:], name="video_in")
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

  def run_epoch(feats, tokens, batch_size):
    losses = []
    for step, i in enumerate(range(0, len(feats), batch_size)):
      v_batch = feats[i : i + batch_size]
      t_batch = tokens[i : i + batch_size]
      loss = train_step(v_batch, t_batch)
      losses.append(loss.numpy().item())
      if step % 200 == 0:
        print(f"  step {step}: loss={losses[-1]:.4f}")
    return float(np.mean(losses))

  for epoch in range(args.epochs):
    train_loss = run_epoch(train_feats, train_tokens, args.batch_size)
    val_loss = run_epoch(val_feats, val_tokens, args.batch_size)
    print(f"Epoch {epoch+1}/{args.epochs} train_loss={train_loss:.4f} val_loss={val_loss:.4f}")

  # Save encoders
  video_encoder.save(args.out_dir / "video_encoder.keras")
  text_encoder.save(args.out_dir / "text_encoder.keras")
  (args.out_dir / "vocab.json").write_text(json.dumps({"vocab": vocab, "max_tokens": max_tokens, "emb_dim": args.emb_dim}))
  print(f"Saved encoders to {args.out_dir}")
  return 0


if __name__ == "__main__":
  raise SystemExit(train_contrastive())
