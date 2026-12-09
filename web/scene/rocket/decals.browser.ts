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
    context.font = `700 ${Math.floor(lineHeight * 0.7)}px "IBM Plex Sans", system-ui, sans-serif`;
    spec.lines.forEach((line, i) => context.fillText(line, canvas.width / 2, lineHeight * (i + 0.5)));
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 4;
  return texture;
}
