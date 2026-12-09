/**
 * Sun and sky lighting. Pure maths plus a THREE light rig with no DOM access, so the
 * vitest suite can exercise it in Node. PMREM and texture loading live in the runtime.
 *
 * Units: the HDRI is in arbitrary linear radiance units. The rig rescales everything by
 * `envScale` so that a white Lambertian surface facing up in full midday sun has a radiance
 * of 1.0 (scene-linear). Tone mapping exposure and the bloom threshold are set against that.
 */
import * as THREE from 'three';

/** Rec. 709 luminance weights (linear sRGB). */
const LUMA_R = 0.2126, LUMA_G = 0.7152, LUMA_B = 0.0722;

export interface EquirectImage {
  readonly width: number;
  readonly height: number;
  /** RGBA texels, row-major in data order. */
  readonly data: Float32Array | Uint16Array;
  /** True when data holds IEEE half floats (THREE.HalfFloatType). */
  readonly halfFloat: boolean;
  /** THREE's flag: true means data row 0 is the top of the image (v = 1). HDRLoader sets it. */
  readonly flipY: boolean;
}

/**
 * Direction for the centre of texel (col, row) in THREE's equirectangular convention
 * (common.glsl equirectUv: u = atan(z, x) / 2π + 0.5, v = asin(y) / π + 0.5).
 */
export function equirectTexelDirection(col: number, row: number, width: number, height: number, flipY: boolean, target = new THREE.Vector3()) {
  const u = (col + 0.5) / width;
  const vData = (row + 0.5) / height;
  const v = flipY ? 1 - vData : vData;
  const latitude = (v - 0.5) * Math.PI, longitude = (u - 0.5) * Math.PI * 2;
  const c = Math.cos(latitude);
  return target.set(c * Math.cos(longitude), Math.sin(latitude), c * Math.sin(longitude));
}

/** Inverse of equirectTexelDirection, in data coordinates (fractional). */
export function directionToEquirectTexel(direction: THREE.Vector3, width: number, height: number, flipY: boolean) {
  const d = direction.clone().normalize();
  const u = Math.atan2(d.z, d.x) / (Math.PI * 2) + 0.5;
  const v = Math.asin(Math.max(-1, Math.min(1, d.y))) / Math.PI + 0.5;
  return { col: u * width - 0.5, row: (flipY ? 1 - v : v) * height - 0.5 };
}

export interface SunEstimate {
  /** Unit vector from the scene towards the sun. */
  readonly direction: THREE.Vector3;
  /** Sun irradiance on a surface facing it, in the image's units (Σ excess radiance × solid angle). */
  readonly irradiance: number;
  /** Sun colour, linear sRGB, normalised to luminance 1. */
  readonly color: THREE.Color;
  /** Irradiance from the sky (sun removed) on an upward-facing surface, image units. */
  readonly skyIrradiance: number;
  /** Luminance above which texels were treated as the sun and clamped. */
  readonly threshold: number;
  /** Multiplier that makes sunlit white diffuse = 1.0: 1 / ((E_sun·cosθ + E_sky) / π). */
  readonly envScale: number;
}

export interface SunExtraction {
  readonly sun: SunEstimate;
  /** Copy of the image data with the sun clamped to the threshold, same layout and type as the input. */
  readonly clampedData: Float32Array | Uint16Array;
}

/**
 * Finds the sun in an HDR equirect: the brightest texel, then every texel within `searchDegrees`
 * of it that exceeds `thresholdFactor` × the mean upper-hemisphere luminance. Their excess over the
 * threshold becomes the directional sun (its luminance-weighted direction, irradiance and colour);
 * the returned copy keeps only the threshold, so a PMREM made from it does not light the scene twice.
 */
export function extractSun(image: EquirectImage, options: { thresholdFactor?: number; searchDegrees?: number } = {}): SunExtraction {
  const { width, height, data, halfFloat, flipY } = image;
  const texels = width * height;
  if (width < 2 || height < 2 || data.length < texels * 4) throw new Error('extractSun: image data is too small');
  const read = halfFloat ? (i: number) => THREE.DataUtils.fromHalfFloat(data[i]!) : (i: number) => data[i]!;
  const luminance = new Float32Array(texels);
  const rowSolidAngle = new Float64Array(height);
  const rowSinLatitude = new Float64Array(height);
  const dLongitude = Math.PI * 2 / width, dLatitude = Math.PI / height;
  for (let row = 0; row < height; row++) {
    const vData = (row + 0.5) / height, v = flipY ? 1 - vData : vData;
    const latitude = (v - 0.5) * Math.PI;
    rowSolidAngle[row] = dLongitude * dLatitude * Math.cos(latitude);
    rowSinLatitude[row] = Math.sin(latitude);
  }
  let maxIndex = 0, maxLum = -Infinity, upperSum = 0, upperWeight = 0;
  for (let p = 0; p < texels; p++) {
    const l = LUMA_R * read(p * 4) + LUMA_G * read(p * 4 + 1) + LUMA_B * read(p * 4 + 2);
    const value = Number.isFinite(l) ? Math.max(0, l) : 0;
    luminance[p] = value;
    if (value > maxLum) { maxLum = value; maxIndex = p; }
    const row = (p / width) | 0;
    if (rowSinLatitude[row]! > 0) { upperSum += value * rowSolidAngle[row]!; upperWeight += rowSolidAngle[row]!; }
  }
  const meanUpper = upperWeight > 0 ? upperSum / upperWeight : 0;
  const threshold = Math.max(meanUpper * (options.thresholdFactor ?? 25), 1e-6);
  const peak = equirectTexelDirection(maxIndex % width, (maxIndex / width) | 0, width, height, flipY);
  const cosSearch = Math.cos(THREE.MathUtils.degToRad(options.searchDegrees ?? 6));

  const clampedData = data.slice();
  const direction = new THREE.Vector3(), texelDirection = new THREE.Vector3();
  let irradiance = 0, red = 0, green = 0, blue = 0;
  // Only rows near the peak can be within the search cone: scan a latitude band, not the whole image.
  const searchRows = Math.ceil((options.searchDegrees ?? 6) / 180 * height) + 2;
  const peakRow = (maxIndex / width) | 0;
  for (let row = Math.max(0, peakRow - searchRows); row <= Math.min(height - 1, peakRow + searchRows); row++) {
    for (let col = 0; col < width; col++) {
      const p = row * width + col;
      const l = luminance[p]!;
      if (l <= threshold) continue;
      equirectTexelDirection(col, row, width, height, flipY, texelDirection);
      if (texelDirection.dot(peak) < cosSearch) continue;
      const keep = threshold / l, weight = rowSolidAngle[row]!;
      const r = read(p * 4), g = read(p * 4 + 1), b = read(p * 4 + 2);
      irradiance += (l - threshold) * weight;
      red += r * (1 - keep) * weight; green += g * (1 - keep) * weight; blue += b * (1 - keep) * weight;
      direction.addScaledVector(texelDirection, (l - threshold) * weight);
      if (halfFloat) {
        const target = clampedData as Uint16Array;
        target[p * 4] = THREE.DataUtils.toHalfFloat(r * keep);
        target[p * 4 + 1] = THREE.DataUtils.toHalfFloat(g * keep);
        target[p * 4 + 2] = THREE.DataUtils.toHalfFloat(b * keep);
      } else {
        clampedData[p * 4] = r * keep; clampedData[p * 4 + 1] = g * keep; clampedData[p * 4 + 2] = b * keep;
      }
    }
  }
  if (direction.lengthSq() === 0) direction.copy(peak);
  direction.normalize();
  const sunLuma = LUMA_R * red + LUMA_G * green + LUMA_B * blue;
  const color = sunLuma > 0 ? new THREE.Color(red / sunLuma, green / sunLuma, blue / sunLuma) : new THREE.Color(1, 1, 1);

  let skyIrradiance = 0;
  for (let p = 0; p < texels; p++) {
    const row = (p / width) | 0, sinLatitude = rowSinLatitude[row]!;
    if (sinLatitude <= 0) continue;
    skyIrradiance += Math.min(luminance[p]!, threshold) * sinLatitude * rowSolidAngle[row]!;
  }
  const sunlitWhite = (irradiance * Math.max(0, direction.y) + skyIrradiance) / Math.PI;
  return {
    sun: { direction, irradiance, color, skyIrradiance, threshold, envScale: sunlitWhite > 0 ? 1 / sunlitWhite : 1 },
    clampedData,
  };
}

/**
 * Measured from scene-assets/sky/kloofendal-puresky-1k.hdr (both tiers agree within 0.1°):
 * used until the HDRI has loaded so nothing jumps when it arrives.
 */
export const DEFAULT_SUN = {
  direction: new THREE.Vector3(0.5545, 0.7420, 0.3767).normalize(),
  /** Scene-linear irradiance after envScale (sun perpendicular). */
  intensity: 2.86,
  /** About 5,600 K: midday sun through a clean atmosphere. */
  color: new THREE.Color(0.985, 1, 0.915),
  /** Scene-linear sky irradiance on a horizontal surface, used for the hemisphere fill before the HDRI loads. */
  skyIrradiance: 1.02,
} as const;

/** Snaps an orthographic shadow frustum to texel steps so it does not shimmer as the camera moves. */
export interface ShadowFit {
  /** Centre of the frustum (scene space), snapped. */
  readonly center: THREE.Vector3;
  /** Half the side of the square frustum, quantised. */
  halfSize: number;
  /** World size of one shadow-map texel. */
  texel: number;
}

const _right = new THREE.Vector3(), _up = new THREE.Vector3(), _local = new THREE.Vector3();
const WORLD_UP = new THREE.Vector3(0, 1, 0);

/**
 * Fits a square orthographic shadow frustum of at least `radius` around `focus`, looking along
 * -sunDirection. The size is quantised to quarter-octave steps and the centre is snapped to whole
 * texels in a light-space grid anchored at `gridOrigin` (pass the moving ground's origin so ground
 * shadows stay put while the world scrolls). The light basis matches Object3D.lookAt with +Y up,
 * which is what DirectionalLightShadow uses.
 */
export function fitShadowFrustum(focus: THREE.Vector3, radius: number, sunDirection: THREE.Vector3, mapSize: number, gridOrigin: THREE.Vector3, out: ShadowFit): ShadowFit {
  const halfSize = Math.pow(2, Math.ceil(Math.log2(Math.max(1e-4, radius)) * 4) / 4);
  const texel = (2 * halfSize) / Math.max(1, mapSize);
  _right.crossVectors(WORLD_UP, sunDirection);
  if (_right.lengthSq() < 1e-8) _right.set(1, 0, 0);
  _right.normalize();
  _up.crossVectors(sunDirection, _right).normalize();
  _local.subVectors(focus, gridOrigin);
  const u = Math.round(_local.dot(_right) / texel) * texel;
  const v = Math.round(_local.dot(_up) / texel) * texel;
  const w = _local.dot(sunDirection);
  out.center.copy(gridOrigin).addScaledVector(_right, u).addScaledVector(_up, v).addScaledVector(sunDirection, w);
  out.halfSize = halfSize; out.texel = texel;
  return out;
}

export interface LightRigUpdate {
  /** What the shadow map should cover, and how big it must be. */
  readonly focus: THREE.Vector3;
  readonly radius: number;
  readonly shadows: boolean;
  readonly shadowMapSize: number;
  /** Origin of the world group (0, -altitude, 0). */
  readonly gridOrigin: THREE.Vector3;
  /** 0 on the ground, 1 in space (sceneryAt().skyDarkness). */
  readonly skyDarkness: number;
}

/** Typical direct midday sunlight on a perpendicular surface. */
export const SUN_ILLUMINANCE_LUX = 100000;
/** Reflectance assumed for the ground when estimating the light it bounces upwards. */
export const GROUND_ALBEDO = 0.18;

const luminance = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
/** Unit-luminance tints for the sky and ground-bounce estimates (the fill light's colours). */
const SKY_TINT = new THREE.Color('#b9d3ee');
SKY_TINT.multiplyScalar(1 / luminance(SKY_TINT));
const GROUND_TINT = new THREE.Color('#8a8064');
GROUND_TINT.multiplyScalar(1 / luminance(GROUND_TINT));

/**
 * Irradiance in three's light units (light colour × intensity) for shaders that do their own lighting,
 * such as the exhaust smoke. Structurally matches the propulsion module's PropulsionLighting.
 */
export interface SceneLighting {
  readonly sun: THREE.Color;
  readonly sky: THREE.Color;
  readonly ground: THREE.Color;
  /** Scene light units per lux: the sun's perpendicular irradiance over SUN_ILLUMINANCE_LUX. */
  unitsPerLux: number;
}

export function createSceneLighting(): SceneLighting {
  return { sun: new THREE.Color(), sky: new THREE.Color(), ground: new THREE.Color(), unitsPerLux: DEFAULT_SUN.intensity / SUN_ILLUMINANCE_LUX };
}

/**
 * The sun DirectionalLight (one shadow map) and a gentle hemisphere fill used only until the
 * image-based environment has loaded.
 */
export class LightRig {
  readonly root = new THREE.Group();
  readonly sun = new THREE.DirectionalLight();
  readonly fill = new THREE.HemisphereLight('#b9d3ee', '#5b5a4c', DEFAULT_SUN.skyIrradiance);
  /** Unit vector towards the sun (copied into FrameContext.sunDirection). */
  readonly direction = DEFAULT_SUN.direction.clone();
  private readonly baseColor = DEFAULT_SUN.color.clone();
  private baseIntensity: number = DEFAULT_SUN.intensity;
  /** Sky irradiance on a horizontal surface, scene units, at ground level. */
  private skyIrradiance: number = DEFAULT_SUN.skyIrradiance;
  private skyDarkness = 0;
  private environmentReady = false;
  private readonly fit: ShadowFit = { center: new THREE.Vector3(), halfSize: 1, texel: 0.01 };
  private readonly white = new THREE.Color(1, 1, 1);

  constructor() {
    this.root.name = 'light-rig';
    this.sun.name = 'sun';
    this.sun.castShadow = true;
    const shadow = this.sun.shadow;
    shadow.radius = 3;
    shadow.bias = -0.0002;
    shadow.camera.near = 0.1;
    this.root.add(this.sun, this.sun.target, this.fill);
  }

  /** Applies an HDRI sun estimate (already in scene-linear units via envScale). */
  setSun(sun: SunEstimate) {
    this.direction.copy(sun.direction);
    this.baseColor.copy(sun.color);
    this.baseIntensity = sun.irradiance * sun.envScale;
    this.skyIrradiance = sun.skyIrradiance * sun.envScale;
  }

  /**
   * Sun, sky and ground-bounce irradiance as of the last update(), for shaders that light themselves.
   * The sky dims with altitude like the environment map; the ground bounce is GROUND_ALBEDO of the
   * light reaching a horizontal surface.
   */
  writeLighting(out: SceneLighting) {
    const { sun } = this;
    out.sun.copy(sun.color).multiplyScalar(sun.intensity);
    const sky = this.skyIrradiance * (1 - 0.85 * this.skyDarkness);
    out.sky.copy(SKY_TINT).multiplyScalar(sky);
    out.ground.copy(GROUND_TINT).multiplyScalar(GROUND_ALBEDO * (sun.intensity * Math.max(0, this.direction.y) + sky));
    out.unitsPerLux = this.baseIntensity / SUN_ILLUMINANCE_LUX;
    return out;
  }

  /**
   * Once the PMREM environment lights the scene, the hemisphere fill would double the sky light. It is
   * dimmed to zero rather than hidden: changing the number of lights recompiles every lit material.
   */
  setEnvironmentReady(ready: boolean) {
    this.environmentReady = ready;
    if (ready) this.fill.intensity = 0;
  }

  update(input: LightRigUpdate) {
    const { sun } = this;
    this.skyDarkness = input.skyDarkness;
    // Above the atmosphere the sun is a little brighter and whiter.
    sun.intensity = this.baseIntensity * (1 + 0.12 * input.skyDarkness);
    sun.color.copy(this.baseColor).lerp(this.white, input.skyDarkness);
    this.fill.intensity = this.environmentReady ? 0 : DEFAULT_SUN.skyIrradiance * (1 - 0.9 * input.skyDarkness);
    const fit = fitShadowFrustum(input.focus, input.radius, this.direction, input.shadowMapSize, input.gridOrigin, this.fit);
    // Casters up to a frustum-width towards the sun (trees, the rail, the rocket above the pad) still land in the map.
    const reach = fit.halfSize * 2 + 10;
    sun.target.position.copy(fit.center);
    sun.position.copy(fit.center).addScaledVector(this.direction, reach);
    sun.updateMatrixWorld(); sun.target.updateMatrixWorld();
    const shadow = sun.shadow, camera = shadow.camera;
    // Shadows are faded out rather than switched off: toggling castShadow recompiles every material.
    shadow.intensity = input.shadows ? 1 : 0;
    if (camera.right !== fit.halfSize || camera.far !== reach + fit.halfSize * 2) {
      camera.left = -fit.halfSize; camera.right = fit.halfSize; camera.top = fit.halfSize; camera.bottom = -fit.halfSize;
      camera.near = 0.1; camera.far = reach + fit.halfSize * 2;
      camera.updateProjectionMatrix();
    }
    shadow.normalBias = fit.texel * 1.5;
    if (shadow.mapSize.x !== input.shadowMapSize) {
      shadow.mapSize.set(input.shadowMapSize, input.shadowMapSize);
      shadow.map?.dispose(); shadow.map = null;
    }
    return fit;
  }

  dispose() {
    this.sun.shadow.map?.dispose();
    this.sun.dispose(); this.fill.dispose();
    this.root.removeFromParent();
  }
}
