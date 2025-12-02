"""
Export a Keras model to ONNX and write labels.txt for convenience.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import List

import tf2onnx
import tensorflow as tf


def parse_args() -> argparse.Namespace:
  ap = argparse.ArgumentParser()
  ap.add_argument("--keras-path", type=Path, required=True, help="Path to saved Keras model")
  ap.add_argument("--labels", type=Path, required=True, help="Path to labels.json")
  ap.add_argument("--out-onnx", type=Path, required=True, help="Output ONNX path")
  ap.add_argument("--out-labels", type=Path, required=True, help="Output labels.txt")
  return ap.parse_args()


def load_labels(labels_json: Path) -> List[str]:
  data = json.loads(labels_json.read_text())
  labels: List[str] = []
  if isinstance(data, list):
    for item in data:
      if not isinstance(item, dict):
        continue
      labels.append(item.get("transcript", "") or item.get("sentence_id", ""))
  elif isinstance(data, dict):
    for _, v in sorted(data.items()):
      labels.append(str(v))
  return labels


def main() -> int:
  args = parse_args()
  model = tf.keras.models.load_model(args.keras_path)
  spec = (
      tf.TensorSpec(
          shape=model.inputs[0].shape, dtype=model.inputs[0].dtype, name=model.inputs[0].name.split(":")[0]
      ),
  )
  model_proto, _ = tf2onnx.convert.from_keras(model, input_signature=spec, opset=15, output_path=None)
  args.out_onnx.parent.mkdir(parents=True, exist_ok=True)
  with open(args.out_onnx, "wb") as f:
    f.write(model_proto.SerializeToString())

  labels = load_labels(args.labels)
  args.out_labels.parent.mkdir(parents=True, exist_ok=True)
  args.out_labels.write_text("\n".join(labels))
  print(f"Wrote ONNX to {args.out_onnx} and labels to {args.out_labels} (count={len(labels)})")
  return 0


if __name__ == "__main__":
  raise SystemExit(main())
