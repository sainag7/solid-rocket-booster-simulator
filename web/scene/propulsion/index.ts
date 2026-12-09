import * as THREE from 'three';
import type { Configuration } from '../../configuration.js';
import type { FrameContext, MotorLookInput, Quality, RocketHandles, SceneModule, TextureRequest, TextureSet } from '../contracts.js';
import { QUALITY_BUDGETS } from '../quality.js';
import { createExhaustLight, DAYLIGHT_LUX, DEFAULT_SUN_INTENSITY, exhaustSourceRadiusM } from './exhaust-light.js';
import { createFlame } from './flame.js';
import { propellantLook } from './propellant-look.js';
import type { PropellantLook } from './propellant-look.js';
import { createSmoke } from './smoke.js';

export { propellantLook } from './propellant-look.js';
export type { PropellantLook } from './propellant-look.js';
export { SMOKE_WIND_MS } from './smoke-sim.js';

export interface PropulsionOptions {
  readonly configuration: Configuration;
  readonly handles: RocketHandles;
  readonly look: MotorLookInput;
  readonly quality: Quality;
}

/**
 * Scene lighting for the custom smoke shader (it does not use three's light uniforms) and the exhaust light's
 * daylight scale. Colours are three irradiance values: light colour × intensity, as given to the lights.
 */
export interface PropulsionLighting {
  /** Sun DirectionalLight colour × intensity. */
  readonly sun: THREE.Color;
  /** Diffuse sky and ground irradiance (hemisphere light colours × intensity, or an IBL estimate). */
  readonly sky: THREE.Color;
  readonly ground: THREE.Color;
  /** Scene light units per lux of real illuminance. Default: sun intensity / 100 000 lux. */
  readonly unitsPerLux?: number;
}

export interface PropulsionModule extends SceneModule {
  /** Scene-space effects (smoke). The flame is parented to handles.nozzleExit by the module itself. */
  readonly root: THREE.Group;
  readonly look: PropellantLook;
  /** Optional: match the smoke shading and exhaust-light scale to the renderer's lights. */
  setLighting(lighting: PropulsionLighting): void;
}

/** Defaults match the current runtime: sun '#fff0d5' × 3.3, hemisphere '#e2f3ff' / '#526355' × 2.6. */
export const DEFAULT_PROPULSION_LIGHTING: PropulsionLighting = {
  sun: new THREE.Color('#fff0d5').multiplyScalar(DEFAULT_SUN_INTENSITY),
  sky: new THREE.Color('#e2f3ff').multiplyScalar(2.6),
  ground: new THREE.Color('#526355').multiplyScalar(2.6),
  unitsPerLux: DEFAULT_SUN_INTENSITY / DAYLIGHT_LUX,
};

/**
 * Exhaust flame (ray-marched, HDR), stateless smoke trail and pad cloud, and the exhaust point light. Every effect
 * is a pure function of playback time (plus wall-clock flicker on the flame), so scrubbing reproduces it exactly.
 */
export function createPropulsion(options: PropulsionOptions): PropulsionModule {
  const { handles, quality } = options;
  const look = propellantLook(options.look);
  const budget = QUALITY_BUDGETS[quality];
  const root = new THREE.Group(); root.name = 'propulsion';

  const flame = createFlame(handles, look, quality);
  const exhaust = createExhaustLight(look);
  // The light hangs off the always-visible exhaust group: a hidden parent would drop it from the light list.
  flame.group.add(exhaust.light);

  const nozzle = new THREE.Vector3();
  const smoke = createSmoke({
    exitDiameterM: handles.exitDiameterM, look, trailCount: budget.smokeParticles, padCount: budget.padCloudParticles,
    // The rocket root sits at the scene origin, so the nozzle's scene Y equals its pad-frame Y at altitude 0.
    nozzleY: () => handles.nozzleExit.getWorldPosition(nozzle).y,
  });
  root.add(smoke.mesh);

  let unitsPerLux = DEFAULT_PROPULSION_LIGHTING.unitsPerLux ?? DEFAULT_SUN_INTENSITY / DAYLIGHT_LUX;
  const setLighting = (lighting: PropulsionLighting) => {
    smoke.setLighting(lighting);
    unitsPerLux = lighting.unitsPerLux ?? Math.max(lighting.sun.r, lighting.sun.g, lighting.sun.b) / DAYLIGHT_LUX;
  };
  setLighting(DEFAULT_PROPULSION_LIGHTING);

  const glowColor = new THREE.Color(look.lightColor);
  const glow = { position: new THREE.Vector3(), intensity: 0, color: new THREE.Color(), softM: 1 };

  return {
    root, look, setLighting,
    textureRequests: (): readonly TextureRequest[] => [],
    applyTextures(_textures: TextureSet) { /* Procedural textures only. */ },
    update(frame: FrameContext) {
      const thrust = frame.pending || !(frame.timeS > 0) ? 0 : frame.state?.thrustN ?? 0;
      flame.update(frame, thrust);
      const shape = flame.shape;
      exhaust.update(shape, flame.flicker, unitsPerLux, flame.groundY);
      // Unflickered, so every smoke attribute stays a pure function of playback time.
      glow.intensity = flame.flicker > 0 ? exhaust.light.intensity / flame.flicker : 0;
      glow.position.copy(flame.nozzleWorld); glow.position.y += exhaust.light.position.y;
      glow.color.copy(glowColor);
      glow.softM = shape ? Math.max(exhaustSourceRadiusM(shape), shape.lengthM * 0.3) : 1;
      smoke.update(frame, glow);
    },
    dispose() {
      exhaust.dispose();
      flame.dispose();
      smoke.dispose();
      root.removeFromParent();
    },
    photoObjects: () => [flame.mesh, smoke.photoProxy()],
  };
}
