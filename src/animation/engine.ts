import type { Object3D } from 'three';

export enum AvatarState {
  Idle = 'idle',
  Gesture = 'gesture',
  Emote = 'emote'
}

export interface AvatarRig {
  root?: Object3D;
  spine?: Object3D;
  chest?: Object3D;
  head?: Object3D;
}

interface IdleConfig {
  bobAmplitude: number;
  bobFrequency: number;
  breathScale: number;
  breathFrequency: number;
}

const DEFAULT_IDLE: IdleConfig = {
  bobAmplitude: 0.01,
  bobFrequency: 0.5,
  breathScale: 0.008,
  breathFrequency: 0.35
};

export class AnimationEngine {
  private state: AvatarState = AvatarState.Idle;
  private rig: AvatarRig = {};
  private idle: IdleConfig = { ...DEFAULT_IDLE };

  bind(model: Object3D): void {
    this.rig = mapRig(model);
  }

  setState(next: AvatarState): void {
    this.state = next;
  }

  update(delta: number, elapsed: number): boolean {
    if (this.state === AvatarState.Idle) {
      return this.applyIdle(elapsed);
    }
    return false;
  }

  private applyIdle(time: number): boolean {
    let touched = false;
    const { bobAmplitude, bobFrequency, breathScale, breathFrequency } = this.idle;
    const bob = Math.sin(time * Math.PI * 2 * bobFrequency) * bobAmplitude;
    if (this.rig.root) {
      this.rig.root.position.y = bob;
      touched = true;
    }
    if (this.rig.chest) {
      const scale = 1 + Math.sin(time * Math.PI * 2 * breathFrequency) * breathScale;
      this.rig.chest.scale.setScalar(scale);
      touched = true;
    }
    return touched;
  }
}

function mapRig(model: Object3D): AvatarRig {
  const rig: AvatarRig = {};
  rig.root = model;
  rig.spine = findNode(model, ['spine', 'Spine', 'hip', 'Hips']);
  rig.chest = findNode(model, ['chest', 'Chest', 'upperchest', 'UpperChest', 'spine2']);
  rig.head = findNode(model, ['head', 'Head']);
  return rig;
}

function findNode(root: Object3D, names: string[]): Object3D | undefined {
  let found: Object3D | undefined;
  root.traverse((node) => {
    if (found) return;
    const name = node.name || '';
    if (names.some((n) => name.includes(n))) {
      found = node;
    }
  });
  return found;
}
