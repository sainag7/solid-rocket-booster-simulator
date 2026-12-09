import * as THREE from 'three';

/**
 * Disposes the geometries and materials under root, plus textures the module generated
 * itself (DataTexture / CanvasTexture). Loaded image and HDR textures belong to the
 * runtime's cache and are shared between rebuilds, so they are left alone.
 */
export function disposeTree(root: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>(), textures = new Set<THREE.Texture>();
  root.traverse(node => {
    if (node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points || node instanceof THREE.Sprite) {
      geometries.add(node.geometry);
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) materials.add(material);
      if (node instanceof THREE.InstancedMesh) node.dispose();
    }
  });
  materials.forEach(material => {
    for (const value of Object.values(material)) if (value instanceof THREE.DataTexture || value instanceof THREE.CanvasTexture) textures.add(value);
    if (material instanceof THREE.ShaderMaterial) for (const uniform of Object.values(material.uniforms)) {
      const value: unknown = uniform.value;
      if (value instanceof THREE.DataTexture || value instanceof THREE.CanvasTexture) textures.add(value);
    }
    material.dispose();
  });
  textures.forEach(texture => texture.dispose()); geometries.forEach(geometry => geometry.dispose());
}
