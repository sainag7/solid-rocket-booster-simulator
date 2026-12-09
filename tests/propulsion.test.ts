import { describe, expect, test } from 'vitest';
import * as THREE from 'three';
import { simulateFlight } from '../src/index.js';
import type { ImpulseClass } from '../src/impulse.js';
import { createPlaybackEvaluator, playbackSamples } from '../web/playback.js';
import { changeNumber, initialConfiguration, selectClass } from '../web/configuration.js';
import type { Configuration } from '../web/configuration.js';
import { calculateFlight } from '../web/flight-view.js';
import { motorData } from '../web/motor-data.js';
import { motorPresets } from '../web/motor-presets.js';
import { createRocket } from '../web/rocket-model.js';
import type { Evaluate, FrameContext } from '../web/scene/contracts.js';
import { createPropulsion } from '../web/scene/propulsion/index.js';
import type { PropulsionModule } from '../web/scene/propulsion/index.js';
import { exhaustLightIntensity } from '../web/scene/propulsion/exhaust-light.js';
import { flameShape, FLAME_MAX_DIAMETERS, FLAME_MIN_DIAMETERS } from '../web/scene/propulsion/flame.js';
import { PROPELLANT_LOOKS, propellantFamily, propellantLook } from '../web/scene/propulsion/propellant-look.js';
import type { PropellantFamily } from '../web/scene/propulsion/propellant-look.js';
import { buildSmokeSchedule, createPuff, smokePuffAt } from '../web/scene/propulsion/smoke-sim.js';
import { QUALITY_BUDGETS } from '../web/scene/quality.js';
import { c6, c6Configuration } from './helpers.js';
import { makeFrame } from './scene-helpers.js';

const EXPECTED: Readonly<Record<string, PropellantFamily>> = {
  'Estes A8': 'black-powder', 'Estes B6': 'black-powder', 'Estes C6': 'black-powder', 'Estes D12': 'black-powder',
  'AeroTech E30T': 'blue-thunder', 'AeroTech F52C': 'generic-composite', 'AeroTech G80T': 'blue-thunder',
  'AeroTech H128W': 'white-lightning', 'AeroTech I284W': 'white-lightning', 'AeroTech J350W-OLD': 'white-lightning',
  'AeroTech K550W': 'white-lightning', 'AeroTech L850W': 'white-lightning', 'AeroTech M1315W': 'white-lightning',
  'AeroTech N2000W': 'white-lightning', 'Cesaroni 21062O3400-P': 'generic-composite',
};

describe('propellant look', () => {
  test('covers exactly the 15 bundled motors', () => {
    expect(motorData.map(record => record.name).sort()).toEqual(Object.keys(EXPECTED).sort());
  });
  test.each(motorData.map(record => [record.name, record.id] as const))('%s', (motorName, impulseClass) => {
    const family = propellantFamily({ motorName, impulseClass, synthesized: false });
    expect(family).toBe(EXPECTED[motorName]);
    // A synthesized motor of any class has no manufacturer propellant.
    expect(propellantFamily({ motorName, impulseClass, synthesized: true })).toBe('generic-composite');
  });
  test('looks are distinct where the sources say they differ', () => {
    const w = PROPELLANT_LOOKS['white-lightning'], t = PROPELLANT_LOOKS['blue-thunder'], bp = PROPELLANT_LOOKS['black-powder'];
    expect(w.brightness).toBeGreaterThan(t.brightness);
    expect(t.smokeOpacity * t.smokeDensity).toBeLessThan(w.smokeOpacity * w.smokeDensity / 3);
    expect(bp.sparks).toBe(true);
    expect(w.sources.length + t.sources.length + bp.sources.length).toBeGreaterThan(2);
    expect(PROPELLANT_LOOKS['generic-composite'].sources).toEqual([]);
    expect(propellantLook({ motorName: 'Custom H180', impulseClass: 'H', synthesized: true }).family).toBe('generic-composite');
  });
});

describe('flame shape', () => {
  test('off at zero, negative and non-finite thrust', () => {
    for (const thrust of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) expect(flameShape(thrust, 0.0126, PROPELLANT_LOOKS['black-powder'])).toBeNull();
  });
  test.each(Object.keys(PROPELLANT_LOOKS) as PropellantFamily[])('%s length is monotonic in thrust and bounded', family => {
    const look = PROPELLANT_LOOKS[family];
    for (const exit of [0.0126, 0.0203, 0.0686]) {
      let previous = 0;
      for (let thrust = 0.01; thrust < 2e5; thrust *= 1.15) {
        const shape = flameShape(thrust, exit, look)!;
        expect(shape.lengthM).toBeGreaterThanOrEqual(previous);
        expect(shape.lengthM).toBeGreaterThanOrEqual(FLAME_MIN_DIAMETERS * exit - 1e-12);
        expect(shape.lengthM).toBeLessThanOrEqual(FLAME_MAX_DIAMETERS * exit + 1e-12);
        expect(shape.coreLengthM).toBeLessThanOrEqual(shape.lengthM);
        expect(shape.intensity).toBeGreaterThan(0);
        expect(shape.intensity).toBeLessThanOrEqual(1);
        previous = shape.lengthM;
      }
    }
  });
  test('model rockets show a few exit diameters, big composites much more', () => {
    const c6Flame = flameShape(6, 0.0126, PROPELLANT_LOOKS['black-powder'])!;
    expect(c6Flame.lengthM / 0.0126).toBeGreaterThan(2.5);
    expect(c6Flame.lengthM / 0.0126).toBeLessThan(10);
    const n2000 = flameShape(2000, 0.0686, PROPELLANT_LOOKS['white-lightning'])!;
    expect(n2000.lengthM).toBeGreaterThan(0.8);
    expect(n2000.lengthM).toBeLessThan(2.1);
  });
});

interface Harness {
  configuration: Configuration;
  evaluate: Evaluate;
  propulsion: PropulsionModule;
  nozzleExit: THREE.Object3D;
  groundY: number;
  camera: THREE.PerspectiveCamera;
  burnEndS: number;
  frame(timeS: number, extra?: Partial<FrameContext>): FrameContext;
}

function harness(configuration: Configuration, evaluate: Evaluate, quality: 'high' | 'balanced' | 'low' = 'high'): Harness {
  const preset = motorPresets[configuration.impulseClass];
  const rocket = createRocket(configuration, { cutaway: false });
  const propulsion = createPropulsion({
    configuration, handles: rocket.handles, quality,
    look: { motorName: preset.name, impulseClass: configuration.impulseClass, synthesized: configuration.source === 'synthesized' },
  });
  const groundY = -configuration.motorDiameterM * 0.7;
  const camera = new THREE.PerspectiveCamera(38, 1.6, 0.01, 1e7);
  camera.position.set(3, 1.2, 5); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  let burnEndS = 0;
  for (let t = 0; t < 30; t += 0.001) if (evaluate(t).thrustN > 0) burnEndS = t;
  return {
    configuration, evaluate, propulsion, nozzleExit: rocket.handles.nozzleExit, groundY, camera, burnEndS,
    frame(timeS, extra = {}) {
      const state = evaluate(timeS);
      return makeFrame({ timeS, state, altitudeM: state.altitudeM, evaluate, groundY, camera, quality, wallTimeS: 12.5, ...extra });
    },
  };
}

function c6Harness(quality: 'high' | 'balanced' | 'low' = 'high') {
  const evaluate = createPlaybackEvaluator(playbackSamples(simulateFlight(c6Configuration), c6.curve), c6.curve);
  return harness(initialConfiguration(c6), evaluate, quality);
}
function classHarness(letter: ImpulseClass, synthesized = false) {
  let configuration = selectClass(initialConfiguration(c6), letter);
  if (synthesized) configuration = changeNumber(configuration, 'averageThrustN', configuration.averageThrustN * 1.1);
  const view = calculateFlight(configuration, c6);
  return harness(configuration, createPlaybackEvaluator(view.playback, view.motor.curve));
}

function snapshot(p: PropulsionModule) {
  const mesh = p.root.getObjectByName('exhaust-smoke') as THREE.InstancedMesh;
  const geometry = mesh.geometry;
  return {
    count: mesh.count,
    matrices: Array.from((mesh.instanceMatrix.array as Float32Array).subarray(0, mesh.count * 16)),
    params: Array.from((geometry.getAttribute('aParams').array as Float32Array).subarray(0, mesh.count * 4)),
    extra: Array.from((geometry.getAttribute('aExtra').array as Float32Array).subarray(0, mesh.count * 4)),
  };
}
const flameOf = (h: Harness) => h.nozzleExit.getObjectByName('exhaust-flame') as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
const lightOf = (h: Harness) => h.nozzleExit.getObjectByName('exhaust-light') as THREE.PointLight;

describe('propulsion module with a real C6 flight', () => {
  test('nothing before ignition or while a flight is calculating', () => {
    const h = c6Harness();
    for (const frame of [h.frame(0), h.frame(0.5, { pending: true, timeS: 0, state: null })]) {
      h.propulsion.update(frame);
      expect(flameOf(h).visible).toBe(false);
      expect(lightOf(h).intensity).toBe(0);
      expect(snapshot(h.propulsion).count).toBe(0);
    }
    const schedule = buildSmokeSchedule(h.evaluate, { exitDiameterM: 0.0126, nozzleY: -0.009, groundY: h.groundY, look: PROPELLANT_LOOKS['black-powder'], trailCount: 64, padCount: 16 });
    expect(schedule.burnStartS).toBeGreaterThanOrEqual(0);
    const puff = createPuff();
    for (let i = 0; i < 80; i++) {
      expect(schedule.birthS[i]).toBeGreaterThanOrEqual(schedule.burnStartS);
      expect(smokePuffAt(schedule, { exitDiameterM: 0.0126, nozzleY: -0.009, groundY: h.groundY, look: PROPELLANT_LOOKS['black-powder'], trailCount: 64, padCount: 16 }, i, schedule.birthS[i]! - 1e-6, puff)).toBe(false);
    }
    h.propulsion.dispose();
  });

  test('flame and light follow thrust; smoke persists after burnout', () => {
    const h = c6Harness();
    h.propulsion.update(h.frame(0.3));
    const flame = flameOf(h);
    expect(flame.visible).toBe(true);
    expect(flame.scale.y).toBeGreaterThan(0);
    expect(flame.material.userData.photo).toMatchObject({ emissiveIntensity: expect.any(Number) });
    expect(lightOf(h).intensity).toBeGreaterThan(0);
    expect(lightOf(h).castShadow).toBe(false);
    expect(snapshot(h.propulsion).count).toBeGreaterThan(0);
    h.propulsion.update(h.frame(h.burnEndS + 0.2));
    expect(flame.visible).toBe(false);
    expect(lightOf(h).intensity).toBe(0);
    expect(lightOf(h).parent).not.toBeNull();
    expect(snapshot(h.propulsion).count).toBeGreaterThan(0);
    h.propulsion.dispose();
  });

  test('light intensity is zero whenever thrust is zero and scales with the flame', () => {
    const look = PROPELLANT_LOOKS['white-lightning'];
    expect(exhaustLightIntensity(null, look)).toBe(0);
    const small = exhaustLightIntensity(flameShape(50, 0.02, look), look), big = exhaustLightIntensity(flameShape(500, 0.02, look), look);
    expect(big).toBeGreaterThan(small);
    expect(small).toBeGreaterThan(0);
  });

  test('smoke is a pure function of playback time: identical when revisited and after seeking back', () => {
    const target = 1.2;
    const direct = c6Harness();
    direct.propulsion.update(direct.frame(target));
    const first = snapshot(direct.propulsion);
    expect(first.count).toBeGreaterThan(20);
    direct.propulsion.update(direct.frame(3.5));
    direct.propulsion.update(direct.frame(target, { seeked: true }));
    expect(snapshot(direct.propulsion)).toEqual(first);

    const played = c6Harness();
    for (let t = 0; t <= 3; t += 1 / 60) played.propulsion.update(played.frame(t, { wallTimeS: t * 1.3 }));
    for (let t = 0; t <= 6; t += 4 / 60) played.propulsion.update(played.frame(t));
    played.propulsion.update(played.frame(target, { seeked: true, wallTimeS: 99 }));
    expect(snapshot(played.propulsion)).toEqual(first);
    direct.propulsion.dispose(); played.propulsion.dispose();
  });

  test('no puff is ever below the ground and counts stay within the quality budget', () => {
    for (const quality of ['high', 'balanced', 'low'] as const) {
      const h = c6Harness(quality);
      const budget = QUALITY_BUDGETS[quality];
      let peak = 0;
      for (let t = 0.02; t < 12; t += 0.37) {
        const frame = h.frame(t);
        h.propulsion.update(frame);
        const s = snapshot(h.propulsion);
        peak = Math.max(peak, s.count);
        expect(s.count).toBeLessThanOrEqual(budget.smokeParticles + budget.padCloudParticles);
        const groundScene = h.groundY - frame.altitudeM;
        for (let i = 0; i < s.count; i++) {
          expect(s.matrices[i * 16 + 13]!).toBeGreaterThanOrEqual(groundScene);
          expect(s.matrices.slice(i * 16, i * 16 + 16).every(Number.isFinite)).toBe(true);
          expect(s.params[i * 4]!).toBeGreaterThan(0);
          expect(s.params[i * 4]!).toBeLessThanOrEqual(1);
        }
      }
      expect(peak).toBeGreaterThan(0);
      h.propulsion.dispose();
    }
  });

  test('the exhaust billows across the pad at ignition', () => {
    const h = c6Harness();
    const schedule = buildSmokeSchedule(h.evaluate, { exitDiameterM: 0.0126, nozzleY: -0.009, groundY: h.groundY, look: PROPELLANT_LOOKS['black-powder'], trailCount: 64, padCount: 32 });
    const puff = createPuff();
    const setup = { exitDiameterM: 0.0126, nozzleY: -0.009, groundY: h.groundY, look: PROPELLANT_LOOKS['black-powder'], trailCount: 64, padCount: 32 };
    let pad = 0, farthest = 0;
    for (let i = 64; i < 96; i++) if (smokePuffAt(schedule, setup, i, 2, puff)) {
      pad++;
      farthest = Math.max(farthest, Math.hypot(puff.x, puff.z));
      expect(puff.y).toBeGreaterThanOrEqual(h.groundY);
    }
    expect(pad).toBeGreaterThan(10);
    expect(farthest).toBeGreaterThan(0.1);
    h.propulsion.dispose();
  });

  test('reduced motion freezes the flame flicker', () => {
    const h = c6Harness();
    h.propulsion.update(h.frame(0.3, { reducedMotion: true, wallTimeS: 1 }));
    const a = flameOf(h).material.uniforms.uIntensity!.value as number;
    h.propulsion.update(h.frame(0.3, { reducedMotion: true, wallTimeS: 7.3 }));
    expect(flameOf(h).material.uniforms.uIntensity!.value).toBe(a);
    expect(flameOf(h).material.uniforms.uTime!.value).toBe(0);
    h.propulsion.dispose();
  });

  test('dispose detaches the flame and light from the nozzle', () => {
    const h = c6Harness();
    h.propulsion.update(h.frame(0.3));
    const objects = h.propulsion.photoObjects!();
    expect(objects).toHaveLength(2);
    for (const object of objects) expect((object as THREE.Mesh).material).toHaveProperty('userData.photo');
    h.propulsion.dispose();
    expect(h.nozzleExit.children).toHaveLength(0);
    expect(h.nozzleExit.getObjectByName('exhaust-flame')).toBeUndefined();
    expect(h.nozzleExit.getObjectByName('exhaust-light')).toBeUndefined();
  });

  test('the photo sees the smoke as spheres at the live puffs, never the billboard quads', () => {
    const h = c6Harness();
    h.propulsion.update(h.frame(0.6));
    const smoke = h.propulsion.root.getObjectByName('exhaust-smoke') as THREE.InstancedMesh;
    const proxy = h.propulsion.photoObjects!()[1] as THREE.InstancedMesh;
    expect(proxy.name).toBe('exhaust-smoke-photo');
    expect(proxy.geometry.type).toBe('IcosahedronGeometry');
    expect(proxy.parent).toBeNull();
    expect(proxy.count).toBeGreaterThan(0);
    expect(proxy.count).toBeLessThanOrEqual(smoke.count);
    // Every proxy puff sits where a live puff is, no wider than it, and trail puffs are stretched upwards.
    const a = new THREE.Matrix4(), b = new THREE.Matrix4(), pa = new THREE.Vector3(), pb = new THREE.Vector3();
    const live = Array.from({ length: smoke.count }, (_, i) => { smoke.getMatrixAt(i, b); return { p: pb.setFromMatrixPosition(b).clone(), s: b.getMaxScaleOnAxis() }; });
    const width = new THREE.Vector3(), height = new THREE.Vector3(), depth = new THREE.Vector3();
    let stretched = 0;
    for (let i = 0; i < proxy.count; i++) {
      proxy.getMatrixAt(i, a); pa.setFromMatrixPosition(a);
      const match = live.find(puff => puff.p.distanceTo(pa) < 1e-6);
      expect(match).toBeDefined();
      a.extractBasis(width, height, depth);
      expect(width.length()).toBeLessThanOrEqual(match!.s + 1e-9);
      expect(height.length()).toBeGreaterThanOrEqual(width.length() - 1e-9);
      if (height.length() > width.length() * 1.01) stretched++;
    }
    expect(stretched).toBeGreaterThan(0);
    h.propulsion.dispose();
  });
});

describe('large and synthesized motors', () => {
  test.each([['O', false], ['N', false], ['G', false], ['H', true]] as const)('class %s (synthesized: %s) stays finite and above ground', (letter, synthesized) => {
    const h = classHarness(letter, synthesized);
    for (const t of [0.01, 0.2, 1, h.burnEndS * 0.5, h.burnEndS + 1, h.burnEndS + 20]) {
      const frame = h.frame(t);
      h.propulsion.update(frame);
      const s = snapshot(h.propulsion);
      expect(s.matrices.every(Number.isFinite)).toBe(true);
      expect(s.params.every(Number.isFinite)).toBe(true);
      for (let i = 0; i < s.count; i++) expect(s.matrices[i * 16 + 13]!).toBeGreaterThanOrEqual(h.groundY - frame.altitudeM);
    }
    h.propulsion.dispose();
  });
});
