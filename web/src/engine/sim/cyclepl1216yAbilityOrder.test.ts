/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { loadSimData } from './driver/loadSimData'
import {
  PARTNER_ONLY_ABILITIES,
  buildUnitSets,
  orderPartnerOnlyAbilitiesLast,
} from './driver/setBuilder'

const data = loadSimData()

describe('pl1216y: partner-only abilities go last in the tie order', () => {
  it('is exactly the listed partner-only abilities', () => {
    expect([...PARTNER_ONLY_ABILITIES].sort()).toEqual([
      'ABILITY_BATTERY',
      'ABILITY_COMMANDER',
      'ABILITY_COSTAR',
      'ABILITY_CURIOUS_MEDICINE',
      'ABILITY_FRIEND_GUARD',
      'ABILITY_MINUS',
      'ABILITY_PLUS',
      'ABILITY_POWER_SPOT',
      'ABILITY_RECEIVER',
      'ABILITY_SYMBIOSIS',
      'ABILITY_TELEPATHY',
    ])
  })

  it('the reorder helper is stable and keeps every ability', () => {
    expect(
      orderPartnerOnlyAbilitiesLast([
        'ABILITY_FRIEND_GUARD',
        'ABILITY_WIND_RIDER',
        'ABILITY_CLOUD_NINE',
      ]),
    ).toEqual(['ABILITY_WIND_RIDER', 'ABILITY_CLOUD_NINE', 'ABILITY_FRIEND_GUARD'])
    expect(
      orderPartnerOnlyAbilitiesLast([
        'ABILITY_PLUS',
        'ABILITY_A',
        'ABILITY_MINUS',
        'ABILITY_B',
        'ABILITY_COMMANDER',
      ]),
    ).toEqual(['ABILITY_A', 'ABILITY_B', 'ABILITY_PLUS', 'ABILITY_MINUS', 'ABILITY_COMMANDER'])
  })

  it('Jumpluff gets a singles ability when every ability ties on the damage table', { timeout: 120_000 }, () => {
    const result = buildUnitSets(data, ['TRAINER_ROXANNE_1'], ['SPECIES_JUMPLUFF'], 1, { maxUtility: 1 })
    const set = result.sets[0]![0]!
    expect(set.ability).not.toBe('ABILITY_FRIEND_GUARD')
    const species = data.speciesById.get('SPECIES_JUMPLUFF')!
    expect(species.abilities).toContain(set.ability)
  })

  it('Ambipom, with no partner-only ability, keeps its ability list and a set ability from that list', { timeout: 120_000 }, () => {
    const species = data.speciesById.get('SPECIES_AMBIPOM')!
    const rawAbilities = ((species.abilities ?? []) as (string | null)[]).filter(
      (a): a is string => Boolean(a),
    )
    expect(orderPartnerOnlyAbilitiesLast(rawAbilities)).toEqual(rawAbilities)

    const result = buildUnitSets(data, ['TRAINER_ROXANNE_1'], ['SPECIES_AMBIPOM'], 1, { maxUtility: 1 })
    const ability = result.sets[0]![0]!.ability
    expect(rawAbilities).toContain(ability)
  })
})
