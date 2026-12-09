/**
 * The Earth from altitude: a globe whose pole sits under the pad (rings dense near it so the faceted
 * surface tracks true curvature where the ground plane meets it), textured per fragment with the NASA
 * Blue Marble through the same Earth-fixed frame the ground shader uses, plus a thin atmosphere shell
 * that renders the blue limb glow and haze from above ~15 km.
 */
import * as THREE from 'three';
import { EQUIRECT_GLSL } from './earth-frame.js';
import { EARTH_RADIUS_M } from './site.js';

/** Angular radii (radians) of the globe's rings, measured from the pad. */
function ringAngles() {
  const angles = [0];
  const fine = 4000 / EARTH_RADIUS_M, maxStep = THREE.MathUtils.degToRad(2.5);
  let theta = 0;
  while (theta < 24000 / EARTH_RADIUS_M) { theta += fine; angles.push(theta); }
  while (theta < Math.PI) { theta = Math.min(Math.PI, theta + Math.min(maxStep, theta * 0.25)); angles.push(theta); }
  return angles;
}

export function globeGeometry(radius = EARTH_RADIUS_M, segments = 160) {
  const angles = ringAngles();
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], index: number[] = [];
  angles.forEach((theta, ring) => {
    for (let s = 0; s <= segments; s++) {
      const phi = (s / segments) * Math.PI * 2;
      const nx = Math.sin(theta) * Math.cos(phi), ny = Math.cos(theta), nz = Math.sin(theta) * Math.sin(phi);
      positions.push(nx * radius, ny * radius, nz * radius); normals.push(nx, ny, nz);
      uvs.push(s / segments, 1 - ring / (angles.length - 1));
    }
  });
  const stride = segments + 1;
  for (let ring = 0; ring < angles.length - 1; ring++) for (let s = 0; s < segments; s++) {
    const a = ring * stride + s, b = a + 1, c = a + stride, d = c + 1;
    if (ring > 0) index.push(a, b, c);
    if (ring < angles.length - 2) index.push(b, d, c);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

export function buildEarth(earthFrameMatrix: THREE.Matrix3, placeholder: THREE.Texture) {
  const material = new THREE.MeshStandardMaterial({ name: 'environment-earth', color: '#ffffff', map: placeholder, roughness: 0.92, metalness: 0 });
  const uniforms = { uEarthFrame: { value: earthFrameMatrix } };
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGlobeNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlobeNormal = normalize( position );');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform mat3 uEarthFrame;\nvarying vec3 vGlobeNormal;\n${EQUIRECT_GLSL}`)
      .replace('#include <map_fragment>', /* glsl */`
        #ifdef USE_MAP
          vec2 globeUv = envEquirectUv( uEarthFrame * normalize( vGlobeNormal ) );
          // Seam-free mipmapping across the 180° meridian: pick the u that does not wrap here.
          vec2 globeUvB = vec2( fract( globeUv.x + 0.5 ) - 0.5, globeUv.y );
          vec2 globeUvC = fwidth( globeUv.x ) <= fwidth( globeUvB.x ) + 1e-6 ? globeUv : globeUvB;
          vec4 globeColour = textureGrad( map, globeUvC, dFdx( globeUvC ), dFdy( globeUvC ) );
          diffuseColor *= globeColour;
          float globeOcean = smoothstep( 0.004, 0.03, globeColour.b - max( globeColour.r, globeColour.g ) );
        #else
          float globeOcean = 0.0;
        #endif`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix( roughnessFactor, 0.42, globeOcean );');
  };
  material.customProgramCacheKey = () => 'environment-earth';
  const mesh = new THREE.Mesh(globeGeometry(), material);
  mesh.name = 'earth-curvature'; mesh.receiveShadow = false; mesh.castShadow = false;

  const atmosphere = buildAtmosphere();
  return { mesh, material, atmosphere };
}

/** Thickness of the glowing shell above the surface. */
export const ATMOSPHERE_THICKNESS_M = 70000;

function buildAtmosphere() {
  const uniforms = {
    uCentre: { value: new THREE.Vector3() },
    uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.5).normalize() },
    uIntensity: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({
    name: 'environment-atmosphere', uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.FrontSide,
    vertexShader: /* glsl */`
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vWorld;
      void main() {
        vec4 world = modelMatrix * vec4( position, 1.0 );
        vWorld = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */`
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform vec3 uCentre;
      uniform vec3 uSunDir;
      uniform float uIntensity;
      varying vec3 vWorld;
      const float R = ${(EARTH_RADIUS_M / 1000).toFixed(1)};
      const float RA = ${((EARTH_RADIUS_M + ATMOSPHERE_THICKNESS_M) / 1000).toFixed(1)};
      void main() {
        #include <logdepthbuf_fragment>
        // Work in kilometres from the Earth's centre.
        vec3 ro = ( cameraPosition - uCentre ) / 1000.0;
        vec3 rd = normalize( vWorld - cameraPosition );
        float b = dot( ro, rd ), c = dot( ro, ro ) - RA * RA, h = b * b - c;
        if ( h <= 0.0 ) discard;
        h = sqrt( h );
        float t0 = max( - b - h, 0.0 ), t1 = - b + h;
        float hp = b * b - ( dot( ro, ro ) - R * R );
        bool ground = false;
        if ( hp > 0.0 ) { float tp = - b - sqrt( hp ); if ( tp > 0.0 ) { t1 = min( t1, tp ); ground = true; } }
        float pathLength = max( t1 - t0, 0.0 );
        float tc = clamp( - b, t0, t1 );
        vec3 closest = ro + rd * tc;
        float lowest = max( length( closest ) - R, 0.0 );
        float optical = pathLength * exp( - lowest / 8.0 ) / ( ground ? 420.0 : 160.0 );
        float lit = smoothstep( - 0.2, 0.3, dot( normalize( closest ), uSunDir ) );
        float alpha = ( 1.0 - exp( - optical ) ) * uIntensity * lit;
        vec3 colour = mix( vec3( 0.28, 0.52, 1.0 ), vec3( 0.62, 0.78, 1.0 ), clamp( optical * 0.5, 0.0, 1.0 ) );
        gl_FragColor = vec4( colour * alpha, alpha );
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  material.userData.photo = { color: '#6fa8ff', emissiveIntensity: 0.5, opacity: 0.2 };
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(EARTH_RADIUS_M + ATMOSPHERE_THICKNESS_M, 128, 64), material);
  mesh.name = 'atmosphere-limb'; mesh.frustumCulled = false; mesh.visible = false;
  return { mesh, material, uniforms };
}
