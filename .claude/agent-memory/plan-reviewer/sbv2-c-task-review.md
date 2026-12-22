---
name: sbv2-c-task-review
description: 2026-12-15 cold review of .omc/plans/task-sbv2-C.md (refineTeamSets swap loop + halving) at 6f3c0d7 — runHalvingRound facts, ownership gap, weak tests
metadata:
  type: project
---

Reviewed 2026-12-15 at 6f3c0d7, verdict NEEDS WORK.

## Verified, do not re-derive
- runHalvingRound at trialSolve.ts:736-860. Seeds are `gameSeed(0, counts[f]+1)` per candidate per fight (:827-836): independent of any caller seed, identical across every halving that uses a fresh map.
- Ranking (compareRoundCandidates :720-734): wins, then mean remainingFoeHp (lower better), then priorRank. So "current first" wins ties only if foe HP also ties. passes=0 -> rankedPasses 0 -> prior order. Short time truncates `kept` to a prefix (:767-771).
- Abort check `roundEnd - now() < maxSeconds` per fight per candidate (:822); flush when pending >= workers (:839), so evaluate-call count depends on workers.
- handTaggedGenome (roleGa.ts:424-439) reads only roles/roleParams/leadIndex/party length; buildFightSetup roles come from `member.role` labels (policyComparison.ts:165). Moves never affect the genome.
- gameSeed(o,g) = o + 1000g (policyComparison.ts:180-182).
- runPhantomPass throws if team[mon].moves differ across fights (phantomPass.ts:93-98); utilityOn block at :111-120.
- v1 PRESETS = Adamant atkSpe, Modest spaSpe (setBuilder.ts:70-73).
- No task-sbv2-D/E files exist yet; parent step 5 (D) only "plumbs hints into" shortlist/items, nobody builds shortlist, cap L, rankItemsForFight, tieScore, fightCosts.

## Errors caught
- Ownership gap: shortlist/L/rankItemsForFight moved out of C with no owner; step 7 measures L=20/40 so it depends on whoever builds it.
- (g) tie test passes only if stub remainingFoeHp is constant.
- (h) "cap reached before first phantom pass finished" meaningless (pass not interruptible); multi-slot initial passes not cap-gated.
- Null item/ability not representable in `string[]` candidates/log.
- Tests: no >=2-fight requirement, no queue-rebuild check, no mid-stage cap test, (i) could run on a no-op scenario, (e) multiset seeds miss cross-fight mispairing.
- S changed from "S swaps" (parent) to "S trials".

## Round 2 (same day), NEEDS WORK, small
- (h) cap=2/step=1 and (k) cap=5 checked by hand: work. (f) passes=floor(10*4/(6or7*1))>=5, fine.
- Errors: test fights are two FIGHT4 clones, so a team-only stub cannot tell them apart or give per-seed counts:
  (b2) needs winsB = winsA+2 over 8 games (team-only gives multiples of 4); (f) "fight 1 all lose" impossible;
  (g) "wins only with second ability AND second preset" makes the ability halving all-lose. Fix: stub on (team, g),
  g = seed/1000 for halving jobs, job index for A/B. Slot 0's default lists unspecified.
- 1b line refs (91, 102) and trialSolve.ts:458 loss formula verified.

Related: [[sbv2-b-task-review]], [[sbv2-a-task-review]].
