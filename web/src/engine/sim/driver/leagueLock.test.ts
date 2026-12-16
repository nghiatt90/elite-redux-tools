/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'
import {
  LEAGUE_TRAINERS,
  applyLeagueMoveLock,
  leagueMoveLockViolations,
} from './leagueLock'
import { loadSimData } from './loadSimData'
import type { PolicyComparisonFixture, PolicyComparisonMember } from './policyComparison'

const data = loadSimData()

function makeKingdra(
  moves: (string | null)[],
  item: string | null = 'ITEM_SHELL_BELL',
): PolicyComparisonMember {
  return {
    species: 'SPECIES_KINGDRA_MEGA',
    ability: 'ABILITY_SWIFT_SWIM',
    item,
    nature: 'NATURE_MODEST',
    evs: { hp: 4, spatk: 252, spe: 252 },
    moves,
    role: 'attacker',
  }
}

describe('leagueMoveLockViolations', () => {
  it('reports a species with different moves in Sidney and Steven', () => {
    const fixture: PolicyComparisonFixture = {
      source: 'test',
      fights: [
        {
          trainer: 'TRAINER_SIDNEY',
          kind: 'attack',
          lead: 0,
          team: [
            makeKingdra([
              'MOVE_SNIPE_SHOT',
              'MOVE_DRAGON_PULSE',
              'MOVE_SLUDGE_BOMB',
              'MOVE_RAIN_DANCE',
            ]),
          ],
        },
        {
          trainer: 'TRAINER_STEVEN',
          kind: 'attack',
          lead: 0,
          team: [
            makeKingdra([
              'MOVE_SNIPE_SHOT',
              'MOVE_DRAGON_PULSE',
              'MOVE_SLUDGE_BOMB',
              'MOVE_ICE_BEAM',
            ]),
          ],
        },
      ],
    }

    const violations = leagueMoveLockViolations(fixture)
    expect(violations).toHaveLength(1)
    expect(violations[0]!.species).toBe('SPECIES_KINGDRA_MEGA')
    expect(violations[0]!.trainers).toEqual(['TRAINER_SIDNEY', 'TRAINER_STEVEN'])
    expect(violations[0]!.movesets).toHaveLength(2)
  })

  it('ignores move order differences', () => {
    const fixture: PolicyComparisonFixture = {
      source: 'test',
      fights: [
        {
          trainer: 'TRAINER_SIDNEY',
          kind: 'attack',
          lead: 0,
          team: [
            makeKingdra([
              'MOVE_SNIPE_SHOT',
              'MOVE_DRAGON_PULSE',
              'MOVE_SLUDGE_BOMB',
              'MOVE_RAIN_DANCE',
            ]),
          ],
        },
        {
          trainer: 'TRAINER_STEVEN',
          kind: 'attack',
          lead: 0,
          team: [
            makeKingdra([
              'MOVE_RAIN_DANCE',
              'MOVE_SLUDGE_BOMB',
              'MOVE_DRAGON_PULSE',
              'MOVE_SNIPE_SHOT',
            ]),
          ],
        },
      ],
    }

    expect(leagueMoveLockViolations(fixture)).toEqual([])
  })

  it('ignores non-league fights and returns empty when there are no league fights', () => {
    const nonLeagueOnly: PolicyComparisonFixture = {
      source: 'test',
      fights: [
        {
          trainer: 'TRAINER_ROXANNE_1',
          kind: 'attack',
          lead: 0,
          team: [
            makeKingdra([
              'MOVE_SNIPE_SHOT',
              'MOVE_DRAGON_PULSE',
              'MOVE_SLUDGE_BOMB',
              'MOVE_RAIN_DANCE',
            ]),
          ],
        },
        {
          trainer: 'TRAINER_BRAWLY_1',
          kind: 'attack',
          lead: 0,
          team: [
            makeKingdra([
              'MOVE_SNIPE_SHOT',
              'MOVE_DRAGON_PULSE',
              'MOVE_SLUDGE_BOMB',
              'MOVE_ICE_BEAM',
            ]),
          ],
        },
      ],
    }
    expect(leagueMoveLockViolations(nonLeagueOnly)).toEqual([])

    const mixed: PolicyComparisonFixture = {
      source: 'test',
      fights: [
        ...nonLeagueOnly.fights,
        {
          trainer: 'TRAINER_SIDNEY',
          kind: 'attack',
          lead: 0,
          team: [
            makeKingdra([
              'MOVE_SNIPE_SHOT',
              'MOVE_DRAGON_PULSE',
              'MOVE_SLUDGE_BOMB',
              'MOVE_HYDRO_PUMP',
            ]),
          ],
        },
      ],
    }
    expect(leagueMoveLockViolations(mixed)).toEqual([])
  })
})

describe('applyLeagueMoveLock', () => {
  it('locks league moves without mutating input, non-league fights, or items', () => {
    expect(LEAGUE_TRAINERS).toEqual([
      'TRAINER_SIDNEY',
      'TRAINER_PHOEBE',
      'TRAINER_GLACIA',
      'TRAINER_DRAKE',
      'TRAINER_STEVEN',
    ])

    const fixture: PolicyComparisonFixture = {
      source: 'test',
      fights: [
        {
          trainer: 'TRAINER_ROXANNE_1',
          kind: 'attack',
          lead: 0,
          team: [
            makeKingdra(
              ['MOVE_SNIPE_SHOT', 'MOVE_DRAGON_PULSE', 'MOVE_SLUDGE_BOMB', 'MOVE_HYDRO_PUMP'],
              'ITEM_ORAN_BERRY',
            ),
          ],
        },
        {
          trainer: 'TRAINER_SIDNEY',
          kind: 'attack',
          lead: 0,
          team: [
            makeKingdra(
              ['MOVE_SNIPE_SHOT', 'MOVE_DRAGON_PULSE', 'MOVE_SLUDGE_BOMB', 'MOVE_RAIN_DANCE'],
              'ITEM_SHELL_BELL',
            ),
          ],
        },
        {
          trainer: 'TRAINER_STEVEN',
          kind: 'attack',
          lead: 0,
          team: [
            makeKingdra(
              ['MOVE_SNIPE_SHOT', 'MOVE_DRAGON_PULSE', 'MOVE_SLUDGE_BOMB', 'MOVE_ICE_BEAM'],
              'ITEM_CHOICE_SPECS',
            ),
          ],
        },
      ],
    }

    const before = JSON.stringify(fixture)
    const result = applyLeagueMoveLock(data, fixture, { games: 1, seedOffset: 0 })

    expect(JSON.stringify(fixture)).toBe(before)
    expect(leagueMoveLockViolations(result.fixture)).toEqual([])
    expect(result.fixture.fights[0]).toEqual(fixture.fights[0])
    expect(result.fixture.fights[1]!.team[0]!.item).toBe('ITEM_SHELL_BELL')
    expect(result.fixture.fights[2]!.team[0]!.item).toBe('ITEM_CHOICE_SPECS')
    expect(result.chosen).toHaveLength(1)
    expect(result.chosen[0]!.species).toBe('SPECIES_KINGDRA_MEGA')
    expect(result.chosen[0]!.moves).toHaveLength(4)
  })
})
