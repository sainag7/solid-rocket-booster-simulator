import { expect, test } from 'vitest';
import { defaultQuality, isQuality, QUALITIES, QUALITY_BUDGETS, renderPixelRatio } from '../web/scene/quality.js';

const desktop = { coarsePointer: false, screenMinPx: 1080, deviceMemoryGb: 16, hardwareConcurrency: 10 };

test('desktops start on High, small or older machines on Balanced, phones on Low', () => {
  expect(defaultQuality(desktop)).toBe('high');
  expect(defaultQuality({ ...desktop, deviceMemoryGb: null, hardwareConcurrency: null })).toBe('high');
  expect(defaultQuality({ ...desktop, deviceMemoryGb: 4 })).toBe('balanced');
  expect(defaultQuality({ ...desktop, hardwareConcurrency: 4 })).toBe('balanced');
  expect(defaultQuality({ ...desktop, coarsePointer: true, screenMinPx: 430 })).toBe('low');
  // A touch laptop or large tablet is not treated as a phone.
  expect(defaultQuality({ ...desktop, coarsePointer: true, screenMinPx: 1024 })).toBe('high');
});

test('budgets shrink monotonically from High to Low', () => {
  const [high, balanced, low] = QUALITIES.map(q => QUALITY_BUDGETS[q]);
  for (const key of ['pixelRatioCap', 'msaaSamples', 'shadowMapSize', 'treeCount', 'smokeParticles'] as const) {
    expect(high![key]).toBeGreaterThanOrEqual(balanced![key]);
    expect(balanced![key]).toBeGreaterThanOrEqual(low![key]);
  }
  expect(low!.photoMode).toBe(false);
  expect(high!.photoMode && balanced!.photoMode).toBe(true);
  expect(high!.photo.sampleTarget).toBeGreaterThan(balanced!.photo.sampleTarget);
  for (const budget of [high!, balanced!]) {
    expect(Number.isInteger(Math.log2(budget.shadowMapSize))).toBe(true);
    expect(budget.photo.renderScale).toBeGreaterThan(0);
    expect(budget.photo.renderScale).toBeLessThanOrEqual(1);
  }
});

test('pixel ratio follows the screen but never exceeds the tier cap', () => {
  expect(renderPixelRatio('high', 3)).toBe(2);
  expect(renderPixelRatio('balanced', 2)).toBe(1.5);
  expect(renderPixelRatio('low', 2)).toBe(1);
  expect(renderPixelRatio('high', 1)).toBe(1);
  expect(renderPixelRatio('high', 0.8)).toBe(0.8);
  expect(renderPixelRatio('high', Number.NaN)).toBe(1);
});

test('quality values from a select are validated', () => {
  expect(isQuality('balanced')).toBe(true);
  expect(isQuality('ultra')).toBe(false);
});
