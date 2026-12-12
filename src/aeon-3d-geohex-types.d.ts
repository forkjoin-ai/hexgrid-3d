// The part of `@a0n/aeon-3d/geohex-wasm` this package uses, so the published build
// does not pull aeon-3d's sources into its own output.
export interface GeoHexCell {
  readonly center: [number, number, number];
  readonly corners: Array<[number, number, number]>;
  readonly neighbors: number[];
  readonly pentagon: boolean;
}
export function generateGeoHexSphere(frequency: number): { readonly cells: GeoHexCell[] };
