---
name: synthetic-position-vs-c-replay-numbers
description: plan numbers measured on a C-snapshot replay don't carry to the synthetic buildPosition used in the test; Drake rpb facts (Starmie designated, priority KOs ignored)
metadata:
  type: project
---

rpb (task 621) plan quoted counter numbers from the C `f3_ga_g001/g002` snapshot replay (base Rayquaza,
Starmie skipped by (iii), Scyther 1.687) but the test used a synthetic `buildPosition` with `megaFoe: true`.
There Kingdra and Starmie-Mega pass (iii) and the new own-move check (Draconic Fangs 3/3, outspeeds true),
Starmie scores 0.958 and is designated; Scyther fails (AI picks Extreme Speed, 3.026). 7351022 asserted 4 and
was red; 50bcc8d re-pinned to 2. Starmie still dies to Extreme Speed (+2, 1.261) or Dragon Ascent (sim says
it moves first, 1.872) -- the rule only checks the PREDICTED moves, so a counter with a priority-KO threat
passes.

**Why:** the expected slot in a plan can come from a different position than the one the test builds.

**How to apply:** when a test pins a value the plan predicted, re-measure it on the exact test position with
a scratch audit (see [[engine-note-leaks-and-scratch-traces]]); and check whether a "survive or outspeed"
check ignores priority moves the AI did not pick. Also check fix-brief commit pairs for a red intermediate.
