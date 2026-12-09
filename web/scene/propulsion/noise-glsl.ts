/** Small hash-based value noise shared by the flame shader. GLSL ES 1/3 compatible (three adds the 300 es shims). */
export const NOISE_GLSL = /* glsl */ `
float prop_hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float prop_vnoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = prop_hash13(i);
  float n100 = prop_hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = prop_hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = prop_hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = prop_hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = prop_hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = prop_hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = prop_hash13(i + vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
             mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z);
}
`;

/**
 * Premultiplied-alpha fog. three's fog_fragment mixes towards fogColor, which is wrong for premultiplied output
 * (a transparent pixel would turn fog-coloured), so fade towards fogColor × alpha instead. Uses three's fog uniforms.
 */
export const PREMULTIPLIED_FOG_GLSL = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float propFog = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
  #else
    float propFog = smoothstep(fogNear, fogFar, vFogDepth);
  #endif
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor * gl_FragColor.a, propFog);
#endif
`;
