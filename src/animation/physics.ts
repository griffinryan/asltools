import { Vector3 } from 'three';

export type Spring1D = {
  pos: number;
  vel: number;
  k: number;
  d: number;
};

export type SpringVec = {
  pos: Vector3;
  vel: Vector3;
  k: number;
  d: number;
};

export function updateSpring1D(spring: Spring1D, target: number, dt: number): void {
  const accel = spring.k * (target - spring.pos) - spring.d * spring.vel;
  spring.vel += accel * dt;
  spring.pos += spring.vel * dt;
}

export function updateSpringVec(spring: SpringVec, target: Vector3, dt: number): void {
  const delta = new Vector3().subVectors(target, spring.pos);
  const accel = delta.multiplyScalar(spring.k).sub(new Vector3().copy(spring.vel).multiplyScalar(spring.d));
  spring.vel.addScaledVector(accel, dt);
  spring.pos.addScaledVector(spring.vel, dt);
}

export function clampScalar(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}
