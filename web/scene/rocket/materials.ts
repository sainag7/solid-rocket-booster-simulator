import * as THREE from 'three';
import type { Quality, TextureRequest, TextureSet } from '../contracts.js';

/**
 * PBR materials for the rocket and launch equipment. Only MeshStandardMaterial and
 * MeshPhysicalMaterial (the path tracer renders nothing else). Image textures arrive late through
 * applyTextures and belong to the runtime cache: they are assigned, never cloned or disposed (the
 * geometry UVs are already tiled in texture units, so the shared RepeatWrapping textures work as-is).
 * Procedural DataTextures made here are owned by the material and freed by disposeTree.
 */
const TEXTURE_FILES = {
  'kraft-color': { path: 'scene-assets/rocket/kraft/color.webp', colorSpace: 'srgb' },
  'kraft-normal': { path: 'scene-assets/rocket/kraft/normal.webp', colorSpace: 'linear' },
  'kraft-roughness': { path: 'scene-assets/rocket/kraft/roughness.webp', colorSpace: 'linear' },
  'ply-color': { path: 'scene-assets/rocket/plywood/color.webp', colorSpace: 'srgb' },
  'ply-normal': { path: 'scene-assets/rocket/plywood/normal.webp', colorSpace: 'linear' },
  'ply-roughness': { path: 'scene-assets/rocket/plywood/roughness.webp', colorSpace: 'linear' },
  'al-color': { path: 'scene-assets/rocket/aluminium/color.webp', colorSpace: 'srgb' },
  'al-normal': { path: 'scene-assets/rocket/aluminium/normal.webp', colorSpace: 'linear' },
  'al-roughness': { path: 'scene-assets/rocket/aluminium/roughness.webp', colorSpace: 'linear' },
  'al-metalness': { path: 'scene-assets/rocket/aluminium/metalness.webp', colorSpace: 'linear' },
} as const satisfies Record<string, { path: string; colorSpace: 'srgb' | 'linear' }>;
export type TextureKey = keyof typeof TEXTURE_FILES;
type MapSlot = 'map' | 'normalMap' | 'roughnessMap' | 'metalnessMap';
type PbrMaterial = THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;

/** Texture tile sizes in metres. */
export const TILE = { kraft: 0.12, plywood: 0.3, aluminium: 0.16 } as const;

interface Binding {
  readonly material: PbrMaterial; readonly slot: MapSlot; readonly key: TextureKey;
  /** Colour to switch to once a colour map arrives (the placeholder colour imitates the map). */
  readonly mappedColor: THREE.Color | null;
  /** Roughness scalar to use once a roughness map arrives (it multiplies the map). */
  readonly mappedRoughness: number | null;
}

/** Creates materials and remembers which loaded textures each one wants. */
export class MaterialKit {
  private readonly bindings: Binding[] = [];
  readonly normalMaps: boolean;
  constructor(readonly quality: Quality) { this.normalMaps = quality !== 'low'; }

  private bind(material: PbrMaterial, slot: MapSlot, key: TextureKey, mappedColor: THREE.Color | null = null, mappedRoughness: number | null = null) {
    if (slot === 'normalMap' && !this.normalMaps) return;
    this.bindings.push({ material, slot, key, mappedColor, mappedRoughness });
  }

  textureRequests(quality: Quality): TextureRequest[] {
    const keys = new Set(this.bindings.map(binding => binding.key));
    return [...keys].filter(key => quality !== 'low' || !key.endsWith('-normal')).map(key => ({ key, path: TEXTURE_FILES[key].path, colorSpace: TEXTURE_FILES[key].colorSpace, kind: 'image' as const }));
  }

  applyTextures(textures: TextureSet) {
    for (const { material, slot, key, mappedColor, mappedRoughness } of this.bindings) {
      const texture = textures.get(key);
      if (!texture) continue;
      material[slot] = texture;
      if (mappedColor) material.color.copy(mappedColor);
      if (mappedRoughness !== null) material.roughness = mappedRoughness;
      material.needsUpdate = true;
    }
  }

  /** Spiral-wound or plain kraft paper tube (motor casing, launch lug, mount tube, cardboard rings). */
  kraft(placeholder: string, tint: string, normalScale = 0.7) {
    const material = new THREE.MeshStandardMaterial({ color: placeholder, roughness: 0.85, metalness: 0, normalScale: new THREE.Vector2(normalScale, normalScale) });
    this.bind(material, 'map', 'kraft-color', new THREE.Color(tint));
    this.bind(material, 'roughnessMap', 'kraft-roughness', null, 1);
    this.bind(material, 'normalMap', 'kraft-normal');
    return material;
  }

  /** Birch plywood; varnished (clearcoat) for fins, bare for centring rings. */
  plywood(varnished: boolean) {
    const material = new THREE.MeshPhysicalMaterial({
      color: '#c7a67a', roughness: 1, metalness: 0, normalScale: new THREE.Vector2(0.8, 0.8),
      clearcoat: varnished ? 0.8 : 0, clearcoatRoughness: 0.18,
    });
    // Wood089 is a grey-brown ply; a >1 linear tint lifts it to amber birch under varnish.
    const tint = varnished ? new THREE.Color().setRGB(1.55, 1.2, 0.82, THREE.LinearSRGBColorSpace) : new THREE.Color().setRGB(1.6, 1.32, 0.98, THREE.LinearSRGBColorSpace);
    material.roughness = 0.6;
    this.bind(material, 'map', 'ply-color', tint);
    this.bind(material, 'roughnessMap', 'ply-roughness', null, 1);
    this.bind(material, 'normalMap', 'ply-normal');
    return material;
  }

  /** Painted balsa: gloss paint whose wood grain still shows through as a faint normal. */
  paintedWood(color: string) {
    const material = paint(color, null, 0.4);
    material.normalScale.set(0.06, 0.06);
    this.bind(material, 'normalMap', 'ply-normal');
    return material;
  }

  /**
   * Aluminium: natural (light tint) or anodised (coloured tint). Metal012's roughness map sits
   * around 0.1–0.25, so once it arrives the scalar becomes a multiplier that gives a satin finish.
   */
  aluminium(tint: string, roughness = 0.3, mapMultiplier = 1.6, normalScale = 0.35) {
    const material = new THREE.MeshStandardMaterial({ color: tint, metalness: 1, roughness, normalScale: new THREE.Vector2(normalScale, normalScale) });
    this.bind(material, 'map', 'al-color', new THREE.Color(tint));
    this.bind(material, 'roughnessMap', 'al-roughness', null, mapMultiplier);
    this.bind(material, 'metalnessMap', 'al-metalness');
    this.bind(material, 'normalMap', 'al-normal');
    return material;
  }
}

/** Gloss automotive-style paint: base coat plus clearcoat. */
export function paint(color: string, normal: THREE.Texture | null, normalScale: number, roughness = 0.42) {
  return new THREE.MeshPhysicalMaterial({
    color, roughness, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.06,
    ...(normal ? { normalMap: normal, normalScale: new THREE.Vector2(normalScale, normalScale), clearcoatNormalMap: normal, clearcoatNormalScale: new THREE.Vector2(normalScale * 0.6, normalScale * 0.6) } : {}),
  });
}

/** Injection-moulded plastic (nose cones): glossy with a soft sheen that reads as slight translucency. */
export function plastic(color: string, sheenColor: string) {
  return new THREE.MeshPhysicalMaterial({ color, roughness: 0.3, metalness: 0, clearcoat: 0.45, clearcoatRoughness: 0.14, sheen: 0.5, sheenRoughness: 0.45, sheenColor, specularIntensity: 0.9 });
}

export function matte(color: string, roughness: number, metalness = 0) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

export function metal(color: string, roughness: number) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness: 1 });
}

/** Black acetal (Delrin) rail buttons and rail end caps. */
export function delrin() {
  return new THREE.MeshPhysicalMaterial({ color: '#121315', roughness: 0.36, metalness: 0, clearcoat: 0.25, clearcoatRoughness: 0.3 });
}

// ---------------------------------------------------------------------------------------------
// Procedural textures (DOM-free, deterministic).

function random(seed: number) {
  let state = seed >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
}

/** Tileable value noise on a size×size grid with `cells` lattice cells per side. */
function valueNoise(size: number, cells: number, seed: number) {
  const rand = random(seed), lattice = new Float32Array(cells * cells);
  for (let i = 0; i < lattice.length; i++) lattice[i] = rand();
  const out = new Float32Array(size * size);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  for (let y = 0; y < size; y++) {
    const gy = y / size * cells, y0 = Math.floor(gy), ty = smooth(gy - y0), y1 = (y0 + 1) % cells;
    for (let x = 0; x < size; x++) {
      const gx = x / size * cells, x0 = Math.floor(gx), tx = smooth(gx - x0), x1 = (x0 + 1) % cells;
      const a = lattice[y0 * cells + x0]!, b = lattice[y0 * cells + x1]!, c = lattice[y1 * cells + x0]!, d = lattice[y1 * cells + x1]!;
      out[y * size + x] = (a + (b - a) * tx) + ((c + (d - c) * tx) - (a + (b - a) * tx)) * ty;
    }
  }
  return out;
}

function dataTexture(data: Uint8Array, size: number, colorSpace: THREE.ColorSpace) {
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter; texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true; texture.anisotropy = 4; texture.colorSpace = colorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** Tangent-space normal map from a tileable height field (heights in pixel units). */
function normalsFromHeight(height: Float32Array, size: number, strength: number) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const left = height[y * size + (x + size - 1) % size]!, right = height[y * size + (x + 1) % size]!;
      const down = height[((y + size - 1) % size) * size + x]!, up = height[((y + 1) % size) * size + x]!;
      const nx = -(right - left) * 0.5 * strength, ny = -(up - down) * 0.5 * strength, length = Math.hypot(nx, ny, 1);
      const i = (y * size + x) * 4;
      data[i] = Math.round((nx / length * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round((ny / length * 0.5 + 0.5) * 255);
      data[i + 2] = Math.round((1 / length * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
  }
  return data;
}

/**
 * Paint-surface normal maps. 'spiral': one tile = one turn of a spiral-wound paper tube (u around,
 * v along one seam pitch), with the butt-joint groove on the diagonal plus paper fibre under the
 * paint. 'peel': faint orange peel of sprayed paint over fibreglass.
 */
export function surfaceNormalTexture(kind: 'spiral' | 'peel', size = 256) {
  const height = new Float32Array(size * size);
  if (kind === 'spiral') {
    const fibre = valueNoise(size, 64, 11), fibreFine = valueNoise(size, 128, 12);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const d = ((x - y) % size + size) % size, distance = Math.min(d, size - d) / Math.SQRT2;
        height[y * size + x] = -1.4 * Math.exp(-((distance / 0.9) ** 2)) + 0.35 * fibre[y * size + x]! + 0.2 * fibreFine[y * size + x]!;
      }
    }
  } else {
    const coarse = valueNoise(size, 24, 21), fine = valueNoise(size, 48, 22);
    for (let i = 0; i < height.length; i++) height[i] = 2.2 * coarse[i]! + 0.9 * fine[i]!;
  }
  return dataTexture(normalsFromHeight(height, size, kind === 'spiral' ? 1 : 0.6), size, THREE.NoColorSpace);
}

/**
 * Blast-plate textures: exhaust soot (colour) and a packed roughness (G) / metalness (B) map that
 * combines the galvanised spangle with the sooty, non-metallic centre. UV (0.5, 0.5) is under the nozzle.
 */
export function blastPlateTextures(size = 128, sootRadius = 0.32) {
  const colour = new Uint8Array(size * size * 4), packed = new Uint8Array(size * size * 4);
  const rand = random(77), seeds: [number, number, number][] = [];
  for (let i = 0; i < 48; i++) seeds.push([rand(), rand(), 0.28 + rand() * 0.3]);
  const streaks = valueNoise(size, 16, 78), grit = valueNoise(size, 64, 79);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size, v = (y + 0.5) / size, i = y * size + x;
      let nearest = Infinity, spangle = 0.4;
      for (const [sx, sy, value] of seeds) {
        const dx = Math.min(Math.abs(u - sx), 1 - Math.abs(u - sx)), dy = Math.min(Math.abs(v - sy), 1 - Math.abs(v - sy));
        const distance = dx * dx + dy * dy;
        if (distance < nearest) { nearest = distance; spangle = value; }
      }
      const radius = Math.hypot(u - 0.5, v - 0.5) / sootRadius;
      const soot = Math.min(1, Math.exp(-radius * radius) * (0.75 + 0.35 * streaks[i]!) + 0.06 * grit[i]!);
      const shade = 1 - 0.88 * soot;
      colour.set([Math.round(255 * shade), Math.round(255 * shade * 0.97), Math.round(255 * shade * 0.94), 255], i * 4);
      const roughness = spangle + (0.92 - spangle) * soot, metalness = 1 - 0.85 * soot;
      packed.set([0, Math.round(255 * roughness), Math.round(255 * metalness), 255], i * 4);
    }
  }
  return { colour: dataTexture(colour, size, THREE.SRGBColorSpace), packed: dataTexture(packed, size, THREE.NoColorSpace) };
}
