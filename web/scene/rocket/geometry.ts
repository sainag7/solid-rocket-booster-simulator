import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { RailProfile } from './layout.js';

/**
 * DOM-free geometry builders for the rocket and launch equipment. Angles use the scene
 * contract's convention: azimuth φ = atan2(z, x), so a point at radius r is (r cos φ, y, r sin φ).
 */
export interface ProfilePoint { readonly r: number; readonly y: number }
export const p = (r: number, y: number): ProfilePoint => ({ r, y });

export interface RevolveOptions {
  /** Segments for a full turn; partial sweeps use a proportional count. */
  readonly segments: number;
  readonly phiStart?: number;
  readonly phiLength?: number;
  /**
   * Closed profiles are counter-clockwise polygons in the (r, y) plane. Open profiles are
   * polylines whose outside lies to the right of the direction of travel (e.g. bottom to top
   * along an outer wall).
   */
  readonly closed?: boolean;
  /** Joins turning more than this (radians) get split normals (a hard edge). */
  readonly creaseAngle?: number;
  /** u per full turn and v per metre of profile length (texture tiling). */
  readonly uPerTurn?: number;
  readonly vPerMetre?: number;
  /** Flat caps on the cut faces of a closed profile swept less than a full turn. */
  readonly caps?: boolean;
}

function cleanProfile(profile: readonly ProfilePoint[], closed: boolean) {
  const points: ProfilePoint[] = [];
  for (const point of profile) {
    const r = Math.max(0, point.r);
    const last = points[points.length - 1];
    if (!last || Math.hypot(last.r - r, last.y - point.y) > 1e-10) points.push({ r, y: point.y });
  }
  if (closed && points.length > 2) {
    const first = points[0]!, last = points[points.length - 1]!;
    if (Math.hypot(first.r - last.r, first.y - last.y) <= 1e-10) points.pop();
  }
  return points;
}

/** Surface of revolution around +Y with crease control, tiled UVs and optional cut-face caps. */
export function revolve(profile: readonly ProfilePoint[], options: RevolveOptions): THREE.BufferGeometry {
  const closed = options.closed ?? false;
  const points = cleanProfile(profile, closed);
  const phiStart = options.phiStart ?? 0, phiLength = Math.min(Math.PI * 2, options.phiLength ?? Math.PI * 2);
  const full = phiLength >= Math.PI * 2 - 1e-9;
  const segments = Math.max(3, Math.round(options.segments * phiLength / (Math.PI * 2)));
  const crease = options.creaseAngle ?? 0.6;
  const uPerTurn = options.uPerTurn ?? 1, vPerMetre = options.vPerMetre ?? 1;
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [];
  const geometry = new THREE.BufferGeometry();
  const n = points.length;
  if (n < 2) { geometry.setAttribute('position', new THREE.Float32BufferAttribute([], 3)); return geometry; }
  const segmentCount = closed ? n : n - 1;
  const segmentNormals: { r: number; y: number }[] = [];
  const arc: number[] = [0];
  for (let s = 0; s < segmentCount; s++) {
    const a = points[s]!, b = points[(s + 1) % n]!;
    const length = Math.hypot(b.r - a.r, b.y - a.y);
    segmentNormals.push({ r: (b.y - a.y) / length, y: -(b.r - a.r) / length });
    arc.push(arc[s]! + length);
  }
  const cosines = new Float64Array(segments + 1), sines = new Float64Array(segments + 1);
  for (let j = 0; j <= segments; j++) {
    const phi = phiStart + phiLength * j / segments;
    cosines[j] = Math.cos(phi); sines[j] = Math.sin(phi);
  }
  const jointNormal = (own: { r: number; y: number }, other: { r: number; y: number } | undefined) => {
    if (!other || Math.acos(Math.max(-1, Math.min(1, own.r * other.r + own.y * other.y))) > crease) return own;
    const r = own.r + other.r, y = own.y + other.y, length = Math.hypot(r, y) || 1;
    return { r: r / length, y: y / length };
  };
  const ring = (point: ProfilePoint, normal: { r: number; y: number }, v: number) => {
    for (let j = 0; j <= segments; j++) {
      const c = cosines[j]!, s = sines[j]!;
      positions.push(point.r * c, point.y, point.r * s);
      normals.push(normal.r * c, normal.y, normal.r * s);
      uvs.push(j / segments * phiLength / (Math.PI * 2) * uPerTurn, v * vPerMetre);
    }
  };
  for (let s = 0; s < segmentCount; s++) {
    const own = segmentNormals[s]!;
    const previous = s > 0 ? segmentNormals[s - 1] : closed ? segmentNormals[segmentCount - 1] : undefined;
    const next = s < segmentCount - 1 ? segmentNormals[s + 1] : closed ? segmentNormals[0] : undefined;
    const base = positions.length / 3;
    ring(points[s]!, jointNormal(own, previous), arc[s]!);
    ring(points[(s + 1) % n]!, jointNormal(own, next), arc[s + 1]!);
    for (let j = 0; j < segments; j++) {
      const a = base + j, b = base + segments + 1 + j;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  if (closed && options.caps && !full && n >= 3) {
    const contour = points.map(point => new THREE.Vector2(point.r, point.y));
    const faces = THREE.ShapeUtils.triangulateShape(contour, []);
    for (const [phi, sign] of [[phiStart, 1], [phiStart + phiLength, -1]] as const) {
      // Outward normal of a cut face: against the sweep at the start, along it at the end.
      const nx = sign * Math.sin(phi), nz = -sign * Math.cos(phi);
      const base = positions.length / 3;
      for (const point of points) {
        positions.push(point.r * Math.cos(phi), point.y, point.r * Math.sin(phi));
        normals.push(nx, 0, nz);
        uvs.push(point.r * vPerMetre, point.y * vPerMetre);
      }
      for (const face of faces) {
        const [i0, i1, i2] = face as [number, number, number];
        const a = points[i0]!, b = points[i1]!, c = points[i2]!;
        // With (r, y) placed at (r cos φ, y, r sin φ), the triangle's 3D normal is cross·(-sin φ, 0, cos φ),
        // which faces the wanted outward normal when sign·cross < 0.
        const cross = (b.r - a.r) * (c.y - a.y) - (b.y - a.y) * (c.r - a.r);
        if (cross * sign < 0) indices.push(base + i0, base + i1, base + i2);
        else indices.push(base + i0, base + i2, base + i1);
      }
    }
  }
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}

/** Closed rectangle profile (a tube wall, ring or disc when rInner = 0), counter-clockwise. */
export function tubeProfile(rInner: number, rOuter: number, y0: number, y1: number): ProfilePoint[] {
  return [p(rInner, y0), p(rOuter, y0), p(rOuter, y1), p(rInner, y1)];
}

/**
 * Cylindrical patch for decals: u runs along +Y (text reads from aft to nose), v runs towards
 * increasing azimuth, which is screen-left for a viewer facing the patch, so letters stand upright
 * when the rocket is seen from the side.
 */
export function decalPatch(radius: number, y0: number, y1: number, phiCentre: number, phiWidth: number, segments: number): THREE.BufferGeometry {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [];
  const columns = Math.max(2, segments);
  for (let i = 0; i <= 1; i++) {
    const y = i === 0 ? y0 : y1;
    for (let j = 0; j <= columns; j++) {
      const phi = phiCentre - phiWidth / 2 + phiWidth * j / columns;
      const c = Math.cos(phi), s = Math.sin(phi);
      positions.push(radius * c, y, radius * s); normals.push(c, 0, s); uvs.push(i, j / columns);
    }
  }
  for (let j = 0; j < columns; j++) {
    const a = j, b = columns + 1 + j;
    indices.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}

const allFinite = (geometry: THREE.BufferGeometry) => (geometry.attributes.position!.array as Float32Array).every(Number.isFinite);

/**
 * Fin slab in the XY plane (x = radial, y = axial), thickness along Z, with rounded edges from a
 * quarter-round bevel that stays inside the planform outline. UVs are planar: u along the chord.
 */
export function finGeometry(outline: readonly THREE.Vector2[], thickness: number, bevelSegments: number, tileM: number): THREE.BufferGeometry {
  const shape = new THREE.Shape([...outline]);
  let minEdge = Infinity;
  for (let i = 0; i < outline.length; i++) minEdge = Math.min(minEdge, outline[i]!.distanceTo(outline[(i + 1) % outline.length]!));
  const bevel = Math.min(thickness * 0.48, minEdge * 0.2);
  const build = (rounded: boolean) => {
    const bevelThickness = thickness * 0.45;
    const extruded = new THREE.ExtrudeGeometry(shape, rounded
      ? { depth: thickness - bevelThickness * 2, bevelEnabled: true, bevelThickness, bevelSize: bevel, bevelOffset: -bevel, bevelSegments, curveSegments: 1 }
      : { depth: thickness, bevelEnabled: false, curveSegments: 1 });
    extruded.translate(0, 0, rounded ? -(thickness - bevelThickness * 2) / 2 : -thickness / 2);
    return extruded;
  };
  let extruded = bevelSegments > 0 && bevel > thickness * 0.05 ? build(true) : build(false);
  if (!allFinite(extruded)) { extruded.dispose(); extruded = build(false); }
  // Caps keep flat normals; the bevelled walls are welded so the rounded edge shades smoothly.
  const capGroup = extruded.groups[0], position = extruded.attributes.position!;
  const capCount = capGroup ? capGroup.count : 0;
  const split = (start: number, count: number) => {
    const part = new THREE.BufferGeometry();
    part.setAttribute('position', new THREE.Float32BufferAttribute((position.array as Float32Array).slice(start * 3, (start + count) * 3), 3));
    const merged = mergeVertices(part, Math.max(1e-9, thickness * 1e-4));
    part.dispose();
    merged.computeVertexNormals();
    return merged;
  };
  const caps = split(0, capCount), walls = split(capCount, position.count - capCount);
  extruded.dispose();
  const geometry = mergeGeometries([caps, walls]) ?? caps;
  if (geometry !== caps) { caps.dispose(); walls.dispose(); }
  const merged = geometry.attributes.position!;
  const uv = new Float32Array(merged.count * 2);
  for (let i = 0; i < merged.count; i++) { uv[i * 2] = merged.getY(i) / tileM; uv[i * 2 + 1] = merged.getX(i) / tileM; }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geometry;
}

/**
 * Concave root fillets on both faces of a fin (fin-local frame as finGeometry), from the fin face to
 * the body tube of radius `bodyRadius`, tapering to nothing at both ends of the root chord.
 */
export function filletGeometry(bodyRadius: number, thickness: number, fillet: number, y0: number, y1: number, arcSegments: number): THREE.BufferGeometry {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [];
  const length = y1 - y0, ramp = Math.min(length * 0.2, fillet * 3);
  const stations: number[] = [];
  const steps = 4;
  for (let i = 0; i <= steps; i++) stations.push(y0 + ramp * i / steps);
  for (let i = steps; i >= 0; i--) stations.push(y1 - ramp * i / steps);
  const half = thickness / 2;
  for (const side of [1, -1]) {
    const base = positions.length / 3;
    for (const y of stations) {
      const along = Math.min(y - y0, y1 - y) / Math.max(1e-9, ramp);
      const taper = along >= 1 ? 1 : Math.sin(Math.max(0, along) * Math.PI / 2);
      const f = Math.max(1e-6, fillet * taper);
      const zc = half + f;
      const rs = Math.sqrt(Math.max(0, bodyRadius * bodyRadius - zc * zc));
      const xc = rs + f;
      for (let k = 0; k <= arcSegments; k++) {
        const theta = Math.PI + Math.PI / 2 * k / arcSegments;
        const x = xc + f * Math.cos(theta), z = zc + f * Math.sin(theta);
        positions.push(x, y, side * z);
        normals.push(-Math.cos(theta), 0, -side * Math.sin(theta));
        uvs.push(y, k / arcSegments);
      }
    }
    const columns = arcSegments + 1;
    for (let i = 0; i < stations.length - 1; i++) {
      for (let k = 0; k < arcSegments; k++) {
        const a = base + i * columns + k, b = a + columns;
        // Winding chosen so the face normal matches the concave (outward) normal on each side.
        if (side > 0) indices.push(a, a + 1, b, b, a + 1, b + 1);
        else indices.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}

/**
 * T-slot rail cross-section centred on the origin in the shape's XY plane. The slot on the -X face
 * is the one the buttons ride in; the extrusion is turned to run along +Y by railGeometry().
 */
function railShape(profile: RailProfile) {
  const h = profile.widthM / 2, o = profile.openingM / 2, lip = profile.lipM, cw = profile.cavityHalfWidthM, depth = profile.lipM + profile.cavityDepthM;
  // One side (the +Y face, outward normal +Y), from its left corner to its right corner, then rotated for the others.
  const side: [number, number][] = [
    [-h, h], [-o, h], [-o, h - lip], [-cw, h - lip], [-cw, h - depth], [cw, h - depth], [cw, h - lip], [o, h - lip], [o, h], [h, h],
  ];
  const outline: THREE.Vector2[] = [];
  // Walk the faces clockwise as seen from +Z: top (+Y), right (+X), bottom (-Y), left (-X); each face
  // is the top face turned by a further -90°. The last point of a face is the next face's first.
  for (let quarter = 0; quarter < 4; quarter++) {
    const angle = -quarter * Math.PI / 2, c = Math.cos(angle), s = Math.sin(angle);
    for (let i = 0; i < side.length - 1; i++) {
      const [x, y] = side[i]!;
      outline.push(new THREE.Vector2(x * c - y * s, x * s + y * c));
    }
  }
  outline.reverse(); // counter-clockwise outer contour
  const shape = new THREE.Shape(outline);
  const bore = new THREE.Path();
  bore.absarc(0, 0, profile.boreRadiusM, 0, Math.PI * 2, true);
  shape.holes.push(bore);
  return shape;
}

/** Rail extrusion running from y = 0 to y = length, slot faces on ±X and ±Z (the -X slot faces the rocket). */
export function railGeometry(profile: RailProfile, length: number, tileM: number): THREE.BufferGeometry {
  const geometry = new THREE.ExtrudeGeometry(railShape(profile), { depth: length, bevelEnabled: false, curveSegments: 6 });
  // Extrusion runs along +Z; turn it to +Y. Shape (x, y) ends up at (x, ·, -y).
  geometry.rotateX(-Math.PI / 2);
  const position = geometry.attributes.position!;
  const uv = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i++) { uv[i * 2] = (position.getX(i) + position.getZ(i)) / tileM; uv[i * 2 + 1] = position.getY(i) / tileM; }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  const merged = mergeVertices(geometry, 1e-7);
  geometry.dispose();
  merged.computeVertexNormals();
  return merged;
}

/** A cylinder between two points (for tubes, braces and rods). */
export function placeBetween(mesh: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3) {
  const direction = new THREE.Vector3().subVectors(to, from);
  const length = direction.length();
  mesh.position.copy(from).addScaledVector(direction, 0.5);
  if (length > 0) mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.divideScalar(length));
  return length;
}
