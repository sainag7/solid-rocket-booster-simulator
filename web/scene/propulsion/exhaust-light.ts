import * as THREE from 'three';
import type { FlameShape } from './flame.js';
import type { PropellantLook } from './propellant-look.js';

/** Clear-sky direct sunlight is on the order of 100 000 lux. */
export const DAYLIGHT_LUX = 100000;
/** The current runtime's sun DirectionalLight intensity; scene light units per lux = this / DAYLIGHT_LUX. */
export const DEFAULT_SUN_INTENSITY = 3.3;

/**
 * Luminous intensity of the flame (cd): luminance × projected flame area (length × mean diameter).
 * Luminances in propellant-look.ts are order-of-magnitude estimates. Example: N2000W ≈ 1.5e6 cd/m² × 1.3 m ×
 * 0.1 m ≈ 2e5 cd, i.e. ≈ 50 klx (half of direct sun) at 2 m; a C6 ≈ 2e5 × 0.05 × 0.017 ≈ 170 cd.
 */
export function exhaustLuminousIntensityCd(shape: FlameShape | null, look: PropellantLook): number {
  if (!shape) return 0;
  const meanDiameter = 2 * shape.exitRadiusM * (1 + 0.5 * shape.spread);
  return look.flameLuminanceCdM2 * shape.lengthM * meanDiameter * shape.intensity;
}

/** PointLight intensity in scene units (three's physically based point lights: illuminance = I / d²). */
export function exhaustLightIntensity(shape: FlameShape | null, look: PropellantLook, unitsPerLux = DEFAULT_SUN_INTENSITY / DAYLIGHT_LUX): number {
  return exhaustLuminousIntensityCd(shape, look) * unitsPerLux;
}

/**
 * A flame is an extended source: near it, illuminance is capped at about π × luminance, which a point light of
 * intensity I reaches at d = sqrt(I / (π × luminance)) = sqrt(length × mean diameter / π). The light is kept at
 * least this far above the pad so the blast plate does not get an unphysical point-light hot spot.
 */
export function exhaustSourceRadiusM(shape: FlameShape): number {
  return Math.sqrt(shape.lengthM * 2 * shape.exitRadiusM * (1 + 0.5 * shape.spread) / Math.PI);
}

export interface ExhaustLight {
  /** Always in the scene (intensity 0 when off): adding or removing lights recompiles every lit shader. */
  readonly light: THREE.PointLight;
  /** groundY: pad surface in nozzle-exit space (metres, negative below the nozzle). */
  update(shape: FlameShape | null, flicker: number, unitsPerLux: number, groundY: number): void;
  dispose(): void;
}

export function createExhaustLight(look: PropellantLook): ExhaustLight {
  const light = new THREE.PointLight(new THREE.Color(look.lightColor), 0, 0, 2);
  light.name = 'exhaust-light';
  light.castShadow = false;
  return {
    light,
    update(shape, flicker, unitsPerLux, groundY) {
      light.intensity = shape ? exhaustLightIntensity(shape, look, unitsPerLux) * flicker : 0;
      // Centroid of the luminous plume, a third of the way down the flame, but never closer to the pad than the
      // flame's effective source radius.
      light.position.set(0, shape ? Math.max(-shape.lengthM * 0.33, groundY + exhaustSourceRadiusM(shape)) : 0, 0);
    },
    dispose() { light.removeFromParent(); light.dispose(); },
  };
}
