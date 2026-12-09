import { expect, test } from 'vitest';
import * as THREE from 'three';
import { buildEnvironment } from '../web/launch-environment.js';
import { makeFrame } from './scene-helpers.js';

function cameraAt(x: number, y: number, z: number) {
  const camera = new THREE.PerspectiveCamera(38, 1.6, 0.01, 32000000);
  camera.position.set(x, y, z); camera.lookAt(x, y + 1, z - 10); camera.updateMatrixWorld();
  return camera;
}

test('flying into a cloud whites out the fog and sky, and clears again outside', () => {
  const environment = buildEnvironment({ groundY: 0, quality: 'balanced' });
  const puffs = environment.world.getObjectByName('cloud-puffs-750m') as THREE.InstancedMesh;
  const centre = new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().fromArray(puffs.instanceMatrix.array, 0));
  const fog = environment.fog as THREE.FogExp2;
  const whiteout = (environment.sky as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material.uniforms.uWhiteout!;

  // The rocket (and camera) at the puff's centre: world moves down by the altitude.
  environment.update(makeFrame({ altitudeM: 750 + centre.y, camera: cameraAt(centre.x, 0, centre.z) }));
  expect(whiteout.value).toBeGreaterThan(0.9);
  expect(fog.density).toBeGreaterThan(0.02);

  environment.update(makeFrame({ altitudeM: 0, camera: cameraAt(2, 1.2, 4) }));
  expect(whiteout.value).toBe(0);
  expect(fog.density).toBeLessThan(1e-4);
  environment.dispose();
});

test('cloud layers fade out of view well before orbit and the sky goes dark', () => {
  const environment = buildEnvironment({ groundY: 0, quality: 'low' });
  const camera = cameraAt(3, 1, 6);
  environment.update(makeFrame({ altitudeM: 100000, camera }));
  const sky = (environment.sky as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material.uniforms;
  expect(sky.uSpace!.value).toBeGreaterThan(0.5);
  expect(environment.world.getObjectByName('earth-curvature')!.visible).toBe(true);
  expect(environment.stars.visible).toBe(true);
  environment.dispose();
});
