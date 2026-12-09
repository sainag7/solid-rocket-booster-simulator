import type { Quality, TextureRequest } from '../contracts.js';
import { QUALITY_BUDGETS } from '../quality.js';
import { TREE_VARIANTS } from './trees.js';

export const TEXTURE_KEYS = { earth: 'earth' } as const;

const BARK_DIRECTORIES = { conifer: 'bark-006', broadleaf: 'bark-001' } as const;

/** Every texture the environment wants for a quality tier; paths exactly as in asset-manifest.ts. */
export function environmentTextureRequests(quality: Quality): TextureRequest[] {
  const budget = QUALITY_BUDGETS[quality];
  const requests: TextureRequest[] = [];
  for (const ground of ['grass', 'dirt', 'asphalt'] as const) for (const map of ['color', 'normal', 'arm'] as const) {
    requests.push({ key: `${ground}-${map}`, path: `scene-assets/ground/${ground}/${map}-${budget.textureTier}.webp`, colorSpace: map === 'color' ? 'srgb' : 'linear', kind: 'image' });
  }
  for (const [kind, directory] of Object.entries(BARK_DIRECTORIES)) for (const map of ['color', 'normal', 'roughness'] as const) {
    requests.push({ key: `bark-${kind}-${map}`, path: `scene-assets/trees/${directory}/${map}.webp`, colorSpace: map === 'color' ? 'srgb' : 'linear', kind: 'image' });
  }
  for (const id of TREE_VARIANTS) requests.push({ key: `leaves-${id}`, path: `scene-assets/trees/leaves/${id}.webp`, colorSpace: 'srgb', kind: 'image' });
  requests.push({ key: TEXTURE_KEYS.earth, path: `scene-assets/earth/blue-marble-${budget.earthTexture}.webp`, colorSpace: 'srgb', kind: 'image' });
  return requests;
}
