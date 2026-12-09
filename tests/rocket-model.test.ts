import { expect, test } from 'vitest';
import * as THREE from 'three';
import { buildRocket, createRocket } from '../web/rocket-model.js';
import { initialConfiguration, selectClass } from '../web/configuration.js';
import type { Configuration } from '../web/configuration.js';
import { ASSET_SOURCES } from '../web/scene/asset-manifest.js';
import type { DecalSpec } from '../web/scene/contracts.js';
import { buildTier, rocketLayout } from '../web/scene/rocket/layout.js';
import { c6 } from './helpers.js';
import { fakeTextures } from './scene-helpers.js';

function dispose(group: THREE.Group) {
  const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>();
  group.traverse(node => {
    if (node instanceof THREE.Mesh) {
      geometries.add(node.geometry);
      (Array.isArray(node.material) ? node.material : [node.material]).forEach(material => materials.add(material));
    }
  });
  geometries.forEach(geometry => geometry.dispose()); materials.forEach(material => material.dispose());
}
const configFor = (letter: 'A' | 'C' | 'D' | 'E' | 'H' | 'J' | 'O') => selectClass(initialConfiguration(c6), letter);
const worldBounds = (object: THREE.Object3D) => { object.updateWorldMatrix(true, true); return new THREE.Box3().setFromObject(object); };
const meshes = (root: THREE.Object3D) => { const list: THREE.Mesh[] = []; root.traverse(node => { if (node instanceof THREE.Mesh) list.push(node); }); return list; };
const materialsOf = (mesh: THREE.Mesh) => Array.isArray(mesh.material) ? mesh.material : [mesh.material];
const angleDiff = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

test.each(['A', 'C', 'H', 'O'] as const)('class %s meshes use the configured metres without display scaling', letter => {
  const c = configFor(letter);
  const rocket = buildRocket(c, false);
  const motor = rocket.getObjectByName('motor')!;
  const motorSize = new THREE.Box3().setFromObject(motor).getSize(new THREE.Vector3());
  expect(motorSize.y).toBeCloseTo(c.motorLengthM, 6);
  expect(motorSize.x).toBeCloseTo(c.motorDiameterM, 6);
  const body = rocket.getObjectByName('body')!;
  const bodySize = new THREE.Box3().setFromObject(body).getSize(new THREE.Vector3());
  expect(bodySize.y).toBeCloseTo(c.bodyLengthM, 6);
  expect(bodySize.x).toBeCloseTo(c.bodyDiameterM, 6);
  const nose = rocket.getObjectByName('nose')!;
  const noseBounds = new THREE.Box3().setFromObject(nose);
  expect(noseBounds.max.y).toBeCloseTo(c.bodyLengthM + c.noseLengthM, 6);
  expect(rocket.children.filter(node => node.name.startsWith('fin-'))).toHaveLength(c.finCount);
  dispose(rocket);
});
test.each(['conical', 'ogive', 'parabolic'] as const)('nose %s and three fins remain finite for short and long custom geometry', noseShape => {
  for (const noseLengthM of [0.01, 10]) {
    const rocket = buildRocket({ ...initialConfiguration(c6), noseShape, noseLengthM, finCount: 3 }, true);
    const body = rocket.getObjectByName('body') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(body.material.transparent).toBe(true);
    expect(body.material.depthWrite).toBe(false);
    expect(body.material.opacity).toBeLessThan(0.2);
    expect(rocket.children.filter(node => node.name.startsWith('fin-'))).toHaveLength(3);
    rocket.traverse(node => {
      if (node instanceof THREE.Mesh) expect(Array.from(node.geometry.attributes.position!.array).every(Number.isFinite)).toBe(true);
    });
    dispose(rocket);
  }
});

test('extreme custom airframes and motors stay finite in every tier and mode', () => {
  const extremes: Partial<Configuration>[] = [
    { bodyDiameterM: 0.01, bodyLengthM: 0.05, motorDiameterM: 0.03, motorLengthM: 0.02, finRootM: 0.005, finTipM: 0.001, finSpanM: 0.005, finSweepM: 10, finOffsetM: 0 },
    { bodyDiameterM: 2, bodyLengthM: 30, motorDiameterM: 1, motorLengthM: 6, finRootM: 10, finTipM: 10, finSpanM: 5, finSweepM: 0, finOffsetM: 10 },
    { bodyDiameterM: 0.05, motorDiameterM: 0.2, motorLengthM: 3, noseLengthM: 0.01 },
  ];
  for (const letter of ['B', 'F', 'M'] as const) {
    for (const extreme of extremes) {
      for (const cutaway of [false, true]) {
        const rocket = createRocket({ ...configFor(letter === 'B' ? 'A' : letter === 'F' ? 'E' : 'O'), ...extreme }, { cutaway, quality: 'low' });
        for (const mesh of meshes(rocket.root)) {
          expect(Array.from(mesh.geometry.attributes.position!.array).every(Number.isFinite), mesh.name).toBe(true);
          if (mesh.geometry.attributes.normal) expect(Array.from(mesh.geometry.attributes.normal.array).every(Number.isFinite), mesh.name).toBe(true);
        }
        expect(Object.values(rocket.handles).filter(value => typeof value === 'number').every(Number.isFinite)).toBe(true);
        rocket.dispose();
      }
    }
  }
});

test('build style follows the motor class tier', () => {
  expect(['A', 'B', 'C', 'D'].map(buildTier)).toEqual(['model', 'model', 'model', 'model']);
  expect(['E', 'F', 'G'].map(buildTier)).toEqual(['mid', 'mid', 'mid']);
  expect(['H', 'I', 'J', 'K', 'L', 'M', 'N', 'O'].every(letter => buildTier(letter) === 'high')).toBe(true);
  const model = buildRocket(configFor('C'), false), high = buildRocket(configFor('H'), false);
  // Estes-style kit: paper lug, clay nozzle, kraft casing, no rail buttons or retainer.
  expect(model.getObjectByName('launch-lug')).toBeDefined();
  expect(model.getObjectByName('engine-hook')).toBeDefined();
  expect(model.getObjectByName('rail-button-1')).toBeUndefined();
  expect(model.getObjectByName('motor-retainer')).toBeUndefined();
  // Reloadable hardware: aluminium casing, retainer, two Delrin buttons.
  expect(high.getObjectByName('launch-lug')).toBeUndefined();
  expect(high.getObjectByName('rail-button-2')).toBeDefined();
  expect(high.getObjectByName('motor-retainer-cap')).toBeDefined();
  const casing = high.getObjectByName('motor-casing') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  expect(casing.material.metalness).toBe(1);
  const paint = model.getObjectByName('body') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial>;
  expect(paint.material).toBeInstanceOf(THREE.MeshPhysicalMaterial);
  expect(paint.material.clearcoat).toBeGreaterThan(0.5);
  dispose(model); dispose(high);
});

test.each(['A', 'C', 'D', 'E', 'H', 'J', 'O'] as const)('class %s uses only path-traceable PBR materials and casts shadows', letter => {
  for (const cutaway of [false, true]) {
    const rocket = createRocket(configFor(letter), { cutaway, quality: 'high', decalPainter: () => new THREE.Texture() });
    for (const mesh of meshes(rocket.root)) {
      for (const material of materialsOf(mesh)) expect(material instanceof THREE.MeshStandardMaterial, `${mesh.name} ${material.type}`).toBe(true);
      expect(mesh.receiveShadow).toBe(true);
      if (!mesh.name.startsWith('decal') && !(cutaway && mesh.name === 'body')) expect(mesh.castShadow, mesh.name).toBe(true);
    }
    rocket.dispose();
  }
});

test.each(['A', 'C', 'D', 'H', 'O'] as const)('class %s handles match the modelled nozzle, guide and length', letter => {
  const c = configFor(letter);
  const rocket = createRocket(c, { cutaway: false });
  const { handles, root } = rocket;
  const motor = worldBounds(root.getObjectByName('motor')!);
  // Nozzle exit plane at the motor's aft end, below the body, above the runtime's pad surface.
  expect(handles.nozzleExit.parent).toBe(root);
  expect(handles.nozzleExit.position.x).toBe(0); expect(handles.nozzleExit.position.z).toBe(0);
  expect(handles.nozzleExit.position.y).toBeCloseTo(motor.min.y, 6);
  expect(handles.nozzleExit.position.y).toBeLessThan(0);
  expect(handles.nozzleExit.position.y).toBeGreaterThan(-c.motorDiameterM * 0.7);
  expect(handles.nozzleExit.scale.toArray()).toEqual([1, 1, 1]);
  expect(handles.nozzleExit.quaternion.toArray()).toEqual([0, 0, 0, 1]);
  expect(handles.exitDiameterM).toBeGreaterThan(0);
  expect(handles.exitDiameterM).toBeLessThanOrEqual(c.motorDiameterM);
  // The nozzle mesh's exit opening has that diameter.
  const nozzle = root.getObjectByName('motor-nozzle') as THREE.Mesh;
  const position = nozzle.geometry.attributes.position!;
  let exitRadius = Infinity;
  for (let i = 0; i < position.count; i++) {
    if (Math.abs(position.getY(i) - handles.nozzleExit.position.y) < 1e-9) exitRadius = Math.min(exitRadius, Math.hypot(position.getX(i), position.getZ(i)));
  }
  expect(exitRadius * 2).toBeCloseTo(handles.exitDiameterM, 6);
  expect(handles.lengthM).toBeCloseTo(worldBounds(root.getObjectByName('nose')!).max.y - handles.nozzleExit.position.y, 6);
  // Guide sits between two fins, at railAngle / railOffsetM.
  const finAngles = Array.from({ length: c.finCount }, (_, i) => i * Math.PI * 2 / c.finCount);
  expect(Math.min(...finAngles.map(angle => angleDiff(angle, handles.railAngle)))).toBeCloseTo(Math.PI / c.finCount, 9);
  const radius = c.bodyDiameterM / 2;
  if (buildTier(letter) === 'model') {
    const lug = root.getObjectByName('launch-lug')!;
    const centre = worldBounds(lug).getCenter(new THREE.Vector3());
    expect(Math.hypot(centre.x, centre.z)).toBeCloseTo(handles.railOffsetM, 6);
    expect(Math.atan2(centre.z, centre.x)).toBeCloseTo(handles.railAngle, 6);
    const lugSize = worldBounds(lug).getSize(new THREE.Vector3());
    // Lug touches the tube: offset = body radius + lug outer radius.
    expect(handles.railOffsetM - radius).toBeCloseTo(Math.max(lugSize.x, lugSize.z) / 2, 4);
  } else {
    const layout = rocketLayout(c);
    if (layout.guide.kind !== 'rail') throw new Error('expected a rail guide');
    for (const name of ['rail-button-1', 'rail-button-2']) {
      const button = root.getObjectByName(name)!;
      expect(Math.atan2(button.position.z, button.position.x)).toBeCloseTo(handles.railAngle, 9);
      const tip = new THREE.Vector3(0, layout.guide.button.baseM + layout.guide.button.neckM + layout.guide.button.headM, 0).applyQuaternion(button.quaternion).add(button.position);
      const railFace = handles.railOffsetM - layout.guide.profile.widthM / 2;
      // Head inside the slot cavity, base flange clear of the rail face.
      expect(Math.hypot(tip.x, tip.z)).toBeGreaterThan(railFace + layout.guide.profile.lipM);
      expect(Math.hypot(tip.x, tip.z)).toBeLessThan(railFace + layout.guide.profile.lipM + layout.guide.profile.cavityDepthM);
      expect(railFace - radius).toBeGreaterThan(layout.guide.button.baseM);
    }
  }
  rocket.dispose();
});

test('texture requests exist in the asset manifest, apply without a DOM, and are not disposed by the rocket', () => {
  const manifest = new Set(ASSET_SOURCES.flatMap(source => source.files));
  for (const letter of ['C', 'E', 'O'] as const) {
    const rocket = createRocket(configFor(letter), { cutaway: letter === 'E', quality: 'high' });
    const requests = rocket.textureRequests('high');
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) expect(manifest.has(request.path), request.path).toBe(true);
    expect(rocket.textureRequests('low').some(request => request.key.endsWith('-normal'))).toBe(false);
    const textures = fakeTextures(requests);
    rocket.applyTextures(textures);
    const used = new Set<THREE.Texture>();
    for (const mesh of meshes(rocket.root)) for (const material of materialsOf(mesh)) for (const value of Object.values(material)) if (value instanceof THREE.Texture) used.add(value);
    for (const texture of textures.values()) expect(used.has(texture)).toBe(true);
    let disposed = 0;
    for (const texture of textures.values()) texture.addEventListener('dispose', () => { disposed++; });
    rocket.applyTextures(new Map()); // partial/empty sets keep the current look
    rocket.dispose();
    expect(disposed).toBe(0);
  }
});

test('decals are painted only with a painter, and painted textures and geometry are disposed', () => {
  const plain = createRocket(configFor('C'), { cutaway: false });
  expect(meshes(plain.root).some(mesh => mesh.name.startsWith('decal') || mesh.name === 'motor-label')).toBe(false);
  plain.dispose();
  const specs: DecalSpec[] = [], painted: THREE.Texture[] = [];
  const painter = (spec: DecalSpec) => { specs.push(spec); const texture = new THREE.Texture(); painted.push(texture); return texture; };
  const rocket = createRocket(configFor('C'), { cutaway: false, designation: 'C6', decalPainter: painter });
  expect(specs.map(spec => spec.lines.join(' '))).toEqual(['C6', 'ALTAIR']);
  expect(meshes(rocket.root).filter(mesh => mesh.name.startsWith('decal'))).toHaveLength(2);
  const cut = createRocket(configFor('C'), { cutaway: true, designation: 'C6', decalPainter: painter });
  expect(cut.root.getObjectByName('motor-label')).toBeDefined();
  expect(meshes(cut.root).some(mesh => mesh.name.startsWith('decal'))).toBe(false);
  const high = createRocket(configFor('O'), { cutaway: false, designation: '21062O3400-P', decalPainter: painter });
  expect(specs.at(-1)!.lines).toEqual(['O3400']);
  let disposedTextures = 0, disposedGeometries = 0;
  for (const texture of painted) texture.addEventListener('dispose', () => { disposedTextures++; });
  const geometries = new Set([rocket, cut, high].flatMap(module => meshes(module.root).map(mesh => mesh.geometry)));
  for (const geometry of geometries) geometry.addEventListener('dispose', () => { disposedGeometries++; });
  const geometryCount = geometries.size;
  for (const module of [rocket, cut, high]) module.dispose();
  expect(disposedTextures).toBeGreaterThanOrEqual(painted.length);
  expect(disposedGeometries).toBe(geometryCount);
});

test('cut-away keeps the motor visible: internals are opened towards the camera and the mount is cut too', () => {
  const c = configFor('H');
  const whole = createRocket(c, { cutaway: false }), cut = createRocket(c, { cutaway: true });
  expect(cut.root.getObjectByName('motor-grain-1')).toBeDefined();
  expect(cut.root.getObjectByName('motor-liner')).toBeDefined();
  expect(whole.root.getObjectByName('motor-grain-1')).toBeUndefined();
  // A cut part has no vertex on the camera side (azimuth of the default camera, atan2(3, 1.7)).
  const camera = Math.atan2(3, 1.7);
  for (const name of ['motor-casing', 'motor-mount-tube', 'motor-grain-1']) {
    const position = (cut.root.getObjectByName(name) as THREE.Mesh).geometry.attributes.position!;
    let facing = 0;
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i), z = position.getZ(i);
      if (Math.hypot(x, z) > 1e-6 && angleDiff(Math.atan2(z, x), camera) < 0.5) facing++;
    }
    expect(facing, name).toBe(0);
  }
  whole.dispose(); cut.dispose();
});
