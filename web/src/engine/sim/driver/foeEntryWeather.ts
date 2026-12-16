// The field weather a battler sets on entry, for the set builder's matchup tables.

import {
  ENUM_WEATHER_HAIL,
  ENUM_WEATHER_RAIN,
  ENUM_WEATHER_RAIN_PRIMAL,
  ENUM_WEATHER_SANDSTORM,
  ENUM_WEATHER_STRONG_WINDS,
  ENUM_WEATHER_SUN,
  ENUM_WEATHER_SUN_PRIMAL,
  WEATHER_HAIL_TEMPORARY,
  WEATHER_RAIN_PRIMAL,
  WEATHER_RAIN_TEMPORARY,
  WEATHER_SANDSTORM_TEMPORARY,
  WEATHER_STRONG_WINDS,
  WEATHER_SUN_PRIMAL,
  WEATHER_SUN_TEMPORARY,
} from '../constants'
import type { BattleState } from '../state'
import { WEATHER_SETTER_MAP } from '../switchInAbility'

// `tempFlag` column of WEATHER_FLAGS_INFO (switchInAbility.ts:345-386, from
// sWeatherFlagsInfo, battle_util.c:3710-3719).
const ENTRY_WEATHER_FLAGS: Readonly<Record<number, number>> = {
  [ENUM_WEATHER_RAIN]: WEATHER_RAIN_TEMPORARY,
  [ENUM_WEATHER_SUN]: WEATHER_SUN_TEMPORARY,
  [ENUM_WEATHER_SANDSTORM]: WEATHER_SANDSTORM_TEMPORARY,
  [ENUM_WEATHER_HAIL]: WEATHER_HAIL_TEMPORARY,
  [ENUM_WEATHER_RAIN_PRIMAL]: WEATHER_RAIN_PRIMAL,
  [ENUM_WEATHER_SUN_PRIMAL]: WEATHER_SUN_PRIMAL,
  [ENUM_WEATHER_STRONG_WINDS]: WEATHER_STRONG_WINDS,
}

/**
 * Field weather flag set by `battler`'s entry abilities, or null if none sets
 * weather. Slots run in the C's switch-in order (battle_util.c:9108, :9183):
 * innates[2], innates[1], innates[0], then `ability`; the last setter wins.
 */
export function entryWeatherTempFlag(state: BattleState, battler: number): number | null {
  const mon = state.battlers[battler]?.mon
  if (!mon) return null
  const slots = [
    mon.abilities.innates[2],
    mon.abilities.innates[1],
    mon.abilities.innates[0],
    mon.abilities.ability,
  ]
  let weatherEnum: number | null = null
  for (const abilityId of slots) {
    if (!abilityId) continue
    const mapped = WEATHER_SETTER_MAP[abilityId]
    if (mapped === undefined) continue
    weatherEnum = mapped
  }
  if (weatherEnum === null) return null
  return ENTRY_WEATHER_FLAGS[weatherEnum] ?? null
}
