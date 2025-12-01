"""
Build How2Sign label manifest (labels.csv + labels.json) from realigned TSVs.
Prefers realigned CSVs; falls back to *-original.csv if requested.
"""
from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path
from typing import Dict, Iterable, List, Tuple


def parse_args() -> argparse.Namespace:
  ap = argparse.ArgumentParser()
  ap.add_argument("--raw-root", type=Path, default=Path("data/raw/how2sign"), help="Raw How2Sign root")
  ap.add_argument("--use-original-fallback", action="store_true", help="Fallback to *-original.csv if missing rows")
  ap.add_argument("--require-json", action="store_true", default=True, help="Filter out entries with missing json dirs")
  return ap.parse_args()


def load_split(rows: List[Dict[str, str]], path: Path, split: str) -> None:
  if not path.exists():
    return
  with path.open() as f:
    reader = csv.DictReader(f, delimiter="\t")
    for row in reader:
      row = {k.strip(): v for k, v in row.items()}
      rows.append({**row, "_split": split, "_source": "realigned"})


def find_fallback(path: Path) -> Path:
  if path.exists():
    return path
  alt = path.with_name(path.name.replace(".csv", "-original.csv"))
  return alt


def build_manifest(raw_root: Path, use_fallback: bool, require_json: bool) -> Tuple[List[Dict[str, str]], List[Dict[str, str]]]:
  rows: List[Dict[str, str]] = []
  for split in ("train", "validation", "test"):
    path = raw_root / f"{split}.csv"
    load_split(rows, path, split)
    if use_fallback and not rows:
      fb = find_fallback(path)
      load_split(rows, fb, split)

  labels: List[Dict[str, str]] = []
  label_json: List[Dict[str, str]] = []
  kept = 0
  missing = 0
  for idx, row in enumerate(rows):
    sentence_name = row.get("SENTENCE_NAME") or row.get("sentence_name") or ""
    sentence_id = row.get("SENTENCE_ID") or row.get("sentence_id") or ""
    video_id = row.get("VIDEO_ID") or row.get("video_id") or ""
    start = row.get("START_REALIGNED") or row.get("start_realigned") or ""
    end = row.get("END_REALIGNED") or row.get("end_realigned") or ""
    transcript = row.get("SENTENCE") or row.get("sentence") or ""
    split = row.get("_split", "")
    source = row.get("_source", "realigned")

    filename = sentence_name if sentence_name.endswith(".mp4") else f"{sentence_name}.mp4"
    if require_json:
      json_dir = raw_root / split / "json" / sentence_name
      if not json_dir.exists():
        missing += 1
        continue

    labels.append(
        {
            "filename": filename,
            "label_id": str(idx),
            "split": split,
            "sentence_id": sentence_id,
            "video_id": video_id,
            "start": start,
            "end": end,
            "transcript": transcript,
            "source": source,
        }
    )
    label_json.append(
        {
            "label_id": idx,
            "sentence_id": sentence_id,
            "video_id": video_id,
            "transcript": transcript,
            "split": split,
            "source": source,
        }
    )
    kept += 1
  if missing:
    print(f"[warn] filtered out {missing} entries with missing json dirs; kept {kept}")
  return labels, label_json


def write_outputs(labels: List[Dict[str, str]], label_json: List[Dict[str, str]], raw_root: Path) -> None:
  csv_path = raw_root / "labels.csv"
  json_path = raw_root / "labels.json"

  fieldnames = ["filename", "label_id", "split", "sentence_id", "video_id", "start", "end", "transcript", "source"]
  with csv_path.open("w", newline="") as f:
    writer = csv.DictWriter(f, fieldnames=fieldnames)
    writer.writeheader()
    for row in labels:
      writer.writerow(row)

  json_path.write_text(json.dumps(label_json, indent=2))
  print(f"Wrote {csv_path} and {json_path} with {len(labels)} entries")


def main() -> int:
  args = parse_args()
  labels, label_json = build_manifest(args.raw_root, args.use_original_fallback, args.require_json)
  if not labels:
    raise SystemExit("No rows found; check raw CSVs.")
  write_outputs(labels, label_json, args.raw_root)
  return 0


if __name__ == "__main__":
  raise SystemExit(main())
