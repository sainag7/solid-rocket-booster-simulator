import type { Configuration } from '../../configuration.js';

/**
 * Build style per motor class. Every dimension stays driven by the editor at true metre scale;
 * the tier only picks materials and hardware that real rockets of that class use:
 *
 * - A–D `model` (Estes-style): spiral-wound paper body tube under gloss paint, injection-moulded
 *   plastic nose cone, painted balsa fins with wood-glue fillets, paper launch lug riding a 1/8"
 *   rod (3/16" for D), kraft-paper motor casing with a printed label band, clay nozzle and cap,
 *   black-powder grain, steel engine hook, cardboard centring rings.
 * - E–G `mid` (mid power): painted phenolic airframe with a coupler seam, plastic nose cone,
 *   varnished birch-plywood fins with epoxy fillets, kraft motor mount tube with plywood rings,
 *   aluminium reloadable casing (AeroTech RMS look) held by a screw-on anodised retainer, black
 *   phenolic nozzle, Delrin rail buttons on a 1010 rail.
 * - H–O `high` (high power): painted fibreglass airframe with a coupler seam, fibreglass nose
 *   with a machined aluminium tip, painted G10 fins with large epoxy fillets, reloadable casing
 *   in a retainer, Delrin buttons on a 1010 rail for H–I and a 1515 rail for J–O.
 */
export type BuildTier = 'model' | 'mid' | 'high';

const CLASSES = 'ABCDEFGHIJKLMNO';
export function buildTier(impulseClass: string): BuildTier {
  const index = CLASSES.indexOf(impulseClass);
  return index >= 0 && index <= 3 ? 'model' : index >= 4 && index <= 6 ? 'mid' : 'high';
}

/** Simplified 80/20-style T-slot rail: square section with four T-slots and a central bore. */
export interface RailProfile {
  readonly name: '1010' | '1515';
  readonly widthM: number;
  /** Slot opening at the face. */
  readonly openingM: number;
  /** Lip thickness between the face and the wider cavity. */
  readonly lipM: number;
  readonly cavityHalfWidthM: number;
  /** Cavity depth behind the lip. */
  readonly cavityDepthM: number;
  readonly boreRadiusM: number;
}
/** Spool-shaped Delrin rail button; its axis points radially out of the body tube. */
export interface ButtonSize {
  readonly flangeRadiusM: number;
  readonly neckRadiusM: number;
  /** Base flange against the body tube. */
  readonly baseM: number;
  /** Neck through the slot opening. */
  readonly neckM: number;
  /** Head flange inside the slot cavity. */
  readonly headM: number;
  /** Clearance between the base flange and the rail face. */
  readonly standoffM: number;
}

export const RAIL_1010: RailProfile = { name: '1010', widthM: 0.0254, openingM: 0.0066, lipM: 0.0022, cavityHalfWidthM: 0.0058, cavityDepthM: 0.0042, boreRadiusM: 0.0026 };
export const RAIL_1515: RailProfile = { name: '1515', widthM: 0.0381, openingM: 0.0082, lipM: 0.003, cavityHalfWidthM: 0.009, cavityDepthM: 0.006, boreRadiusM: 0.0035 };
export const BUTTON_1010: ButtonSize = { flangeRadiusM: 0.0056, neckRadiusM: 0.003, baseM: 0.0024, neckM: 0.0032, headM: 0.0022, standoffM: 0.0006 };
export const BUTTON_1515: ButtonSize = { flangeRadiusM: 0.0084, neckRadiusM: 0.0037, baseM: 0.0032, neckM: 0.004, headM: 0.0032, standoffM: 0.0006 };

export type RailGuide =
  | { readonly kind: 'rod'; readonly rodRadiusM: number; readonly lugInnerRadiusM: number; readonly lugOuterRadiusM: number; readonly lugBottomY: number; readonly lugTopY: number }
  | { readonly kind: 'rail'; readonly profile: RailProfile; readonly button: ButtonSize; readonly buttonYs: readonly [number, number] };

export interface RetainerLayout {
  /** Anodised retainer body glued on the motor tube, below the airframe. */
  readonly bodyBottomY: number;
  readonly bodyTopY: number;
  readonly bodyOuterRadius: number;
  /** Screw-on cap; its lip holds the motor's aft closure flange. */
  readonly capFaceY: number;
  readonly capOuterRadius: number;
  readonly lipTopY: number;
  readonly lipInnerRadius: number;
  readonly capInnerRadius: number;
}

export interface RocketLayout {
  readonly tier: BuildTier;
  readonly radius: number;
  readonly wall: number;
  readonly innerRadius: number;
  readonly bodyLength: number;
  readonly noseLength: number;
  /** Axial unit for motor hardware: the motor diameter, shrunk for very short custom motors. */
  readonly motorAxial: number;
  readonly motorRadius: number;
  readonly motorBottomY: number;
  readonly motorTopY: number;
  /** Nozzle exit plane, flush with the motor's aft end. */
  readonly nozzleExitY: number;
  readonly exitDiameterM: number;
  readonly throatRadius: number;
  readonly mountInnerRadius: number;
  readonly mountOuterRadius: number;
  readonly mountBottomY: number;
  readonly mountTopY: number;
  /** False when a custom motor leaves no room for a mount tube inside the body. */
  readonly mountFits: boolean;
  readonly ringThickness: number;
  readonly retainer: RetainerLayout | null;
  /** Estes engine hook: thickness and the angle (atan2(z, x)) it sits at. */
  readonly hook: { readonly angle: number; readonly thicknessM: number; readonly widthM: number } | null;
  readonly guide: RailGuide;
  /** atan2(z, x) of the lug/buttons and the rod/rail centreline. */
  readonly railAngle: number;
  readonly railOffsetM: number;
  /** atan2(z, x) the body decals face (the default camera side). */
  readonly decalAngle: number;
  /** Cut-away wedge for internals: the solid spans [cutStart, cutStart + cutLength]. */
  readonly cutStart: number;
  readonly cutLength: number;
  readonly finThickness: number;
  readonly finAngles: readonly number[];
  readonly finBottomY: number;
  readonly finTopY: number;
  readonly finOuterRadius: number;
  /** Lowest point of the vehicle (motor hardware or fins). */
  readonly lowestY: number;
  /** Coupler seam height on mid/high airframes, or null. */
  readonly couplerY: number | null;
}

/** Azimuth (atan2(z, x)) of the runtime's default camera direction (1.7, 0.7, 3). */
export const CAMERA_AZIMUTH = Math.atan2(3, 1.7);
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const wrapAngle = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

/** Fin i sits at azimuth i·2π/n; the guide sits on the fin bisector nearest a side-on view. */
function railAngleFor(finCount: number) {
  const target = CAMERA_AZIMUTH + Math.PI / 2;
  let best = Math.PI / finCount, bestDiff = Infinity;
  for (let k = 0; k < finCount; k++) {
    const angle = wrapAngle((2 * k + 1) * Math.PI / finCount);
    const diff = Math.abs(wrapAngle(angle - target));
    if (diff < bestDiff - 1e-9) { best = angle; bestDiff = diff; }
  }
  return best;
}

export function rocketLayout(c: Configuration): RocketLayout {
  const tier = buildTier(c.impulseClass);
  const classIndex = CLASSES.indexOf(c.impulseClass);
  const radius = c.bodyDiameterM / 2;
  const wall = Math.max(0.0003, c.bodyDiameterM * (tier === 'model' ? 0.012 : tier === 'mid' ? 0.025 : 0.03));
  const innerRadius = radius - wall;
  const Dm = c.motorDiameterM, Rm = Dm / 2, Lm = c.motorLengthM;
  const model = tier === 'model';
  const motorAxial = Math.min(Dm, Lm / (model ? 2.5 : 3));

  let motorBottomY: number, exitDiameterM: number, throatRadius: number, retainer: RetainerLayout | null = null;
  const mountInnerRadius = Rm + Math.max(model ? 0.0002 : 0.0003, Dm * (model ? 0.01 : 0.008));
  const mountOuterRadius = mountInnerRadius + Math.max(0.0004, Dm * (model ? 0.03 : 0.035));
  let mountBottomY: number;
  if (model) {
    // Estes motors stand about 6 mm proud of the mount so the engine hook can latch over them.
    motorBottomY = -Math.min(0.006, Dm * 0.35, Lm * 0.2);
    exitDiameterM = Dm * 0.33; throatRadius = Dm * 0.085;
    mountBottomY = 0;
  } else {
    const a = motorAxial;
    const capFaceY = -0.36 * a, lip = 0.06 * a;
    motorBottomY = capFaceY + lip;
    exitDiameterM = Dm * 0.46; throatRadius = Dm * 0.1;
    mountBottomY = -0.14 * a;
    const bodyOuterRadius = mountOuterRadius + Dm * 0.065;
    retainer = {
      bodyBottomY: -0.14 * a, bodyTopY: 0, bodyOuterRadius,
      capFaceY, capOuterRadius: bodyOuterRadius - Dm * 0.006, lipTopY: capFaceY + lip,
      lipInnerRadius: Rm - Dm * 0.07, capInnerRadius: Rm + Dm * 0.015,
    };
  }
  const motorTopY = motorBottomY + Lm;
  const mountTopY = Math.max(mountBottomY + 0.001, Math.min(motorTopY + motorAxial * (model ? 0.3 : 0.2), c.bodyLengthM * 0.96));
  const mountFits = mountOuterRadius < innerRadius - 0.0002 && mountTopY > 0.002;
  const ringThickness = model ? Math.max(0.0008, Math.min(0.0016, c.bodyDiameterM * 0.04)) : Math.max(0.003, Math.min(0.0125, Dm * 0.06));

  const railAngle = railAngleFor(c.finCount);
  let guide: RailGuide, railOffsetM: number;
  if (model) {
    // 1/8" rod for A–C, 3/16" for the heavier D rockets; a rolled-paper lug with a 0.5 mm wall.
    const rodRadiusM = classIndex === 3 ? 0.0047625 / 2 : 0.003175 / 2;
    const lugInnerRadiusM = rodRadiusM + (classIndex === 3 ? 0.0004 : 0.0003);
    const lugOuterRadiusM = lugInnerRadiusM + 0.0005;
    const lugLength = Math.min(clamp(c.bodyLengthM * 0.12, 0.02, 0.064), c.bodyLengthM * 0.8);
    const lugCentre = clamp(c.bodyLengthM * 0.42, lugLength / 2, c.bodyLengthM - lugLength / 2);
    guide = { kind: 'rod', rodRadiusM, lugInnerRadiusM, lugOuterRadiusM, lugBottomY: lugCentre - lugLength / 2, lugTopY: lugCentre + lugLength / 2 };
    railOffsetM = radius + lugOuterRadiusM;
  } else {
    const large = classIndex >= CLASSES.indexOf('J');
    const profile = large ? RAIL_1515 : RAIL_1010, button = large ? BUTTON_1515 : BUTTON_1010;
    const aft = clamp(c.bodyLengthM * 0.06, Math.min(button.flangeRadiusM + 0.004, c.bodyLengthM * 0.2), c.bodyLengthM * 0.4);
    const forward = Math.max(aft + button.flangeRadiusM * 3, c.bodyLengthM * 0.55);
    guide = { kind: 'rail', profile, button, buttonYs: [aft, Math.min(forward, c.bodyLengthM * 0.97)] };
    railOffsetM = radius + button.baseM + button.standoffM + profile.widthM / 2;
  }

  const finTopY = c.finOffsetM + c.finRootM;
  const finBottomY = Math.min(c.finOffsetM, c.finOffsetM + c.finRootM - c.finSweepM - c.finTipM);
  const finThickness = clamp(c.bodyDiameterM * (model ? 0.055 : tier === 'mid' ? 0.06 : 0.05), 0.0008, 0.03);
  const finAngles = Array.from({ length: c.finCount }, (_, i) => i * Math.PI * 2 / c.finCount);
  const hookThickness = 0.0006;
  const hook = model ? { angle: wrapAngle(railAngle + Math.PI), thicknessM: hookThickness, widthM: Math.max(0.001, Math.min(0.003, Dm * 0.17)) } : null;
  const hardwareLowest = retainer ? retainer.capFaceY : motorBottomY - hookThickness;
  const cutWidth = THREE_QUARTER_WEDGE;
  return {
    tier, radius, wall, innerRadius, bodyLength: c.bodyLengthM, noseLength: c.noseLengthM,
    motorAxial, motorRadius: Rm, motorBottomY, motorTopY, nozzleExitY: motorBottomY, exitDiameterM, throatRadius,
    mountInnerRadius, mountOuterRadius, mountBottomY, mountTopY, mountFits, ringThickness, retainer, hook,
    guide, railAngle, railOffsetM, decalAngle: CAMERA_AZIMUTH,
    cutStart: CAMERA_AZIMUTH + cutWidth / 2, cutLength: Math.PI * 2 - cutWidth,
    finThickness, finAngles, finBottomY, finTopY, finOuterRadius: radius + c.finSpanM,
    lowestY: Math.min(hardwareLowest, finBottomY, 0),
    couplerY: tier === 'model' ? null : c.bodyLengthM * 0.66,
  };
}
/** Width of the wedge removed from internals in cut-away mode, centred on the default camera. */
const THREE_QUARTER_WEDGE = Math.PI * 0.6;

/** Short motor code for decals: '21062O3400-P' → 'O3400', 'C6' → 'C6'. */
export function shortDesignation(designation: string) {
  return /[A-O]\d+[A-Z]*/.exec(designation)?.[0] ?? designation;
}
