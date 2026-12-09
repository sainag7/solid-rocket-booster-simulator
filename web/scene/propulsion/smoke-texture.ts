import * as THREE from 'three';

/** Tiles per side of the smoke atlas (2 × 2 = 4 puff variants). */
export const SMOKE_ATLAS_TILES = 2;
const TILE = 128;
const SIZE = TILE * SMOKE_ATLAS_TILES;

function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function valueNoise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi, seed), b = hash2(xi + 1, yi, seed), c = hash2(xi, yi + 1, seed), d = hash2(xi + 1, yi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x: number, y: number, seed: number): number {
  let sum = 0, amplitude = 0.5, frequency = 1;
  for (let octave = 0; octave < 5; octave++) {
    sum += amplitude * valueNoise(x * frequency, y * frequency, seed + octave * 101);
    amplitude *= 0.5; frequency *= 2.03;
  }
  return sum / 0.96875;
}

let cached: Uint8Array | null = null;

/**
 * RGBA8 atlas of soft, noisy smoke puffs: R = density, G/B = a bump normal (0.5-centred) for the pseudo-normal
 * lighting. Pure and deterministic; the pixels are cached across rebuilds (each module owns its own texture).
 */
export function smokeAtlasPixels(): Uint8Array {
  if (cached) return cached;
  const density = new Float32Array(SIZE * SIZE);
  for (let ty = 0; ty < SMOKE_ATLAS_TILES; ty++) for (let tx = 0; tx < SMOKE_ATLAS_TILES; tx++) {
    const seed = 17 + (ty * SMOKE_ATLAS_TILES + tx) * 7919;
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const u = (x + 0.5) / TILE * 2 - 1, v = (y + 0.5) / TILE * 2 - 1;
      // Lumpy outline: the radius wobbles with angle so puffs are not perfect discs.
      const angle = Math.atan2(v, u);
      const wobble = 0.82 + 0.18 * valueNoise(Math.cos(angle) * 1.6 + 3, Math.sin(angle) * 1.6 + 3, seed + 7);
      const r = Math.hypot(u, v) / wobble;
      const falloff = Math.max(0, 1 - r * r);
      const n = fbm(u * 2.4 + 5, v * 2.4 + 5, seed);
      const d = Math.max(0, Math.min(1, Math.pow(falloff, 1.3) * (0.4 + 1.1 * n) * 1.3 - 0.05));
      density[(ty * TILE + y) * SIZE + tx * TILE + x] = d;
    }
  }
  const pixels = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = y * SIZE + x;
    const left = density[y * SIZE + Math.max(0, x - 1)]!, right = density[y * SIZE + Math.min(SIZE - 1, x + 1)]!;
    const down = density[Math.max(0, y - 1) * SIZE + x]!, up = density[Math.min(SIZE - 1, y + 1) * SIZE + x]!;
    const gx = (left - right) * 6, gy = (down - up) * 6;
    pixels[i * 4] = Math.round(density[i]! * 255);
    pixels[i * 4 + 1] = Math.round(Math.max(0, Math.min(1, 0.5 + gx * 0.5)) * 255);
    pixels[i * 4 + 2] = Math.round(Math.max(0, Math.min(1, 0.5 + gy * 0.5)) * 255);
    pixels[i * 4 + 3] = 255;
  }
  cached = pixels;
  return pixels;
}

export function createSmokeTexture(): THREE.DataTexture {
  const texture = new THREE.DataTexture(smokeAtlasPixels(), SIZE, SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.name = 'smoke-atlas';
  texture.colorSpace = THREE.NoColorSpace;
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
