/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { BattleState } from '../state'
import type { PlayerMonSpec } from './buildParty'
import { monWithItemAtEntryHp } from './entryHazardHp'
import { loadSimData, type TrainerData, type TrainerMonData } from './loadSimData'
import type { PolicyComparisonFixture } from './policyComparison'
import { searchFixtureSets } from './searchFixtureSets'
import { buildUnitSets, type BuildUnitSetsOptions, type BuildUnitSetsResult } from './setBuilder'
import {
  EMPTY_MODIFIER,
  buildFoeWithOptionalMega,
  resolveFightContext,
  scoreFoeWithState,
  setupSpecFight,
  type FightContext,
} from './setFightScoring'
import { EV_TEMPLATES, ITEM_POOL } from './solver'

const FIXTURE_PATH = resolve(
  import.meta.dirname,
  '../../../../../docs/battle-sim/role-policy-test-fights.json',
)
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as PolicyComparisonFixture
const data = loadSimData()

const POLITOED_SPEC: PlayerMonSpec = {
  species: 'SPECIES_POLITOED',
  ability: 'ABILITY_STORM_DRAIN',
  nature: 'NATURE_MODEST',
  evs: EV_TEMPLATES.hpSpa,
  item: 'ITEM_LIFE_ORB',
  moves: ['MOVE_SURF'],
}

const SKIPLOOM_SPEC: PlayerMonSpec = {
  species: 'SPECIES_SKIPLOOM',
  ability: 'ABILITY_LEAF_GUARD',
  nature: 'NATURE_TIMID',
  evs: EV_TEMPLATES.spaSpe,
  item: 'ITEM_LIFE_ORB',
  moves: ['MOVE_ENERGY_BALL'],
}

const AIPOM_SPEC: PlayerMonSpec = {
  species: 'SPECIES_AIPOM',
  ability: 'ABILITY_SUPER_LUCK',
  nature: 'NATURE_ADAMANT',
  evs: EV_TEMPLATES.atkSpe,
  item: 'ITEM_LIFE_ORB',
  moves: ['MOVE_TACKLE'],
}

function withHazards(trainerId: string): FightContext {
  return { ...resolveFightContext(data, trainerId), playerEntersOnHazards: true }
}

describe('pl1222g: set builder charges bench mons the gym entry hazards', () => {
  it('Brawly Spikes cost a grounded Politoed one sixth of max HP; Flying Skiploom is untouched', () => {
    const fight = withHazards('TRAINER_BRAWLY_1')
    const politoed = setupSpecFight(data, fight, POLITOED_SPEC, true).party[0]!
    const skiploom = setupSpecFight(data, fight, SKIPLOOM_SPEC, true).party[0]!

    // Brawly lays two Spikes layers: (5 - 2) * 2 = 6, damage max(1, floor(maxHp / 6)).
    expect(politoed.maxHp).toBe(105)
    expect(politoed.hp).toBe(politoed.maxHp - Math.floor(politoed.maxHp / 6))
    expect(politoed.hp).toBe(88)
    // Negative: Flying-type without Gravity is not grounded, so Spikes miss it.
    expect(skiploom.hp).toBe(skiploom.maxHp)
  })

  it('Roxanne Stealth Rock costs a Rock-weak mon more HP than a neutral one', () => {
    const fight = withHazards('TRAINER_ROXANNE_1')
    const weak = setupSpecFight(data, fight, SKIPLOOM_SPEC, true).party[0]!
    const neutral = setupSpecFight(data, fight, AIPOM_SPEC, true).party[0]!

    const weakLoss = weak.maxHp - weak.hp
    const neutralLoss = neutral.maxHp - neutral.hp
    // Pinned chart: Rock x Grass = 1 and x Flying = 2, so Skiploom is 2x (maxHp / 4);
    // Aipom Normal is 1x (maxHp / 8).
    expect(weakLoss).toBe(Math.floor(weak.maxHp / 4))
    expect(neutralLoss).toBe(Math.floor(neutral.maxHp / 8))
    expect(weakLoss / weak.maxHp).toBeGreaterThan(neutralLoss / neutral.maxHp)
  })

  it('Focus Sash fails once Brawly Spikes have chipped the holder below full HP', () => {
    const mons = (list: TrainerMonData[]) => ({ ace: list, elite: list, hell: list })
    const foe = (moves: string[]): TrainerMonData => ({
      species: 'SPECIES_CACTURNE',
      item: 'ITEM_NONE',
      nature: 'NATURE_HARDY',
      ability: 'ABILITY_SAND_RUSH',
      evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
      moves,
      ironPill: false,
      hiddenPowerType: 'TYPE_NORMAL',
    })
    const trainer: TrainerData = {
      ...data.trainersById.get('TRAINER_BRAWLY_1')!,
      noSwitching: true,
      parties: mons([foe(['MOVE_TACKLE'])]),
    }
    const base = resolveFightContext(data, 'TRAINER_BRAWLY_1')
    const fightBase: FightContext = {
      ...base,
      trainer,
      fightSpec: { ...base.fightSpec, opponentTrainer: trainer, format: { opponents: [trainer] } },
    }
    const fullFight: FightContext = fightBase
    const hazardFight: FightContext = { ...fightBase, playerEntersOnHazards: true }
    const spec: PlayerMonSpec = {
      species: 'SPECIES_SNORLAX',
      level: 5,
      ability: 'ABILITY_OBLIVIOUS',
      nature: 'NATURE_HARDY',
      evs: {},
      item: 'ITEM_FOCUS_SASH',
      moves: ['MOVE_TACKLE'],
    }
    const patchMon = (state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void => {
      Object.assign(state.sides[side].party[partyIndex]!, patch)
      const active = state.battlers[side]
      if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
    }
    const foeOhkosUs = (fight: FightContext): boolean => {
      const { party, session } = setupSpecFight(data, fight, spec, true)
      const foeMon = session.state.sides[1].party[0]!
      patchMon(session.state, 1, 0, { rawStats: { ...foeMon.rawStats, atk: 500 } })
      const state = buildFoeWithOptionalMega(
        data,
        session.state,
        party[0]!,
        session.state.sides[1].party[0]!,
        0,
        EMPTY_MODIFIER,
      )
      return scoreFoeWithState(data, state, fight.fightSpec.inverseBattle, []).foeOhkosUs === true
    }

    const full = setupSpecFight(data, fullFight, spec, true)
    expect(full.party[0]!.hp).toBe(full.party[0]!.maxHp)
    // Full HP: the single-hit Tackle is a knockout but Focus Sash survives it.
    expect(foeOhkosUs(fullFight)).toBe(false)
    const chipped = setupSpecFight(data, hazardFight, spec, true)
    expect(chipped.party[0]!.hp).toBeLessThan(chipped.party[0]!.maxHp)
    // After Spikes chip: no longer full HP, so the Sash does not hold.
    expect(foeOhkosUs(hazardFight)).toBe(true)
  })

  it('scores Heavy-Duty Boots at full HP and other items at the hazard-reduced HP', () => {
    const fight = withHazards('TRAINER_BRAWLY_1')
    const { party } = setupSpecFight(data, fight, POLITOED_SPEC, true)
    const mon = party[0]!
    expect(mon.hp).toBeLessThan(mon.maxHp)
    expect(monWithItemAtEntryHp(data, mon, 'ITEM_HEAVY_DUTY_BOOTS').hp).toBe(mon.maxHp)
    expect(monWithItemAtEntryHp(data, mon, 'ITEM_LIFE_ORB').hp).toBe(mon.hp)
    expect(ITEM_POOL).toContain('ITEM_HEAVY_DUTY_BOOTS')
  })

  const onlyVariant = {
    ability: 'ABILITY_TOUGH_CLAWS',
    nature: 'NATURE_ADAMANT',
    evs: EV_TEMPLATES.atkSpe,
  }

  it('buildUnitSets with slotEntersOnHazards all false deep-equals the call without the option', () => {
    const plain = buildUnitSets(data, ['TRAINER_ROXANNE_1'], ['SPECIES_CHARIZARD'], 1, {
      maxUtility: 0,
      onlyVariant,
    })
    const allFalse = buildUnitSets(data, ['TRAINER_ROXANNE_1'], ['SPECIES_CHARIZARD'], 1, {
      maxUtility: 0,
      onlyVariant,
      slotEntersOnHazards: [false],
    })
    expect(allFalse).toEqual(plain)
  })

  it(
    'does not share a cached table between a lead slot and a bench slot of the same species',
    { timeout: 60_000 },
    () => {
      const trainers = ['TRAINER_ROXANNE_1']
      const species = ['SPECIES_CHARIZARD', 'SPECIES_CHARIZARD']
      const plain = buildUnitSets(data, trainers, ['SPECIES_CHARIZARD'], 1, {
        maxUtility: 0,
        onlyVariant,
      })
      const onlyHazard = buildUnitSets(data, trainers, ['SPECIES_CHARIZARD'], 1, {
        maxUtility: 0,
        onlyVariant,
        slotEntersOnHazards: [true],
      })
      const entersSecond = buildUnitSets(data, trainers, species, 1, {
        maxUtility: 0,
        onlyVariant,
        slotEntersOnHazards: [false, true],
      })
      const entersFirst = buildUnitSets(data, trainers, species, 1, {
        maxUtility: 0,
        onlyVariant,
        slotEntersOnHazards: [true, false],
      })
      expect(entersSecond.sets[0]).toEqual(plain.sets[0])
      expect(entersSecond.itemsPerFight[0]).toEqual(plain.itemsPerFight[0])
      expect(entersSecond.unitScores[0]).toEqual(plain.unitScores[0])
      expect(entersSecond.sets[1]).toEqual(onlyHazard.sets[0])
      expect(entersSecond.itemsPerFight[1]).toEqual(onlyHazard.itemsPerFight[0])
      expect(entersSecond.unitScores[1]).toEqual(onlyHazard.unitScores[0])
      expect(entersFirst.sets[0]).toEqual(onlyHazard.sets[0])
      expect(entersFirst.itemsPerFight[0]).toEqual(onlyHazard.itemsPerFight[0])
      expect(entersFirst.unitScores[0]).toEqual(onlyHazard.unitScores[0])
      expect(entersFirst.sets[1]).toEqual(plain.sets[0])
      expect(entersFirst.unitScores[1]).toEqual(plain.unitScores[0])
      expect(onlyHazard.unitScores[0]).not.toEqual(plain.unitScores[0])
    },
  )

  const recordingBuilder = (captured: { options?: BuildUnitSetsOptions }) =>
    (
      _data: typeof data,
      _trainerIds: readonly string[],
      speciesIds: readonly string[],
      _k = 3,
      options?: BuildUnitSetsOptions,
    ): BuildUnitSetsResult => {
      captured.options = options
      return {
        sets: speciesIds.map(() => []),
        itemsPerFight: speciesIds.map(() => []),
        unitScores: speciesIds.map(() => []),
      }
    }

  it(
    'searchFixtureSets flags every non-lead slot on Brawly and omits the option on Winona',
    { timeout: 60_000 },
    () => {
      const brawlyCapture: { options?: BuildUnitSetsOptions } = {}
      const brawlyFight = {
        ...structuredClone(fixture.fights[0]!),
        trainer: 'TRAINER_BRAWLY_1',
        lead: 2,
      }
      searchFixtureSets(
        data,
        { source: fixture.source, fights: [brawlyFight] },
        { games: 1, fights: [0], k: 1, items: 1, setBuilder: recordingBuilder(brawlyCapture) },
      )
      expect(brawlyCapture.options?.slotEntersOnHazards).toEqual([
        true,
        true,
        false,
        true,
        true,
        true,
      ])

      const winonaCapture: { options?: BuildUnitSetsOptions } = {}
      const winonaFight = {
        ...structuredClone(fixture.fights[0]!),
        trainer: 'TRAINER_WINONA_1',
        lead: 0,
      }
      searchFixtureSets(
        data,
        { source: fixture.source, fights: [winonaFight] },
        { games: 1, fights: [0], k: 1, items: 1, setBuilder: recordingBuilder(winonaCapture) },
      )
      expect(winonaCapture.options?.slotEntersOnHazards).toBeUndefined()
      expect('slotEntersOnHazards' in (winonaCapture.options ?? {})).toBe(false)
    },
  )
})
