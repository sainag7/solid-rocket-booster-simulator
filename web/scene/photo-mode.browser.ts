import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import type { WebGLPathTracer } from 'three-gpu-pathtracer';
import { buildPhotoScene } from './photo-scene.js';
import type { PhotoScene } from './photo-scene.js';
import { makeCopyMaterial } from './post.browser.js';
import type { QualityBudget } from './quality.js';

type PathTracerModule = typeof import('three-gpu-pathtracer');
let modulePromise: Promise<PathTracerModule> | null = null;
let loadedModule: PathTracerModule | null = null;
/** The path tracer (and three-mesh-bvh) is a separate chunk, fetched the first time photo mode is used. */
function loadPathTracer() {
  // A failed fetch (offline, or a redeploy replaced the chunk) is not cached, so the next toggle retries.
  modulePromise ??= import('three-gpu-pathtracer').then(module => (loadedModule = module), (error: unknown) => { modulePromise = null; throw error; });
  return modulePromise;
}

/**
 * off → (toggle on) waiting → (playback paused) preparing → rendering → complete.
 * Any clock movement or playback resuming leaves photo mode altogether.
 */
export type PhotoPhase = 'off' | 'waiting' | 'preparing' | 'rendering' | 'complete';

/**
 * How far the camera may drift before a photo restarts: 3e-4 of the distance to the photo's focus and
 * about 3e-4 rad of rotation, roughly a third of a pixel. OrbitControls damping keeps nudging the camera
 * by ever smaller amounts long after a drag; restarting on each nudge hid the photo for seconds. The
 * photo and its raster backdrop always share one camera, so the leftover drift never shows.
 */
const POSITION_TOLERANCE = 3e-4;
const ROTATION_TOLERANCE = 1.125e-8; // 1 - cos(θ/2) for θ = 3e-4 rad

/** Internals of three-gpu-pathtracer 0.0.28 that WebGLPathTracer.dispose() leaves allocated. */
interface PathTracerInternals {
  _pathTracer: { material: THREE.ShaderMaterial };
  _lowResPathTracer: { dispose(): void; material: THREE.ShaderMaterial };
  _quad: FullScreenQuad & { material: THREE.ShaderMaterial };
}

/** One path-traced still: the tracer, its scene and a camera that never touches the raster renderer. */
class PhotoSession {
  private readonly tracer: WebGLPathTracer;
  private readonly copy = makeCopyMaterial();
  private readonly backdropQuad = new FullScreenQuad(this.copy);
  /**
   * The main camera uses a reversed-Z projection, which would put the tracer's ray origins (NDC z = -1)
   * in the wrong place; this copy keeps a standard projection because it is never rasterised.
   */
  readonly camera = new THREE.PerspectiveCamera();
  private readonly position = new THREE.Vector3();
  private readonly quaternion = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private synced = false;
  private photo: PhotoScene | null = null;

  constructor(module: PathTracerModule, private readonly renderer: THREE.WebGLRenderer, budget: QualityBudget, reducedMotion: boolean) {
    const tracer = new module.WebGLPathTracer(renderer);
    tracer.bounces = budget.photo.bounces;
    tracer.transmissiveBounces = 4;
    tracer.filterGlossyFactor = 0.5;
    tracer.multipleImportanceSampling = true;
    tracer.renderScale = budget.photo.renderScale;
    tracer.textureSize.set(budget.photo.textureSize, budget.photo.textureSize);
    tracer.tiles.set(3, 3);
    tracer.minSamples = 2;
    tracer.renderDelay = 0;
    tracer.fadeDuration = reducedMotion ? 0 : 450;
    tracer.dynamicLowRes = false;
    // The runtime draws the raster frame underneath itself; the photo scene has a transparent background,
    // so the far landscape, Earth and sky the photo scene leaves out still show behind it.
    tracer.rasterizeScene = false;
    tracer.renderToCanvasCallback = (_target, renderer, quad) => {
      const autoClear = renderer.autoClear;
      renderer.autoClear = false;
      (quad as FullScreenQuad & { material: THREE.Material }).material.blending = THREE.NormalBlending;
      quad.render(renderer);
      renderer.autoClear = autoClear;
    };
    this.tracer = tracer;
  }

  get samples() { return this.tracer.samples; }

  setScene(photo: PhotoScene, camera: THREE.PerspectiveCamera, focusDistance: number) {
    this.photo?.dispose();
    this.photo = photo;
    this.syncCamera(camera, focusDistance);
    // The material texture array is a WebGLArrayRenderTarget, which swaps in its own texture without
    // linking it back (texture.renderTarget stays unset), so dispose() could not reach the target that
    // owns the GL allocation. Note the owner when the tracer first renders into it.
    const materialTextures: unknown = (this.tracer as unknown as PathTracerInternals)._pathTracer.material.uniforms['textures']?.value;
    const renderer = this.renderer;
    const setRenderTarget = renderer.setRenderTarget;
    renderer.setRenderTarget = (target, ...rest) => {
      const texture = target?.textures[0] as { renderTarget: unknown } | undefined;
      if (target && texture && texture === materialTextures && !texture.renderTarget) texture.renderTarget = target;
      setRenderTarget.call(renderer, target, ...rest);
    };
    // Builds the BVH synchronously; the caller shows "Preparing" first.
    try { this.tracer.setScene(photo.scene, this.camera); }
    finally { renderer.setRenderTarget = setRenderTarget; }
  }

  /**
   * Copies the main camera; returns true (and restarts accumulation) when the view changed by more
   * than the tolerances. `focusDistance` is the camera's distance to what the photo is focused on.
   */
  syncCamera(main: THREE.PerspectiveCamera, focusDistance: number) {
    const camera = this.camera;
    main.matrixWorld.decompose(this.position, this.quaternion, this.scale);
    const tolerance = POSITION_TOLERANCE * focusDistance;
    if (this.synced && camera.fov === main.fov && camera.aspect === main.aspect && camera.zoom === main.zoom
      && camera.near === main.near && camera.far === main.far
      && this.position.distanceToSquared(camera.position) <= tolerance * tolerance
      && 1 - Math.abs(this.quaternion.dot(camera.quaternion)) <= ROTATION_TOLERANCE) return false;
    this.synced = true;
    camera.position.copy(this.position); camera.quaternion.copy(this.quaternion); camera.scale.copy(this.scale);
    camera.fov = main.fov; camera.aspect = main.aspect; camera.zoom = main.zoom;
    camera.near = main.near; camera.far = main.far;
    camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    if (this.photo) { this.tracer.pausePathTracing = false; this.tracer.updateCamera(); }
    return true;
  }

  pause(paused: boolean) { this.tracer.pausePathTracing = paused; }

  render(backdrop: THREE.Texture | null) {
    this.renderer.setRenderTarget(null);
    if (backdrop) {
      this.copy.uniforms['tDiffuse']!.value = backdrop;
      this.backdropQuad.render(this.renderer);
    }
    this.tracer.renderSample();
  }

  dispose() {
    const tracer = this.tracer as unknown as WebGLPathTracer & PathTracerInternals;
    const material = tracer._pathTracer.material;
    tracer.dispose();
    tracer._lowResPathTracer.dispose();
    // The tracer frees its targets but not the scene data it uploaded (BVH, attributes, materials, env CDF).
    for (const shaderMaterial of [material, tracer._lowResPathTracer.material]) {
      for (const uniform of Object.values(shaderMaterial.uniforms)) {
        const value: unknown = uniform.value;
        if (value instanceof THREE.Texture && value.renderTarget) value.renderTarget.dispose();
        else if (value && typeof (value as { dispose?: unknown }).dispose === 'function') (value as { dispose(): void }).dispose();
        // Structs without dispose() (the lights struct) still own textures.
        else if (value && typeof value === 'object') for (const inner of Object.values(value)) if (inner instanceof THREE.Texture) inner.dispose();
      }
      shaderMaterial.dispose();
    }
    this.photo?.dispose(); this.photo = null;
    this.copy.dispose(); this.backdropQuad.dispose();
  }
}

export interface PhotoHost {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera: THREE.PerspectiveCamera;
  budget(): QualityBudget;
  reducedMotion(): boolean;
  /**
   * The original HDRI (sun intact; the tracer importance-samples it) and the raster's environment
   * intensity; null while it loads, 'failed' when it could not be loaded.
   */
  environment(): { readonly texture: THREE.Texture; readonly intensity: number } | 'failed' | null;
  photoObjects(): THREE.Object3D[];
  /** Where the photo is focused and how far scenery is copied from there. */
  focus(target: THREE.Vector3): number;
  /** Updates the scene for the current frame and renders the finished raster image offscreen. */
  renderBackdrop(): THREE.Texture | null;
  /** Phase or sample count changed. */
  changed(): void;
  /** Photo mode ended by itself (the clock moved or playback resumed). */
  exited(): void;
}

/** Path-traced photo mode state machine; the runtime calls frame() every frame. */
export class PhotoController {
  phase: PhotoPhase = 'off';
  private requested = false;
  private session: PhotoSession | null = null;
  private anchorTimeS = 0;
  private generation = 0;
  private building = false;
  private backdropDirty = true;
  private backdrop: THREE.Texture | null = null;
  private reportedSamples = -1;
  private readonly focus = new THREE.Vector3();

  constructor(private readonly host: PhotoHost) {}

  get active() { return this.phase === 'preparing' || this.phase === 'rendering' || this.phase === 'complete'; }
  /** Whole samples per pixel while a photo is rendering, otherwise null. */
  get samples(): number | null {
    return this.session && (this.phase === 'rendering' || this.phase === 'complete') ? Math.floor(this.session.samples) : null;
  }

  setRequested(requested: boolean) {
    if (requested === this.requested) return;
    this.requested = requested;
    if (requested) { this.setPhase('waiting'); void loadPathTracer().catch((error: unknown) => { console.error('Path tracer failed to load.', error); this.exit(); }); }
    else this.stop('off');
  }

  /** The scene was rebuilt (quality or rocket change): start a new photo from the current state. */
  invalidate() { if (this.active) this.stop('waiting'); }
  /** Canvas resized: the raster backdrop must be redrawn (the tracer resizes itself). */
  resized() { this.backdropDirty = true; }

  /** Returns true when it drew this frame itself. */
  frame(timeS: number, playing: boolean, pending: boolean): boolean {
    if (!this.requested) return false;
    if (this.phase === 'waiting') {
      if (playing || pending) return false;
      this.anchorTimeS = timeS; this.building = false; this.setPhase('preparing');
      return false;
    }
    if (playing || pending || Math.abs(timeS - this.anchorTimeS) > 1e-6) { this.exit(); return false; }
    if (this.phase === 'preparing') { this.maybeBuild(); return false; }
    const session = this.session;
    if (!session) return false;
    if (session.syncCamera(this.host.camera, this.host.camera.position.distanceTo(this.focus))) {
      this.backdropDirty = true;
      if (this.phase === 'complete') this.setPhase('rendering');
    }
    if (this.backdropDirty) { this.backdrop = this.host.renderBackdrop(); this.backdropDirty = false; }
    session.render(this.backdrop);
    const samples = Math.floor(session.samples);
    if (this.phase === 'rendering' && samples >= this.host.budget().photo.sampleTarget) { session.pause(true); this.setPhase('complete'); }
    if (samples !== this.reportedSamples) { this.reportedSamples = samples; this.host.changed(); }
    return true;
  }

  dispose() { this.requested = false; this.stop('off', false); }

  private maybeBuild() {
    if (this.building) return;
    const environment = this.host.environment();
    // Without the HDRI there is nothing to light the photo; leave rather than wait forever.
    if (environment === 'failed') { this.exit(); return; }
    if (!environment || !loadedModule) return;
    const module = loadedModule;
    this.building = true;
    const generation = ++this.generation;
    // Let the "Preparing" status paint before the synchronous BVH build.
    window.setTimeout(() => {
      if (generation !== this.generation || this.phase !== 'preparing') return;
      try {
        const budget = this.host.budget();
        const radius = this.host.focus(this.focus);
        const photo = buildPhotoScene(this.host.photoObjects(), { focus: this.focus, radiusM: radius, triangleBudget: budget.photo.triangleBudget });
        photo.scene.environment = environment.texture;
        photo.scene.environmentIntensity = environment.intensity;
        photo.scene.background = null;
        this.session ??= new PhotoSession(module, this.host.renderer, budget, this.host.reducedMotion());
        this.session.setScene(photo, this.host.camera, this.host.camera.position.distanceTo(this.focus));
        this.backdropDirty = true; this.reportedSamples = -1;
        this.setPhase('rendering');
      } catch (error) {
        console.error('Could not build the ray-traced photo.', error);
        this.exit();
      }
    }, 40);
  }

  private exit() {
    this.requested = false;
    this.stop('off');
    this.host.exited();
  }

  private stop(phase: PhotoPhase, notify = true) {
    this.generation++;
    this.building = false;
    this.session?.dispose(); this.session = null;
    this.backdrop = null; this.backdropDirty = true; this.reportedSamples = -1;
    this.phase = phase;
    if (notify) this.host.changed();
  }

  private setPhase(phase: PhotoPhase) {
    if (phase === this.phase) return;
    this.phase = phase;
    this.host.changed();
  }
}
