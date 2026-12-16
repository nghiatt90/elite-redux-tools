/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// pl1216ab: a fixture fight whose trainer id is the first member of a healFree
// chain in encounters.json is played as the whole chain. Space Center 2F's
// three Magma grunts are one script with no heal between them
// (MossdeepCity_SpaceCenter_2F/scripts.pory:69-87; encounters.json trainerChains
// row `MossdeepCity_SpaceCenter_2F_EventScript_BattleThreeMagmaGrunts`,
// healFree: true, trainers _5, _6, _7).
import { describe, expect, it } from 'vitest'

import type { PlayerMonSpec } from './buildParty'
import { healFreeChainStartingWith } from './chains'
import { evalFixture } from './evalFixture'
import { GENERIC_PLAYER_SPECS } from './genericTeam'
import { loadSimData } from './loadSimData'
import {
  buildFightSetup,
  playComparisonChainGame,
  type PolicyComparisonFight,
  type PolicyComparisonFixture,
  type PolicyComparisonMember,
} from './policyComparison'

const data = loadSimData()

const SPACE_CENTER_5 = 'TRAINER_GRUNT_SPACE_CENTER_5'
const SPACE_CENTER_6 = 'TRAINER_GRUNT_SPACE_CENTER_6'
const SPACE_CENTER_7 = 'TRAINER_GRUNT_SPACE_CENTER_7'

function padMoves(moves: readonly (string | null)[] | undefined): (string | null)[] {
  return [moves?.[0] ?? null, moves?.[1] ?? null, moves?.[2] ?? null, moves?.[3] ?? null]
}

function memberFromSpec(spec: PlayerMonSpec): PolicyComparisonMember {
  return {
    species: spec.species,
    ability: spec.ability ?? null,
    item: spec.item ?? null,
    nature: spec.nature ?? 'NATURE_HARDY',
    evs: spec.evs ?? {},
    moves: padMoves(spec.moves),
    role: 'attacker',
  }
}

function spaceCenterFight(): PolicyComparisonFight {
  return {
    trainer: SPACE_CENTER_5,
    kind: 'attack',
    lead: 0,
    team: GENERIC_PLAYER_SPECS.map(memberFromSpec),
  }
}

function fixtureWith(fight: PolicyComparisonFight): PolicyComparisonFixture {
  return { source: 'pl1216ab chain test', fights: [fight] }
}

describe('pl1216ab: Space Center 2F chain scored as one fight', () => {
  it('only the first member of a healFree chain expands; other fights stay single', () => {
    const chain = healFreeChainStartingWith(data.trainerChains, SPACE_CENTER_5)
    expect(chain?.trainers).toEqual([SPACE_CENTER_5, SPACE_CENTER_6, SPACE_CENTER_7])
    // Not the first member: a fixture keyed by _6 is not expanded.
    expect(healFreeChainStartingWith(data.trainerChains, SPACE_CENTER_6)).toBeUndefined()
    // healFree: false (Victory Road Wally) is not a chain.
    expect(healFreeChainStartingWith(data.trainerChains, 'TRAINER_WALLY_VR_1')).toBeUndefined()
  })

  it(
    'battle 2 starts with battle 1 carried HP exactly, and a battle-2 loss loses the whole fight',
    { timeout: 120_000 },
    () => {
      const setup = buildFightSetup(data, spaceCenterFight())
      // Game 1 seed = gameSeed(0, 1) = 1000; chain stage k uses seed + k (chains-plan
      // decision 4: seedOffset + g*1000 + k), so stages use 1001, 1002, 1003.
      const game = playComparisonChainGame(
        setup,
        'role',
        1000,
        [SPACE_CENTER_5, SPACE_CENTER_6, SPACE_CENTER_7],
      )
      // Stage 1 is won with damage: the lead (Swampert, slot 0) faints, Garchomp
      // (slot 1) survives at 104/253 and Tyranitar (slot 4) at 96/285; Blissey
      // (slot 5) is untouched at 502/502. carryParty keeps HP, keeps fainted slots
      // at 0 and carries status1 (battle_controller_player.c:3821,3823;
      // pokemon.c:1027-1043); PP and items are restored at battle end
      // (pokemon.c:1013-1019, battle_util.c:8478-8498).
      expect(game.stages.map((stage) => stage.trainer)).toEqual([SPACE_CENTER_5, SPACE_CENTER_6])
      const [first, second] = game.stages
      expect(first!.record.outcome).toBe('WON')
      expect(first!.startParty.map((mon) => mon.hp)).toEqual([285, 253, 243, 193, 285, 502])
      // Exact carried HP entering battle 2 (the assertion the task asks for).
      expect(second!.startParty.map((mon) => mon.hp)).toEqual([0, 104, 0, 0, 96, 502])
      expect(second!.startParty[1]!.hp).toBe(104)
      expect(second!.startParty[1]!.hp).toBeLessThan(first!.startParty[1]!.maxHp)
      // Negative: a fresh-heal party would enter battle 2 at full HP.
      expect(second!.startParty[1]!.hp).not.toBe(first!.startParty[1]!.hp)

      // Battle 2 is lost, so the whole chain is a loss even though battle 1 was won;
      // battle 3 is never played.
      expect(second!.record.outcome).toBe('LOST')
      expect(game.record.won).toBe(false)
      expect(game.record.outcome).toBe('LOST')

      // The same through the fixture evaluator: 0 wins / 1 clean game.
      const score = evalFixture(data, fixtureWith(spaceCenterFight()), { games: 1 })
      const row = score.fights[0]!
      expect(row.error).toBeUndefined()
      expect(row.trainer).toBe(SPACE_CENTER_5)
      expect(row.clean).toBe(1)
      expect(row.wins).toBe(0)
      expect(row.win_rate).toBe(0)
    },
  )
})
