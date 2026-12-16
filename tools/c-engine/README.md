# tools/c-engine

Elite Redux's real battle engine (built from eliteredux-source at pinned `bdebcbb`, GCC 13.3.1) run headless in mGBA 0.10.0
and driven from Python. The C engine is the ground truth for battle outcomes; the TS sim (`web/src/engine/sim/`) is checked against it.

## What lives where
- In git (`tools/c-engine/`): all source: Python drivers, `harness2.c`, `harness_entry.patch`, `syms_map.json`, build scripts, `ts/` vitest files.
- The active symbol map is `built_patched/syms_map.json` when present (written there by `rebuild_sync.sh`); the tracked `syms_map.json` is the fallback for the 2026-11-27 ROM.
- Outside git (`$ER_C_ENGINE_HOME`, default `~/er-c-engine`): binaries and bulk artifacts only. Expected contents:
  `harness2`/`harness3` (compiled from `harness2.c` against libmgba; see "Build the harness" below), `lib/libmgba.so.0.10.0`,
  `built_patched/pokeemerald_modern.{gba,elf,map}` + `built_patched/boot.state`, `built_unpatched/`, `prev/`, `spike/`,
  and result files (`results_*.jsonl`, `conf_c_f*.json`, `ts/turn1.json`, `ts/capture.json`, ...).
- Scripts find sibling sources through their own file location (`paths.py`: `HERE`, `REPO`, `ER_HOME`), so the directory can sit in any checkout or worktree.
  Fixtures and game data are read from that checkout's `docs/battle-sim/role-policy-test-fights.json` and `data/v2.65beta/`.

## Build the harness

`harness3` is `harness2.c` **including the `runto` command** (`harness2.c:215-228`, needed by `snap.polled_advance`)
linked against the vendored headers and the local libmgba. `harness2` is the same file without `runto`. The headers are the
source tree plus the generated `flags.h`; `lib/` ships only the versioned soname, so the link has to name it (`-l:`) and the
RUNPATH is part of the recorded line (it changes the linker output, so it is required for a byte-identical rebuild):

```
gcc -O2 -o "$ER_C_ENGINE_HOME/harness3" tools/c-engine/harness2.c \
  -I"$ER_C_ENGINE_HOME/mgba-include/src" -I"$ER_C_ENGINE_HOME/mgba-include/build" \
  -L"$ER_C_ENGINE_HOME/lib" -l:libmgba.so.0.10.0 -Wl,-rpath,"$ER_C_ENGINE_HOME/lib"
```

Build into a scratch path first; `cmp` against the existing `harness3` is byte-identical with exactly this line
(`.text` alone is identical even without the RUNPATH; only the build-id note and the dynamic RUNPATH differ).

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

## Rebuild the ROM

`bash tools/c-engine/rom_refresh.sh` rebuilds `$ER_C_ENGINE_HOME/built_patched/pokeemerald_modern.{gba,elf,map}` in one
command (`--dry-run` prints the steps without running anything). It:

1. clones `pipeline/.upstream/eliteredux-source` into `$ER_SRC_DIR` (default `$ER_C_ENGINE_HOME/src-bdebcbb`) at `bdebcbb`
   detached, or hard-resets and cleans an existing copy while keeping `build/`;
2. local-clones `pipeline/.upstream/er-config` into `$ER_SRC_DIR/proto` at `1b8e2cc` (no network submodule init);
3. symlinks `poryscript`, `command_config.json` and `font_config.json` from `$ER_PORYSCRIPT_DIR` (default
   `$HOME/toolchains/poryscript/poryscript-linux`) into `$ER_SRC_DIR/tools/poryscript/`;
4. applies `tools/c-engine/harness_entry.patch` (after `git apply --check`);
5. runs `build_rom.sh SCRIPT=tools/poryscript/poryscript`;
6. copies `built_patched` to `built_patched.prev-<YYYYmmdd-HHMM>` and runs `rebuild_sync.sh` (regenerates `syms_map.json`
   and `boot.state`).

It needs the pinned clones in `pipeline/.upstream/`, the poryscript binaries above, and the toolchain env used by
`build_rom.sh` (`ER_TOOLCHAIN`, `ER_KOTLIN_BIN`, `JAVA_HOME`). Wall time: not measured (runs `make -j8`; with `build/`
kept, later rebuilds are incremental). The lower-level scripts are `build_rom.sh`, `try_commit.sh` and `rebuild_sync.sh`.

## Run (from anywhere; use the full path to the script)
- verify teams build: `python3 -I tools/c-engine/t_start.py 0 20` (fight index 0..5 = Sidney, Phoebe, Glacia atk, Drake, Steven, Glacia stall)
- lookahead win rate: `python3 -I tools/c-engine/batch.py <fight> <games> 4 <seedbase>`
- switch stress: `python3 -I tools/c-engine/t_sw100.py 0 40`
- turn-1 conformance: `python3 -I tools/c-engine/conf.py <fight> 200`, then `python3 -I tools/c-engine/compare.py <fight>`. TS side:
  `FIGHT=0 N=200 web/node_modules/.bin/vitest run --config tools/c-engine/ts/vitest.config.mjs --root tools/c-engine/ts turn1`
- replay: `FIGHT=0 WANT=10 vitest ... capture` then `python3 -I tools/c-engine/replay.py 20 3`
- mid-battle snapshots: `LD_LIBRARY_PATH=$ER_C_ENGINE_HOME/lib ER_LEVEL=80 python3 -I tools/c-engine/capture_mid.py 0,1,2,3,4,5 24 20 4`
  writes `$ER_C_ENGINE_HOME/diff/states/f<F>_t<T>_<tag>.{json,state}` and `manifest.json`

`tools/c-engine/ts/node_modules` must resolve to the repo's `web/node_modules` (gitignored symlink: `ln -s ../../../web/node_modules tools/c-engine/ts/node_modules`).

## Turn-diff (distributional one-turn C vs TS)
- C: `LD_LIBRARY_PATH=$ER_C_ENGINE_HOME/lib ER_LEVEL=80 python3 -I tools/c-engine/diffturn_c.py $ER_C_ENGINE_HOME/diff/states/f0_t1 <n> <seedbase> <procs> [out.raw.jsonl]` (`SLOTS` default `0,1,2,3`)
- TS: `SNAP=f0_t1 N=100 SEEDBASE=100000 SLOTS=0,1,2,3 OUT=<ts.jsonl> npm --prefix web exec -- vitest run --config "$PWD/tools/c-engine/ts/vitest.config.mjs" --root "$PWD/tools/c-engine/ts" diffturn`
- C snapshot -> TS shape: `SNAP=f0_t1 CIN=<raw.jsonl> COUT=<c.jsonl> npm --prefix web exec -- vitest run --config "$PWD/tools/c-engine/ts/vitest.config.mjs" --root "$PWD/tools/c-engine/ts" diffturn`
- broken TS: add `BREAK=playerAtk` (also `foeAtk`, `foeSpAtk`, `foeDef`, `foeSpDef`, `playerSpAtk`)
- compare: `python3 -I tools/c-engine/diffturn_compare.py <a.jsonl> <b.jsonl>` (C-vs-TS, C-vs-C, TS-vs-TS)

## Files
- `eng.py` (engine wrapper, `start_fight`), `snap.py` (full battle-state dump + polled advance), `diffturn_c.py` (distributional
  one-turn runner), `capture_mid.py` (mid-battle snapshot capture: plays turns with `policy.set_bench_pref` + `pick_slot` and saves
  a state whenever a new mechanic appears), `build2.py` (fixture + stats formula), `team.py`/`run2.py`/`drive.py` (constants + id tables),
  `policy.py` (one-ply lookahead on real-engine snapshots, switches, forced replacement), `batch.py` (N games in parallel, Wilson interval),
  `conf.py` + `compare.py` (turn-1 conformance vs TS), `replay.py` (replay TS expectimax win lines), `t_start.py` (team-build verification),
  `t_sw100.py` (switch stress test), `crit_c.py` (crit probe, unreliable), `t_hang2.py` (task/callback dump of a saved state), `symq.py` (symbol lookup),
  `mapsyms.py` (regenerate `syms_map.json` from an ELF).
- `fixtures/`: two snap.py snapshots of a fight-0 game (turns 1 and 8) for `web/src/engine/sim/driver/cEngineBridge.test.ts`.
  The policy bridge itself is `web/src/engine/sim/driver/cEngineBridge{,Server}.ts` (bundled by `npm --prefix web run solver:build`);
  its harness-side driver (`cbridge.py`, `cbridge_batch.py`) lives in `$ER_C_ENGINE_HOME`, see its README.
- `ts/`: `turn1.test.ts` (turn-1 outcomes), `capture.test.ts` (expectimax wins), `ai.test.ts`, `order.test.ts`, `probe.test.ts`.
- `rom_refresh.sh`, `build_rom.sh`, `try_commit.sh`, `rebuild_sync.sh`: rebuild the ROM (see "Rebuild the ROM").

## Speed bench (see docs/battle-sim/c-vs-ts-engine-speed.md)
- `ts/speed.test.ts` (TS side: `FIGHT N NDEC K` env), `bench_c.py <fight> <n> <seedbase> <K> <procs> [tag]` (C side; `ER_FAST=9` sends the harness `fast` frameskip), `bench_c_all.sh`, `bench_ts_all.sh`, `bench_c_dec_serial.sh`, `waitquiet.sh` (wait for a quiet machine).
- `frame_profile.py <fight> <n> <seedbase>` + `frame_profile_report.py <fight>` (per-frame state sampling; set `ER_UPSTREAM_SRC` to an eliteredux-source checkout for the script opcode table), `addr2sym.py`, `speed_summary*.py`.
