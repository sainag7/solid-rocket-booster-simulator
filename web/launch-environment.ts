import * as THREE from 'three';
import type { FrameContext, Quality, SceneModule, TextureRequest, TextureSet } from './scene/contracts.js';
import { disposeTree } from './scene/dispose.js';
import { buildClouds } from './scene/environment/clouds.js';
import { buildEarth } from './scene/environment/earth.js';
import { ATMOSPHERE_THICKNESS_M } from './scene/environment/earth.js';
import { earthFrame } from './scene/environment/earth-frame.js';
import { buildGrass, buildGroundCover } from './scene/environment/ground-cover.js';
import { smoothstep } from './scene/environment/noise.js';
import { EARTH_DROP_M, EARTH_RADIUS_M } from './scene/environment/site.js';
import { buildSkyDome, buildStars, FOG_DENSITY_GROUND, updateFog } from './scene/environment/sky.js';
import { buildTerrain, terrainHeight } from './scene/environment/terrain.js';
import { environmentTextureRequests, TEXTURE_KEYS } from './scene/environment/textures.js';
import { buildTrees, TREE_VARIANTS } from './scene/environment/trees.js';
import { QUALITY_BUDGETS } from './scene/quality.js';
import { sceneryAt } from './scene-scale.js';
import type { Scenery } from './scene-scale.js';

export { terrainHeight };

export interface EnvironmentOptions {
  /** Scene-space Y of the pad surface at altitude 0. */
  readonly groundY: number;
  readonly quality?: Quality;
}
export interface EnvironmentModule extends SceneModule {
  readonly root: THREE.Group;
  /** Moves by -altitude each frame; everything fixed to the Earth lives here (the runtime also parents the launch pad here). */
  readonly world: THREE.Group;
  /** Follows the camera. */
  readonly sky: THREE.Object3D;
  readonly stars: THREE.Object3D;
  /** Assigned to scene.fog by the runtime; the module updates its density/colour with altitude. */
  readonly fog: THREE.Fog | THREE.FogExp2 | null;
  /** Ground-anchored content sits at groundY inside world; changing rockets moves it instead of rebuilding trees. */
  setGroundY(groundY: number): void;
  /** Terrain height at (x, z) in world-group coordinates (includes groundY). */
  surfaceY(x: number, z: number): number;
}

/** Blue Marble colour around the pad, used before the texture arrives (and in Node tests). */
const FAR_PLACEHOLDER = [47, 66, 37] as const;
/** Fog inside a cloud: a few tens of metres of visibility, lit cloud white. */
const CLOUD_FOG_COLOUR = new THREE.Color('#dfe4ea');
const CLOUD_FOG_DENSITY = 0.028;

function solidTexture(rgb: readonly [number, number, number]) {
  const texture = new THREE.DataTexture(new Uint8Array([rgb[0], rgb[1], rgb[2], 255]), 1, 1, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace; texture.name = 'environment-earth-placeholder'; texture.needsUpdate = true;
  return texture;
}

/**
 * Photoreal launch-site environment at true metre scale: PBR terrain with dirt clearing and asphalt
 * road, grass, EZ-Tree forests, physically based sky with aerial-perspective fog, lit cumulus layers,
 * and the Blue Marble Earth with an atmospheric limb from altitude. Synchronous and DOM-free;
 * textures arrive later through applyTextures().
 */
export function buildEnvironment(options: EnvironmentOptions): EnvironmentModule {
  const quality = options.quality ?? 'balanced';
  const budget = QUALITY_BUDGETS[quality];
  const root = new THREE.Group(); root.name = 'launch-environment';
  const world = new THREE.Group(); world.name = 'altitude-reference-world';
  const surface = new THREE.Group(); surface.name = 'ground-surface'; surface.position.y = options.groundY;
  world.add(surface);

  const frameMatrix = earthFrame();
  const earthPlaceholder = solidTexture(FAR_PLACEHOLDER);
  const terrain = buildTerrain(quality, frameMatrix, earthPlaceholder);
  const cover = buildGroundCover(terrain.sample);
  const windTime = { value: 0 };
  const grass = buildGrass(budget.grassBlades, terrain.sample, windTime);
  const trees = buildTrees(budget.treeCount, budget.treeDetailLevels, budget.msaaSamples > 0, terrain.sample, windTime);
  const earth = buildEarth(frameMatrix, earthPlaceholder);
  earth.mesh.position.y = -EARTH_RADIUS_M - EARTH_DROP_M;
  earth.atmosphere.mesh.position.copy(earth.mesh.position);
  surface.add(terrain.group, cover.group, trees.group, earth.mesh, earth.atmosphere.mesh);
  if (grass.mesh) surface.add(grass.mesh);

  const clouds = buildClouds(budget.cloudPuffsPerLayer);
  world.add(...clouds.groups);

  const skyDome = buildSkyDome();
  const sky = skyDome.mesh, stars = buildStars();
  const fog = new THREE.FogExp2('#c3d4e3', FOG_DENSITY_GROUND);
  root.add(world, sky, stars);

  let heldWindTime = 0;
  const scenery: Scenery = { skyDarkness: 0, starsOpacity: 0, atmosphereOpacity: 0, label: '' };
  const applyPbr = (material: THREE.MeshStandardMaterial, textures: TextureSet, prefix: string, packed: boolean, textured: string) => {
    const color = textures.get(`${prefix}-color`), normal = textures.get(`${prefix}-normal`);
    const surfaceMap = textures.get(packed ? `${prefix}-arm` : `${prefix}-roughness`);
    if (color) { material.map = color; material.color.set(textured); }
    if (normal) material.normalMap = normal;
    if (surfaceMap) {
      material.roughnessMap = surfaceMap; material.roughness = 1;
      if (packed) { material.aoMap = surfaceMap; material.metalnessMap = surfaceMap; material.metalness = 1; }
    }
    if (color || normal || surfaceMap) material.needsUpdate = true;
  };

  return {
    root, world, sky, stars, fog,
    setGroundY(groundY: number) { surface.position.y = groundY; },
    surfaceY: (x: number, z: number) => terrain.sample(x, z) + surface.position.y,
    textureRequests: (q: Quality): readonly TextureRequest[] => environmentTextureRequests(q),
    applyTextures(textures: TextureSet) {
      applyPbr(terrain.material, textures, 'grass', true, '#ecf2dc');
      applyPbr(cover.dirtMaterial, textures, 'dirt', true, '#ffffff');
      applyPbr(cover.asphaltMaterial, textures, 'asphalt', true, '#d8d8d8');
      applyPbr(trees.barkMaterials.conifer, textures, 'bark-conifer', false, '#d6cfc6');
      applyPbr(trees.barkMaterials.broadleaf, textures, 'bark-broadleaf', false, '#e2ded6');
      for (const id of TREE_VARIANTS) {
        const leaves = textures.get(`leaves-${id}`);
        if (leaves) { trees.leafMaterials[id].map = leaves; trees.leafMaterials[id].needsUpdate = true; }
      }
      const blueMarble = textures.get(TEXTURE_KEYS.earth);
      if (blueMarble) {
        terrain.uniforms.uEarthMap.value = blueMarble;
        earth.material.map = blueMarble; earth.material.needsUpdate = true;
      }
    },
    update(frame: FrameContext) {
      const { altitudeM, camera } = frame;
      const visual = sceneryAt(altitudeM, scenery);
      world.position.y = -altitudeM;
      // The sky dome and star field follow the camera; scale them to sit inside the far plane.
      sky.position.copy(camera.position); stars.position.copy(camera.position);
      sky.scale.setScalar(camera.far * 0.3); stars.scale.setScalar(camera.far / 32000000);

      const groundWorldY = surface.position.y - altitudeM;
      const cameraHeight = Math.max(0, camera.position.y - groundWorldY);
      const padDistance = Math.hypot(camera.position.x, camera.position.y - groundWorldY, camera.position.z);
      const sun = frame.sunDirection;

      const skyUniforms = skyDome.uniforms;
      skyUniforms.sunPosition.value.copy(sun);
      skyUniforms.uSpace.value = visual.skyDarkness;
      skyUniforms.uDip.value = Math.sqrt(Math.max(0, 1 - (EARTH_RADIUS_M / (EARTH_RADIUS_M + cameraHeight)) ** 2));
      skyUniforms.uHaze.value = 1 - smoothstep(25000, 90000, cameraHeight);
      skyUniforms.uHazeHeight.value = 0.075 * (1 - 0.75 * smoothstep(800, 30000, cameraHeight));
      if (!frame.reducedMotion) heldWindTime = frame.wallTimeS;
      skyUniforms.time.value = heldWindTime;
      windTime.value = heldWindTime;
      updateFog(fog, cameraHeight, visual.skyDarkness);

      stars.material.opacity = visual.starsOpacity; stars.visible = visual.starsOpacity > 0;

      earth.mesh.visible = cameraHeight > 900 || padDistance > 5000;
      const atmosphere = earth.atmosphere;
      atmosphere.uniforms.uIntensity.value = visual.atmosphereOpacity;
      atmosphere.mesh.visible = visual.atmosphereOpacity > 0;
      atmosphere.material.side = cameraHeight < ATMOSPHERE_THICKNESS_M ? THREE.BackSide : THREE.FrontSide;
      atmosphere.uniforms.uCentre.value.set(0, groundWorldY - EARTH_RADIUS_M - EARTH_DROP_M, 0);
      atmosphere.uniforms.uSunDir.value.copy(sun);

      const inCloud = smoothstep(0, 0.3, clouds.update(camera, altitudeM, sun, padDistance));
      if (inCloud > 0) { fog.density += (CLOUD_FOG_DENSITY - fog.density) * inCloud; fog.color.lerp(CLOUD_FOG_COLOUR, inCloud); }
      skyUniforms.uWhiteout.value = inCloud;
      if (grass.mesh) grass.mesh.visible = padDistance < 450;
      trees.setDistant(padDistance > 1600);
      trees.group.visible = padDistance < 16000;
    },
    dispose() {
      disposeTree(root);
      terrain.dispose(); earthPlaceholder.dispose();
    },
    photoObjects: () => [terrain.near, cover.clearing, cover.track, cover.roadNear, ...trees.nearMeshes, ...(grass.mesh ? [grass.mesh] : [])],
  };
}
