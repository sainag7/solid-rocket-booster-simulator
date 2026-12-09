import * as THREE from 'three';
import type { Configuration } from '../../configuration.js';
import type { FrameContext, MotorLookInput, Quality, RocketHandles, SceneModule, TextureRequest, TextureSet } from '../contracts.js';
import { disposeTree } from '../dispose.js';

export interface PropulsionOptions {
  readonly configuration: Configuration;
  readonly handles: RocketHandles;
  readonly look: MotorLookInput;
  readonly quality: Quality;
}
export interface PropulsionModule extends SceneModule {
  /** Scene-space effects (smoke). The flame is parented to handles.nozzleExit by the module itself. */
  readonly root: THREE.Group;
}

/** Placeholder flame and smoke (moved unchanged from the original scene); the propulsion workstream replaces it. */
export function createPropulsion(options: PropulsionOptions): PropulsionModule {
  const c = options.configuration, height = c.bodyLengthM + c.noseLengthM;
  const root = new THREE.Group(); root.name = 'propulsion';
  const plume = new THREE.Group(); plume.name = 'exhaust-flame'; options.handles.nozzleExit.add(plume);
  const fireMaterial = new THREE.MeshBasicMaterial({ color: '#ff8533', transparent: true, opacity: 0.82, depthWrite: false });
  const coreMaterial = new THREE.MeshBasicMaterial({ color: '#fff2b4', transparent: true, opacity: 0.95, depthWrite: false });
  const fire = new THREE.Mesh(new THREE.ConeGeometry(c.motorDiameterM * 0.42, 1, 24), fireMaterial);
  fire.rotation.z = Math.PI; fire.position.y = -0.5; plume.add(fire);
  const core = new THREE.Mesh(new THREE.ConeGeometry(c.motorDiameterM * 0.21, 0.65, 24), coreMaterial);
  core.rotation.z = Math.PI; core.position.y = -0.325; plume.add(core);
  const smokeMaterial = new THREE.MeshBasicMaterial({ color: '#e4e5df', transparent: true, opacity: 0.18, depthWrite: false });
  const smoke = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), smokeMaterial, 48); smoke.frustumCulled = false; root.add(smoke);
  const dummy = new THREE.Object3D();
  return {
    root,
    textureRequests: (): readonly TextureRequest[] => [],
    applyTextures(_textures: TextureSet) { /* Procedural. */ },
    update(frame: FrameContext) {
      const { timeS: time, altitudeM: altitude, state, evaluate, reducedMotion } = frame;
      const thrust = frame.pending ? 0 : state?.thrustN ?? 0;
      // Bounded display scaling uses thrust/initial loaded weight, not a fabricated burn clock.
      const strength = Math.min(2.8, Math.sqrt(thrust / Math.max(0.01, (c.totalMassKg + c.dryMassKg) * 9.80665)) / 2);
      plume.visible = thrust > 0 && time > 0;
      plume.scale.y = Math.max(c.motorDiameterM, height * 0.65 * strength) * (reducedMotion ? 1 : 1 + 0.035 * Math.sin(time * 83));
      smoke.visible = !reducedMotion && time > 0;
      for (let i = 0; i < 48; i++) {
        const age = (i + 1) * 0.035;
        const earlier = time >= age ? evaluate?.(time - age) : null;
        const visible = !frame.pending && earlier && earlier.thrustN > 0;
        const size = visible ? c.motorDiameterM * (0.4 + age * 2) : 0;
        dummy.position.set(Math.sin(i * 2.39) * c.motorDiameterM * age, (earlier?.altitudeM ?? altitude) - altitude - c.motorDiameterM - age * height * 0.3, Math.cos(i * 4.17) * c.motorDiameterM * age);
        dummy.scale.setScalar(size); dummy.updateMatrix(); smoke.setMatrixAt(i, dummy.matrix);
      }
      smoke.instanceMatrix.needsUpdate = true;
    },
    dispose() { plume.removeFromParent(); disposeTree(plume); disposeTree(root); },
    photoObjects: () => [plume],
  };
}
