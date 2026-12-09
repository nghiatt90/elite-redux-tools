# Frontend and battle engine (`web/`)

## Stack

TypeScript, React, Vite, Tailwind v4, react-router, TanStack Virtual. Reads the committed
`data/<version>/*.json` snapshot at runtime (`web/public/data/`, synced from the repo root
via `npm run sync-data` before dev/build) — no backend, no database, everything
client-side.

## Layering inside `web/src/` — keep this boundary

`lib/` and `engine/` are pure and headless with **no React**, unit-tested in Node via
vitest and drivable from a Web Worker; `features/` and `routes/` are the React layer.
`lib/randomizer.ts` is the reference example of the pattern.

## Battle engine (`web/src/engine/`)

A port of the game's damage path from `battle_util.c` at the pinned SHA, ~9.4k lines.
Entry point `calculateMoveDamage` returns all 16 rolls plus crit rolls, multi-hit totals,
type effectiveness and an `unmodelled[]` channel; `kochance.ts` turns those into KO
probabilities.

Abilities live in `engine/abilities/impl/NN-*.ts` batches behind a registry, with
`abilities/coverage.test.ts` asserting a count that may **only go down**. Ability mechanics
are not prose: `pipeline/src/erdata/ability_hooks.py` scrapes `src/abilities.cc` into
`data/<version>/abilityHooks.json`, which carries each ability's bitfields and the raw C
source of every hook lambda. Porting is transcription, not reverse engineering.

## Hosting

Cloudflare Pages, native Git integration (see `docs/DEPLOY.md`), not a GitHub Actions
deploy workflow — deliberately zero-ops for a hobby project's budget.
