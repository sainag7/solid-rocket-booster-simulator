import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Configuration } from '../configuration.js';
import { buildEnvironment } from '../launch-environment.js';
import type { EnvironmentModule } from '../launch-environment.js';
import { motorPresets } from '../motor-presets.js';
import { createRocket } from '../rocket-model.js';
import type { RocketModule } from '../rocket-model.js';
import { cameraFrame } from '../scene-scale.js';
import type { CameraMode } from '../scene-scale.js';
import { TextureCache } from './assets.browser.js';
import { paintDecal } from './rocket/decals.browser.js';
import type { DepthMode, Evaluate, FrameContext, PlaybackState, Quality, SceneModule } from './contracts.js';
import { disposeTree } from './dispose.js';
import { createLaunchPad } from './launch-pad.js';
import type { LaunchPadModule } from './launch-pad.js';
import { createPropulsion } from './propulsion/index.js';
import type { PropulsionModule } from './propulsion/index.js';

export interface PlaybackReader {
  /** Called every frame; must be cheap. */
  read(): { readonly timeS: number; readonly evaluate: Evaluate | null; readonly playing: boolean; readonly pending: boolean };
}
export interface RuntimeStatus {
  /** 0..1 while textures load, 1 when idle. */
  readonly loading: number;
  /** Path-traced photo progress, or null when photo mode is off. */
  readonly photoSamples: number | null;
}
export interface RuntimeOptions {
  readonly container: HTMLElement;
  readonly playback: PlaybackReader;
  readonly quality: Quality;
  readonly onError: (message: string) => void;
  readonly onStatus?: (status: RuntimeStatus) => void;
}

interface Frame extends FrameContext {
  timeS: number; altitudeM: number; state: PlaybackState | null; evaluate: Evaluate | null;
  pending: boolean; playing: boolean; seeked: boolean; wallTimeS: number; deltaS: number;
  groundY: number; depthMode: DepthMode; depthTexture: THREE.DepthTexture | null; quality: Quality; reducedMotion: boolean;
}

/**
 * Long-lived 3D scene. One WebGL context per mount; rocket swaps and quality changes rebuild
 * only the affected modules, and textures are cached across rebuilds.
 */
export class SceneRuntime {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(38, 1, 0.01, 32000000);
  private readonly orbit: OrbitControls;
  private readonly textures: TextureCache;
  private readonly environment: EnvironmentModule;
  private readonly reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  private readonly frame: Frame;
  private readonly flightPath: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly pathPositions = new Float32Array(6);
  private readonly marker: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private readonly sun: THREE.DirectionalLight;
  private rocket: RocketModule | null = null;
  private pad: LaunchPadModule | null = null;
  private propulsion: PropulsionModule | null = null;
  private configuration: Configuration | null = null;
  private cutaway = false;
  private cameraMode: CameraMode = 'landscape';
  private extent = 1;
  private centerY = 0.5;
  private previousDistance = 1;
  private previousTime = 0;
  private startMs = performance.now();
  private lastMs = performance.now();
  private loadGeneration = 0;
  private disposed = false;
  private readonly cleanup: (() => void)[] = [];

  constructor(private readonly options: RuntimeOptions) {
    const { container } = options;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, logarithmicDepthBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor('#c9e2f2');
    const canvas = this.renderer.domElement;
    container.appendChild(canvas);
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', '3D rocket. Drag or use arrow keys to orbit. Scroll or use plus and minus to zoom. Home resets the camera.');
    this.textures = new TextureCache(this.renderer.capabilities.getMaxAnisotropy());
    this.orbit = new OrbitControls(this.camera, canvas);
    this.orbit.enableDamping = true; this.orbit.dampingFactor = 0.09;
    this.orbit.enablePan = false; this.orbit.maxPolarAngle = Math.PI * 0.49;

    this.scene.add(new THREE.HemisphereLight('#e2f3ff', '#526355', 2.6));
    this.sun = new THREE.DirectionalLight('#fff0d5', 3.3); this.sun.position.set(4, 8, 5); this.scene.add(this.sun);
    const rim = new THREE.DirectionalLight('#93c9ff', 1.8); rim.position.set(-3, 2, -4); this.scene.add(rim);

    this.frame = {
      timeS: 0, altitudeM: 0, state: null, evaluate: null, pending: true, playing: false, seeked: true,
      wallTimeS: 0, deltaS: 0, camera: this.camera, groundY: 0, sunDirection: this.sun.position.clone().normalize(),
      depthMode: 'logarithmic', depthTexture: null, resolution: new THREE.Vector2(1, 1),
      quality: options.quality, reducedMotion: this.reduced.matches,
    };
    this.environment = buildEnvironment({ groundY: 0, quality: options.quality });
    this.scene.add(this.environment.root);
    this.scene.fog = this.environment.fog;
    this.loadTextures(this.environment);

    const pathGeometry = new THREE.BufferGeometry(); pathGeometry.setAttribute('position', new THREE.BufferAttribute(this.pathPositions, 3));
    this.flightPath = new THREE.Line(pathGeometry, new THREE.LineBasicMaterial({ color: '#e89242', transparent: true, opacity: 0.75 }));
    this.flightPath.frustumCulled = false; this.scene.add(this.flightPath);
    this.marker = new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 32), new THREE.MeshBasicMaterial({ color: '#ffac56', transparent: true, opacity: 0.95, depthTest: false, depthWrite: false }));
    this.marker.renderOrder = 10; this.scene.add(this.marker);

    const keyboard = (event: KeyboardEvent) => this.keyboard(event);
    canvas.addEventListener('keydown', keyboard);
    this.cleanup.push(() => canvas.removeEventListener('keydown', keyboard));
    const resize = new ResizeObserver(() => this.resize());
    resize.observe(container);
    this.cleanup.push(() => resize.disconnect());
    const visibility = () => this.renderer.setAnimationLoop(document.hidden ? null : () => this.render());
    document.addEventListener('visibilitychange', visibility);
    this.cleanup.push(() => document.removeEventListener('visibilitychange', visibility));
    const contextLost = (event: Event) => {
      event.preventDefault();
      this.renderer.setAnimationLoop(null);
      options.onError('The 3D graphics context was lost. Reload to restore it; telemetry and charts remain available.');
    };
    canvas.addEventListener('webglcontextlost', contextLost);
    this.cleanup.push(() => canvas.removeEventListener('webglcontextlost', contextLost));
    visibility();
  }

  /** Rebuilds the rocket, its launch equipment, and exhaust; the environment and textures are kept. */
  setRocket(configuration: Configuration, cutaway: boolean) {
    if (this.configuration === configuration && this.cutaway === cutaway) return;
    const reframe = !this.configuration || this.configuration.bodyLengthM !== configuration.bodyLengthM || this.configuration.noseLengthM !== configuration.noseLengthM || this.configuration.finSpanM !== configuration.finSpanM;
    this.configuration = configuration; this.cutaway = cutaway;
    this.disposeRocket();
    const preset = motorPresets[configuration.impulseClass];
    const rocket = createRocket(configuration, { cutaway, quality: this.frame.quality, designation: preset.name.split(' ').at(-1) ?? configuration.impulseClass, decalPainter: paintDecal });
    const groundY = -configuration.motorDiameterM * 0.7;
    this.frame.groundY = groundY;
    this.environment.setGroundY(groundY);
    const pad = createLaunchPad(configuration, rocket.handles, groundY);
    const propulsion = createPropulsion({
      configuration, handles: rocket.handles, quality: this.frame.quality,
      look: { motorName: preset.name, impulseClass: configuration.impulseClass, synthesized: configuration.source === 'synthesized' },
    });
    this.scene.add(rocket.root, propulsion.root);
    this.environment.world.add(pad.root);
    this.rocket = rocket; this.pad = pad; this.propulsion = propulsion;
    for (const module of [rocket, pad, propulsion]) this.loadTextures(module);
    const bounds = new THREE.Box3().setFromObject(rocket.root);
    const size = bounds.getSize(new THREE.Vector3());
    this.extent = Math.max(size.x, size.y, size.z);
    this.centerY = bounds.getCenter(new THREE.Vector3()).y;
    this.camera.near = Math.max(0.0005, this.extent / 2000); this.camera.updateProjectionMatrix();
    this.marker.position.y = this.centerY;
    if (reframe) this.resetCamera();
  }

  setQuality(quality: Quality) {
    if (quality === this.frame.quality) return;
    this.frame.quality = quality;
    // Modules read counts at build time; rebuild the rocket-side modules now. The environment workstream
    // decides whether its own quality change needs a rebuild.
    const configuration = this.configuration;
    if (configuration) { this.configuration = null; this.setRocket(configuration, this.cutaway); }
    this.loadTextures(this.environment);
  }

  setCameraMode(mode: CameraMode) {
    if (mode === this.cameraMode) return;
    this.cameraMode = mode; this.resetCamera();
  }

  /** Placeholder until the renderer workstream adds the path-traced photo mode. */
  setPhotoMode(_enabled: boolean) { this.options.onStatus?.({ loading: 1, photoSamples: null }); }

  resetCamera() {
    const framing = this.framing(this.frame.altitudeM); this.previousDistance = framing.distance;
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
    this.orbit.dispose();
    this.disposeRocket();
    this.environment.dispose();
    disposeTree(this.flightPath); disposeTree(this.marker);
    this.textures.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private framing(altitudeM: number) {
    return cameraFrame(altitudeM, this.extent, this.centerY, this.camera.aspect, this.cameraMode);
  }

  private loadTextures(module: SceneModule) {
    const requests = module.textureRequests(this.frame.quality);
    if (requests.length === 0) return;
    const generation = ++this.loadGeneration;
    this.options.onStatus?.({ loading: 0, photoSamples: null });
    void this.textures.load(requests, (done, total) => {
      if (generation === this.loadGeneration) this.options.onStatus?.({ loading: done / total, photoSamples: null });
    }).then(set => {
      // A module rebuilt while its textures loaded was disposed; its replacement makes its own request.
      if (this.disposed || !this.isLive(module)) return;
      module.applyTextures(set);
    });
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
    this.renderer.getDrawingBufferSize(this.frame.resolution);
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
    const framing = this.framing(altitude);
    camera.position.y += framing.targetY - orbit.target.y;
    orbit.target.y = framing.targetY;
    camera.position.sub(orbit.target).multiplyScalar(framing.distance / this.previousDistance).add(orbit.target);
    this.previousDistance = framing.distance;
    orbit.minDistance = framing.distance * 0.18; orbit.maxDistance = framing.distance * 6;
    const requiredFar = Math.max(32000000, framing.distance * 8 + altitude * 2);
    if (Math.abs(camera.far - requiredFar) > camera.far * 0.02) { camera.far = requiredFar; camera.updateProjectionMatrix(); }
    orbit.update();
    this.environment.update(frame);
    this.pad.update(frame); this.rocket.update(frame); this.propulsion.update(frame);
    this.pathPositions.set([0, frame.groundY - altitude, 0, 0, 0, 0]); this.flightPath.geometry.attributes.position!.needsUpdate = true;
    this.flightPath.visible = this.cameraMode === 'landscape' && altitude > this.extent;
    const markerDistance = camera.position.distanceTo(this.marker.position);
    this.marker.visible = markerDistance > this.extent * 12;
    this.marker.quaternion.copy(camera.quaternion);
    this.marker.scale.setScalar(markerDistance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 18 / Math.max(1, this.options.container.clientHeight));
    this.renderer.render(this.scene, camera);
  }
}
