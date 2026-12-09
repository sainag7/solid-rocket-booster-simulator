import type * as THREE from 'three';
import type { BillboardMode, TreeKind } from './enums.js';

/** Per-level tables are keyed by branch level (0 = trunk). */
export type LevelTable = Record<number, number>;

export default class TreeOptions {
  seed: number;
  type: TreeKind;
  bark: {
    type: string;
    maps: { color: THREE.Texture | null; ao: THREE.Texture | null; normal: THREE.Texture | null; roughness: THREE.Texture | null };
    tint: number;
    flatShading: boolean;
    textured: boolean;
    textureScale: { x: number; y: number };
  };
  branch: {
    levels: number;
    angle: LevelTable;
    children: LevelTable;
    force: { direction: { x: number; y: number; z: number }; strength: number };
    gnarliness: LevelTable;
    length: LevelTable;
    radius: LevelTable;
    sections: LevelTable;
    segments: LevelTable;
    start: LevelTable;
    taper: LevelTable;
    twist: LevelTable;
  };
  leaves: {
    type: string;
    map: THREE.Texture | null;
    billboard: BillboardMode;
    angle: number;
    count: number;
    start: number;
    size: number;
    sizeVariance: number;
    tint: number;
    alphaTest: number;
    roundedNormals: boolean;
  };
  trellis: { enabled: boolean; [key: string]: unknown };
  constructor();
  /** Deep-copies plain-object values from source (a preset or another options object). */
  copy(source: object, target?: object): void;
}
