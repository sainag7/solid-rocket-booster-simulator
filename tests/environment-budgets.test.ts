import { expect, test } from 'vitest';
import * as THREE from 'three';
import { buildEnvironment } from '../web/launch-environment.js';
import { ASSET_SOURCES } from '../web/scene/asset-manifest.js';
import type { Quality } from '../web/scene/contracts.js';
import { QUALITIES, QUALITY_BUDGETS } from '../web/scene/quality.js';
import { fakeTextures, makeFrame } from './scene-helpers.js';

/** Triangles drawn by visible meshes (instanced meshes count every instance). */
function visibleTriangles(root: THREE.Object3D) {
  let total = 0;
  const visit = (node: THREE.Object3D) => {
    if (!node.visible) return;
    if (node instanceof THREE.Mesh) {
      const geometry = node.geometry as THREE.BufferGeometry;
      const triangles = (geometry.index ? geometry.index.count : geometry.attributes.position!.count) / 3;
      total += triangles * (node instanceof THREE.InstancedMesh ? node.count : 1);
    }
    node.children.forEach(visit);
  };
  visit(root);
  return total;
}

function padCamera() {
  const camera = new THREE.PerspectiveCamera(38, 1.6, 0.01, 32000000);
  camera.position.set(2, 1.2, 4); camera.lookAt(0, 0.3, 0); camera.updateMatrixWorld();
  return camera;
}

const LIMITS: Record<Quality, number> = { high: 1_500_000, balanced: 1_000_000, low: 300_000 };

test.each(QUALITIES)('%s environment builds quickly and stays inside its triangle budget', quality => {
  const start = performance.now();
  const e = buildEnvironment({ groundY: -0.0126, quality });
  const buildMs = performance.now() - start;
  e.update(makeFrame({ altitudeM: 0, camera: padCamera(), quality }));
  const atPad = visibleTriangles(e.root);
  const high = padCamera(); high.position.set(30000, 95000, 60000); high.lookAt(0, 0, 0); high.updateMatrixWorld();
  e.update(makeFrame({ altitudeM: 100000, camera: high, quality }));
  const fromOrbit = visibleTriangles(e.root);
  console.info(`[environment ${quality}] build ${buildMs.toFixed(0)} ms, ${atPad.toLocaleString('en-US')} triangles at the pad, ${fromOrbit.toLocaleString('en-US')} from 100 km`);
  expect(atPad).toBeLessThanOrEqual(LIMITS[quality]);
  expect(fromOrbit).toBeLessThanOrEqual(LIMITS[quality]);
  expect(buildMs).toBeLessThan(6000);
  e.dispose();
});

test.each(QUALITIES)('%s texture requests name files that ship in the asset manifest', quality => {
  const credited = new Set(ASSET_SOURCES.flatMap(source => source.files));
  const e = buildEnvironment({ groundY: 0, quality });
  const requests = e.textureRequests(quality);
  expect(requests.length).toBeGreaterThan(10);
  for (const request of requests) {
    expect(credited.has(request.path), request.path).toBe(true);
    expect(request.colorSpace).toBe(/(color|leaves|earth)/.test(request.key) ? 'srgb' : 'linear');
  }
  expect(new Set(requests.map(request => request.key)).size).toBe(requests.length);
  const tier = QUALITY_BUDGETS[quality];
  expect(requests.some(request => request.path.endsWith(`color-${tier.textureTier}.webp`))).toBe(true);
  expect(requests.some(request => request.path.endsWith(`blue-marble-${tier.earthTexture}.webp`))).toBe(true);
  e.dispose();
});

test('applies (partial and repeated) textures, then disposes without touching loaded textures', () => {
  const e = buildEnvironment({ groundY: -0.05, quality: 'low' });
  const requests = e.textureRequests('low');
  const textures = fakeTextures(requests);
  const disposed: string[] = [];
  textures.forEach((texture, key) => texture.addEventListener('dispose', () => disposed.push(key)));
  e.applyTextures(new Map([...textures].slice(0, 4)));
  e.applyTextures(textures);
  e.applyTextures(fakeTextures(e.textureRequests('high')));
  e.update(makeFrame({ altitudeM: 10, camera: padCamera() }));
  const ground = (e.world.getObjectByName('grassland-near') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material;
  expect(ground.map).toBeInstanceOf(THREE.Texture);
  expect(ground.aoMap).toBe(ground.roughnessMap);
  expect(ground.metalnessMap).toBe(ground.roughnessMap);
  expect(() => e.dispose()).not.toThrow();
  expect(disposed).toEqual([]);
});

test('photo objects are near-field only', () => {
  const e = buildEnvironment({ groundY: -0.0126, quality: 'high' });
  e.update(makeFrame({ altitudeM: 0, camera: padCamera() }));
  e.root.updateMatrixWorld(true);
  const objects = e.photoObjects!();
  expect(objects.length).toBeGreaterThan(4);
  const names = new Set<string>();
  for (const object of objects) object.traverse(node => { names.add(node.name); });
  for (const banned of ['earth-curvature', 'atmosphere-limb', 'sky-dome', 'stars']) expect(names.has(banned)).toBe(false);
  expect([...names].some(name => name.startsWith('cloud'))).toBe(false);
  for (const object of objects) {
    const bounds = new THREE.Box3().setFromObject(object);
    expect(Math.max(bounds.max.x - bounds.min.x, bounds.max.z - bounds.min.z), object.name).toBeLessThanOrEqual(310);
  }
  e.dispose();
});
