---
name: sbv2-b-task-review
description: 2026-12-15 cold review of .omc/plans/task-sbv2-B.md (phantom pass, onDecision hook) at 18fd0cb — verified hook purity facts and test defects
metadata:
  type: project
---

Reviewed 2026-12-15 at 18fd0cb, verdict NEEDS WORK (small fixes).

## Verified, do not re-derive
- All spec citations held (PC 180/622-629/777-860, TS 50-61/370-401, policyBattle.ts:93, roleGa.ts:12-17, cycle946:88-89, cycletrf:24-28).
- playPolicyBattle calls the policy once per turn after beginTurn; faint replacements go through `playerReplacement`, never the policy. Team layer returns null if active hp<=0 (teamLayer.ts:2615).
- Team-layer policy writes only to probe clones (rolePolicy.ts:1982-1984, teamLayer.ts:1609/1968); state it keeps (lastSession, memory, ppLoop, pendingSacrifice) is untouched by a post-policy hook. Its replacement callback, invoked from clone stepTurns, mutates pendingSacrifice only when `state === lastSession.state` (teamLayer.ts:2699).
- movePlyValues / sampleOpponent / cloneSession never read session.state.rng (cloneSession destructures it away, session.ts:655-661).
- Leaf eval reads OUR moveset: damagingMoveTypes (expectimax.ts:809-819, weather terms) and foeSplitShares (:829-849, screens). Status/power-0 moves are excluded, so masking Splash is exact; masking a damaging move can shift every rank, so a slot's loss can be negative.
- FIGHT4 = TRAINER_STEVEN attack, lead slot 2 SPECIES_STARMIE_MEGA attacker (Wave Crash, Psychokinetic Slam, Ice Spinner, Aqua Jet); no empty move slots in FIGHT4.
- Worker transport is postMessage (structured clone), not JSON; NaN survives. vitest testTimeout 60000.
- Steven role ~0.78 s/game, d1 1.79 s/game (research facts §4 table).

## Errors caught
- Gain variant `{ slot: -1 }` omits required `moveId` (SlotVariant type) -> tsc error.
- Test (e) "empty-slot losses are 0" vacuous on FIGHT4 (no empty slots).
- Test (d) never asserts the hook actually ran.
- kStar===0 fragile: other slots' loss can be <0 via the leaf's moveset reads.
- No check that every fight's team[mon] carries the same moves (per-fight hint seeds can differ).

Related: [[sbv2-a-task-review]], [[sbv2-u-task-review]].
