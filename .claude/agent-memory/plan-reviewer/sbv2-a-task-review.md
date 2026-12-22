---
name: sbv2-a-task-review
description: 2026-12-15 cold review of .omc/plans/task-sbv2-A.md (movePlyValues phantom/mask one-ply values) at 37e5b40 — verified sim facts and caught errors
metadata:
  type: project
---

Reviewed 2026-12-15 at 37e5b40, verdict NEEDS WORK (small fixes).

## Verified, do not re-derive
- EX citations held: DEFAULT_EXPECTIMAX 133, legalChoices 1125, Struggle 1180, OpponentSample/sampleOpponent 1206-1230, rankCandidateChoice 1291-1319, pruneBattlerChoices other-battler 1330-1331. aiMoveLimitations 206/214/220-221/253-254/275-276 held.
- cloneSession (session.ts:655-661) structuredClones state minus rng and sets createRandomSource(seed); rankCandidateChoice re-clones per sample.seed, so the outer variant clone's seed is irrelevant.
- battler.mon.moves/pp ALIAS party[p].moves/pp: toBattleMon passes arrays by reference (battleFormat.ts:258-259), createBattlerState shallow-spreads (create.ts:377); structuredClone keeps the alias.
- Singles: battlers padded with null (create.ts:480-481), so getOtherBattlerPolicyAction(…,2) returns {action:null}.
- stepTurn runs battle events first (session.ts:694); sampleOpponent does not. Production calls beginTurn before choosing (EX:1721, policyBattle.ts:93) — tests of one-ply values must too.
- lockedMoveOf (turn.ts:2526) short-circuits legalChoices before PP/limit masks (EX:1133-1149): masking a rampage/recharge move does NOT give Struggle.
- Encore execution/end-turn compare moves[encoredMovePos] with encoredMove (turn.ts:2968-2987, endTurn.ts:2243-2246); Disable end-turn uses indexOf(disabledMove) (endTurn.ts:2230-2238).
- Hell player PP capped via calculatePlayerPpWithBonus in createSession (session.ts:449-456); EX reads pp only as >0 (EX:1170).
- validate.sh is .omc/team-pilot/validate.sh: tsc :55, full suite :57.

Round 2 (same day): all FIXes landed; Disable expectations correct (:206 has no timer gate). Only gap: Encore/Disable cases did not say to drop the Choice lock from the Choice Band fixture (would collapse to Struggle).

## Errors caught
- cycle110dChoiceAbilities.test.ts:297-339 cited as a "Choice item" fixture: it is Gorilla Tactics/Discipline/Sage Power abilities, describe ends 331.
- "JSON.stringify as cyclechipPlan.test.ts does": that file uses structuredClone + toEqual (176-180); JSON form is driver/session.test.ts:31.
- Lock rewrite list omitted state.lockedMoves; Disable rewrite had no test.

Related: [[sbv2-u-task-review]], [[chip-plan-task-review]].
