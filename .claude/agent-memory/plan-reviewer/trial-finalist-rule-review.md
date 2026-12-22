---
name: trial-finalist-rule-review
description: Twelve-hour trial plan rev 8-10 reviews (finalist rule, stall fixed team, F6-F9 specs) — verified math, code facts and recurring spec defects, 2026-12-10
metadata:
  type: project
---

Rev 8 of `.omc/plans/twelve-hour-trial-plan.md` (reviewed 2026-12-10): GA finalist plays unless depth 2's Wilson 95% lower bound > GA's upper, or depth-2 rate − GA rate ≥ 0.20.

Verified (computed, z=1.96): 2/40 [.0138,.165]; 9/40 [.123,.375]; 11/40 [.161,.428]; 30/40 upper .858; 37/40 lower .801; 1/1 lower .2065; 2/2 lower .342; 3/40 upper .199; 5/40 upper .261. `wilsonInterval` (`wilson.ts`) is correct. `chooseFinalist` (`trialSolve.ts:248-273`): Wilson clause `:256-258` has no floor; 0.20 clause `:264-270` floored at 20; `ga.games<=0` → depth2 if depth2 has any game (`:253`).

At equal n=40 the non-overlap clause is never decisive alone.

**Rev 10 review (2026-12-10), facts verified in code:**
- Runner phases are wave-synchronous: `runHalvingRound` flushes every `workers` jobs and awaits (`:685-687`), Phase 3 likewise (`:825`); a wave costs its slowest game, and no job starts inside the last max s/game. Plan budget bullets use mean throughput, so they overstate games (stall Phase 3: ~16 depth-2 games total, not 34; stall depth-2 round 1 ~16 games, not 24).
- Stall GA gens formula `:1198-1201` gives 3 at 507 s/fight × 4 workers / 4.5 s — plan's "3 generations" holds.
- Fixture TRAINER_GLACIA-stall: lead 0; Lickilicky and Blissey carry `ironPill: true`; roles `lead`/`sweeper` are aliases.
- No shared fixture loader exists; trialSolve has `DEFAULT_FIXTURE` (`:178`), bridge server reads JSON itself (`cEngineBridgeServer.ts:38`).
- CLI worker pool lives inside `main()` (`trialSolveCli.ts:141-233`), not testable without extraction.
- `cycletrbPreserve.test.ts:149` relies on `createHeuristicPlayerReplacement` default weight 1.
- F8 C citations (battle_scripts_1.s 89/92/95, 1663/1664, 6117/6125/6133/6139, 6890/6909; battle_script_commands.c 3186-3197, 3233) all hold at the pinned source.

**Recurring spec defect:** fix specs say "every new/strengthened test must fail on the parent commit" while also strengthening tests of behaviour already landed (passes on parent). Check for this every time; demand a named mutation instead.

**Rev 11 review (2026-12-11), verified:**
- Sequential 7-of-10 with waves 1-8 then games 9-10 is exactly "≥7 wins in games 1-10" (no ordering effect). OC 0.776/0.172/0.055 correct. Reserves 405 s / 1184 s and stall GA 5 gens (2792/4.5=620) recompute; stall batch term "about 803 s" does not (766 or 662 depending on method), non-binding.
- `cbridge_batch.py:51-52` counts only *clean* wins; `cbridge.py:263` marks a win with fallback/rejected counters non-clean. Plans must say how non-clean wins count.
- Divergence harness: `capture_mid.py` plays its OWN C games with the harness lookahead policy (`:3-7`); `cbridge.py` dump_turns writes snap JSON only, no `.state`, and `cbridge_batch.py:25` never passes dump_turns; `diffturn_c.py` needs `<base>.state`. States cannot come from C-check games without new code.
- F7 test (2) calls `passesWeatherGate` directly (`cycletrcSetBuilder.test.ts:214,219`); the like-for-like baseline is picked at the call site `setBuilder.ts:651-655`, so call-site mutations don't fail it.
- Test files live in `web/src/engine/sim/` (not `driver/`); `buildParty.ts` is in `driver/`. `trialSolve.ts:1200` returns 10 when roleMean<=0.
- New defect class: manual C check run by the lead adds operator latency inside measured (a); attack worst-case slack only 68 s.

**Rev 12 review (2026-12-11): APPROVED.** All 10 rev-11 items fixed; user decided ccheck.py script and win = `result=="win"` clean or not. Residual facts: `cbridge_batch.py:26-27` error path writes NO per-game record (only `play()` writes, `cbridge.py:268-269`), so record-counting scripts must count requested games; `run_cell.sh:7` forces `CBRIDGE_OUT=hardfight-diag/runs/$tag`; `tools/c-engine/ts/diffturn.test.ts:21,46,70` takes fixture AND sim from `REPO_ROOT` (default its own checkout), so mirror teams need `REPO_ROOT=<mirror>`; `.omc/c-engine-diff/setup.sh` is a driver-worktree setup (calls setup-tree.sh), not mirror setup.

**How to apply:** if the plan is revised again, check the stall C reserve still sized on depth-2 costs although the 20-game floor makes depth 2 unreachable there.
