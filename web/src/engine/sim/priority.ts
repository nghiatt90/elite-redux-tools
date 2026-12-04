// GetMovePriority as the priority-blocking immunities read it. TestImmunityAbilities
// (battle_util.c:8978-8997) calls each onImmune hook; Queenly Majesty and its
// delegates gate on `GetMovePriority(attacker, move, battler) > 0`
// (abilities.cc:2981-2991, battle_main.c:4257-4292), which folds in the attacker's
// onPriority bonuses (Perfectionist etc.) on top of the declared priority.
//
// Kept out of calculate.ts: the static calculator has no battle state, so only the
// simulator can answer it. `resolvedType` is supplied by the caller because the
// resolver's own `moveType` calls buildScenarioFor -- using it here would recurse.
import type { BattleState } from './state'
import type { StatusBlockDeps } from './turn'
import { buildMoveView } from './turn'
import { getMovePriority } from './turnOrder'
import { isKeenEdgeMove } from './statusEffects'

export function effectiveMovePriority(
  state: BattleState,
  attackerId: number,
  targetId: number,
  moveId: string,
  resolvedType: string,
  deps: Pick<StatusBlockDeps, 'dataContext' | 'grounding'>,
): number {
  // CHECK_NOT(gProcessingExtraAttacks): an extra attack never triggers the block,
  // regardless of the declared priority.
  if (state.processingExtraAttacks) return 0
  return effectiveMovePriorityIgnoringExtraAttacks(state, attackerId, targetId, moveId, resolvedType, deps)
}

/** GetMovePriority WITHOUT Queenly Majesty's extra-attack early return. Higher
 * Rank's onOffensiveMultiplier (abilities.cc:8246-8251) reads GetMovePriority
 * directly and carries no `gProcessingExtraAttacks` check, so an extra attack
 * still gets its bonus. */
export function effectiveMovePriorityIgnoringExtraAttacks(
  state: BattleState,
  attackerId: number,
  targetId: number,
  moveId: string,
  resolvedType: string,
  deps: Pick<StatusBlockDeps, 'dataContext' | 'grounding'>,
): number {
  const statusDeps = { dataContext: deps.dataContext, grounding: deps.grounding }
  const view = buildMoveView(moveId, statusDeps, state, attackerId, state.battlers[attackerId]?.mon.itemId ?? null)
  // GetTypeBeforeUsingMove's answer (battle_main.c:4278); Gale Wings-style onPriority
  // hooks key on the resolved type, so the declared-type fallback buildMoveView uses
  // without a damage resolver is not enough.
  view.resolvedType = resolvedType
  view.isKeenEdge = isKeenEdgeMove(state, attackerId, moveId, statusDeps, undefined, resolvedType)
  return getMovePriority(state, attackerId, view, targetId)
}
