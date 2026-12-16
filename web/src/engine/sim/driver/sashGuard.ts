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

function sashHoldsFor(session: BattleSession, battlerId: 0 | 1, hp: number): boolean {
  const battler = session.state.battlers[battlerId]
  if (!battler || battler.mon.hp <= 0 || hp !== battler.mon.hp || !atMaxHp(battler)) return false
  const deps = aiDamageDepsFor(session.data, session.state, session.inverseBattle)
  // aiHoldEffectIs compares holdEffectParam, which the real ITEM_FOCUS_SASH
  // leaves at 0 (aiCheckViability.test.ts:3078); also read the resolved hold
  // effect the sim's own Sash rule uses (turn.ts:2103).
  return (
    aiHoldEffectIs(battler, 'HOLD_EFFECT_FOCUS_SASH', deps) ||
    deps.grounding.holdEffectOf(battlerId) === 'HOLD_EFFECT_FOCUS_SASH'
  )
}

/** Whether the active foe (battler 1) at `hp` HP is at full HP and holds a
 * Focus Sash, so a KO test against `hp` is not guaranteed. Only Focus Sash:
 * Sturdy and Multiscale are out of scope. */
export function foeSashHolds(session: BattleSession, hp: number): boolean {
  return sashHoldsFor(session, 1, hp)
}

/** Whether our active mon (battler 0) is alive at full HP and holds a Focus
 * Sash, so a predicted hit that reaches its HP is not a KO threat. Only Focus
 * Sash: Sturdy and Multiscale are out of scope. */
export function ourSashHolds(session: BattleSession): boolean {
  const our = session.state.battlers[0]
  if (!our) return false
  return sashHoldsFor(session, 0, our.mon.hp)
}
