# C engine vs TS sim: speed comparison

Measured 2026-11-27. Scripts: `tools/c-engine/` (`ts/speed.test.ts`, `bench_c.py`, `frame_profile.py`, the `bench_*.sh` drivers and `speed_summary*.py`). Raw results live in `$ER_C_ENGINE_HOME` (`speed_c_*.jsonl`, `ts/speed_f*.json`, `frame_profile_f*.jsonl`), not in git.

## Headline

- Per turn the C engine costs about 0.31 to 0.39 s and the TS sim about 5.6 to 8.4 ms: C is **44 to 57 times slower** (45 to 50 on the five attack fights).
- Per lookahead rollout (one reseeded one-turn simulation from a snapshot) C costs 0.30 to 0.38 s and TS 6 to 9 ms: **41 to 49 times**. One K=4 decision over all moves is about 5 s on C and about 0.1 s on TS.
- 99.3 % of C wall time is mGBA executing frames. Python, pipe IPC and snapshot save/load together are under 1 %.
- Throughput on C scales by process: 5 parallel processes ran with no per-battle slowdown on this 8-core machine.

## Method

Policy, identical on both engines: seeded uniform random over usable moves (PP > 0, and on TS also not blocked by Choice/Vest filters via `legalChoices`), no voluntary switches, forced replacement after a faint = first alive party slot (C: `HarnessChooseMon` with an empty preference list; TS: `playerReplacement: firstLiveReplacement`), the game's own AI for the foe. Fixture `docs/battle-sim/role-policy-test-fights.json`, fights 0..5 = Sidney, Phoebe, Glacia atk, Drake, Steven, Glacia stall; level 80, Elite (`gameDifficulty` 2), turn cap 100 on both.

- TS side: `tools/c-engine/ts/speed.test.ts` drives `playPolicyBattle` (the sim's `createSession` / `beginTurn` / `stepTurn` loop). 5 warm-up battles, then N=200 timed battles per fight (`performance.now`), single process. The decision test calls `cloneSession(session, seed)` + `stepTurn` for each usable move x K=4 reseeded copies, evaluated by a party-HP sum, at every turn of 5 further battles.
- C side: `tools/c-engine/bench_c.py` uses `eng.py` (`Eng`, `start_fight`) and `policy.py` (`run_move`, `finish_turn`, `decide`). The decision timing is `policy.decide` with `NOSW=1` (moves only, same candidate set as TS), K=4: `save 0`, then per move K times `load 0`, reseed `gRngValue`, run the turn to the next prompt, read both parties. The battle then continues with the random move, so decisions are timed on realistic states.
- Battle time on C excludes the harness boot and the team build (`start_fight`, ~600 frames, 0.13 to 0.32 s, reported separately). TS battle time includes `createSession` (~0.1 ms, 1.2 ms for the first fight after JIT warm-up).
- C per-battle times come from single-process runs (n=10 per fight); n=30 per fight with 5 processes was run on top for outcome counts and as a contention check (means agree within 6 %, most within 1 %, see the table).
- Machine: Intel i7-9700K, `nproc` = 8, Linux 6.2. mGBA 0.10.0 headless through `harness2`; Node 24, vitest 5.1.

## Load

The unattended driver runs `vitest`, `claude -p` and `dispatch` workers on the same machine, so load was noisy (1-minute average 1.7 to 10). Every block waited for no vitest worker and load < 3 (`waitquiet.sh`, up to 300 s, then ran anyway and says so). Evidence about distortion:

- The first parallel C block (6 processes) ran while the driver's suite was running (load 9 to 13): 0.56 to 0.71 s per turn on fights 1 to 5 instead of 0.31 to 0.39. Kept as `speed_c_f*_k0_parLOADED.jsonl`, **not used**.
- The first TS pass had fights 3 and 4 at load 6 to 8: fight 3 read 118 ms per battle against 81.5 ms in the rerun at load 2. The rerun is the one reported. Its fights ran at start loads 2.0 to 2.6.
- The first K=4 parallel C block had fight 0 at load 10: 9.0 s per decision against 5.5 s serial (CPU time / wall 0.66). Fight 0 is reported from the serial rerun. For the C runs reported, CPU time / wall is 0.99 to 1.00 for serial runs; for the parallel K=4 block it is 0.89 to 1.00 (fights 2 and 3 lowest, so their 4.64 and 5.74 s are slightly noisy; fight 3 was confirmed serially at 5.32 s).
- Serial no-lookahead C runs started at loads 2.7 to 9.7 but wall time equalled CPU time (4.05 s vs 4.05 s), so they were not contended; the TS runs were rerun quiet.

## Battles (random policy, no lookahead)

C: serial, n=10 per fight, single process. TS: n=200, single process. "Win" = our side wins.

| Fight | Engine | n | mean battle | median | turns (mean) | per turn | wins | other outcomes |
|---|---|---|---|---|---|---|---|---|
| 0 Sidney | C | 10 | 3.71 s | 3.77 s | 10.7 | 347 ms | 0/10 | 10 loss |
| | C (5 procs, n=30) | 30 | 3.70 s | 3.64 s | 10.9 | 340 ms | 0/30 | |
| | TS | 200 | 83.4 ms | 80.4 ms | 11.9 | 7.03 ms | 0/200 | 200 loss |
| 1 Phoebe | C | 10 | 4.50 s | 4.39 s | 12.3 | 366 ms | 0/10 | 10 loss |
| | C (5 procs, n=30) | 30 | 4.49 s | 4.52 s | 12.3 | 366 ms | 0/30 | |
| | TS | 200 | 89.6 ms | 89.5 ms | 12.0 | 7.46 ms | 0/200 | 200 loss |
| 2 Glacia atk | C | 10 | 4.03 s | 3.99 s | 10.5 | 384 ms | 0/10 | 10 loss |
| | C (5 procs, n=30) | 30 | 4.27 s | 4.30 s | 11.1 | 386 ms | 0/30 | |
| | TS | 200 | 91.4 ms | 89.3 ms | 10.9 | 8.36 ms | 0/200 | 200 loss |
| 3 Drake | C | 10 | 3.40 s | 3.34 s | 10.9 | 312 ms | 0/10 | 10 loss |
| | C (5 procs, n=30) | 30 | 3.35 s | 3.28 s | 10.3 | 324 ms | 0/30 | |
| | TS | 200 | 81.5 ms | 80.7 ms | 11.5 | 7.06 ms | 0/200 | 200 loss |
| 4 Steven | C | 10 | 3.00 s | 2.76 s | 8.4 | 357 ms | 0/10 | 10 loss |
| | C (5 procs, n=30) | 30 | 2.99 s | 2.77 s | 8.4 | 354 ms | 0/30 | |
| | TS | 200 | 68.9 ms | 66.1 ms | 9.3 | 7.42 ms | 0/200 | 200 loss |
| 5 Glacia stall | C | 10 | 5.64 s | 5.23 s | 17.8 | 317 ms | 0/10 | 10 loss |
| | C (5 procs, n=30) | 30 | 5.67 s | 5.27 s | 19.0 | 299 ms | 0/30 | |
| | TS | 200 | 288 ms | 150 ms | 51.5 | 5.60 ms | 0/200 | 116 loss, 84 turn cap |

Speed ratio C/TS (single-process C row over the TS row):

| Fight | per turn | per battle (turn counts differ) |
|---|---|---|
| 0 Sidney | 49x | 44x |
| 1 Phoebe | 49x | 50x |
| 2 Glacia atk | 46x | 44x |
| 3 Drake | 44x | 42x |
| 4 Steven | 48x | 44x |
| 5 Glacia stall | 57x | 20x (TS battles run 2.9x more turns) |

Per-turn is the transferable figure. Random play loses every fight on both engines, so these battles are short (8 to 19 C turns); a competent policy that wins runs longer and costs proportionally more.

One thing the numbers show that is not a speed result: on the stall team the engines disagree about how long a random policy survives (C 0/40 capped, mean 18 to 19 turns; TS 84/200 reach the 100-turn cap, mean 51 turns). The streams are not seed-matched and the C sample is small, so this is a flag for the correctness work, not a finding. Setup differences known from the handoff (foe PP-ups, turn-order context) are not fixed in this worktree's base.

**Superseded 2026-12-02:** the stall no longer reproduces. The same test (SEEDBASE 90000, N=200) on sim `0016336` gives 0/200 turn caps, mean 25.6 turns; C at N=100 gives 0/100, mean 17.9. A turn-count gap remains (TS median 19 vs C 17). The TS rows above are from sim `5d5ff37` (2026-11-27). Current comparison: `c-vs-ts-divergences.md`, whole-battle table.

## Per decision (K=4 reseeded rollouts per usable move, moves only)

C: `policy.decide`. TS: clone + `stepTurn`. Serial rows are single-process (2 battles); "5p" rows are from the 5-process block (5 battles). Fight 0 in the 5p block was loaded and is not used.

| Fight | C source | decisions | C per decision | C per rollout | TS per decision (n) | TS per rollout | rollouts/decision C / TS | ratio per rollout |
|---|---|---|---|---|---|---|---|---|
| 0 Sidney | serial | 21 | 5.52 s | 345 ms | 117 ms (53) | 7.56 ms | 16.0 / 15.5 | 46x |
| 1 Phoebe | 5p | 58 | 5.47 s | 356 ms | 118 ms (57) | 7.57 ms | 15.4 / 15.6 | 47x |
| 2 Glacia atk | 5p | 52 | 4.64 s | 380 ms | 103 ms (53) | 9.34 ms | 12.2 / 11.0 | 41x |
| 3 Drake | serial | 17 | 5.32 s | 344 ms | 125 ms (54) | 7.83 ms | 15.5 / 16.0 | 44x |
| 4 Steven | 5p | 38 | 5.64 s | 353 ms | 117 ms (48) | 7.79 ms | 16.0 / 15.0 | 45x |
| 5 Glacia stall | serial | 46 | 4.75 s | 297 ms | 67 ms (327) | 6.11 ms | 16.0 / 11.0 | 49x |

C counts rollouts per attempted move including ones the game rejects (a Choice lock, a vest block), TS filters those out first, hence the 16 vs 11 on the stall team. Per-rollout is the like-for-like figure. A lookahead battle on C is about 11 decisions x 5 s ~ 60 s (matches the handoff's 60 to 90 s); the TS equivalent is about 1.3 s.

## Where C time goes

Single process, serial, 60 battles (no lookahead) and 6 battles (K=4 lookahead):

| Component | no lookahead | with K=4 lookahead |
|---|---|---|
| mGBA frame execution (`advance`, `frames`, `tap`) | 99.34 % | 99.80 % |
| harness round trips for reads/writes (r8/r16/r32/rblob/wblob/w*) | 0.60 % (0.26 ms each) | 0.12 % (0.04 ms each) |
| snapshot `save`/`load` | 0.01 % | 0.03 % (0.05 ms each, in-memory) |
| Python compute and process start | 0.05 % | 0.05 % |

Emulation speed: 1965 to 2010 frames/s inside battles (about 33x real time), 2490 frames/s in the idle overworld, 2930 with video frameskip (`fast 9`). A turn is about 590 to 790 frames (mean 700 on fight 0, 552 on the stall fight), so 0.30 to 0.39 s. Setup (boot state load plus team build) is about 600 frames, 0.13 to 0.32 s.

Frames per turn by what the game is doing, sampled every frame with a Python re-implementation of the harness `advance` loop (identical stop conditions and key presses; seed 9000 on Sidney gives 7845 frames and 10 turns both ways). The classification keys on callback names and the battle-script opcode at `gBattlescriptCurrInstr`, so the split is approximate:

| Category | Sidney (4 battles, 43 turns, 701 frames/turn) | Glacia stall (2 battles, 39 turns, 552 frames/turn) |
|---|---|---|
| Fixed input frames (menu taps and settle waits in `run_move`) | 53 per turn, 7.5 % | 54 per turn, 9.8 % |
| Text boxes: `waitmessage` 25.5 %, `pause` 13.6 %, printer wait 2.5 %, print 0.9 % | 42.5 % of the remaining | 44.3 % |
| Animations: HP bar drain 18.6 %, move/hit animation 13.3 %, switch-in/faint 10.6 %, script waits 1.4 % | 43.9 % | 43.9 % |
| Battle logic: script commands 8.7 %, turn-action/idle 4.9 % | 13.6 % | 11.8 % |

The percentages in the lower three rows are shares of the non-input ("advance") frames. In total frames, text is about 39 %, animations about 40 %, logic about 13 % and menu input about 7.5 % on Sidney. Text speed is already instant and the battle scene is off in the harness; the waits that remain are the game's fixed message and HP-bar timers. Frames are not equally expensive: idle overworld frames run about 25 % faster than battle frames, so time shares are somewhat closer to the logic and animation shares than the frame shares suggest. Not measured per category.

## Candidate speedups (not done; estimates)

1. Process-level parallelism: measured 5 processes with no slowdown on 8 cores, so up to about 6 to 7x throughput for solver batches. Zero code. The ceiling is the core count.
2. Enable video frameskip in the harness (`fast 9`, already a harness command, only needs `eng.py` to send it after start): measured +16 % (1980 to 2320 frames/s) with identical frame counts, turn counts and outcomes on 4 fights. Estimate 1.15x.
3. Shorten the game's own waits in the patched ROM (`pause`, `waitmessage` and HP-bar timers; most of the 40 % of frames that are text and the HP-bar share). Frames drop by an estimated 35 to 45 %, so about 1.4 to 1.7x per rollout after allowing for waiting frames costing about 0.8 of a battle frame. It changes frame counts but should not change battle state if the waits are pure timers; that has to be verified by comparing HP/RNG trajectories on fixed seeds before trusting it.
4. Cut the fixed per-turn input frames (53, about 7.5 %): write the chosen move into the player's action buffer instead of tapping through the menu. About 1.08x, and riskier than item 3.
5. Fewer rollouts per decision: K=4 over all moves is 16 rollouts. Prune moves with a cheap TS pre-filter (the TS sim is about 45x faster) or stop sampling a candidate once its mean is clearly dominated. Savings are linear in rollouts removed, for example 2x for K=2 at a precision cost that depends on the damage variance.
6. A hybrid: run the TS sim for search and the C engine only to confirm the top candidates, which is the plan already recorded in the handoff. Per-decision cost then falls from about 5 s to about 0.1 s plus a confirmation pass.

Items 2 to 4 together would plausibly give 1.7 to 2.2x per rollout; none of them closes a 45x gap. Parallelism plus search pruning plus the hybrid is what makes the C engine usable as a confirmation step.

## Caveats

- Outcome distributions are not comparable between engines: different RNG streams (mGBA `gRngValue` reseeded per rollout vs the TS `createRandomSource`), different seeds, and the random policy loses almost everything. Only the cost per turn, per rollout and per decision is compared.
- This worktree's TS sim is `battle-sim` at 5d5ff37. Known TS-vs-C differences (foe PP-ups, turn-order context, origin reversion; see `.omc/handoffs/2026-11-27-c-engine-ground-truth.md`) are unchanged, which can shift turn counts by a few percent but not the per-turn cost materially.
- C sample sizes: n=10 per fight serial, n=30 per fight with 5 processes (means agree within 6 %); K=4 decisions come from 2 to 5 battles per fight (17 to 94 decisions). TS: n=200 and 48 to 327 decisions per fight.
- The frame-category split is sampled from callback addresses and script opcodes and is approximate. The opcode table is read from `pipeline/.upstream/eliteredux-source` at the pinned SHA, not from the SHA the ROM was built from; the opcode names are plausible (`waitmessage`, `pause`, `datahpupdate` dominate) but a table mismatch would shift counts between categories, not the totals.
- The harness compile command is not recorded in the repo (it needs mGBA headers), so nothing here modifies or rebuilds `harness2`. The `fast` measurement uses its existing command.
- `ER_C_ENGINE_HOME` results from the first, loaded C and TS passes are kept in the results directory as `*parLOADED*` only as evidence of the distortion.
