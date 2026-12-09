/** Visual reference scenery only; these cloud layers do not affect flight physics. */
export const CLOUD_LAYERS = [
  { baseM: 750, depthM: 180, label: 'Lower clouds' },
  { baseM: 3000, depthM: 350, label: 'Higher clouds' },
] as const;
export const SPACE_REFERENCE_M = 100000;
export type CameraMode = 'landscape' | 'closeup';
const smooth = (a: number, b: number, value: number) => {
  const t = Math.max(0, Math.min(1, (value - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** sceneryAt(altitude).skyDarkness without allocating, for per-frame use. */
export function skyDarknessAt(altitudeM: number) {
  return smooth(12000, 85000, Math.max(0, Number.isFinite(altitudeM) ? altitudeM : 0));
}
export interface Scenery { skyDarkness: number; starsOpacity: number; atmosphereOpacity: number; label: string }
/** Altitude-driven sky, stars and atmosphere; pass `out` to reuse an object in a render loop. */
export function sceneryAt(altitudeM: number, out: Scenery = { skyDarkness: 0, starsOpacity: 0, atmosphereOpacity: 0, label: '' }): Scenery {
  const altitude = Math.max(0, Number.isFinite(altitudeM) ? altitudeM : 0);
  out.skyDarkness = skyDarknessAt(altitude);
  out.starsOpacity = smooth(35000, SPACE_REFERENCE_M, altitude);
  out.atmosphereOpacity = smooth(15000, 65000, altitude);
  out.label = altitude < 8 ? 'Launch field' : altitude < 100 ? 'Above the treetops' : altitude < 750 ? 'Below the clouds' :
      altitude < 930 ? 'Through lower clouds' : altitude < 3000 ? 'Above lower clouds' : altitude < 3350 ? 'Through higher clouds' :
      altitude < 12000 ? 'Above the cloud layers' : altitude < SPACE_REFERENCE_M ? 'Upper atmosphere' : 'Beyond the 100 km space reference';
  return out;
}
export interface CameraFraming { targetY: number; distance: number }
/** Orbit target height and camera distance; pass `out` to reuse an object in a render loop. */
export function cameraFrame(altitudeM: number, rocketExtentM: number, centerY: number, aspect: number, mode: CameraMode, out: CameraFraming = { targetY: 0, distance: 0 }): CameraFraming {
  const altitude = Math.max(0, altitudeM);
  const extent = Math.max(0.01, rocketExtentM);
  const closeDistance = extent * 3.5;
  // Leave space for controls and reference scenery, including on narrow viewports.
  const aspectAllowance = Math.max(1, 0.9 / Math.max(0.25, aspect));
  if (mode === 'closeup') { out.targetY = centerY; out.distance = closeDistance * aspectAllowance; }
  else { out.targetY = centerY - altitude * 0.5; out.distance = Math.max(4, closeDistance, (altitude + extent) * 2.7) * aspectAllowance; }
  return out;
}
export function altitudeLabel(metres: number) {
  return metres >= 1000 ? `${(metres / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })} km` : `${metres.toLocaleString('en-US', { maximumFractionDigits: 0 })} m`;
}
