import { expect, test } from 'vitest';
import * as THREE from 'three';
import { clipPlanes, EARTH_RADIUS_M, horizonDistance, MIN_NEAR_M, NEAR_FRACTION } from '../web/scene/camera.js';
import { cameraFrame } from '../web/scene-scale.js';

test('horizon distance matches sqrt(2Rh + h²) and is zero at the surface', () => {
  expect(horizonDistance(0)).toBe(0);
  expect(horizonDistance(-5)).toBe(0);
  expect(horizonDistance(2)).toBeCloseTo(Math.sqrt(2 * EARTH_RADIUS_M * 2 + 4), 6);
  expect(horizonDistance(100000) / 1000).toBeCloseTo(1133.2, 0);
});

test('near plane is 3% of the closest surface and never below a millimetre', () => {
  const onPad = clipPlanes({ heightAboveTerrainM: 1.1, cameraAltitudeM: 1.1, rocketDistanceM: 4, rocketRadiusM: 0.3 });
  expect(onPad.near).toBeCloseTo(1.1 * NEAR_FRACTION, 9);
  const nearRocket = clipPlanes({ heightAboveTerrainM: 40, cameraAltitudeM: 40, rocketDistanceM: 0.5, rocketRadiusM: 0.3 });
  expect(nearRocket.near).toBeCloseTo(0.2 * NEAR_FRACTION, 9);
  const inside = clipPlanes({ heightAboveTerrainM: 0, cameraAltitudeM: 0, rocketDistanceM: 0.1, rocketRadiusM: 0.3 });
  expect(inside.near).toBe(MIN_NEAR_M);
  const belowTerrain = clipPlanes({ heightAboveTerrainM: -2, cameraAltitudeM: 5, rocketDistanceM: 50, rocketRadiusM: 1 });
  expect(belowTerrain.near).toBeCloseTo(2 * NEAR_FRACTION, 9);
});

test('far plane keeps cloud tops and, from space, the whole visible Earth cap', () => {
  const ground = clipPlanes({ heightAboveTerrainM: 1, cameraAltitudeM: 1, rocketDistanceM: 4, rocketRadiusM: 0.3 });
  // Clouds at 3.35 km stay above the horizon out to ~206 km.
  expect(ground.far).toBeGreaterThan(horizonDistance(3350));
  expect(ground.far).toBeLessThan(400000);
  for (const altitude of [100000, 120000, 400000]) {
    const camera = clipPlanes({ heightAboveTerrainM: altitude, cameraAltitudeM: altitude, rocketDistanceM: altitude * 2.6, rocketRadiusM: 2 });
    // The farthest visible point of the Earth sphere is on the horizon circle.
    expect(camera.far).toBeGreaterThan(horizonDistance(altitude));
    expect(camera.far).toBeGreaterThan(altitude * 2.6 * 2);
    expect(camera.near).toBeGreaterThan(100);
  }
});

test.each([0, 8, 194.381, 750, 3000, 20000, 100000, 150000])('framed pad and rocket sit between the planes at %s m', altitude => {
  for (const aspect of [0.55, 1.8]) {
    const extent = 0.52, centerY = 0.26, groundY = -0.0126;
    const frame = cameraFrame(altitude, extent, centerY, aspect, 'landscape');
    const target = new THREE.Vector3(0, frame.targetY, 0);
    const position = target.clone().addScaledVector(new THREE.Vector3(1.7, 0.7, 3).normalize(), frame.distance);
    const pad = groundY - altitude;
    const planes = clipPlanes({
      heightAboveTerrainM: position.y - pad, cameraAltitudeM: position.y - pad,
      rocketDistanceM: position.distanceTo(new THREE.Vector3(0, centerY, 0)), rocketRadiusM: extent / 2,
    });
    const camera = new THREE.PerspectiveCamera(38, aspect, planes.near, planes.far);
    camera.position.copy(position); camera.lookAt(target); camera.updateMatrixWorld();
    for (const point of [new THREE.Vector3(0, pad, 0), new THREE.Vector3(0, extent, 0)]) {
      const depth = -point.clone().applyMatrix4(camera.matrixWorldInverse).z;
      expect(depth).toBeGreaterThan(planes.near);
      expect(depth).toBeLessThan(planes.far);
    }
    // The landscape framing never asks for an absurd depth range relative to the near plane.
    expect(planes.far / planes.near).toBeLessThan(5e7);
  }
});

test('clipPlanes writes into a supplied object without allocating a new one', () => {
  const out = { near: 0, far: 0 };
  expect(clipPlanes({ heightAboveTerrainM: 3, cameraAltitudeM: 3, rocketDistanceM: 5, rocketRadiusM: 1 }, out)).toBe(out);
  expect(out.near).toBeGreaterThan(0);
});
