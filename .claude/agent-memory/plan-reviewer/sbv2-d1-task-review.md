---
name: sbv2-d1-task-review
description: 2026-12-15 cold review of .omc/plans/task-sbv2-D1.md (buildMonCandidates, rankItemsForFight) at 8d1a5db — measured pool sizes/cost, type traps, test gaps
metadata:
  type: project
---

Reviewed 2026-12-15 at 8d1a5db, verdict NEEDS WORK (small).

## Verified, do not re-derive
- setBuilder.ts citations held at 8d1a5db: PRESETS 70-73, EMPTY_MODIFIER 82, isDamagingMove 199 (power > 1, private), resolveFightContext 204-220, buildVariantTable 362-401 (private, builds spec at ITEM_POOL[0] then overrides party0.itemId, skipBattleStartPass true), bestItemAndScoreForFight 403-417, scoreUnitWithTable 421, abilities filter 728-731, pool 739-741, the `:619` weather/self-boost restriction is still line 619.
- solver.ts: ITEM_POOL 61-82 is plain `string[]` (indexOf(null) is a tsc error); dropDominatedSplits 129-163. candidateMoves wide drops every non-damaging move (UTILITY_MOVES or not) failing isEligibleMove; damaging UTILITY_MOVES (Knock Off, U-turn, Volt Switch) skip split-dedup.
- PolicyComparisonMember: ability/item `string|null`, nature/evs required. MonCandidates (setBuilderV2.ts:14-20): items `(string|null)[][]`, abilities `(string|null)[]`, tieScore optional.
- Import graph: trialSolve.ts:47 imports setBuilder at runtime; setBuilderV2 imports trialSolve. A type-only setBuilder -> setBuilderV2 import is erased, no runtime cycle.
- vitest testTimeout is 60 s (web/vitest.config.ts:10); hookTimeout unset (10 s default).
- Fixture role-policy-test-fights.json: fights 0-4 share one team (Kingdra-M, Kaiosea, Starmie-M, Mr. Mime, Scyther-M, Sopranice); only items differ. fights[3]=Drake differs from fights[4]=Steven only at slot 2 item (Shell Bell vs Mystic Water). Mystic Water and Loaded Dice are outside ITEM_POOL. fights[2]=Glacia uses Choice items.
- Measured (scratch, deleted): Steven and Drake caps both 80. Wide pools damaging/non-damaging: Kingdra-M 41/18, Kaiosea 37/17, Starmie-M 41/25, Mr. Mime 27/49, Scyther-M 37/16, Sopranice 39/38. Every fixture carried move is in its pool. One variant table over 2 fights ~0.7-1.2 s per mon, so a 6-slot buildMonCandidates call is ~6-7 s.

## Errors caught
- `ITEM_POOL.indexOf(member.item)` with a nullable item fails tsc.
- moveScores' item index and cross-fight sum untested; (d) checks 6 distinct items, not the top 6.
- "Test fewer slots" escape impossible: the API always builds every slot.
- Null-slot copy in a multi-fight call trips the mismatch throw.
- A carried damaging move outside the pool gets tieScore 0.
- Single-move ranking favours redundant STAB over coverage; matters only when L < damaging pool size.

## Round 2 (same day): approved once one wording fix lands
- Lead switched to marginal moveScores `T([...carried,m])−T(carried)` and drop-one tieScore. oneFoeTableScore is monotone in the move set (max over moves, outspeeds is move-independent), so both are ≥ 0 exactly, even in floating point.
- scoreFoesForSpec with skipBattleStartPass:true equals a buildVariantTable entry: buildParty uses item only as itemId (:236), mega and modifier handling are the same. scoreFoesForSpec truncates moves to 4 slots, so the merged per-move table is needed.
- Remaining gap: the (i) toBeCloseTo checks pass for any sign or item when the chosen loss or gain is 0, so the test must pick the largest one and assert it is > 0.

Related: [[sbv2-c-task-review]], [[sbv2-b-task-review]].
