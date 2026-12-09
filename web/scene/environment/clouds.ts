/**
 * Cumulus at the CLOUD_LAYERS heights: clusters of camera-facing puffs drawn from a procedural
 * fractal-noise atlas. Each puff is lit as a soft sphere by the scene's sun (directionalLights[0]),
 * with a two-tap self-shadow toward the sun, darker lower puffs (flat grey bases from below), bright
 * tops from above and a silver rim when back-lit. Puffs stay inside their layer's [base, base + depth]
 * slab and are depth-sorted per layer each frame (insertion sort, no allocation).
 */
import * as THREE from 'three';
import { CLOUD_LAYERS } from '../../scene-scale.js';
import { fbm, seededRandom, smoothstep } from './noise.js';

const CELL = 128, ATLAS = CELL * 2;

/** Four lumpy puff shapes in a 2×2 single-channel atlas; density is 0 outside each cell's circle. */
export function cloudAtlas() {
  const data = new Uint8Array(ATLAS * ATLAS);
  for (let cell = 0; cell < 4; cell++) {
    const rand = seededRandom(3301 + cell * 77);
    const lobes = Array.from({ length: 7 }, () => {
      const angle = rand() * Math.PI * 2, offset = Math.sqrt(rand()) * 0.2;
      return { x: Math.cos(angle) * offset, y: Math.sin(angle) * offset, r: 0.13 + rand() * 0.12 };
    });
    lobes.push({ x: 0, y: 0, r: 0.26 });
    const ox = (cell % 2) * CELL, oy = Math.floor(cell / 2) * CELL;
    for (let j = 0; j < CELL; j++) for (let i = 0; i < CELL; i++) {
      const px = (i + 0.5) / CELL - 0.5, py = (j + 0.5) / CELL - 0.5;
      let body = 0;
      for (const lobe of lobes) body = Math.max(body, 1 - Math.hypot(px - lobe.x, py - lobe.y) / lobe.r);
      const billows = fbm(px * 5 + cell * 3.7, py * 5 - cell * 1.3, 17 + cell, 5);
      const wisps = fbm(px * 14 + 9.1, py * 14 + cell, 29 + cell, 3);
      let density = smoothstep(-0.05, 0.55, body + (billows - 0.5) * 0.7 + (wisps - 0.5) * 0.25);
      density *= 0.72 + 0.28 * billows * 2 * smoothstep(0, 0.5, body);
      density *= 1 - smoothstep(0.4, 0.49, Math.hypot(px, py));
      data[(oy + j) * ATLAS + ox + i] = Math.round(Math.min(1, density) * 255);
    }
  }
  const texture = new THREE.DataTexture(data, ATLAS, ATLAS, THREE.RedFormat, THREE.UnsignedByteType);
  texture.magFilter = THREE.LinearFilter; texture.minFilter = THREE.LinearMipmapLinearFilter; texture.generateMipmaps = true;
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping; texture.colorSpace = THREE.NoColorSpace;
  texture.name = 'environment-cloud-atlas'; texture.needsUpdate = true;
  return texture;
}

const VERTEX = /* glsl */`
#include <common>
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
attribute vec4 aPuff;
attribute vec3 aOffset;
uniform vec3 uSunDir;
uniform float uFade;
varying vec2 vLocal;
varying vec2 vRot;
varying float vCell;
varying float vShade;
varying float vFade;
varying float vSide;
varying vec3 vSunView;
void main() {
  vec3 centre = ( modelMatrix * vec4( instanceMatrix[ 3 ].xyz, 1.0 ) ).xyz;
  vec2 size = vec2( length( instanceMatrix[ 0 ].xyz ), length( instanceMatrix[ 1 ].xyz ) );
  vec3 right = vec3( viewMatrix[ 0 ][ 0 ], viewMatrix[ 1 ][ 0 ], viewMatrix[ 2 ][ 0 ] );
  vec3 up = vec3( viewMatrix[ 0 ][ 1 ], viewMatrix[ 1 ][ 1 ], viewMatrix[ 2 ][ 1 ] );
  vec3 world = centre + right * position.x * size.x + up * position.y * size.y;
  vec3 toCamera = cameraPosition - centre;
  float distance = length( toCamera );
  toCamera /= max( distance, 1e-3 );
  // Fade puffs the camera is about to fly through instead of clipping them at the near plane.
  vFade = uFade * smoothstep( 0.3, 1.0, distance / max( size.x, size.y ) );
  vLocal = position.xy;
  vRot = vec2( cos( aPuff.y ), sin( aPuff.y ) );
  vCell = aPuff.x;
  vShade = aPuff.z;
  vSide = dot( aOffset, uSunDir );
  vSunView = vec3( dot( right, uSunDir ), dot( up, uSunDir ), dot( toCamera, uSunDir ) );
  vec4 mvPosition = viewMatrix * vec4( world, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
  #include <fog_vertex>
}`;

const FRAGMENT = /* glsl */`
#include <common>
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>
#include <lights_pars_begin>
uniform sampler2D uAtlas;
varying vec2 vLocal;
varying vec2 vRot;
varying float vCell;
varying float vShade;
varying float vFade;
varying float vSide;
varying vec3 vSunView;
float puffDensity( vec2 p ) {
  if ( dot( p, p ) > 0.24 ) return 0.0;
  vec2 cell = vec2( mod( vCell, 2.0 ), floor( vCell * 0.5 ) );
  return texture2D( uAtlas, ( cell + p + 0.5 ) * 0.5 ).r;
}
void main() {
  #include <logdepthbuf_fragment>
  vec2 p = vec2( vRot.x * vLocal.x - vRot.y * vLocal.y, vRot.y * vLocal.x + vRot.x * vLocal.y );
  float density = puffDensity( p );
  float alpha = density * vFade;
  if ( alpha < 0.003 ) discard;
  float z = sqrt( max( 0.0, 1.0 - 4.0 * dot( vLocal, vLocal ) ) );
  float ndl = ( vLocal.x * vSunView.x + vLocal.y * vSunView.y ) * 2.0 + z * vSunView.z;
  vec2 sunQuad = vSunView.xy;
  vec2 sunTex = vec2( vRot.x * sunQuad.x - vRot.y * sunQuad.y, vRot.y * sunQuad.x + vRot.x * sunQuad.y );
  float towardSun = puffDensity( p + sunTex * 0.09 );
  float selfShadow = 1.0 - 0.5 * clamp( towardSun * 1.25 - density * 0.3, 0.0, 1.0 );
  float light = clamp( 0.52 + 0.48 * ndl, 0.0, 1.0 ) * selfShadow * vShade * ( 1.0 + 0.18 * vSide );
  float silver = pow( max( 0.0, - vSunView.z ), 6.0 ) * ( 1.0 - density ) * 1.6;
  #if NUM_DIR_LIGHTS > 0
    vec3 sun = directionalLights[ 0 ].color;
  #else
    vec3 sun = vec3( 3.0 );
  #endif
  // Direct sun on the lit side plus cool skylight in the shadows (scaled with the sun so the balance
  // holds whatever intensity the lighting rig uses).
  float sunLuminance = dot( sun, vec3( 0.2126, 0.7152, 0.0722 ) );
  vec3 colour = sun * 0.5 * ( light + silver ) + vec3( 0.6, 0.67, 0.8 ) * sunLuminance * 0.2 * ( 0.6 + 0.4 * vShade );
  gl_FragColor = vec4( colour, alpha );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

interface LayerState {
  readonly mesh: THREE.InstancedMesh;
  readonly baseM: number;
  readonly count: number;
  readonly centres: Float32Array;
  readonly matrices: Float32Array;
  readonly puff: Float32Array;
  readonly offset: Float32Array;
  readonly order: Int32Array;
  readonly keys: Float32Array;
  /** Horizontal and vertical radius of each puff's visible body, metres. */
  readonly radii: Float32Array;
  readonly puffAttribute: THREE.InstancedBufferAttribute;
  readonly offsetAttribute: THREE.InstancedBufferAttribute;
}

export interface Clouds {
  readonly groups: readonly THREE.Group[];
  readonly material: THREE.ShaderMaterial;
  readonly atlas: THREE.DataTexture;
  /** Sorts and orients the puffs; returns how deep the camera is inside a cloud, 0 (clear) to 1. */
  update(camera: THREE.Camera, altitudeM: number, sunDirection: THREE.Vector3, cameraPadDistanceM: number): number;
  readonly puffCount: number;
}

export function buildClouds(puffsPerLayer: number): Clouds {
  const atlas = cloudAtlas();
  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.lights, THREE.UniformsLib.fog,
    { uAtlas: { value: null }, uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.5).normalize() }, uFade: { value: 1 } },
  ]);
  uniforms.uAtlas!.value = atlas;
  const material = new THREE.ShaderMaterial({
    name: 'environment-clouds', uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT,
    transparent: true, depthWrite: false, lights: true, fog: true, side: THREE.DoubleSide,
  });
  material.userData.photo = { color: '#f2f4f7', emissiveIntensity: 0, opacity: 0.85 };
  const groups: THREE.Group[] = [], layers: LayerState[] = [];
  const dummy = new THREE.Object3D();
  CLOUD_LAYERS.forEach((layer, layerIndex) => {
    const rand = seededRandom(6007 + layerIndex * 131);
    const count = Math.max(0, Math.floor(puffsPerLayer));
    const centres = new Float32Array(count * 3), matrices = new Float32Array(count * 16);
    const puff = new Float32Array(count * 4), offset = new Float32Array(count * 3), radii = new Float32Array(count * 2);
    const lower = layerIndex === 0, depth = layer.depthM;
    const clusterCentres: [number, number][] = [];
    let placed = 0;
    while (placed < count) {
      // The first cloud sits beside the flight column so climbing rockets pass through it.
      let cx: number, cz: number;
      if (clusterCentres.length === 0) { cx = lower ? 210 : -320; cz = lower ? -140 : 260; }
      else {
        let tries = 0;
        do {
          const angle = rand() * Math.PI * 2, r = (lower ? 700 : 1000) + Math.pow(rand(), 0.75) * (lower ? 12500 : 17000);
          cx = Math.cos(angle) * r; cz = Math.sin(angle) * r; tries++;
        } while (tries < 30 && clusterCentres.some(([x, z]) => Math.hypot(x - cx, z - cz) < (lower ? 1500 : 2300)));
      }
      clusterCentres.push([cx, cz]);
      const size = Math.min(count - placed, lower ? 10 + Math.floor(rand() * 7) : 7 + Math.floor(rand() * 6));
      const extent = lower ? 230 + rand() * 260 : 380 + rand() * 380, stretch = 0.65 + rand() * 0.7, heading = rand() * Math.PI;
      for (let k = 0; k < size; k++, placed++) {
        const angle = rand() * Math.PI * 2, radial = Math.pow(rand(), 0.8);
        const lx = Math.cos(angle) * radial * extent, lz = Math.sin(angle) * radial * extent * stretch;
        const x = cx + lx * Math.cos(heading) - lz * Math.sin(heading), z = cz + lx * Math.sin(heading) + lz * Math.cos(heading);
        const centrality = 1 - radial;
        // Central puffs tower, outer ones hug the flat base; every puff stays inside the slab.
        const h = depth * Math.min(0.72, 0.3 + 0.32 * centrality + 0.12 * rand());
        const sy = 2 * Math.min(h, depth - h) * (0.84 + 0.16 * rand());
        const sx = sy * (lower ? 1.3 + rand() * 0.8 : 1.6 + rand() * 1.0);
        dummy.position.set(x, h, z); dummy.rotation.set(0, 0, 0); dummy.scale.set(sx, sy, sx); dummy.updateMatrix();
        dummy.matrix.toArray(matrices, placed * 16);
        centres.set([x, h, z], placed * 3);
        radii[placed * 2] = sx * 0.45; radii[placed * 2 + 1] = sy * 0.45;
        puff.set([Math.floor(rand() * 4), rand() * Math.PI * 2, 0.6 + 0.4 * (h - sy / 2 + sy) / depth, 0], placed * 4);
        offset.set([(x - cx) / extent, (h - depth * 0.5) / depth, (z - cz) / extent], placed * 3);
      }
    }
    const geometry = new THREE.PlaneGeometry(1, 1);
    const puffAttribute = new THREE.InstancedBufferAttribute(new Float32Array(puff), 4);
    const offsetAttribute = new THREE.InstancedBufferAttribute(new Float32Array(offset), 3);
    geometry.setAttribute('aPuff', puffAttribute); geometry.setAttribute('aOffset', offsetAttribute);
    geometry.computeBoundingBox(); geometry.computeBoundingSphere();
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.instanceMatrix.array.set(matrices);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); puffAttribute.setUsage(THREE.DynamicDrawUsage); offsetAttribute.setUsage(THREE.DynamicDrawUsage);
    mesh.name = `cloud-puffs-${layer.baseM}m`; mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = false;
    const group = new THREE.Group(); group.name = `cloud-base-${layer.baseM}m`; group.position.y = layer.baseM; group.add(mesh);
    groups.push(group);
    const order = new Int32Array(count); order.forEach((_, i) => { order[i] = i; });
    layers.push({ mesh, baseM: layer.baseM, count, centres, matrices, puff, offset, order, keys: new Float32Array(count), radii, puffAttribute, offsetAttribute });
  });
  const sunUniform = uniforms.uSunDir!.value as THREE.Vector3;
  const fadeUniform = uniforms.uFade!;
  return {
    groups, material, atlas, puffCount: layers.reduce((sum, layer) => sum + layer.count, 0),
    update(camera, altitudeM, sunDirection, cameraPadDistanceM) {
      sunUniform.copy(sunDirection);
      fadeUniform.value = 1 - smoothstep(45000, 140000, cameraPadDistanceM);
      let inside = 0;
      for (const layer of layers) {
        const cx = camera.position.x, cy = camera.position.y - (layer.baseM - altitudeM), cz = camera.position.z;
        const { order, keys, centres, radii } = layer;
        for (let i = 0; i < layer.count; i++) {
          const dx = centres[i * 3]! - cx, dy = centres[i * 3 + 1]! - cy, dz = centres[i * 3 + 2]! - cz;
          keys[i] = dx * dx + dy * dy + dz * dz;
          const rx = radii[i * 2]!, ry = radii[i * 2 + 1]!;
          const q = (dx * dx + dz * dz) / (rx * rx) + (dy * dy) / (ry * ry);
          if (q < 1) inside = Math.max(inside, 1 - Math.sqrt(q));
        }
        // Far to near; frame-to-frame coherence keeps insertion sort close to linear.
        let changed = false;
        for (let i = 1; i < layer.count; i++) {
          const item = order[i]!, key = keys[item]!;
          let j = i - 1;
          while (j >= 0 && keys[order[j]!]! < key) { order[j + 1] = order[j]!; j--; changed = true; }
          order[j + 1] = item;
        }
        if (!changed) continue;
        const matrixArray = layer.mesh.instanceMatrix.array as Float32Array;
        const puffArray = layer.puffAttribute.array as Float32Array, offsetArray = layer.offsetAttribute.array as Float32Array;
        for (let slot = 0; slot < layer.count; slot++) {
          const source = order[slot]!;
          for (let k = 0; k < 16; k++) matrixArray[slot * 16 + k] = layer.matrices[source * 16 + k]!;
          for (let k = 0; k < 4; k++) puffArray[slot * 4 + k] = layer.puff[source * 4 + k]!;
          for (let k = 0; k < 3; k++) offsetArray[slot * 3 + k] = layer.offset[source * 3 + k]!;
        }
        layer.mesh.instanceMatrix.needsUpdate = true; layer.puffAttribute.needsUpdate = true; layer.offsetAttribute.needsUpdate = true;
      }
      return inside * fadeUniform.value;
    },
  };
}
