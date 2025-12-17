import type { Object3D, Quaternion, Vector3 } from 'three';

export type RigKey =
  | 'root'
  | 'hips'
  | 'spine'
  | 'chest'
  | 'head'
  | 'leftClavicle'
  | 'rightClavicle'
  | 'leftUpperArm'
  | 'rightUpperArm'
  | 'leftLowerArm'
  | 'rightLowerArm'
  | 'leftHand'
  | 'rightHand'
  | 'leftUpperLeg'
  | 'rightUpperLeg'
  | 'leftLowerLeg'
  | 'rightLowerLeg'
  | 'leftFoot'
  | 'rightFoot';

export type RigMap = Partial<Record<RigKey, Object3D>>;

const ALIASES: Record<RigKey, string[]> = {
  root: ['root', 'armature'],
  hips: ['hips', 'hip', 'pelvis'],
  spine: ['spine', 'spine1'],
  chest: ['chest', 'upperchest', 'spine2', 'upperchest'],
  head: ['head'],
  leftClavicle: ['leftshoulder', 'shoulderl', 'claviclel'],
  rightClavicle: ['rightshoulder', 'shoulderr', 'clavicler'],
  leftUpperArm: ['leftarm', 'upperarml', 'leftupperarm'],
  rightUpperArm: ['rightarm', 'upperarmr', 'rightupperarm'],
  leftLowerArm: ['leftforearm', 'lowerarml', 'forearml', 'leftlowerarm', 'leftelbow'],
  rightLowerArm: ['rightforearm', 'lowerarmr', 'forearmr', 'rightlowerarm', 'rightelbow'],
  leftHand: ['lefthand', 'handl', 'leftwrist'],
  rightHand: ['righthand', 'handr', 'rightwrist'],
  leftUpperLeg: ['leftupleg', 'thighl', 'leftthigh', 'leftleg'],
  rightUpperLeg: ['rightupleg', 'thighr', 'rightthigh', 'rightleg'],
  leftLowerLeg: ['leftknee', 'calfl', 'lowerlegl'],
  rightLowerLeg: ['rightknee', 'calfr', 'lowerlegr'],
  leftFoot: ['leftfoot', 'lefttoe'],
  rightFoot: ['rightfoot', 'righttoe']
};

// Explicit name-to-bone overrides for known avatars (normalized names).
const KNOWN_NAME_MAP: Record<string, RigKey> = {
  // anime_girl.glb
  hips89: 'hips',
  spine74: 'spine',
  chest73: 'chest',
  upperchest72: 'chest',
  leftshoulder52: 'leftClavicle',
  leftarm51: 'leftUpperArm',
  leftelbow50: 'leftLowerArm',
  leftwrist49: 'leftHand',
  rightshoulder71: 'rightClavicle',
  rightarm70: 'rightUpperArm',
  rightelbow69: 'rightLowerArm',
  rightwrist68: 'rightHand',
  leftleg81: 'leftUpperLeg',
  leftknee80: 'leftLowerLeg',
  lefttoe78: 'leftFoot',
  rightleg88: 'rightUpperLeg',
  rightknee87: 'rightLowerLeg',
  righttoe85: 'rightFoot'
};

export function mapRig(root: Object3D): RigMap {
  const rig: RigMap = { root };
  root.traverse((node) => {
    const name = normalize(node.name || '');
    const direct = KNOWN_NAME_MAP[name];
    if (direct) {
      rig[direct] = node;
      return;
    }
    (Object.keys(ALIASES) as RigKey[]).forEach((key) => {
      if (rig[key]) return;
      const aliases = ALIASES[key];
      if (aliases.some((a) => name.includes(a))) {
        rig[key] = node;
      }
    });
  });
  return rig;
}

export function mapRigFromBones(bones: Object3D[]): RigMap {
  const rig: RigMap = {};
  bones.forEach((node) => {
    const name = normalize(node.name || '');
    const direct = KNOWN_NAME_MAP[name];
    if (direct && !rig[direct]) {
      rig[direct] = node;
      return;
    }
    (Object.keys(ALIASES) as RigKey[]).forEach((key) => {
      if (rig[key]) return;
      const aliases = ALIASES[key];
      if (aliases.some((a) => name.includes(a))) {
        rig[key] = node;
      }
    });
  });
  if (!rig.root && bones[0]) rig.root = bones[0];
  return rig;
}

function normalize(str: string): string {
  return str.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
}

export function rigMask(rig: RigMap, region: 'upper' | 'lower' | 'full'): Set<Object3D> {
  const set = new Set<Object3D>();
  if (region === 'full') {
    Object.values(rig).forEach((node) => node && set.add(node));
    return set;
  }
  const keys =
    region === 'upper'
      ? ([
          'hips',
          'spine',
          'chest',
          'head',
          'leftClavicle',
          'rightClavicle',
          'leftUpperArm',
          'rightUpperArm',
          'leftLowerArm',
          'rightLowerArm',
          'leftHand',
          'rightHand'
        ] as RigKey[])
      : ([
          'hips',
          'leftUpperLeg',
          'rightUpperLeg',
          'leftLowerLeg',
          'rightLowerLeg',
          'leftFoot',
          'rightFoot'
        ] as RigKey[]);
  keys.forEach((k) => {
    const n = rig[k];
    if (n) set.add(n);
  });
  return set;
}

export type PoseKeyframe = {
  time: number; // seconds
  rotation?: Quaternion; // offset from bind
  position?: Vector3; // offset from bind
  scale?: Vector3; // absolute or offset (rarely used)
};

export type PoseTrack = {
  bone: RigKey;
  keys: PoseKeyframe[];
};

export type PoseClip = {
  name: string;
  duration: number;
  loop: boolean;
  tracks: PoseTrack[];
};
