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
  WLASL_HF_REPO                Override Hugging Face dataset repo (default: Voxel51/WLASL)
  WLASL_HF_REVISION            Optional revision/branch for the Hugging Face repo
  WLASL_HF_PATTERNS            Space-separated allow patterns passed to huggingface download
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
  local hf_repo="${WLASL_HF_REPO:-Voxel51/WLASL}"
  local hf_revision="${WLASL_HF_REVISION:-}"
  local hf_patterns="${WLASL_HF_PATTERNS:-data/**/*.mp4 metadata.json samples.json frames.json fiftyone.yml}"
  local hf_dir="${dst}/videos"
  mkdir -p "${dst}"
  echo "[wlasl] Fetching metadata..."
  curl -L "https://raw.githubusercontent.com/dxli94/WLASL/master/start_kit/metadata/WLASL_v0.3.json" -o "${dst}/WLASL_v0.3.json"
  echo "[wlasl] Downloading example split (train_val_list.txt)..."
  curl -L "https://raw.githubusercontent.com/dxli94/WLASL/master/start_kit/train_val_list.txt" -o "${dst}/train_val_list.txt"
  echo "[wlasl] Downloading videos from Hugging Face (${hf_repo})..."
  mkdir -p "${hf_dir}"

  if command -v huggingface-cli >/dev/null 2>&1; then
    # Prefer CLI if available.
    read -ra pattern_arr <<< "${hf_patterns}"
    huggingface-cli download "${hf_repo}" \
      --repo-type dataset \
      ${hf_revision:+--revision "${hf_revision}"} \
      --local-dir "${hf_dir}" \
      --local-dir-use-symlinks False \
      --allow-patterns "${pattern_arr[@]}"
  else
    HF_PATTERNS="${hf_patterns}" DST="${hf_dir}" HF_REPO="${hf_repo}" HF_REVISION="${hf_revision}" python - <<'PY'
import os
import sys

try:
  from huggingface_hub import snapshot_download
except ImportError:
  sys.exit("[wlasl] huggingface_hub missing; install it with `pip install huggingface_hub` or add huggingface-cli to PATH.")

repo = os.environ["HF_REPO"]
revision = os.environ.get("HF_REVISION") or None
patterns = os.environ.get("HF_PATTERNS", "data/**/*.mp4").split()
dst = os.environ["DST"]

print(f"[wlasl] Using huggingface_hub to download {repo} (revision={revision or 'main'})...")
snapshot_download(
  repo_id=repo,
  repo_type="dataset",
  revision=revision,
  local_dir=dst,
  local_dir_use_symlinks=False,
  allow_patterns=patterns,
)
PY
  fi

  echo "[wlasl] Videos stored under ${hf_dir}. Override WLASL_HF_REPO if you want a different mirror."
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
  echo "[how2sign] Fetching realigned CSVs (train/validation/test)..."
  curl -L "https://raw.githubusercontent.com/How2Sign/how2sign.github.io/master/how2sign_realigned_train.csv" -o "${dst}/train.csv"
  curl -L "https://raw.githubusercontent.com/How2Sign/how2sign.github.io/master/how2sign_realigned_val.csv" -o "${dst}/validation.csv"
  curl -L "https://raw.githubusercontent.com/How2Sign/how2sign.github.io/master/how2sign_realigned_test.csv" -o "${dst}/test.csv"
  echo "[how2sign] Videos are not mirrored here. Place your train/validation/test video+json folders under ${dst}/<split>/{video,json}/."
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
