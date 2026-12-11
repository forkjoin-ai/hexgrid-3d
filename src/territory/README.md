# Territory

Deterministic globe topology, territory-aware 3D rendering, and frontier narration helpers for paid-root Hexwar-style simulations.

<!-- readme:internal: an internal directory of hexgrid-3d; it has no installable or deployable entry of its own -->

## Parent
- [Package README](../README.md)

## Files
- `globe.ts`: canonical wrapped-globe generation, stable cell IDs, row-safe tile sizing, and alliance/rally territory types.
- `HexTerritoryGlobe.tsx`: React Three Fiber territory renderer with claim tinting, alliance halos, and rally marker overlays.
- `narration.ts`: frontier narration adapter for claims, Nexus events, rallies, allied-border events, and hourly tick spectacle.

## Limitations

- **An internal part of `hexgrid-3d`.** It ships no surface of its own; the project's page owns the contract.
- **Nothing here is reachable from outside** — no host, command, or published import is served from this directory.
- **It moves with its parent**, and the parent's limits apply.

## License

MPL-2.0 — see [`LICENSE`](../../../LICENSE).

Last verified: 2026-12-09 · page reviewed; no live host claimed by this page.
