import { expect, test } from 'vitest';
import * as THREE from 'three';
import { initialConfiguration, selectClass } from '../web/configuration.js';
import { createRocket } from '../web/rocket-model.js';
import { ASSET_SOURCES } from '../web/scene/asset-manifest.js';
import { createLaunchPad } from '../web/scene/launch-pad.js';
import { rocketLayout } from '../web/scene/rocket/layout.js';
import { c6 } from './helpers.js';
import { fakeTextures } from './scene-helpers.js';

type Letter = 'A' | 'C' | 'D' | 'E' | 'H' | 'I' | 'J' | 'O';
const configFor = (letter: Letter) => selectClass(initialConfiguration(c6), letter);
const bounds = (object: THREE.Object3D) => { object.updateWorldMatrix(true, true); return new THREE.Box3().setFromObject(object, true); };
/** The runtime's pad surface for this configuration (web/scene/runtime.browser.ts). */
const runtimeGroundY = (motorDiameterM: number) => -motorDiameterM * 0.7;

function build(letter: Letter, railLengthM?: number) {
  const base = configFor(letter);
  const c = railLengthM === undefined ? base : { ...base, railLengthM, railIsCustom: true };
  const rocket = createRocket(c, { cutaway: false });
  const groundY = runtimeGroundY(c.motorDiameterM);
  const pad = createLaunchPad(c, rocket.handles, groundY);
  return { c, rocket, pad, groundY };
}

test.each(['A', 'C', 'D', 'E', 'H', 'I', 'J', 'O'] as const)('class %s guide is railLengthM long and lines up with the rocket handles', letter => {
  const { c, rocket, pad, groundY } = build(letter);
  expect(pad.root.position.y).toBe(groundY);
  const model = 'ABCD'.includes(letter);
  const guide = pad.root.getObjectByName(model ? 'launch-rod' : 'launch-rail')!;
  expect(guide).toBeDefined();
  const box = bounds(guide), size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
  expect(size.y).toBeCloseTo(c.railLengthM, 6);
  expect(centre.x).toBeCloseTo(Math.cos(rocket.handles.railAngle) * rocket.handles.railOffsetM, 6);
  expect(centre.z).toBeCloseTo(Math.sin(rocket.handles.railAngle) * rocket.handles.railOffsetM, 6);
  const layout = rocketLayout(c);
  if (model) {
    if (layout.guide.kind !== 'rod') throw new Error('expected a rod');
    // 1/8" rod for A–C, 3/16" for D, passing through the lug's bore.
    expect(Math.max(size.x, size.z)).toBeCloseTo(letter === 'D' ? 0.0047625 : 0.003175, 5);
    expect(Math.max(size.x, size.z) / 2).toBeLessThan(layout.guide.lugInnerRadiusM);
  } else {
    if (layout.guide.kind !== 'rail') throw new Error('expected a rail');
    const width = 'EHI'.includes(letter) ? 0.0254 : 0.0381;
    expect(layout.guide.profile.widthM).toBe(width);
    // Square section turned so a slot faces the rocket axis; buttons ride in it.
    const inner = rocket.handles.railOffsetM - width / 2;
    expect(inner).toBeGreaterThan(c.bodyDiameterM / 2 + layout.guide.button.baseM);
    expect(inner).toBeLessThan(c.bodyDiameterM / 2 + layout.guide.button.baseM + layout.guide.button.neckM);
    const rail = guide as THREE.Mesh;
    const position = rail.geometry.attributes.position!, local = new THREE.Vector3();
    let nearest = Infinity;
    for (let i = 0; i < position.count; i++) {
      local.fromBufferAttribute(position, i); rail.localToWorld(local);
      nearest = Math.min(nearest, Math.hypot(local.x, local.z));
    }
    // Closest material to the axis: the lips either side of the slot opening on the inner face.
    expect(nearest).toBeCloseTo(Math.hypot(inner, layout.guide.profile.openingM / 2), 6);
  }
  rocket.dispose(); pad.dispose();
});

test.each(['A', 'C', 'D', 'H', 'O'] as const)('class %s pad stands on the ground and leaves the nozzle and body tube clear', letter => {
  const { rocket, pad, groundY } = build(letter);
  const padBounds = bounds(pad.root);
  expect(padBounds.min.y).toBeGreaterThanOrEqual(groundY - 1e-9);
  const plate = bounds(pad.root.getObjectByName('blast-deflector')!);
  const rocketBounds = bounds(rocket.root);
  // Deflector under the nozzle, below the vehicle's lowest point, and within a few centimetres of groundY.
  expect(plate.max.y).toBeLessThan(rocketBounds.min.y);
  expect(plate.max.y).toBeLessThan(rocket.handles.nozzleExit.position.y);
  expect(plate.max.y - groundY).toBeLessThan(0.03);
  expect(plate.containsPoint(new THREE.Vector3(0, (plate.min.y + plate.max.y) / 2, 0))).toBe(true);
  // Above the vehicle's lowest point nothing but the guide and its stop comes into the vehicle's outline.
  const layout = rocketLayout(configFor(letter));
  // Occupied volume: the body tube above y = 0, the motor hardware (mount, hook, retainer) below it.
  const hardwareRadius = layout.retainer ? layout.retainer.bodyOuterRadius : layout.mountOuterRadius + 0.001;
  const vertex = new THREE.Vector3();
  pad.root.traverse(node => {
    if (!(node instanceof THREE.Mesh) || ['launch-rod', 'launch-rail', 'rod-clip', 'rail-stop', 'blast-deflector'].includes(node.name)) return;
    const position = node.geometry.attributes.position!;
    for (let i = 0; i < position.count; i++) {
      vertex.fromBufferAttribute(position, i); node.localToWorld(vertex);
      if (vertex.y > rocketBounds.min.y && Math.hypot(vertex.x, vertex.z) < (vertex.y >= 0 ? layout.radius : hardwareRadius)) expect.fail(`${node.name} reaches into the vehicle`);
    }
  });
  rocket.dispose(); pad.dispose();
});

test('custom rail lengths are honoured at both editor limits', () => {
  for (const length of [0.1, 20]) {
    for (const letter of ['C', 'O'] as const) {
      const { pad, rocket } = build(letter, length);
      const guide = pad.root.getObjectByName(letter === 'C' ? 'launch-rod' : 'launch-rail')!;
      expect(bounds(guide).getSize(new THREE.Vector3()).y).toBeCloseTo(length, 6);
      pad.root.traverse(node => { if (node instanceof THREE.Mesh) expect(Array.from(node.geometry.attributes.position!.array).every(Number.isFinite)).toBe(true); });
      rocket.dispose(); pad.dispose();
    }
  }
});

test('pad texture requests exist in the manifest and fake textures apply and survive dispose', () => {
  const manifest = new Set(ASSET_SOURCES.flatMap(source => source.files));
  for (const letter of ['C', 'H'] as const) {
    const { pad, rocket } = build(letter);
    const requests = pad.textureRequests('balanced');
    for (const request of requests) expect(manifest.has(request.path), request.path).toBe(true);
    const textures = fakeTextures(requests);
    pad.applyTextures(textures);
    let disposed = 0;
    for (const texture of textures.values()) texture.addEventListener('dispose', () => { disposed++; });
    const materials = new Set<THREE.Material>();
    pad.root.traverse(node => { if (node instanceof THREE.Mesh) for (const material of Array.isArray(node.material) ? node.material : [node.material]) materials.add(material); });
    for (const material of materials) expect(material instanceof THREE.MeshStandardMaterial).toBe(true);
    let disposedMaterials = 0;
    for (const material of materials) material.addEventListener('dispose', () => { disposedMaterials++; });
    pad.dispose(); rocket.dispose();
    expect(disposed).toBe(0);
    expect(disposedMaterials).toBe(materials.size);
  }
});

test('the deflector rises on its stand only when the runtime leaves room under the nozzle', () => {
  const c = configFor('C');
  const rocket = createRocket(c, { cutaway: false });
  const low = createLaunchPad(c, rocket.handles, -0.0126), high = createLaunchPad(c, rocket.handles, -0.25);
  const top = (pad: typeof low, groundY: number) => bounds(pad.root.getObjectByName('blast-deflector')!).max.y - groundY;
  expect(top(low, -0.0126)).toBeLessThan(0.006);
  expect(top(high, -0.25)).toBeGreaterThan(0.15);
  expect(bounds(high.root.getObjectByName('blast-deflector')!).max.y).toBeLessThan(rocket.handles.nozzleExit.position.y);
  expect(high.root.getObjectByName('pad-hub')).toBeDefined();
  rocket.dispose(); low.dispose(); high.dispose();
});
