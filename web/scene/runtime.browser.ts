import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Configuration } from '../configuration.js';
import { buildEnvironment } from '../launch-environment.js';
import type { EnvironmentModule } from '../launch-environment.js';
import { motorPresets } from '../motor-presets.js';
import { createRocket } from '../rocket-model.js';
import type { RocketModule } from '../rocket-model.js';
import { cameraFrame, skyDarknessAt } from '../scene-scale.js';
import type { CameraFraming, CameraMode } from '../scene-scale.js';
import { TextureCache } from './assets.browser.js';
import { clipPlanes } from './camera.js';
import type { ClipInput, ClipPlanes } from './camera.js';
import type { DepthMode, Evaluate, FrameContext, PlaybackState, Quality, SceneModule, TextureRequest } from './contracts.js';
import { disposeTree } from './dispose.js';
import { createLaunchPad } from './launch-pad.js';
import type { LaunchPadModule } from './launch-pad.js';
import { createSceneLighting, extractSun, LightRig } from './lighting.js';
import type { LightRigUpdate } from './lighting.js';
import { PhotoController } from './photo-mode.browser.js';
import type { PhotoPhase } from './photo-mode.browser.js';
import { DepthSnapshot, PostPipeline } from './post.browser.js';
import { createPropulsion } from './propulsion/index.js';
import type { PropulsionModule } from './propulsion/index.js';
import { QUALITY_BUDGETS, renderPixelRatio } from './quality.js';
import type { QualityBudget } from './quality.js';
import { createRenderer } from './renderer.browser.js';
import { paintDecal } from './rocket/decals.browser.js';

export type { PhotoPhase } from './photo-mode.browser.js';

export interface PlaybackReader {
  /** Called every frame; must be cheap. */
  read(): { readonly timeS: number; readonly evaluate: Evaluate | null; readonly playing: boolean; readonly pending: boolean };
}
export interface RuntimeStatus {
  /** 0..1 while textures load, 1 when idle. */
  readonly loading: number;
  /** Path-traced photo progress (whole samples per pixel), or null when no photo is rendering. */
  readonly photoSamples: number | null;
  readonly photoPhase: PhotoPhase;
  /** False when this browser cannot render float targets in WebGL2, which the path tracer needs. */
  readonly photoSupported: boolean;
  /** The sky HDRI failed to download, so the path tracer has no lighting. */
  readonly photoLightingFailed: boolean;
  readonly depthMode: DepthMode;
}
export interface RuntimeOptions {
  readonly container: HTMLElement;
  readonly playback: PlaybackReader;
  readonly quality: Quality;
  readonly onError: (message: string) => void;
  readonly onStatus?: (status: RuntimeStatus) => void;
  /** Photo mode ended by itself (the clock moved, playback resumed, or the quality tier has no photo mode). */
  readonly onPhotoExit?: () => void;
}

interface Frame extends FrameContext {
  timeS: number; altitudeM: number; state: PlaybackState | null; evaluate: Evaluate | null;
  pending: boolean; playing: boolean; seeked: boolean; wallTimeS: number; deltaS: number;
  groundY: number; depthMode: DepthMode; depthTexture: THREE.DepthTexture | null; quality: Quality; reducedMotion: boolean;
}

/** World-space bounds of the visible meshes under root (Box3.setFromObject also counts hidden objects). */
function visibleMeshBounds(root: THREE.Object3D, target: THREE.Box3) {
  const box = new THREE.Box3();
  target.makeEmpty();
  root.updateWorldMatrix(true, true);
  root.traverseVisible(node => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    target.union(box.copy(mesh.geometry.boundingBox!).applyMatrix4(mesh.matrixWorld));
  });
  if (target.isEmpty()) target.setFromCenterAndSize(new THREE.Vector3(0, 0.5, 0), new THREE.Vector3(1, 1, 1));
  return target;
}

/** Above this altitude (landscape view) the camera is too far from the ground for one shadow map to help. */
const SHADOW_ALTITUDE_LIMIT_M = 500;
const hdriPath = (tier: QualityBudget['hdri']) => `scene-assets/sky/kloofendal-puresky-${tier}.hdr`;

/**
 * Long-lived 3D scene. One WebGL context per mount; rocket swaps and quality changes rebuild
 * only the affected modules and render passes, and textures are cached across rebuilds.
 */
export class SceneRuntime {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly depthMode: DepthMode;
  private readonly floatColor: boolean;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(38, 1, 0.05, 250000);
  private readonly orbit: OrbitControls;
  private readonly textures: TextureCache;
  private environment: EnvironmentModule;
  private readonly lights = new LightRig();
  private readonly snapshot: DepthSnapshot | null;
  private readonly pmrem: THREE.PMREMGenerator;
  private readonly photo: PhotoController;
  private readonly reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  private readonly frame: Frame;
  private readonly flightPath: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly pathPositions = new Float32Array(6);
  private readonly marker: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private post: PostPipeline;
  private budget: QualityBudget;
  private rocket: RocketModule | null = null;
  private pad: LaunchPadModule | null = null;
  private propulsion: PropulsionModule | null = null;
  private configuration: Configuration | null = null;
  private cutaway = false;
  private cameraMode: CameraMode = 'landscape';
  private extent = 1;
  private centerY = 0.5;
  private rocketRadius = 0.5;
  private previousDistance = 1;
  private previousTime = 0;
  private startMs = performance.now();
  private lastMs = performance.now();
  private disposed = false;
  /** The WebGL context was lost; nothing renders again until the page reloads. */
  private contextLost = false;
  /** The container has had a real size (the camera aspect is meaningful). */
  private sized = false;
  private readonly cleanup: (() => void)[] = [];
  // Image-based lighting.
  private hdri: THREE.Texture | null = null;
  private hdriTier: QualityBudget['hdri'] | null = null;
  /** No HDRI could be loaded at all: the path tracer has no light to work with. */
  private hdriFailed = false;
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private envScale = 1;
  // Texture-loading progress across every outstanding request.
  private loadTotal = 0;
  private loadDone = 0;
  private lastStatus: RuntimeStatus | null = null;
  // Per-frame scratch (no allocation in the render loop).
  private readonly framing: CameraFraming = { targetY: 0, distance: 1 };
  private readonly planes: ClipPlanes = { near: 0.05, far: 250000 };
  private readonly rocketCenter = new THREE.Vector3();
  private readonly shadowFocus = new THREE.Vector3();
  private readonly gridOrigin = new THREE.Vector3();
  private readonly sceneLighting = createSceneLighting();
  private readonly clipInput: { -readonly [K in keyof ClipInput]: ClipInput[K] } = { heightAboveTerrainM: 0, cameraAltitudeM: 0, rocketDistanceM: 0, rocketRadiusM: 0 };
  private readonly lightInput: { -readonly [K in keyof LightRigUpdate]: LightRigUpdate[K] } = {
    focus: this.shadowFocus, radius: 1, shadows: true, shadowMapSize: 1024, gridOrigin: this.gridOrigin, skyDarkness: 0,
  };

  constructor(private readonly options: RuntimeOptions) {
    // Development-only handle for inspecting the live scene from the browser console.
    if (import.meta.env.DEV) (window as Window & { __sceneRuntime?: SceneRuntime }).__sceneRuntime = this;
    const { container } = options;
    const created = createRenderer();
    this.renderer = created.renderer; this.depthMode = created.depthMode; this.floatColor = created.floatColor;
    this.budget = QUALITY_BUDGETS[options.quality];
    this.renderer.setPixelRatio(renderPixelRatio(options.quality, window.devicePixelRatio));
    const canvas = this.renderer.domElement;
    container.appendChild(canvas);
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', '3D rocket. Drag or use arrow keys to orbit. Scroll or use plus and minus to zoom. Home resets the camera.');
    this.textures = new TextureCache(this.renderer.capabilities.getMaxAnisotropy());
    this.orbit = new OrbitControls(this.camera, canvas);
    this.orbit.enableDamping = true; this.orbit.dampingFactor = 0.09;
    this.orbit.enablePan = false; this.orbit.maxPolarAngle = Math.PI * 0.49;
    this.pmrem = new THREE.PMREMGenerator(this.renderer);

    this.scene.add(this.lights.root);
    this.snapshot = this.depthMode === 'reversed' ? new DepthSnapshot(this.renderer) : null;
    if (this.snapshot) this.scene.add(this.snapshot.hook);

    this.frame = {
      timeS: 0, altitudeM: 0, state: null, evaluate: null, pending: true, playing: false, seeked: true,
      wallTimeS: 0, deltaS: 0, camera: this.camera, groundY: 0, sunDirection: this.lights.direction.clone(),
      depthMode: this.depthMode, depthTexture: this.snapshot?.texture ?? null, resolution: new THREE.Vector2(1, 1),
      quality: options.quality, reducedMotion: this.reduced.matches,
    };
    this.environment = buildEnvironment({ groundY: 0, quality: options.quality });
    this.scene.add(this.environment.root);
    this.scene.fog = this.environment.fog;

    const pathGeometry = new THREE.BufferGeometry(); pathGeometry.setAttribute('position', new THREE.BufferAttribute(this.pathPositions, 3));
    this.flightPath = new THREE.Line(pathGeometry, new THREE.LineBasicMaterial({ color: '#e89242', transparent: true, opacity: 0.75, toneMapped: false, fog: false }));
    this.flightPath.frustumCulled = false; this.scene.add(this.flightPath);
    this.marker = new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 32), new THREE.MeshBasicMaterial({ color: '#ffac56', transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, toneMapped: false, fog: false }));
    this.marker.renderOrder = 10; this.scene.add(this.marker);

    this.post = this.createPost();
    this.photo = new PhotoController({
      renderer: this.renderer, camera: this.camera,
      budget: () => this.budget,
      reducedMotion: () => this.frame.reducedMotion,
      environment: () => this.hdri ? { texture: this.hdri, intensity: this.scene.environmentIntensity } : this.hdriFailed ? 'failed' : null,
      photoObjects: () => this.modules().flatMap(module => [...(module.photoObjects?.() ?? [])]),
      focus: target => {
        target.copy(this.orbit.target);
        return Math.max(400, this.camera.position.distanceTo(this.orbit.target) * 2.5);
      },
      renderBackdrop: () => { this.updateScene(); return this.post.renderOffscreen(); },
      changed: () => this.emitStatus(),
      exited: () => options.onPhotoExit?.(),
    });
    this.loadTextures(this.environment);
    this.loadHdri(this.budget.hdri);

    const keyboard = (event: KeyboardEvent) => this.keyboard(event);
    canvas.addEventListener('keydown', keyboard);
    this.cleanup.push(() => canvas.removeEventListener('keydown', keyboard));
    const resize = new ResizeObserver(() => this.resize());
    resize.observe(container);
    this.cleanup.push(() => resize.disconnect());
    const visibility = () => { if (!this.contextLost) this.renderer.setAnimationLoop(document.hidden ? null : () => this.render()); };
    document.addEventListener('visibilitychange', visibility);
    this.cleanup.push(() => document.removeEventListener('visibilitychange', visibility));
    const contextLost = (event: Event) => {
      event.preventDefault();
      // The PMREM environment and other GPU-only state would come back empty, so stay stopped.
      this.contextLost = true;
      this.renderer.setAnimationLoop(null);
      options.onError('The 3D graphics context was lost. Reload to restore it; telemetry and charts remain available.');
    };
    canvas.addEventListener('webglcontextlost', contextLost);
    this.cleanup.push(() => canvas.removeEventListener('webglcontextlost', contextLost));
    this.resize();
    this.emitStatus();
    visibility();
  }

  /**
   * Rebuilds the rocket, its launch equipment, and exhaust; the environment and textures are kept.
   * `rebuild` forces it for an unchanged rocket (a quality change), which keeps the user's camera.
   */
  setRocket(configuration: Configuration, cutaway: boolean, rebuild = false) {
    if (!rebuild && this.configuration === configuration && this.cutaway === cutaway) return;
    const reframe = !this.configuration || this.configuration.bodyLengthM !== configuration.bodyLengthM || this.configuration.noseLengthM !== configuration.noseLengthM || this.configuration.finSpanM !== configuration.finSpanM;
    this.configuration = configuration; this.cutaway = cutaway;
    this.disposeRocket();
    const preset = motorPresets[configuration.impulseClass];
    const rocket = createRocket(configuration, { cutaway, quality: this.frame.quality, designation: preset.name.split(' ').at(-1) ?? configuration.impulseClass, decalPainter: paintDecal });
    // Measure the vehicle before the exhaust attaches its flame to the nozzle: a flame volume (even
    // hidden) inside the bounds made the close-up frame a tiny rocket above centre, aimed below ground.
    const bounds = visibleMeshBounds(rocket.root, new THREE.Box3());
    const size = bounds.getSize(new THREE.Vector3());
    this.extent = Math.max(size.x, size.y, size.z);
    this.centerY = bounds.getCenter(new THREE.Vector3()).y;
    this.rocketRadius = size.length() / 2;
    this.marker.position.y = this.centerY;
    const groundY = -configuration.motorDiameterM * 0.7;
    this.frame.groundY = groundY;
    this.environment.setGroundY(groundY);
    const pad = createLaunchPad(configuration, rocket.handles, groundY, { quality: this.frame.quality });
    const propulsion = createPropulsion({
      configuration, handles: rocket.handles, quality: this.frame.quality,
      look: { motorName: preset.name, impulseClass: configuration.impulseClass, synthesized: configuration.source === 'synthesized' },
    });
    this.scene.add(rocket.root, propulsion.root);
    this.environment.world.add(pad.root);
    this.rocket = rocket; this.pad = pad; this.propulsion = propulsion;
    this.pushLighting();
    for (const module of [rocket, pad, propulsion]) this.loadTextures(module);
    if (reframe) this.resetCamera();
    this.photo.invalidate();
  }

  /** Applies a quality tier live: pixel ratio, MSAA, shadow size, passes, HDRI tier, then rebuilds the modules. */
  setQuality(quality: Quality) {
    if (quality === this.frame.quality) return;
    this.frame.quality = quality;
    this.budget = QUALITY_BUDGETS[quality];
    this.renderer.setPixelRatio(renderPixelRatio(quality, window.devicePixelRatio));
    this.post.dispose();
    this.post = this.createPost();
    this.resize();
    if (this.budget.hdri !== this.hdriTier) this.loadHdri(this.budget.hdri);
    // Modules read their counts (trees, grass, clouds, particles) at build time, so rebuild them all.
    this.rebuildEnvironment(quality);
    if (this.configuration) this.setRocket(this.configuration, this.cutaway, true);
    this.releaseUnusedTextures();
    if (!this.budget.photoMode && this.photo.phase !== 'off') { this.photo.setRequested(false); this.options.onPhotoExit?.(); }
    else this.photo.invalidate();
  }

  /**
   * Frees cached textures that no live module or the current HDRI uses, so a drop from High
   * (2k ground maps, 4k Earth) to a lower tier also lowers GPU memory.
   */
  private releaseUnusedTextures() {
    const keep = new Set(this.modules().flatMap(module => module.textureRequests(this.frame.quality).map(request => request.path)));
    keep.add(hdriPath(this.budget.hdri));
    // The previous tier's HDRI stays until its replacement has loaded (loadHdri releases it then).
    if (this.hdri) keep.add(this.hdri.name);
    this.textures.release(path => !keep.has(path));
  }

  /** Swaps in an environment built for this tier; the fog object changes with it, so scene.fog is reassigned. */
  private rebuildEnvironment(quality: Quality) {
    const previous = this.environment;
    previous.root.removeFromParent();
    previous.dispose();
    const environment = buildEnvironment({ groundY: this.frame.groundY, quality });
    this.environment = environment;
    this.scene.add(environment.root);
    this.scene.fog = environment.fog;
    if (this.pad) environment.world.add(this.pad.root);
    this.loadTextures(environment);
  }

  setCameraMode(mode: CameraMode) {
    if (mode === this.cameraMode) return;
    this.cameraMode = mode; this.resetCamera();
  }

  /**
   * Path-traced still of the current moment. It starts once playback is paused (or at T+0) and
   * ends by itself (onPhotoExit) when playback resumes or the clock moves.
   */
  setPhotoMode(enabled: boolean) {
    this.photo.setRequested(enabled && this.budget.photoMode && this.floatColor && !this.hdriFailed);
    this.emitStatus();
  }

  resetCamera() {
    const framing = this.frameFor(this.frame.altitudeM); this.previousDistance = framing.distance;
    const direction = new THREE.Vector3(1.7, 0.7, 3).normalize();
    this.orbit.target.set(0, framing.targetY, 0);
    this.camera.position.copy(this.orbit.target).addScaledVector(direction, framing.distance);
    this.orbit.minDistance = framing.distance * 0.18; this.orbit.maxDistance = framing.distance * 6;
    this.orbit.update();
  }

  dispose() {
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    this.cleanup.forEach(run => run());
    this.photo.dispose();
    this.orbit.dispose();
    this.disposeRocket();
    this.environment.dispose();
    disposeTree(this.flightPath); disposeTree(this.marker);
    this.post.dispose();
    this.snapshot?.dispose();
    this.lights.dispose();
    this.scene.environment = null;
    this.envTarget?.dispose();
    this.pmrem.dispose();
    this.textures.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private frameFor(altitudeM: number) {
    return cameraFrame(altitudeM, this.extent, this.centerY, this.camera.aspect, this.cameraMode, this.framing);
  }

  private modules(): SceneModule[] {
    const list: SceneModule[] = [this.environment];
    if (this.pad) list.push(this.pad);
    if (this.rocket) list.push(this.rocket);
    if (this.propulsion) list.push(this.propulsion);
    return list;
  }

  private createPost() {
    const budget = this.budget;
    // Without reversed-Z, Low draws straight to the canvas; with it, even Low renders offscreen for the float depth buffer.
    const direct = !this.floatColor || (this.depthMode === 'logarithmic' && this.frame.quality === 'low');
    return new PostPipeline(this.renderer, this.scene, this.camera, this.depthMode, this.snapshot, {
      msaaSamples: budget.msaaSamples, bloom: budget.bloom, ambientOcclusion: budget.ambientOcclusion, direct,
    });
  }

  /** Loads the HDRI tier, extracts its sun into the directional light and builds the PMREM from the rest. */
  private loadHdri(tier: QualityBudget['hdri']) {
    this.hdriTier = tier;
    this.hdriFailed = false;
    const request: TextureRequest = { key: 'hdri', path: hdriPath(tier), colorSpace: 'linear', kind: 'hdr' };
    void this.track([request]).then(set => {
      const texture = set.get('hdri');
      if (this.disposed || this.hdriTier !== tier) return;
      if (!texture) {
        // The previous tier's HDRI, if any, stays in use. With none at all, the raster view keeps its
        // fallback lights, but a photo would have nothing to trace with.
        if (!this.hdri) { this.hdriFailed = true; this.emitStatus(); }
        return;
      }
      const image = texture.image as { data: Float32Array | Uint16Array; width: number; height: number };
      const { sun, clampedData } = extractSun({ width: image.width, height: image.height, data: image.data, halfFloat: texture.type === THREE.HalfFloatType, flipY: texture.flipY });
      const clamped = new THREE.DataTexture(clampedData, image.width, image.height, THREE.RGBAFormat, texture.type);
      clamped.mapping = THREE.EquirectangularReflectionMapping;
      clamped.colorSpace = THREE.LinearSRGBColorSpace;
      clamped.flipY = texture.flipY;
      clamped.minFilter = clamped.magFilter = THREE.LinearFilter;
      clamped.generateMipmaps = false;
      clamped.needsUpdate = true;
      const target = this.pmrem.fromEquirectangular(clamped);
      clamped.dispose();
      this.envTarget?.dispose();
      this.envTarget = target;
      const previous = this.hdri;
      this.hdri = texture;
      this.envScale = sun.envScale;
      this.scene.environment = target.texture;
      this.lights.setSun(sun);
      this.lights.setEnvironmentReady(true);
      this.photo.invalidate();
      // Any photo using the previous tier's HDRI has just been stopped, so it can go.
      if (previous && previous !== texture) this.textures.release(path => path === previous.name);
    });
  }

  private loadTextures(module: SceneModule) {
    const requests = module.textureRequests(this.frame.quality);
    if (requests.length === 0) return;
    void this.track(requests).then(set => {
      // A module rebuilt while its textures loaded was disposed; its replacement makes its own request.
      if (this.disposed || !this.isLive(module)) return;
      module.applyTextures(set);
    });
  }

  /** Loads through the shared cache while counting progress across every outstanding request. */
  private track(requests: readonly TextureRequest[]) {
    this.loadTotal += requests.length;
    this.emitStatus();
    return this.textures.load(requests, () => { this.loadDone++; this.emitStatus(); }).finally(() => {
      if (this.loadDone >= this.loadTotal) { this.loadDone = 0; this.loadTotal = 0; }
      this.emitStatus();
    });
  }

  private emitStatus() {
    if (this.disposed) return;
    const status: RuntimeStatus = {
      loading: this.loadTotal === 0 ? 1 : Math.min(0.999, this.loadDone / this.loadTotal),
      photoSamples: this.photo.samples, photoPhase: this.photo.phase,
      photoSupported: this.floatColor, photoLightingFailed: this.hdriFailed, depthMode: this.depthMode,
    };
    const last = this.lastStatus;
    if (last && last.loading === status.loading && last.photoSamples === status.photoSamples && last.photoPhase === status.photoPhase
      && last.photoLightingFailed === status.photoLightingFailed) return;
    this.lastStatus = status;
    this.options.onStatus?.(status);
  }

  /** The smoke shader lights itself: hand it the current sun, sky and ground irradiance (no allocation). */
  private pushLighting() {
    this.propulsion?.setLighting(this.lights.writeLighting(this.sceneLighting));
  }

  private isLive(module: SceneModule) {
    return module === this.environment || module === this.rocket || module === this.pad || module === this.propulsion;
  }

  private disposeRocket() {
    for (const module of [this.propulsion, this.pad, this.rocket]) {
      if (!module) continue;
      module.root.removeFromParent(); module.dispose();
    }
    this.rocket = null; this.pad = null; this.propulsion = null;
  }

  private resize() {
    const { container } = this.options;
    const width = container.clientWidth, height = container.clientHeight;
    if (!width || !height) return;
    this.renderer.setSize(width, height); this.camera.aspect = width / height; this.camera.updateProjectionMatrix();
    // The framing depends on the aspect: if the rocket was framed before the container had a size, frame it again.
    const firstSize = !this.sized; this.sized = true;
    if (firstSize && this.rocket) this.resetCamera();
    this.renderer.getDrawingBufferSize(this.frame.resolution);
    this.post.setSize(this.frame.resolution.x, this.frame.resolution.y);
    this.photo.resized();
  }

  private keyboard(event: KeyboardEvent) {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '=', '-', 'Home'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Home') { this.resetCamera(); return; }
    const { camera, orbit } = this;
    const offset = camera.position.clone().sub(orbit.target);
    const spherical = new THREE.Spherical().setFromVector3(offset);
    if (event.key === 'ArrowLeft') spherical.theta -= 0.12;
    if (event.key === 'ArrowRight') spherical.theta += 0.12;
    if (event.key === 'ArrowUp') spherical.phi -= 0.12;
    if (event.key === 'ArrowDown') spherical.phi += 0.12;
    if (event.key === '+' || event.key === '=') spherical.radius *= 0.88;
    if (event.key === '-') spherical.radius /= 0.88;
    spherical.phi = Math.max(0.05, Math.min(orbit.maxPolarAngle, spherical.phi));
    spherical.radius = Math.max(orbit.minDistance, Math.min(orbit.maxDistance, spherical.radius));
    camera.position.copy(orbit.target).add(offset.setFromSpherical(spherical)); orbit.update();
  }

  /** Module updates and overlays for the current frame state. */
  private updateScene() {
    const frame = this.frame, altitude = frame.altitudeM, camera = this.camera;
    this.environment.update(frame);
    this.pad!.update(frame); this.rocket!.update(frame); this.propulsion!.update(frame);
    const path = this.pathPositions;
    path[0] = 0; path[1] = frame.groundY - altitude; path[2] = 0; path[3] = 0; path[4] = 0; path[5] = 0;
    this.flightPath.geometry.attributes['position']!.needsUpdate = true;
    this.flightPath.visible = this.cameraMode === 'landscape' && altitude > this.extent;
    const markerDistance = camera.position.distanceTo(this.marker.position);
    this.marker.visible = markerDistance > this.extent * 12;
    this.marker.quaternion.copy(camera.quaternion);
    this.marker.scale.setScalar(markerDistance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 18 / Math.max(1, this.options.container.clientHeight));
  }

  private render() {
    if (!this.rocket || !this.propulsion || !this.pad) return;
    const now = performance.now();
    const playback = this.options.playback.read();
    const frame = this.frame;
    const time = playback.pending ? 0 : playback.timeS;
    frame.seeked = time < this.previousTime - 1e-6 || time - this.previousTime > 0.25;
    this.previousTime = time;
    frame.timeS = time;
    frame.pending = playback.pending; frame.playing = playback.playing; frame.evaluate = playback.evaluate;
    frame.state = playback.pending ? null : playback.evaluate?.(time) ?? null;
    frame.altitudeM = frame.state?.altitudeM ?? 0;
    frame.wallTimeS = (now - this.startMs) / 1000;
    frame.deltaS = Math.min(0.1, (now - this.lastMs) / 1000); this.lastMs = now;
    frame.reducedMotion = this.reduced.matches;
    const altitude = frame.altitudeM;
    const { camera, orbit } = this;
    // The rocket and world use true metres. Pull back to keep pad and vehicle in the same frame.
    const framing = this.frameFor(altitude);
    camera.position.y += framing.targetY - orbit.target.y;
    orbit.target.y = framing.targetY;
    camera.position.sub(orbit.target).multiplyScalar(framing.distance / this.previousDistance).add(orbit.target);
    this.previousDistance = framing.distance;
    orbit.minDistance = framing.distance * 0.18; orbit.maxDistance = framing.distance * 6;
    orbit.update();

    // Clip planes from the closest visible surface and the horizon (see camera.ts).
    const padY = frame.groundY - altitude;
    this.rocketCenter.set(0, this.centerY, 0);
    const viewDistance = camera.position.distanceTo(orbit.target);
    const clip = this.clipInput;
    clip.heightAboveTerrainM = camera.position.y - (this.environment.surfaceY(camera.position.x, camera.position.z) - altitude);
    clip.cameraAltitudeM = camera.position.y - padY;
    clip.rocketDistanceM = camera.position.distanceTo(this.rocketCenter); clip.rocketRadiusM = this.rocketRadius;
    const planes = clipPlanes(clip, this.planes);
    if (Math.abs(camera.near - planes.near) > camera.near * 0.01 || Math.abs(camera.far - planes.far) > camera.far * 0.01) {
      camera.near = planes.near; camera.far = planes.far; camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();

    // Sun, sky light and the one shadow map.
    const darkness = skyDarknessAt(altitude);
    const closeup = this.cameraMode === 'closeup';
    const shadows = closeup || altitude <= SHADOW_ALTITUDE_LIMIT_M;
    this.shadowFocus.copy(orbit.target);
    const radius = closeup ? Math.max(this.extent * 0.8, viewDistance * 0.7) : Math.max(viewDistance * 0.75, this.extent * 1.5, 16);
    this.gridOrigin.set(0, -altitude, 0);
    const light = this.lightInput;
    light.radius = radius; light.shadows = shadows; light.shadowMapSize = this.budget.shadowMapSize; light.skyDarkness = darkness;
    this.lights.update(light);
    this.renderer.shadowMap.autoUpdate = shadows;
    if (this.scene.environment) this.scene.environmentIntensity = this.envScale * (1 - 0.85 * darkness);
    frame.sunDirection.copy(this.lights.direction);
    this.pushLighting();
    frame.depthTexture = this.post.usesComposer ? this.snapshot?.texture ?? null : null;
    this.post.updateAmbientOcclusion(viewDistance, orbit.target);

    if (this.photo.frame(time, playback.playing, playback.pending)) return;
    this.updateScene();
    this.post.render();
  }
}
