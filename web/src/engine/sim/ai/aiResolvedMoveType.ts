// `SetTypeBeforeUsingMove(move, battlerAtk); GET_MOVE_TYPE(move, moveType);`,
// battle_ai_main.c:2227-2228 -- the resolved move type AI_DoubleBattle reads
// before its partner-ability checks. Reuses buildAiScenario the same way
// aiMovePriority resolves the type through resolveMoveType (calculate.ts).

import type { BattleState } from '../state'
import { resolveMoveType } from '../../calculate'
import { buildAiScenario, type AiDamageDeps } from './aiCalcDamage'

/** The move's type after abilities/weather (`SetTypeBeforeUsingMove`, plus
 * GET_MOVE_TYPE's dynamic type), falling back to the declared type when the
 * move has no scenario build (unknown move / status move with no scenario). */
export function aiResolvedMoveType(
  state: BattleState,
  attackerId: number,
  defenderId: number,
  moveId: string,
  deps: AiDamageDeps,
): string | null {
  const declared = deps.moveData(moveId)?.type ?? null
  const built = buildAiScenario(state, moveId, attackerId, defenderId, deps, false)
  if (!built) return declared
  return resolveMoveType(built.scenario, declared ?? 'NORMAL').moveType
}
