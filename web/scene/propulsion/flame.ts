import * as THREE from 'three';
import type { FrameContext, PhotoStandIn, Quality, RocketHandles } from '../contracts.js';
import { FLAME_FRAGMENT, FLAME_VERTEX } from './flame-shader.js';
import type { PropellantLook } from './propellant-look.js';

/** Sea-level ambient pressure used to non-dimensionalise thrust per exit area. */
export const AMBIENT_PRESSURE_PA = 101325;
/**
 * Visible flame length, in exit diameters, is K · look.flameLength · sqrt(F / (p0 · A_e)), clamped to
 * [MIN, MAX]. F/(p0·A_e) is the jet's momentum flux per exit area relative to ambient pressure; momentum-
 * dominated jet flames grow roughly with its square root. K is an empirical fit to typical photos: an Estes C6
 * (12.6 mm exit, ~5 N average) gives ≈3–5 exit diameters, an H128W ≈19, an N2000W ≈18 and the O3400 ≈25 (≈1.6 m).
 */
export const FLAME_LENGTH_K = 7;
export const FLAME_MIN_DIAMETERS = 2;
export const FLAME_MAX_DIAMETERS = 30;
/** Plume radius growth over the visible length (radius at the tip = exit radius × (1 + spread)). */
export const FLAME_SPREAD = 1.3;

export interface FlameShape {
  /** Visible flame length, metres. */
  readonly lengthM: number;
  /** Bright core length, metres. */
  readonly coreLengthM: number;
  readonly exitRadiusM: number;
  readonly spread: number;
  /** 0..1 dimming during ignition and tail-off. */
  readonly intensity: number;
  /** Thrust per exit area over ambient pressure, F / (p0 · A_e). */
  readonly pressureRatio: number;
}

/** Pure flame geometry for a thrust and exit diameter; null when the motor is not producing thrust. */
export function flameShape(thrustN: number, exitDiameterM: number, look: PropellantLook): FlameShape | null {
  if (!(thrustN > 0) || !(exitDiameterM > 0) || !Number.isFinite(thrustN)) return null;
  const area = Math.PI * exitDiameterM * exitDiameterM / 4;
  const pressureRatio = thrustN / (AMBIENT_PRESSURE_PA * area);
  const diameters = Math.min(FLAME_MAX_DIAMETERS, Math.max(FLAME_MIN_DIAMETERS, FLAME_LENGTH_K * look.flameLength * Math.sqrt(pressureRatio)));
  const lengthM = diameters * exitDiameterM;
  const coreFraction = look.family === 'black-powder' ? 0.45 : 0.32;
  return {
    lengthM, coreLengthM: Math.max(exitDiameterM * 0.9, lengthM * coreFraction), exitRadiusM: exitDiameterM / 2,
    spread: FLAME_SPREAD, intensity: Math.min(1, Math.sqrt(pressureRatio / 0.12)), pressureRatio,
  };
}

const STEPS: Readonly<Record<Quality, number>> = { high: 14, balanced: 10, low: 7 };

export interface Flame {
  /** Child of handles.nozzleExit; always visible so the exhaust light below it is never culled. */
  readonly group: THREE.Group;
  readonly mesh: THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;
  /** Shape used for the current frame, or null when off. */
  readonly shape: FlameShape | null;
  /** Wall-clock flicker multiplier applied this frame (1 under reduced motion). */
  readonly flicker: number;
  /** Pad surface in nozzle-exit space this frame (metres; negative below the nozzle). */
  readonly groundY: number;
  /** Scene-space nozzle exit position this frame. */
  readonly nozzleWorld: THREE.Vector3;
  update(frame: FrameContext, thrustN: number): void;
  dispose(): void;
}

const linear = (hex: string) => new THREE.Color(hex);

export function createFlame(handles: RocketHandles, look: PropellantLook, quality: Quality): Flame {
  const group = new THREE.Group(); group.name = 'exhaust';
  const geometry = new THREE.CylinderGeometry(1, 1, 1, 24, 1, false);
  geometry.translate(0, -0.5, 0);
  const coreColor = linear(look.flameCore), edgeColor = linear(look.flameEdge);
  const material = new THREE.ShaderMaterial({
    name: 'exhaust-flame',
    vertexShader: FLAME_VERTEX, fragmentShader: FLAME_FRAGMENT,
    defines: { STEPS: STEPS[quality] },
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      uScale: { value: new THREE.Vector3(1, 1, 1) }, uCamLocal: { value: new THREE.Vector3() },
      uExitRadius: { value: handles.exitDiameterM / 2 }, uLength: { value: 1 }, uCoreLength: { value: 0.3 },
      uSpread: { value: FLAME_SPREAD }, uGroundY: { value: -1e9 }, uSplash: { value: 0 }, uSplashRadius: { value: 1 },
      uCoreColor: { value: coreColor }, uEdgeColor: { value: edgeColor },
      uCoreGain: { value: look.brightness * 1.2 }, uPlumeGain: { value: 0.45 * Math.pow(look.brightness, 0.7) },
      uIntensity: { value: 1 }, uOpacity: { value: look.flameOpacity }, uTime: { value: 0 }, uFlow: { value: 1 },
      uTurbulence: { value: 1 }, uShock: { value: 0 }, uShockSpacing: { value: handles.exitDiameterM * 1.5 },
      uSparks: { value: look.sparks ? 0.6 : 0 },
      uDepth: { value: null }, uSoft: { value: 0 }, uResolution: { value: new THREE.Vector2(1, 1) },
      uNear: { value: 0.1 }, uFar: { value: 1000 },
    }]),
    transparent: true, premultipliedAlpha: true, blending: THREE.NormalBlending,
    depthWrite: false, depthTest: true, fog: true, side: THREE.FrontSide,
  });
  const photo: PhotoStandIn = { color: look.flameEdge, emissiveIntensity: look.brightness * 1.5, opacity: Math.max(0.35, look.flameOpacity + 0.3) };
  material.userData.photo = photo;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'exhaust-flame';
  // Drawn after the smoke (both are transparent without depth writes) so near-nozzle puffs never veil it.
  mesh.renderOrder = 1;
  mesh.visible = false;
  group.add(mesh);
  handles.nozzleExit.add(group);

  const u = material.uniforms as Record<string, THREE.IUniform>;
  const inverse = new THREE.Matrix4();
  const nozzleWorld = new THREE.Vector3();
  const state = { shape: null as FlameShape | null, flicker: 1, groundY: -1e9 };

  return {
    group, mesh,
    get shape() { return state.shape; },
    get flicker() { return state.flicker; },
    get groundY() { return state.groundY; },
    nozzleWorld,
    update(frame, thrustN) {
      group.updateWorldMatrix(true, false);
      nozzleWorld.setFromMatrixPosition(group.matrixWorld);
      // Ground (blast plate) below the nozzle, in flame space; the rocket flies vertically.
      const groundY = frame.groundY - frame.altitudeM - nozzleWorld.y;
      state.groundY = groundY;
      const shape = flameShape(thrustN, handles.exitDiameterM, look);
      state.shape = shape;
      if (!shape) { mesh.visible = false; state.flicker = 1; return; }
      const wall = frame.reducedMotion ? 0 : frame.wallTimeS;
      // Subtle wall-clock flicker (also while paused); none under reduced motion.
      const flicker = frame.reducedMotion ? 1 : 1 + 0.045 * Math.sin(wall * 47.3) + 0.03 * Math.sin(wall * 91.7 + 1.3) + 0.02 * Math.sin(wall * 13.1);
      state.flicker = flicker;
      const length = shape.lengthM * (frame.reducedMotion ? 1 : 1 + 0.035 * Math.sin(wall * 29.7 + 0.4));
      const depth = -groundY;
      let radius = shape.exitRadiusM * (1 + shape.spread) * 1.45;
      let splash = 0, splashRadius = shape.exitRadiusM;
      if (depth < length) {
        splash = (length - Math.max(0, depth)) / length;
        splashRadius = shape.exitRadiusM * 1.2 + (length - Math.max(0, depth)) * 0.45;
        radius = Math.max(radius, splashRadius * 1.6);
      }
      const boundLength = Math.min(length * 1.12, Math.max(depth, shape.exitRadiusM * 0.1));
      mesh.visible = boundLength > 0;
      mesh.scale.set(radius, Math.max(boundLength, 1e-5), radius);
      mesh.updateMatrix();
      inverse.copy(group.matrixWorld).invert();
      (u.uCamLocal!.value as THREE.Vector3).copy(frame.camera.position).applyMatrix4(inverse);
      (u.uScale!.value as THREE.Vector3).set(radius, Math.max(boundLength, 1e-5), radius);
      u.uLength!.value = length;
      u.uCoreLength!.value = shape.coreLengthM;
      u.uGroundY!.value = groundY;
      u.uSplash!.value = splash;
      u.uSplashRadius!.value = splashRadius;
      u.uIntensity!.value = shape.intensity * flicker;
      u.uTime!.value = wall;
      // Turbulence advects downstream at ~2.5 flame lengths per second (perceptual, not the supersonic jet speed).
      u.uFlow!.value = 2.5 * length / shape.exitRadiusM;
      u.uTurbulence!.value = frame.reducedMotion ? 0.6 : 1;
      u.uShock!.value = look.shockDiamonds * Math.min(1, Math.max(0, (shape.pressureRatio - 1.5) / 3));
      u.uShockSpacing!.value = handles.exitDiameterM * (0.9 + 0.35 * Math.sqrt(shape.pressureRatio));
      const soft = frame.depthMode === 'reversed' && frame.depthTexture !== null;
      u.uSoft!.value = soft ? 1 : 0;
      u.uDepth!.value = soft ? frame.depthTexture : null;
      (u.uResolution!.value as THREE.Vector2).copy(frame.resolution);
      u.uNear!.value = frame.camera.near;
      u.uFar!.value = frame.camera.far;
    },
    dispose() {
      group.removeFromParent();
      geometry.dispose(); material.dispose();
    },
  };
}
