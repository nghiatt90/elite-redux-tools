---
name: chip-rollout-facts
description: chip2 rollout/baseline facts on the four trial-attack positions (b679f22): trace turn numbering, sent blind spot, what each baseline does on turn 1
metadata:
  type: project
---

Measured 2026-12-15 on b679f22 (chip2).

- The trial-attack snapshots are mid-game: turnCount is 2/1/2/6 for f4_ga_g003_t3 / f3_ga_g004_t2 / f3_ga_g001_t3 / f2_ga_g001_t7. Team-layer trace entries carry `turn = turnCount + 1`, so filtering a rollout trace on `turn === 1` always prints empty. The chip2 report's `t1=[]` was that bug, not missing wiring.
- `RolloutEnd.sent` is sampled after each turn, so a mon that switches in and faints in the same turn is invisible, and a return of the slot just left is hidden by de-duplication. Most chip orders' order[0] dies on entry this way (firstChoice.switchTo === order[0] held for all 18 non-active orders).
- Baseline turn 1 is `team:sacrifice` at all four. P1 sacrifices Kaiosea, then the replacement sends winCon Kingdra in to die; Zacian is never touched. At P2b it uses winCon Kaiosea itself as fodder (it dies on entry, rollout stops after 1 turn). P2 Boomburst in place. P3 switches to Scyther.
- At P3, staying in with winCon Starmie loses it on turn 1 (Articuno outspeeds). Starmie only wins on a free faint-replacement entry, so the chip line there is real.

**How to apply:** when a chip/rollout report shows an empty turn-1 trace or an order whose first member is missing from `sent`, check these before calling it a wiring bug. See [[synthetic-position-vs-c-replay-numbers]] for the general caution about TS-sim numbers.
