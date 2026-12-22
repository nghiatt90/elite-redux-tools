import { aiDamageRolls } from '../ai/aiCalcDamage'
import { possibleKo } from './policyInputs'
import { rangeOnOurReserve, stateWithReserve } from './rolePolicy'
import { aiDamageDepsFor } from './session'
import type { BattleSession } from './session'
import { benchOutspeedsTheirActive } from './teamBench'

/** True when the foe active (battler 1) is alive and some move in its moveset
 * can KO our reserve at `slot` with its best roll this turn. */
export function foeCanKoSlot(session: BattleSession, slot: number): boolean {
  const foe = session.state.battlers[1]
  if (!foe || foe.mon.hp <= 0) return false
  const reserve = session.state.sides[0].party[slot]
  if (!reserve || reserve.speciesId === null || reserve.hp <= 0) return false
  for (const moveId of foe.mon.moves) {
    if (!moveId || moveId === 'MOVE_NONE') continue
    const range = rangeOnOurReserve(session, moveId, slot)
    if (range && possibleKo(range, reserve.hp)) return true
  }
  return false
}

/** True when the reserve at `slot` outspeeds the foe active and has a move
 * that can KO the foe's current HP. */
function slotOutspeedsAndKosFoe(session: BattleSession, slot: number): boolean {
  const foe = session.state.battlers[1]
  if (!foe || foe.mon.hp <= 0) return false
  const reserve = session.state.sides[0].party[slot]
  if (!reserve || reserve.speciesId === null || reserve.hp <= 0) return false
  if (!benchOutspeedsTheirActive(session, slot)) return false
  const state = stateWithReserve(session.state, 0, reserve, slot)
  const deps = aiDamageDepsFor(session.data, state, session.inverseBattle)
  for (const moveId of reserve.moves) {
    if (!moveId || moveId === 'MOVE_NONE') continue
    const range = aiDamageRolls(state, moveId, 0, 1, deps)
    if (range && possibleKo(range, foe.mon.hp)) return true
  }
  return false
}

/**
 * Picks the first slot in `order` that the foe cannot freely KO this turn: a
 * candidate is unsafe only when the foe active can KO it AND it is neither
 * faster than nor able to KO the foe first. If every candidate is unsafe, the
 * playbook's first preference (`order[0]`) is kept.
 */
export function guardedReplacement(
  session: BattleSession,
  order: readonly number[],
): number | undefined {
  for (const slot of order) {
    const unsafe = foeCanKoSlot(session, slot) && !slotOutspeedsAndKosFoe(session, slot)
    if (!unsafe) return slot
  }
  return order[0]
}
