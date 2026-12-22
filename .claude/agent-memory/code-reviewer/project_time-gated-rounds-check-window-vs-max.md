---
name: time-gated-rounds-check-window-vs-max
description: Trial runner (trialSolve.ts) gates each game on "remaining wall time >= Phase 0 max s/game"; check every time window against that max, and check what partial passes do to ranking.
metadata:
  type: project
---

Two defects found in review of ca39aa2 (2026-12-10), both from the time gate rather than any formula:

- A window shorter than one max game plays zero games. Stall Phase 3 is ~50 s per fight against a ~62 s depth-2 max, so depth 2 gets 0 confirmation games and `chooseFinalist` returns 'ga' by default.
- Jobs go out in barrier waves of `workers` (spec: "batches of at most workers"), so real throughput is below the mean-based pass plan. Rounds end mid-pass, and the "fewer passes than leader ranks below" rule then favours the candidates earliest in prior order.

**Why:** plan arithmetic is in worker-seconds, but the gate is in wall seconds per window. A plan table can look fine while the gate silently empties a lane.

Both fixed in 2fad7e9 (task tfa, reviewed 2026-12-10): rounds rank on the first m = min passesCompleted passes; Phase 3 is one pooled GA-first round. Played games per (fight, player) are always a seed prefix 1..k, since the gate only tightens. Residual: Wilson has no sample floor, so depth 2 at 1/1 still beats a GA at 3/40 or worse (2/2 beats 5/40).

**How to apply:** when reviewing any budgeted runner here, compute each window's wall seconds and compare it with the gate's max. Also ask whether a truncated final pass changes ranking order. See [[gate-evidence-and-ceilings]].
