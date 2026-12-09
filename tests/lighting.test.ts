import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { createSceneLighting, DEFAULT_SUN, directionToEquirectTexel, equirectTexelDirection, extractSun, fitShadowFrustum, GROUND_ALBEDO, LightRig, SUN_ILLUMINANCE_LUX } from '../web/scene/lighting.js';
import type { EquirectImage, ShadowFit } from '../web/scene/lighting.js';

const degrees = (a: THREE.Vector3, b: THREE.Vector3) => THREE.MathUtils.radToDeg(a.angleTo(b));

/** Uniform sky (0.5 above the horizon, 0.2 below) with a 2×2-texel sun of radiance `sun` towards `direction`. */
function syntheticSky(direction: THREE.Vector3, sun: number, halfFloat: boolean, flipY: boolean): EquirectImage {
  const width = 512, height = 256;
  const values = new Float32Array(width * height * 4);
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    const y = equirectTexelDirection(col, row, width, height, flipY).y;
    const value = y > 0 ? 0.5 : 0.2, i = (row * width + col) * 4;
    values.set([value, value, value, 1], i);
  }
  const { col, row } = directionToEquirectTexel(direction, width, height, flipY);
  for (const dr of [0, 1]) for (const dc of [0, 1]) {
    const i = ((Math.floor(row) + dr) * width + Math.floor(col) + dc) * 4;
    values.set([sun, sun * 0.97, sun * 0.9, 1], i);
  }
  const data = halfFloat ? Uint16Array.from(values, v => THREE.DataUtils.toHalfFloat(v)) : values;
  return { width, height, data, halfFloat, flipY };
}

test('texel directions follow THREE equirectUv and invert exactly', () => {
  // Top row is +Y when flipY (HDRLoader's convention); the centre column faces -X... u=0.5 is +X.
  expect(equirectTexelDirection(0, 0, 4, 2, true).y).toBeGreaterThan(0.5);
  expect(equirectTexelDirection(0, 0, 4, 2, false).y).toBeLessThan(-0.5);
  for (const direction of [new THREE.Vector3(0.3, 0.8, -0.2), new THREE.Vector3(-1, 0.1, 0.4), new THREE.Vector3(0.1, -0.6, 0.9)]) {
    direction.normalize();
    // Same formula as the GLSL in three's common.glsl.
    const u = Math.atan2(direction.z, direction.x) / (2 * Math.PI) + 0.5, v = Math.asin(direction.y) / Math.PI + 0.5;
    const { col, row } = directionToEquirectTexel(direction, 2048, 1024, true);
    expect((col + 0.5) / 2048).toBeCloseTo(u, 9);
    expect(1 - (row + 0.5) / 1024).toBeCloseTo(v, 9);
    expect(degrees(equirectTexelDirection(col, row, 2048, 1024, true), direction)).toBeLessThan(1e-6);
  }
});

test.each([[false, true], [true, true], [false, false]])('finds a synthetic sun (half float %s, flipY %s)', (halfFloat, flipY) => {
  const truth = new THREE.Vector3(0.55, 0.74, 0.38).normalize();
  const image = syntheticSky(truth, 4000, halfFloat, flipY);
  const { sun, clampedData } = extractSun(image);
  expect(degrees(sun.direction, truth)).toBeLessThan(0.6);
  // Four texels of ~4000 at this latitude: L × dω summed, minus the clamp threshold.
  const dOmega = (2 * Math.PI / 512) * (Math.PI / 256) * Math.cos(Math.asin(truth.y));
  expect(sun.irradiance).toBeGreaterThan(4 * (4000 * 0.95 - sun.threshold) * dOmega * 0.9);
  expect(sun.irradiance).toBeLessThan(4 * 4000 * dOmega * 1.1);
  expect(sun.color.b).toBeLessThan(sun.color.r);
  // The sky integral over the upper hemisphere of a uniform 0.5 radiance is 0.5π.
  expect(sun.skyIrradiance).toBeCloseTo(0.5 * Math.PI, 1);
  expect(sun.envScale).toBeCloseTo(Math.PI / (sun.irradiance * sun.direction.y + sun.skyIrradiance), 6);
  // No clamped texel is brighter than the threshold any more, and the input was left alone.
  const read = (i: number) => halfFloat ? THREE.DataUtils.fromHalfFloat(clampedData[i]!) : clampedData[i]!;
  let max = 0;
  for (let p = 0; p < 512 * 256; p++) max = Math.max(max, 0.2126 * read(p * 4) + 0.7152 * read(p * 4 + 1) + 0.0722 * read(p * 4 + 2));
  expect(max).toBeLessThan(sun.threshold * 1.01);
  expect(clampedData).not.toBe(image.data);
});

test('the bundled HDRI puts the sun 48° up, matching the default used before it loads', () => {
  const file = readFileSync(new URL('../public/scene-assets/sky/kloofendal-puresky-1k.hdr', import.meta.url));
  const parsed = new HDRLoader().parse(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer);
  const { sun } = extractSun({ width: parsed.width!, height: parsed.height!, data: parsed.data as Uint16Array, halfFloat: true, flipY: true });
  expect(THREE.MathUtils.radToDeg(Math.asin(sun.direction.y))).toBeCloseTo(48, 0);
  expect(degrees(sun.direction, DEFAULT_SUN.direction)).toBeLessThan(0.5);
  // Partly cloudy midday: direct sun is roughly twice the sky's light on the ground.
  const ratio = sun.irradiance * sun.direction.y / sun.skyIrradiance;
  expect(ratio).toBeGreaterThan(1.3);
  expect(ratio).toBeLessThan(4);
  expect(sun.irradiance * sun.envScale).toBeCloseTo(DEFAULT_SUN.intensity, 0);
  expect(sun.skyIrradiance * sun.envScale).toBeCloseTo(DEFAULT_SUN.skyIrradiance, 0);
});

test('shadow frustum snaps to whole texels and only changes size in quarter-octave steps', () => {
  const sunDirection = DEFAULT_SUN.direction;
  const origin = new THREE.Vector3(0, -120, 0);
  const fit = (focus: THREE.Vector3, radius: number): ShadowFit => fitShadowFrustum(focus, radius, sunDirection, 2048, origin, { center: new THREE.Vector3(), halfSize: 0, texel: 0 });
  const a = fit(new THREE.Vector3(1, 2, 3), 15);
  expect(a.halfSize).toBeGreaterThanOrEqual(15);
  expect(a.halfSize).toBeLessThan(15 * 1.19 + 1e-9);
  expect(a.texel).toBeCloseTo(2 * a.halfSize / 2048, 12);
  expect(fit(new THREE.Vector3(1, 2, 3), 15.4).halfSize).toBe(a.halfSize);
  // A sub-texel move keeps the centre where it was; the focus stays within half a texel of it in the light plane.
  const b = fit(new THREE.Vector3(1 + a.texel * 0.2, 2, 3), 15);
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), sunDirection).normalize();
  const up = new THREE.Vector3().crossVectors(sunDirection, right);
  const delta = b.center.clone().sub(a.center);
  expect(Math.abs(delta.dot(right))).toBeLessThan(1e-9);
  expect(Math.abs(delta.dot(up))).toBeLessThan(1e-9);
  const offset = new THREE.Vector3(1, 2, 3).sub(a.center);
  expect(Math.abs(offset.dot(right))).toBeLessThanOrEqual(a.texel / 2 + 1e-9);
  expect(Math.abs(offset.dot(sunDirection))).toBeLessThan(1e-9);
});

test('light rig aims the sun at the focus and fades shadows instead of recompiling', () => {
  const rig = new LightRig();
  const base = { focus: new THREE.Vector3(0, 0.3, 0), radius: 16, shadowMapSize: 1024, gridOrigin: new THREE.Vector3(), skyDarkness: 0 };
  rig.update({ ...base, shadows: true });
  const toSun = rig.sun.position.clone().sub(rig.sun.target.position).normalize();
  expect(degrees(toSun, rig.direction)).toBeLessThan(1e-6);
  expect(rig.sun.castShadow).toBe(true);
  expect(rig.sun.shadow.intensity).toBe(1);
  expect(rig.sun.shadow.camera.right).toBeGreaterThanOrEqual(16);
  expect(rig.sun.shadow.mapSize.x).toBe(1024);
  rig.update({ ...base, shadows: false, shadowMapSize: 2048, skyDarkness: 1 });
  expect(rig.sun.castShadow).toBe(true);
  expect(rig.sun.shadow.intensity).toBe(0);
  expect(rig.sun.shadow.mapSize.x).toBe(2048);
  expect(rig.sun.intensity).toBeGreaterThan(DEFAULT_SUN.intensity);
  expect(rig.fill.intensity).toBeGreaterThan(0);
  rig.setEnvironmentReady(true);
  rig.update({ ...base, shadows: true });
  expect(rig.fill.visible).toBe(true);
  expect(rig.fill.intensity).toBe(0);
  rig.dispose();
});

test('self-lit shaders get sun, sky and ground irradiance in the lights\' units', () => {
  const rig = new LightRig();
  const base = { focus: new THREE.Vector3(), radius: 16, shadows: true, shadowMapSize: 1024, gridOrigin: new THREE.Vector3(), skyDarkness: 0 };
  rig.update(base);
  const out = createSceneLighting();
  expect(rig.writeLighting(out)).toBe(out);
  const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  expect(Math.max(out.sun.r, out.sun.g, out.sun.b)).toBeCloseTo(rig.sun.intensity * Math.max(rig.sun.color.r, rig.sun.color.g, rig.sun.color.b), 9);
  expect(lum(out.sky)).toBeCloseTo(DEFAULT_SUN.skyIrradiance, 6);
  expect(out.sky.b).toBeGreaterThan(out.sky.r);
  // Ground bounce: a dull fraction of the light reaching the ground, well under the sky.
  const reaching = rig.sun.intensity * rig.direction.y + DEFAULT_SUN.skyIrradiance;
  expect(lum(out.ground)).toBeCloseTo(GROUND_ALBEDO * reaching, 6);
  expect(lum(out.ground)).toBeLessThan(lum(out.sky));
  expect(out.unitsPerLux).toBeCloseTo(DEFAULT_SUN.intensity / SUN_ILLUMINANCE_LUX, 12);
  // White smoke lit by all of it stays under the bloom threshold (1.8 in post.browser.ts).
  expect((lum(out.sun) + lum(out.sky)) / Math.PI).toBeLessThan(1.5);
  // In space the sky light is nearly gone but the sun is not.
  rig.update({ ...base, skyDarkness: 1 });
  rig.writeLighting(out);
  expect(lum(out.sky)).toBeLessThan(DEFAULT_SUN.skyIrradiance * 0.2);
  expect(lum(out.sun)).toBeGreaterThan(DEFAULT_SUN.intensity * 0.9);
  rig.dispose();
});
