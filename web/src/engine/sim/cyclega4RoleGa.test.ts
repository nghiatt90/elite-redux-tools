/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { gameSeed } from './driver/policyComparison'
import {
  MIN_ELITE_GAMES,
  canonicalRoleParams,
  runRoleGa,
  type GaEvaluate,
  type GaSlotSpace,
  type Genome,
} from './driver/roleGa'
import { DEFAULT_TEAM_GENES } from './driver/teamLayer'

function makeSpace(): GaSlotSpace[] {
  return [
    { eligibleRoles: ['attacker', 'pivot', 'setupSweeper'], hazardMax: 0 },
    { eligibleRoles: ['attacker', 'leadHazard', 'pivot'], hazardMax: 3 },
    { eligibleRoles: ['attacker', 'staller', 'support'], hazardMax: 0 },
    { eligibleRoles: ['attacker', 'setupSweeper', 'staller'], hazardMax: 0 },
    { eligibleRoles: ['attacker', 'leadHazard', 'support'], hazardMax: 2 },
    { eligibleRoles: ['attacker', 'pivot', 'support'], hazardMax: 0 },
  ]
}

function makeNonAttackerHandTagged(): Genome {
  return {
    members: [
      { role: 'pivot', params: canonicalRoleParams('pivot'), sacrificePriority: 0 / 6 },
      { role: 'leadHazard', params: canonicalRoleParams('leadHazard'), sacrificePriority: 1 / 6 },
      { role: 'staller', params: canonicalRoleParams('staller'), sacrificePriority: 2 / 6 },
      { role: 'setupSweeper', params: canonicalRoleParams('setupSweeper'), sacrificePriority: 3 / 6 },
      { role: 'support', params: canonicalRoleParams('support'), sacrificePriority: 4 / 6 },
      { role: 'pivot', params: canonicalRoleParams('pivot'), sacrificePriority: 5 / 6 },
    ],
    lead: 0,
    purposeOrder: [...DEFAULT_TEAM_GENES.purposeOrder],
    purposeFlags: { ...DEFAULT_TEAM_GENES.purposeFlags },
    switchInSafety: DEFAULT_TEAM_GENES.switchInSafety,
    otherMoveKoRisk: DEFAULT_TEAM_GENES.otherMoveKoRisk,
  }
}

// Games 1 and 2 score 100, every later game 0. So a 2-game individual has mean 100,
// a 16-game one 200/16 = 12.5, an elite after 4 more games 200/20 = 10.
const evaluate: GaEvaluate = (_genome, seed) => {
  const scored = seed === gameSeed(0, 1) || seed === gameSeed(0, 2)
  return { won: scored, fitness: scored ? 100 : 0 }
}

describe('cycle ga4 - GA elites need at least 16 games', () => {
  it('the highest-mean 2-game individual is not an elite; the two 16-game individuals are', () => {
    const result = runRoleGa({
      space: makeSpace(),
      handTagged: makeNonAttackerHandTagged(),
      gaSeed: 42,
      generations: 1,
      evaluate,
    })
    const gen0 = result.generations[0]!
    const gen1 = result.generations[1]!

    const highestMean = Math.max(...gen0.individuals.map((ind) => ind.meanFitness))
    expect(highestMean).toBe(100)
    const highest = gen0.individuals.find((ind) => ind.meanFitness === highestMean)!
    expect(highest.games).toBe(2)

    const elites = gen1.individuals.filter((ind) => ind.elite)
    expect(elites).toHaveLength(2)
    expect(elites.map((ind) => ind.key)).not.toContain(highest.key)

    const sixteen = gen0.individuals.filter((ind) => ind.games === 16)
    expect(sixteen).toHaveLength(2)
    expect(elites.map((ind) => ind.key).sort()).toEqual(sixteen.map((ind) => ind.key).sort())
    for (const elite of elites) expect(elite.games).toBe(20)
  })

  it('over 10 generations every elite had at least MIN_ELITE_GAMES last generation', () => {
    expect(MIN_ELITE_GAMES).toBe(16)
    const result = runRoleGa({
      space: makeSpace(),
      handTagged: makeNonAttackerHandTagged(),
      gaSeed: 7,
      generations: 10,
      evaluate,
    })

    for (let gen = 1; gen <= 10; gen++) {
      const prev = result.generations[gen - 1]!
      const curr = result.generations[gen]!
      const elites = curr.individuals.filter((ind) => ind.elite)
      expect(elites).toHaveLength(2)
      for (const elite of elites) {
        const previous = prev.individuals.find((ind) => ind.key === elite.key)
        expect(previous).toBeDefined()
        expect(previous!.games).toBeGreaterThanOrEqual(MIN_ELITE_GAMES)
      }
    }
  })

  it('game budgets hold: 92 in generation 0, at most 94 later, exactly 94 when every non-elite is new', () => {
    const result = runRoleGa({
      space: makeSpace(),
      handTagged: makeNonAttackerHandTagged(),
      gaSeed: 3,
      generations: 10,
      evaluate,
    })

    expect(result.generations[0]!.gamesPlayed).toBe(92)
    const seenBeforeGen = new Set<string>()
    let sawFresh94 = false
    for (const gen of result.generations) {
      if (gen.generation > 0) {
        expect(gen.gamesPlayed).toBeLessThanOrEqual(94)
        const nonElites = gen.individuals.filter((ind) => !ind.elite)
        if (nonElites.every((ind) => !seenBeforeGen.has(ind.key))) {
          expect(gen.gamesPlayed).toBe(94)
          sawFresh94 = true
        }
      }
      for (const ind of gen.individuals) seenBeforeGen.add(ind.key)
    }
    expect(sawFresh94).toBe(true)
  })
})
