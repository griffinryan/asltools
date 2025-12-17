import type { Object3D, Quaternion, Vector3 } from 'three';
import { Quaternion as Q, Vector3 as V3 } from 'three';

export type BindPose = Map<Object3D, { rotation: Quaternion; position: Vector3; scale: Vector3 }>;

export function captureBindPose(root: Object3D): BindPose {
  const map: BindPose = new Map();
  root.traverse((node) => {
    map.set(node, {
      rotation: new Q().copy(node.quaternion),
      position: new V3().copy(node.position),
      scale: new V3().copy(node.scale)
    });
  });
  return map;
}

export function captureBindPoseFromBones(bones: Object3D[]): BindPose {
  const map: BindPose = new Map();
  bones.forEach((node) => {
    map.set(node, {
      rotation: new Q().copy(node.quaternion),
      position: new V3().copy(node.position),
      scale: new V3().copy(node.scale)
    });
  });
  return map;
}

export function applyOffset(
  node: Object3D,
  bind: BindPose,
  rotation?: Quaternion,
  position?: Vector3,
  scale?: Vector3
): void {
  const entry = bind.get(node);
  if (!entry) return;
  if (rotation) {
    node.quaternion.copy(entry.rotation).multiply(rotation);
  }
  if (position) {
    node.position.copy(entry.position).add(position);
  }
  if (scale) {
    node.scale.copy(entry.scale).multiply(scale);
  }
}
