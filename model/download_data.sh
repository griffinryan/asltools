#!/usr/bin/env bash
# Download ASL datasets to data/raw/. Keep targets minimal to save bandwidth.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RAW_DIR="${ROOT_DIR}/data/raw"
mkdir -p "${RAW_DIR}"

usage() {
  cat <<'EOF'
Usage: download_data.sh --targets wlasl,fingerspelling,how2sign,sample

Targets:
  wlasl           WLASL isolated sign dataset (metadata + videos)
  fingerspelling  Kaggle ASL fingerspelling landmarks/videos (needs Kaggle creds)
  how2sign        How2Sign metadata/video zips (large; optional)
  sample          Tiny sample bundle to test the pipeline

Environment:
  KAGGLE_USERNAME / KAGGLE_KEY  Required for Kaggle downloads.
  SAMPLE_URL                    Override sample URL (zip with few mp4s + labels).

Examples:
  bash model/download_data.sh --targets sample
  bash model/download_data.sh --targets wlasl,fingerspelling
EOF
}

TARGETS=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --targets) TARGETS="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ -z "${TARGETS}" ]]; then
  echo "No targets supplied. Use --targets ..." >&2
  exit 1
fi

IFS=',' read -ra TARGET_LIST <<< "${TARGETS}"

download_wlasl() {
  local dst="${RAW_DIR}/wlasl"
  mkdir -p "${dst}"
  echo "[wlasl] Fetching metadata..."
  curl -L "https://raw.githubusercontent.com/dxli94/WLASL/master/start_kit/metadata/WLASL_v0.3.json" -o "${dst}/WLASL_v0.3.json"
  echo "[wlasl] Downloading example split (train_val_list.txt)..."
  curl -L "https://raw.githubusercontent.com/dxli94/WLASL/master/start_kit/train_val_list.txt" -o "${dst}/train_val_list.txt"
  echo "[wlasl] Videos are large and numerous. Add or mirror download links under ${dst}/videos.txt"
  if [[ ! -f "${dst}/videos.txt" ]]; then
    cat > "${dst}/videos.txt" <<'VIDS'
# Populate with URL per line to mirror actual mp4s if you have access.
VIDS
  fi
}

download_fingerspelling() {
  local dst="${RAW_DIR}/fingerspelling"
  mkdir -p "${dst}"
  if [[ -z "${KAGGLE_USERNAME:-}" || -z "${KAGGLE_KEY:-}" ]]; then
    echo "[fingerspelling] Kaggle creds missing; set KAGGLE_USERNAME and KAGGLE_KEY" >&2
    return
  fi
  echo "[fingerspelling] Downloading Kaggle ASL fingerspelling dataset..."
  kaggle competitions download -c asl-fingerspelling -p "${dst}" || {
    echo "[fingerspelling] kaggle CLI failed; ensure it is installed and authenticated." >&2
    return
  }
  unzip -n "${dst}/asl-fingerspelling.zip" -d "${dst}"
}

download_how2sign() {
  local dst="${RAW_DIR}/how2sign"
  mkdir -p "${dst}"
  echo "[how2sign] Fetching metadata..."
  curl -L "https://raw.githubusercontent.com/How2Sign/how2sign.github.io/master/how2sign_realigned_train.csv" -o "${dst}/how2sign_train.csv"
  curl -L "https://raw.githubusercontent.com/How2Sign/how2sign.github.io/master/how2sign_realigned_val.csv" -o "${dst}/how2sign_val.csv"
  echo "[how2sign] Full videos are very large (hundreds of GB). Add mirrors to ${dst}/videos.txt if/when available."
  if [[ ! -f "${dst}/videos.txt" ]]; then
    cat > "${dst}/videos.txt" <<'VIDS'
# Populate with URL per line to mirror actual mp4s if you have access.
VIDS
  fi
}

download_sample() {
  local dst="${RAW_DIR}/sample"
  mkdir -p "${dst}"
  local url="${SAMPLE_URL:-https://github.com/mediapipe/solutions-assets/raw/master/pose/pose_track_test_video.mp4}"
  echo "[sample] Downloading small sample clip..."
  curl -L "${url}" -o "${dst}/sample.mp4"
  cat > "${dst}/labels.csv" <<'EOF'
filename,label,start,end
sample.mp4,wave,0.0,3.0
EOF
}

for tgt in "${TARGET_LIST[@]}"; do
  case "${tgt}" in
    wlasl) download_wlasl ;;
    fingerspelling) download_fingerspelling ;;
    how2sign) download_how2sign ;;
    sample) download_sample ;;
    *) echo "Unknown target: ${tgt}" >&2 ;;
  esac
done

echo "Done. Raw assets under ${RAW_DIR}."
