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
  // The three nearest instances (x = 10, 20, 30) are kept; each palette colour becomes one baked mesh.
  expect(photo.stats).toMatchObject({ instancesExpanded: 3, instancesSkipped: 2, triangles: 36, meshes: 2 });
  const meshes = photo.scene.children as THREE.Mesh[];
  expect(meshes).toHaveLength(2);
  expect(new Set(meshes.map(mesh => mesh.material)).size).toBe(2);
  const spans = meshes.map(mesh => {
    const box = new THREE.Box3().setFromObject(mesh);
    return [Math.round(box.min.x), Math.round(box.max.x)];
  });
  // '#336633' instances sit at x = 10 and 20, the '#446644' one at x = 30 (boxes are 1 m wide).
  // Boxes span x ± 0.5 m: [9.5, 20.5] and [29.5, 30.5], rounded.
  expect(spans).toEqual([[10, 21], [30, 31]]);
  const triangles = meshes.reduce((sum, mesh) => sum + mesh.geometry.index!.count / 3, 0);
  expect(triangles).toBe(36);
  photo.dispose();
});

test('bakes many instances into one mesh so the path tracer sees few materials', () => {
  const blade = new THREE.PlaneGeometry(0.02, 0.3);
  blade.setAttribute('aBend', new THREE.BufferAttribute(new Float32Array(blade.attributes['position']!.count), 1));
  const grass = new THREE.InstancedMesh(blade, new THREE.MeshStandardMaterial({ color: '#557733', vertexColors: false }), 4000);
  const matrix = new THREE.Matrix4();
  for (let i = 0; i < grass.count; i++) grass.setMatrixAt(i, matrix.makeTranslation((i % 80) * 0.1 - 4, 0, Math.floor(i / 80) * 0.1 - 2.5));
  const photo = buildPhotoScene([grass], options);
  expect(photo.scene.children).toHaveLength(1);
  const baked = (photo.scene.children[0] as THREE.Mesh).geometry;
  expect(baked.getAttribute('position').count).toBe(4000 * blade.attributes['position']!.count);
  expect(baked.getAttribute('aBend')).toBeUndefined();
  expect(photo.stats).toMatchObject({ instancesExpanded: 4000, meshes: 1 });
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

test('splits multi-material meshes so every photo mesh has exactly one material', () => {
  // A cylinder has three groups (side, top cap, bottom cap), like the pad's blast deflector.
  const geometry = new THREE.CylinderGeometry(0.5, 0.5, 0.1, 16);
  const [side, top, bottom] = ['#888888', '#aaaaaa', '#666666'].map(color => new THREE.MeshStandardMaterial({ color }));
  const deflector = new THREE.Mesh(geometry, [side!, top!, bottom!]);
  const instanced = new THREE.InstancedMesh(geometry, [side!, top!, bottom!], 2);
  instanced.setMatrixAt(0, new THREE.Matrix4().makeTranslation(2, 0, 0));
  instanced.setMatrixAt(1, new THREE.Matrix4().makeTranslation(4, 0, 0));
  const photo = buildPhotoScene([deflector, instanced], options);
  const meshes = photo.scene.children as THREE.Mesh[];
  expect(meshes.every(mesh => !Array.isArray(mesh.material))).toBe(true);
  expect(meshes).toHaveLength(6); // three pieces of the plain mesh, three baked batches of the instances
  expect(meshes.slice(0, 3).map(mesh => mesh.material)).toEqual([side, top, bottom]);
  // The pieces share the source vertices and together cover every triangle exactly once.
  expect(meshes[0]!.geometry.getAttribute('position')).toBe(geometry.getAttribute('position'));
  const pieceTriangles = meshes.slice(0, 3).reduce((sum, mesh) => sum + mesh.geometry.index!.count / 3, 0);
  expect(pieceTriangles).toBe(geometry.index!.count / 3);
  photo.dispose();
});
