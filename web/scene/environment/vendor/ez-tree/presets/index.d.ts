/** Preset names bundled with EZ-Tree. */
export type TreePresetName =
  | 'Ash Small' | 'Ash Medium' | 'Ash Large'
  | 'Aspen Small' | 'Aspen Medium' | 'Aspen Large'
  | 'Bush 1' | 'Bush 2' | 'Bush 3'
  | 'Oak Small' | 'Oak Medium' | 'Oak Large'
  | 'Pine Small' | 'Pine Medium' | 'Pine Large'
  | 'Trellis';

export declare const TreePreset: Readonly<Record<TreePresetName, object>>;
/** A deep copy of the preset's plain JSON options (pass to TreeOptions#copy). */
export declare function loadPreset(name: TreePresetName): object;
