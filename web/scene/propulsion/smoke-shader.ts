import { PREMULTIPLIED_FOG_GLSL } from './noise-glsl.js';

/**
 * Instanced smoke billboards. instanceMatrix carries the puff centre (translation) and radius (uniform scale);
 * aParams = (opacity, rotation, stretch, exhaust irradiance / π); aExtra = (tint, shade, atlas tile, unused).
 * Quads face the camera and elongate along the projected world-up axis (the trail). Lighting: half-Lambert sun
 * on a per-pixel pseudo-normal (sphere + atlas bump) plus hemispheric ambient and the exhaust light.
 * Output is premultiplied alpha.
 */
export const SMOKE_VERTEX = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
attribute vec4 aParams;
attribute vec4 aExtra;
uniform vec2 uResolution;
uniform float uMinPixels;
varying vec2 vQuad;
varying vec2 vRot;
varying vec2 vRotCS;
varying vec2 vTileOrigin;
varying float vOpacity;
varying float vGlow;
varying vec2 vExtra;
varying vec3 vRight;
varying vec3 vUp;
varying vec3 vViewPos;
varying float vRadius;
varying float vWorldY;
void main() {
  vec4 worldCenter = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  float radius = length(instanceMatrix[0].xyz);
  vec4 mvCenter = viewMatrix * worldCenter;
  vec3 axis = (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;
  float axisLength = length(axis.xy);
  vec2 up2 = axisLength > 1e-4 ? axis.xy / axisLength : vec2(0.0, 1.0);
  vec2 right2 = vec2(up2.y, -up2.x);
  float stretch = 1.0 + (aParams.z - 1.0) * axisLength;
  // Keep distant trails at least uMinPixels wide; lower opacity so coverage is conserved.
  float pixels = radius * projectionMatrix[1][1] * 0.5 * uResolution.y / max(-mvCenter.z, 1e-6);
  float grow = max(1.0, uMinPixels / max(pixels, 1e-6));
  float rx = radius * grow;
  float ry = radius * stretch * grow;
  vec3 offset = vec3(right2 * position.x * rx + up2 * position.y * ry, 0.0);
  vec4 mvPosition = vec4(mvCenter.xyz + offset, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
  #include <fog_vertex>
  float c = cos(aParams.y);
  float s = sin(aParams.y);
  vRotCS = vec2(c, s);
  vRot = mat2(c, s, -s, c) * position.xy;
  float tile = aExtra.z;
  vTileOrigin = vec2(mod(tile, 2.0), floor(tile / 2.0)) * 0.5;
  vQuad = position.xy;
  vOpacity = aParams.x / (grow * grow);
  vGlow = aParams.w;
  vExtra = aExtra.xy;
  vRight = vec3(right2, 0.0);
  vUp = vec3(up2, 0.0);
  vViewPos = mvPosition.xyz;
  vRadius = rx;
  vWorldY = worldCenter.y + (vec4(offset, 0.0) * viewMatrix).y;
}
`;

export const SMOKE_FRAGMENT = /* glsl */ `
#include <common>
#include <packing>
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>
uniform sampler2D uMap;
uniform vec3 uSmokeColor;
uniform vec3 uDustColor;
uniform vec3 uSunDirection;
uniform vec3 uSunRadiance;
uniform vec3 uSkyAmbient;
uniform vec3 uGroundAmbient;
uniform vec3 uGlowColor;
uniform float uGroundScene;
uniform sampler2D uDepth;
uniform float uSoft;
uniform vec2 uResolution;
uniform float uNear;
uniform float uFar;
varying vec2 vQuad;
varying vec2 vRot;
varying vec2 vRotCS;
varying vec2 vTileOrigin;
varying float vOpacity;
varying float vGlow;
varying vec2 vExtra;
varying vec3 vRight;
varying vec3 vUp;
varying vec3 vViewPos;
varying float vRadius;
varying float vWorldY;
void main() {
  #include <logdepthbuf_fragment>
  if (max(abs(vRot.x), abs(vRot.y)) > 1.0) discard;
  vec4 tex = texture2D(uMap, vTileOrigin + (vRot * 0.5 + 0.5) * 0.5);
  float density = tex.r;
  float alpha = density * vOpacity;
  // Fade where the billboard meets the ground plane (works in both depth modes).
  alpha *= smoothstep(0.0, vRadius * 0.6, vWorldY - uGroundScene);
  if (uSoft > 0.5) {
    float sceneZ = perspectiveDepthToViewZ(texture2D(uDepth, gl_FragCoord.xy / uResolution).x, uNear, uFar);
    alpha *= smoothstep(0.0, vRadius * 0.8, vViewPos.z - sceneZ);
  }
  // Fade puffs that the camera is inside of instead of showing a flat card.
  alpha *= smoothstep(vRadius * 0.25, vRadius * 1.25, -vViewPos.z);
  if (alpha < 0.002) discard;

  vec3 sunView = normalize((viewMatrix * vec4(uSunDirection, 0.0)).xyz);
  vec2 bump = (tex.gb - 0.5) * 2.0;
  bump = mat2(vRotCS.x, -vRotCS.y, vRotCS.y, vRotCS.x) * bump;
  float rr = min(dot(vQuad, vQuad), 1.0);
  vec3 normal = normalize(vRight * (vQuad.x + bump.x * 0.6) + vUp * (vQuad.y + bump.y * 0.6) + vec3(0.0, 0.0, 1.2 * sqrt(1.0 - rr)));
  float wrap = 0.5 + 0.5 * dot(normal, sunView);
  float selfShadow = mix(1.0, 0.75, clamp(density * vOpacity * 1.5, 0.0, 1.0));
  // Forward scattering when the sun is behind thin smoke.
  float cosTheta = dot(normalize(vViewPos), sunView);
  float forward = pow(max(cosTheta, 0.0), 6.0) * (1.0 - clamp(density * vOpacity, 0.0, 1.0)) * 0.8;
  vec3 worldNormal = inverseTransformDirection(normal, viewMatrix);
  vec3 ambient = mix(uGroundAmbient, uSkyAmbient, 0.5 + 0.5 * worldNormal.y);
  vec3 albedo = mix(uSmokeColor, uDustColor, vExtra.x) * (0.88 + 0.24 * vExtra.y);
  vec3 radiance = albedo * (uSunRadiance * (wrap * wrap * selfShadow + forward) + ambient * (0.75 + 0.25 * selfShadow) + uGlowColor * vGlow * (0.5 + 0.5 * density));
  // Tone map the straight colour, then premultiply. Both chunks only act when drawing straight to the
  // canvas (Low without reversed-Z); into the linear HDR target they are no-ops and the output pass does it.
  gl_FragColor = vec4(radiance, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor.rgb *= gl_FragColor.a;
  ${PREMULTIPLIED_FOG_GLSL}
}
`;
