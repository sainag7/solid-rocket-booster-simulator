/**
 * Visible sky: three's physically based Preetham `Sky` shader, extended so the horizon follows the
 * true horizon dip at altitude, the sky darkens into space with sceneryAt().skyDarkness, and the band
 * at (and below) the horizon blends into the fog colour so distant terrain dissolves seamlessly.
 * Also the star field and the altitude-dependent aerial-perspective fog.
 */
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { seededRandom } from './noise.js';

interface SkyShaderSource { readonly uniforms: Record<string, THREE.IUniform>; readonly vertexShader: string; readonly fragmentShader: string }

function replaceOnce(source: string, search: string, replacement: string) {
  if (!source.includes(search)) throw new Error(`Sky shader changed: '${search.slice(0, 40)}…' not found`);
  return source.replace(search, replacement);
}

export interface SkyUniforms {
  readonly sunPosition: { value: THREE.Vector3 };
  readonly uSpace: { value: number };
  readonly uDip: { value: number };
  readonly uHaze: { value: number };
  readonly uHazeHeight: { value: number };
  /** 1 inside a cloud: the whole dome takes the fog colour. */
  readonly uWhiteout: { value: number };
  readonly cloudCoverage: { value: number };
  readonly time: { value: number };
}

/**
 * Scales three's Preetham sky into the scene's light units. At the HDRI's sun elevation (48°) the
 * unscaled dome delivers about 5.0 units of horizontal irradiance against the HDRI's 1.02, so 0.205
 * makes the visible sky match the light it casts; it also puts the zenith near 0.14 units, about
 * 5,000 cd/m², a typical clear-sky value. Without it the horizon (4–10 units) floods the bloom.
 */
export const SKY_RADIANCE_SCALE = 0.205;

export function buildSkyDome() {
  const source = Sky.SkyShader as SkyShaderSource;
  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    source.uniforms,
    {
      uRadianceScale: { value: SKY_RADIANCE_SCALE }, uSpace: { value: 0 }, uDip: { value: 0 }, uHaze: { value: 1 }, uHazeHeight: { value: 0.07 }, uWhiteout: { value: 0 },
      uSpaceTop: { value: new THREE.Color('#010205') }, uSpaceHorizon: { value: new THREE.Color('#0a1830') },
    },
  ]);
  uniforms.turbidity!.value = 2.6; uniforms.rayleigh!.value = 1.35;
  uniforms.mieCoefficient!.value = 0.0045; uniforms.mieDirectionalG!.value = 0.8;
  uniforms.cloudCoverage!.value = 0; uniforms.cloudDensity!.value = 0.35; uniforms.cloudScale!.value = 0.00016;
  uniforms.cloudElevation!.value = 0.65;
  // Keep the dome wherever it is placed (inside the far plane) rather than pinning it to depth 1.
  let vertexShader = replaceOnce(source.vertexShader, 'gl_Position.z = gl_Position.w; // set z to camera.far', '');
  vertexShader = replaceOnce(vertexShader, 'uniform vec3 sunPosition;', 'uniform vec3 sunPosition;\n#include <fog_pars_vertex>');
  let fragmentShader = replaceOnce(source.fragmentShader, 'uniform float time;',
    'uniform float time;\nuniform float uRadianceScale;\nuniform float uWhiteout;\nuniform float uSpace;\nuniform float uDip;\nuniform float uHaze;\nuniform float uHazeHeight;\nuniform vec3 uSpaceTop;\nuniform vec3 uSpaceHorizon;\n#include <fog_pars_fragment>');
  // Measure elevation from the true (dipped) horizon at altitude.
  fragmentShader = replaceOnce(fragmentShader, 'vec3 direction = normalize( vWorldPosition - cameraPosition );',
    'vec3 viewDirection = normalize( vWorldPosition - cameraPosition );\n\t\t\tvec3 direction = normalize( vec3( viewDirection.x, viewDirection.y + uDip, viewDirection.z ) );');
  fragmentShader = replaceOnce(fragmentShader, 'gl_FragColor = vec4( texColor, 1.0 );', /* glsl */`
			// Preetham's output is ~5x brighter than the scene's light units (sun 2.86 = 100 klux); bring it in line.
			texColor *= uRadianceScale;
			// Into space: dark overhead, a thin blue band lingering just above the horizon.
			float spaceBand = exp( - max( direction.y, 0.0 ) * 26.0 );
			vec3 spaceColour = mix( uSpaceTop, uSpaceHorizon, spaceBand );
			texColor = mix( texColor, spaceColour, uSpace * ( 1.0 - 0.55 * spaceBand * ( 1.0 - uSpace ) ) );
			gl_FragColor = vec4( texColor, 1.0 );`);
  fragmentShader = replaceOnce(fragmentShader, '#include <colorspace_fragment>', /* glsl */`#include <colorspace_fragment>
			#ifdef USE_FOG
				// Match the fog at the horizon (fog is applied after tone mapping, so blend here too).
				float horizonHaze = 1.0 - smoothstep( - 0.004, uHazeHeight, direction.y );
				gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, max( horizonHaze * uHaze, uWhiteout ) );
			#endif`);
  const material = new THREE.ShaderMaterial({
    name: 'environment-sky', uniforms, vertexShader, fragmentShader,
    side: THREE.BackSide, depthWrite: false, depthTest: false, fog: true,
  });
  material.userData.photo = { color: '#9cc3e6', emissiveIntensity: 1, opacity: 1 };
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), material);
  mesh.name = 'sky-dome'; mesh.renderOrder = -100; mesh.frustumCulled = false;
  return { mesh, uniforms: uniforms as unknown as SkyUniforms };
}

/** 2,400 stars with a magnitude-like brightness spread and slight colour temperature variety. */
export function buildStars() {
  const count = 2400, radius = 9000000;
  const rand = seededRandom(4471);
  const positions = new Float32Array(count * 3), colours = new Float32Array(count * 3);
  const colour = new THREE.Color();
  for (let i = 0; i < count; i++) {
    const y = rand() * 2 - 1, angle = rand() * Math.PI * 2, r = Math.sqrt(1 - y * y) * radius;
    positions.set([Math.cos(angle) * r, y * radius, Math.sin(angle) * r], i * 3);
    const brightness = 0.25 + 0.75 * Math.pow(rand(), 4);
    const temperature = rand();
    colour.setRGB(temperature < 0.2 ? 1 : 0.85 + temperature * 0.15, 0.9, temperature > 0.75 ? 1 : 0.82 + temperature * 0.2).multiplyScalar(brightness);
    colours.set([colour.r, colour.g, colour.b], i * 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colours, 3));
  const material = new THREE.PointsMaterial({
    name: 'environment-stars', vertexColors: true, size: 1.7, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, fog: false,
  });
  const stars = new THREE.Points(geometry, material);
  stars.name = 'stars'; stars.frustumCulled = false;
  return stars;
}

/** Fog density at the ground: ~50 % haze at 15 km, thinning with the camera's height. */
export const FOG_DENSITY_GROUND = 5.5e-5;
const FOG_SCALE_HEIGHT_M = 12000;
const fogDay = new THREE.Color('#c3d4e3'), fogHigh = new THREE.Color('#7f9fc6');
export function updateFog(fog: THREE.FogExp2, cameraHeightM: number, skyDarkness: number) {
  fog.density = FOG_DENSITY_GROUND * Math.exp(-Math.max(0, cameraHeightM) / FOG_SCALE_HEIGHT_M);
  fog.color.copy(fogDay).lerp(fogHigh, Math.min(1, skyDarkness * 1.2));
}
