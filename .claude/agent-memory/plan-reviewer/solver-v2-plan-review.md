---
name: solver-v2-plan-review
description: Verified facts and caught errors from the 2026-11-18 cold review of docs/battle-sim/solver-v2-plan.md (D4 satisficing solver); sampler stopping numbers, round cost, stale citations
metadata:
  type: project
---

Reviewed 2026-11-18 (fifth revision), verdict NEEDS WORK; review at `.omc/reviews/solver-v2-plan-review-2026-11-18.md`.

## Verified, do not re-derive
- Decision-12 arithmetic all recomputes; 32 units = 34 rows (43 - 7 deferred - 2 excluded) with Museum's 3 rows merged; 38 = 29 + 3x3 weighted (Juan is really 2 stages, so 37).
- Sequential sampler (z 2.807, 40-game looks, max 400), simulated: mean games to stop p=0.95 284, 0.96 221, 0.97 169, 0.98 134, 1.0 80; P(won) 0.94 0.53, 0.95 0.82, 0.96 0.97. p in 0.5-0.9 runs the full 400 (never `lost`). Wins needed: 80/80, 118/120, 155/160 ... 377/400.
- Fragility (n=100, z 2.638): flagged only at <=82 wins.
- `maxNeighbours` is per member (solver.ts improveTeam loop), so one satisficing round is ~720x4 + 3x400 = ~4,100 tuning games; UNIT_CAP 6,000 = one move, SET_CAP 1,500 < one screen.
- `chooseAiAction` returns only `{action, unmodelled}`; scores are internal (`computeBattleAiScores`).
- FightRow has no route-step field; route order is only in story-route.md / evidence strings.
- d5-1c has landed (all `mayBefore: []`, `legalSubsets` gone).
- Yoshi decisions of 2026-11-18 live in `.omc/handoffs/2026-11-18-battle-sim-planning-d1-d6.md` (5 EV templates, tag outcome 'both', soft 6 h budget) and were NOT yet in the plan at review time.

## Errors caught (do not let pass again)
- Line citations into driver files drift as files grow: solver.ts was +3, solverCli.ts +15 or more (gained --chain), session.ts AI call 446 -> 470-472. Re-grep every cited line; queue lines copy plan numbers verbatim.
- Union-bound counts forgot the starting-build report-seed test (4 per unit, up to 7 per gym, not 3).
- Cost formula claimed to include the what-to-change re-scoring; it does not.
- Queue dependency cycle: d4-0's Step 0.4 needs code from d4-2/d4-4 while d4-4 needs d4-0.

Related: [[battle-sim-plan-corrections]], [[er-ai-score-function-state-deps]].
