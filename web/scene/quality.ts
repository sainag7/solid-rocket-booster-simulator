import type { Quality } from './contracts.js';

/** Per-tier budgets. Every module reads its counts from here so the switch is one place. */
export interface QualityBudget {
  readonly label: string;
  readonly pixelRatioCap: number;
  readonly msaaSamples: number;
  readonly shadowMapSize: number;
  readonly bloom: boolean;
  readonly ambientOcclusion: boolean;
  /** Ground texture resolution tier ('2k' files vs '1k' files). */
  readonly textureTier: '1k' | '2k';
  readonly hdri: '1k' | '2k';
  readonly earthTexture: '2k' | '4k';
  readonly treeCount: number;
  /** ez-tree detail levels kept per variant (1 = full only). */
  readonly treeDetailLevels: number;
  readonly grassBlades: number;
  readonly cloudPuffsPerLayer: number;
  readonly smokeParticles: number;
  readonly padCloudParticles: number;
  /** Whether the path-traced photo mode is offered. */
  readonly photoMode: boolean;
  /** Path-tracer settings (ignored when photoMode is false). */
  readonly photo: PhotoBudget;
}

export interface PhotoBudget {
  /** Diffuse/specular bounces per path. */
  readonly bounces: number;
  /** Stop accumulating (and free the GPU) after this many samples per pixel. */
  readonly sampleTarget: number;
  /** Triangle budget for instanced scenery copied into the BVH (nearest instances first). */
  readonly triangleBudget: number;
  /** Side of the texture array the path tracer packs material maps into. */
  readonly textureSize: number;
  /** Path-traced resolution relative to the drawing buffer. */
  readonly renderScale: number;
}

const NO_PHOTO: PhotoBudget = { bounces: 0, sampleTarget: 0, triangleBudget: 0, textureSize: 0, renderScale: 0 };

export const QUALITY_BUDGETS: Readonly<Record<Quality, QualityBudget>> = {
  high: {
    label: 'High', pixelRatioCap: 2, msaaSamples: 4, shadowMapSize: 4096, bloom: true, ambientOcclusion: true,
    textureTier: '2k', hdri: '2k', earthTexture: '4k', treeCount: 900, treeDetailLevels: 3, grassBlades: 6000,
    cloudPuffsPerLayer: 160, smokeParticles: 640, padCloudParticles: 160, photoMode: true,
    photo: { bounces: 6, sampleTarget: 1024, triangleBudget: 2_500_000, textureSize: 1024, renderScale: 1 },
  },
  balanced: {
    label: 'Balanced', pixelRatioCap: 1.5, msaaSamples: 4, shadowMapSize: 2048, bloom: true, ambientOcclusion: false,
    textureTier: '1k', hdri: '1k', earthTexture: '2k', treeCount: 450, treeDetailLevels: 3, grassBlades: 2500,
    cloudPuffsPerLayer: 110, smokeParticles: 320, padCloudParticles: 96, photoMode: true,
    photo: { bounces: 4, sampleTarget: 384, triangleBudget: 1_000_000, textureSize: 512, renderScale: 0.75 },
  },
  low: {
    label: 'Low', pixelRatioCap: 1, msaaSamples: 0, shadowMapSize: 1024, bloom: false, ambientOcclusion: false,
    textureTier: '1k', hdri: '1k', earthTexture: '2k', treeCount: 160, treeDetailLevels: 2, grassBlades: 0,
    cloudPuffsPerLayer: 60, smokeParticles: 128, padCloudParticles: 48, photoMode: false, photo: NO_PHOTO,
  },
};
export const QUALITIES: readonly Quality[] = ['high', 'balanced', 'low'];

export interface DeviceHints {
  readonly coarsePointer: boolean;
  /** Smaller screen dimension in CSS pixels. */
  readonly screenMinPx: number;
  readonly deviceMemoryGb: number | null;
  readonly hardwareConcurrency: number | null;
}

/** Desktop-first: phones start on Low, small or older machines on Balanced. The user can always switch. */
export function defaultQuality(hints: DeviceHints): Quality {
  if (hints.coarsePointer && hints.screenMinPx < 900) return 'low';
  if ((hints.deviceMemoryGb ?? 8) <= 4 || (hints.hardwareConcurrency ?? 8) <= 4) return 'balanced';
  return 'high';
}

/** Pixel ratio actually rendered for a tier: the screen's, capped by the tier. */
export function renderPixelRatio(quality: Quality, devicePixelRatio: number) {
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.min(dpr, QUALITY_BUDGETS[quality].pixelRatioCap);
}

export function isQuality(value: string): value is Quality {
  return (QUALITIES as readonly string[]).includes(value);
}
