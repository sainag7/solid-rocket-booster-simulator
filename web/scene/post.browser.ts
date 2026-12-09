import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { CopyShader } from 'three/addons/shaders/CopyShader.js';
import type { DepthMode } from './contracts.js';

/**
 * Scene-linear luminance threshold for bloom. Sunlit white diffuse is 1.0 (see lighting.ts) and sunlit
 * white smoke stays under about 1.5, so only HDR emitters (the flame core at about 5 to 11, specular sun
 * glints) bloom.
 */
export const BLOOM_THRESHOLD = 1.8;
export const BLOOM_STRENGTH = 0.35;
export const BLOOM_RADIUS = 0.45;
const AO_INTENSITY = 0.85;
/** GTAO fades out between these view distances (camera to orbit target). */
const AO_FADE_START_M = 600;
const AO_FADE_END_M = 2500;
/** Smallest half-size of the box around the focus that receives AO. */
const AO_MIN_REACH_M = 40;

interface FramebufferProperties {
  __webglFramebuffer?: WebGLFramebuffer;
  __webglMultisampledFramebuffer?: WebGLFramebuffer;
}

export function makeCopyMaterial() {
  return new THREE.ShaderMaterial({
    name: 'CopyShader', uniforms: THREE.UniformsUtils.clone(CopyShader.uniforms),
    vertexShader: CopyShader.vertexShader, fragmentShader: CopyShader.fragmentShader,
    blending: THREE.NoBlending, depthTest: false, depthWrite: false, toneMapped: false,
  });
}

/**
 * Copies the opaque scene depth into its own float DepthTexture in the middle of the main pass:
 * a transparent, never-culled hook object sorted first among transparent objects blits the depth
 * attachment (resolving MSAA) before any transparent object draws. Soft particles and GTAO sample the
 * copy, so nothing ever samples a texture attached to the framebuffer being drawn (a feedback loop).
 */
export class DepthSnapshot {
  readonly target: THREE.WebGLRenderTarget;
  readonly hook: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private source: THREE.WebGLRenderTarget | null = null;

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    const depthTexture = new THREE.DepthTexture(1, 1, THREE.FloatType);
    depthTexture.name = 'scene-depth';
    this.target = new THREE.WebGLRenderTarget(1, 1, { format: THREE.RedFormat, type: THREE.UnsignedByteType, depthBuffer: true, depthTexture });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    this.hook = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, colorWrite: false }));
    this.hook.name = 'scene-depth-snapshot';
    this.hook.frustumCulled = false;
    this.hook.renderOrder = -1e9;
    this.hook.onBeforeRender = renderer => this.copy(renderer);
  }

  get texture(): THREE.DepthTexture { return this.target.depthTexture!; }

  /** The main scene target; the hook only acts while rendering into it. */
  setSource(source: THREE.WebGLRenderTarget | null) { this.source = source; }

  setSize(width: number, height: number) {
    if (this.target.width === width && this.target.height === height) return;
    this.target.setSize(width, height);
    this.renderer.initRenderTarget(this.target);
  }

  private copy(renderer: THREE.WebGLRenderer) {
    const source = this.source;
    if (!source || renderer.getRenderTarget() !== source) return;
    if (source.width !== this.target.width || source.height !== this.target.height) return;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const from = renderer.properties.get(source) as FramebufferProperties;
    const to = renderer.properties.get(this.target) as FramebufferProperties;
    const read = from.__webglMultisampledFramebuffer ?? from.__webglFramebuffer;
    if (!read || !to.__webglFramebuffer) return;
    const { width, height } = this.target;
    renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
    renderer.state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to.__webglFramebuffer);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    // Back to the framebuffer three bound for the scene pass (the same pattern three's MSAA resolve uses).
    renderer.state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, read);
  }

  dispose() {
    this.hook.removeFromParent();
    this.hook.geometry.dispose(); this.hook.material.dispose();
    this.target.dispose();
  }
}

/**
 * Renders the scene into its own HDR target (MSAA, float depth in reversed-Z mode), then copies the
 * resolved colour into the composer chain. Keeping the scene target out of the composer's ping-pong
 * buffers means those stay single-sample and depthless.
 */
class ScenePass extends Pass {
  readonly target: THREE.WebGLRenderTarget;
  private readonly copy = makeCopyMaterial();
  private readonly quad = new FullScreenQuad(this.copy);

  constructor(private readonly scene: THREE.Scene, private readonly camera: THREE.Camera, samples: number, floatDepth: boolean) {
    super();
    this.needsSwap = true;
    const options: THREE.RenderTargetOptions = { type: THREE.HalfFloatType, samples, depthBuffer: true, stencilBuffer: false };
    // The depth texture's type is what makes the (multisampled) depth buffer DEPTH_COMPONENT32F.
    if (floatDepth) options.depthTexture = new THREE.DepthTexture(1, 1, THREE.FloatType);
    this.target = new THREE.WebGLRenderTarget(1, 1, options);
    this.target.texture.name = 'scene-hdr';
    // Depth is consumed through DepthSnapshot; skip the per-frame MSAA depth resolve.
    if (floatDepth) this.target.resolveDepthBuffer = false;
  }

  override setSize(width: number, height: number) { this.target.setSize(width, height); }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget) {
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, this.camera);
    this.copy.uniforms['tDiffuse']!.value = this.target.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  override dispose() {
    this.target.depthTexture?.dispose();
    this.target.dispose(); this.copy.dispose(); this.quad.dispose();
  }
}

export interface PostSettings {
  readonly msaaSamples: number;
  readonly bloom: boolean;
  readonly ambientOcclusion: boolean;
  /** Low tier without reversed-Z: render straight to the canvas (log depth there) and skip the composer. */
  readonly direct: boolean;
}

/**
 * scene → [GTAO] → [bloom] → OutputPass (AgX tone mapping + sRGB). GTAO runs only in reversed-Z mode,
 * on the opaque depth snapshot, at half resolution on high-DPI screens.
 */
export class PostPipeline {
  private readonly composer: EffectComposer | null = null;
  private readonly scenePass: ScenePass | null = null;
  private readonly gtao: GTAOPass | null = null;
  private readonly bloom: UnrealBloomPass | null = null;
  private readonly output: OutputPass | null = null;
  private readonly aoBox = new THREE.Box3();

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly scene: THREE.Scene, private readonly camera: THREE.PerspectiveCamera,
    depthMode: DepthMode, private readonly snapshot: DepthSnapshot | null, settings: PostSettings) {
    if (settings.direct) { snapshot?.setSource(null); return; }
    const reversed = depthMode === 'reversed';
    const buffer = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, stencilBuffer: false });
    buffer.texture.name = 'post-a';
    this.composer = new EffectComposer(renderer, buffer);
    this.composer.renderTarget2.texture.name = 'post-b';
    this.composer.setPixelRatio(1);
    this.scenePass = new ScenePass(scene, camera, settings.msaaSamples, reversed);
    this.composer.addPass(this.scenePass);
    snapshot?.setSource(reversed ? this.scenePass.target : null);
    if (reversed && settings.ambientOcclusion && snapshot) {
      this.gtao = new GTAOPass(scene, camera, 1, 1, { depthTexture: snapshot.texture });
      this.gtao.updateGtaoMaterial({ radius: 0.25, distanceExponent: 1.5, thickness: 0.5, distanceFallOff: 1, scale: 1, samples: 16 });
      this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
      this.gtao.blendIntensity = AO_INTENSITY;
      this.composer.addPass(this.gtao);
    }
    if (settings.bloom) {
      this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD);
      this.composer.addPass(this.bloom);
    }
    this.output = new OutputPass();
    this.composer.addPass(this.output);
  }

  get usesComposer() { return this.composer !== null; }

  /** Drawing-buffer pixels. */
  setSize(width: number, height: number) {
    this.snapshot?.setSize(width, height);
    if (!this.composer) return;
    this.composer.setSize(width, height);
    // GTAO is smooth by nature; on dense screens half resolution is indistinguishable and 4× cheaper.
    if (this.gtao && width * height > 2_000_000) this.gtao.setSize(Math.ceil(width / 2), Math.ceil(height / 2));
  }

  /**
   * The world-space AO radius follows the framing, so contact shadows read the same at the pad and at
   * altitude. AO is confined to a box around the focus and fades out for distant views: a few metres of
   * contact shadow means nothing kilometres away, and on far terrain seen at grazing angles GTAO turns
   * into stripe artefacts.
   */
  updateAmbientOcclusion(viewDistance: number, focus: THREE.Vector3) {
    const gtao = this.gtao;
    if (!gtao) return;
    const fade = 1 - THREE.MathUtils.smoothstep(viewDistance, AO_FADE_START_M, AO_FADE_END_M);
    gtao.enabled = fade > 0;
    if (!gtao.enabled) return;
    const radius = THREE.MathUtils.clamp(viewDistance * 0.035, 0.03, 12);
    const uniforms = gtao.gtaoMaterial.uniforms;
    uniforms['radius']!.value = radius;
    uniforms['thickness']!.value = radius * 1.5;
    gtao.blendIntensity = AO_INTENSITY * fade;
    const reach = Math.max(AO_MIN_REACH_M, viewDistance * 1.5);
    this.aoBox.min.set(focus.x - reach, focus.y - reach, focus.z - reach);
    this.aoBox.max.set(focus.x + reach, focus.y + reach, focus.z + reach);
    gtao.setSceneClipBox(this.aoBox);
  }

  render() {
    if (!this.composer) {
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.composer.renderToScreen = true;
    this.composer.render(1 / 60);
  }

  /** Renders the finished, tone-mapped frame into the composer's buffer instead of the canvas. */
  renderOffscreen(): THREE.Texture | null {
    if (!this.composer) return null;
    this.composer.renderToScreen = false;
    this.composer.render(1 / 60);
    this.composer.renderToScreen = true;
    // OutputPass swapped after writing, so the result is in the read buffer.
    return this.composer.readBuffer.texture;
  }

  dispose() {
    this.snapshot?.setSource(null);
    if (!this.composer) return;
    for (const pass of this.composer.passes) pass.dispose();
    this.composer.dispose();
  }
}
