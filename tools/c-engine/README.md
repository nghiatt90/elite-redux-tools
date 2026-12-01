# tools/c-engine

Elite Redux's real battle engine (built from eliteredux-source at pinned `bdebcbb`, GCC 13.3.1) run headless in mGBA 0.10.0
and driven from Python. The C engine is the ground truth for battle outcomes; the TS sim (`web/src/engine/sim/`) is checked against it.

## What lives where
- In git (`tools/c-engine/`): all source: Python drivers, `harness2.c`, `harness_entry.patch`, `syms_map.json`, build scripts, `ts/` vitest files.
- Outside git (`$ER_C_ENGINE_HOME`, default `~/er-c-engine`): binaries and bulk artifacts only. Expected contents:
  `harness2` (compiled from `harness2.c` against libmgba; compile line not recorded here), `lib/libmgba.so.0.10.0`,
  `built_patched/pokeemerald_modern.{gba,elf,map}` + `built_patched/boot.state`, `built_unpatched/`, `prev/`, `spike/`,
  and result files (`results_*.jsonl`, `conf_c_f*.json`, `ts/turn1.json`, `ts/capture.json`, ...).
- Scripts find sibling sources through their own file location (`paths.py`: `HERE`, `REPO`, `ER_HOME`), so the directory can sit in any checkout or worktree.
  Fixtures and game data are read from that checkout's `docs/battle-sim/role-policy-test-fights.json` and `data/v2.65beta/`.

## What the ROM is
`built_patched/pokeemerald_modern.*` = bdebcbb + `harness_entry.patch`:
- `src/harness.c`: game boots straight to CB2_NewGame (overworld); a driver writes a team table to `gHarness`, sets `go=1`, and the
  next `CB2_Overworld` frame builds the party with the game's own CreateMon/SetMonData/CalculateMonStats and starts a trainer battle.
- `HarnessChooseMon` (called from `PlayerHandleChoosePokemon`): answers the choose-a-Pokemon command (voluntary switch and forced
  send-out after a faint) directly, so the party menu never opens. `gHarnessPick`: pickSlot, autoPick, lastPicked, pref[6], pickCount.
- `boot.state` is an mGBA save state of the booted game, tied to that exact ROM. Re-take it with `rebuild_sync.sh` after any rebuild.
- The built ROM is not byte-identical to the released 2.65 ROM; battle logic matched on turn 1.

## Environment
- `ER_C_ENGINE_HOME` (default `~/er-c-engine`): where `harness2`, `lib/`, `built_patched/` and results live.
- `LD_LIBRARY_PATH=$ER_C_ENGINE_HOME/lib` and `ER_LEVEL=80` (the TS fixture uses level 80 for every E4 fight) for every C-side run.
- `ER_SRC_DIR`, `ER_CONFIG_DIR`, `ER_TOOLCHAIN`, `ER_KOTLIN_BIN`, `ER_PORYSCRIPT_DIR`: only for the rebuild scripts.
- TS tests: `REPO_ROOT` (default: this checkout) and `ER_C_ENGINE_HOME` (output dir `ts/`).

## Run (from anywhere; use the full path to the script)
- verify teams build: `python3 -I tools/c-engine/t_start.py 0 20` (fight index 0..5 = Sidney, Phoebe, Glacia atk, Drake, Steven, Glacia stall)
- lookahead win rate: `python3 -I tools/c-engine/batch.py <fight> <games> 4 <seedbase>`
- switch stress: `python3 -I tools/c-engine/t_sw100.py 0 40`
- turn-1 conformance: `python3 -I tools/c-engine/conf.py <fight> 200`, then `python3 -I tools/c-engine/compare.py <fight>`. TS side:
  `FIGHT=0 N=200 web/node_modules/.bin/vitest run --config tools/c-engine/ts/vitest.config.mjs --root tools/c-engine/ts turn1`
- replay: `FIGHT=0 WANT=10 vitest ... capture` then `python3 -I tools/c-engine/replay.py 20 3`

`tools/c-engine/ts/node_modules` must resolve to the repo's `web/node_modules` (gitignored symlink: `ln -s ../../../web/node_modules tools/c-engine/ts/node_modules`).

## Turn-diff (distributional one-turn C vs TS)
- C: `LD_LIBRARY_PATH=$ER_C_ENGINE_HOME/lib ER_LEVEL=80 python3 -I tools/c-engine/diffturn_c.py $ER_C_ENGINE_HOME/diff/states/f0_t1 <n> <seedbase> <procs> [out.raw.jsonl]` (`SLOTS` default `0,1,2,3`)
- TS: `SNAP=f0_t1 N=100 SEEDBASE=100000 SLOTS=0,1,2,3 OUT=<ts.jsonl> npm --prefix web exec -- vitest run --config "$PWD/tools/c-engine/ts/vitest.config.mjs" --root "$PWD/tools/c-engine/ts" diffturn`
- C snapshot -> TS shape: `SNAP=f0_t1 CIN=<raw.jsonl> COUT=<c.jsonl> npm --prefix web exec -- vitest run --config "$PWD/tools/c-engine/ts/vitest.config.mjs" --root "$PWD/tools/c-engine/ts" diffturn`
- broken TS: add `BREAK=playerAtk` (also `foeAtk`, `foeSpAtk`, `foeDef`, `foeSpDef`, `playerSpAtk`)
- compare: `python3 -I tools/c-engine/diffturn_compare.py <a.jsonl> <b.jsonl>` (C-vs-TS, C-vs-C, TS-vs-TS)

## Files
- `eng.py` (engine wrapper, `start_fight`), `build2.py` (fixture + stats formula), `team.py`/`run2.py`/`drive.py` (constants + id tables),
  `policy.py` (one-ply lookahead on real-engine snapshots, switches, forced replacement), `batch.py` (N games in parallel, Wilson interval),
  `conf.py` + `compare.py` (turn-1 conformance vs TS), `replay.py` (replay TS expectimax win lines), `t_start.py` (team-build verification),
  `t_sw100.py` (switch stress test), `crit_c.py` (crit probe, unreliable), `t_hang2.py` (task/callback dump of a saved state), `symq.py` (symbol lookup),
  `mapsyms.py` (regenerate `syms_map.json` from an ELF).
- `ts/`: `turn1.test.ts` (turn-1 outcomes), `capture.test.ts` (expectimax wins), `ai.test.ts`, `order.test.ts`, `probe.test.ts`.
- `build_rom.sh`, `try_commit.sh`, `rebuild_sync.sh`: rebuild the ROM in a source copy (git worktree of eliteredux-source at bdebcbb, proto = er-config 1b8e2cc,
  tools/poryscript installed). `make` needs `SCRIPT=tools/poryscript/poryscript`. Apply `harness_entry.patch` first.

## Speed bench (see docs/battle-sim/c-vs-ts-engine-speed.md)
- `ts/speed.test.ts` (TS side: `FIGHT N NDEC K` env), `bench_c.py <fight> <n> <seedbase> <K> <procs> [tag]` (C side; `ER_FAST=9` sends the harness `fast` frameskip), `bench_c_all.sh`, `bench_ts_all.sh`, `bench_c_dec_serial.sh`, `waitquiet.sh` (wait for a quiet machine).
- `frame_profile.py <fight> <n> <seedbase>` + `frame_profile_report.py <fight>` (per-frame state sampling; set `ER_UPSTREAM_SRC` to an eliteredux-source checkout for the script opcode table), `addr2sym.py`, `speed_summary*.py`.
