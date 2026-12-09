/**
 * Pure camera helpers (Node-testable): dynamic clip planes for a true-metre scene that
 * spans a millimetre-scale nozzle and a horizon hundreds of kilometres away.
 */
export const EARTH_RADIUS_M = 6371000;
/** Near plane as a fraction of the distance to the closest visible surface. */
export const NEAR_FRACTION = 0.03;
export const MIN_NEAR_M = 0.001;
/** Highest scenery the far plane must keep in view: the top of the higher cloud layer (3 km base + 350 m). */
export const SCENERY_TOP_M = 3500;
export const FAR_MARGIN = 1.1;

/** Distance to the geometric horizon from heightM above a sphere of radiusM. */
export function horizonDistance(heightM: number, radiusM = EARTH_RADIUS_M) {
  const h = Math.max(0, Number.isFinite(heightM) ? heightM : 0);
  return Math.sqrt(2 * radiusM * h + h * h);
}

export interface ClipInput {
  /** Camera height above the terrain directly beneath it, metres. */
  readonly heightAboveTerrainM: number;
  /** Camera height above the launch-pad datum (the Earth sphere's surface), metres. */
  readonly cameraAltitudeM: number;
  /** Distance from the camera to the centre of the rocket's bounding sphere, and that sphere's radius. */
  readonly rocketDistanceM: number;
  readonly rocketRadiusM: number;
  /** Highest scenery to keep inside the far plane, metres above the pad. */
  readonly sceneryTopM?: number;
}
export interface ClipPlanes { near: number; far: number }

/**
 * near ≈ 3 % of the distance to the closest surface that can be on screen (the rocket or the
 * ground under the camera; never below 1 mm). far = horizon distance from the camera plus the
 * distance at which the highest scenery dips below the horizon, so clouds and, from space, the
 * whole visible cap of the Earth sphere stay inside it; it also always contains the rocket framing.
 */
export function clipPlanes(input: ClipInput, out: ClipPlanes = { near: 0, far: 0 }): ClipPlanes {
  const ground = Math.abs(Number.isFinite(input.heightAboveTerrainM) ? input.heightAboveTerrainM : 0);
  const rocket = Math.max(0, input.rocketDistanceM - input.rocketRadiusM);
  const closest = Math.min(ground, rocket);
  const near = Math.max(MIN_NEAR_M, closest * NEAR_FRACTION);
  const horizon = horizonDistance(input.cameraAltitudeM) + horizonDistance(input.sceneryTopM ?? SCENERY_TOP_M);
  const framing = (input.rocketDistanceM + input.rocketRadiusM) * 2;
  out.near = near;
  out.far = Math.max(horizon, framing, near * 1000) * FAR_MARGIN;
  return out;
}
