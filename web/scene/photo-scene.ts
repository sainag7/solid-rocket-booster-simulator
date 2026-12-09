/**
 * Builds the scene the path tracer sees from the modules' photoObjects(). Pure THREE (no DOM),
 * so it is unit-tested in Node. The path tracer only understands MeshStandard/MeshPhysical
 * materials on plain Meshes, so this:
 * - copies each object with its current world transform (the originals stay untouched),
 * - takes InstancedMesh instances nearest-first within a triangle budget (instance colours become a
 *   small palette of material copies) and bakes the kept instances of each geometry and material into
 *   one world-space mesh: thousands of separate meshes (grass blades, smoke puffs) make
 *   three-gpu-pathtracer 0.0.28 hand some triangles another mesh's material,
 * - keeps standard materials, swaps materials carrying `userData.photo` (PhotoStandIn) for an
 *   emissive MeshStandardMaterial stand-in, and drops anything else (sky shaders, sprites, lines),
 * - splits multi-material meshes into one mesh per geometry group: the tracer numbers materials by
 *   mesh, so a material array would shift every later mesh onto another mesh's material,
 * - strips lights (the photo is lit by the HDRI and emissive stand-ins only, so a module's exhaust
 *   light is not counted twice), and
 * - never takes a mesh whose world bounding sphere is larger than `maxObjectRadiusM` (the 6,371 km
 *   Earth sphere would wreck float precision in the BVH).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { PhotoStandIn } from './contracts.js';

export interface PhotoSceneOptions {
  /** Where the photo is focused (orbit target); instances are kept nearest-first from here. */
  readonly focus: THREE.Vector3;
  /** Meshes and instances wholly farther than this from the focus are skipped. */
  readonly radiusM: number;
  /** Stop adding instances past this many triangles (whole meshes always count). */
  readonly triangleBudget: number;
  /** Anything bigger than this (world bounding-sphere radius) is never copied. */
  readonly maxObjectRadiusM?: number;
}

export interface PhotoSceneStats {
  meshes: number;
  instancesExpanded: number;
  instancesSkipped: number;
  triangles: number;
  skippedMaterials: number;
  standIns: number;
}

export interface PhotoScene {
  readonly scene: THREE.Scene;
  readonly stats: PhotoSceneStats;
  /**
   * Disposes only what the builder created (stand-in and palette materials, baked instance geometry);
   * shared geometry stays with its module, and RGBA colour views (withRgbaColors) never reach the GPU.
   */
  dispose(): void;
}

const EARTH_SAFE_RADIUS_M = 1e6;
const _sphere = new THREE.Sphere();
const _instanceMatrix = new THREE.Matrix4();
const _color = new THREE.Color();
const _position = new THREE.Vector3();

function isStandard(material: THREE.Material): material is THREE.MeshStandardMaterial {
  return (material as THREE.MeshStandardMaterial).isMeshStandardMaterial === true;
}

function photoStandIn(material: THREE.Material): PhotoStandIn | null {
  const value: unknown = material.userData['photo'];
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<PhotoStandIn>;
  return typeof candidate.color === 'string' && typeof candidate.emissiveIntensity === 'number' && typeof candidate.opacity === 'number'
    ? candidate as PhotoStandIn : null;
}

/**
 * three-gpu-pathtracer 0.0.28 merges colour attributes as RGBA and silently drops (zeroes) RGB ones,
 * which turns vertex-coloured meshes black. Returns a view of the geometry with an RGBA colour
 * attribute (all other attributes shared), or the geometry itself when it needs no change. The view
 * is only read on the CPU by the BVH builder, so it never owns GPU buffers.
 */
export function withRgbaColors(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const color = geometry.getAttribute('color');
  if (!color || color.itemSize !== 3) return geometry;
  const view = new THREE.BufferGeometry();
  view.name = geometry.name;
  view.setIndex(geometry.index);
  for (const [name, attribute] of Object.entries(geometry.attributes)) if (name !== 'color') view.setAttribute(name, attribute);
  const rgba = new Float32Array(color.count * 4);
  for (let i = 0; i < color.count; i++) {
    rgba[i * 4] = color.getX(i); rgba[i * 4 + 1] = color.getY(i); rgba[i * 4 + 2] = color.getZ(i); rgba[i * 4 + 3] = 1;
  }
  view.setAttribute('color', new THREE.BufferAttribute(rgba, 4));
  for (const group of geometry.groups) view.addGroup(group.start, group.count, group.materialIndex);
  view.setDrawRange(geometry.drawRange.start, geometry.drawRange.count);
  view.boundingSphere = geometry.boundingSphere?.clone() ?? null;
  view.boundingBox = geometry.boundingBox?.clone() ?? null;
  return view;
}

/**
 * One single-material piece per geometry group, sharing the source attributes (only the index is new).
 * Non-indexed sources get a sequential index over the group's vertex range.
 */
export function splitByGroups(geometry: THREE.BufferGeometry): THREE.BufferGeometry[] {
  const source = geometry.index;
  const total = source ? source.count : geometry.attributes['position']?.count ?? 0;
  return geometry.groups.map(group => {
    const part = new THREE.BufferGeometry();
    part.name = geometry.name;
    for (const [name, attribute] of Object.entries(geometry.attributes)) part.setAttribute(name, attribute);
    const end = Math.min(total, group.start + group.count);
    const indices: number[] = [];
    for (let i = group.start; i < end; i++) indices.push(source ? source.getX(i) : i);
    part.setIndex(indices);
    part.boundingSphere = geometry.boundingSphere?.clone() ?? null;
    part.boundingBox = geometry.boundingBox?.clone() ?? null;
    return part;
  });
}

/** The attributes the path tracer reads; module-specific ones (wind, particle parameters) are left out. */
const PHOTO_ATTRIBUTES = ['position', 'normal', 'uv', 'tangent', 'color'] as const;

function plainCopy(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): THREE.BufferAttribute {
  if (!(attribute as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) return (attribute as THREE.BufferAttribute).clone();
  const { count, itemSize } = attribute;
  const array = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) for (let k = 0; k < itemSize; k++) array[i * itemSize + k] = attribute.getComponent(i, k);
  return new THREE.BufferAttribute(array, itemSize, attribute.normalized);
}

/** One world-space geometry holding `source` once per matrix (positions, normals and tangents transformed). */
export function bakeInstances(source: THREE.BufferGeometry, matrices: readonly THREE.Matrix4[]): THREE.BufferGeometry {
  const parts = matrices.map(matrix => {
    const part = new THREE.BufferGeometry();
    for (const name of PHOTO_ATTRIBUTES) {
      const attribute = source.getAttribute(name);
      if (attribute) part.setAttribute(name, plainCopy(attribute));
    }
    if (source.index) part.setIndex(source.index.clone());
    return part.applyMatrix4(matrix);
  });
  const merged = mergeGeometries(parts, false);
  for (const part of parts) part.dispose();
  if (!merged) throw new Error(`Could not bake instances of '${source.name}'`);
  merged.name = source.name;
  merged.computeBoundingSphere();
  return merged;
}

function triangleCount(geometry: THREE.BufferGeometry) {
  const count = geometry.index ? geometry.index.count : geometry.attributes['position']?.count ?? 0;
  const range = geometry.drawRange;
  return Math.floor(Math.min(count, range.count) / 3);
}

export function buildPhotoScene(objects: readonly THREE.Object3D[], options: PhotoSceneOptions): PhotoScene {
  const scene = new THREE.Scene();
  scene.name = 'photo-scene';
  const owned = new Set<THREE.Material>();
  const ownedGeometry = new Set<THREE.BufferGeometry>();
  const standIns = new Map<THREE.Material, THREE.Material | null>();
  const stats: PhotoSceneStats = { meshes: 0, instancesExpanded: 0, instancesSkipped: 0, triangles: 0, skippedMaterials: 0, standIns: 0 };
  const maxRadius = options.maxObjectRadiusM ?? EARTH_SAFE_RADIUS_M;

  /** The material to use in the photo, or null to drop the mesh. Cached so shared materials stay shared. */
  const convert = (material: THREE.Material): THREE.Material | null => {
    if (standIns.has(material)) return standIns.get(material)!;
    const spec = photoStandIn(material);
    let result: THREE.Material | null;
    if (!material.visible) {
      result = null;
    } else if (spec) {
      const standIn = new THREE.MeshStandardMaterial({
        color: spec.color, emissive: spec.color, emissiveIntensity: spec.emissiveIntensity,
        opacity: spec.opacity, transparent: spec.opacity < 1, roughness: 1, metalness: 0, side: material.side, depthWrite: spec.opacity >= 1,
      });
      standIn.name = `${material.name || material.type}-photo-stand-in`;
      owned.add(standIn); stats.standIns++;
      result = standIn;
    } else if (isStandard(material)) {
      result = material;
    } else {
      stats.skippedMaterials++;
      result = null;
    }
    standIns.set(material, result);
    return result;
  };

  const tooBig = (geometry: THREE.BufferGeometry, matrixWorld: THREE.Matrix4) => {
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    _sphere.copy(geometry.boundingSphere!).applyMatrix4(matrixWorld);
    return !Number.isFinite(_sphere.radius) || _sphere.radius > maxRadius;
  };
  const outOfRange = (geometry: THREE.BufferGeometry, matrixWorld: THREE.Matrix4) => {
    _sphere.copy(geometry.boundingSphere!).applyMatrix4(matrixWorld);
    return _sphere.center.distanceTo(options.focus) - _sphere.radius > options.radiusM;
  };

  interface Candidate { geometry: THREE.BufferGeometry; material: THREE.Material; matrix: THREE.Matrix4; distance: number; triangles: number; name: string; index: number; castShadow: boolean; receiveShadow: boolean }
  const candidates: Candidate[] = [];
  /** Instance colours become material copies, quantised so a forest makes a handful of materials, not hundreds. */
  const tinted = new Map<string, THREE.Material>();
  const views = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  const photoGeometry = (geometry: THREE.BufferGeometry) => {
    let view = views.get(geometry);
    if (!view) { view = withRgbaColors(geometry); views.set(geometry, view); }
    return view;
  };
  interface Part { geometry: THREE.BufferGeometry; material: THREE.Material }
  const splits = new Map<THREE.BufferGeometry, THREE.BufferGeometry[]>();
  /** The single-material pieces of a mesh the photo keeps (none if every material is dropped). */
  const photoParts = (geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[]): Part[] => {
    if (!Array.isArray(material)) {
      const converted = convert(material);
      return converted ? [{ geometry: photoGeometry(geometry), material: converted }] : [];
    }
    let pieces = splits.get(geometry);
    if (!pieces) { pieces = splitByGroups(geometry); splits.set(geometry, pieces); }
    const parts: Part[] = [];
    geometry.groups.forEach((group, i) => {
      const entry = material[group.materialIndex ?? 0];
      const converted = entry ? convert(entry) : null;
      if (converted) parts.push({ geometry: photoGeometry(pieces[i]!), material: converted });
    });
    return parts;
  };
  const tint = (material: THREE.Material, color: THREE.Color): THREE.Material => {
    if (!isStandard(material)) return material;
    // Quantise perceptually (sRGB), 32 steps per channel.
    const srgb = color.clone().convertLinearToSRGB();
    const r = Math.round(srgb.r * 32), g = Math.round(srgb.g * 32), b = Math.round(srgb.b * 32);
    const key = `${material.uuid}:${r}:${g}:${b}`;
    let copy = tinted.get(key);
    if (!copy) {
      const clone = material.clone();
      clone.color.multiply(_color.setRGB(r / 32, g / 32, b / 32, THREE.SRGBColorSpace));
      owned.add(clone); tinted.set(key, clone); copy = clone;
    }
    return copy;
  };

  const visit = (node: THREE.Object3D) => {
    if (!node.visible) return;
    if ((node as THREE.Light).isLight) return;
    const mesh = node as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry && !(node as THREE.SkinnedMesh).isSkinnedMesh) {
      const geometry = mesh.geometry;
      const parts = geometry.attributes['position'] && !tooBig(geometry, mesh.matrixWorld) ? photoParts(geometry, mesh.material) : [];
      const instanced = node as THREE.InstancedMesh;
      if (parts.length > 0 && instanced.isInstancedMesh) {
        for (let i = 0; i < instanced.count; i++) {
          instanced.getMatrixAt(i, _instanceMatrix);
          const matrix = new THREE.Matrix4().multiplyMatrices(instanced.matrixWorld, _instanceMatrix);
          // A zero-scale instance is how modules hide unused slots.
          if (Math.abs(matrix.determinant()) < 1e-18) continue;
          if (outOfRange(geometry, matrix)) { stats.instancesSkipped++; continue; }
          if (instanced.instanceColor) instanced.getColorAt(i, _color);
          _position.setFromMatrixPosition(matrix);
          const distance = _position.distanceTo(options.focus);
          for (const part of parts) {
            const material = instanced.instanceColor ? tint(part.material, _color) : part.material;
            candidates.push({ geometry: part.geometry, material, matrix, distance, triangles: triangleCount(part.geometry), name: instanced.name, index: i, castShadow: instanced.castShadow, receiveShadow: instanced.receiveShadow });
          }
        }
      } else if (parts.length > 0 && !outOfRange(geometry, mesh.matrixWorld)) {
        // Plain meshes always go in (they are the rocket, pad and ground the photo is about).
        for (const part of parts) {
          const copy = new THREE.Mesh(part.geometry, part.material);
          copy.name = mesh.name; copy.matrixAutoUpdate = false;
          copy.matrix.copy(mesh.matrixWorld); copy.matrixWorld.copy(mesh.matrixWorld);
          copy.castShadow = mesh.castShadow; copy.receiveShadow = mesh.receiveShadow;
          scene.add(copy);
          stats.meshes++; stats.triangles += triangleCount(part.geometry);
        }
      }
    }
    for (const child of node.children) visit(child);
  };
  for (const object of objects) {
    object.updateWorldMatrix(true, false);
    // A module may hand over something hidden by an ancestor (e.g. culled with altitude).
    let shown = true;
    for (let parent = object.parent; parent; parent = parent.parent) if (!parent.visible) { shown = false; break; }
    if (shown) visit(object);
  }

  candidates.sort((a, b) => a.distance - b.distance);
  // Batches keep nearest-first order (Map insertion order), one per geometry and (palette) material.
  const batches = new Map<THREE.BufferGeometry, Map<THREE.Material, Candidate[]>>();
  for (const candidate of candidates) {
    if (stats.triangles + candidate.triangles > options.triangleBudget) { stats.instancesSkipped++; continue; }
    stats.instancesExpanded++; stats.triangles += candidate.triangles;
    let byMaterial = batches.get(candidate.geometry);
    if (!byMaterial) { byMaterial = new Map(); batches.set(candidate.geometry, byMaterial); }
    const batch = byMaterial.get(candidate.material);
    if (batch) batch.push(candidate); else byMaterial.set(candidate.material, [candidate]);
  }
  for (const [source, byMaterial] of batches) {
    for (const [material, members] of byMaterial) {
      const first = members[0]!;
      const geometry = bakeInstances(source, members.map(member => member.matrix));
      ownedGeometry.add(geometry);
      const copy = new THREE.Mesh(geometry, material);
      copy.name = `${first.name}×${members.length}`; copy.matrixAutoUpdate = false;
      copy.castShadow = first.castShadow; copy.receiveShadow = first.receiveShadow;
      scene.add(copy);
      stats.meshes++;
    }
  }
  // Copies sit directly under the identity scene with matrixAutoUpdate off, so updateMatrixWorld()
  // (the path tracer calls it) reproduces exactly the world matrices captured above.
  scene.updateMatrixWorld(true);

  return {
    scene, stats,
    dispose() {
      for (const material of owned) material.dispose();
      for (const geometry of ownedGeometry) geometry.dispose();
      owned.clear(); ownedGeometry.clear(); views.clear(); scene.clear();
    },
  };
}
