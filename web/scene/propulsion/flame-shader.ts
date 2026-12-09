import { NOISE_GLSL, PREMULTIPLIED_FOG_GLSL } from './noise-glsl.js';

/**
 * Ray-marched exhaust flame inside a bounding cylinder. Flame space: metres, origin at the nozzle exit,
 * -Y down the exhaust (the mesh is a unit cylinder y∈[-1,0] scaled by uScale). Front faces only; the march
 * runs from the entry point to the far side of the cylinder, stopping at the ground plane and, when the
 * renderer supplies reversed-Z float depth, at the opaque scene. Output is premultiplied (rgb = emitted
 * light, a = occlusion), blended with ONE / ONE_MINUS_SRC_ALPHA, so the core can exceed 1 for bloom.
 */
export const FLAME_VERTEX = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
uniform vec3 uScale;
varying vec3 vLocal;
varying vec3 vViewPos;
void main() {
  vLocal = position * uScale;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  vViewPos = mvPosition.xyz;
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
  #include <fog_vertex>
}
`;

export const FLAME_FRAGMENT = /* glsl */ `
#include <common>
#include <packing>
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>
uniform vec3 uScale;
uniform vec3 uCamLocal;
uniform float uExitRadius;
uniform float uLength;
uniform float uCoreLength;
uniform float uSpread;
uniform float uGroundY;
uniform float uSplash;
uniform float uSplashRadius;
uniform vec3 uCoreColor;
uniform vec3 uEdgeColor;
uniform float uCoreGain;
uniform float uPlumeGain;
uniform float uIntensity;
uniform float uOpacity;
uniform float uTime;
uniform float uFlow;
uniform float uTurbulence;
uniform float uShock;
uniform float uShockSpacing;
uniform float uSparks;
uniform sampler2D uDepth;
uniform float uSoft;
uniform vec2 uResolution;
uniform float uNear;
uniform float uFar;
varying vec3 vLocal;
varying vec3 vViewPos;
${NOISE_GLSL}

void sampleFlame(vec3 p, out vec3 emission, out float extinction) {
  emission = vec3(0.0);
  extinction = 0.0;
  float s = -p.y / uLength;
  float r = length(p.xz);
  vec3 q = p / uExitRadius;
  float flow = uTime * uFlow;
  float n1 = prop_vnoise(vec3(q.x * 0.8, q.y * 0.3 + flow, q.z * 0.8));
  float n2 = prop_vnoise(vec3(q.x * 2.1, q.y * 0.85 + flow * 1.7, q.z * 2.1) + 17.0);
  float n = mix(0.5, n1 * 0.65 + n2 * 0.35, uTurbulence);

  // Outer plume: expands slightly downstream, ragged noisy tip.
  float plumeR = uExitRadius * (1.0 + uSpread * max(s, 0.0)) * (0.8 + 0.4 * n);
  float rr = r / plumeR;
  float ragged = smoothstep(1.05, 0.5, s + (n - 0.5) * 0.5) * (1.0 - 0.45 * clamp(s, 0.0, 1.0));
  float plume = exp(-rr * rr * 2.2) * ragged * (0.4 + 1.2 * n) * step(0.0, s);

  // Short, hot core that narrows to a point.
  float sc = -p.y / uCoreLength;
  float coreR = uExitRadius * 0.7 * (1.0 - 0.55 * clamp(sc, 0.0, 1.0));
  float core = exp(-(r * r) / (coreR * coreR) * 2.5) * smoothstep(1.0, 0.55, sc + (n - 0.5) * 0.3) * step(0.0, sc);

  // The plume cools downstream: hot core colour near the exit, edge colour and fading brightness further out.
  vec3 plumeColor = mix(uCoreColor, uEdgeColor, smoothstep(0.0, 0.35, s));
  float cooling = exp(-2.2 * max(s, 0.0));
  emission = plumeColor * plume * uPlumeGain * cooling + uCoreColor * core * uCoreGain;
  extinction = uOpacity * plume * 0.9;

  if (uShock > 0.0) {
    // Faint periodic shock cells along the axis of under-expanded, high-thrust jets.
    float cell = pow(abs(cos(PI * (-p.y) / uShockSpacing)), 16.0);
    float axis = exp(-(r * r) / (uExitRadius * uExitRadius * 0.25) * 2.0);
    emission += uCoreColor * cell * axis * uShock * uCoreGain * 0.5 * smoothstep(0.02, 0.12, s) * (1.0 - smoothstep(0.4, 1.4, sc));
  }
  if (uSparks > 0.0) {
    float sp = prop_vnoise(q * 2.6 + vec3(0.0, flow * 2.5, 0.0) + 41.0);
    sp = smoothstep(0.84, 0.94, sp) * smoothstep(0.1, 0.35, s) * (1.0 - smoothstep(0.85, 1.1, s));
    emission += vec3(1.0, 0.72, 0.38) * sp * uSparks * uCoreGain;
  }
  if (uSplash > 0.0) {
    // Exhaust deflected along the blast plate while the motor is close to it.
    float h = (p.y - uGroundY) / (uExitRadius * 0.9);
    float splash = exp(-h * h) * exp(-(r * r) / (uSplashRadius * uSplashRadius)) * uSplash * (0.5 + n);
    emission += uEdgeColor * splash * uPlumeGain;
    extinction += uOpacity * splash * 0.5;
  }
}

void main() {
  #include <logdepthbuf_fragment>
  vec3 entry = vLocal;
  if (entry.y < uGroundY - uExitRadius * 0.01) discard;
  vec3 rd = normalize(entry - uCamLocal);
  float R = uScale.x;
  float tExit = 1e6;
  float a = dot(rd.xz, rd.xz);
  if (a > 1e-10) {
    float b = dot(entry.xz, rd.xz);
    float c = dot(entry.xz, entry.xz) - R * R;
    tExit = (-b + sqrt(max(b * b - a * c, 0.0))) / a;
  }
  if (rd.y > 1e-6) tExit = min(tExit, -entry.y / rd.y);
  if (rd.y < -1e-6) tExit = min(tExit, (max(-uScale.y, uGroundY) - entry.y) / rd.y);
  if (uSoft > 0.5) {
    float sceneZ = perspectiveDepthToViewZ(texture2D(uDepth, gl_FragCoord.xy / uResolution).x, uNear, uFar);
    float k = sceneZ / min(vViewPos.z, -1e-6);
    tExit = min(tExit, length(vViewPos) * (k - 1.0));
  }
  tExit = max(tExit, 0.0);

  float dt = tExit / float(STEPS);
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float dn = dt / uExitRadius;
  vec3 color = vec3(0.0);
  float transmittance = 1.0;
  for (int i = 0; i < STEPS; i++) {
    vec3 p = entry + rd * ((float(i) + jitter) * dt);
    vec3 e;
    float k;
    sampleFlame(p, e, k);
    color += transmittance * e * dn;
    transmittance *= exp(-k * dn);
  }
  gl_FragColor = vec4(color, 1.0 - transmittance) * uIntensity;
  // Emission is additive, so it is tone-mapped as is. Both chunks only act when drawing straight to the
  // canvas (Low without reversed-Z); into the linear HDR target they are no-ops and the output pass does it.
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  ${PREMULTIPLIED_FOG_GLSL}
}
`;
