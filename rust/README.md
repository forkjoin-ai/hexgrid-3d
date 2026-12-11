# Rust

Parent: [Hexgrid 3d](../README.md)

Open-source package support files for the Rust module.

## Install

```toml
hexgrid-wasm = { path = "../rust" }
```

## Limitations

- **An internal part of `hexgrid-3d`.** It ships no surface of its own; the project's page owns the contract.
- **Nothing here is reachable from outside** — no host, command, or published import is served from this directory.
- **It moves with its parent**, and the parent's limits apply.

## Key Files

- `Cargo.toml`: Source file in this module.

## Subdirectories

- `src/`

## Usage

## Verification

Run the closest package or app-level check through the repository-owned `a0` or `monster` target after changing behavior in this directory.

## License

MPL-2.0 — see [`LICENSE`](../../LICENSE).

Last verified: 2026-12-09 · page reviewed; no live host claimed by this page.
