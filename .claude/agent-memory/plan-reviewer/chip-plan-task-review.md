---
name: chip-plan-task-review
description: Verified facts and caught errors from the 2026-12-15 cold review of .omc/plans/task-chip2.md (chip rollouts, sweepRaces fix, baseline layer)
metadata:
  type: project
---

Reviewed 2026-12-15, verdict NEEDS WORK.

## Verified, do not re-derive
- Fixture party order is NOT the C order: sessionFromSnapshot (cEngineBridge.ts:85-93) reorders to setup.party, so the C json's slot numbers differ from TS slots (P1 C slot 1 Kingdra = TS slot 0).
- choicedMove lives on the battler (aiMoveLimitations.ts:220); stateWithReserve's fresh battler has no lock and status2 0, so lockedMoveOf/choice filters never leak onto a substituted reserve.
- legalChoices (expectimax.ts:1125) uses session.turnDeps (bound to the session's own state); on an uncloned `{...session, state: probe}` the item-type reads are the live state's. Prefer a cloned probe.
- evaluateMoves(s, null) = legalChoices USE_MOVE + aiDamageRolls 0->1; same meanRoll scale as bestReserveMove, plus Struggle fallback and Psychic Terrain nulls.
- createTeamLayer replacement's `state === session.state` hand-off works on a clone when policy saw that clone (turn.ts passes state straight through).
- Role policies switch voluntarily (rolePolicy.ts:2138, :2155, switchChoice :1361), so a rollout's `sent` is not driven only by the replacement callback.
- vitest testTimeout is 60 s (web/vitest.config.ts:10).

## Errors caught (do not let pass again)
- Task told the worker to "add" imports TL already has (beginTurn/stepTurn/firstLiveReplacement at TL:83-87): duplicate import breaks tsc.
- Section contradiction: one section says change winConditionSlot, another says leave it.
- A "sent follows order" test ignored same-turn entry+faint and voluntary role switches.
- Existence check needing "the state where X fainted" when the rollout returns only the end state.
- A test fallback (filter by choicedMove directly) that would mask the worker setting the item on the wrong object.

Related: [[solver-v2-plan-review]], [[trial-finalist-rule-review]].
