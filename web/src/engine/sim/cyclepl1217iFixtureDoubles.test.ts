/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle pl1217i: fixture scoring plays forced-double fights with the joint-expectimax stand-in.
// `playSingleComparisonGame` builds a `doublePolicy` (joint expectimax + first-turn max-HP
// hook) when the fight's format is 'double' and hands it to `playPolicyBattle` for both
// policy kinds; singles pass no `doublePolicy` key.

import { describe, expect, it } from 'vitest'

import { loadSimData } from './driver/loadSimData'
import {
  buildFightSetup,
  playComparisonGame,
  playSetupBattle,
  type PolicyComparisonFight,
} from './driver/policyComparison'
import { evalFixture, playRoleFixtureGame } from './driver/evalFixture'
import { withFirstTurnHook } from './driver/doublesPolicy'
import { isDoubleFight } from './driver/solver'
import type { BattleSession } from './driver/session'

const data = loadSimData()

const PLAYER_4_MONS = [
  { species: 'SPECIES_SWAMPERT', ability: 'ABILITY_SWIFT_SWIM', moves: ['MOVE_WATERFALL', 'MOVE_EARTHQUAKE', 'MOVE_ICE_BEAM', 'MOVE_PROTECT'] },
  { species: 'SPECIES_TYRANITAR', ability: 'ABILITY_PREDATOR', moves: ['MOVE_ROCK_SLIDE', 'MOVE_CRUNCH', 'MOVE_EARTHQUAKE', 'MOVE_PROTECT'] },
  { species: 'SPECIES_METAGROSS', ability: 'ABILITY_TOUGH_CLAWS', moves: ['MOVE_METEOR_MASH', 'MOVE_BULLET_PUNCH', 'MOVE_PSYCHIC', 'MOVE_PROTECT'] },
  { species: 'SPECIES_SALAMENCE', ability: 'ABILITY_ANGER_POINT', moves: ['MOVE_DRAGON_CLAW', 'MOVE_FLY', 'MOVE_FLAMETHROWER', 'MOVE_PROTECT'] },
]

const fight: PolicyComparisonFight = {
  trainer: 'TRAINER_TATE_AND_LIZA_1',
  kind: 'gym',
  lead: 0,
  format: 'double',
  team: PLAYER_4_MONS.map((mon) => ({
    species: mon.species,
    ability: mon.ability,
    item: null,
    nature: 'NATURE_HARDY',
    evs: {},
    moves: mon.moves,
    role: 'attacker',
  })),
}

describe('cycle pl1217i: fixture scoring plays forced-double fights', { timeout: 120_000 }, () => {
  it('buildFightSetup resolves the fight as a double battle', () => {
    const setup = buildFightSetup(data, fight)
    expect(isDoubleFight(setup.fightSpec.format)).toBe(true)
  })

  it('playRoleFixtureGame plays a double fight through the stand-in', () => {
    const setup = buildFightSetup(data, fight)
    const record = playRoleFixtureGame(setup, 7, { maxTurns: 5 })
    expect(record.turns).toBeGreaterThanOrEqual(1)
    expect(record.turns).toBeLessThanOrEqual(5)
    expect(record.opponentPartyMaxHp.filter((h) => h > 0).length).toBeGreaterThanOrEqual(2)
  })

  it('playComparisonGame runs the expectimax branch on a double fight', () => {
    const setup = buildFightSetup(data, fight)
    expect(() => playComparisonGame(setup, 'expectimax', 7, { maxTurns: 3 })).not.toThrow()
  })

  it('evalFixture scores the double fight without an error', () => {
    const score = evalFixture(data, { source: 't', fights: [fight] }, { games: 1, maxTurns: 5 })
    const row = score.fights[0]!
    expect(row.error).toBeUndefined()
    expect(row.games).toBe(1)
  })

  it('negative: without a doublePolicy the double battle still throws', () => {
    const setup = buildFightSetup(data, fight)
    expect(() => playSetupBattle(setup, 7, { policy: () => null, maxTurns: 1 })).toThrow(
      /doubles are not supported/,
    )
  })

  it('negative: withFirstTurnHook runs its hook only on turn 1', () => {
    const calls: number[] = []
    const wrapped = withFirstTurnHook(
      () => ({ 0: null, 2: null }),
      () => calls.push(1),
    )
    const session = {} as unknown as BattleSession
    wrapped(session, 1, [])
    wrapped(session, 2, [])
    expect(calls).toEqual([1])
  })
})
