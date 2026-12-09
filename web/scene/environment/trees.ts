/**
 * Real trees: four seeded EZ-Tree variants (pine, oak, ash, aspen), meshed at up to three levels of
 * detail, scaled to metres and drawn as InstancedMeshes. Placement is seeded and stable: a tree line
 * around the meadow, stands with soft edges, road-side rows and a few solitary meadow trees, each
 * standing exactly on the terrain triangles. Distance bands from the pad pick the detail level once
 * at build time; when the camera is far away the near bands swap to the cheapest level.
 */
import * as THREE from 'three';
import TreeOptions from './vendor/ez-tree/options.js';
import { loadPreset } from './vendor/ez-tree/presets/index.js';
import type { TreePresetName } from './vendor/ez-tree/presets/index.js';
import { Tree } from './vendor/ez-tree/tree.js';
import type { LODDetail, TreeSkeleton } from './vendor/ez-tree/tree.js';
import { fbm, seededRandom, smoothstep } from './noise.js';
import type { Rand } from './noise.js';
import { coniferShare, forestDensity, meadowRadius, REFERENCE_TREE, ROAD_WIDTH_M, ROAD_Z_M, trackDistance } from './site.js';

export type TreeVariantId = 'pine' | 'oak' | 'ash' | 'aspen';
export type BarkKind = 'conifer' | 'broadleaf';
export const TREE_VARIANTS: readonly TreeVariantId[] = ['pine', 'oak', 'ash', 'aspen'];

interface FarDetail {
  /** Keep branches whose base radius is at least this fraction of the trunk's. */
  readonly minRadius: number;
  readonly leafStride: number;
  readonly leafScale: number;
}
interface VariantSpec {
  readonly preset: TreePresetName;
  readonly seed: number;
  /** Nominal full-grown height, metres. */
  readonly heightM: number;
  readonly bark: BarkKind;
  readonly barkTint: string;
  readonly leafTint: string;
  readonly alphaTest: number;
  readonly mid: LODDetail;
  readonly far: FarDetail;
}
const SPECS: Readonly<Record<TreeVariantId, VariantSpec>> = {
  pine: {
    preset: 'Pine Medium', seed: 52817, heightM: 18, bark: 'conifer', barkTint: '#c9bfb4', leafTint: '#9aa98c', alphaTest: 0.4,
    mid: { sectionStride: 4, segmentFactor: 0.5, leafStride: 3, leafScale: 1.55, billboard: 'double' },
    far: { minRadius: 0.32, leafStride: 8, leafScale: 2.9 },
  },
  oak: {
    preset: 'Oak Medium', seed: 23399, heightM: 14, bark: 'broadleaf', barkTint: '#bdb7ad', leafTint: '#a3b190', alphaTest: 0.5,
    mid: { sectionStride: 4, segmentFactor: 0.5, leafStride: 4, leafScale: 1.7, billboard: 'double' },
    far: { minRadius: 0.2, leafStride: 8, leafScale: 3.3 },
  },
  ash: {
    preset: 'Ash Medium', seed: 1307, heightM: 16, bark: 'broadleaf', barkTint: '#c4c0b8', leafTint: '#a6b38f', alphaTest: 0.5,
    mid: { sectionStride: 4, segmentFactor: 0.4, leafStride: 4, leafScale: 1.7, billboard: 'double' },
    far: { minRadius: 0.2, leafStride: 8, leafScale: 3.3 },
  },
  aspen: {
    preset: 'Aspen Large', seed: 3471, heightM: 17, bark: 'broadleaf', barkTint: '#d8d4cc', leafTint: '#b2bd92', alphaTest: 0.5,
    mid: { sectionStride: 3, segmentFactor: 0.5, leafStride: 2, leafScale: 1.3, billboard: 'double' },
    far: { minRadius: 0.25, leafStride: 6, leafScale: 2.8 },
  },
};

export interface TreeLevel {
  readonly bark: THREE.BufferGeometry;
  readonly leaves: THREE.BufferGeometry;
}
export interface TreeVariantGeometry {
  readonly id: TreeVariantId;
  /** Index 0 is full detail; the last is the cheapest kept. */
  readonly levels: readonly TreeLevel[];
  /** Height of the full-detail mesh above its base, metres. */
  readonly heightM: number;
}

/** Height above the instance origin of a level's bark and leaves together. */
export function levelHeight(level: TreeLevel) {
  level.bark.computeBoundingBox(); level.leaves.computeBoundingBox();
  return Math.max(level.bark.boundingBox!.max.y, level.leaves.boundingBox!.max.y);
}

/** Generates one variant with EZ-Tree in preset units, then scales every level to metres. */
export function buildVariant(id: TreeVariantId, levelCount: number): TreeVariantGeometry {
  const spec = SPECS[id];
  const options = new TreeOptions();
  options.copy(loadPreset(spec.preset));
  options.seed = spec.seed;
  const tree = new Tree(options);
  const full = tree.createGeometry({});
  const raw: { bark: THREE.BufferGeometry; leaves: THREE.BufferGeometry }[] = [{ bark: full.branches, leaves: full.leaves }];
  if (levelCount >= 3) { const mid = tree.createGeometry(spec.mid); raw.push({ bark: mid.branches, leaves: mid.leaves }); }
  if (levelCount >= 2) raw.push(farGeometry(tree.skeleton!, spec.far));
  const unitHeight = levelHeight(raw[0]!);
  const scale = spec.heightM / unitHeight;
  const levels = raw.map(level => {
    for (const geometry of [level.bark, level.leaves]) geometry.scale(scale, scale, scale);
    sinkTrunkBase(level.bark);
    for (const geometry of [level.bark, level.leaves]) { geometry.computeBoundingBox(); geometry.computeBoundingSphere(); }
    return level;
  });
  return { id, levels, heightM: levelHeight(levels[0]!) };
}

/** Pushes the trunk's base ring 0.6 m below its origin so trees on slopes never show a gap. */
function sinkTrunkBase(bark: THREE.BufferGeometry) {
  const position = bark.attributes.position!;
  for (let i = 0; i < position.count; i++) if (Math.abs(position.getY(i)) < 1e-4) position.setY(i, -0.6);
  position.needsUpdate = true;
}

/**
 * Cheapest level, meshed from the same EZ-Tree skeleton: trunk and main limbs only (three-sided),
 * every Nth leaf card enlarged to keep the canopy's coverage, single billboards.
 */
function farGeometry(skeleton: TreeSkeleton, detail: FarDetail) {
  const trunk = skeleton.branches[0]!;
  const bark = { position: [] as number[], normal: [] as number[], uv: [] as number[], index: [] as number[] };
  const vertex = new THREE.Vector3(), normal = new THREE.Vector3();
  for (const branch of skeleton.branches) {
    if (branch.baseRadius < trunk.baseRadius * detail.minRadius) continue;
    const isTrunk = branch === trunk, last = branch.sections.length - 1;
    const segments = isTrunk ? 6 : 3;
    const rings = isTrunk ? [0, Math.round(last / 3), Math.round((2 * last) / 3), last] : [0, last];
    const first = bark.position.length / 3;
    rings.forEach((sectionIndex, ring) => {
      const section = branch.sections[sectionIndex]!;
      for (let j = 0; j <= segments; j++) {
        const angle = (2 * Math.PI * (j % segments)) / segments;
        normal.set(Math.cos(angle), 0, Math.sin(angle)).applyEuler(section.orientation).normalize();
        vertex.set(Math.cos(angle), 0, Math.sin(angle)).multiplyScalar(section.radius).applyEuler(section.orientation).add(section.origin);
        bark.position.push(vertex.x, vertex.y, vertex.z); bark.normal.push(normal.x, normal.y, normal.z);
        bark.uv.push(j / segments, ring % 2);
      }
    });
    const stride = segments + 1;
    for (let ring = 0; ring < rings.length - 1; ring++) for (let j = 0; j < segments; j++) {
      const v1 = first + ring * stride + j, v2 = v1 + 1, v3 = v1 + stride, v4 = v2 + stride;
      bark.index.push(v1, v3, v2, v2, v3, v4);
    }
  }
  const leaves = { position: [] as number[], normal: [] as number[], uv: [] as number[], index: [] as number[] };
  const corner = new THREE.Vector3(), facing = new THREE.Vector3();
  const corners = [[-0.5, 1], [-0.5, 0], [0.5, 0], [0.5, 1]] as const, cornerUv = [0, 1, 0, 0, 1, 0, 1, 1];
  for (let i = 0; i < skeleton.leaves.length; i += detail.leafStride) {
    const leaf = skeleton.leaves[i]!, size = leaf.size * detail.leafScale;
    const first = leaves.position.length / 3;
    facing.set(0, 0, 1).applyEuler(leaf.orientation);
    for (const [cx, cy] of corners) {
      corner.set(cx * size, cy * size, 0).applyEuler(leaf.orientation).add(leaf.origin);
      leaves.position.push(corner.x, corner.y, corner.z);
      // Rounded canopy normals, as EZ-Tree does: leaf facing plus the direction out from the leaf origin.
      normal.copy(facing).add(corner).sub(leaf.origin).normalize();
      leaves.normal.push(normal.x, normal.y, normal.z);
    }
    leaves.uv.push(...cornerUv);
    leaves.index.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }
  const toGeometry = (data: typeof bark) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(data.normal, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(data.uv, 2));
    geometry.setIndex(data.index);
    return geometry;
  };
  return { bark: toGeometry(bark), leaves: toGeometry(leaves) };
}

/** Distance bands from the pad: [0, 45) m, [45, 110) m, [110, 150) m, beyond. */
export const TREE_BANDS_M = [45, 110, 150] as const;
const BAND_COUNT = 4;
function bandOf(distance: number) {
  return distance < TREE_BANDS_M[0] ? 0 : distance < TREE_BANDS_M[1] ? 1 : distance < TREE_BANDS_M[2] ? 2 : 3;
}
/** Which detail level each band uses, given how many levels the quality tier keeps. */
function bandLevel(band: number, levelCount: number) {
  if (levelCount <= 1 || band === 0) return 0;
  if (levelCount === 2) return 1;
  return band === 3 ? 2 : 1;
}

export interface TreePlacement {
  readonly x: number;
  readonly z: number;
  readonly variant: TreeVariantId;
  /** Target height, metres. */
  readonly heightM: number;
  readonly yaw: number;
  readonly lean: number;
  readonly leanAzimuth: number;
  readonly stretch: number;
  readonly hue: number;
  readonly light: number;
}

function pickVariant(x: number, z: number, rand: Rand): TreeVariantId {
  if (rand() < 0.06 + coniferShare(x, z) * 0.86) return 'pine';
  if (fbm(x / 360 + 2.4, z / 360 - 8.1, 55, 3) > 0.57 && rand() < 0.85) return 'aspen';
  return rand() < 0.55 ? 'oak' : 'ash';
}

/** Stable, seeded placement of `count` trees (the first is the 8 m reference tree). */
export function placeTrees(count: number): TreePlacement[] {
  const rand = seededRandom(912);
  const out: TreePlacement[] = [];
  const cell = 8, grid = new Map<number, number[]>();
  const key = (cx: number, cz: number) => (cx + 4096) * 8192 + (cz + 4096);
  const fits = (x: number, z: number, gap: number) => {
    const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      for (const index of grid.get(key(cx + dx, cz + dz)) ?? []) {
        const other = out[index]!;
        if (Math.hypot(other.x - x, other.z - z) < gap) return false;
      }
    }
    return true;
  };
  const add = (x: number, z: number, variant: TreeVariantId, heightM: number) => {
    const cx = Math.floor(x / cell), cz = Math.floor(z / cell), k = key(cx, cz);
    const list = grid.get(k) ?? []; list.push(out.length); grid.set(k, list);
    out.push({
      x, z, variant, heightM, yaw: rand() * Math.PI * 2, lean: rand() * 0.035, leanAzimuth: rand() * Math.PI * 2,
      stretch: 0.92 + rand() * 0.16, hue: (rand() - 0.5) * 0.06, light: 0.82 + rand() * 0.3,
    });
  };
  const heightFor = (variant: TreeVariantId) => SPECS[variant].heightM * (0.72 + rand() * 0.5);
  const gapFor = (heightM: number) => Math.max(3, heightM * 0.26);

  if (count <= 0) return out;
  add(REFERENCE_TREE.x, REFERENCE_TREE.z, 'oak', REFERENCE_TREE.heightM);
  // A few solitary trees standing in the meadow.
  const singles = Math.min(count - out.length, Math.max(2, Math.round(count * 0.012)));
  for (let attempt = 0, placed = 0; placed < singles && attempt < 400; attempt++) {
    const theta = rand() * Math.PI * 2, r = 42 + rand() * (meadowRadius(theta) - 70);
    const x = Math.cos(theta) * r, z = Math.sin(theta) * r;
    if (trackDistance(x, z) < 10 || Math.abs(z - ROAD_Z_M) < 12) continue;
    const variant = rand() < 0.75 ? (rand() < 0.5 ? 'oak' : 'ash') : 'pine';
    const heightM = heightFor(variant);
    if (!fits(x, z, 25)) continue;
    add(x, z, variant, heightM); placed++;
  }
  // Road-side rows, broken into stretches, beyond the meadow on both sides.
  const roadside = Math.min(count - out.length, Math.round(count * 0.07));
  for (let attempt = 0, placed = 0; placed < roadside && attempt < roadside * 40; attempt++) {
    const side = rand() < 0.5 ? -1 : 1, x = side * (200 + Math.pow(rand(), 1.4) * 3200);
    if (fbm(x / 110 + 7.7, side * 3.1, 63, 2) < 0.48) continue;
    const z = ROAD_Z_M + (rand() < 0.5 ? -1 : 1) * (ROAD_WIDTH_M / 2 + 8 + rand() * 7);
    const variant = pickVariant(x, z, rand), heightM = heightFor(variant);
    if (!fits(x, z, gapFor(heightM) * 1.6)) continue;
    add(x, z, variant, heightM); placed++;
  }
  // Forest: rejection sampling against the shared forest density. Most trees form the tree line just
  // past the meadow (what the pad camera sees); the rest sprinkle the wider stands, which the ground
  // shader paints as canopy from the air.
  const treeLine = out.length + Math.round((count - out.length) * 0.7);
  for (let attempt = 0; out.length < treeLine && attempt < count * 400; attempt++) {
    const theta = rand() * Math.PI * 2, r = meadowRadius(theta) + 14 + Math.pow(rand(), 1.4) * 82;
    const x = Math.cos(theta) * r, z = Math.sin(theta) * r;
    const density = forestDensity(x, z);
    if (density <= 0 || rand() > density) continue;
    const variant = pickVariant(x, z, rand), heightM = heightFor(variant);
    if (!fits(x, z, gapFor(heightM))) continue;
    add(x, z, variant, heightM);
  }
  for (let attempt = 0; out.length < count && attempt < count * 600; attempt++) {
    const theta = rand() * Math.PI * 2, r = 95 + Math.pow(rand(), 1.6) * 3600;
    const x = Math.cos(theta) * r, z = Math.sin(theta) * r;
    const density = forestDensity(x, z);
    if (density <= 0 || rand() > Math.pow(density, 1.3)) continue;
    const variant = pickVariant(x, z, rand), heightM = heightFor(variant);
    if (!fits(x, z, gapFor(heightM))) continue;
    add(x, z, variant, heightM);
  }
  return out;
}

export interface Trees {
  readonly group: THREE.Group;
  readonly barkMaterials: Readonly<Record<BarkKind, THREE.MeshStandardMaterial>>;
  readonly leafMaterials: Readonly<Record<TreeVariantId, THREE.MeshStandardMaterial>>;
  /** Trees within 150 m of the pad (for the path-traced photo). */
  readonly nearMeshes: readonly THREE.InstancedMesh[];
  readonly placements: readonly TreePlacement[];
  readonly variants: readonly TreeVariantGeometry[];
  /** Far from the pad, the near bands swap to the cheapest detail level. */
  setDistant(distant: boolean): void;
}

function windShader(material: THREE.MeshStandardMaterial, windTime: { value: number }, leaves: boolean) {
  material.onBeforeCompile = shader => {
    shader.uniforms.uWindTime = windTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uWindTime;')
      .replace('#include <begin_vertex>', /* glsl */`#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 tRoot = instanceMatrix[3].xyz;
          vec3 tWind = ( vec4( 0.9285, 0.0, 0.3714, 0.0 ) * instanceMatrix ).xyz;
        #else
          vec3 tRoot = vec3( 0.0 );
          vec3 tWind = vec3( 0.9285, 0.0, 0.3714 );
        #endif
        float tHeight = max( position.y, 0.0 );
        float tPhase = dot( tRoot.xz, vec2( 0.021, 0.013 ) );
        float tSway = sin( uWindTime * 0.8 + tPhase ) * 0.6 + sin( uWindTime * 1.9 + tPhase * 1.7 ) * 0.3 + 0.25;
        transformed += normalize( tWind ) * tSway * 0.0006 * tHeight * tHeight;
        ${leaves ? 'transformed += vec3( 0.6, 0.35, 0.5 ) * sin( uWindTime * 4.7 + dot( position, vec3( 1.9, 2.7, 1.3 ) ) + tPhase * 7.0 ) * 0.03 * smoothstep( 1.5, 5.0, tHeight );' : ''}
      `);
    if (leaves) {
      // EZ-Tree's rounded canopy normals must not flip on back faces.
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>',
        THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''));
    }
  };
  material.customProgramCacheKey = () => leaves ? 'environment-tree-leaves' : 'environment-tree-bark';
}

export function buildTrees(count: number, levelCount: number, msaa: boolean, sample: (x: number, z: number) => number, windTime: { value: number }): Trees {
  const group = new THREE.Group(); group.name = 'eight-metre-reference-trees';
  const placements = placeTrees(count);
  const levels = Math.max(1, Math.min(3, levelCount));
  const variants = TREE_VARIANTS.map(id => buildVariant(id, levels));
  const barkMaterials = {
    conifer: new THREE.MeshStandardMaterial({ name: 'environment-bark-conifer', color: '#6f6255', roughness: 0.95, metalness: 0 }),
    broadleaf: new THREE.MeshStandardMaterial({ name: 'environment-bark-broadleaf', color: '#7d776d', roughness: 0.92, metalness: 0 }),
  };
  windShader(barkMaterials.conifer, windTime, false); windShader(barkMaterials.broadleaf, windTime, false);
  const leafMaterial = (id: TreeVariantId) => {
    const spec = SPECS[id];
    const material = new THREE.MeshStandardMaterial({
      name: `environment-leaves-${id}`, color: spec.leafTint, roughness: 0.78, metalness: 0, side: THREE.DoubleSide,
      alphaTest: spec.alphaTest, alphaToCoverage: msaa,
    });
    windShader(material, windTime, true);
    return material;
  };
  const leafMaterials = { pine: leafMaterial('pine'), oak: leafMaterial('oak'), ash: leafMaterial('ash'), aspen: leafMaterial('aspen') };

  const nearMeshes: THREE.InstancedMesh[] = [], swappable: THREE.InstancedMesh[] = [], distant: THREE.InstancedMesh[] = [];
  const matrix = new THREE.Matrix4(), position = new THREE.Vector3(), quaternion = new THREE.Quaternion(), scale = new THREE.Vector3();
  const euler = new THREE.Euler(), leafColour = new THREE.Color(), barkColour = new THREE.Color();
  for (const variant of variants) {
    const spec = SPECS[variant.id];
    const mine = placements.filter(p => p.variant === variant.id);
    const bands: TreePlacement[][] = Array.from({ length: BAND_COUNT }, () => []);
    for (const placement of mine) bands[bandOf(Math.hypot(placement.x, placement.z))]!.push(placement);
    const make = (list: readonly TreePlacement[], level: TreeLevel, name: string) => {
      const bark = new THREE.InstancedMesh(level.bark, barkMaterials[spec.bark], list.length);
      const leaves = new THREE.InstancedMesh(level.leaves, leafMaterials[variant.id], list.length);
      bark.name = `${name}-bark`; leaves.name = `${name}-leaves`;
      list.forEach((p, i) => {
        const s = p.heightM / variant.heightM;
        position.set(p.x, sample(p.x, p.z), p.z);
        euler.set(Math.cos(p.leanAzimuth) * p.lean, p.yaw, Math.sin(p.leanAzimuth) * p.lean, 'YXZ');
        quaternion.setFromEuler(euler);
        scale.set(s * p.stretch, s, s * (2 - p.stretch));
        matrix.compose(position, quaternion, scale);
        bark.setMatrixAt(i, matrix); leaves.setMatrixAt(i, matrix);
        leafColour.setRGB(p.light * (1 + p.hue), p.light, p.light * (1 - p.hue * 1.5));
        leaves.setColorAt(i, leafColour);
        barkColour.setScalar(0.85 + (p.light - 0.82) * 0.6); bark.setColorAt(i, barkColour);
      });
      for (const mesh of [bark, leaves]) { mesh.computeBoundingBox(); mesh.computeBoundingSphere(); mesh.receiveShadow = true; }
      group.add(bark, leaves);
      return [bark, leaves] as const;
    };
    for (let band = 0; band < BAND_COUNT; band++) {
      const list = bands[band]!;
      if (list.length === 0) continue;
      const pair = make(list, variant.levels[bandLevel(band, levels)]!, `tree-${variant.id}-band${band}`);
      for (const mesh of pair) mesh.castShadow = band < 3;
      if (band <= 1) nearMeshes.push(...pair);
      if (band <= 2 && levels > 1) swappable.push(...pair);
    }
    const near = bands.slice(0, 3).flat();
    if (levels > 1 && near.length > 0) {
      const pair = make(near, variant.levels[variant.levels.length - 1]!, `tree-${variant.id}-distant`);
      for (const mesh of pair) { mesh.visible = false; mesh.castShadow = true; }
      distant.push(...pair);
    }
  }
  let isDistant = false;
  return {
    group, barkMaterials, leafMaterials, nearMeshes, placements, variants,
    setDistant(value: boolean) {
      if (value === isDistant) return;
      isDistant = value;
      for (const mesh of swappable) mesh.visible = !value;
      for (const mesh of distant) mesh.visible = value;
    },
  };
}

/** Smooth 0..1 used by the environment to hide trees that would be sub-pixel. */
export const treeFade = (cameraDistanceM: number) => 1 - smoothstep(9000, 14000, cameraDistanceM);
