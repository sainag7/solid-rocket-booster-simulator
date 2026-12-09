import * as THREE from 'three';
import type { DepthMode } from './contracts.js';

export interface GpuSupport {
  /** EXT_clip_control: reversed-Z is possible. */
  readonly clipControl: boolean;
  /** EXT_color_buffer_float: half/float colour targets (HDR post, path tracer). */
  readonly floatColor: boolean;
}

let probed: GpuSupport | null = null;

/**
 * Checks the extensions on a throwaway WebGL2 context (once per page; it is released at once),
 * because WebGLRenderer silently falls back to a plain depth buffer when reversed-Z is unsupported.
 */
export function probeGpu(): GpuSupport {
  if (probed) return probed;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
  if (!gl) return probed = { clipControl: false, floatColor: false };
  probed = { clipControl: gl.getExtension('EXT_clip_control') !== null, floatColor: gl.getExtension('EXT_color_buffer_float') !== null };
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return probed;
}

export interface CreatedRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly depthMode: DepthMode;
  readonly floatColor: boolean;
}

/**
 * Reversed-Z only pays off with a float depth buffer, which only an offscreen target can have, so it
 * needs float colour targets as well; the post pipeline renders the scene into one. Otherwise fall back
 * to a logarithmic depth buffer (which disables early-Z, GTAO and soft particles).
 */
export function createRenderer(): CreatedRenderer {
  const gpu = probeGpu();
  const reversed = gpu.clipControl && gpu.floatColor;
  const renderer = new THREE.WebGLRenderer({
    antialias: false, alpha: false, stencil: false, powerPreference: 'high-performance',
    // In reversed mode nothing depth-tested is drawn straight to the canvas.
    depth: !reversed,
    reversedDepthBuffer: reversed, logarithmicDepthBuffer: !reversed,
  });
  const depthMode: DepthMode = renderer.capabilities.reversedDepthBuffer ? 'reversed' : 'logarithmic';
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // AgX rolls bright, saturated emitters (flame, sun glints) off towards white like film instead of
  // clipping or skewing their hue as ACES does; exposure is set against sunlit white = 1.0.
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = TONE_MAPPING_EXPOSURE;
  renderer.setClearColor(0x000000, 1);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  return { renderer, depthMode, floatColor: gpu.floatColor && renderer.extensions.has('EXT_color_buffer_float') };
}

/** Scene-linear radiance 1.0 is sunlit white diffuse; AgX puts 18% grey near the middle of the display range. */
export const TONE_MAPPING_EXPOSURE = 1.0;
