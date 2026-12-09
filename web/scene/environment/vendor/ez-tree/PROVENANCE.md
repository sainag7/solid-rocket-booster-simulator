# EZ-Tree (vendored)

Procedural tree generator by Daniel Greenheck, MIT licensed (see `LICENSE`), vendored as plain
JavaScript so the environment can generate trees synchronously in Node tests and the browser.

Local modifications:

- Relative imports end in `.js` (`index.js`, `options.js`, `tree.js`, `presets/index.js`) so the
  sources load under Node's ESM resolution as well as Vite.
- Preset JSON imports carry `with { type: 'json' }` import attributes.
- Hand-written TypeScript declarations (`*.d.ts`) cover the parts the scene uses: `Tree`,
  `TreeOptions`, `loadPreset`, the enums, the `createGeometry(detail)` level-of-detail entry point and
  the `skeleton` (branch sections and leaf placements) that `trees.ts` uses for its far-distance mesher.

Generation logic is unchanged; the scene seeds each variant explicitly so trees are identical on every
build.
