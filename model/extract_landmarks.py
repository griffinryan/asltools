"""
Extract MediaPipe landmarks from raw ASL clips into NPZ files the runtime models can consume.

Outputs per clip:
  coords: float32 [T, J, 3]  (pose + both hands, normalized)
  deltas: float32 [T, J, 3]  (velocity/accel)
  mask:   bool    [T]
  label:  int     (optional, -1 if unknown)
  meta:   JSON bytes (fps, source path, frame count)
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, List, Optional, Tuple

# Force CPU graph to avoid Metal/GPU graph quirks on macOS.
os.environ.setdefault("MEDIAPIPE_DISABLE_GPU", "1")

import cv2
import mediapipe as mp
import numpy as np
from tqdm import tqdm


POSE_LANDMARKS = 33
HAND_LANDMARKS = 21
JOINTS = POSE_LANDMARKS + HAND_LANDMARKS * 2


@dataclass
class ClipMeta:
  path: Path
  label: int
  start: float
  end: float


def parse_args() -> argparse.Namespace:
  ap = argparse.ArgumentParser()
  ap.add_argument("--raw-root", type=Path, default=Path("data/raw"), help="Raw dataset root")
  ap.add_argument("--out-root", type=Path, default=Path("data/processed"), help="Output root for NPZ/MSGPack")
  ap.add_argument("--fps", type=int, default=25, help="Target FPS for sampling")
  ap.add_argument("--max-frames", type=int, default=256, help="Max frames per clip (truncate)")
  ap.add_argument("--label-csv", type=Path, default=None, help="Optional CSV with filename,label,start,end")
  ap.add_argument("--dataset", type=str, default=None, help="Dataset subfolder (e.g., how2sign)")
  ap.add_argument("--split", type=str, default=None, help="Optional split subfolder (e.g., train, validation, test)")
  return ap.parse_args()


def load_labels(csv_path: Optional[Path]) -> dict[str, ClipMeta]:
  if csv_path is None or not csv_path.exists():
    return {}
  import csv

  labels: dict[str, ClipMeta] = {}
  with csv_path.open() as f:
    reader = csv.DictReader(f)
    for row in reader:
      fname = row["filename"]
      label = int(row.get("label_id", row.get("label", -1)))
      start = float(row.get("start", 0.0))
      end = float(row.get("end", -1.0))
      labels[fname] = ClipMeta(path=Path(fname), label=label, start=start, end=end)
  return labels


def iter_videos(raw_root: Path, dataset: Optional[str]) -> List[Path]:
  base = raw_root / dataset if dataset else raw_root
  return iter_videos_in_base(base)


def iter_videos_in_base(base: Path) -> List[Path]:
  patterns = ("*.mp4", "*.mov", "*.mkv", "*.avi")
  videos: List[Path] = []
  for pat in patterns:
    videos.extend(base.rglob(pat))
  return sorted(videos)


def normalize_landmarks(coords: np.ndarray) -> np.ndarray:
  """Root at neck (mid shoulders) if available, otherwise wrist; scale by shoulder width."""
  pose = coords[:POSE_LANDMARKS]
  left_shoulder = pose[11] if pose.shape[0] > 11 else np.zeros(3, dtype=np.float32)
  right_shoulder = pose[12] if pose.shape[0] > 12 else np.zeros(3, dtype=np.float32)
  shoulder_vec = right_shoulder - left_shoulder
  scale = np.linalg.norm(shoulder_vec[:2]) + 1e-6
  center = (left_shoulder + right_shoulder) * 0.5 if scale > 1e-6 else pose[0]
  normed = coords - center
  normed /= scale
  return normed


def compute_deltas(coords: np.ndarray) -> np.ndarray:
  deltas = np.zeros_like(coords)
  deltas[1:] = coords[1:] - coords[:-1]
  return deltas


def process_clip(path: Path, fps: int, max_frames: int, label: int) -> Tuple[np.ndarray, np.ndarray, np.ndarray, dict]:
  cap = cv2.VideoCapture(str(path))
  src_fps = cap.get(cv2.CAP_PROP_FPS) or fps
  sample_every = max(1, int(round(src_fps / fps)))

  mp_hands = mp.solutions.hands.Hands(model_complexity=0, max_num_hands=2, static_image_mode=False)
  mp_pose = mp.solutions.pose.Pose(model_complexity=0, enable_segmentation=False)

  coords: List[np.ndarray] = []
  frame_idx = 0
  success, frame = cap.read()
  while success and len(coords) < max_frames:
    if frame_idx % sample_every == 0:
      rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
      pose_res = mp_pose.process(rgb)
      hands_res = mp_hands.process(rgb)

      pose_landmarks = pose_res.pose_landmarks.landmark if pose_res.pose_landmarks else []
      left_hand = []
      right_hand = []
      if hands_res.multi_hand_landmarks and hands_res.multi_handedness:
        for lm, handedness in zip(hands_res.multi_hand_landmarks, hands_res.multi_handedness):
          pts = lm.landmark
          if handedness.classification[0].label.lower() == "left":
            left_hand = pts
          else:
            right_hand = pts
      pose_arr = np.array([[p.x, p.y, p.z] for p in pose_landmarks], dtype=np.float32)
      left_arr = np.array([[p.x, p.y, p.z] for p in left_hand], dtype=np.float32)
      right_arr = np.array([[p.x, p.y, p.z] for p in right_hand], dtype=np.float32)

      pad_pose = np.zeros((POSE_LANDMARKS, 3), dtype=np.float32)
      pad_left = np.zeros((HAND_LANDMARKS, 3), dtype=np.float32)
      pad_right = np.zeros((HAND_LANDMARKS, 3), dtype=np.float32)
      pad_pose[: pose_arr.shape[0]] = pose_arr
      pad_left[: left_arr.shape[0]] = left_arr
      pad_right[: right_arr.shape[0]] = right_arr

      stacked = np.concatenate([pad_pose, pad_left, pad_right], axis=0)
      stacked = normalize_landmarks(stacked)
      coords.append(stacked)
    frame_idx += 1
    success, frame = cap.read()

  cap.release()

  if not coords:
    raise RuntimeError(f"No frames decoded for {path}")

  coords_np = np.stack(coords, axis=0)
  deltas_np = compute_deltas(coords_np)
  mask = np.ones((coords_np.shape[0],), dtype=bool)
  meta = {
    "source": str(path),
    "sampled_fps": fps,
    "src_fps": src_fps,
    "frames": int(coords_np.shape[0]),
    "label": int(label),
  }
  return coords_np, deltas_np, mask, meta


def main() -> int:
  args = parse_args()
  labels = load_labels(args.label_csv)
  base = args.raw_root / args.dataset if args.dataset else args.raw_root
  if args.split:
    base = base / args.split
  videos = iter_videos_in_base(base)
  out_base = args.out_root / (args.dataset or "all")
  if args.split:
    out_base = out_base / args.split
  out_base.mkdir(parents=True, exist_ok=True)

  print(f"Found {len(videos)} videos under {base}")

  for path in tqdm(videos):
    fname = path.name
    label = labels.get(fname, ClipMeta(path, -1, 0.0, -1.0)).label if labels else -1
    stem = path.stem
    out_path = out_base / f"{stem}.npz"
    if out_path.exists():
      continue
    try:
      coords, deltas, mask, meta = process_clip(path, args.fps, args.max_frames, label)
    except Exception as exc:  # noqa: BLE001
      print(f"[warn] failed on {path}: {exc}", file=sys.stderr)
      continue
    np.savez_compressed(out_path, coords=coords, deltas=deltas, mask=mask, label=label, meta=json.dumps(meta))

  print(f"Done. Processed clips in {out_base}")
  return 0


if __name__ == "__main__":
  raise SystemExit(main())
