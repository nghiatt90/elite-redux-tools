---
name: sweep-race-inflation
description: chip1 sweepRaces (teamLayer.ts) inflates won races two ways; measured on the trial-attack fixtures, changes winConditionSlot in Steven and Drake
metadata:
  type: project
---

`sweepRaces` (722f36c) counts a race as won in two ways that inflate wins. Both follow the chip1 spec, so they are spec defects, not worker errors:

1. On a tie, "moved first" means ANY damaging move outspeeds. The move that moves first can be weaker than the `bestReserveMove` mean move behind ourHits. Drake: Scyther-Mega's +1 Fury Cutter (mean 193) moves first, but only Giga Impact (632) OHKOs Koraidon (hp 275).
2. `bestReserveMove` re-substitutes the ACTIVE mon from its party copy. That drops its choice lock, stat stages, and status1/pp/item, which are written to the party only on switch-out (session.ts:112-118). Steven: Starmie-Mega is locked into Triple Axel (mean 228), yet ourHits=1 vs Kartana-Fallen (hp 370).

Measured effect: Steven winConditionSlot goes 2 -> 0 and Drake goes 4 -> 1 once both are corrected. Glacia does not change.

Also: both Drake fixtures (g004 T2, g001 T3) have side-1 Tailwind (statuses 1024, timer 3). Identical tables there are expected, not evidence that Tailwind is ignored.

**Why:** chip2/chip3 build on this score, so a fix may land later.

**How to apply:** when reviewing chip2/chip3 or any fix, check that the "first" move is also the KO move and that the active mon's live battler (lock, stages) is used. Re-run the per-position counts yourself. See [[synthetic-position-vs-c-replay-numbers]].
