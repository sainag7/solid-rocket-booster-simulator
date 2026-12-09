import * as THREE from 'three';
import type { Configuration } from '../configuration.js';
import type { Quality, RocketHandles, SceneModule, TextureRequest, TextureSet } from './contracts.js';
import { disposeTree } from './dispose.js';
import { placeBetween, railGeometry } from './rocket/geometry.js';
import { rocketLayout } from './rocket/layout.js';
import type { RocketLayout } from './rocket/layout.js';
import { blastPlateTextures, MaterialKit, matte, metal, TILE } from './rocket/materials.js';

export interface LaunchPadModule extends SceneModule { readonly root: THREE.Group }
export interface LaunchPadOptions { readonly quality?: Quality }

/** Clearance kept above the environment's dirt clearing decal (lifted 2 mm). */
const GROUND_LIFT = 0.0025;
/** Free height below the vehicle above which the deflector is raised on its stand. */
const RAISE_GAP = 0.05;

/**
 * Launch equipment, at true scale. The runtime parents root to the environment's world group, so it
 * moves with the ground; root.position.y is the pad surface (groundY) and local y = 0 is the ground.
 *
 * - A–D: Estes-style pad: galvanised steel blast deflector under the nozzle, stainless 1/8" or 3/16"
 *   rod (length = railLengthM) through the lug, plastic rod holder, a stand-off clip under the lug,
 *   three tubular legs with rubber feet.
 * - E–O: 1010 (E–I) or 1515 (J–O) T-slot aluminium rail (length = railLengthM) with the button slot
 *   facing the rocket, a sooty galvanised blast plate, a steel base bracket, a rail stop under the aft
 *   button, and a tripod of painted braces from a clamp on the rail's back to footplates.
 *
 * The deflector is raised on its legs when the runtime leaves room below the nozzle; with today's
 * groundY (0.7 motor diameters below the motor) it lies on the ground and the legs splay flat.
 */
export function createLaunchPad(c: Configuration, handles: RocketHandles, groundY: number, options: LaunchPadOptions = {}): LaunchPadModule {
  const layout = rocketLayout(c);
  const kit = new MaterialKit(options.quality ?? 'balanced');
  const root = new THREE.Group(); root.name = 'launch-pad'; root.position.y = groundY;
  const angle = handles.railAngle, outward = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
  const railCentre = outward.clone().multiplyScalar(handles.railOffsetM);
  const local = (rocketY: number) => rocketY - groundY;
  const rod = layout.guide.kind === 'rod';
  const heavy = !rod && layout.guide.profile.name === '1515';
  const plateThickness = rod ? 0.0012 : heavy ? 0.00635 : 0.0048;
  const clearance = Math.max(0.002, layout.motorRadius * 0.16);
  // The plate lies on the ground unless the runtime leaves more than RAISE_GAP under the vehicle; then
  // it rises on its stand to just below the nozzle (the exhaust splash uses groundY as the plate height).
  const room = local(layout.lowestY) - clearance - plateThickness - GROUND_LIFT;
  const raised = room > RAISE_GAP;
  const plateTop = raised ? GROUND_LIFT + plateThickness + Math.min(room, rod ? 0.3 : 0.5) : GROUND_LIFT + plateThickness;
  const plateBottom = plateTop - plateThickness;
  const sootRadius = Math.max(0.012, layout.exitDiameterM * 2.5);

  const plateRadius = Math.max(0.05, handles.railOffsetM + 0.015, layout.radius * 1.4);
  const plateSize = layout.guide.kind === 'rod' ? 0 : Math.max(0.3, c.bodyDiameterM * 3.2, 2 * (handles.railOffsetM + layout.guide.profile.widthM / 2 + 0.11));
  const galvanised = new THREE.MeshStandardMaterial({ color: '#b5babe', metalness: 1, roughness: 0.42 });
  // Soot footprint about 2.5 exit diameters, in plate UV units (the plate spans 0..1).
  const plateTextures = blastPlateTextures(128, Math.min(0.45, Math.max(0.06, sootRadius / (rod ? plateRadius * 2 : plateSize))));
  const sooty = new THREE.MeshStandardMaterial({ color: '#c3c7ca', metalness: 1, roughness: 1, map: plateTextures.colour, roughnessMap: plateTextures.packed, metalnessMap: plateTextures.packed });
  const darkSteel = new THREE.MeshPhysicalMaterial({ color: '#33373b', metalness: 0, roughness: 0.55, clearcoat: 0.2, clearcoatRoughness: 0.4 });
  const add = <T extends THREE.Object3D>(object: T, name: string) => { object.name = name; root.add(object); return object; };
  /** Box whose local X points along `direction` (azimuth), centred at (x, y, z). */
  const box = (size: [number, number, number], material: THREE.Material, centre: THREE.Vector3, direction: number, name: string) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
    mesh.position.copy(centre); mesh.rotation.y = -direction;
    return add(mesh, name);
  };
  const along = (radial: number, tangential: number, y: number) => new THREE.Vector3(
    railCentre.x + outward.x * radial - outward.z * tangential, y, railCentre.z + outward.z * radial + outward.x * tangential);

  if (rod) {
    const guide = layout.guide;
    const deflector = new THREE.Mesh(new THREE.CylinderGeometry(plateRadius, plateRadius, plateThickness, 48), [galvanised, sooty, galvanised]);
    deflector.position.y = plateBottom + plateThickness / 2;
    add(deflector, 'blast-deflector');
    const stainless = metal('#cdd1d4', 0.16);
    const rodMesh = new THREE.Mesh(new THREE.CylinderGeometry(guide.rodRadiusM, guide.rodRadiusM, c.railLengthM, 12), stainless);
    rodMesh.position.set(railCentre.x, plateTop + c.railLengthM / 2, railCentre.z);
    add(rodMesh, 'launch-rod');
    // Holder at the rod base, kept below the body tube's aft edge.
    const plasticGrey = new THREE.MeshPhysicalMaterial({ color: '#2c2f33', roughness: 0.5, clearcoat: 0.3, clearcoatRoughness: 0.5 });
    const holderHeight = Math.max(0.002, Math.min(0.025, local(0) - 0.001 - plateTop));
    const holder = new THREE.Mesh(new THREE.CylinderGeometry(0.0055, 0.0068, holderHeight, 20), plasticGrey);
    holder.position.set(railCentre.x, plateTop + holderHeight / 2, railCentre.z);
    add(holder, 'rod-holder');
    if (holderHeight >= 0.004) {
      const screw = new THREE.Mesh(new THREE.CylinderGeometry(0.0012, 0.0012, 0.009, 8), stainless);
      placeBetween(screw, along(0.004, 0, plateTop + holderHeight / 2), along(0.011, 0, plateTop + holderHeight / 2));
      add(screw, 'rod-holder-screw');
    }
    // Stand-off clip on the rod under the lug: the rocket rests on it, nozzle clear of the deflector.
    const clipTop = local(guide.lugBottomY), clipHeight = 0.006;
    if (clipTop - clipHeight > plateTop + holderHeight) {
      const clipMaterial = new THREE.MeshPhysicalMaterial({ color: '#b3261e', roughness: 0.4, clearcoat: 0.4, clearcoatRoughness: 0.25 });
      box([0.01, clipHeight, 0.007], clipMaterial, along(0.004, 0, clipTop - clipHeight / 2), angle, 'rod-clip');
    }
    legs(root, angle, plateRadius, plateBottom, raised, darkSteel, 0.005, Math.max(0.3, layout.finOuterRadius * 2.2));
  } else {
    const guide = layout.guide, profile = guide.profile, W = profile.widthM;
    const plate = new THREE.Mesh(new THREE.BoxGeometry(plateSize, plateThickness, plateSize), [galvanised, galvanised, sooty, galvanised, galvanised, galvanised]);
    plate.position.y = plateBottom + plateThickness / 2;
    add(plate, 'blast-deflector');
    if (raised) {
      for (const [x, z] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.03, plateBottom - GROUND_LIFT, 0.03), darkSteel);
        post.position.set(x * (plateSize / 2 - 0.03), GROUND_LIFT + (plateBottom - GROUND_LIFT) / 2, z * (plateSize / 2 - 0.03));
        add(post, 'blast-plate-post');
      }
    }
    const aluminium = kit.aluminium('#d5d9dd', 0.45, 2.8); // satin clear-anodised extrusion
    const rail = new THREE.Mesh(railGeometry(profile, c.railLengthM, TILE.aluminium), aluminium);
    rail.position.set(railCentre.x, plateTop, railCentre.z); rail.rotation.y = -angle;
    add(rail, 'launch-rail');
    box([W, 0.004, W], new THREE.MeshPhysicalMaterial({ color: '#121315', roughness: 0.4, clearcoat: 0.2 }), along(0, 0, plateTop + c.railLengthM + 0.002), angle, 'rail-end-cap');
    // Steel angle bracket bolting the rail foot to the blast plate.
    const bracketWidth = W + 0.02;
    box([0.006, 0.12, bracketWidth], darkSteel, along(W / 2 + 0.003, 0, plateTop + 0.06), angle, 'rail-base-bracket');
    box([0.1, 0.006, bracketWidth], darkSteel, along(W / 2 + 0.05, 0, plateTop + 0.003), angle, 'rail-base-foot');
    const boltMaterial = metal('#9da2a6', 0.38);
    for (const tangential of [-bracketWidth * 0.3, bracketWidth * 0.3]) {
      const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.0055, 0.0055, 0.004, 6), boltMaterial);
      bolt.position.copy(along(W / 2 + 0.07, tangential, plateTop + 0.008));
      add(bolt, 'rail-base-bolt');
    }
    // Rail stop in the slot just under the aft button.
    const stopTop = local(guide.buttonYs[0] - guide.button.flangeRadiusM) - 0.0005, stopHeight = 0.02;
    if (stopTop - stopHeight > plateTop + 0.006) {
      const depth = profile.lipM + profile.cavityDepthM;
      box([depth, stopHeight, profile.openingM * 0.95], kit.aluminium('#a8322a', 0.3, 1.6), along(-W / 2 + depth / 2, 0, stopTop - stopHeight / 2), angle, 'rail-stop');
    }
    // Tripod braces from a clamp on the rail's back to footplates, angled clear of the fins.
    const braceRadius = heavy ? 0.0127 : 0.0095;
    const clampY = plateTop + Math.min(Math.max(0.2, c.railLengthM * 0.18), 0.5, c.railLengthM * 0.85);
    box([0.008, 0.07, W + 0.016], darkSteel, along(W / 2 + 0.004, 0, clampY), angle, 'rail-clamp');
    for (const side of [-1, 1]) box([W, 0.07, 0.006], darkSteel, along(0, side * (W / 2 + 0.003), clampY), angle, 'rail-clamp-side');
    const start = along(W / 2 + 0.012, 0, clampY - 0.02);
    const reach = (clampY - GROUND_LIFT) * 0.95;
    const spread = braceSpread(layout, groundY, start, railCentre, reach, braceRadius);
    const yellow = new THREE.MeshPhysicalMaterial({ color: '#d4a21f', roughness: 0.48, clearcoat: 0.3, clearcoatRoughness: 0.35 });
    for (const delta of [-spread, 0, spread]) {
      const direction = angle + delta;
      const foot = new THREE.Vector3(railCentre.x + Math.cos(direction) * reach, GROUND_LIFT + 0.006 + braceRadius * 0.5, railCentre.z + Math.sin(direction) * reach);
      const brace = new THREE.Mesh(new THREE.CylinderGeometry(braceRadius, braceRadius, 1, 16), yellow);
      brace.scale.y = placeBetween(brace, start, foot);
      add(brace, 'rail-brace');
      box([0.08, 0.006, 0.08], darkSteel, new THREE.Vector3(foot.x, GROUND_LIFT + 0.003, foot.z), direction, 'rail-brace-foot');
    }
  }

  root.traverse(node => { if (node instanceof THREE.Mesh) { node.castShadow = true; node.receiveShadow = true; } });
  return {
    root,
    textureRequests: (quality: Quality): readonly TextureRequest[] => kit.textureRequests(quality),
    applyTextures(textures: TextureSet) { kit.applyTextures(textures); },
    update() { /* Fixed to the ground. */ },
    dispose() { disposeTree(root); },
    photoObjects: () => [root],
  };
}

/** Three tubular legs (A–D), away from the rod: a tripod under a raised deflector, or splayed flat on the ground. */
function legs(root: THREE.Group, railAngle: number, plateRadius: number, plateBottom: number, raised: boolean, material: THREE.Material, radius: number, reach: number) {
  const rubber = matte('#151515', 0.92);
  if (raised) {
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.024, 0.03, 20), material);
    hub.position.y = plateBottom - 0.015; hub.name = 'pad-hub'; root.add(hub);
  }
  for (const offset of [Math.PI / 3, Math.PI, Math.PI * 5 / 3]) {
    const direction = railAngle + offset, c = Math.cos(direction), s = Math.sin(direction);
    const from = raised ? new THREE.Vector3(c * 0.02, plateBottom - 0.02, s * 0.02) : new THREE.Vector3(c * plateRadius * 0.92, GROUND_LIFT + radius, s * plateRadius * 0.92);
    const to = new THREE.Vector3(c * reach, GROUND_LIFT + radius, s * reach);
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 1, 12), material);
    leg.scale.y = placeBetween(leg, from, to); leg.name = 'pad-leg'; root.add(leg);
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(radius * 1.35, radius * 1.35, 0.014, 12), rubber);
    const tangent = to.clone().sub(from).normalize();
    placeBetween(foot, to.clone().addScaledVector(tangent, -0.012), to.clone().addScaledVector(tangent, 0.002));
    foot.name = 'pad-leg-foot'; root.add(foot);
  }
}

/** Largest side-brace angle (from straight behind the rail) whose brace stays clear of the fins and body as the rocket rises. */
function braceSpread(layout: RocketLayout, groundY: number, start: THREE.Vector3, centre: THREE.Vector3, reach: number, braceRadius: number) {
  const railAngle = layout.railAngle, margin = 0.01 + braceRadius;
  const hits = (delta: number) => {
    const direction = railAngle + delta;
    const end = new THREE.Vector3(centre.x + Math.cos(direction) * reach, GROUND_LIFT, centre.z + Math.sin(direction) * reach);
    for (let i = 0; i <= 24; i++) {
      const point = start.clone().lerp(end, i / 24);
      const y = point.y + groundY, rho = Math.hypot(point.x, point.z), azimuth = Math.atan2(point.z, point.x);
      if (y >= layout.lowestY - margin && rho < layout.radius + margin) return true;
      if (y < layout.finBottomY - margin) continue;
      for (const fin of layout.finAngles) {
        const relative = azimuth - fin, radial = rho * Math.cos(relative), lateral = Math.abs(rho * Math.sin(relative));
        if (radial > layout.radius - margin && radial < layout.finOuterRadius + margin && lateral < layout.finThickness / 2 + margin) return true;
      }
    }
    return false;
  };
  for (let degrees = 55; degrees >= 20; degrees -= 5) if (!hits(degrees * Math.PI / 180) && !hits(-degrees * Math.PI / 180)) return degrees * Math.PI / 180;
  return Math.PI / 9;
}
