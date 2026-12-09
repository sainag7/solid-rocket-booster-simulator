/**
 * Every file shipped under public/scene-assets, with where it came from and its licence.
 * tests/asset-manifest.test.ts checks this list against the folder, so an
 * uncredited or missing file fails the suite. Human-readable credits: asset-sources.md.
 */
export type AssetLicence = 'CC0-1.0' | 'Public domain' | 'MIT';

export interface AssetSource {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly sourceUrl: string;
  readonly licence: AssetLicence;
  readonly retrieved: string;
  /** Paths under public/, without a leading slash. */
  readonly files: readonly string[];
  readonly notes?: string;
}

const RETRIEVED = '2026-12-09';
const groundFiles = (name: string) => ['color', 'normal', 'arm'].flatMap(map => ['1k', '2k'].map(tier => `scene-assets/ground/${name}/${map}-${tier}.webp`));
const pbrFiles = (dir: string, maps: readonly string[]) => maps.map(map => `scene-assets/${dir}/${map}.webp`);

export const ASSET_SOURCES: readonly AssetSource[] = [
  {
    id: 'sky-kloofendal', title: 'Kloofendal 48d Partly Cloudy (Pure Sky) HDRI', author: 'Greg Zaal (original), Jarod Guest (sky edits) — Poly Haven',
    sourceUrl: 'https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky', licence: 'CC0-1.0', retrieved: RETRIEVED,
    files: ['scene-assets/sky/kloofendal-puresky-1k.hdr', 'scene-assets/sky/kloofendal-puresky-2k.hdr'],
    notes: 'Unmodified Radiance HDR at 1k and 2k. Used for image-based lighting and reflections.',
  },
  {
    id: 'ground-grass', title: 'Aerial Grass Rock', author: 'Rob Tuytel — Poly Haven',
    sourceUrl: 'https://polyhaven.com/a/aerial_grass_rock', licence: 'CC0-1.0', retrieved: RETRIEVED, files: groundFiles('grass'),
    notes: 'Diffuse, OpenGL normal and AO/roughness/metal maps; re-encoded to WebP at 2k and 1k.',
  },
  {
    id: 'ground-dirt', title: 'Dirt', author: 'Charlotte Baglioni — Poly Haven',
    sourceUrl: 'https://polyhaven.com/a/dirt', licence: 'CC0-1.0', retrieved: RETRIEVED, files: groundFiles('dirt'),
    notes: 'Re-encoded to WebP at 2k and 1k.',
  },
  {
    id: 'ground-asphalt', title: 'Asphalt 02', author: 'Rob Tuytel — Poly Haven',
    sourceUrl: 'https://polyhaven.com/a/asphalt_02', licence: 'CC0-1.0', retrieved: RETRIEVED, files: groundFiles('asphalt'),
    notes: 'Re-encoded to WebP at 2k and 1k.',
  },
  {
    id: 'rocket-kraft', title: 'Paper 004 (kraft paper)', author: 'ambientCG',
    sourceUrl: 'https://ambientcg.com/view?id=Paper004', licence: 'CC0-1.0', retrieved: RETRIEVED,
    files: pbrFiles('rocket/kraft', ['color', 'normal', 'roughness']), notes: '1K-JPG release re-encoded to WebP.',
  },
  {
    id: 'rocket-plywood', title: 'Wood 089 (plywood)', author: 'ambientCG',
    sourceUrl: 'https://ambientcg.com/view?id=Wood089', licence: 'CC0-1.0', retrieved: RETRIEVED,
    files: pbrFiles('rocket/plywood', ['color', 'normal', 'roughness']), notes: '1K-JPG release re-encoded to WebP.',
  },
  {
    id: 'rocket-aluminium', title: 'Metal 012 (brushed metal)', author: 'ambientCG',
    sourceUrl: 'https://ambientcg.com/view?id=Metal012', licence: 'CC0-1.0', retrieved: RETRIEVED,
    files: pbrFiles('rocket/aluminium', ['color', 'normal', 'roughness', 'metalness']), notes: '1K-JPG release re-encoded to WebP.',
  },
  {
    id: 'tree-bark-001', title: 'Bark 001', author: 'ambientCG',
    sourceUrl: 'https://ambientcg.com/view?id=Bark001', licence: 'CC0-1.0', retrieved: RETRIEVED,
    files: pbrFiles('trees/bark-001', ['color', 'normal', 'roughness']), notes: 'Grey ridged bark (broadleaf). 1K-JPG release re-encoded to WebP.',
  },
  {
    id: 'tree-bark-006', title: 'Bark 006', author: 'ambientCG',
    sourceUrl: 'https://ambientcg.com/view?id=Bark006', licence: 'CC0-1.0', retrieved: RETRIEVED,
    files: pbrFiles('trees/bark-006', ['color', 'normal', 'roughness']), notes: 'Rough plated bark (conifer). 1K-JPG release re-encoded to WebP.',
  },
  {
    id: 'tree-leaves', title: 'EZ-Tree leaf cards (pine, oak, ash, aspen)', author: 'Daniel Greenheck (EZ-Tree)',
    sourceUrl: 'https://github.com/dgreenheck/ez-tree/tree/dcf309bd86bd521083d9c70f01f2de45fdc7c457/src/app/public/textures/leaves',
    licence: 'MIT', retrieved: RETRIEVED,
    files: ['ash', 'aspen', 'oak', 'pine'].map(name => `scene-assets/trees/leaves/${name}.webp`),
    notes: 'Bundled with the MIT-licensed EZ-Tree project (see web/scene/environment/vendor/ez-tree/LICENSE); PNG re-encoded to WebP with alpha.',
  },
  {
    id: 'earth-blue-marble', title: 'Blue Marble: Land Surface, Shallow Water, and Shaded Topography',
    author: 'NASA Goddard Space Flight Center (Reto Stöckli et al.), via Wikimedia Commons',
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:Land_shallow_topo_2048.jpg', licence: 'Public domain', retrieved: RETRIEVED,
    files: ['scene-assets/earth/blue-marble-2k.webp', 'scene-assets/earth/blue-marble-4k.webp'],
    notes: 'NASA Visible Earth image 57752. Commons 3840 px rendition, re-encoded to WebP at 3840 and 2048 px.',
  },
];
