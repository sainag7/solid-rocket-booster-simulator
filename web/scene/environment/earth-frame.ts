import * as THREE from 'three';

/**
 * Where the pad sits on the Blue Marble texture: rural West Virginia, chosen because the
 * texture is deep green there (matching the grass) and the Atlantic coast is in view from 100 km.
 */
export const PAD_LATITUDE_DEG = 38.2;
export const PAD_LONGITUDE_DEG = -80.4;

/**
 * Rotation from surface-local directions (x east, y up, z south, as seen from the Earth's
 * centre) to Earth-fixed coordinates (z through the north pole, x through 0° longitude).
 * The ground and globe shaders use it to look up the same equirectangular texel.
 */
export function earthFrame(latitudeDeg = PAD_LATITUDE_DEG, longitudeDeg = PAD_LONGITUDE_DEG) {
  const phi = THREE.MathUtils.degToRad(latitudeDeg), lambda = THREE.MathUtils.degToRad(longitudeDeg);
  const up = new THREE.Vector3(Math.cos(phi) * Math.cos(lambda), Math.cos(phi) * Math.sin(lambda), Math.sin(phi));
  const east = new THREE.Vector3(-Math.sin(lambda), Math.cos(lambda), 0);
  const south = new THREE.Vector3(Math.sin(phi) * Math.cos(lambda), Math.sin(phi) * Math.sin(lambda), -Math.cos(phi));
  return new THREE.Matrix3().set(
    east.x, up.x, south.x,
    east.y, up.y, south.y,
    east.z, up.z, south.z,
  );
}

/** GLSL: Earth-fixed unit vector to equirectangular UV (u = 0 at 180° W, v = 1 at the north pole). */
export const EQUIRECT_GLSL = /* glsl */`
vec2 envEquirectUv(vec3 e) {
  return vec2(atan(e.y, e.x) * 0.15915494309 + 0.5, asin(clamp(e.z, -1.0, 1.0)) * 0.31830988618 + 0.5);
}`;
