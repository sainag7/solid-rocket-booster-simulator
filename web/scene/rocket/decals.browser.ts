import * as THREE from 'three';
import type { DecalSpec } from '../contracts.js';

/** Paints decal text into a canvas texture. Browser only; the rocket module disposes what it receives. */
export function paintDecal(spec: DecalSpec): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = spec.widthPx; canvas.height = spec.heightPx;
  const context = canvas.getContext('2d');
  if (context) {
    if (spec.background) { context.fillStyle = spec.background; context.fillRect(0, 0, canvas.width, canvas.height); }
    context.fillStyle = spec.foreground; context.textAlign = 'center'; context.textBaseline = 'middle';
    const lineHeight = canvas.height / Math.max(1, spec.lines.length);
    spec.lines.forEach((line, i) => {
      // Shrink long lines so they fit the decal's width with a small margin.
      let size = Math.floor(lineHeight * 0.7);
      context.font = `700 ${size}px "IBM Plex Sans", system-ui, sans-serif`;
      const width = context.measureText(line).width, limit = canvas.width * 0.92;
      if (width > limit) { size = Math.max(6, Math.floor(size * limit / width)); context.font = `700 ${size}px "IBM Plex Sans", system-ui, sans-serif`; }
      context.fillText(line, canvas.width / 2, lineHeight * (i + 0.5));
    });
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 4;
  return texture;
}
