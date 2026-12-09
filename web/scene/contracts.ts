/**
 * Shared contracts between the 3D scene runtime and its modules.
 *
 * Everything in this file (and every module a test imports) must stay free of DOM
 * APIs: the vitest suite runs in Node. Browser-only work (texture decoding, canvas
 * decals, post-processing, path tracing) lives in `*.browser.ts` files.
 */
import type * as THREE from 'three';
import type { createPlaybackEvaluator } from '../playback.js';

export type Quality = 'high' | 'balanced' | 'low';
/** 'reversed' = reversed-Z into a float depth texture; 'logarithmic' = fallback without EXT_clip_control. */
export type DepthMode = 'reversed' | 'logarithmic';
export type Evaluate = ReturnType<typeof createPlaybackEvaluator>;
export type PlaybackState = ReturnType<Evaluate>;

/**
 * Read-only view of one rendered frame. The runtime owns one instance and mutates it
 * in place each frame, so modules must not keep references to its vectors after update().
 */
export interface FrameContext {
  /** Playback clock in seconds; 0 while a new flight is calculating. */
  readonly timeS: number;
  /** Rocket altitude above the pad, metres. The rocket stays at the scene origin; the ground moves by -altitudeM. */
  readonly altitudeM: number;
  readonly state: PlaybackState | null;
  /** Evaluates the flight at any time; pure, so it is safe for stateless effects such as smoke. */
  readonly evaluate: Evaluate | null;
  readonly pending: boolean;
  readonly playing: boolean;
  /** True when the clock jumped (backwards, or forwards by more than a normal frame) since the previous frame. */
  readonly seeked: boolean;
  /** Wall-clock seconds since the scene started; use for wind and flicker, never for flight state. */
  readonly wallTimeS: number;
  /** Wall-clock seconds since the previous frame (clamped to 0.1). */
  readonly deltaS: number;
  readonly camera: THREE.PerspectiveCamera;
  /** Scene-space Y of the pad surface when altitude is 0 (slightly below the nozzle). */
  readonly groundY: number;
  /** Unit vector from the scene towards the sun. */
  readonly sunDirection: THREE.Vector3;
  readonly depthMode: DepthMode;
  /** Scene depth from the main pass, when the renderer has one (reversed mode only); for soft particles. */
  readonly depthTexture: THREE.DepthTexture | null;
  /** Drawing-buffer size in pixels. */
  readonly resolution: THREE.Vector2;
  readonly quality: Quality;
  readonly reducedMotion: boolean;
}

/** A texture file a module wants. The runtime loads it in the browser; tests only check the path exists. */
export interface TextureRequest {
  /** Module-local key used in applyTextures. */
  readonly key: string;
  /** Path under public/, without a leading slash, e.g. 'scene-assets/ground/grass/color-2k.webp'. */
  readonly path: string;
  readonly colorSpace: 'srgb' | 'linear';
  readonly kind: 'image' | 'hdr';
}
export type TextureSet = ReadonlyMap<string, THREE.Texture>;

/**
 * Every scene part follows this lifecycle:
 * build synchronously with placeholder materials → runtime loads textureRequests() →
 * applyTextures() (may arrive late, may be partial) → update() every frame → dispose().
 */
export interface SceneModule {
  readonly root: THREE.Object3D;
  textureRequests(quality: Quality): readonly TextureRequest[];
  /**
   * Must tolerate missing keys (a failed download keeps the placeholder look). Textures are shared and
   * owned by the runtime cache: do not dispose or mutate them. For a different repeat/offset, clone()
   * (clones share the decoded image) and dispose your clone in dispose().
   */
  applyTextures(textures: TextureSet): void;
  update(frame: FrameContext): void;
  /** Dispose geometries and materials this module created (not loaded textures). */
  dispose(): void;
  /** Objects to copy into the path-traced photo scene (near field only, never the 6,371 km Earth). */
  photoObjects?(): readonly THREE.Object3D[];
}

export interface RocketHandles {
  /** Child of the rocket root at the nozzle exit plane; local -Y points down the exhaust. */
  readonly nozzleExit: THREE.Object3D;
  readonly exitDiameterM: number;
  /** Angle around +Y (radians, 0 = +X) of the launch lug or rail buttons, so the pad rail lines up. */
  readonly railAngle: number;
  /** Distance from the rocket axis to the rail or rod centreline, metres. */
  readonly railOffsetM: number;
  /** Nose tip height above the nozzle exit, metres. */
  readonly lengthM: number;
}

/** Text painted onto a canvas texture for rocket decals (browser only; Node tests get no painter). */
export interface DecalSpec {
  readonly lines: readonly string[];
  readonly widthPx: number;
  readonly heightPx: number;
  readonly foreground: string;
  /** null = transparent background. */
  readonly background: string | null;
}
export type DecalPainter = (spec: DecalSpec) => THREE.Texture;

/**
 * Path-traced photo mode can only render MeshStandard/MeshPhysical materials. A module using a custom
 * ShaderMaterial (flame, smoke, sky) sets `material.userData.photo` to describe a stand-in; materials
 * without it are skipped by the photo scene.
 */
export interface PhotoStandIn {
  readonly color: string;
  /** Emissive strength for glowing stand-ins (flame); 0 for non-emissive. */
  readonly emissiveIntensity: number;
  readonly opacity: number;
}

/** What the propulsion module needs to pick a flame and smoke look. */
export interface MotorLookInput {
  /** Display name from the bundled record, e.g. 'AeroTech H128W' or 'Estes C6'. */
  readonly motorName: string;
  readonly impulseClass: string;
  /** True for a synthesized grain-geometry motor (no manufacturer propellant). */
  readonly synthesized: boolean;
}
