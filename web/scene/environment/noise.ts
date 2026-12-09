/**
 * Deterministic noise for the environment builders. Everything is seeded (never Math.random), so the
 * scenery is identical on every rebuild, replay and backwards scrub. Node-safe: no DOM.
 */
export type Rand = () => number;

/** Linear congruential generator, the same sequence the original scenery used. */
export function seededRandom(seed: number): Rand {
  let state = seed >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
}

/** Lattice hash in [0, 1). */
export function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul((seed | 0) + 0x9e3779b9, 1274126177);
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  h = Math.imul(h ^ (h >>> 13), 3266489917);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const mod = (value: number, period: number) => ((value % period) + period) % period;
const ease = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

/** Smooth value noise in [0, 1]. A positive `period` (lattice cells) makes it tile. */
export function valueNoise(x: number, y: number, seed: number, period = 0): number {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = ease(x - x0), fy = ease(y - y0);
  let ax = x0, bx = x0 + 1, ay = y0, by = y0 + 1;
  if (period > 0) { ax = mod(ax, period); bx = mod(bx, period); ay = mod(ay, period); by = mod(by, period); }
  const a = hash2(ax, ay, seed), b = hash2(bx, ay, seed), c = hash2(ax, by, seed), d = hash2(bx, by, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/** Fractal value noise in [0, 1] (values cluster around 0.5). */
export function fbm(x: number, y: number, seed: number, octaves: number, period = 0): number {
  let sum = 0, amplitude = 0.5, norm = 0, frequency = 1;
  for (let octave = 0; octave < octaves; octave++) {
    // Rotate each octave a little so lattice-aligned artefacts do not stack up.
    const rx = x * 0.8 - y * 0.6, ry = x * 0.6 + y * 0.8;
    const px = period > 0 ? x : rx, py = period > 0 ? y : ry;
    sum += amplitude * valueNoise(px * frequency, py * frequency, seed + octave * 1013, period > 0 ? period * frequency : 0);
    norm += amplitude; amplitude *= 0.5; frequency *= 2;
    x = px; y = py;
  }
  return sum / norm;
}

export function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}
export const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
