/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { WEATHER_SUN_TEMPORARY } from './constants'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData } from './driver/loadSimData'
import { buildUnitSets, moveRateFactor, specFightSession } from './driver/setBuilder'
import { EV_TEMPLATES } from './driver/solver'

const data = loadSimData()

const SPEC: PlayerMonSpec = {
  species: 'SPECIES_AIPOM',
  ability: 'ABILITY_SUPER_LUCK',
  nature: 'NATURE_ADAMANT',
  evs: EV_TEMPLATES.atkSpe,
  item: null,
  moves: [null, null, null, null],
}

const baseState = specFightSession(data, 'TRAINER_ROXANNE_1', SPEC, { skipBattleStartPass: true }).state

function withItem(itemId: string | null) {
  const battlers = baseState.battlers.slice()
  const b0 = battlers[0]!
  battlers[0] = { ...b0, mon: { ...b0.mon, itemId } }
  return { ...baseState, battlers }
}

function withAbility(ability: string) {
  const battlers = baseState.battlers.slice()
  const b0 = battlers[0]!
  battlers[0] = { ...b0, mon: { ...b0.mon, abilities: { ability, innates: [null, null, null] } } }
  return { ...baseState, battlers }
}

describe('pl1216v: move drawbacks in the set builder', () => {
  it('(a) moveRateFactor weighs Focus Punch, Snore, two-turn, Solar Beam and recharge in context', () => {
    expect(moveRateFactor(data, baseState, 'MOVE_FOCUS_PUNCH')).toBe(0.25)
    expect(moveRateFactor(data, baseState, 'MOVE_SNORE')).toBe(0)
    expect(moveRateFactor(data, baseState, 'MOVE_DREAM_EATER')).toBe(0)
    expect(moveRateFactor(data, baseState, 'MOVE_DIVE')).toBe(0.5)
    expect(moveRateFactor(data, baseState, 'MOVE_SKY_ATTACK')).toBe(0.5)
    expect(moveRateFactor(data, baseState, 'MOVE_HYPER_BEAM')).toBe(0.5)
    expect(moveRateFactor(data, baseState, 'MOVE_GIGA_IMPACT')).toBe(0.5)
    expect(moveRateFactor(data, baseState, 'MOVE_SOLAR_BEAM')).toBe(0.5)
    expect(moveRateFactor(data, baseState, 'MOVE_SEED_BOMB')).toBe(1)

    const sunny = {
      ...baseState,
      field: { ...baseState.field, weather: WEATHER_SUN_TEMPORARY, weatherDuration: 5 },
    }
    expect(moveRateFactor(data, sunny, 'MOVE_SOLAR_BEAM')).toBe(1)
    expect(moveRateFactor(data, sunny, 'MOVE_SOLAR_BLADE')).toBe(1)

    // Contextual skips: Power Herb / Accelerate / Chloroplast charge skips and extra-attack recharge skip.
    expect(moveRateFactor(data, withItem('ITEM_POWER_HERB'), 'MOVE_DIVE')).toBe(1)
    expect(moveRateFactor(data, withAbility('ABILITY_ACCELERATE'), 'MOVE_DIVE')).toBe(1)
    expect(moveRateFactor(data, withAbility('ABILITY_CHLOROPLAST'), 'MOVE_SOLAR_BEAM')).toBe(1)
    expect(moveRateFactor(data, { ...baseState, processingExtraAttacks: true }, 'MOVE_HYPER_BEAM')).toBe(1)
  })

  it('(b) Roxanne sets drop Snore and Sudowoodo drops Focus Punch', { timeout: 120_000 }, () => {
    const result = buildUnitSets(data, ['TRAINER_ROXANNE_1'], ['SPECIES_AIPOM', 'SPECIES_SUDOWOODO'], 1)
    for (const sets of result.sets) {
      expect(sets.length).toBeGreaterThan(0)
      for (const set of sets) {
        expect(set.moves).not.toContain('MOVE_SNORE')
      }
    }
    const [aipomSets, sudowoodoSets] = result.sets
    expect(aipomSets).toHaveLength(1)
    expect(sudowoodoSets).toHaveLength(1)
    expect(sudowoodoSets![0]!.moves).not.toContain('MOVE_FOCUS_PUNCH')
  })
})
