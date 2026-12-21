/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { STATUS1_BURN, STATUS1_FROSTBITE, STATUS1_NONE } from '../constants'
import type { PlayerMonSpec } from './buildParty'
import { loadSimData } from './loadSimData'
import type { PolicyComparisonFixture } from './policyComparison'
import { searchFixtureSets } from './searchFixtureSets'
import { buildUnitSets, type BuildUnitSetsOptions, type BuildUnitSetsResult } from './setBuilder'
import {
  EMPTY_MODIFIER,
  buildFoeWithOptionalMega,
  resolveFightContext,
  scoreFoeWithState,
  setupSpecFight,
  type FoeMatchupEntry,
} from './setFightScoring'
import { EV_TEMPLATES } from './solver'

const FIXTURE_PATH = resolve(
  import.meta.dirname,
  '../../../../../docs/battle-sim/role-policy-test-fights.json',
)
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as PolicyComparisonFixture
const data = loadSimData()

const PHYSICAL_SPEC: PlayerMonSpec = {
  species: 'SPECIES_AZUMARILL',
  ability: 'ABILITY_RAIN_DISH',
  nature: 'NATURE_ADAMANT',
  evs: EV_TEMPLATES.atkSpe,
  item: 'ITEM_LIFE_ORB',
  moves: ['MOVE_LIQUIDATION', 'MOVE_SURF'],
}

function foeTable(
  species: string,
  status1: number | undefined,
  moves: string[],
): FoeMatchupEntry[] {
  const spec: PlayerMonSpec = {
    ...PHYSICAL_SPEC,
    species,
    moves,
  }
  const base = resolveFightContext(data, 'TRAINER_ROXANNE_1')
  const fight = status1 === undefined ? base : { ...base, playerStatus1: status1 }
  const { party, session } = setupSpecFight(data, fight, spec, true)
  const foeParty = session.state.sides[1].party
  const entries: FoeMatchupEntry[] = []
  for (let j = 0; j < foeParty.length; j++) {
    const state = buildFoeWithOptionalMega(
      data,
      session.state,
      party[0]!,
      foeParty[j]!,
      j,
      EMPTY_MODIFIER,
    )
    entries.push(scoreFoeWithState(data, state, fight.fightSpec.inverseBattle, moves))
  }
  return entries
}

describe('pl1222e: set builder knows the status a mon starts with', () => {
  it('burn lowers a physical move table against a gym leader; frostbite lowers a special move table', () => {
    const physical = 'MOVE_LIQUIDATION'
    const special = 'MOVE_SURF'
    const healthy = foeTable(PHYSICAL_SPEC.species, STATUS1_NONE, [physical, special])
    const burned = foeTable(PHYSICAL_SPEC.species, STATUS1_BURN, [physical, special])
    const frostbitten = foeTable(PHYSICAL_SPEC.species, STATUS1_FROSTBITE, [physical, special])

    // Roxanne's lead Anorith takes both Water moves; a status changes its damage.
    expect(healthy[0]!.moves[physical]!.minPct).toBeGreaterThan(0)
    expect(burned[0]!.moves[physical]!.minPct).toBeLessThan(healthy[0]!.moves[physical]!.minPct)
    expect(burned[0]!.moves[physical]!.maxPct).toBeLessThan(healthy[0]!.moves[physical]!.maxPct)

    expect(healthy[0]!.moves[special]!.minPct).toBeGreaterThan(0)
    expect(frostbitten[0]!.moves[special]!.minPct).toBeLessThan(healthy[0]!.moves[special]!.minPct)
    expect(frostbitten[0]!.moves[special]!.maxPct).toBeLessThan(healthy[0]!.moves[special]!.maxPct)

    // Negative: burn does not lower a special move, and frostbite does not lower a physical move.
    expect(burned[0]!.moves[special]!.minPct).toBeCloseTo(healthy[0]!.moves[special]!.minPct, 9)
    expect(frostbitten[0]!.moves[physical]!.minPct).toBeCloseTo(
      healthy[0]!.moves[physical]!.minPct,
      9,
    )
  })

  it('absent playerStatus1 and STATUS1_NONE produce the same table', () => {
    const absent = foeTable(PHYSICAL_SPEC.species, undefined, ['MOVE_LIQUIDATION', 'MOVE_SURF'])
    const none = foeTable(PHYSICAL_SPEC.species, STATUS1_NONE, ['MOVE_LIQUIDATION', 'MOVE_SURF'])
    expect(none).toEqual(absent)
  })

  const onlyVariant = {
    ability: 'ABILITY_SUPER_LUCK',
    nature: 'NATURE_ADAMANT',
    evs: EV_TEMPLATES.atkSpe,
  }

  it('buildUnitSets with slotStatus1 all zero deep-equals the call without the option', () => {
    const plain = buildUnitSets(data, ['TRAINER_ROXANNE_1'], ['SPECIES_AIPOM'], 1, {
      maxUtility: 0,
      onlyVariant,
    })
    const allZero = buildUnitSets(data, ['TRAINER_ROXANNE_1'], ['SPECIES_AIPOM'], 1, {
      maxUtility: 0,
      onlyVariant,
      slotStatus1: [STATUS1_NONE],
    })
    expect(allZero).toEqual(plain)
  })

  it('keeps per-slot statuses from leaking when the same species appears twice', () => {
    const trainers = ['TRAINER_ROXANNE_1']
    const species = ['SPECIES_AIPOM', 'SPECIES_AIPOM']
    const healthy = buildUnitSets(data, trainers, species, 1, {
      maxUtility: 0,
      onlyVariant,
      slotStatus1: [STATUS1_NONE, STATUS1_NONE],
    })
    const burnedFirst = buildUnitSets(data, trainers, species, 1, {
      maxUtility: 0,
      onlyVariant,
      slotStatus1: [STATUS1_BURN, STATUS1_NONE],
    })
    const burnedSecond = buildUnitSets(data, trainers, species, 1, {
      maxUtility: 0,
      onlyVariant,
      slotStatus1: [STATUS1_NONE, STATUS1_BURN],
    })
    // The unstatused slot matches the all-healthy build even when the other slot is burned.
    expect(burnedFirst.sets[1]).toEqual(healthy.sets[1])
    expect(burnedFirst.itemsPerFight[1]).toEqual(healthy.itemsPerFight[1])
    expect(burnedFirst.unitScores[1]).toEqual(healthy.unitScores[1])
    expect(burnedSecond.sets[0]).toEqual(healthy.sets[0])
    expect(burnedSecond.itemsPerFight[0]).toEqual(healthy.itemsPerFight[0])
    expect(burnedSecond.unitScores[0]).toEqual(healthy.unitScores[0])
    // The burned slot matches a single-slot call with the same status.
    const onlyBurned = buildUnitSets(data, trainers, ['SPECIES_AIPOM'], 1, {
      maxUtility: 0,
      onlyVariant,
      slotStatus1: [STATUS1_BURN],
    })
    expect(burnedFirst.sets[0]).toEqual(onlyBurned.sets[0])
    expect(burnedFirst.unitScores[0]).toEqual(onlyBurned.unitScores[0])
    // Positive: the burn reached the slot's table, so its score differs from healthy.
    expect(onlyBurned.unitScores[0]).not.toEqual(healthy.unitScores[0])
  })

  it(
    'searchFixtureSets passes Winona lead 0 frostbite for slots 2-5 and none for slots 0-1',
    { timeout: 60_000 },
    () => {
      let captured: BuildUnitSetsOptions | undefined
      const recordingBuilder: typeof buildUnitSets = (
        _data,
        _trainerIds,
        speciesIds,
        _k = 3,
        options,
      ): BuildUnitSetsResult => {
        captured = options
        const sets: PlayerMonSpec[][] = speciesIds.map(() => [])
        const itemsPerFight: string[][][] = speciesIds.map(() => [])
        const unitScores: number[][] = speciesIds.map(() => [])
        return { sets, itemsPerFight, unitScores }
      }
      const fight = {
        ...structuredClone(fixture.fights[0]!),
        trainer: 'TRAINER_WINONA_1',
        lead: 0,
      }
      searchFixtureSets(
        data,
        { source: fixture.source, fights: [fight] },
        { games: 1, fights: [0], k: 1, items: 1, setBuilder: recordingBuilder },
      )
      expect(captured?.slotStatus1).toEqual([
        STATUS1_NONE,
        STATUS1_NONE,
        STATUS1_FROSTBITE,
        STATUS1_FROSTBITE,
        STATUS1_FROSTBITE,
        STATUS1_FROSTBITE,
      ])
    },
  )
})
