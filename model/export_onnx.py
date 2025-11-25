"""
Export a trained Keras sign model to ONNX for the web runtime.

Usage:
  python model/export_onnx.py \
    --keras-path model/artifacts/sign/sign.keras \
    --labels data/raw/wlasl/labels.json \
    --out-onnx public/models/asl-student.onnx \
    --out-labels public/models/asl-labels.txt
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from typing import List, Optional

import numpy as np
import onnxruntime as ort
import tensorflow as tf
import tf2onnx  # type: ignore


def parse_args() -> argparse.Namespace:
  ap = argparse.ArgumentParser()
  ap.add_argument("--keras-path", type=Path, required=True, help="Path to trained Keras model")
  ap.add_argument("--labels", type=Path, default=None, help="Path to labels.json or labels.txt")
  ap.add_argument("--out-onnx", type=Path, required=True, help="Output ONNX path")
  ap.add_argument("--out-labels", type=Path, required=True, help="Output labels.txt (one per line)")
  ap.add_argument("--opset", type=int, default=16, help="ONNX opset version")
  return ap.parse_args()


def load_labels(path: Optional[Path]) -> List[str]:
  if path is None or not path.exists():
    return []
  if path.suffix.lower() == ".json":
    data = json.loads(path.read_text())
    # If json is a dict of id -> gloss, sort by id.
    if isinstance(data, dict):
      items = sorted(((int(k), v) for k, v in data.items()), key=lambda kv: kv[0])
      return [v for _, v in items]
    if isinstance(data, list):
      return [str(x) for x in data]
  return [line.strip() for line in path.read_text().splitlines() if line.strip()]


def export_to_onnx(model: tf.keras.Model, out_path: Path, opset: int) -> None:
  spec = (tf.TensorSpec(model.inputs[0].shape, tf.float32, name=model.inputs[0].name.split(":")[0]),)
  output_path = out_path.as_posix()
  model_proto, _ = tf2onnx.convert.from_keras(model, input_signature=spec, opset=opset, output_path=output_path)
  out_path.parent.mkdir(parents=True, exist_ok=True)
  tf2onnx.utils.save_protobuf(output_path, model_proto)
  print(f"Saved ONNX to {output_path}")


def sanity_check(onnx_path: Path, input_shape: List[int]) -> None:
  sess = ort.InferenceSession(onnx_path.as_posix(), providers=["CPUExecutionProvider"])
  inp_name = sess.get_inputs()[0].name
  dummy = np.zeros(input_shape, dtype=np.float32)
  outputs = sess.run(None, {inp_name: dummy})
  print(f"ONNX sanity check passed. Output shapes: {[o.shape for o in outputs]}")


def main() -> int:
  # Disable GPU to avoid accidental CuDNN kernels during export.
  os.environ.setdefault("CUDA_VISIBLE_DEVICES", "")
  try:
    tf.config.set_visible_devices([], "GPU")
  except Exception:  # noqa: BLE001
    pass

  args = parse_args()
  model = tf.keras.models.load_model(args.keras_path)
  export_to_onnx(model, args.out_onnx, args.opset)

  labels = load_labels(args.labels)
  if labels:
    args.out_labels.parent.mkdir(parents=True, exist_ok=True)
    args.out_labels.write_text("\n".join(labels))
    print(f"Wrote {len(labels)} labels to {args.out_labels}")

  # Optional quick check with a zero tensor.
  input_shape = [dim if dim is not None else 48 for dim in model.inputs[0].shape]
  try:
    sanity_check(args.out_onnx, input_shape)
  except Exception as exc:  # noqa: BLE001
    print(f"[warn] ONNX sanity check failed: {exc}")
  return 0


if __name__ == "__main__":
  raise SystemExit(main())
