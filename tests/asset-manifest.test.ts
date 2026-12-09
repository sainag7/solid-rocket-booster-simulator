import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { ASSET_SOURCES } from '../web/scene/asset-manifest.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const listFiles = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? listFiles(path) : [relative(publicDir, path).split('\\').join('/')];
});

test('every shipped asset is credited with a free licence and a source', () => {
  const credited = ASSET_SOURCES.flatMap(source => source.files);
  const shipped = listFiles(join(publicDir, 'scene-assets')).filter(path => !path.endsWith('.DS_Store'));
  expect([...shipped].sort()).toEqual([...credited].sort());
  for (const source of ASSET_SOURCES) {
    expect(['CC0-1.0', 'Public domain', 'MIT']).toContain(source.licence);
    expect(source.sourceUrl).toMatch(/^https:\/\//);
    expect(source.author.length).toBeGreaterThan(0);
  }
  expect(new Set(ASSET_SOURCES.map(source => source.id)).size).toBe(ASSET_SOURCES.length);
});

test('credited files exist and none is an empty or Git LFS placeholder', () => {
  for (const path of ASSET_SOURCES.flatMap(source => source.files)) {
    const file = join(publicDir, path);
    expect(existsSync(file), path).toBe(true);
    expect(statSync(file).size, path).toBeGreaterThan(1024);
  }
});
