# 3D scene assets and third-party code

All textures and code bundled for the 3D launch view are public domain (CC0 / NASA)
or MIT-licensed. The machine-readable list is `web/scene/asset-manifest.ts`; the test
suite fails if any file under `public/scene-assets/` is missing from it. Everything was
retrieved on December 9, 2026. Image files were re-encoded to WebP (and downscaled
for the 1k tier) with `cwebp`; HDR files are unmodified.

## Sky lighting
- **Kloofendal 48d Partly Cloudy (Pure Sky)** — Greg Zaal (original), Jarod Guest (sky edits), [Poly Haven](https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky). CC0. `sky/kloofendal-puresky-{1k,2k}.hdr`.

## Ground
- **Aerial Grass Rock** — Rob Tuytel, [Poly Haven](https://polyhaven.com/a/aerial_grass_rock). CC0. `ground/grass/`.
- **Dirt** — Charlotte Baglioni, [Poly Haven](https://polyhaven.com/a/dirt). CC0. `ground/dirt/`.
- **Asphalt 02** — Rob Tuytel, [Poly Haven](https://polyhaven.com/a/asphalt_02). CC0. `ground/asphalt/`.

Each has colour, OpenGL normal, and packed AO/roughness/metal (`arm`) maps at 2k and 1k.

## Rocket and launch equipment
- **Paper 004** (kraft paper body tube) — [ambientCG](https://ambientcg.com/view?id=Paper004). CC0. `rocket/kraft/`.
- **Wood 089** (plywood fins) — [ambientCG](https://ambientcg.com/view?id=Wood089). CC0. `rocket/plywood/`.
- **Metal 012** (brushed aluminium casing and rail) — [ambientCG](https://ambientcg.com/view?id=Metal012). CC0. `rocket/aluminium/`.

## Trees
- **Bark 001** and **Bark 006** — [ambientCG](https://ambientcg.com/view?id=Bark001), [ambientCG](https://ambientcg.com/view?id=Bark006). CC0. `trees/bark-001/`, `trees/bark-006/`.
- **Leaf cards** (pine, oak, ash, aspen) — Daniel Greenheck, [EZ-Tree](https://github.com/dgreenheck/ez-tree/tree/dcf309bd86bd521083d9c70f01f2de45fdc7c457/src/app/public/textures/leaves). MIT. `trees/leaves/`.
- **EZ-Tree generator source** — Daniel Greenheck, [EZ-Tree @ dcf309b](https://github.com/dgreenheck/ez-tree/tree/dcf309bd86bd521083d9c70f01f2de45fdc7c457/src/lib). MIT; licence kept at `web/scene/environment/vendor/ez-tree/LICENSE`. Vendored from the repository rather than npm because the published 1.1.0 build loads its bundled images at import time.

## Earth from altitude
- **Blue Marble: Land Surface, Shallow Water, and Shaded Topography** — NASA Goddard Space Flight Center (Reto Stöckli et al.), NASA Visible Earth image 57752, via [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Land_shallow_topo_2048.jpg). Public domain. `earth/blue-marble-{2k,4k}.webp`.

## Libraries
- [three.js](https://github.com/mrdoob/three.js) 0.187.0 — MIT.
- [three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer) 0.0.28 (last WebGL release) and [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) 0.10.0 — MIT.
