/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'
import { loadSimData } from './loadSimData'
import type { PolicyComparisonFixture, PolicyComparisonMember } from './policyComparison'
import { searchFixtureSets } from './searchFixtureSets'

const data = loadSimData()

describe('searchFixtureSets deferred fights', () => {
  it(
    'passes a deferred fight levelCap to buildUnitSets instead of erroring',
    { timeout: 300_000 },
    () => {
      const marill = data.speciesById.get('SPECIES_MARILL')!
      const member: PolicyComparisonMember = {
        species: 'SPECIES_MARILL',
        ability: (marill.abilities as (string | null)[] | undefined)?.[0] ?? null,
        item: null,
        nature: 'NATURE_HARDY',
        evs: {},
        moves: ['MOVE_TACKLE', null, null, null],
        role: 'attacker',
      }
      const fixture: PolicyComparisonFixture = {
        source: 'test',
        fights: [
          {
            trainer: 'TRAINER_MAY_ROUTE_103_TORCHIC',
            kind: 'attack',
            lead: 0,
            levelCap: 16,
            team: [member],
          },
        ],
      }
      const result = searchFixtureSets(data, fixture, {
        games: 1,
        fights: [0],
        k: 1,
        items: 1,
      })
      const entry = result.report[0]!
      expect(entry.error).toBeUndefined()
      expect(entry.evals).toBeGreaterThan(0)
    },
  )
})
