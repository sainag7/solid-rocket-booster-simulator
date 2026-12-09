import type { MotorLookInput } from '../contracts.js';

/**
 * Exhaust appearance per propellant family. Pure and DOM-free (tested in Node).
 *
 * Sources (fetched December 2026):
 * - AeroTech White Lightning, G79-7W LMS kit page: "bright white flame with lots of dense white smoke".
 *   https://aerotech-rocketry.com/products/product_699cb2cf-cf15-88bb-de37-63792c523ec9
 * - AeroTech Blue Thunder, Enerjet G80-10T page: "bright violet-blue flame with a minimum of exhaust smoke".
 *   https://aerotech-rocketry.com/products/product_bea030f5-871e-61ef-1279-45a2bbebbd87
 * - Estes motors are black powder; the delay grain burns after the propellant "producing tracking smoke".
 *   https://edu.estesrockets.com/blogs/teacher-tips/what-is-a-model-rocket-engine
 * - Potassium-nitrate propellant smoke is potassium carbonate and "dense white smoke" (Nakka). Black powder is
 *   also a potassium-nitrate mixture, so a dense grey-white cloud is the expected appearance; Estes publishes no
 *   flame-colour statement, so the orange-yellow flame is a generic hot-particle (charcoal) flame, not a sourced claim.
 *   https://www.nakka-rocketry.net/smoke.html
 * - Coarse charcoal in black powder gives a spark trail (Wikipedia, Black powder rocket motor); Estes does not
 *   document how much, so the sparks are kept sparse.
 *   https://en.wikipedia.org/wiki/Black_powder_rocket_motor
 * - Everything else is a GENERIC ammonium-perchlorate composite look: AeroTech F52C ('C', Classic; no AeroTech
 *   page could be opened), Cesaroni 21062O3400-P (its RASP header says "O3400-IM", Imax; no manufacturer
 *   description found), and synthesized grain-geometry motors (no manufacturer propellant at all).
 *
 * The luminance numbers drive the exhaust light only; they are order-of-magnitude estimates, not measurements.
 */
export type PropellantFamily = 'black-powder' | 'white-lightning' | 'blue-thunder' | 'generic-composite';

export interface PropellantLook {
  readonly family: PropellantFamily;
  /** Short human label, e.g. 'White Lightning (AeroTech)'. */
  readonly label: string;
  /** sRGB hex of the hottest, innermost flame. */
  readonly flameCore: string;
  /** sRGB hex of the outer plume. */
  readonly flameEdge: string;
  /** HDR multiplier: the flame core renders at roughly brightness × core colour (values above 1 bloom). */
  readonly brightness: number;
  /** Visible flame length relative to the generic composite at the same thrust and exit diameter. */
  readonly flameLength: number;
  /** 0..1: how much the flame body hides what is behind it (soot and hot particles). */
  readonly flameOpacity: number;
  /** 0..1 strength of faint shock diamonds in high-thrust plumes (0 = none). */
  readonly shockDiamonds: number;
  readonly sparks: boolean;
  /** sRGB hex albedo of the smoke. */
  readonly smokeColor: string;
  /** Peak opacity of one fresh smoke puff. */
  readonly smokeOpacity: number;
  /** 0..1 relative smoke production; scales puff growth and the pad cloud. */
  readonly smokeDensity: number;
  /** Seconds until a puff has fully faded. */
  readonly smokeLifetimeS: number;
  /** sRGB hex colour of the exhaust point light. */
  readonly lightColor: string;
  /** Approximate flame luminance, cd/m², for the exhaust light (order-of-magnitude estimate). */
  readonly flameLuminanceCdM2: number;
  readonly sources: readonly string[];
}

const AEROTECH_W = 'https://aerotech-rocketry.com/products/product_699cb2cf-cf15-88bb-de37-63792c523ec9';
const AEROTECH_T = 'https://aerotech-rocketry.com/products/product_bea030f5-871e-61ef-1279-45a2bbebbd87';
const ESTES = 'https://edu.estesrockets.com/blogs/teacher-tips/what-is-a-model-rocket-engine';
const NAKKA = 'https://www.nakka-rocketry.net/smoke.html';
const BP_WIKI = 'https://en.wikipedia.org/wiki/Black_powder_rocket_motor';

export const PROPELLANT_LOOKS: Readonly<Record<PropellantFamily, PropellantLook>> = {
  'black-powder': {
    family: 'black-powder', label: 'Black powder (Estes)',
    flameCore: '#fff0c2', flameEdge: '#ff7b24', brightness: 5, flameLength: 0.75, flameOpacity: 0.3,
    shockDiamonds: 0, sparks: true,
    smokeColor: '#e6e3dc', smokeOpacity: 0.75, smokeDensity: 1, smokeLifetimeS: 30,
    lightColor: '#ffb066', flameLuminanceCdM2: 2e5, sources: [ESTES, NAKKA, BP_WIKI],
  },
  'white-lightning': {
    family: 'white-lightning', label: 'White Lightning (AeroTech)',
    flameCore: '#ffffff', flameEdge: '#fff1dc', brightness: 9, flameLength: 1.15, flameOpacity: 0.22,
    shockDiamonds: 0.25, sparks: false,
    smokeColor: '#f1f1ee', smokeOpacity: 0.72, smokeDensity: 1, smokeLifetimeS: 40,
    lightColor: '#fff3e2', flameLuminanceCdM2: 1.5e6, sources: [AEROTECH_W],
  },
  'blue-thunder': {
    family: 'blue-thunder', label: 'Blue Thunder (AeroTech)',
    flameCore: '#efeaff', flameEdge: '#6b58ff', brightness: 4, flameLength: 0.9, flameOpacity: 0.06,
    shockDiamonds: 0.6, sparks: false,
    smokeColor: '#e4e4e2', smokeOpacity: 0.2, smokeDensity: 0.22, smokeLifetimeS: 9,
    lightColor: '#b8adff', flameLuminanceCdM2: 1.5e5, sources: [AEROTECH_T],
  },
  'generic-composite': {
    family: 'generic-composite', label: 'Generic composite (APCP)',
    flameCore: '#fff6e0', flameEdge: '#ffa645', brightness: 6, flameLength: 1, flameOpacity: 0.18,
    shockDiamonds: 0.35, sparks: false,
    smokeColor: '#ecebe7', smokeOpacity: 0.42, smokeDensity: 0.6, smokeLifetimeS: 25,
    lightColor: '#ffd3a3', flameLuminanceCdM2: 5e5, sources: [],
  },
};

/** Propellant letters after the average thrust in an AeroTech designation, e.g. 'H128W' → 'W'. */
function aeroTechPropellant(motorName: string): string | null {
  const designation = motorName.trim().split(/\s+/).at(-1) ?? '';
  const match = /^[A-O]\d+([A-Z]+)/i.exec(designation);
  return match?.[1]?.toUpperCase() ?? null;
}

export function propellantFamily(input: MotorLookInput): PropellantFamily {
  if (input.synthesized) return 'generic-composite';
  const name = input.motorName.trim();
  if (/^estes\b/i.test(name)) return 'black-powder';
  if (/^aerotech\b/i.test(name)) {
    const letters = aeroTechPropellant(name);
    if (letters === 'W') return 'white-lightning';
    if (letters === 'T') return 'blue-thunder';
  }
  return 'generic-composite';
}

export function propellantLook(input: MotorLookInput): PropellantLook {
  return PROPELLANT_LOOKS[propellantFamily(input)];
}
