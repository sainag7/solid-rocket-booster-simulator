import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import type { TextureRequest } from './contracts.js';

/**
 * Loads module texture requests once per path and shares them between rebuilds.
 * URLs are relative to Vite's base ('./'), so the same build works at a site root
 * or under the GitHub Pages project path.
 */
export class TextureCache {
  private readonly entries = new Map<string, Promise<THREE.Texture | null>>();
  private readonly images = new THREE.TextureLoader();
  private readonly hdr = new HDRLoader();
  private disposed = false;

  constructor(private readonly maxAnisotropy: number, private readonly base: string = import.meta.env.BASE_URL) {}

  /** Resolves to a map keyed by request.key. Failed files are left out (and logged once), never thrown. */
  async load(requests: readonly TextureRequest[], onProgress?: (done: number, total: number) => void): Promise<Map<string, THREE.Texture>> {
    let done = 0;
    const results = await Promise.all(requests.map(async request => {
      const texture = await this.file(request);
      onProgress?.(++done, requests.length);
      return [request.key, texture] as const;
    }));
    const map = new Map<string, THREE.Texture>();
    for (const [key, texture] of results) if (texture) map.set(key, texture);
    return map;
  }

  private file(request: TextureRequest): Promise<THREE.Texture | null> {
    const id = `${request.path}|${request.colorSpace}`;
    let entry = this.entries.get(id);
    if (!entry) {
      const url = `${this.base}${request.path}`;
      entry = (request.kind === 'hdr' ? this.hdr.loadAsync(url) : this.images.loadAsync(url)).then(texture => {
        if (this.disposed) { texture.dispose(); return null; }
        if (request.kind === 'hdr') texture.mapping = THREE.EquirectangularReflectionMapping;
        else {
          texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
          texture.anisotropy = Math.min(8, this.maxAnisotropy);
        }
        // 'linear' HDR files hold linear-sRGB radiance (colour); other 'linear' files are data (normals, ARM).
        texture.colorSpace = request.colorSpace === 'srgb' ? THREE.SRGBColorSpace : request.kind === 'hdr' ? THREE.LinearSRGBColorSpace : THREE.NoColorSpace;
        texture.name = request.path;
        return texture;
      }, (error: unknown) => {
        console.warn(`Texture ${request.path} failed to load; keeping the placeholder look.`, error);
        return null;
      });
      this.entries.set(id, entry);
    }
    return entry;
  }

  /** Drops and frees every loaded or loading file whose path matches; a later request loads it again. */
  release(unused: (path: string) => boolean) {
    for (const [id, entry] of this.entries) {
      if (!unused(id.slice(0, id.lastIndexOf('|')))) continue;
      this.entries.delete(id);
      void entry.then(texture => texture?.dispose());
    }
  }

  dispose() {
    this.disposed = true;
    for (const entry of this.entries.values()) void entry.then(texture => texture?.dispose());
    this.entries.clear();
  }
}
