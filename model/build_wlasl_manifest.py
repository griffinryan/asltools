"""
Create a WLASL manifest + labels from the metadata JSON.

Outputs:
  - labels.csv (filename,label,start,end,gloss) for extraction/training
  - labels.json mapping {label_id: gloss}

Assumes you downloaded WLASL_v0.3.json under data/raw/wlasl/ via download_data.sh.
"""
from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path
from typing import Any, Dict, List


def parse_args() -> argparse.Namespace:
  ap = argparse.ArgumentParser()
  ap.add_argument(
      "--meta",
      type=Path,
      default=Path("data/raw/wlasl/WLASL_v0.3.json"),
      help="Path to WLASL metadata JSON",
  )
  ap.add_argument(
      "--out-csv",
      type=Path,
      default=Path("data/raw/wlasl/labels.csv"),
      help="Output CSV for extractor (filename,label,start,end,gloss)",
  )
  ap.add_argument(
      "--out-labels",
      type=Path,
      default=Path("data/raw/wlasl/labels.json"),
      help="Output JSON mapping label_id -> gloss",
  )
  return ap.parse_args()


def main() -> int:
  args = parse_args()
  if not args.meta.exists():
    raise SystemExit(f"Metadata not found at {args.meta}. Run download_data.sh --targets wlasl first.")

  data: List[Dict[str, Any]] = json.loads(args.meta.read_text())
  rows: List[List[str]] = []
  label_map: Dict[int, str] = {}

  for entry in data:
    label_id = int(entry.get("label", entry.get("label_id", -1)))
    gloss = entry.get("gloss", f"GLOSS_{label_id}")
    label_map[label_id] = gloss
    instances = entry.get("instances", [])
    for inst in instances:
      video_id = inst.get("video_id") or inst.get("vid_id") or inst.get("id")
      if not video_id:
        continue
      filename = f"{video_id}.mp4"
      start = float(inst.get("frame_start", 0) or 0)
      end = float(inst.get("frame_end", -1) or -1)
      rows.append([filename, str(label_id), str(start), str(end), gloss])

  if not rows:
    raise SystemExit("No instances found in metadata; check file format.")

  args.out_csv.parent.mkdir(parents=True, exist_ok=True)
  with args.out_csv.open("w", newline="") as f:
    writer = csv.writer(f)
    writer.writerow(["filename", "label", "start", "end", "gloss"])
    writer.writerows(rows)
  print(f"Wrote label CSV with {len(rows)} rows to {args.out_csv}")

  args.out_labels.parent.mkdir(parents=True, exist_ok=True)
  args.out_labels.write_text(json.dumps(label_map, indent=2))
  print(f"Wrote label map for {len(label_map)} classes to {args.out_labels}")
  return 0


if __name__ == "__main__":
  raise SystemExit(main())
