/**
 * Ground cover near the pad: the bare-dirt launch clearing with a ragged soft edge, the dirt track to
 * the road, the asphalt access road with gravel shoulders (all terrain-following decals with vertex
 * alpha), and instanced grass clumps that sway in the wind.
 */
import * as THREE from 'three';
import { clearingRadius, NEAR_HALF_M, ROAD_HALF_LENGTH_M, ROAD_WIDTH_M, ROAD_Z_M, TRACK_WIDTH_M, trackDistance } from './site.js';
import { seededRandom, smoothstep } from './noise.js';

export const DIRT_TILE_M = 2.4;
/** Asphalt UVs run along the road (u across, v along x), so the texture's cracks run lengthwise. */
export const ASPHALT_TILE_M = 4.8;

type Sampler = (x: number, z: number) => number;

class RibbonBuilder {
  readonly positions: number[] = [];
  readonly uvs: number[] = [];
  readonly colors: number[] = [];
  readonly index: number[] = [];
  constructor(private readonly alongX = false) {}
  vertex(x: number, y: number, z: number, tile: number, alpha: number, shade = 1) {
    this.positions.push(x, y, z); this.colors.push(shade, shade, shade, alpha);
    if (this.alongX) this.uvs.push(z / tile, x / tile); else this.uvs.push(x / tile, z / tile);
    return this.positions.length / 3 - 1;
  }
  geometry() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 4));
    geometry.setIndex(this.index);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
  }
}

function decalMaterial(name: string, color: string) {
  const material = new THREE.MeshStandardMaterial({
    name, color, roughness: 1, metalness: 0, vertexColors: true, transparent: true, depthWrite: false,
  });
  return material;
}

/**
 * Strip along x at z = centreZ from x0 to x1: `columns` are [offset across, alpha] pairs.
 * Edge columns get a ragged offset so the shoulder never reads as a ruled line.
 */
function strip(builder: RibbonBuilder, sample: Sampler, x0: number, x1: number, centreZ: number, columns: readonly (readonly [number, number])[],
  lift: number, tile: number, seed: number, endFade: (x: number) => number) {
  const rand = seededRandom(seed);
  const xs: number[] = [];
  for (let x = x0; x < x1; ) { xs.push(x); x += Math.min(40, 3 + Math.abs(x) * 0.02); }
  xs.push(x1);
  const first = builder.positions.length / 3;
  for (const x of xs) {
    const jitter = (rand() - 0.5) * 0.35;
    const fade = endFade(x);
    for (const [offset, alpha] of columns) {
      const z = centreZ + offset + (Math.abs(offset) > 1 ? jitter * Math.sign(offset) : 0);
      builder.vertex(x, sample(x, z) + lift, z, tile, alpha * fade);
    }
  }
  const width = columns.length;
  for (let row = 0; row < xs.length - 1; row++) for (let col = 0; col < width - 1; col++) {
    const a = first + row * width + col, b = a + 1, c = a + width, d = c + 1;
    builder.index.push(a, b, c, b, d, c);
  }
}

export interface GroundCover {
  readonly group: THREE.Group;
  readonly dirtMaterial: THREE.MeshStandardMaterial;
  readonly asphaltMaterial: THREE.MeshStandardMaterial;
  readonly clearing: THREE.Mesh;
  readonly track: THREE.Mesh;
  readonly roadNear: THREE.Group;
}

export function buildGroundCover(sample: Sampler): GroundCover {
  const group = new THREE.Group(); group.name = 'ground-cover';
  const dirtMaterial = decalMaterial('environment-dirt', '#7a644c');
  const asphaltMaterial = decalMaterial('environment-asphalt', '#55524d');

  // Launch clearing: rings out to a ragged radius; the outer two rings fade the dirt into the grass.
  const clearingBuilder = new RibbonBuilder();
  const segments = 96, rings = [0, 0.3, 0.55, 0.75, 0.88, 1.0, 1.16];
  const alphas = [1, 1, 1, 1, 0.85, 0.45, 0];
  const rand = seededRandom(517);
  const wobble = Array.from({ length: segments }, () => (rand() - 0.5) * 0.12);
  clearingBuilder.vertex(0, sample(0, 0) + 0.03, 0, DIRT_TILE_M, 1, 0.82);
  for (let ring = 1; ring < rings.length; ring++) for (let s = 0; s < segments; s++) {
    const theta = (s / segments) * Math.PI * 2;
    const r = clearingRadius(theta) * rings[ring]! * (1 + (ring >= 4 ? wobble[s]! : 0));
    const x = Math.cos(theta) * r, z = Math.sin(theta) * r;
    // Slightly darker, compacted soil in the middle where the blast and boots go.
    clearingBuilder.vertex(x, sample(x, z) + 0.03, z, DIRT_TILE_M, alphas[ring]!, 0.82 + 0.18 * smoothstep(0, 0.75, rings[ring]!));
  }
  for (let s = 0; s < segments; s++) clearingBuilder.index.push(0, 1 + ((s + 1) % segments), 1 + s);
  for (let ring = 1; ring < rings.length - 1; ring++) for (let s = 0; s < segments; s++) {
    const a = 1 + (ring - 1) * segments + s, b = 1 + (ring - 1) * segments + ((s + 1) % segments);
    const c = a + segments, d = b + segments;
    clearingBuilder.index.push(a, b, c, b, d, c);
  }
  const clearing = new THREE.Mesh(clearingBuilder.geometry(), dirtMaterial);
  clearing.name = 'dirt-launch-clearing'; clearing.renderOrder = -3;

  // Dirt track from the clearing's edge to the road (runs along -z).
  const trackBuilder = new RibbonBuilder();
  const trackColumns = [[-TRACK_WIDTH_M * 0.9, 0], [-TRACK_WIDTH_M * 0.4, 0.9], [TRACK_WIDTH_M * 0.4, 0.9], [TRACK_WIDTH_M * 0.9, 0]] as const;
  const zs: number[] = [];
  for (let z = -3.5; z > ROAD_Z_M; z -= 1.5) zs.push(z);
  zs.push(ROAD_Z_M);
  const trackRand = seededRandom(733);
  zs.forEach((z, row) => {
    const sway = Math.sin(z * 0.21) * 0.25, jitter = (trackRand() - 0.5) * 0.3;
    const start = smoothstep(-3.5, -6, z);
    for (const [offset, alpha] of trackColumns) {
      const x = sway + offset + (alpha === 0 ? jitter * Math.sign(offset) : 0);
      trackBuilder.vertex(x, sample(x, z) + 0.035, z, DIRT_TILE_M, alpha * (0.35 + 0.65 * start));
    }
    if (row > 0) for (let col = 0; col < 3; col++) {
      const a = (row - 1) * 4 + col, b = a + 1, c = a + 4, d = c + 1;
      trackBuilder.index.push(a, b, c, b, d, c);
    }
  });
  const track = new THREE.Mesh(trackBuilder.geometry(), dirtMaterial);
  track.name = 'dirt-track'; track.renderOrder = -3;

  // Road: gravel shoulders (dirt) under an asphalt strip, each split into a near segment and the rest.
  const endFade = (x: number) => 1 - smoothstep(ROAD_HALF_LENGTH_M - 1500, ROAD_HALF_LENGTH_M, Math.abs(x));
  const half = ROAD_WIDTH_M / 2;
  const shoulderColumns = [[-half - 1.5, 0], [-half - 0.5, 0.8], [half + 0.5, 0.8], [half + 1.5, 0]] as const;
  const asphaltColumns = [[-half - 0.15, 0], [-half + 0.2, 1], [half - 0.2, 1], [half + 0.15, 0]] as const;
  const roadNear = new THREE.Group(); roadNear.name = 'access-road-near';
  const roadFar = new THREE.Group(); roadFar.name = 'access-road-far';
  const segmentsX = [[-ROAD_HALF_LENGTH_M, -NEAR_HALF_M, roadFar], [-NEAR_HALF_M, NEAR_HALF_M, roadNear], [NEAR_HALF_M, ROAD_HALF_LENGTH_M, roadFar]] as const;
  const shoulderFar = new RibbonBuilder(), asphaltFar = new RibbonBuilder(true);
  segmentsX.forEach(([x0, x1, target], index) => {
    const near = target === roadNear;
    const shoulder = near ? new RibbonBuilder() : shoulderFar, asphalt = near ? new RibbonBuilder(true) : asphaltFar;
    strip(shoulder, sample, x0, x1, ROAD_Z_M, shoulderColumns, 0.045, DIRT_TILE_M, 101 + index, endFade);
    strip(asphalt, sample, x0, x1, ROAD_Z_M, asphaltColumns, 0.06, ASPHALT_TILE_M, 201 + index, endFade);
    if (near) {
      const shoulderMesh = new THREE.Mesh(shoulder.geometry(), dirtMaterial); shoulderMesh.name = 'road-shoulder-near'; shoulderMesh.renderOrder = -2;
      const asphaltMesh = new THREE.Mesh(asphalt.geometry(), asphaltMaterial); asphaltMesh.name = 'road-asphalt-near'; asphaltMesh.renderOrder = -1;
      roadNear.add(shoulderMesh, asphaltMesh);
    }
  });
  const shoulderFarMesh = new THREE.Mesh(shoulderFar.geometry(), dirtMaterial); shoulderFarMesh.name = 'road-shoulder-far'; shoulderFarMesh.renderOrder = -2;
  const asphaltFarMesh = new THREE.Mesh(asphaltFar.geometry(), asphaltMaterial); asphaltFarMesh.name = 'road-asphalt-far'; asphaltFarMesh.renderOrder = -1;
  roadFar.add(shoulderFarMesh, asphaltFarMesh);

  group.add(clearing, track, roadNear, roadFar);
  group.traverse(node => { if (node instanceof THREE.Mesh) { node.receiveShadow = true; node.castShadow = false; } });
  return { group, dirtMaterial, asphaltMaterial, clearing, track, roadNear };
}

/** One clump of seven curved, tapering blades, 1 unit tall at most; aBend is the height fraction (wind weight). */
function grassClumpGeometry() {
  const positions: number[] = [], normals: number[] = [], colors: number[] = [], bends: number[] = [], index: number[] = [];
  const rand = seededRandom(4242);
  const base = new THREE.Color().setRGB(0.13, 0.17, 0.05, THREE.SRGBColorSpace);
  const tip = new THREE.Color().setRGB(0.45, 0.5, 0.19, THREE.SRGBColorSpace);
  const colour = new THREE.Color(), up = new THREE.Vector3(0, 1, 0), side = new THREE.Vector3(), face = new THREE.Vector3(), blended = new THREE.Vector3();
  const levels = [0, 0.5, 1];
  for (let blade = 0; blade < 7; blade++) {
    const yaw = rand() * Math.PI * 2, height = 0.55 + rand() * 0.45, width = 0.05 + rand() * 0.035, bend = 0.25 + rand() * 0.45;
    const ox = (rand() - 0.5) * 0.55, oz = (rand() - 0.5) * 0.55;
    const forward = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
    side.set(-forward.z, 0, forward.x);
    face.copy(forward).multiplyScalar(-1);
    const first = positions.length / 3;
    levels.forEach((t, level) => {
      const y = t * height * (1 - 0.25 * bend * t), lean = bend * t * t * height;
      const cx = ox + forward.x * lean, cz = oz + forward.z * lean;
      const w = width * (1 - t * 0.9) * 0.5;
      // Normals mostly up so a field of blades shades like a lawn, not like cards.
      blended.copy(face).multiplyScalar(0.35).addScaledVector(up, 1).normalize();
      colour.copy(base).lerp(tip, Math.pow(t, 0.7));
      const verts = level === levels.length - 1 ? [0] : [-1, 1];
      for (const s of verts) {
        positions.push(cx + side.x * w * s, y, cz + side.z * w * s);
        normals.push(blended.x, blended.y, blended.z);
        colors.push(colour.r, colour.g, colour.b);
        bends.push(t);
      }
    });
    // Base and middle have two vertices each, the tip one: a quad and a tip triangle.
    index.push(first, first + 1, first + 2, first + 1, first + 3, first + 2, first + 2, first + 3, first + 4);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('aBend', new THREE.Float32BufferAttribute(bends, 1));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

export interface Grass {
  readonly mesh: THREE.InstancedMesh | null;
  readonly windTime: { value: number };
}

/** `count` grass clumps between the clearing's edge and ~24 m, denser near the pad. */
export function buildGrass(count: number, sample: Sampler, windTime: { value: number }): Grass {
  if (count <= 0) return { mesh: null, windTime };
  const material = new THREE.MeshStandardMaterial({ name: 'environment-grass', vertexColors: true, roughness: 0.82, metalness: 0, side: THREE.DoubleSide });
  material.onBeforeCompile = shader => {
    shader.uniforms.uWindTime = windTime;
    // Blades keep their up-leaning normals on both sides, so back faces don't go black.
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>',
      THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''));
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aBend;\nuniform float uWindTime;')
      .replace('#include <begin_vertex>', /* glsl */`#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec2 gRoot = instanceMatrix[3].xz;
          vec3 gWind = ( vec4( 0.9285, 0.0, 0.3714, 0.0 ) * instanceMatrix ).xyz;
        #else
          vec2 gRoot = vec2( 0.0 );
          vec3 gWind = vec3( 0.9285, 0.0, 0.3714 );
        #endif
        float gGust = sin( uWindTime * 1.3 + dot( gRoot, vec2( 0.31, 0.17 ) ) ) * 0.6 + sin( uWindTime * 3.1 + dot( gRoot, vec2( 1.3, 0.9 ) ) ) * 0.25 + 0.35;
        transformed += normalize( gWind ) * gGust * 0.12 * aBend * aBend;
      `);
  };
  material.customProgramCacheKey = () => 'environment-grass';
  const mesh = new THREE.InstancedMesh(grassClumpGeometry(), material, count);
  mesh.name = 'pad-grass';
  const rand = seededRandom(9001), dummy = new THREE.Object3D(), colour = new THREE.Color();
  let placed = 0, attempts = 0;
  while (placed < count && attempts < count * 40) {
    attempts++;
    const theta = rand() * Math.PI * 2;
    const edge = clearingRadius(theta);
    const r = edge * 0.9 + Math.pow(rand(), 1.7) * 24;
    const x = Math.cos(theta) * r, z = Math.sin(theta) * r;
    // Sparse tufts in the clearing's fringe, full cover beyond it; none on the track or road.
    if (r < edge * 1.25 && rand() > smoothstep(edge * 0.9, edge * 1.25, r)) continue;
    if (trackDistance(x, z) < TRACK_WIDTH_M * 0.7 + rand() * 0.5) continue;
    if (Math.abs(z - ROAD_Z_M) < ROAD_WIDTH_M / 2 + 0.6) continue;
    // Shrink towards the outer edge so the grass fades into the ground texture instead of stopping.
    const fade = 1 - smoothstep(14, 26, r);
    dummy.position.set(x, sample(x, z) - 0.01, z);
    dummy.rotation.set(0, rand() * Math.PI * 2, 0);
    const height = (0.12 + rand() * 0.16) * (0.35 + 0.65 * fade);
    const spread = 0.9 + rand() * 0.6;
    dummy.scale.set(height * spread, height, height * spread);
    dummy.updateMatrix(); mesh.setMatrixAt(placed, dummy.matrix);
    const dry = rand();
    colour.setRGB(0.85 + dry * 0.35, 0.9 + dry * 0.12, 0.85 - dry * 0.2); mesh.setColorAt(placed, colour);
    placed++;
  }
  mesh.count = placed;
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return { mesh, windTime };
}
