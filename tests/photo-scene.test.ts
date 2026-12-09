import { expect, test } from 'vitest';
import * as THREE from 'three';
import { buildPhotoScene, withRgbaColors } from '../web/scene/photo-scene.js';

const options = { focus: new THREE.Vector3(), radiusM: 500, triangleBudget: 1e6 };

test('copies standard meshes with their world transform and leaves the originals alone', () => {
  const world = new THREE.Group(); world.position.y = -120;
  const material = new THREE.MeshStandardMaterial({ color: '#808080' });
  const pad = new THREE.Mesh(new THREE.BoxGeometry(1, 0.1, 1), material);
  pad.position.set(2, 0.05, 0); world.add(pad);
  const photo = buildPhotoScene([pad], options);
  expect(photo.scene.children).toHaveLength(1);
  const copy = photo.scene.children[0] as THREE.Mesh;
  expect(copy).not.toBe(pad);
  expect(copy.geometry).toBe(pad.geometry);
  expect(copy.material).toBe(material);
  expect(copy.getWorldPosition(new THREE.Vector3()).toArray()).toEqual([2, -119.95, 0]);
  expect(pad.parent).toBe(world);
  photo.dispose();
  expect(pad.material).toBe(material);
});

test('swaps PhotoStandIn materials for emissive standard stand-ins and drops other shaders', () => {
  const flameMaterial = new THREE.ShaderMaterial({ transparent: true });
  flameMaterial.userData['photo'] = { color: '#ffb46b', emissiveIntensity: 12, opacity: 0.8 };
  const flame = new THREE.Mesh(new THREE.ConeGeometry(0.02, 0.3, 8), flameMaterial);
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1), new THREE.ShaderMaterial());
  const basic = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial());
  const points = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial());
  const light = new THREE.PointLight('#ffaa55', 10);
  flame.add(light);
  const photo = buildPhotoScene([flame, sky, basic, points], options);
  expect(photo.scene.children).toHaveLength(1);
  const standIn = (photo.scene.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial;
  expect(standIn.isMeshStandardMaterial).toBe(true);
  expect(standIn.color.getHexString()).toBe('ffb46b');
  expect(standIn.emissive.getHexString()).toBe('ffb46b');
  expect(standIn.emissiveIntensity).toBe(12);
  expect(standIn.opacity).toBe(0.8);
  expect(standIn.transparent).toBe(true);
  expect(photo.stats).toMatchObject({ standIns: 1, skippedMaterials: 2 });
  let lights = 0; photo.scene.traverse(node => { if ((node as THREE.Light).isLight) lights++; });
  expect(lights).toBe(0);
  let disposed = false; standIn.addEventListener('dispose', () => { disposed = true; });
  photo.dispose();
  expect(disposed).toBe(true);
});

test('expands instanced meshes nearest-first within the triangle budget, with palette colours', () => {
  const geometry = new THREE.BoxGeometry(1, 1, 1); // 12 triangles
  const trees = new THREE.InstancedMesh(geometry, new THREE.MeshStandardMaterial({ color: '#ffffff' }), 6);
  const matrix = new THREE.Matrix4();
  [5, 1, 3, 2, 4].forEach((x, i) => { trees.setMatrixAt(i, matrix.makeTranslation(x * 10, 0, 0)); trees.setColorAt(i, new THREE.Color(i % 2 ? '#336633' : '#446644')); });
  trees.setMatrixAt(5, matrix.makeScale(0, 0, 0)); // hidden slot
  const photo = buildPhotoScene([trees], { ...options, triangleBudget: 36 });
  const xs = photo.scene.children.map(child => Math.round(child.getWorldPosition(new THREE.Vector3()).x));
  expect(xs).toEqual([10, 20, 30]);
  expect(photo.stats).toMatchObject({ instancesExpanded: 3, instancesSkipped: 2, triangles: 36 });
  const materials = new Set(photo.scene.children.map(child => (child as THREE.Mesh).material));
  expect(materials.size).toBe(2);
  photo.dispose();
});

test('never copies the Earth sphere or scenery far outside the photo radius', () => {
  const earth = new THREE.Mesh(new THREE.SphereGeometry(6371000, 8, 6), new THREE.MeshStandardMaterial());
  earth.position.y = -6371000;
  const farHill = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  farHill.position.set(9000, 0, 0);
  const hidden = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  hidden.visible = false;
  const parentHidden = new THREE.Group(); parentHidden.visible = false;
  const grass = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); parentHidden.add(grass);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(24000, 24000), new THREE.MeshStandardMaterial());
  const photo = buildPhotoScene([earth, farHill, hidden, grass, ground], options);
  expect(photo.scene.children.map(child => (child as THREE.Mesh).geometry)).toEqual([ground.geometry]);
  photo.dispose();
});

test('vertex colours reach the path tracer as RGBA, sharing every other attribute', () => {
  const geometry = new THREE.PlaneGeometry(10, 10, 2, 2);
  const rgb = new Uint8Array(geometry.attributes['position']!.count * 3).fill(128);
  geometry.setAttribute('color', new THREE.BufferAttribute(rgb, 3, true));
  const ground = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true }));
  const photo = buildPhotoScene([ground], options);
  const copy = photo.scene.children[0] as THREE.Mesh;
  const color = copy.geometry.getAttribute('color');
  expect(copy.geometry).not.toBe(geometry);
  expect(color.itemSize).toBe(4);
  expect(color.getX(3)).toBeCloseTo(128 / 255, 6);
  expect(color.getW(3)).toBe(1);
  expect(copy.geometry.getAttribute('position')).toBe(geometry.getAttribute('position'));
  expect(copy.geometry.index).toBe(geometry.index);
  expect(geometry.getAttribute('color').itemSize).toBe(3);
  // Geometry without RGB colours is used as is.
  const plain = new THREE.BoxGeometry();
  expect(withRgbaColors(plain)).toBe(plain);
  photo.dispose();
});
