// Foe-lead posture boosts for the set builder.
//
// Gym leaders' BATTLE_EVENT_POSTURE_* events add ER's five "extra stat levels"
// to the opponent lead (src/battle_events.c:188-191, 201-240; TS port
// `setExtraStatsLevel` in battleEvents.ts). `buildFoeWithOptionalMega` rebuilds
// battler 1 through `stateWithReserve`, which drops those levels, so put the
// live lead's levels back when the foe being scored is the lead itself.

import {
  DEFAULT_STAT_STAGE,
  MAX_STAT_STAGE,
  STAT_ACC,
  STAT_ATK,
  STAT_DEF,
  STAT_SPATK,
  STAT_SPDEF,
  STAT_SPEED,
} from '../constants'
import type { BattleEventEntry, BattleState } from '../state'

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

const STEADY_STAT_BY_EVENT: Readonly<Record<string, number>> = {
  BATTLE_EVENT_STEADY_OFFENSE: STAT_ATK,
  BATTLE_EVENT_STEADY_DEFENSE: STAT_DEF,
  BATTLE_EVENT_STEADY_SPECIAL: STAT_SPATK,
  BATTLE_EVENT_STEADY_SPDEF: STAT_SPDEF,
  BATTLE_EVENT_STEADY_SPEED: STAT_SPEED,
  BATTLE_EVENT_STEADY_ACCURACY: STAT_ACC,
}

/**
 * Returns `state` with battler 1's stage raised by one for every
 * `BATTLE_EVENT_STEADY_*` event in `battleEvents`, capped at `MAX_STAT_STAGE`
 * (`src/battle_events.c:116-124, 379-400`; `applySteadyStatChange` in
 * battleEvents.ts). STEADY_CRIT and every non-STEADY event are ignored.
 * Returns `state` itself when nothing changes. Neither input is mutated.
 *
 * The table has no turn axis, so one stage is a deliberate approximation:
 * the state on a foe's second turn, the first turn STEADY applies (the
 * switch-in turn is blocked by `isBattleEventForbiddenOnSwitchIn`).
 */
export function withSteadyStages(
  state: BattleState,
  battleEvents: readonly BattleEventEntry[],
): BattleState {
  const foeBattler = state.battlers[1]
  if (!foeBattler) return state
  const statStages = foeBattler.mon.statStages.slice()
  let changed = false
  for (const event of battleEvents) {
    const statId = STEADY_STAT_BY_EVENT[event.id]
    if (statId === undefined) continue
    const current = statStages[statId] ?? DEFAULT_STAT_STAGE
    if (current >= MAX_STAT_STAGE) continue
    statStages[statId] = current + 1
    changed = true
  }
  if (!changed) return state
  const battlers = state.battlers.slice()
  battlers[1] = { ...foeBattler, mon: { ...foeBattler.mon, statStages } }
  return { ...state, battlers }
}
