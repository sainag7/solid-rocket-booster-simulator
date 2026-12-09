/**
 * Layout of the launch site in surface-local metres (x east, z south, pad at the origin).
 * Terrain, ground cover, grass and trees all read these functions, so the forest the
 * trees stand in is the same forest the ground shader darkens from altitude.
 */
import { fbm, smoothstep } from './noise.js';

export const EARTH_RADIUS_M = 6371000;
/** The globe's top sits this far below the pad, so terrain hollows never cut through it. */
export const EARTH_DROP_M = 30;
/** The ground plane's edge rests this far above the globe surface. */
export const EDGE_LIFT_M = 3;
export const GROUND_HALF_M = 12000;
/** Half-size of the near ground patch (also the photo-mode ground). */
export const NEAR_HALF_M = 150;
/** Access road: runs east–west, 32 m north of the pad (negative z). */
export const ROAD_Z_M = -32;
export const ROAD_HALF_LENGTH_M = 7200;
export const ROAD_WIDTH_M = 4.6;
/** Dirt track from the clearing to the road. */
export const TRACK_WIDTH_M = 1.25;
/** The 8 m reference tree. */
export const REFERENCE_TREE = { x: -9, z: -12, heightM: 8 } as const;

/** How much of the road corridor flattening applies at x (1 along the road, 0 past its ends). */
export function alongRoad(x: number) {
  return 1 - smoothstep(ROAD_HALF_LENGTH_M - 200, ROAD_HALF_LENGTH_M + 600, Math.abs(x));
}

/** Irregular radius of the bare-dirt launch clearing at angle theta (radians). */
export function clearingRadius(theta: number) {
  return 3.3 * (1 + 0.13 * Math.sin(theta * 3 + 0.8) + 0.08 * Math.sin(theta * 5 + 2.4) + 0.05 * Math.sin(theta * 11 + 0.3));
}

/** Irregular radius of the mown meadow around the pad; the forest begins beyond it. */
export function meadowRadius(theta: number) {
  return 150 + 34 * Math.sin(theta * 2 + 0.7) + 19 * Math.sin(theta * 5 + 2.1) + 11 * Math.sin(theta * 9 + 0.3);
}

/** Distance from (x, z) to the dirt track (pad edge to road), metres. */
export function trackDistance(x: number, z: number) {
  const zc = Math.max(ROAD_Z_M, Math.min(-3, z));
  return Math.hypot(x, z - zc);
}

/** 1 where trees may grow as far as roads and tracks are concerned. */
function corridorMask(x: number, z: number) {
  const road = 1 - alongRoad(x) * (1 - smoothstep(9, 22, Math.abs(z - ROAD_Z_M)));
  return road * smoothstep(4, 12, trackDistance(x, z));
}

/**
 * Forest density in [0, 1]: stands with soft edges from fractal noise, a ragged tree line
 * around the meadow, nothing in the meadow, on the road or near the plane's edge.
 */
export function forestDensity(x: number, z: number) {
  const distance = Math.hypot(x, z);
  if (distance > 10500) return 0;
  const meadow = meadowRadius(Math.atan2(z, x));
  const outsideMeadow = smoothstep(meadow, meadow + 45, distance);
  if (outsideMeadow <= 0) return 0;
  const stands = smoothstep(0.47, 0.6, fbm(x / 720 + 13.1, z / 720 - 7.4, 77, 4));
  // A tree line hugging the meadow, broken into groves by finer noise.
  const ring = smoothstep(meadow, meadow + 30, distance) * (1 - smoothstep(meadow + 120, meadow + 420, distance));
  const groves = smoothstep(0.38, 0.56, fbm(x / 140 - 3.3, z / 140 + 9.2, 41, 3));
  const density = Math.max(stands, ring * groves);
  return density * outsideMeadow * corridorMask(x, z) * (1 - smoothstep(8000, 10500, distance));
}

/** Probability that a tree at (x, z) is a conifer: pine stands and broadleaf stands. */
export function coniferShare(x: number, z: number) {
  return smoothstep(0.4, 0.62, fbm(x / 1100 + 5.2, z / 1100 - 3.1, 91, 3));
}

/** Whether ground cover may be dry (yellow) here: [0, 1], used by the ground shader and grass. */
export function dryness(x: number, z: number) {
  return fbm(x / 2600 + 1.7, z / 2600 + 4.4, 19, 4);
}
