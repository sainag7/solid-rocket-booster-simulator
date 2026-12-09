import * as THREE from 'three';
import type { Configuration } from '../../configuration.js';
import type { DecalPainter } from '../contracts.js';
import { decalPatch, p, revolve, tubeProfile } from './geometry.js';
import type { ProfilePoint } from './geometry.js';
import type { RocketLayout } from './layout.js';
import { shortDesignation } from './layout.js';
import { delrin, matte, metal, TILE } from './materials.js';
import type { MaterialKit } from './materials.js';

/** Everything a part builder needs; painted decal textures are collected for disposal. */
export interface PartContext {
  readonly c: Configuration;
  readonly layout: RocketLayout;
  readonly kit: MaterialKit;
  readonly cutaway: boolean;
  /** Segments per turn for airframe-sized round parts and for small hardware. */
  readonly segments: number;
  readonly smallSegments: number;
  readonly painter: DecalPainter | null;
  readonly painted: THREE.Texture[];
  readonly designation: string;
}

interface SweepOptions {
  readonly closed?: boolean;
  /** Whether cut-away mode removes the wedge facing the camera (internals) or keeps it whole. */
  readonly cut?: boolean;
  readonly segments?: number;
  readonly tileM?: number;
  readonly radiusForUv?: number;
}

/** A revolved part; internals are cut open towards the default camera in cut-away mode. */
export function sweep(ctx: PartContext, name: string, profile: readonly ProfilePoint[], material: THREE.Material, options: SweepOptions = {}) {
  const cutting = ctx.cutaway && (options.cut ?? true);
  const closed = options.closed ?? true;
  const tile = options.tileM ?? 1;
  const radius = options.radiusForUv ?? Math.max(...profile.map(point => point.r));
  const geometry = revolve(profile, {
    segments: options.segments ?? ctx.segments, closed, caps: cutting && closed,
    phiStart: cutting ? ctx.layout.cutStart : 0, phiLength: cutting ? ctx.layout.cutLength : Math.PI * 2,
    uPerTurn: Math.max(1, Math.round(Math.PI * 2 * radius / tile)), vPerMetre: 1 / tile,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  return mesh;
}

/** Places a mesh whose local +X should point radially outward at azimuth `angle`, radius `radius`. */
function placeRadial(object: THREE.Object3D, angle: number, radius: number, y: number) {
  object.position.set(Math.cos(angle) * radius, y, Math.sin(angle) * radius);
  object.rotation.y = -angle;
  return object;
}

const LABEL_COLOURS: Record<string, string> = { A: '#2e7d43', B: '#2456a6', C: '#6c2b8f', D: '#b3261e' };

function propellantColour(designation: string) {
  const code = /[A-Z]+$/.exec(shortDesignation(designation))?.[0] ?? '';
  if (code.startsWith('W')) return '#77736b'; // White Lightning: light grey
  if (code.startsWith('T')) return '#3a4558'; // Blue Thunder: blue-grey
  if (code.startsWith('R')) return '#6a3a34';
  return '#55524d';
}

/**
 * Estes-style single-use motor: kraft casing with printed label, clay nozzle, black-powder grain
 * with a conical core, delay element, ejection charge and clay cap.
 */
function modelMotor(ctx: PartContext, motor: THREE.Group) {
  const { layout, kit } = ctx;
  const Dm = layout.motorRadius * 2, Rm = layout.motorRadius, a = layout.motorAxial;
  const y0 = layout.motorBottomY, y1 = layout.motorTopY;
  const wc = Math.max(0.0003, Dm * 0.075), Rin = Rm - wc, chamfer = Dm * 0.02;
  const casing = kit.kraft('#b48a5c', '#ffffff', 0.6);
  motor.add(sweep(ctx, 'motor-casing', [p(Rin, y0), p(Rm - chamfer, y0), p(Rm, y0 + chamfer), p(Rm, y1), p(Rin, y1)], casing, { tileM: TILE.kraft, radiusForUv: Rm }));
  const clay = matte('#a99f8c', 0.94);
  const ln = Math.min(0.5 * a, (y1 - y0) * 0.4), re = layout.exitDiameterM / 2, rt = layout.throatRadius, rEntry = Math.min(Dm * 0.2, Rin * 0.85);
  motor.add(sweep(ctx, 'motor-nozzle', [p(re, y0), p(Rin, y0), p(Rin, y0 + ln), p(rEntry, y0 + ln), p(rt, y0 + 0.62 * ln), p(rt, y0 + 0.5 * ln)], clay, { segments: ctx.smallSegments * 2 }));
  const capLength = 0.22 * a, rest = y1 - y0 - ln - capLength;
  if (!ctx.cutaway) {
    // Propellant face seen through the throat.
    motor.add(sweep(ctx, 'motor-grain-face', tubeProfile(0, Rin, y0 + ln, y0 + ln + 0.05 * a), matte('#24221f', 0.9), { segments: ctx.smallSegments }));
    return;
  }
  if (rest > 0.1 * a) {
    const yb = y0 + ln, lp = 0.62 * rest, yt = yb + lp, yd = yt + 0.26 * rest, ye = y1 - capLength;
    motor.add(sweep(ctx, 'motor-propellant', [p(rEntry, yb), p(Rin, yb), p(Rin, yt), p(0, yt), p(0, yb + 0.4 * lp)], matte('#2a2926', 0.9)));
    motor.add(sweep(ctx, 'motor-delay', tubeProfile(0, Rin, yt, yd), matte('#41392f', 0.92)));
    motor.add(sweep(ctx, 'motor-ejection-charge', tubeProfile(0, Rin, yd, ye), matte('#1c1c1b', 0.97)));
    motor.add(sweep(ctx, 'motor-cap', tubeProfile(0, Rin, ye, y1), clay));
  }
  if (ctx.painter) {
    // Printed label band, cut open like the casing.
    const y2 = y0 + (y1 - y0) * 0.12, y3 = y1 - (y1 - y0) * 0.08, arc = Rm * layout.cutLength;
    const texture = ctx.painter({
      lines: [shortDesignation(ctx.designation), 'MODEL ROCKET MOTOR'], widthPx: 512,
      heightPx: Math.round(Math.min(1024, Math.max(128, 512 * arc / Math.max(1e-6, y3 - y2)))),
      foreground: '#f6f1e6', background: LABEL_COLOURS[ctx.c.impulseClass] ?? '#6c2b8f',
    });
    ctx.painted.push(texture);
    const label = new THREE.Mesh(decalPatch(Rm + Math.max(0.00004, Rm * 0.005), y2, y3, layout.cutStart + layout.cutLength / 2, layout.cutLength, ctx.segments),
      new THREE.MeshStandardMaterial({ map: texture, roughness: 0.62, metalness: 0 }));
    label.name = 'motor-label';
    motor.add(label);
  }
}

/**
 * Reloadable motor (AeroTech RMS / Cesaroni look): brushed aluminium casing, aft closure holding a
 * black phenolic nozzle, phenolic liner with BATES grains and O-ring spacers, forward closure with
 * the delay grain.
 */
function reloadableMotor(ctx: PartContext, motor: THREE.Group) {
  const { layout, kit } = ctx;
  const Dm = layout.motorRadius * 2, Rm = layout.motorRadius, a = layout.motorAxial;
  const y0 = layout.motorBottomY, y1 = layout.motorTopY;
  const wc = Dm * 0.045, Rc = Rm - wc, Rl = Rc - Dm * 0.025, chamfer = Dm * 0.012;
  const flange = 0.05 * a, closureLength = 0.2 * a, rClosure = Dm * 0.36;
  const casing = kit.aluminium('#d3d6d9', 0.28, 1.6);
  const closures = kit.aluminium('#a9adb2', 0.34, 1.9);
  motor.add(sweep(ctx, 'motor-aft-closure', [p(rClosure, y0), p(Rm - chamfer, y0), p(Rm, y0 + chamfer), p(Rm, y0 + flange), p(Rc, y0 + flange), p(Rc, y0 + closureLength), p(rClosure, y0 + closureLength)], closures, { tileM: TILE.aluminium, radiusForUv: Rm }));
  motor.add(sweep(ctx, 'motor-casing', [p(Rc, y0 + flange), p(Rm, y0 + flange), p(Rm, y1 - chamfer), p(Rm - chamfer, y1), p(Rc, y1)], casing, { tileM: TILE.aluminium, radiusForUv: Rm }));
  const ln = 0.44 * a, re = layout.exitDiameterM / 2, rt = layout.throatRadius, rEntry = Dm * 0.3;
  const nozzle = matte('#151515', 0.5);
  motor.add(sweep(ctx, 'motor-nozzle', [p(re, y0), p(rClosure, y0), p(rClosure, y0 + closureLength), p(Rl, y0 + closureLength), p(Rl, y0 + ln), p(rEntry, y0 + ln), p(rt, y0 + 0.62 * ln), p(rt, y0 + 0.52 * ln)], nozzle, { segments: ctx.smallSegments * 2 }));
  const yForward = y1 - 0.24 * a;
  if (!ctx.cutaway) {
    motor.add(sweep(ctx, 'motor-grain-face', tubeProfile(0, Rl, y0 + ln, y0 + ln + 0.05 * a), matte('#24221f', 0.9), { segments: ctx.smallSegments }));
    return;
  }
  motor.add(sweep(ctx, 'motor-liner', tubeProfile(Rl, Rc, y0 + closureLength, yForward), matte('#7a5a3c', 0.62)));
  const rDelay = Dm * 0.12;
  motor.add(sweep(ctx, 'motor-forward-closure', [p(rDelay, yForward), p(Rc, yForward), p(Rc, y1), p(0, y1), p(0, yForward + 0.16 * a), p(rDelay, yForward + 0.16 * a)], closures, { tileM: TILE.aluminium, radiusForUv: Rc }));
  motor.add(sweep(ctx, 'motor-delay', tubeProfile(0, rDelay * 0.92, yForward + 0.01 * a, yForward + 0.16 * a), matte('#2c2723', 0.9), { segments: ctx.smallSegments }));
  const zoneStart = y0 + ln + 0.02 * a, zoneEnd = yForward - 0.02 * a, zone = zoneEnd - zoneStart;
  if (zone > 0.2 * a) {
    const count = Math.max(1, Math.min(7, Math.round(zone / (1.7 * Dm))));
    const spacer = 0.035 * a, grainLength = (zone - spacer * (count - 1)) / count;
    const grain = matte(propellantColour(ctx.designation), 0.82), oRing = matte('#0d0d0d', 0.6);
    for (let i = 0; i < count; i++) {
      const ya = zoneStart + i * (grainLength + spacer);
      motor.add(sweep(ctx, `motor-grain-${i + 1}`, tubeProfile(Dm * 0.14, Rl, ya, ya + grainLength), grain));
      if (i < count - 1) motor.add(sweep(ctx, `motor-o-ring-${i + 1}`, tubeProfile(Rl - Dm * 0.05, Rl, ya + grainLength, ya + grainLength + spacer), oRing, { segments: ctx.smallSegments * 2 }));
    }
  }
}

/** The motor as one group named 'motor', exactly motorDiameter × motorLength. */
export function buildMotor(ctx: PartContext) {
  const motor = new THREE.Group(); motor.name = 'motor';
  if (ctx.layout.tier === 'model') modelMotor(ctx, motor); else reloadableMotor(ctx, motor);
  return motor;
}

/** Motor mount tube, centring rings, engine block/hook (model) or retainer (mid/high power). */
export function buildMount(ctx: PartContext, parent: THREE.Group) {
  const { layout, kit } = ctx;
  const Dm = layout.motorRadius * 2, a = layout.motorAxial;
  if (layout.mountFits) {
    const tube = kit.kraft('#b8925f', '#f3e7d4', 0.5);
    parent.add(sweep(ctx, 'motor-mount-tube', tubeProfile(layout.mountInnerRadius, layout.mountOuterRadius, layout.mountBottomY, layout.mountTopY), tube, { tileM: TILE.kraft }));
    const ringMaterial = layout.tier === 'model' ? kit.kraft('#a98a62', '#d9c3a0', 0.9) : kit.plywood(false);
    const t = layout.ringThickness, aftRing = layout.tier === 'model' ? 0.004 : 0.003;
    const rings = [aftRing, layout.mountTopY - t].filter((y, i, all) => y > 0 && y + t <= layout.bodyLength && (i === 0 || y > all[0]! + t));
    rings.forEach((y, i) => parent.add(sweep(ctx, `centering-ring-${i + 1}`, tubeProfile(layout.mountOuterRadius, layout.innerRadius, y, y + t), ringMaterial, { tileM: layout.tier === 'model' ? TILE.kraft : TILE.plywood })));
    if (layout.tier === 'model' && ctx.cutaway && layout.mountTopY > layout.motorTopY) {
      parent.add(sweep(ctx, 'engine-block', tubeProfile(layout.motorRadius * 0.55, layout.mountInnerRadius, layout.motorTopY, Math.min(layout.mountTopY, layout.motorTopY + 0.25 * a)), tube, { tileM: TILE.kraft }));
    }
  }
  if (layout.hook) {
    // Spring-steel engine hook along the mount tube, latched over the motor's aft edge.
    const steel = metal('#b9bdc0', 0.32), { thicknessM: t, widthM: w, angle } = layout.hook;
    const r = layout.mountFits ? layout.mountOuterRadius : layout.motorRadius;
    const top = Math.min(layout.motorBottomY + (layout.motorTopY - layout.motorBottomY) * 0.6, layout.bodyLength * 0.9);
    const strip = new THREE.Mesh(new THREE.BoxGeometry(t, top - (layout.motorBottomY - t), w), steel);
    strip.name = 'engine-hook'; parent.add(placeRadial(strip, angle, r + t / 2, (top + layout.motorBottomY - t) / 2));
    const inner = layout.motorRadius - Dm * 0.1;
    const tab = new THREE.Mesh(new THREE.BoxGeometry(r + t - inner, t, w), steel);
    tab.name = 'engine-hook-tab'; parent.add(placeRadial(tab, angle, (r + t + inner) / 2, layout.motorBottomY - t / 2));
  }
  const retainer = layout.retainer;
  if (retainer) {
    const anodised = kit.aluminium(layout.tier === 'mid' ? '#c7a34f' : '#3157b0', 0.3, 1.7);
    const chamfer = Dm * 0.015, Rr = retainer.bodyOuterRadius, Rc = retainer.capOuterRadius;
    parent.add(sweep(ctx, 'motor-retainer', [p(layout.mountOuterRadius, retainer.bodyBottomY), p(Rr - chamfer, retainer.bodyBottomY), p(Rr, retainer.bodyBottomY + chamfer), p(Rr, retainer.bodyTopY), p(layout.mountOuterRadius, retainer.bodyTopY)], anodised, { tileM: TILE.aluminium, radiusForUv: Rr }));
    parent.add(sweep(ctx, 'motor-retainer-cap', [
      p(retainer.lipInnerRadius, retainer.capFaceY), p(Rc - chamfer, retainer.capFaceY), p(Rc, retainer.capFaceY + chamfer), p(Rc, retainer.bodyBottomY),
      p(retainer.capInnerRadius, retainer.bodyBottomY), p(retainer.capInnerRadius, retainer.lipTopY), p(retainer.lipInnerRadius, retainer.lipTopY),
    ], anodised, { tileM: TILE.aluminium, radiusForUv: Rc }));
  }
}

/** Paper launch lug (rod) or two Delrin rail buttons, at layout.railAngle. */
export function buildGuides(ctx: PartContext, parent: THREE.Group, lugMaterial: THREE.Material) {
  const { layout } = ctx, guide = layout.guide, angle = layout.railAngle;
  if (guide.kind === 'rod') {
    const lug = sweep(ctx, 'launch-lug', tubeProfile(guide.lugInnerRadiusM, guide.lugOuterRadiusM, guide.lugBottomY, guide.lugTopY), lugMaterial, { cut: false, segments: ctx.smallSegments });
    lug.position.set(Math.cos(angle) * layout.railOffsetM, 0, Math.sin(angle) * layout.railOffsetM);
    parent.add(lug);
    return;
  }
  const b = guide.button, chamfer = b.flangeRadiusM * 0.12, top = b.baseM + b.neckM + b.headM;
  const profile = [
    p(0, 0), p(b.flangeRadiusM, 0), p(b.flangeRadiusM, b.baseM - chamfer), p(b.flangeRadiusM - chamfer, b.baseM), p(b.neckRadiusM, b.baseM),
    p(b.neckRadiusM, b.baseM + b.neckM), p(b.flangeRadiusM - chamfer, b.baseM + b.neckM), p(b.flangeRadiusM, b.baseM + b.neckM + chamfer),
    p(b.flangeRadiusM, top - chamfer), p(b.flangeRadiusM - chamfer, top), p(0, top),
  ];
  const plastic = delrin(), screwMaterial = metal('#c3c6c9', 0.3);
  const screwRadius = b.neckRadiusM * 0.75, screwHeight = b.headM * 0.35;
  const sink = b.flangeRadiusM ** 2 / (2 * Math.max(layout.radius, b.flangeRadiusM));
  guide.buttonYs.forEach((y, i) => {
    const button = new THREE.Group(); button.name = `rail-button-${i + 1}`;
    button.add(sweep(ctx, 'rail-button-body', profile, plastic, { cut: false, segments: ctx.smallSegments }));
    const screw = sweep(ctx, 'rail-button-screw', [p(0, top), p(screwRadius, top), p(screwRadius * 0.9, top + screwHeight * 0.6), p(screwRadius * 0.55, top + screwHeight), p(0, top + screwHeight)], screwMaterial, { cut: false, segments: ctx.smallSegments });
    button.add(screw);
    // Spool axis (local +Y) points radially outward; the base sits on the curved tube.
    button.position.set(Math.cos(angle) * (layout.radius - sink), y, Math.sin(angle) * (layout.radius - sink));
    button.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle)));
    parent.add(button);
  });
}
