import * as THREE from 'three';
import type { Configuration } from './configuration.js';
import type { DecalPainter, Quality, RocketHandles, SceneModule, TextureRequest, TextureSet } from './scene/contracts.js';
import { disposeTree } from './scene/dispose.js';
import { decalPatch, filletGeometry, finGeometry, p, revolve } from './scene/rocket/geometry.js';
import type { ProfilePoint } from './scene/rocket/geometry.js';
import { rocketLayout, shortDesignation } from './scene/rocket/layout.js';
import type { BuildTier, RocketLayout } from './scene/rocket/layout.js';
import { MaterialKit, paint, plastic, surfaceNormalTexture, TILE } from './scene/rocket/materials.js';
import { buildGuides, buildMotor, buildMount } from './scene/rocket/parts.js';
import type { PartContext } from './scene/rocket/parts.js';

/*
 * The rocket at true metre scale, driven by the editor's dimensions. The body tube runs from y = 0
 * (aft end) to bodyLengthM, the nose sits on top, fins are direct children named fin-1…fin-N, the
 * motor is a group named 'motor' that is exactly motorDiameterM × motorLengthM.
 * Build styles per class tier are documented in scene/rocket/layout.ts.
 */

const SEGMENTS: Record<Quality, { round: number; small: number; nose: number; bevel: number; fillet: number }> = {
  high: { round: 96, small: 32, nose: 72, bevel: 4, fillet: 6 },
  balanced: { round: 64, small: 24, nose: 48, bevel: 3, fillet: 4 },
  low: { round: 32, small: 12, nose: 24, bevel: 2, fillet: 3 },
};

/** Paint schemes: classic white/red/black kit, royal blue with birch fins, high-visibility orange and black. */
const SCHEMES: Record<BuildTier, { body: string; nose: string; noseSheen: string; fins: string; decal: string; accent: string; name: string }> = {
  model: { body: '#f1f0eb', nose: '#c4221c', noseSheen: '#ff8a7a', fins: '#17191c', decal: '#15171a', accent: '#c4221c', name: 'ALTAIR' },
  mid: { body: '#1f3f8c', nose: '#f2f1ec', noseSheen: '#ffffff', fins: '#ffffff', decal: '#f4f3ee', accent: '#f2c14a', name: 'VEGA' },
  high: { body: '#e0561c', nose: '#141518', noseSheen: '#3a3d42', fins: '#141518', decal: '#121315', accent: '#f6f5f0', name: 'RIGEL' },
};

export interface RocketOptions {
  readonly cutaway: boolean;
  readonly quality?: Quality;
  /** Motor designation for decals, e.g. 'C6'. */
  readonly designation?: string;
  /** Supplied by the browser runtime; absent in Node tests (skip decals then). */
  readonly decalPainter?: DecalPainter;
}
export interface RocketModule extends SceneModule {
  readonly root: THREE.Group;
  readonly handles: RocketHandles;
}

function noseRadius(c: Configuration, radius: number, y: number) {
  const f = Math.min(1, Math.max(0, y / c.noseLengthM));
  if (c.noseShape === 'conical') return radius * (1 - f);
  if (c.noseShape === 'parabolic') return radius * (1 - f * f);
  // Tangent ogive requires length >= radius. Short custom noses use a smooth elliptical profile.
  if (c.noseLengthM >= radius) {
    const rho = (radius * radius + c.noseLengthM ** 2) / (2 * radius);
    return Math.max(0, Math.sqrt(Math.max(0, rho * rho - y * y)) + radius - rho);
  }
  return radius * Math.sqrt(Math.max(0, 1 - f * f));
}

/** Nose outline from the seam bevel to the tip, with a small rounded tip (moulded or machined). */
function noseProfile(c: Configuration, radius: number, samples: number, seam: number) {
  const length = c.noseLengthM, tip = Math.min(radius * 0.05, length * 0.2);
  const points: ProfilePoint[] = [p(radius - seam, 0)];
  for (let i = 0; i <= samples; i++) {
    // sin spacing packs samples towards the tip where curvature is highest.
    const y = Math.max(seam, length * Math.sin(i / samples * Math.PI / 2));
    let r = noseRadius(c, radius, y);
    const fromCap = y - (length - tip);
    if (fromCap > 0) r = Math.min(r, Math.sqrt(Math.max(0, tip * tip - fromCap * fromCap)));
    points.push(p(i === samples ? 0 : r, i === samples ? length : y));
  }
  return points;
}

interface Built {
  readonly root: THREE.Group;
  readonly handles: RocketHandles;
  readonly kit: MaterialKit;
  readonly painted: THREE.Texture[];
  readonly layout: RocketLayout;
}

function assemble(c: Configuration, options: RocketOptions): Built {
  const quality = options.quality ?? 'balanced';
  const counts = SEGMENTS[quality];
  const layout = rocketLayout(c);
  const kit = new MaterialKit(quality);
  const scheme = SCHEMES[layout.tier];
  const painted: THREE.Texture[] = [];
  const ctx: PartContext = {
    c, layout, kit, cutaway: options.cutaway, segments: counts.round, smallSegments: counts.small,
    painter: options.decalPainter ?? null, painted, designation: options.designation ?? c.impulseClass,
  };
  const root = new THREE.Group(); root.name = 'rocket';
  const R = layout.radius, L = c.bodyLengthM, N = c.noseLengthM;
  const normals = kit.normalMaps;

  // Body tube: aft end ring and a short inner wall, rounded aft edge, coupler groove, bevel under the nose seam.
  const seam = Math.min(0.0003 + R * 0.004, layout.wall, N * 0.2, L * 0.05);
  const aftBevel = Math.min(layout.wall * 0.6, 0.001);
  const bodyProfile: ProfilePoint[] = [p(layout.innerRadius, Math.min(L * 0.3, 0.004 + layout.ringThickness)), p(layout.innerRadius, 0), p(R - aftBevel, 0), p(R, aftBevel)];
  if (layout.couplerY !== null) bodyProfile.push(p(R, layout.couplerY - seam), p(R - seam * 0.7, layout.couplerY), p(R, layout.couplerY + seam));
  bodyProfile.push(p(R, L - seam), p(R - seam, L), p(layout.innerRadius, L));
  // Paper and phenolic tubes are spiral wound (seam pitch ≈ 0.9 turns per circumference); fibreglass shows orange peel.
  const surface = normals && !options.cutaway ? surfaceNormalTexture(layout.tier === 'high' ? 'peel' : 'spiral') : null;
  const pitch = Math.PI * c.bodyDiameterM * 0.9;
  const bodyUv = layout.tier === 'high' ? { uPerTurn: Math.max(1, Math.round(Math.PI * 2 * R / 0.08)), vPerMetre: 1 / 0.08 } : { uPerTurn: 1, vPerMetre: 1 / pitch };
  const bodyMaterial = options.cutaway
    ? new THREE.MeshPhysicalMaterial({ color: new THREE.Color(scheme.body).lerp(new THREE.Color('#ffffff'), 0.65), roughness: 0.2, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.1, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide })
    : paint(scheme.body, surface, layout.tier === 'model' ? 0.55 : layout.tier === 'mid' ? 0.25 : 0.12);
  const body = new THREE.Mesh(revolve(bodyProfile, { segments: counts.round, ...bodyUv }), bodyMaterial);
  body.name = 'body'; root.add(body);

  // Nose cone with its shoulder; high power gets a fibreglass cone with a machined aluminium tip.
  const shoulderRadius = Math.max(R * 0.5, layout.innerRadius - 0.0002), shoulder = Math.min(R * 1.6, L * 0.3);
  const outline = noseProfile(c, R, counts.nose, seam);
  const noseMaterial = layout.tier === 'high' ? paint(scheme.nose, null, 0, 0.38) : plastic(scheme.nose, scheme.noseSheen);
  const tipLength = layout.tier === 'high' ? Math.min(N * 0.1, R * 1.4) : 0;
  const noseParts = tipLength > 0 ? splitProfile(outline, N - tipLength) : [outline, null] as const;
  const nose = new THREE.Mesh(revolve([p(0, -shoulder), p(shoulderRadius, -shoulder), p(shoulderRadius, 0), ...noseParts[0]], { segments: counts.round }), noseMaterial);
  nose.name = 'nose'; nose.position.y = L; root.add(nose);
  if (noseParts[1]) {
    const tip = new THREE.Mesh(revolve(noseParts[1], { segments: counts.round, uPerTurn: 1, vPerMetre: 1 / TILE.aluminium }), kit.aluminium('#cfd2d5', 0.22, 1.2, 0.2));
    tip.name = 'nose-tip'; nose.add(tip);
  }

  // Fins with rounded edges and root fillets.
  const t = layout.finThickness, rootX = R - Math.max(t, R * 0.03);
  const finOutline = [
    new THREE.Vector2(rootX, c.finOffsetM), new THREE.Vector2(rootX, c.finOffsetM + c.finRootM),
    new THREE.Vector2(R + c.finSpanM, c.finOffsetM + c.finRootM - c.finSweepM), new THREE.Vector2(R + c.finSpanM, c.finOffsetM + c.finRootM - c.finSweepM - c.finTipM),
  ];
  const finGeo = finGeometry(finOutline, t, counts.bevel, TILE.plywood);
  const finMaterial = layout.tier === 'model' ? kit.paintedWood(scheme.fins) : layout.tier === 'mid' ? kit.plywood(true) : paint(scheme.fins, null, 0, 0.4);
  const filletRadius = Math.min(c.bodyDiameterM * (layout.tier === 'model' ? 0.05 : layout.tier === 'mid' ? 0.08 : 0.1), c.finSpanM * 0.25, c.finRootM * 0.2);
  const filletGeo = filletGeometry(R, t, filletRadius, c.finOffsetM, c.finOffsetM + c.finRootM, counts.fillet);
  const filletMaterial = layout.tier === 'mid' ? paint(scheme.body, null, 0, 0.42) : finMaterial;
  layout.finAngles.forEach((angle, i) => {
    const fin = new THREE.Mesh(finGeo, finMaterial); fin.name = `fin-${i + 1}`; fin.rotation.y = -angle;
    const fillet = new THREE.Mesh(filletGeo, filletMaterial); fillet.name = 'fin-fillet'; fin.add(fillet);
    root.add(fin);
  });

  buildMount(ctx, root);
  root.add(buildMotor(ctx));
  buildGuides(ctx, root, bodyMaterial);
  if (ctx.painter && !options.cutaway) addBodyDecals(ctx, root, scheme, counts.round);

  root.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    const decal = node.name.startsWith('decal');
    node.castShadow = !decal && !(options.cutaway && node === body);
    node.receiveShadow = true;
  });

  const nozzleExit = new THREE.Object3D(); nozzleExit.name = 'nozzle-exit';
  nozzleExit.position.y = layout.nozzleExitY; root.add(nozzleExit);
  const handles: RocketHandles = {
    nozzleExit, exitDiameterM: layout.exitDiameterM, railAngle: layout.railAngle, railOffsetM: layout.railOffsetM,
    lengthM: L + N - layout.nozzleExitY,
  };
  return { root, handles, kit, painted, layout };
}

/** Splits an upward profile at height y into [below, above], inserting the exact split point in both. */
function splitProfile(points: readonly ProfilePoint[], y: number): readonly [ProfilePoint[], ProfilePoint[]] {
  const below: ProfilePoint[] = [], above: ProfilePoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const point = points[i]!;
    if (point.y <= y) below.push(point); else {
      if (above.length === 0) {
        const previous = points[i - 1] ?? point, span = point.y - previous.y;
        const f = span > 0 ? (y - previous.y) / span : 0;
        const split = p(previous.r + (point.r - previous.r) * f, y);
        below.push(split); above.push(split);
      }
      above.push(point);
    }
  }
  return [below, above];
}

/** Lengthwise vinyl lettering facing the default camera: the vehicle name and the motor code. */
function addBodyDecals(ctx: PartContext, root: THREE.Group, scheme: (typeof SCHEMES)[BuildTier], segments: number) {
  const { layout, c } = ctx, painter = ctx.painter!;
  const L = c.bodyLengthM, R = layout.radius, lift = Math.max(0.00003, R * 0.002);
  const start = Math.max(layout.finTopY + L * 0.04, L * 0.16);
  const end = layout.couplerY !== null ? layout.couplerY - L * 0.035 : L * 0.9;
  const regions: { text: string; colour: string; y0: number; y1: number; scale: number }[] = [];
  if (layout.couplerY !== null) {
    regions.push({ text: scheme.name, colour: scheme.decal, y0: start, y1: end, scale: 1 });
    regions.push({ text: shortDesignation(ctx.designation), colour: scheme.accent, y0: layout.couplerY + L * 0.04, y1: L * 0.94, scale: 0.7 });
  } else {
    const split = start + (end - start) * 0.3;
    regions.push({ text: shortDesignation(ctx.designation), colour: scheme.accent, y0: start, y1: split - L * 0.02, scale: 0.7 });
    regions.push({ text: scheme.name, colour: scheme.decal, y0: split, y1: end, scale: 1 });
  }
  for (const region of regions) {
    const length = Math.min(region.y1 - region.y0, L * 0.42);
    if (!(length >= R * 0.6)) continue;
    // Letter height from the run length, capped by the tube size; the canvas is one line tall.
    const chars = Math.max(2, region.text.length);
    const letter = Math.min(length / (0.68 * chars + 0.5), R * 0.9) * region.scale;
    const angle = Math.min(1.6, letter * 1.3 / R), arc = angle * R;
    const centre = (region.y0 + region.y1) / 2;
    const texture = painter({
      lines: [region.text], widthPx: 1024, heightPx: Math.max(64, Math.min(1024, Math.round(1024 * arc / length))),
      foreground: region.colour, background: null,
    });
    ctx.painted.push(texture);
    const material = new THREE.MeshPhysicalMaterial({ map: texture, transparent: true, depthWrite: false, roughness: 0.4, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.06 });
    const decal = new THREE.Mesh(decalPatch(R + lift, centre - length / 2, centre + length / 2, layout.decalAngle, angle, Math.max(8, Math.round(segments * angle / (Math.PI * 2)) * 2)), material);
    decal.name = `decal-${region.text.toLowerCase()}`;
    decal.renderOrder = 1;
    root.add(decal);
  }
}

/** The rocket group alone (tests and quick previews). */
export function buildRocket(c: Configuration, cutaway: boolean, options: Omit<RocketOptions, 'cutaway'> = {}): THREE.Group {
  return assemble(c, { ...options, cutaway }).root;
}

/** Scene-module wrapper: same metres and object names, plus handles for the pad and exhaust. */
export function createRocket(c: Configuration, options: RocketOptions): RocketModule {
  const { root, handles, kit, painted } = assemble(c, options);
  return {
    root, handles,
    textureRequests: (quality: Quality): readonly TextureRequest[] => kit.textureRequests(quality),
    applyTextures(textures: TextureSet) { kit.applyTextures(textures); },
    update() { /* Static model; the runtime moves the world instead. */ },
    dispose() {
      disposeTree(root);
      for (const texture of painted) texture.dispose();
      painted.length = 0;
    },
    photoObjects: () => [root],
  };
}
