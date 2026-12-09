import * as THREE from 'three';

export class Trellis extends THREE.Group {
  constructor(options: object);
  generate(): void;
  getNearestPoint(position: THREE.Vector3): THREE.Vector3;
  dispose(): void;
}
