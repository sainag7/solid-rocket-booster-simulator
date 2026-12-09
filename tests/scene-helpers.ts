import * as THREE from 'three';
import type { FrameContext } from '../web/scene/contracts.js';

/** A FrameContext for Node tests; override only what a test cares about. */
export function makeFrame(overrides: Partial<FrameContext> = {}): FrameContext {
  return {
    timeS: 0, altitudeM: 0, state: null, evaluate: null, pending: false, playing: false, seeked: false,
    wallTimeS: 0, deltaS: 1 / 60, camera: new THREE.PerspectiveCamera(38, 1.6, 0.01, 32000000), groundY: -0.0126,
    sunDirection: new THREE.Vector3(0.4, 0.8, 0.5).normalize(), depthMode: 'reversed', depthTexture: null,
    resolution: new THREE.Vector2(1280, 800), quality: 'balanced', reducedMotion: false,
    ...overrides,
  };
}

/** Stand-in textures keyed like a module's requests, for exercising applyTextures without a DOM. */
export function fakeTextures(requests: readonly { key: string }[]): Map<string, THREE.Texture> {
  return new Map(requests.map(request => [request.key, new THREE.Texture()]));
}
