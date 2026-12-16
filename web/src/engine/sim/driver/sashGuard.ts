// Focus Sash guard for the role policy's guaranteed-KO test. A full-HP foe
// holding an unused Focus Sash survives any single hit at 1 HP, so its lowest
// damage roll reaching its HP is not a guaranteed one-hit KO.
//
// The sim's rule is turn.ts:2103 (HOLD_EFFECT_FOCUS_SASH, target at full HP
// survives at 1 HP); the AI port's equivalent check is aiCheckViability.ts:645
// (`atMaxHp(defender) && aiHoldEffectIs(defender, 'HOLD_EFFECT_FOCUS_SASH', deps)`).

import { atMaxHp } from '../ai/aiCheckBadMove'
import { aiHoldEffectIs } from '../ai/aiCalcDamage'
import type { BattleSession } from './session'
import { aiDamageDepsFor } from './session'

/** Whether the active foe (battler 1) at `hp` HP is at full HP and holds a
 * Focus Sash, so a KO test against `hp` is not guaranteed. Only Focus Sash:
 * Sturdy and Multiscale are out of scope. */
export function foeSashHolds(session: BattleSession, hp: number): boolean {
  const foe = session.state.battlers[1]
  if (!foe || foe.mon.hp <= 0 || hp !== foe.mon.hp || !atMaxHp(foe)) return false
  const deps = aiDamageDepsFor(session.data, session.state, session.inverseBattle)
  // aiHoldEffectIs compares holdEffectParam, which the real ITEM_FOCUS_SASH
  // leaves at 0 (aiCheckViability.test.ts:3078); also read the resolved hold
  // effect the sim's own Sash rule uses (turn.ts:2103).
  return (
    aiHoldEffectIs(foe, 'HOLD_EFFECT_FOCUS_SASH', deps) ||
    deps.grounding.holdEffectOf(1) === 'HOLD_EFFECT_FOCUS_SASH'
  )
}
