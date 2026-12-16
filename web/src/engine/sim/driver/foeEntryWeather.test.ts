/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import {
  WEATHER_RAIN_TEMPORARY,
  WEATHER_SANDSTORM_TEMPORARY,
  WEATHER_SUN_TEMPORARY,
} from '../constants'
import type { BattleState } from '../state'
import { WEATHER_SETTER_MAP } from '../switchInAbility'
import type { PlayerMonSpec } from './buildParty'
import { entryWeatherTempFlag } from './foeEntryWeather'
import { loadSimData } from './loadSimData'
import {
  EMPTY_MODIFIER,
  buildFoeWithOptionalMega,
  resolveFightContext,
  setupSpecFight,
  type TableModifier,
} from './setFightScoring'
import { EV_TEMPLATES } from './solver'

const data = loadSimData()

const SPEC: PlayerMonSpec = {
  species: 'SPECIES_SKIPLOOM',
  ability: 'ABILITY_CHLOROPHYLL',
  nature: 'NATURE_TIMID',
  evs: EV_TEMPLATES.spaSpe,
  item: 'ITEM_LIFE_ORB',
  moves: ['MOVE_SOLAR_BEAM', 'MOVE_ENERGY_BALL', 'MOVE_SLEEP_POWDER', 'MOVE_PROTECT'],
}

const { party, session } = setupSpecFight(
  data,
  resolveFightContext(data, 'TRAINER_ROXANNE_1'),
  SPEC,
  true,
)

const foeParty = session.state.sides[1].party
const hasWeatherSetter = (foe: (typeof foeParty)[number]): boolean =>
  [foe.abilities.ability, ...foe.abilities.innates].some(
    (id) => id !== null && WEATHER_SETTER_MAP[id] !== undefined,
  )
const setterIndex = foeParty.findIndex(hasWeatherSetter)
const noSetterIndex = foeParty.findIndex((foe) => !hasWeatherSetter(foe))

function withAbilitySlots(
  ability: string | null,
  innates: [string | null, string | null, string | null],
): BattleState {
  const battler = session.state.battlers[1]!
  const battlers = session.state.battlers.slice()
  battlers[1] = { ...battler, mon: { ...battler.mon, abilities: { ability, innates } } }
  return { ...session.state, battlers }
}

describe('pl1217w: set builder scores each foe with its own entry weather', () => {
  it('(a) the first Roxanne foe with a weather-setter ability is scored in its sand', () => {
    expect(setterIndex).toBeGreaterThanOrEqual(0)
    const foe = foeParty[setterIndex]!
    const state = buildFoeWithOptionalMega(
      data,
      session.state,
      party[0]!,
      foe,
      setterIndex,
      EMPTY_MODIFIER,
    )
    expect(state.field.weather & WEATHER_SANDSTORM_TEMPORARY).toBe(WEATHER_SANDSTORM_TEMPORARY)
    expect(state.field.weatherDuration).toBe(5)
  })

  it('(b) a table modifier weather still wins over the foe entry weather', () => {
    expect(setterIndex).toBeGreaterThanOrEqual(0)
    const foe = foeParty[setterIndex]!
    const modifier: TableModifier = {
      weatherBit: WEATHER_SUN_TEMPORARY,
      statBoosts: new Map(),
    }
    const state = buildFoeWithOptionalMega(
      data,
      session.state,
      party[0]!,
      foe,
      setterIndex,
      modifier,
    )
    expect(state.field.weather & WEATHER_SUN_TEMPORARY).toBe(WEATHER_SUN_TEMPORARY)
    expect(state.field.weather & WEATHER_SANDSTORM_TEMPORARY).toBe(0)
  })

  it('(c) a Roxanne foe with no weather setter keeps the base session weather', () => {
    expect(noSetterIndex).toBeGreaterThanOrEqual(0)
    const foe = foeParty[noSetterIndex]!
    const state = buildFoeWithOptionalMega(
      data,
      session.state,
      party[0]!,
      foe,
      noSetterIndex,
      EMPTY_MODIFIER,
    )
    expect(state.field.weather).toBe(session.state.field.weather)
  })

  it('(d) entryWeatherTempFlag reads slots in switch-in order and lets the ability slot win', () => {
    expect(
      entryWeatherTempFlag(withAbilitySlots('ABILITY_DROUGHT', [null, null, null]), 1),
    ).toBe(WEATHER_SUN_TEMPORARY)
    // innate Sand Stream runs first, chosen ability Drizzle runs last.
    expect(
      entryWeatherTempFlag(
        withAbilitySlots('ABILITY_DRIZZLE', ['ABILITY_SAND_STREAM', null, null]),
        1,
      ),
    ).toBe(WEATHER_RAIN_TEMPORARY)
    // Reverse order check: ability Sand Stream still beats innate Drought.
    expect(
      entryWeatherTempFlag(
        withAbilitySlots('ABILITY_SAND_STREAM', [null, null, 'ABILITY_DROUGHT']),
        1,
      ),
    ).toBe(WEATHER_SANDSTORM_TEMPORARY)
    // Negative case: no weather setter at all.
    expect(
      entryWeatherTempFlag(withAbilitySlots('ABILITY_CHLOROPHYLL', [null, null, null]), 1),
    ).toBeNull()
  })
})
