// Foe-lead posture boosts for the set builder.
//
// Gym leaders' BATTLE_EVENT_POSTURE_* events add ER's five "extra stat levels"
// to the opponent lead (src/battle_events.c:188-191, 201-240; TS port
// `setExtraStatsLevel` in battleEvents.ts). `buildFoeWithOptionalMega` rebuilds
// battler 1 through `stateWithReserve`, which drops those levels, so put the
// live lead's levels back when the foe being scored is the lead itself.

import type { BattleState } from '../state'

const EXTRA_STAT_FIELDS = [
  'extraAttackLevel',
  'extraDefenseLevel',
  'extraSpAttackLevel',
  'extraSpDefenseLevel',
  'extraSpeedLevel',
] as const

/**
 * Returns `state` with the live foe lead's extra stat levels copied onto
 * battler 1 when `foeIndex` names the lead (`baseState.battlers[1]`), else
 * returns `state` itself. A lead with no levels (all five 0) also returns
 * `state`. Neither input is mutated.
 */
export function withFoeLeadBoosts(
  state: BattleState,
  baseState: BattleState,
  foeIndex: number,
): BattleState {
  const baseLead = baseState.battlers[1]
  const foeBattler = state.battlers[1]
  if (!baseLead || !foeBattler) return state
  if (foeIndex !== baseLead.partyIndex) return state
  const hasBoost = EXTRA_STAT_FIELDS.some((field) => baseLead.volatiles[field] !== 0)
  if (!hasBoost) return state
  const volatiles = { ...foeBattler.volatiles }
  for (const field of EXTRA_STAT_FIELDS) {
    volatiles[field] = baseLead.volatiles[field]
  }
  const battlers = state.battlers.slice()
  battlers[1] = { ...foeBattler, volatiles }
  return { ...state, battlers }
}
