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

# Force CPU graph to avoid Metal/GPU graph quirks on macOS when Mediapipe is used.
os.environ.setdefault("MEDIAPIPE_DISABLE_GPU", "1")

import cv2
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
  ap.add_argument("--use-openpose-json", action="store_true", help="Read OpenPose keypoints instead of decoding video (default for How2Sign)")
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


# ----------------------
# OpenPose JSON ingestion
# ----------------------

BODY25_TO_MP33 = {
    0: 0,   # nose
    1: 1,   # neck -> approximate to left eye inner (placeholder center)
    2: 12,  # right shoulder
    3: 14,  # right elbow
    4: 16,  # right wrist
    5: 11,  # left shoulder
    6: 13,  # left elbow
    7: 15,  # left wrist
    8: 24,  # mid hip -> map to right hip
    9: 24,  # right hip
    10: 26,  # right knee
    11: 28,  # right ankle
    12: 23,  # left hip
    13: 25,  # left knee
    14: 27,  # left ankle
    15: 7,   # right eye
    16: 2,   # left eye
    17: 8,   # right ear
    18: 3,   # left ear
}


def map_openpose_frame(body: np.ndarray, lhand: np.ndarray, rhand: np.ndarray) -> np.ndarray:
  pose33 = np.zeros((POSE_LANDMARKS, 3), dtype=np.float32)
  for src_idx, dst_idx in BODY25_TO_MP33.items():
    if src_idx < body.shape[0] and body[src_idx, 2] > 0:
      pose33[dst_idx, :2] = body[src_idx, :2]
      pose33[dst_idx, 2] = body[src_idx, 2]
  left = np.zeros((HAND_LANDMARKS, 3), dtype=np.float32)
  right = np.zeros((HAND_LANDMARKS, 3), dtype=np.float32)
  if lhand.shape[0] >= HAND_LANDMARKS:
    left[:, :2] = lhand[:HAND_LANDMARKS, :2]
    left[:, 2] = lhand[:HAND_LANDMARKS, 2]
  if rhand.shape[0] >= HAND_LANDMARKS:
    right[:, :2] = rhand[:HAND_LANDMARKS, :2]
    right[:, 2] = rhand[:HAND_LANDMARKS, 2]
  return np.concatenate([pose33, left, right], axis=0)


def load_openpose_clip(json_dir: Path, max_frames: int) -> np.ndarray:
  files = sorted(json_dir.glob("*_keypoints.json"))
  frames: List[np.ndarray] = []
  for path in files:
    with path.open() as f:
      data = json.load(f)
    people = data.get("people", [])
    if not people:
      continue
    person = people[0]
    body = np.array(person.get("pose_keypoints_2d", []), dtype=np.float32).reshape(-1, 3)
    lhand = np.array(person.get("hand_left_keypoints_2d", []), dtype=np.float32).reshape(-1, 3)
    rhand = np.array(person.get("hand_right_keypoints_2d", []), dtype=np.float32).reshape(-1, 3)
    stacked = map_openpose_frame(body, lhand, rhand)
    stacked = normalize_landmarks(stacked)
    frames.append(stacked)
    if len(frames) >= max_frames:
      break
  if not frames:
    raise RuntimeError(f"No frames decoded for {json_dir}")
  return np.stack(frames, axis=0)


def process_openpose_split(args: argparse.Namespace, out_base: Path) -> None:
  import csv

  label_csv = args.label_csv
  if label_csv is None or not label_csv.exists():
    raise SystemExit("Label CSV required for OpenPose path")

  rows: List[dict] = []
  with label_csv.open() as f:
    reader = csv.DictReader(f)
    for row in reader:
      if args.split and row.get("split") != args.split:
        continue
      rows.append(row)

  json_root = args.raw_root / args.dataset / args.split / "json"
  print(f"Found {len(rows)} rows for split {args.split}. JSON root: {json_root}")

  for row in tqdm(rows):
    filename = row["filename"]
    stem = filename.replace(".mp4", "")
    json_dir = json_root / stem
    if not json_dir.exists():
      print(f"[warn] missing json dir for {stem}")
      continue
    out_path = out_base / f"{stem}.npz"
    if out_path.exists():
      continue
    try:
      coords_np = load_openpose_clip(json_dir, args.max_frames)
      deltas_np = compute_deltas(coords_np)
      mask = np.ones((coords_np.shape[0],), dtype=bool)
      label_id = int(row.get("label_id", -1))
      meta = {
          "source": str(json_dir),
          "frames": int(coords_np.shape[0]),
          "label": int(label_id),
          "split": row.get("split", ""),
          "sentence_id": row.get("sentence_id", ""),
          "video_id": row.get("video_id", ""),
      }
      np.savez_compressed(out_path, coords=coords_np, deltas=deltas_np, mask=mask, label=label_id, meta=json.dumps(meta))
    except Exception as exc:  # noqa: BLE001
      print(f"[warn] failed on {stem}: {exc}", file=sys.stderr)

  print(f"Done. Processed clips in {out_base}")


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
  import mediapipe as mp  # Local import to avoid dependency when using OpenPose path.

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
  out_base = args.out_root / (args.dataset or "all")
  if args.split:
    out_base = out_base / args.split
  out_base.mkdir(parents=True, exist_ok=True)

  if args.use_openpose_json:
    if not args.dataset or not args.split:
      raise SystemExit("OpenPose path requires --dataset and --split")
    process_openpose_split(args, out_base)
  else:
    labels = load_labels(args.label_csv)
    base = args.raw_root / args.dataset if args.dataset else args.raw_root
    if args.split:
      base = base / args.split
    videos = iter_videos_in_base(base)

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
