"""
Build a unified How2Sign manifest from the realigned CSVs and verify assets exist.

Outputs:
- data/raw/how2sign/labels.csv (filename,label_id,split,sentence_id,video_id,start,end,transcript,source)
- data/raw/how2sign/labels.json (list indexed by label_id with sentence/transcript metadata)
"""
from __future__ import annotations

import argparse
import csv
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional


SPLITS = ("train", "validation", "test")


@dataclass
class Row:
  split: str
  video_id: str
  video_name: str
  sentence_id: str
  sentence_name: str
  start: float
  end: float
  transcript: str
  source: str  # "realigned" or "original"


def parse_args() -> argparse.Namespace:
  ap = argparse.ArgumentParser()
  ap.add_argument("--raw-root", type=Path, default=Path("data/raw/how2sign"), help="How2Sign raw root directory")
  ap.add_argument("--out-csv", type=Path, default=None, help="Output CSV path (default: raw-root/labels.csv)")
  ap.add_argument("--out-json", type=Path, default=None, help="Output JSON path (default: raw-root/labels.json)")
  ap.add_argument("--allow-missing", action="store_true", help="Keep rows even if video/json assets are missing")
  ap.add_argument("--use-original-fallback", action="store_true", help="Fallback to *-original.csv when realigned row is missing assets")
  return ap.parse_args()


def load_split_rows(raw_root: Path, split: str, source: str) -> List[Row]:
  csv_path = raw_root / f"{split}{'-original' if source == 'original' else ''}.csv"
  if not csv_path.exists():
    raise FileNotFoundError(f"{csv_path} not found")
  rows: List[Row] = []
  with csv_path.open() as f:
    reader = csv.DictReader(f, delimiter="\t")
    for r in reader:
      # Handle original vs realigned column names
      start_key = "START_REALIGNED" if "START_REALIGNED" in reader.fieldnames else "START"
      end_key = "END_REALIGNED" if "END_REALIGNED" in reader.fieldnames else "END"
      rows.append(
          Row(
              split=split,
              video_id=r["VIDEO_ID"],
              video_name=r["VIDEO_NAME"],
              sentence_id=r["SENTENCE_ID"],
              sentence_name=r["SENTENCE_NAME"],
              start=float(r[start_key]),
              end=float(r[end_key]),
              transcript=r["SENTENCE"],
              source=source,
          )
      )
  return rows


def collect_rows(raw_root: Path, allow_missing: bool, use_original_fallback: bool) -> List[Row]:
  final: List[Row] = []
  missing_assets: Dict[str, int] = {"realigned": 0, "original": 0}
  for split in SPLITS:
    realigned_rows = load_split_rows(raw_root, split, "realigned")
    originals: Dict[str, Row] = {}
    if use_original_fallback:
      try:
        originals = {r.sentence_name: r for r in load_split_rows(raw_root, split, "original")}
      except FileNotFoundError:
        originals = {}

    video_dir = raw_root / split / "video"
    json_dir = raw_root / split / "json"

    for row in realigned_rows:
      video_path = (video_dir / f"{row.sentence_name}.mp4")
      json_path = json_dir / row.sentence_name
      has_assets = video_path.exists() and json_path.exists()
      if not has_assets and use_original_fallback:
        fallback = originals.get(row.sentence_name)
        if fallback:
          video_path = (video_dir / f"{fallback.sentence_name}.mp4")
          json_path = json_dir / fallback.sentence_name
          has_assets = video_path.exists() and json_path.exists()
          if has_assets:
            row = fallback
            row.source = "original"
      if has_assets or allow_missing:
        final.append(row)
      else:
        missing_assets[row.source] += 1
  if not allow_missing:
    if sum(missing_assets.values()) > 0:
      print(f"[info] Skipped rows missing assets: realigned={missing_assets['realigned']} original={missing_assets['original']}")
  return final


def write_outputs(raw_root: Path, rows: List[Row], out_csv: Path, out_json: Path) -> None:
  out_csv.parent.mkdir(parents=True, exist_ok=True)
  out_json.parent.mkdir(parents=True, exist_ok=True)

  with out_csv.open("w", newline="") as f:
    writer = csv.writer(f)
    writer.writerow(["filename", "label_id", "split", "sentence_id", "video_id", "start", "end", "transcript", "source"])
    for idx, row in enumerate(rows):
      writer.writerow(
          [
              f"{row.sentence_name}.mp4",
              idx,
              row.split,
              row.sentence_id,
              row.video_id,
              row.start,
              row.end,
              row.transcript,
              row.source,
          ]
      )

  label_meta: List[Dict[str, str]] = []
  for idx, row in enumerate(rows):
    label_meta.append(
        {
            "label_id": idx,
            "sentence_id": row.sentence_id,
            "video_id": row.video_id,
            "transcript": row.transcript,
            "split": row.split,
            "source": row.source,
        }
    )
  out_json.write_text(json.dumps(label_meta, indent=2))
  print(f"Wrote {len(rows)} rows to {out_csv} and labels to {out_json}")


def main() -> int:
  args = parse_args()
  rows = collect_rows(args.raw_root, args.allow_missing, args.use_original_fallback)
  if not rows:
    raise SystemExit("No rows collected; check raw-root and CSV files.")

  out_csv = args.out_csv or (args.raw_root / "labels.csv")
  out_json = args.out_json or (args.raw_root / "labels.json")
  write_outputs(args.raw_root, rows, out_csv, out_json)
  return 0


if __name__ == "__main__":
  raise SystemExit(main())
