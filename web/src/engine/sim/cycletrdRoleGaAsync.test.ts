/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import {
  canonicalRoleParams,
  genomeKey,
  runRoleGa,
  runRoleGaAsync,
  selectFinalBest,
  type GaEvalResult,
  type GaEvaluate,
  type GaEvaluateBatch,
  type GaIndividual,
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

function makeHandTagged(): Genome {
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

function hashEval(genome: Genome, seed: number): GaEvalResult {
  const key = genomeKey(genome)
  let h = seed >>> 0
  for (let i = 0; i < key.length; i++) {
    h = (Math.imul(h ^ key.charCodeAt(i), 2654435761) >>> 0)
  }
  const fitness = (h % 10000) / 10000
  return {
    won: fitness >= 0.45,
    fitness,
  }
}

const syncEvaluate: GaEvaluate = (genome, seed) => hashEval(genome, seed)

const asyncEvaluateBatch: GaEvaluateBatch = async (jobs) =>
  jobs.map((job) => hashEval(job.genome, job.seed))

describe('cycle trd - roleGa extraSeeds, selectFinalBest, and runRoleGaAsync', () => {
  it('(a) runRoleGaAsync matches runRoleGa deeply for 3 generations', async () => {
    const space = makeSpace()
    const handTagged = makeHandTagged()

    const syncResult = runRoleGa({
      space,
      handTagged,
      gaSeed: 2026,
      evaluate: syncEvaluate,
      generations: 3,
    })

    const asyncResult = await runRoleGaAsync({
      space,
      handTagged,
      gaSeed: 2026,
      evaluateBatch: asyncEvaluateBatch,
      generations: 3,
    })

    expect(asyncResult).toEqual(syncResult)
  })

  it('(b) runRoleGa without extraSeeds matches async with extraSeeds: [] and has 1 handTagged + 19 random in gen 0', async () => {
    const space = makeSpace()
    const handTagged = makeHandTagged()

    const syncResult = runRoleGa({
      space,
      handTagged,
      gaSeed: 77,
      evaluate: syncEvaluate,
      generations: 2,
    })

    const asyncEmptySeeds = await runRoleGaAsync({
      space,
      handTagged,
      gaSeed: 77,
      evaluateBatch: asyncEvaluateBatch,
      generations: 2,
      extraSeeds: [],
    })

    expect(syncResult).toEqual(asyncEmptySeeds)

    const gen0 = syncResult.generations[0]!
    expect(gen0.individuals).toHaveLength(20)
    expect(gen0.individuals[0]!.origin).toBe('handTagged')
    expect(gen0.individuals[0]!.key).toBe(genomeKey(handTagged))
    for (let i = 1; i < 20; i++) {
      expect(gen0.individuals[i]!.origin).toBe('random')
    }
  })

  it('(c) extraSeeds adds distinct seeds as handTagged and drops duplicates of handTagged or earlier seeds', () => {
    const space = makeSpace()
    const handTagged = makeHandTagged()
    const distinctSeed: Genome = {
      ...makeHandTagged(),
      lead: 2,
    }
    const duplicateOfHandTagged: Genome = makeHandTagged()
    const duplicateOfDistinct: Genome = {
      ...makeHandTagged(),
      lead: 2,
    }

    const result = runRoleGa({
      space,
      handTagged,
      gaSeed: 99,
      evaluate: syncEvaluate,
      generations: 1,
      extraSeeds: [duplicateOfHandTagged, distinctSeed, duplicateOfDistinct],
    })

    const gen0 = result.generations[0]!
    expect(gen0.individuals).toHaveLength(20)

    const handTaggedEntries = gen0.individuals.filter((ind) => ind.origin === 'handTagged')
    expect(handTaggedEntries).toHaveLength(2)
    expect(handTaggedEntries.map((ind) => ind.key)).toEqual([
      genomeKey(handTagged),
      genomeKey(distinctSeed),
    ])

    const randomEntries = gen0.individuals.filter((ind) => ind.origin === 'random')
    expect(randomEntries).toHaveLength(18)
  })

  it('(d) supportOverKo: false copy on support members is a distinct seed when a support member exists', () => {
    const space = makeSpace()
    const handTagged = makeHandTagged()
    const supportCopy: Genome = {
      ...handTagged,
      members: handTagged.members.map((member) =>
        member.role === 'support'
          ? {
              ...member,
              params: canonicalRoleParams('support', {
                ...member.params,
                supportOverKo: false,
              }),
            }
          : { ...member, params: { ...member.params } },
      ),
    }

    expect(genomeKey(supportCopy)).not.toBe(genomeKey(handTagged))

    const result = runRoleGa({
      space,
      handTagged,
      gaSeed: 123,
      evaluate: syncEvaluate,
      generations: 0,
      extraSeeds: [supportCopy],
    })

    const gen0 = result.generations[0]!
    const handTaggedEntries = gen0.individuals.filter((ind) => ind.origin === 'handTagged')
    expect(handTaggedEntries).toHaveLength(2)
    expect(handTaggedEntries[1]!.key).toBe(genomeKey(supportCopy))
  })

  it('(e) selectFinalBest never returns an individual with fewer than minGames and returns null when none qualify', () => {
    const makeInd = (
      key: string,
      games: number,
      wins: number,
      meanFitness: number,
    ): GaIndividual => ({
      key,
      genome: makeHandTagged(),
      origin: 'random',
      parents: [],
      elite: false,
      games,
      wins,
      meanFitness,
    })

    const lowGamesHighFit = makeInd('a', 8, 8, 999)
    const highGamesLowerFit = makeInd('b', 16, 10, 0.5)
    const highGamesHigherFit = makeInd('c', 20, 12, 0.7)

    expect(selectFinalBest([lowGamesHighFit, highGamesLowerFit, highGamesHigherFit], 16)?.key).toBe(
      'c',
    )
    expect(selectFinalBest([lowGamesHighFit, makeInd('d', 15, 15, 100)], 16)).toBeNull()
    expect(selectFinalBest([], 16)).toBeNull()
  })

  it('(f) deadline stopping after N batches stops at a tier boundary and returns only complete generations', async () => {
    const space = makeSpace()
    const handTagged = makeHandTagged()

    // Gen 0 has 4 halving batches. Gen 1 has 1 elite batch + 4 halving batches.
    // Stopping after 6 batches (gen 0's 4 + gen 1's elites + gen 1's tier 0) must drop incomplete gen 1
    // and return only gen 0.
    let batchesRun = 0
    const resultAfter6 = await runRoleGaAsync({
      space,
      handTagged,
      gaSeed: 55,
      generations: 3,
      evaluateBatch: async (jobs) => {
        batchesRun++
        return jobs.map((job) => hashEval(job.genome, job.seed))
      },
      deadline: () => batchesRun >= 6,
    })

    expect(batchesRun).toBe(6)
    expect(resultAfter6.generations).toHaveLength(1)
    expect(resultAfter6.generations[0]!.generation).toBe(0)

    // Stopping after 2 batches (mid gen 0) drops incomplete gen 0 and returns [].
    let batchesRunMidGen0 = 0
    const resultAfter2 = await runRoleGaAsync({
      space,
      handTagged,
      gaSeed: 55,
      generations: 3,
      evaluateBatch: async (jobs) => {
        batchesRunMidGen0++
        return jobs.map((job) => hashEval(job.genome, job.seed))
      },
      deadline: () => batchesRunMidGen0 >= 2,
    })

    expect(batchesRunMidGen0).toBe(2)
    expect(resultAfter2.generations).toHaveLength(0)
  })
})
