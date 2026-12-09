import type { DeviceHints } from './quality.js';

/** Reads the browser signals defaultQuality() uses. Kept out of quality.ts so that stays Node-testable. */
export function deviceHints(): DeviceHints {
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return {
    coarsePointer: window.matchMedia('(pointer: coarse)').matches,
    screenMinPx: Math.min(window.screen.width, window.screen.height),
    deviceMemoryGb: typeof memory === 'number' ? memory : null,
    hardwareConcurrency: navigator.hardwareConcurrency || null,
  };
}
