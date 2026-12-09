import { expect, test } from 'vitest';
import * as THREE from 'three';
import { buildEnvironment } from '../web/launch-environment.js';
import { placeTrees } from '../web/scene/environment/trees.js';
import { QUALITIES, QUALITY_BUDGETS } from '../web/scene/quality.js';

const GROUND_Y = -0.0126;

function treeMeshes(root: THREE.Object3D) {
  const group = root.getObjectByName('eight-metre-reference-trees')!;
  const meshes: THREE.InstancedMesh[] = [];
  group.traverse(node => { if (node instanceof THREE.InstancedMesh && !node.name.includes('distant')) meshes.push(node); });
  return meshes;
}

test('tree placement is seeded, stable and sized by the quality budget', () => {
  for (const quality of QUALITIES) {
    const count = QUALITY_BUDGETS[quality].treeCount;
    const first = placeTrees(count), second = placeTrees(count);
    expect(first.length).toBe(count);
    expect(second).toEqual(first);
  }
});

test('every tree stands exactly on the terrain triangles', () => {
  const environment = buildEnvironment({ groundY: GROUND_Y, quality: 'high' });
  environment.root.updateMatrixWorld(true);
  const ground = ['grassland-near', 'grassland-far'].map(name => environment.world.getObjectByName(name)!);
  const matrix = new THREE.Matrix4(), position = new THREE.Vector3(), ray = new THREE.Raycaster();
  ray.firstHitOnly = true;
  let checked = 0, cast = 0;
  for (const mesh of treeMeshes(environment.root)) {
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix); position.setFromMatrixPosition(matrix);
      // Instance origins are the trunk base in surface coordinates; surfaceY adds groundY back.
      // Float32 instance matrices: equal to within a tenth of a millimetre.
      expect(Math.abs(position.y + GROUND_Y - environment.surfaceY(position.x, position.z))).toBeLessThan(1e-4);
      checked++;
      if (i % 37 === 0 && cast < 40) {
        ray.set(new THREE.Vector3(position.x, 500, position.z), new THREE.Vector3(0, -1, 0));
        const hit = ray.intersectObjects(ground, false)[0];
        expect(hit, `${mesh.name}#${i}`).toBeDefined();
        expect(Math.abs(hit!.point.y - (position.y + GROUND_Y))).toBeLessThan(1e-3);
        cast++;
      }
    }
  }
  expect(checked).toBeGreaterThan(QUALITY_BUDGETS.high.treeCount);
  expect(cast).toBeGreaterThan(10);
  environment.dispose();
});

test('the reference oak at (-9, -12) is 8 m tall (±5%)', () => {
  const environment = buildEnvironment({ groundY: GROUND_Y, quality: 'balanced' });
  const matrix = new THREE.Matrix4(), position = new THREE.Vector3();
  let top = -Infinity, found = 0;
  for (const mesh of treeMeshes(environment.root)) {
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix); position.setFromMatrixPosition(matrix);
      if (Math.hypot(position.x + 9, position.z + 12) > 1e-6) continue;
      const geometry = mesh.geometry as THREE.BufferGeometry;
      geometry.computeBoundingBox();
      top = Math.max(top, geometry.boundingBox!.clone().applyMatrix4(matrix).max.y);
      found++;
    }
  }
  expect(found).toBe(2); // bark and leaves
  const height = top + GROUND_Y - environment.surfaceY(-9, -12);
  expect(height).toBeGreaterThan(8 * 0.95);
  expect(height).toBeLessThan(8 * 1.05);
  environment.dispose();
});

test('trees beyond 150 m use the lowest level of detail', () => {
  const environment = buildEnvironment({ groundY: 0, quality: 'high' });
  const meshes = treeMeshes(environment.root);
  const position = new THREE.Vector3(), matrix = new THREE.Matrix4();
  for (const id of ['pine', 'oak', 'ash', 'aspen']) {
    const far = meshes.find(mesh => mesh.name === `tree-${id}-band3-leaves`)!;
    const near = meshes.filter(mesh => mesh.name.startsWith(`tree-${id}-band`) && mesh.name.endsWith('-leaves') && mesh !== far);
    expect(far).toBeDefined();
    const triangles = (mesh: THREE.InstancedMesh) => (mesh.geometry as THREE.BufferGeometry).index!.count / 3;
    for (const other of near) expect(triangles(far)).toBeLessThanOrEqual(triangles(other));
    for (let i = 0; i < far.count; i++) {
      far.getMatrixAt(i, matrix); position.setFromMatrixPosition(matrix);
      expect(Math.hypot(position.x, position.z)).toBeGreaterThanOrEqual(150);
    }
  }
  environment.dispose();
});
