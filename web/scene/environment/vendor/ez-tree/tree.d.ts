import * as THREE from 'three';
import type { BillboardMode } from './enums.js';
import type TreeOptions from './options.js';

export interface LODDetail {
  /** Sample every Nth section ring (first and last are always kept). */
  sectionStride?: number;
  /** Radial segment multiplier; segments = max(3, round(segmentCount * segmentFactor)). */
  segmentFactor?: number;
  /** Keep every Nth leaf. */
  leafStride?: number;
  /** Size multiplier for the kept leaves. */
  leafScale?: number;
  billboard?: BillboardMode;
}
export interface LODLevel {
  distance: number;
  hysteresis?: number;
  detail?: LODDetail;
}
export interface SkeletonSection {
  origin: THREE.Vector3;
  orientation: THREE.Euler;
  radius: number;
}
export interface SkeletonBranch {
  sections: SkeletonSection[];
  segmentCount: number;
  baseRadius: number;
}
export interface SkeletonLeaf {
  origin: THREE.Vector3;
  orientation: THREE.Euler;
  size: number;
}
export interface TreeSkeleton {
  branches: SkeletonBranch[];
  leaves: SkeletonLeaf[];
}

export class Tree extends THREE.Group {
  constructor(options?: TreeOptions);
  options: TreeOptions;
  /** Grown branch sections and leaf placements; null until the first generate/createGeometry. */
  skeleton: TreeSkeleton | null;
  branchesMesh: THREE.Mesh;
  leavesMesh: THREE.Mesh;
  static defaultLODLevels: LODLevel[];
  update(elapsedTime: number): void;
  loadPreset(name: string): void;
  loadFromJson(json: object): void;
  generate(): void;
  generateLODs(levels?: LODLevel[]): void;
  /** Branch and leaf geometry at one detail level; reuses (or grows) the skeleton, consuming no RNG when meshing. */
  createGeometry(detail?: LODDetail): { branches: THREE.BufferGeometry; leaves: THREE.BufferGeometry };
  readonly vertexCount: number;
  readonly triangleCount: number;
}
