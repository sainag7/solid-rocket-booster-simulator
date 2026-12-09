import type { Evaluate } from '../contracts.js';
import { flameShape } from './flame.js';
import type { PropellantLook } from './propellant-look.js';

/**
 * Stateless smoke: every puff is a pure function of (playback time, its birth time, its index). Birth times sit on
 * a fixed per-flight grid, so scrubbing backwards or replaying at any speed reproduces the same smoke exactly.
 *
 * Frame: "pad frame" = scene coordinates at altitude 0 (Y up, pad surface at setup.groundY). The caller converts
 * to scene space by subtracting the current altitude from Y.
 */

/** Gentle constant wind at 10 m (m/s, pad frame). Other modules (trees, clouds) can align with this. */
export const SMOKE_WIND_MS: Readonly<{ x: number; z: number }> = { x: 2.0, z: 0.8 };
/** Power-law wind profile exponent (neutral atmosphere, 1/7 law), clamped to ×[0.55, 2.2] of the 10 m wind. */
const WIND_EXPONENT = 1 / 7;
/** Exhaust smoke decelerates from the jet with this time constant (s). */
const JET_TAU_S = 0.3;
/** Smoke-carrying jet reaches this many visible flame lengths beyond the flame tip before stalling. */
const JET_REACH_FLAMES = 3.5;
/** Hot exhaust rises at ~0.6 m/s, relaxing over ~10 s. */
const BUOYANCY_MS = 0.6;
const BUOYANCY_TAU_S = 10;
/** Turbulent growth of puff radius and lateral spread, m/√s (atmospheric diffusion). */
const GROWTH_M_SQRT_S = 0.12;
const SPREAD_M_SQRT_S = 0.1;
const SCAN_STEPS = 4096;
const BURN_STEPS = 2048;

export interface SmokeSetup {
  readonly exitDiameterM: number;
  /** Pad-frame Y of the nozzle exit. */
  readonly nozzleY: number;
  /** Pad-frame Y of the pad surface. */
  readonly groundY: number;
  readonly look: PropellantLook;
  readonly trailCount: number;
  readonly padCount: number;
}

export interface SmokeSchedule {
  /** First and last instants with thrust (s); both NaN when the flight never produces thrust. */
  readonly burnStartS: number;
  readonly burnEndS: number;
  /** Mean thrust over the burn (N). */
  readonly referenceThrustN: number;
  readonly trailCount: number;
  readonly padCount: number;
  /** Per puff, trail puffs first (index < trailCount), then pad-cloud puffs. */
  readonly birthS: Float64Array;
  readonly birthAltitudeM: Float64Array;
  readonly flameLengthM: Float64Array;
  /** Distance below the nozzle where the jet stalls (m). */
  readonly reachM: Float64Array;
  /** Trail: distance to neighbouring births (m). Pad: unused. */
  readonly spacingM: Float64Array;
  /** Trail: thrust factor. Pad: 0..1 impingement strength. */
  readonly strength: Float64Array;
}

export interface SmokePuff {
  x: number; y: number; z: number;
  radius: number;
  opacity: number;
  /** ≥ 1: billboard elongation along the (vertical) trail so fast segments stay continuous. */
  stretch: number;
  rotation: number;
  /** 0 = smoke colour, 1 = dust colour. */
  tint: number;
  /** 0..1 brightness variation. */
  shade: number;
  /** Atlas tile 0..3. */
  tile: number;
}

export function createPuff(): SmokePuff {
  return { x: 0, y: 0, z: 0, radius: 0, opacity: 0, stretch: 1, rotation: 0, tint: 0, shade: 0, tile: 0 };
}

/** Deterministic per-puff random in [0, 1). */
export function puffRandom(index: number, salt: number): number {
  let h = Math.imul(index + 1, 0x9e3779b1) ^ Math.imul(salt + 7, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};
export function windFactor(heightM: number): number {
  return Math.max(0.55, Math.min(2.2, Math.pow(Math.max(1, heightM) / 10, WIND_EXPONENT)));
}
/** Visible flame length plus the distance the smoke-laden jet travels before stalling. */
export function jetReachM(thrustN: number, exitDiameterM: number, look: PropellantLook): { flameM: number; reachM: number } {
  const shape = flameShape(thrustN, exitDiameterM, look);
  const flameM = shape?.lengthM ?? exitDiameterM * 2;
  return { flameM, reachM: flameM * (1 + JET_REACH_FLAMES) + exitDiameterM * 3 };
}

const EMPTY = new Float64Array(0);
function emptySchedule(): SmokeSchedule {
  return { burnStartS: NaN, burnEndS: NaN, referenceThrustN: 0, trailCount: 0, padCount: 0, birthS: EMPTY, birthAltitudeM: EMPTY, flameLengthM: EMPTY, reachM: EMPTY, spacingM: EMPTY, strength: EMPTY };
}

/** Bisects towards the thrust edge between `low` (condition false) and `high` (condition true); either order in time. */
function refine(evaluate: Evaluate, low: number, high: number, wantThrust: boolean): number {
  for (let i = 0; i < 30; i++) {
    const middle = (low + high) / 2;
    if ((evaluate(middle).thrustN > 0) === wantThrust) high = middle; else low = middle;
  }
  return high;
}

/** One-time per-flight work (a few thousand evaluator calls); every frame afterwards is allocation-free. */
export function buildSmokeSchedule(evaluate: Evaluate, setup: SmokeSetup): SmokeSchedule {
  const endS = evaluate(1e12).timeS;
  if (!(endS > 0)) return emptySchedule();
  let first = -1, last = -1;
  for (let k = 0; k <= SCAN_STEPS; k++) {
    if (evaluate(endS * k / SCAN_STEPS).thrustN > 0) { if (first < 0) first = k; last = k; }
  }
  if (first < 0) return emptySchedule();
  const step = endS / SCAN_STEPS;
  const burnStartS = first === 0 ? 0 : refine(evaluate, (first - 1) * step, first * step, true);
  const burnEndS = last === SCAN_STEPS ? endS : refine(evaluate, (last + 1) * step, last * step, true);
  const burnS = Math.max(1e-6, burnEndS - burnStartS);

  // Fine scan of the burn: time, altitude, speed, thrust.
  const ts = new Float64Array(BURN_STEPS + 1), alt = new Float64Array(BURN_STEPS + 1), speed = new Float64Array(BURN_STEPS + 1), thrust = new Float64Array(BURN_STEPS + 1);
  let thrustSum = 0;
  for (let k = 0; k <= BURN_STEPS; k++) {
    const t = burnStartS + burnS * k / BURN_STEPS;
    const state = evaluate(t);
    ts[k] = t; alt[k] = state.altitudeM; speed[k] = Math.abs(state.velocityMS); thrust[k] = state.thrustN;
    thrustSum += state.thrustN;
  }
  const referenceThrustN = Math.max(1e-6, thrustSum / (BURN_STEPS + 1));
  const climb = Math.max(1e-6, alt[BURN_STEPS]! - alt[0]!);
  // Birth density: half uniform in time (thrust-weighted), half uniform in distance climbed, so the slow
  // on-pad start and the fast upper trail are both covered.
  const cumulative = new Float64Array(BURN_STEPS + 1);
  const weight = (k: number) => (0.35 + 0.65 * thrust[k]! / referenceThrustN) / burnS + speed[k]! / climb;
  for (let k = 1; k <= BURN_STEPS; k++) cumulative[k] = cumulative[k - 1]! + 0.5 * (weight(k - 1) + weight(k)) * (ts[k]! - ts[k - 1]!);
  const total = cumulative[BURN_STEPS]!;

  const { trailCount, padCount, exitDiameterM, look } = setup;
  const count = trailCount + padCount;
  const birthS = new Float64Array(count), birthAltitudeM = new Float64Array(count), flameLengthM = new Float64Array(count);
  const reachM = new Float64Array(count), spacingM = new Float64Array(count), strength = new Float64Array(count);
  let k = 0;
  for (let i = 0; i < trailCount; i++) {
    const target = total * (i + 0.5) / trailCount;
    while (k < BURN_STEPS - 1 && cumulative[k + 1]! < target) k++;
    const span = cumulative[k + 1]! - cumulative[k]!;
    const fraction = span > 0 ? (target - cumulative[k]!) / span : 0;
    const t = ts[k]! + (ts[k + 1]! - ts[k]!) * Math.max(0, Math.min(1, fraction));
    const state = evaluate(t);
    const jet = jetReachM(state.thrustN, exitDiameterM, look);
    birthS[i] = t; birthAltitudeM[i] = state.altitudeM; flameLengthM[i] = jet.flameM; reachM[i] = jet.reachM;
    strength[i] = Math.sqrt(Math.max(0.3, Math.min(1.2, state.thrustN / referenceThrustN)));
  }
  for (let i = 0; i < trailCount; i++) {
    const below = birthAltitudeM[Math.max(0, i - 1)]!, above = birthAltitudeM[Math.min(trailCount - 1, i + 1)]!;
    const neighbours = Math.min(trailCount - 1, i + 1) - Math.max(0, i - 1);
    spacingM[i] = neighbours > 0 ? Math.abs(above - below) / neighbours : 0;
  }

  // Pad cloud: exhaust striking the blast plate while the jet still reaches it.
  const clearance = setup.nozzleY - setup.groundY;
  let padEnd = BURN_STEPS;
  for (let j = 0; j <= BURN_STEPS; j++) {
    const jet = jetReachM(thrust[j]!, exitDiameterM, look);
    if (alt[j]! + clearance > jet.reachM) { padEnd = j; break; }
  }
  const padEndS = ts[padEnd]!;
  for (let j = 0; j < padCount; j++) {
    const index = trailCount + j;
    const t = burnStartS + (padEndS - burnStartS) * Math.pow((j + 0.5) / padCount, 1.6);
    const state = evaluate(t);
    const jet = jetReachM(state.thrustN, exitDiameterM, look);
    const impact = Math.max(0, Math.min(1, 1 - (state.altitudeM + clearance) / jet.reachM));
    birthS[index] = t; birthAltitudeM[index] = state.altitudeM; flameLengthM[index] = jet.flameM; reachM[index] = jet.reachM;
    strength[index] = state.thrustN > 0 ? impact * Math.max(0.3, Math.min(1.3, state.thrustN / referenceThrustN)) : 0;
  }
  return { burnStartS, burnEndS, referenceThrustN, trailCount, padCount, birthS, birthAltitudeM, flameLengthM, reachM, spacingM, strength };
}

/**
 * Pad-frame state of puff `index` at playback time `timeS`. Returns false when the puff is not alive
 * (before its birth or after it has faded). Pure: depends only on its arguments.
 */
export function smokePuffAt(schedule: SmokeSchedule, setup: SmokeSetup, index: number, timeS: number, out: SmokePuff): boolean {
  const born = schedule.birthS[index];
  if (born === undefined || !(timeS >= born)) return false;
  const age = timeS - born;
  const look = setup.look, d = setup.exitDiameterM;
  const density = look.smokeDensity;
  const reach = schedule.reachM[index]!;
  const r1 = puffRandom(index, 1), r2 = puffRandom(index, 2), r3 = puffRandom(index, 3), r4 = puffRandom(index, 4);
  const r5 = puffRandom(index, 5), r6 = puffRandom(index, 6);
  const growth = GROWTH_M_SQRT_S * (0.5 + density) * Math.sqrt(age);
  out.rotation = puffRandom(index, 7) * Math.PI * 2 + (puffRandom(index, 8) - 0.5) * 0.3 * age;
  out.shade = puffRandom(index, 9);
  out.tile = Math.floor(puffRandom(index, 10) * 4);

  if (index < schedule.trailCount) {
    const life = look.smokeLifetimeS * (0.75 + 0.5 * r1);
    if (age >= life) return false;
    const flame = schedule.flameLengthM[index]!;
    const decay = 1 - Math.exp(-age / JET_TAU_S);
    const start = flame * 0.85;
    const buoyancy = BUOYANCY_MS * BUOYANCY_TAU_S * (1 - Math.exp(-age / BUOYANCY_TAU_S)) * (0.6 + 0.8 * r2);
    let radius = d * 1.6 + 0.22 * reach * decay + growth;
    let spread = d * 0.4 * r3 + 0.12 * reach * decay + SPREAD_M_SQRT_S * Math.sqrt(age) * (0.4 + r4);
    let y = setup.nozzleY + schedule.birthAltitudeM[index]! - (start + (reach - start) * decay) + buoyancy;
    const floor = setup.groundY + radius * 0.35;
    if (y < floor) {
      // The jet hits the ground and spreads along it.
      const over = floor - y;
      y = floor; spread += over * (0.8 + 0.5 * r5); radius += over * 0.2;
    }
    const angle = r6 * Math.PI * 2;
    const wind = windFactor(schedule.birthAltitudeM[index]! + setup.nozzleY - setup.groundY) * age;
    out.x = Math.cos(angle) * spread + SMOKE_WIND_MS.x * wind;
    out.y = y;
    out.z = Math.sin(angle) * spread + SMOKE_WIND_MS.z * wind;
    const settled = d * 1.6 + 0.22 * reach + GROWTH_M_SQRT_S * (0.5 + density);
    const dilution = Math.min(1, Math.pow(settled / radius, 0.6));
    const stretch = Math.max(1, Math.min(12, 2.2 * schedule.spacingM[index]! / radius));
    out.radius = radius;
    out.stretch = stretch;
    out.tint = 0;
    out.opacity = look.smokeOpacity * schedule.strength[index]! * smoothstep(0, 0.006, age)
      * (1 - smoothstep(0.4 * life, life, age)) * dilution / Math.sqrt(stretch);
    return out.opacity > 0;
  }

  const strength = schedule.strength[index]!;
  if (!(strength > 0.02)) return false;
  const life = look.smokeLifetimeS * 1.3 * (0.75 + 0.5 * r1);
  if (age >= life) return false;
  const decay = 1 - Math.exp(-age / 1.1);
  const outward = d + reach * (0.55 + 0.9 * r2) * (0.35 + 0.65 * strength) * decay;
  const radius = reach * 0.18 * (0.6 + 0.8 * r3) * (0.4 + 0.6 * decay) * (0.5 + 0.5 * density) + d + growth;
  const rise = BUOYANCY_MS * 0.6 * BUOYANCY_TAU_S * (1 - Math.exp(-age / BUOYANCY_TAU_S)) * (0.2 + 0.8 * r4);
  const angle = (index - schedule.trailCount) * 2.399963 + r5 * 0.6;
  const wind = windFactor(2) * age;
  out.x = Math.cos(angle) * outward + SMOKE_WIND_MS.x * wind;
  out.y = setup.groundY + radius * 0.45 + rise;
  out.z = Math.sin(angle) * outward + SMOKE_WIND_MS.z * wind;
  out.radius = radius;
  out.stretch = 1;
  out.tint = 0.15;
  const settled = reach * 0.18 * (0.5 + 0.5 * density) + d + GROWTH_M_SQRT_S * (0.5 + density);
  out.opacity = look.smokeOpacity * 0.85 * (0.4 + 0.6 * strength) * smoothstep(0, 0.12, age)
    * (1 - smoothstep(0.35 * life, life, age)) * Math.min(1, Math.pow(settled / radius, 0.5));
  return out.opacity > 0;
}
