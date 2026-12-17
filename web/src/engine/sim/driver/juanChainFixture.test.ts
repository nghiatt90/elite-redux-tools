/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// pl1217ac: Gym 8 is two back-to-back tag battles with no heal between them
// (SootopolisCity_Gym_1F/scripts.pory:278, :288 under FLAG_SYS_DISABLE_AUTOHEAL):
// stage 1 TRAINER_JUAN_1 + TRAINER_WALLACE, stage 2 TRAINER_JUAN_5 +
// TRAINER_WALLACE_5. A fixture fight keyed by TRAINER_JUAN_1 plays both stages
// through the existing no-heal chain runner.
import { describe, expect, it } from 'vitest'

import { comparisonChainTrainers, juanChainTrainers } from './chains'
import { loadSimData } from './loadSimData'
import {
  buildFightSetup,
  gameSeed,
  playComparisonChainGame,
  playComparisonGame,
  type PolicyComparisonFight,
  type PolicyComparisonMember,
} from './policyComparison'
import { buildRunFixture } from './runFixture'
import { stubUnitSets } from './stubUnitSets'

const data = loadSimData()

const BASE_TEAM = [
  'SPECIES_MARILL',
  'SPECIES_SUDOWOODO',
  'SPECIES_POLITOED',
  'SPECIES_HOPPIP',
  'SPECIES_AIPOM',
  'SPECIES_SUNKERN',
] as const

function kyogreMember(moves: string[]): PolicyComparisonMember {
  return {
    species: 'SPECIES_KYOGRE_PRIMAL',
    ability: null,
    item: 'ITEM_CHOICE_SPECS',
    nature: 'NATURE_MODEST',
    evs: { hp: 252, spatk: 252, spdef: 4 },
    moves,
    role: 'attacker',
  }
}

function juanFight(): PolicyComparisonFight {
  const kyogre = kyogreMember([
    'MOVE_THUNDERBOLT',
    'MOVE_WATER_SPOUT',
    'MOVE_ICE_BEAM',
    'MOVE_ORIGIN_PULSE',
  ])
  return {
    trainer: 'TRAINER_JUAN_1',
    kind: 'attack',
    lead: 0,
    format: 'double',
    team: [kyogre, { ...kyogre }, { ...kyogre }, { ...kyogre }, { ...kyogre }, { ...kyogre }],
  }
}

describe('pl1217ac: Juan two-stage tag chain in the fixture path', () => {
  it('resolves the Juan chain trainer list from chains.ts', () => {
    expect(juanChainTrainers()).toEqual(['TRAINER_JUAN_1', 'TRAINER_JUAN_5'])
    expect(comparisonChainTrainers(data, 'TRAINER_JUAN_1')).toEqual([
      'TRAINER_JUAN_1',
      'TRAINER_JUAN_5',
    ])
    // Only the first stage id keys the chain.
    expect(comparisonChainTrainers(data, 'TRAINER_JUAN_5')).toBeUndefined()
    // A healFree trainerChains row still expands to its own members.
    expect(comparisonChainTrainers(data, 'TRAINER_GRUNT_SPACE_CENTER_5')).toEqual([
      'TRAINER_GRUNT_SPACE_CENTER_5',
      'TRAINER_GRUNT_SPACE_CENTER_6',
      'TRAINER_GRUNT_SPACE_CENTER_7',
    ])
  })

  it(
    'emits TRAINER_JUAN_1 with includeDoubles and keeps it skipped without',
    { timeout: 600_000 },
    () => {
      const skipped = buildRunFixture(data, BASE_TEAM, {
        fightIds: ['TRAINER_JUAN_1'],
        setBuilder: stubUnitSets,
      })
      expect(skipped.fixture.fights).toEqual([])
      expect(skipped.fightIds).toEqual([])
      expect(skipped.skipped).toEqual([{ fightId: 'TRAINER_JUAN_1', reason: 'format tag' }])

      const built = buildRunFixture(data, BASE_TEAM, {
        fightIds: ['TRAINER_JUAN_1'],
        includeDoubles: true,
        setBuilder: stubUnitSets,
      })
      expect(built.skipped).toEqual([])
      expect(built.fightIds).toEqual(['TRAINER_JUAN_1'])
      expect(built.fixture.fights).toHaveLength(1)
      const fight = built.fixture.fights[0]!
      expect(fight.trainer).toBe('TRAINER_JUAN_1')
      expect(fight.format).toBe('double')
      expect(fight.kind).toBe('attack')
      expect(fight.lead).toBe(0)
      expect(fight.team).toHaveLength(6)
      for (const member of fight.team) {
        expect(member.moves).toHaveLength(4)
        expect(member.moves.filter((move) => move !== null).length).toBeGreaterThan(0)
      }

      // The fixture row resolves to stage 1's tag battle, not a single fight.
      const setup = buildFightSetup(data, fight)
      expect(setup.fightSpec.format.opponents.map((opponent) => opponent.id)).toEqual([
        'TRAINER_JUAN_1',
        'TRAINER_WALLACE',
      ])
    },
  )

  it(
    'plays two stages and carries stage-1 final HP into stage 2 exactly',
    { timeout: 120_000 },
    () => {
      const setup = buildFightSetup(data, juanFight())
      // Game 2 seed = gameSeed(0, 2) = 2000; stage k uses seed + k, so stage 1
      // plays on 2001 and stage 2 on 2002. Cycle pl1217al: doubles AI now scores
      // every battler before any switch check (battle_main.c:3632-3642), which
      // shifts the seeded RNG draws; on this seed Kyogre Primal wins stage 1 in
      // 5 turns ending at [103, 0, 0, 49, 0, 285] and loses stage 2 in 3 turns.
      const seed = gameSeed(0, 2)
      const trainers = comparisonChainTrainers(data, 'TRAINER_JUAN_1')!
      const game = playComparisonChainGame(setup, 'role', seed, trainers)
      expect(game.stages.map((stage) => stage.trainer)).toEqual([
        'TRAINER_JUAN_1',
        'TRAINER_JUAN_5',
      ])
      const [first, second] = game.stages
      expect(first!.stage).toBe(1)
      expect(first!.record.outcome).toBe('WON')
      expect(second!.stage).toBe(2)
      expect(second!.record.outcome).toBe('LOST')
      expect(game.record.won).toBe(false)

      // Stage 1 final party: slots 1, 2 and 4 fainted, slot 0 at 103 HP, slot 3
      // at 49 HP, slot 5 untouched. carryParty keeps the live HP and zeroes
      // fainted slots.
      expect(first!.record.playerPartyHp).toEqual([103, 0, 0, 49, 0, 285])
      expect(first!.startParty.map((mon) => mon.maxHp)).toEqual([285, 285, 285, 285, 285, 285])
      // Exact carried HP entering stage 2 (the assertion the task asks for).
      expect(second!.startParty[0]!.hp).toBe(103)
      expect(second!.startParty.map((mon) => mon.hp)).toEqual([103, 0, 0, 49, 0, 285])
      // Negative: a fresh-heal party would enter stage 2 at full HP.
      expect(second!.startParty[0]!.hp).not.toBe(first!.startParty[0]!.maxHp)

      // The same through `playComparisonGame`: it routes TRAINER_JUAN_1 through
      // both stages (stage 1 at [103, 0, 0, 49, 0, 285], then stage 2 wipes the
      // party to [0, 0, 0, 0, 0, 0]).
      const record = playComparisonGame(setup, 'role', seed)
      expect(record.won).toBe(false)
      expect(record.turns).toBe(game.record.turns)
      expect(record.playerPartyHp).toEqual([0, 0, 0, 0, 0, 0])
    },
  )

  it(
    'stops at stage 1 (one stage) when stage 1 is lost',
    { timeout: 120_000 },
    () => {
      // Six Splash-only Sunkern cannot win stage 1, so stage 2 is never played.
      const sunkern: PolicyComparisonMember = {
        species: 'SPECIES_SUNKERN',
        ability: null,
        item: null,
        nature: 'NATURE_HARDY',
        evs: {},
        moves: ['MOVE_SPLASH', null, null, null],
        role: 'attacker',
      }
      const setup = buildFightSetup(data, {
        trainer: 'TRAINER_JUAN_1',
        kind: 'attack',
        lead: 0,
        format: 'double',
        team: [sunkern, { ...sunkern }, { ...sunkern }, { ...sunkern }, { ...sunkern }, { ...sunkern }],
      })
      const game = playComparisonChainGame(setup, 'role', gameSeed(0, 1), [
        'TRAINER_JUAN_1',
        'TRAINER_JUAN_5',
      ])
      expect(game.stages.map((stage) => stage.trainer)).toEqual(['TRAINER_JUAN_1'])
      expect(game.stages[0]!.record.outcome).toBe('LOST')
      expect(game.record.won).toBe(false)
      expect(game.record.outcome).toBe('LOST')
    },
  )
})
