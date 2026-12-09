/**
 * The 24 km ground: a tensor-product grid (fine near the pad, coarse at the edges) following rolling
 * hills, gentle near-field undulation and the Earth's curvature, settling onto the globe at its edge.
 * One PBR material with two-scale texture blending, macro colour variation and a distance fade into
 * the Blue Marble colour hides the tiling from the pad to orbit.
 */
import * as THREE from 'three';
import type { Quality } from '../contracts.js';
import { EARTH_DROP_M, EARTH_RADIUS_M, EDGE_LIFT_M, GROUND_HALF_M, NEAR_HALF_M, ROAD_Z_M, alongRoad, dryness, forestDensity } from './site.js';
import { EQUIRECT_GLSL } from './earth-frame.js';
import { fbm, smoothstep } from './noise.js';

/** Ground texture tile sizes (metres per texture repeat). */
export const GRASS_TILE_M = 4.6;
const GRASS_TILE_B_M = 21.3;

/** Terrain height (metres, surface-local) at (x, z); 0 at the pad. */
export function terrainHeight(x: number, z: number) {
  const distance = Math.hypot(x, z);
  const hills = smoothstep(350, 1750, distance) * (70 + 60 * Math.sin(x / 1100) * Math.cos(z / 1400) + 35 * Math.sin((x + z) / 700));
  const micro = smoothstep(30, 95, distance) * (1 - smoothstep(700, 1700, distance)) *
    (0.5 * Math.sin(x / 23 + 1.3) * Math.cos(z / 31 - 0.4) + 0.3 * Math.sin((x - 0.6 * z) / 13.5 + 0.2) + 0.35 * Math.cos((0.7 * x + z) / 47));
  // The road runs along a broad, flat valley floor.
  const flat = 1 - alongRoad(x) * (1 - smoothstep(16, 420, Math.abs(z - ROAD_Z_M)));
  const relief = (hills + micro * (0.3 + 0.7 * flat)) * flat;
  // Near the plane's edge the land settles onto the globe so the two meet without a step.
  const edge = smoothstep(6000, 11600, Math.max(Math.abs(x), Math.abs(z)));
  return relief * (1 - edge) + (EDGE_LIFT_M - EARTH_DROP_M) * edge - (distance * distance) / (2 * EARTH_RADIUS_M);
}

interface GridSpacing { readonly base: number; readonly growth: number; readonly max: number }
const SPACING: Readonly<Record<Quality, GridSpacing>> = {
  high: { base: 2.5, growth: 0.04, max: 420 },
  balanced: { base: 3, growth: 0.05, max: 480 },
  low: { base: 4, growth: 0.065, max: 560 },
};

function steps(from: number, to: number, spacing: GridSpacing): number[] {
  const raw = [from];
  let x = from;
  while (x < to - 1e-9) { x += Math.min(spacing.max, spacing.base + spacing.growth * x); raw.push(x); }
  const scale = (to - from) / (raw[raw.length - 1]! - from);
  return raw.map(value => from + (value - from) * scale);
}
/** Symmetric axis with grid lines exactly at 0, ±NEAR_HALF_M and ±GROUND_HALF_M. */
export function gridAxis(quality: Quality): Float64Array {
  const spacing = SPACING[quality];
  const positive = [...steps(0, NEAR_HALF_M, spacing), ...steps(NEAR_HALF_M, GROUND_HALF_M, spacing).slice(1)];
  const axis = new Float64Array(positive.length * 2 - 1);
  positive.forEach((value, i) => { axis[positive.length - 1 + i] = value; axis[positive.length - 1 - i] = -value; });
  return axis;
}

/** Index of the cell containing v (clamped) and the fraction across it. */
function locate(axis: Float64Array, v: number): [number, number] {
  const last = axis.length - 2;
  if (v <= axis[0]!) return [0, 0];
  if (v >= axis[last + 1]!) return [last, 1];
  let lo = 0, hi = last;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (axis[mid]! <= v) lo = mid; else hi = mid - 1; }
  return [lo, (v - axis[lo]!) / (axis[lo + 1]! - axis[lo]!)];
}

export interface Terrain {
  readonly group: THREE.Group;
  readonly near: THREE.Mesh;
  readonly far: THREE.Mesh;
  readonly material: THREE.MeshStandardMaterial;
  readonly uniforms: GroundUniforms;
  /** Height of the rendered triangles at (x, z), surface-local. */
  sample(x: number, z: number): number;
  readonly triangles: number;
  dispose(): void;
}

export interface GroundUniforms {
  readonly uMacro: { value: THREE.Texture };
  readonly uDetail: { value: THREE.Texture };
  readonly uEarthMap: { value: THREE.Texture };
  readonly uEarthFrame: { value: THREE.Matrix3 };
}

export function buildTerrain(quality: Quality, earthFrameMatrix: THREE.Matrix3, earthPlaceholder: THREE.Texture): Terrain {
  const axis = gridAxis(quality);
  const n = axis.length, cells = n - 1;
  const heights = new Float64Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) heights[j * n + i] = terrainHeight(axis[i]!, axis[j]!);

  // Shared vertex data: positions, analytic grid normals (identical along the near/far seam) and UVs.
  const positions = new Float32Array(n * n * 3), normals = new Float32Array(n * n * 3), uvs = new Float32Array(n * n * 2);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i, x = axis[i]!, z = axis[j]!;
    positions[k * 3] = x; positions[k * 3 + 1] = heights[k]!; positions[k * 3 + 2] = z;
    const i0 = Math.max(0, i - 1), i1 = Math.min(cells, i + 1), j0 = Math.max(0, j - 1), j1 = Math.min(cells, j + 1);
    const dx = (heights[j * n + i1]! - heights[j * n + i0]!) / (axis[i1]! - axis[i0]!);
    const dz = (heights[j1 * n + i]! - heights[j0 * n + i]!) / (axis[j1]! - axis[j0]!);
    const length = Math.hypot(dx, 1, dz);
    normals[k * 3] = -dx / length; normals[k * 3 + 1] = 1 / length; normals[k * 3 + 2] = -dz / length;
    uvs[k * 2] = x / GRASS_TILE_M; uvs[k * 2 + 1] = z / GRASS_TILE_M;
  }
  const nearStart = axis.indexOf(-NEAR_HALF_M), nearEnd = axis.indexOf(NEAR_HALF_M);
  const inNear = (i: number, j: number) => i >= nearStart && i < nearEnd && j >= nearStart && j < nearEnd;

  // Far mesh: every cell except the near block. Same triangulation as THREE.PlaneGeometry.
  const farIndex: number[] = [];
  for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
    if (inNear(i, j)) continue;
    const a = j * n + i, b = a + n, c = b + 1, d = a + 1;
    farIndex.push(a, b, d, b, c, d);
  }
  const farGeometry = new THREE.BufferGeometry();
  farGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  farGeometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  farGeometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  farGeometry.setIndex(new THREE.Uint32BufferAttribute(farIndex, 1));
  farGeometry.computeBoundingSphere();

  // Near patch: its own small vertex buffer (for the path tracer), bit-identical along the seam.
  const m = nearEnd - nearStart + 1;
  const nearPositions = new Float32Array(m * m * 3), nearNormals = new Float32Array(m * m * 3), nearUvs = new Float32Array(m * m * 2);
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
    const source = (j + nearStart) * n + (i + nearStart), target = j * m + i;
    nearPositions.set(positions.subarray(source * 3, source * 3 + 3), target * 3);
    nearNormals.set(normals.subarray(source * 3, source * 3 + 3), target * 3);
    nearUvs.set(uvs.subarray(source * 2, source * 2 + 2), target * 2);
  }
  const nearIndex: number[] = [];
  for (let j = 0; j < m - 1; j++) for (let i = 0; i < m - 1; i++) {
    const a = j * m + i, b = a + m, c = b + 1, d = a + 1;
    nearIndex.push(a, b, d, b, c, d);
  }
  const nearGeometry = new THREE.BufferGeometry();
  nearGeometry.setAttribute('position', new THREE.BufferAttribute(nearPositions, 3));
  nearGeometry.setAttribute('normal', new THREE.BufferAttribute(nearNormals, 3));
  nearGeometry.setAttribute('uv', new THREE.BufferAttribute(nearUvs, 2));
  nearGeometry.setIndex(m * m > 65535 ? new THREE.Uint32BufferAttribute(nearIndex, 1) : new THREE.Uint16BufferAttribute(nearIndex, 1));
  nearGeometry.computeBoundingSphere();

  const macro = macroTexture(), detail = detailTexture();
  const uniforms: GroundUniforms = {
    uMacro: { value: macro }, uDetail: { value: detail }, uEarthMap: { value: earthPlaceholder }, uEarthFrame: { value: earthFrameMatrix },
  };
  const material = createGroundMaterial(uniforms);
  const far = new THREE.Mesh(farGeometry, material); far.name = 'grassland-far';
  const near = new THREE.Mesh(nearGeometry, material); near.name = 'grassland-near';
  for (const mesh of [far, near]) { mesh.receiveShadow = true; mesh.castShadow = false; }
  const group = new THREE.Group(); group.name = 'grassland'; group.add(far, near);

  const sample = (x: number, z: number) => {
    const [i, u] = locate(axis, x), [j, v] = locate(axis, z);
    const a = j * n + i, b = a + n, c = b + 1, d = a + 1;
    return u + v <= 1 ? heights[a]! * (1 - u - v) + heights[d]! * u + heights[b]! * v
      : heights[c]! * (u + v - 1) + heights[d]! * (1 - v) + heights[b]! * (1 - u);
  };
  return {
    group, near, far, material, uniforms, sample,
    triangles: (farIndex.length + nearIndex.length) / 3,
    dispose() { macro.dispose(); detail.dispose(); },
  };
}

/** 256² RGBA over the whole plane: R dryness, G forest density (same field the trees use), B broad brightness. */
function macroTexture() {
  const size = 256, data = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const x = ((i + 0.5) / size - 0.5) * 2 * GROUND_HALF_M, z = ((j + 0.5) / size - 0.5) * 2 * GROUND_HALF_M;
    const k = (j * size + i) * 4;
    data[k] = Math.round(dryness(x, z) * 255);
    data[k + 1] = Math.round(forestDensity(x, z) * 255);
    data[k + 2] = Math.round(fbm(x / 900 - 2.2, z / 900 + 6.1, 23, 4) * 255);
    data[k + 3] = 255;
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.magFilter = THREE.LinearFilter; texture.minFilter = THREE.LinearMipmapLinearFilter; texture.generateMipmaps = true;
  texture.colorSpace = THREE.NoColorSpace; texture.needsUpdate = true; texture.name = 'environment-ground-macro';
  return texture;
}

/** 128² tileable RGBA fractal noise for mid-scale patchiness. */
function detailTexture() {
  const size = 128, period = 8, data = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const x = (i / size) * period, y = (j / size) * period, k = (j * size + i) * 4;
    data[k] = Math.round(fbm(x, y, 5, 4, period) * 255);
    data[k + 1] = Math.round(fbm(x, y, 6, 4, period) * 255);
    data[k + 2] = Math.round(fbm(x, y, 7, 3, period) * 255);
    data[k + 3] = 255;
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter; texture.minFilter = THREE.LinearMipmapLinearFilter; texture.generateMipmaps = true;
  texture.colorSpace = THREE.NoColorSpace; texture.needsUpdate = true; texture.name = 'environment-ground-detail';
  return texture;
}

/** Placeholder look before the grass maps arrive (and in Node tests): the grass texture's mean colour. */
export const GROUND_PLACEHOLDER = '#6d6c3c';

function createGroundMaterial(uniforms: GroundUniforms) {
  const material = new THREE.MeshStandardMaterial({ name: 'environment-ground', color: GROUND_PLACEHOLDER, roughness: 1, metalness: 0 });
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vGroundP;\nvarying vec3 vGroundN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGroundP = position.xz;\nvGroundN = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GROUND_PARS}`)
      .replace('#include <map_fragment>', GROUND_MAP)
      .replace('#include <roughnessmap_fragment>', GROUND_ROUGHNESS)
      .replace('#include <metalnessmap_fragment>', GROUND_METALNESS)
      .replace('#include <normal_fragment_maps>', GROUND_NORMAL)
      .replace('#include <aomap_fragment>', THREE.ShaderChunk.aomap_fragment.replace('texture2D( aoMap, vAoMapUv ).r', 'mix( gArm.r, 1.0, gEdge )'));
  };
  material.customProgramCacheKey = () => 'environment-ground';
  return material;
}

const GROUND_PARS = /* glsl */`
uniform sampler2D uMacro;
uniform sampler2D uDetail;
uniform sampler2D uEarthMap;
uniform mat3 uEarthFrame;
varying vec2 vGroundP;
varying vec3 vGroundN;
${EQUIRECT_GLSL}
vec2 groundRotate( vec2 p ) { return vec2( 0.8 * p.x - 0.6 * p.y, 0.6 * p.x + 0.8 * p.y ); }
vec2 groundUnrotate( vec2 p ) { return vec2( 0.8 * p.x + 0.6 * p.y, - 0.6 * p.x + 0.8 * p.y ); }
// A second, 120°-rotated and offset copy of the small tile; a noise mask switches between the two.
vec2 groundRotate120( vec2 p ) { return vec2( - 0.5 * p.x - 0.8660254 * p.y, 0.8660254 * p.x - 0.5 * p.y ); }
vec2 groundUnrotate120( vec2 p ) { return vec2( - 0.5 * p.x + 0.8660254 * p.y, - 0.8660254 * p.x - 0.5 * p.y ); }
vec4 groundTileA( sampler2D tex, vec2 uv1, vec2 uv2, float mask ) { return mix( texture2D( tex, uv1 ), texture2D( tex, uv2 ), mask ); }
vec3 groundEarthColour( vec2 p ) {
  vec3 n = normalize( vec3( p.x / ${EARTH_RADIUS_M.toFixed(1)}, 1.0, p.y / ${EARTH_RADIUS_M.toFixed(1)} ) );
  return texture2D( uEarthMap, envEquirectUv( uEarthFrame * n ) ).rgb;
}`;

const GROUND_MAP = /* glsl */`
float gCam = length( vViewPosition );
float gPad = length( vGroundP );
vec2 gUvA = vGroundP / ${GRASS_TILE_M.toFixed(2)};
vec2 gUvA2 = groundRotate120( vGroundP ) / ${GRASS_TILE_M.toFixed(2)} + vec2( 0.37, 0.61 );
vec2 gUvB = groundRotate( vGroundP ) / ${GRASS_TILE_B_M.toFixed(2)};
float gMaskA = smoothstep( 0.4, 0.6, texture2D( uDetail, vGroundP / 41.0 + 0.13 ).b );
// Past a few hundred metres any repeat shows as a grid: every map fades to its own mean (smallest mip)
// and the non-repeating macro fields carry the variation.
float gFar = smoothstep( 60.0, 480.0, gCam ) * 0.92;
// Near the camera mix both scales (breaks the repeat); further out only the large scale.
float gWB = mix( 0.42, 1.0, smoothstep( 18.0, 240.0, gCam ) );
vec4 gMacro = texture2D( uMacro, vGroundP / ${(2 * GROUND_HALF_M).toFixed(1)} + 0.5 );
vec4 gDetail = texture2D( uDetail, vGroundP / 310.0 );
vec4 gDetail2 = texture2D( uDetail, groundRotate( vGroundP ) / 61.0 + 0.37 );
vec3 gAlbedo = diffuse;
#ifdef USE_MAP
  vec3 gTex = mix( groundTileA( map, gUvA, gUvA2, gMaskA ).rgb, texture2D( map, gUvB ).rgb, gWB );
  gAlbedo *= mix( gTex, textureLod( map, vec2( 0.5 ), 16.0 ).rgb, gFar );
#endif
float gDry = clamp( gMacro.r * 0.7 + gDetail.r * 0.6 - 0.3, 0.0, 1.0 );
gAlbedo *= mix( vec3( 0.8, 1.0, 0.7 ), vec3( 1.1, 1.03, 0.82 ), smoothstep( 0.25, 0.75, gDry ) );
gAlbedo *= 0.84 + 0.32 * gDetail2.g * ( 0.6 + 0.8 * gMacro.b );
gAlbedo *= mix( 1.0, 0.78 + 0.44 * gDetail.g, smoothstep( 120.0, 900.0, gCam ) );
// Forest floor under the trees; from altitude the same field reads as canopy.
// Stand edges are sharpened and broken up with noise; the canopy is mottled like tree crowns.
float gStand = smoothstep( 0.22, 0.62, gMacro.g + ( gDetail2.b - 0.5 ) * 0.35 );
vec3 gCanopy = vec3( 0.048, 0.082, 0.02 ) * ( 0.62 + 0.76 * gDetail2.r ) * mix( vec3( 1.0 ), vec3( 1.15, 1.05, 0.8 ), gDetail.b );
gAlbedo = mix( gAlbedo, gCanopy, gStand * mix( 0.35, 0.85, smoothstep( 300.0, 2500.0, gCam ) ) );
// Fade into the Blue Marble colour so the plane meets the globe invisibly.
float gEdge = pow( smoothstep( 1200.0, 11200.0, gPad ), 0.8 );
diffuseColor.rgb = mix( gAlbedo, groundEarthColour( vGroundP ), gEdge );
`;

const GROUND_ROUGHNESS = /* glsl */`
float roughnessFactor = roughness;
vec4 gArm = vec4( 1.0, 1.0, 0.0, 1.0 );
#ifdef USE_ROUGHNESSMAP
  gArm = mix( groundTileA( roughnessMap, gUvA, gUvA2, gMaskA ), texture2D( roughnessMap, gUvB ), gWB );
  gArm = mix( gArm, textureLod( roughnessMap, vec2( 0.5 ), 16.0 ), gFar );
  roughnessFactor *= gArm.g;
#endif
roughnessFactor = mix( roughnessFactor, 0.95, gEdge );
`;

const GROUND_METALNESS = /* glsl */`
float metalnessFactor = metalness;
#ifdef USE_METALNESSMAP
  metalnessFactor *= gArm.b;
#endif
metalnessFactor *= 1.0 - gEdge;
`;

const GROUND_NORMAL = /* glsl */`
#ifdef USE_NORMALMAP_TANGENTSPACE
  vec2 gSlopeA = mix( texture2D( normalMap, gUvA ).xy * 2.0 - 1.0, groundUnrotate120( texture2D( normalMap, gUvA2 ).xy * 2.0 - 1.0 ), gMaskA );
  vec2 gSlopeB = groundUnrotate( texture2D( normalMap, gUvB ).xy * 2.0 - 1.0 );
  vec2 gSlope = mix( gSlopeA, gSlopeB, gWB ) * normalScale * ( 1.0 - smoothstep( 40.0, 360.0, gCam ) );
  vec3 gN = normalize( vGroundN );
  vec3 gT = normalize( vec3( 1.0, 0.0, 0.0 ) - gN * gN.x );
  vec3 gB = cross( gT, gN );
  normal = normalize( ( viewMatrix * vec4( normalize( gT * gSlope.x + gB * gSlope.y + gN ), 0.0 ) ).xyz );
#endif
`;
