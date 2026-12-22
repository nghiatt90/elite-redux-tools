---
name: sbv2-u-task-review
description: 2026-12-15 cold review of .omc/plans/task-sbv2-U.md (attacker utility step + GaMember utility gene) at b679f22 — verified facts and caught errors
metadata:
  type: project
---

Reviewed 2026-12-15 at b679f22, verdict NEEDS WORK; round 2 (same day) APPROVED after all FIXes landed (only a stale "four existing test files" acceptance line remained).

## Verified, do not re-derive
- All RP/GA line citations in the task held at b679f22 (chooseAttacker 1167, KO block ends 1217, damaging 1219-1226; staller status 1597-1603, heal 1609-1629, Wish/Protect 1630-1641; chooseAttacker callers exactly 1419/1542/1572/1678/2122/2165/2191).
- RoleParams is the only channel from genome to policy: decodeGenome -> createTeamLayer/playComparisonGame -> chooseRoleAction (teamLayer 1693, 2671). No code iterates RoleParams keys; only tests do Object.keys(member.params). Genome files load whole (cEngineBridgeServer.ts:65), so an extra member key survives.
- web `test` script is `vitest run`; validate.sh uses `npx --prefix "$web" tsc -b "$web"` and runs the FULL suite.
- ga2a scripted mutation draws (0.0 / 0.6 / 0.8) land on the same kinds with 6 kinds as with 5.
- Trajectory-dependent GA pins exist in cyclega2bRoleGa.test.ts (hasSub94 tiny-space ~:259-286, sawFresh94Gen, known optimum); any extra rng draw or extra mutation kind changes every trajectory.
- readPredictions is exported (rolePolicy.ts:322) — usable to assert koThreat in tests.
- playerOne (Snorlax L50) is at cycle946RolePolicyB.test.ts:101, outside the 36-89 helper range.

## Errors caught (do not let pass again)
- A test expecting today's choice listed as "must fail on old code".
- Checks list omitting GA-trajectory test files that the full-suite validate will run, combined with a no-re-pin rule.
- genomeKey keying a gene on roles where it is dead (staller; leadHazard/support with staller fallback) — reintroduces duplicates ga14 removed.
- Position test whose precondition (no 2HKO) is not asserted, so it may pass for the wrong reason (Bite into Gengar).

Related: [[chip-plan-task-review]], [[solver-v2-plan-review]].
