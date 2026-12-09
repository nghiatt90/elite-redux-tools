# Elite Redux Tools

Tools for Pokemon Elite Redux — a Pokemon Emerald decomp ROM hack (pokeemerald-based,
not a Pokemon Essentials game) with custom mechanics, stats, types, and movesets that
diverge from vanilla Pokemon. Hobby project: keep recurring cost near zero and scope
proportionate to that.

## Project scope

- Pokedex (Elite Redux data) — in progress (`pipeline/` + `web/`)
- Damage calculator — **built** (`web/src/engine/`), singles only
- Battle simulator + team-build solver — in progress on branch `battle-sim`
  (`web/src/engine/sim/`). Plan: `docs/battle-sim/plan.md`; cycle queue: Vikunja project
  "Battle sim" (id 6). Doubles, tag battles, trainer chains and the full solver are not built.
- Save editor
- Build recommender — no upstream data source; likely falls out of the solver.

Data flows one way: `pipeline/` (Python, `uv`) parses the pinned upstreams into the
committed `data/v2.65beta/` JSON snapshot; `web/` (TypeScript, React, Vite) reads it
client-side, with no backend. Elite Redux data is not vanilla Pokemon data — source every
game fact from `er-config`/`eliteredux-source` at the pinned SHA, never from memory.

## Commands

Run each as a single command, exactly as written: no `cd`, no `&&` or `;` chaining. The
`.claude/settings.json` allowlist matches exact prefixes, so anything else raises an
approval prompt. Prefer Glob/Grep/Read over `find`/`grep`/`cat`. Write Python to a file
and run it with `uv run python <path>`, never via heredoc.

| Task | Command |
|---|---|
| Fetch pinned upstreams | `uv run --directory pipeline python -m erdata.fetch` |
| Compile protos | `uv run --directory pipeline python -m erdata.compile_protos` |
| Regenerate data snapshot | `uv run --directory pipeline python -m erdata.build` |
| Pipeline tests | `uv run --directory pipeline --extra dev pytest` |
| Web typecheck | `npx tsc -b web` |
| Web tests / lint / build | `npm --prefix web run test` / `lint` / `build` |

## Read when

- **Touching `pipeline/`, upstream sources, `sources.lock.json`, repinning, or regenerating
  `data/`** → `docs/agents/data-pipeline.md`
- **Making any claim about game mechanics** — IVs/EVs, trainer levels, trainer parties,
  abilities, whether a move deals damage → `docs/agents/game-mechanics.md`
- **Editing `web/`, the damage engine, ability ports, or deploy** →
  `docs/agents/web-and-engine.md`
- **Queueing, unblocking, restarting or reviewing battle-sim driver cycles** →
  `docs/agents/battle-sim-driver.md`
- **Deploying** → `docs/DEPLOY.md`
