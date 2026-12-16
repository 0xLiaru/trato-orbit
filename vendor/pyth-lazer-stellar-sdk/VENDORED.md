# Vendored: pyth-lazer-stellar-sdk 0.5.0

- Source: https://crates.io/crates/pyth-lazer-stellar-sdk/0.5.0
  (repository: https://github.com/pyth-network/pyth-lazer-public)
- Copyright: Pyth Data Association
- License: Apache License 2.0 (see `LICENSE`)

## Why it is vendored

The published crate depends on `soroban-sdk ^26.1`. Trato builds every
contract on `soroban-sdk 30` (Protocol 30), and one contract cannot link two
soroban-sdk versions.

## Changes from upstream

- `Cargo.toml`: `soroban-sdk` comes from the workspace (version 30) instead of
  `26.1.0`; packaging metadata trimmed.
- No source changes. `src/` is byte-for-byte the published 0.5.0 code, and its
  11 upstream unit tests pass unchanged on soroban-sdk 30.
