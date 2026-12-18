import { ourDamageRange, possibleKo } from './policyInputs'
import type { BattleSession } from './session'

/** True when our active mon and the foe active mon are both alive and any of
 * our active's moves can KO the foe with its best damage roll this turn. */
export function ourCanKoNow(session: BattleSession): boolean {
  const our = session.state.battlers[0]
  const foe = session.state.battlers[1]
  if (!our || our.mon.hp <= 0 || !foe || foe.mon.hp <= 0) return false
  for (const moveId of our.mon.moves) {
    if (!moveId || moveId === 'MOVE_NONE') continue
    const range = ourDamageRange(session, moveId, 0, 1)
    if (range && possibleKo(range, foe.mon.hp)) return true
  }
  return false
}
