import * as THREE from 'three';
import type { Configuration } from '../configuration.js';
import type { RocketHandles, SceneModule, TextureRequest, TextureSet } from './contracts.js';
import { disposeTree } from './dispose.js';

export interface LaunchPadModule extends SceneModule { readonly root: THREE.Group }

/**
 * Launch equipment. The runtime parents root to the environment's world group, so it
 * moves with the ground; root.position.y is the pad surface (groundY).
 */
export function createLaunchPad(c: Configuration, handles: RocketHandles, groundY: number): LaunchPadModule {
  const root = new THREE.Group(); root.name = 'launch-pad'; root.position.y = groundY;
  const pad = new THREE.Mesh(new THREE.CylinderGeometry(c.bodyDiameterM * 3, c.bodyDiameterM * 3.2, c.bodyDiameterM * 0.4, 48), new THREE.MeshStandardMaterial({ color: '#455467', metalness: 0.5, roughness: 0.6 }));
  pad.name = 'pad-base'; root.add(pad);
  const rail = new THREE.Mesh(new THREE.BoxGeometry(c.bodyDiameterM * 0.08, c.railLengthM, c.bodyDiameterM * 0.08), new THREE.MeshStandardMaterial({ color: '#9cacbb', metalness: 0.8, roughness: 0.3 }));
  rail.name = 'launch-rail';
  rail.position.set(Math.cos(handles.railAngle) * handles.railOffsetM, c.railLengthM / 2 - groundY, Math.sin(handles.railAngle) * handles.railOffsetM);
  root.add(rail);
  return {
    root,
    textureRequests: (): readonly TextureRequest[] => [],
    applyTextures(_textures: TextureSet) { /* Placeholder materials until the rocket workstream adds launch equipment. */ },
    update() { /* Fixed to the ground. */ },
    dispose() { disposeTree(root); },
    photoObjects: () => [root],
  };
}
