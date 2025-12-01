"""
Minimal extractor for How2Sign OpenPose JSON -> runtime NPZ features.
If processed NPZ files already exist, it will skip reprocessing.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np


def parse_args() -> argparse.Namespace:
  ap = argparse.ArgumentParser()
  ap.add_argument("--raw-root", type=Path, default=Path("data/raw"), help="Raw data root containing how2sign/")
  ap.add_argument("--out-root", type=Path, default=Path("data/processed"), help="Output processed root")
  ap.add_argument("--dataset", type=str, default="how2sign", help="Dataset name (subfolder under raw/processed)")
  ap.add_argument("--split", type=str, default="train", help="Split name (train/validation/test)")
  ap.add_argument("--label-csv", type=Path, default=Path("data/raw/how2sign/labels.csv"), help="CSV manifest with filename/label_id")
  ap.add_argument("--fps", type=int, default=25, help="Target FPS (unused placeholder)")
  ap.add_argument("--max-frames", type=int, default=256, help="Max frames to keep per clip")
  ap.add_argument("--use-openpose-json", action="store_true", help="Use OpenPose JSON inputs (default)")
  return ap.parse_args()


def read_manifest(label_csv: Path, split: str) -> List[Dict[str, str]]:
  import csv

  rows: List[Dict[str, str]] = []
  with label_csv.open() as f:
    reader = csv.DictReader(f)
    for row in reader:
      if row.get("split") == split:
        rows.append(row)
  return rows


def parse_keypoints(arr: List[float]) -> np.ndarray:
  pts = np.array(arr, dtype=np.float32).reshape(-1, 3)
  return pts


def load_clip(json_dir: Path, max_frames: int) -> Tuple[np.ndarray, np.ndarray]:
  frames = sorted(json_dir.glob("*_keypoints.json"))
  frames = frames[:max_frames]
  coords_list: List[np.ndarray] = []
  for jf in frames:
    data = json.loads(jf.read_text())
    people = data.get("people", [])
    if not people:
      continue
    person = people[0]
    pose = parse_keypoints(person.get("pose_keypoints_2d", []))
    lhand = parse_keypoints(person.get("hand_left_keypoints_2d", []))
    rhand = parse_keypoints(person.get("hand_right_keypoints_2d", []))
    face = parse_keypoints(person.get("face_keypoints_2d", []))
    combined = np.concatenate([pose, lhand, rhand, face], axis=0) if face.size else np.concatenate([pose, lhand, rhand], axis=0)
    coords_list.append(combined)

  if not coords_list:
    return np.zeros((0, 1, 3), dtype=np.float32), np.zeros((0,), dtype=np.bool_)

  coords = np.stack(coords_list, axis=0)
  # Normalize per-frame: center/scale by bounding box.
  coords_norm = []
  for frame in coords:
    xy = frame[:, :2]
    valid = xy[:, 0] > 0
    if not np.any(valid):
      coords_norm.append(np.zeros_like(frame))
      continue
    min_xy = xy[valid].min(axis=0)
    max_xy = xy[valid].max(axis=0)
    scale = max(1e-3, float(max(max_xy - min_xy)))
    centered = (xy - (min_xy + max_xy) / 2.0) / scale
    out = np.stack([centered[:, 0], centered[:, 1], frame[:, 2]], axis=1)
    coords_norm.append(out)
  coords = np.stack(coords_norm, axis=0)
  mask = np.ones((coords.shape[0],), dtype=np.bool_)
  return coords, mask


def save_npz(out_path: Path, coords: np.ndarray, mask: np.ndarray, label_id: int) -> None:
  deltas = np.zeros_like(coords)
  if len(coords) > 1:
    deltas[1:] = coords[1:] - coords[:-1]
  out_path.parent.mkdir(parents=True, exist_ok=True)
  np.savez_compressed(out_path, coords=coords, deltas=deltas, mask=mask, label=label_id)


def main() -> int:
  args = parse_args()
  manifest = read_manifest(args.label_csv, args.split)
  out_split_dir = args.out_root / args.dataset / args.split
  out_split_dir.mkdir(parents=True, exist_ok=True)

  for row in manifest:
    filename = row["filename"]
    label_id = int(row["label_id"])
    sentence_name = filename.replace(".mp4", "")
    json_dir = args.raw_root / args.dataset / args.split / "json" / sentence_name
    out_npz = out_split_dir / f"{sentence_name}.npz"
    if out_npz.exists():
      continue
    if not json_dir.exists():
      print(f"[warn] missing json dir {json_dir}, skipping")
      continue
    coords, mask = load_clip(json_dir, args.max_frames)
    if coords.shape[0] == 0:
      print(f"[warn] no frames parsed for {sentence_name}, skipping")
      continue
    save_npz(out_npz, coords, mask, label_id)
  print(f"Finished split {args.split} into {out_split_dir}")
  return 0


if __name__ == "__main__":
  raise SystemExit(main())
