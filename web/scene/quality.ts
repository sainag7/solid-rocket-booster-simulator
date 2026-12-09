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
}

export const QUALITY_BUDGETS: Readonly<Record<Quality, QualityBudget>> = {
  high: {
    label: 'High', pixelRatioCap: 2, msaaSamples: 4, shadowMapSize: 4096, bloom: true, ambientOcclusion: true,
    textureTier: '2k', hdri: '2k', earthTexture: '4k', treeCount: 900, treeDetailLevels: 3, grassBlades: 6000,
    cloudPuffsPerLayer: 160, smokeParticles: 640, padCloudParticles: 160, photoMode: true,
  },
  balanced: {
    label: 'Balanced', pixelRatioCap: 1.5, msaaSamples: 4, shadowMapSize: 2048, bloom: true, ambientOcclusion: false,
    textureTier: '1k', hdri: '1k', earthTexture: '2k', treeCount: 450, treeDetailLevels: 3, grassBlades: 2500,
    cloudPuffsPerLayer: 110, smokeParticles: 320, padCloudParticles: 96, photoMode: true,
  },
  low: {
    label: 'Low', pixelRatioCap: 1, msaaSamples: 0, shadowMapSize: 1024, bloom: false, ambientOcclusion: false,
    textureTier: '1k', hdri: '1k', earthTexture: '2k', treeCount: 160, treeDetailLevels: 2, grassBlades: 0,
    cloudPuffsPerLayer: 60, smokeParticles: 128, padCloudParticles: 48, photoMode: false,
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
