import { LANDMARK_LAYOUT } from './landmarks';

export type Connection = [number, number];

export const POSE_CONNECTIONS: Connection[] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 7],
  [0, 4],
  [4, 5],
  [5, 6],
  [6, 8],
  [9, 10],
  [11, 12],
  [11, 13],
  [13, 15],
  [15, 17],
  [12, 14],
  [14, 16],
  [16, 18],
  [11, 23],
  [12, 24],
  [23, 24],
  [23, 25],
  [24, 26],
  [25, 27],
  [26, 28],
  [27, 29],
  [28, 30],
  [32, 30],
  [31, 29],
  [28, 32],
  [27, 31],
  [15, 19],
  [15, 21],
  [16, 20],
  [16, 22]
];

export const HAND_CONNECTIONS: Connection[] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [0, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  [5, 9],
  [9, 10],
  [10, 11],
  [11, 12],
  [9, 13],
  [13, 14],
  [14, 15],
  [15, 16],
  [13, 17],
  [0, 17],
  [17, 18],
  [18, 19],
  [19, 20]
];

// Reduced face outline (eyes, brows, lips) for clarity and performance.
export const FACE_CONNECTIONS: Connection[] = [
  // Brows
  [55, 65],
  [65, 52],
  [52, 53],
  [53, 46],
  [285, 295],
  [295, 282],
  [282, 283],
  [283, 276],
  // Eyes
  [33, 7],
  [7, 163],
  [163, 144],
  [144, 145],
  [145, 153],
  [153, 154],
  [154, 33],
  [263, 249],
  [249, 390],
  [390, 373],
  [373, 374],
  [374, 380],
  [380, 381],
  [381, 263],
  // Lips
  [61, 146],
  [146, 91],
  [91, 181],
  [181, 84],
  [84, 17],
  [17, 314],
  [314, 405],
  [405, 321],
  [321, 375],
  [375, 291],
  [291, 308],
  [308, 292],
  [292, 61]
];

export const CONNECTION_LAYOUT = {
  pose: POSE_CONNECTIONS.map(([a, b]) => [
    LANDMARK_LAYOUT.pose.offset + a,
    LANDMARK_LAYOUT.pose.offset + b
  ]) as Connection[],
  leftHand: HAND_CONNECTIONS.map(([a, b]) => [
    LANDMARK_LAYOUT.leftHand.offset + a,
    LANDMARK_LAYOUT.leftHand.offset + b
  ]) as Connection[],
  rightHand: HAND_CONNECTIONS.map(([a, b]) => [
    LANDMARK_LAYOUT.rightHand.offset + a,
    LANDMARK_LAYOUT.rightHand.offset + b
  ]) as Connection[],
  face: FACE_CONNECTIONS.map(([a, b]) => [
    LANDMARK_LAYOUT.face.offset + a,
    LANDMARK_LAYOUT.face.offset + b
  ]) as Connection[]
};
