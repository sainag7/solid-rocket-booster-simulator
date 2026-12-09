export declare const Billboard: { readonly Single: 'single'; readonly Double: 'double' };
export type BillboardMode = (typeof Billboard)[keyof typeof Billboard];
export declare const TreeType: { readonly Deciduous: 'deciduous'; readonly Evergreen: 'evergreen' };
export type TreeKind = (typeof TreeType)[keyof typeof TreeType];
