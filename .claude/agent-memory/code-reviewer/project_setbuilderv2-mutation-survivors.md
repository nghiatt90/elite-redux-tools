---
name: setbuilderv2-mutation-survivors
description: Measured mutation survivors in refineTeamSets (8d1a5db) tests; which spec points are untested and which mutants are equivalent
metadata:
  type: project
---

Mutation sweep of 8d1a5db (`driver/setBuilderV2.ts`, tests `cyclesb2CSetBuilderV2.test.ts`), 2026-12-15.
All nine lead-named mutants caught. Survivors (spec points with no test):
- cap checks before initial phantom pass, abilities, presets (only (h) loop check and (k) items check tested)
- preset equality `?? 0` (fixture Kingdra-Mega evs = P1's keys exactly, so never exercised)
- current item "added if absent" (winner unaffected in (f))
- shared seedCounts across rounds; round-1 keepCount 2 (log `ranked` length never asserted)
- other slots' queues kept on accept (spec bars giving slot 1 candidates)
Equivalent: removing `structuredClone(opts.fights)` — withMon always copies, so purity holds without it.

**Why:** task D/E reviews will touch this file; these gaps are known, not new regressions.
**How to apply:** if a later change edits these paths, check whether one of these survivors became live. Harness: /tmp script pattern of string-replace, run vitest, restore (see [[tests-must-fail-on-old-code]]).
