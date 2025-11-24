"""
Precompute How2Sign embeddings and store a lightweight retrieval index.
"""
from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import tensorflow as tf


def parse_args() -> argparse.Namespace:
  ap = argparse.ArgumentParser()
  ap.add_argument("--data-root", type=Path, default=Path("data/processed/how2sign"), help="Processed landmark root")
  ap.add_argument("--splits", type=str, default="train,validation", help="Comma-separated splits to index")
  ap.add_argument("--labels-csv", type=Path, default=Path("data/raw/how2sign/labels.csv"), help="Manifest CSV with label_ids")
  ap.add_argument("--labels-json", type=Path, default=Path("data/raw/how2sign/labels.json"), help="Optional label metadata")
  ap.add_argument("--encoder-path", type=Path, required=True, help="Trained encoder Keras model (from train_how2sign.py)")
  ap.add_argument("--out-dir", type=Path, default=Path("public/models/how2sign_index"), help="Output directory for index files")
  return ap.parse_args()


def load_labels(labels_csv: Path, labels_json: Path) -> Tuple[Dict[str, int], Dict[int, Dict[str, str]]]:
  id_by_filename: Dict[str, int] = {}
  with labels_csv.open() as f:
    reader = csv.DictReader(f)
    for row in reader:
      id_by_filename[row["filename"]] = int(row["label_id"])

  meta_by_id: Dict[int, Dict[str, str]] = {}
  if labels_json.exists():
    try:
      data = json.loads(labels_json.read_text())
      if isinstance(data, list):
        for item in data:
          if not isinstance(item, dict):
            continue
          lid = int(item.get("label_id", -1))
          if lid >= 0:
            meta_by_id[lid] = item
    except Exception:  # noqa: BLE001
      meta_by_id = {}
  return id_by_filename, meta_by_id


def load_npz_feats(npz_path: Path) -> Tuple[np.ndarray, int]:
  data = np.load(npz_path, allow_pickle=True)
  label_id = int(data.get("label", -1))
  coords: np.ndarray = data["coords"]
  deltas: np.ndarray = data["deltas"]
  feat = np.concatenate([coords, deltas], axis=2)
  flat = feat.reshape(feat.shape[0], -1)
  return flat, label_id


def main() -> int:
  args = parse_args()
  args.out_dir.mkdir(parents=True, exist_ok=True)

  id_by_filename, meta_by_id = load_labels(args.labels_csv, args.labels_json)
  encoder = tf.keras.models.load_model(args.encoder_path)

  split_list = [s.strip() for s in args.splits.split(",") if s.strip()]
  embeddings: List[np.ndarray] = []
  label_ids: List[int] = []
  meta: List[Dict[str, str]] = []

  for split in split_list:
    split_dir = args.data_root / split
    npz_files = list(split_dir.glob("*.npz"))
    if not npz_files:
      print(f"[warn] no NPZ files under {split_dir}")
      continue
    for npz_path in npz_files:
      feats, label_id = load_npz_feats(npz_path)
      fname = npz_path.name.replace(".npz", ".mp4")
      if label_id < 0:
        label_id = id_by_filename.get(fname, -1)
      if label_id < 0:
        continue
      # pad to at least 1 frame if needed
      inp = feats[None, ...].astype(np.float32)
      emb = encoder.predict(inp, verbose=0)[0]
      embeddings.append(emb.astype(np.float32))
      label_ids.append(label_id)
      meta.append(
          {
              "label_id": label_id,
              "filename": fname,
              "split": split,
              "transcript": meta_by_id.get(label_id, {}).get("transcript", ""),
          }
      )

  if not embeddings:
    raise SystemExit("No embeddings generated; check inputs.")

  emb_arr = np.stack(embeddings, axis=0)
  labels_arr = np.array(label_ids, dtype=np.int32)
  np.save(args.out_dir / "embeddings.npy", emb_arr)
  np.save(args.out_dir / "label_ids.npy", labels_arr)
  (args.out_dir / "meta.json").write_text(json.dumps(meta, indent=2))
  print(f"Wrote embeddings to {args.out_dir}, shape={emb_arr.shape}, entries={len(meta)}")
  return 0


if __name__ == "__main__":
  raise SystemExit(main())
