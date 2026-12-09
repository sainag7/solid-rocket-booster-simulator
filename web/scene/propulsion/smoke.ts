import * as THREE from 'three';
import type { Evaluate, FrameContext, PhotoStandIn } from '../contracts.js';
import type { PropellantLook } from './propellant-look.js';
import { SMOKE_FRAGMENT, SMOKE_VERTEX } from './smoke-shader.js';
import { buildSmokeSchedule, createPuff, smokePuffAt } from './smoke-sim.js';
import type { SmokeSchedule, SmokeSetup } from './smoke-sim.js';
import { createSmokeTexture } from './smoke-texture.js';

/** Scene lighting as seen by the smoke shader, in three's irradiance units (light colour × intensity). */
export interface SmokeLighting {
  readonly sun: THREE.Color;
  readonly sky: THREE.Color;
  readonly ground: THREE.Color;
}

/** Exhaust light for the near-nozzle glow on smoke: position in scene space and intensity in candela-like scene units. */
export interface SmokeGlow {
  readonly position: THREE.Vector3;
  readonly intensity: number;
  readonly color: THREE.Color;
  /** Softening distance (m) so puffs inside the flame do not blow up. */
  readonly softM: number;
}

export interface SmokeOptions {
  readonly exitDiameterM: number;
  readonly look: PropellantLook;
  readonly trailCount: number;
  readonly padCount: number;
  /** Returns the pad-frame (altitude 0) Y of the nozzle exit; read when a flight's schedule is built. */
  readonly nozzleY: () => number;
}

export interface Smoke {
  readonly mesh: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  /** Puffs drawn this frame. */
  readonly activeCount: number;
  readonly schedule: SmokeSchedule | null;
  setLighting(lighting: SmokeLighting): void;
  update(frame: FrameContext, glow: SmokeGlow): void;
  /**
   * The puffs as soft spheres for the path-traced photo, which cannot run the billboard shader (the
   * quads would render as flat cards). Trail puffs keep their stretch along the trail, faded puffs
   * shrink and the faintest are left out. Never added
   * to the scene; rebuilt from the current frame on each call.
   */
  photoProxy(): THREE.InstancedMesh;
  dispose(): void;
}

/** Fraction of the billboard half-size the photo sphere covers (the puff texture fades well inside the quad). */
const PHOTO_PUFF_SCALE = 0.62;
/** Puffs fainter than this are left out of the photo. */
const PHOTO_MIN_OPACITY = 0.12;

const DUST = '#b8a98d';

function markUpdated(attribute: THREE.BufferAttribute, count: number) {
  attribute.clearUpdateRanges();
  if (count > 0) { attribute.addUpdateRange(0, count * attribute.itemSize); attribute.needsUpdate = true; }
}

export function createSmoke(options: SmokeOptions): Smoke {
  const capacity = options.trailCount + options.padCount;
  const geometry = new THREE.PlaneGeometry(2, 2);
  const texture = createSmokeTexture();
  const material = new THREE.ShaderMaterial({
    name: 'exhaust-smoke',
    vertexShader: SMOKE_VERTEX, fragmentShader: SMOKE_FRAGMENT,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      uMap: { value: null }, uSmokeColor: { value: new THREE.Color(options.look.smokeColor) }, uDustColor: { value: new THREE.Color(DUST) },
      uSunDirection: { value: new THREE.Vector3(0, 1, 0) }, uSunRadiance: { value: new THREE.Color() },
      uSkyAmbient: { value: new THREE.Color() }, uGroundAmbient: { value: new THREE.Color() }, uGlowColor: { value: new THREE.Color() },
      uGroundScene: { value: 0 }, uResolution: { value: new THREE.Vector2(1, 1) }, uMinPixels: { value: 2.5 },
      uDepth: { value: null }, uSoft: { value: 0 }, uNear: { value: 0.1 }, uFar: { value: 1000 },
    }]),
    transparent: true, premultipliedAlpha: true, blending: THREE.NormalBlending,
    depthWrite: false, depthTest: true, fog: true,
  });
  const u = material.uniforms as Record<string, THREE.IUniform>;
  // Assigned after merge(): UniformsUtils.merge clones textures, which would leave an undisposed copy.
  u.uMap!.value = texture;
  const photo: PhotoStandIn = { color: options.look.smokeColor, emissiveIntensity: 0, opacity: options.look.smokeOpacity };
  material.userData.photo = photo;

  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, capacity));
  mesh.name = 'exhaust-smoke';
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const params = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, capacity) * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const extra = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, capacity) * 4), 4).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aParams', params);
  geometry.setAttribute('aExtra', extra);

  const proxyGeometry = new THREE.IcosahedronGeometry(PHOTO_PUFF_SCALE, 1);
  const proxy = new THREE.InstancedMesh(proxyGeometry, material, Math.max(1, capacity));
  proxy.name = 'exhaust-smoke-photo';
  proxy.matrixAutoUpdate = false;
  proxy.count = 0;

  // Preallocated per-frame scratch.
  const px = new Float32Array(capacity), py = new Float32Array(capacity), pz = new Float32Array(capacity);
  const radius = new Float32Array(capacity), opacity = new Float32Array(capacity), stretch = new Float32Array(capacity);
  const rotation = new Float32Array(capacity), tint = new Float32Array(capacity), shade = new Float32Array(capacity);
  const tile = new Float32Array(capacity), glowAt = new Float32Array(capacity), key = new Float64Array(capacity);
  const order = new Int32Array(capacity), source = new Int32Array(capacity);
  const puff = createPuff();
  const forward = new THREE.Vector3();
  const state = { schedule: null as SmokeSchedule | null, evaluate: null as Evaluate | null, groundY: NaN, active: 0, setup: null as SmokeSetup | null };
  const before = (a: number, b: number) => key[a]! > key[b]! || (key[a] === key[b] && source[a]! < source[b]!);

  function setLighting(lighting: SmokeLighting) {
    (u.uSunRadiance!.value as THREE.Color).copy(lighting.sun).multiplyScalar(1 / Math.PI);
    (u.uSkyAmbient!.value as THREE.Color).copy(lighting.sky).multiplyScalar(1 / Math.PI);
    (u.uGroundAmbient!.value as THREE.Color).copy(lighting.ground).multiplyScalar(1 / Math.PI);
  }

  return {
    mesh,
    get activeCount() { return state.active; },
    get schedule() { return state.schedule; },
    setLighting,
    update(frame, glow) {
      const evaluate = frame.pending ? null : frame.evaluate;
      if (evaluate !== state.evaluate || frame.groundY !== state.groundY) {
        state.evaluate = evaluate; state.groundY = frame.groundY;
        const setup: SmokeSetup = { exitDiameterM: options.exitDiameterM, nozzleY: options.nozzleY(), groundY: frame.groundY, look: options.look, trailCount: options.trailCount, padCount: options.padCount };
        state.setup = setup;
        state.schedule = evaluate && capacity > 0 ? buildSmokeSchedule(evaluate, setup) : null;
      }
      const schedule = state.schedule, setup = state.setup;
      let n = 0;
      if (schedule && setup && frame.timeS > 0) {
        const altitude = frame.altitudeM, camera = frame.camera.position;
        forward.set(0, 0, -1).applyQuaternion(frame.camera.quaternion);
        const total = schedule.trailCount + schedule.padCount;
        const soft2 = glow.softM * glow.softM;
        for (let i = 0; i < total; i++) {
          if (!smokePuffAt(schedule, setup, i, frame.timeS, puff) || puff.opacity < 0.002) continue;
          const y = puff.y - altitude;
          px[n] = puff.x; py[n] = y; pz[n] = puff.z;
          radius[n] = puff.radius; opacity[n] = puff.opacity; stretch[n] = puff.stretch; rotation[n] = puff.rotation;
          tint[n] = puff.tint; shade[n] = puff.shade; tile[n] = puff.tile;
          const dx = puff.x - glow.position.x, dy = y - glow.position.y, dz = puff.z - glow.position.z;
          // Exhaust-light irradiance / π at the puff (inverse square, softened inside the flame).
          glowAt[n] = glow.intensity > 0 ? glow.intensity / (Math.PI * (dx * dx + dy * dy + dz * dz + soft2)) : 0;
          key[n] = (puff.x - camera.x) * forward.x + (y - camera.y) * forward.y + (puff.z - camera.z) * forward.z;
          source[n] = i; order[n] = n;
          n++;
        }
        // Shell sort, far to near; ties broken by puff index so the order is a pure function of the frame.
        for (let gap = n >> 1; gap > 0; gap = gap === 2 ? 1 : Math.floor(gap / 2.2)) {
          for (let i = gap; i < n; i++) {
            const item = order[i]!;
            let j = i;
            while (j >= gap && before(item, order[j - gap]!)) { order[j] = order[j - gap]!; j -= gap; }
            order[j] = item;
          }
        }
        const matrices = mesh.instanceMatrix.array as Float32Array, p = params.array as Float32Array, e = extra.array as Float32Array;
        for (let slot = 0; slot < n; slot++) {
          const k = order[slot]!, m = slot * 16, r = radius[k]!;
          matrices[m] = r; matrices[m + 1] = 0; matrices[m + 2] = 0; matrices[m + 3] = 0;
          matrices[m + 4] = 0; matrices[m + 5] = r; matrices[m + 6] = 0; matrices[m + 7] = 0;
          matrices[m + 8] = 0; matrices[m + 9] = 0; matrices[m + 10] = r; matrices[m + 11] = 0;
          matrices[m + 12] = px[k]!; matrices[m + 13] = py[k]!; matrices[m + 14] = pz[k]!; matrices[m + 15] = 1;
          p[slot * 4] = opacity[k]!; p[slot * 4 + 1] = rotation[k]!; p[slot * 4 + 2] = stretch[k]!; p[slot * 4 + 3] = glowAt[k]!;
          e[slot * 4] = tint[k]!; e[slot * 4 + 1] = shade[k]!; e[slot * 4 + 2] = tile[k]!; e[slot * 4 + 3] = 0;
        }
      }
      state.active = n;
      mesh.count = n;
      mesh.visible = n > 0;
      markUpdated(mesh.instanceMatrix, n); markUpdated(params, n); markUpdated(extra, n);
      (u.uSunDirection!.value as THREE.Vector3).copy(frame.sunDirection);
      (u.uGlowColor!.value as THREE.Color).copy(glow.color);
      u.uGroundScene!.value = frame.groundY - frame.altitudeM;
      (u.uResolution!.value as THREE.Vector2).copy(frame.resolution);
      const soft = frame.depthMode === 'reversed' && frame.depthTexture !== null;
      u.uSoft!.value = soft ? 1 : 0;
      u.uDepth!.value = soft ? frame.depthTexture : null;
      u.uNear!.value = frame.camera.near;
      u.uFar!.value = frame.camera.far;
    },
    photoProxy() {
      mesh.updateWorldMatrix(true, false);
      proxy.matrix.copy(mesh.matrixWorld);
      proxy.matrixWorld.copy(mesh.matrixWorld);
      const source = mesh.instanceMatrix.array as Float32Array, target = proxy.instanceMatrix.array as Float32Array;
      const p = params.array as Float32Array;
      let kept = 0;
      for (let slot = 0; slot < mesh.count; slot++) {
        const alpha = p[slot * 4]!;
        if (alpha < PHOTO_MIN_OPACITY) continue;
        const shrink = 0.55 + 0.45 * Math.min(1, alpha / 0.6);
        for (let k = 0; k < 16; k++) target[kept * 16 + k] = source[slot * 16 + k]! * (k < 12 ? shrink : 1);
        // The billboard shader stretches trail puffs along the (near-vertical) trail so neighbours overlap.
        target[kept * 16 + 5]! *= p[slot * 4 + 2]!;
        kept++;
      }
      proxy.count = kept;
      proxy.visible = kept > 0;
      proxy.instanceMatrix.needsUpdate = true;
      return proxy;
    },
    dispose() {
      mesh.removeFromParent();
      mesh.dispose(); geometry.dispose(); material.dispose(); texture.dispose();
      proxy.dispose(); proxyGeometry.dispose();
    },
  };
}
