// The sacrifice rule's "stay and attack" choice, extracted from teamLayer.ts so
// that file stays at its line budget.

import type { PlayerChoice } from './expectimax'
import { legalChoices } from './expectimax'
import { bestByDamage, evaluateMoves, highestRoll, statusMoveWorks } from './rolePolicy'
import type { BattleSession } from './session'

/** Active mon ranks lowest, or is spent: it stays and attacks. */
export function stayAndAttackChoice(session: BattleSession): PlayerChoice | null {
  const moves = evaluateMoves(session, null)
  // A move CANCELLER_PSYCHIC_TERRAIN stops is no move at all (battle_util.c:3542-3549),
  // so the damaging, status and generic picks all skip it; `moves[0]` stays the
  // last resort for a position where every move is blocked.
  const unblocked = moves.filter((info) => !info.blocked)
  const damaging = unblocked.filter((info) => info.range !== null && !info.range.isImmune)
  const choice =
    damaging.length > 0
      ? bestByDamage(damaging).choice
      : unblocked.find(
          (info) =>
            info.moveId !== '' &&
            statusMoveWorks(
              session,
              info.moveId,
              session.data.dataContext.move(info.moveId)?.effect ?? '',
            ),
        )?.choice ??
        unblocked[0]?.choice ??
        moves[0]?.choice ??
        legalChoices(session)[0] ??
        null
  return choice
}

/** Some usable move can deal damage to the active foe: unblocked, a non-immune
 * range, and at least one roll above zero. */
export function activeCanDamage(session: BattleSession): boolean {
  return evaluateMoves(session, null).some(
    (info) =>
      !info.blocked && info.range !== null && !info.range.isImmune && highestRoll(info.range) > 0,
  )
}

/** At or below 25% HP (MODEL CHOICE: losing a mon at 1 HP costs nothing, while
 * switching a healthy mon into a lethal hit costs a whole mon). */
export function activeIsSpent(hp: number, maxHp: number): boolean {
  return maxHp > 0 && hp * 4 <= maxHp
}
