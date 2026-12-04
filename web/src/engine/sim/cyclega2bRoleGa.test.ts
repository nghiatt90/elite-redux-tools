/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { loadSimData } from './driver/loadSimData'
import {
  buildFightSetup,
  gameSeed,
  playComparisonGame,
  type PolicyComparisonFixture,
  type PolicyFightSetup,
} from './driver/policyComparison'
import {
  BAD_MATCHUP_VALUES,
  FALLBACK_ROLE_VALUES,
  HEAL_THRESHOLD_VALUES,
  OTHER_MOVE_KO_RISK_VALUES,
  SAFETY_PCT_VALUES,
  SUPPORT_OVER_KO_VALUES,
  SWITCH_IN_SAFETY_VALUES,
  TARGET_STAGE_VALUES,
  canonicalRoleParams,
  genomeKey,
  handTaggedGenome,
  runRoleGa,
  decodeGenome,
  type GaEvaluate,
  type GaSlotSpace,
  type Genome,
} from './driver/roleGa'
import { type RoleName, type RoleParams } from './driver/rolePolicy'
import { DEFAULT_TEAM_GENES, TEAM_PURPOSES } from './driver/teamLayer'

const data = loadSimData()

const fixture = JSON.parse(
  readFileSync(
    resolve(import.meta.dirname, '../../../../docs/battle-sim/role-policy-test-fights.json'),
    'utf8',
  ),
) as PolicyComparisonFixture

function setupBy(trainer: string, kind?: string): PolicyFightSetup {
  const fight = fixture.fights.find(
    (entry) => entry.trainer === trainer && (kind === undefined || entry.kind === kind),
  )
  if (!fight) throw new Error(`Missing fixture fight ${trainer} (${kind ?? 'any'})`)
  return buildFightSetup(data, fight)
}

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

function expectedParamKeys(role: RoleName): (keyof RoleParams)[] {
  switch (role) {
    case 'attacker':
      return ['safetyPct']
    case 'pivot':
      return ['badMatchup', 'safetyPct']
    case 'leadHazard':
      return ['fallbackRole', 'safetyPct', 'targetLayers']
    case 'setupSweeper':
      return ['safetyPct', 'targetStage']
    case 'staller':
      return ['healThreshold', 'safetyPct']
    case 'support':
      return ['fallbackRole', 'safetyPct', 'supportOverKo', 'targetStage']
  }
}

function attackerCountFitness(genome: Genome): number {
  let count = 0
  for (const member of genome.members) {
    if (member.role === 'attacker') count++
  }
  return count
}

describe('cycle ga2b - GA generation loop and initial population', () => {
  it('determinism: same gaSeed gives deeply equal output; different seed differs', () => {
    const space = makeSpace()
    const handTagged = makeNonAttackerHandTagged()
    const evaluate: GaEvaluate = (genome, seed) => {
      const fitness = attackerCountFitness(genome) + (seed % 7000) / 100_000
      return { won: attackerCountFitness(genome) >= 3, fitness }
    }

    const runA = runRoleGa({ space, handTagged, gaSeed: 42, evaluate })
    const runB = runRoleGa({ space, handTagged, gaSeed: 42, evaluate })
    const runC = runRoleGa({ space, handTagged, gaSeed: 43, evaluate })

    expect(runA).toEqual(runB)
    expect(runA).not.toEqual(runC)
  })

  it('generation counts, game budgets, deduplicated evaluations, and seed order', () => {
    const space = makeSpace()
    const handTagged = makeNonAttackerHandTagged()
    const calls: { key: string; seed: number }[] = []
    const evaluate: GaEvaluate = (genome, seed) => {
      calls.push({ key: genomeKey(genome), seed })
      const score = attackerCountFitness(genome) * 10 + genome.lead
      return { won: score >= 25, fitness: score }
    }

    const result = runRoleGa({ space, handTagged, gaSeed: 2026, evaluate })
    expect(result.generations).toHaveLength(11)
    expect(result.totalGames).toBe(calls.length)
    expect(result.totalGames).toBeLessThanOrEqual(1032)

    expect(result.generations[0]!.generation).toBe(0)
    expect(result.generations[0]!.gamesPlayed).toBe(92)

    const seenBeforeGen = new Set<string>()
    let sawFresh94Gen = false

    for (const gen of result.generations) {
      expect(gen.individuals).toHaveLength(20)
      const genKeys = new Set(gen.individuals.map((ind) => ind.key))
      expect(genKeys.size).toBe(20)

      if (gen.generation > 0) {
        expect(gen.gamesPlayed).toBeLessThanOrEqual(94)
        const nonElites = gen.individuals.filter((ind) => !ind.elite)
        if (nonElites.every((ind) => !seenBeforeGen.has(ind.key))) {
          expect(gen.gamesPlayed).toBe(94)
          sawFresh94Gen = true
        }
      }

      for (const ind of gen.individuals) {
        seenBeforeGen.add(ind.key)
      }
    }
    expect(sawFresh94Gen).toBe(true)

    // No (key, seed) pair evaluated twice, and seeds are gameSeed(0, 1..k) in order per key
    const seenPairs = new Set<string>()
    const seedsByKey = new Map<string, number[]>()
    for (const call of calls) {
      const pair = `${call.key}::${call.seed}`
      expect(seenPairs.has(pair)).toBe(false)
      seenPairs.add(pair)
      const list = seedsByKey.get(call.key) ?? []
      list.push(call.seed)
      seedsByKey.set(call.key, list)
    }

    for (const [, seeds] of seedsByKey) {
      const expected = Array.from({ length: seeds.length }, (_, idx) => gameSeed(0, idx + 1))
      expect(seeds).toEqual(expected)
    }
  })

  it('elites keep origin/parents, add 4 games, and earlier generation snapshots stay immutable', () => {
    const space = makeSpace()
    const handTagged = makeNonAttackerHandTagged()
    const evaluate: GaEvaluate = (genome, seed) => ({
      won: attackerCountFitness(genome) >= 2,
      fitness: attackerCountFitness(genome) + (seed === gameSeed(0, 1) ? 0.1 : 0),
    })

    const result = runRoleGa({ space, handTagged, gaSeed: 77, evaluate })
    const snapshots = result.generations.map((g) => JSON.stringify(g))

    for (let g = 1; g < result.generations.length; g++) {
      const prev = result.generations[g - 1]!
      const curr = result.generations[g]!

      const prevRanked = [...prev.individuals].sort((a, b) => {
        if (a.meanFitness !== b.meanFitness) return b.meanFitness - a.meanFitness
        const aWin = a.wins / a.games
        const bWin = b.wins / b.games
        if (aWin !== bWin) return bWin - aWin
        return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
      })
      const expectedElites = prevRanked.filter((ind) => ind.games >= 16).slice(0, 2)
      const currElites = curr.individuals.filter((ind) => ind.elite)
      expect(currElites).toHaveLength(2)

      for (const expected of expectedElites) {
        const match = currElites.find((ind) => ind.key === expected.key)
        expect(match).toBeDefined()
        expect(match!.elite).toBe(true)
        expect(match!.origin).toBe(expected.origin)
        expect(match!.parents).toEqual(expected.parents)
        expect(match!.games).toBe(expected.games + 4)
      }
    }

    // Re-verify snapshots weren't mutated by later generations
    expect(result.generations.map((g) => JSON.stringify(g))).toEqual(snapshots)
  })

  it('halving shape in generation 0: 2 (x10), 4 (x6), 8 (x2), 16 (x2) and top 2 get 16 games', () => {
    const space = makeSpace()
    const handTagged = makeNonAttackerHandTagged()
    const scoreOf = (genome: Genome): number =>
      attackerCountFitness(genome) * 100 +
      genome.members.reduce((sum, m, idx) => sum + m.sacrificePriority * (idx + 1), 0)

    const result = runRoleGa({
      space,
      handTagged,
      gaSeed: 555,
      generations: 0,
      evaluate: (genome) => ({
        won: true,
        fitness: scoreOf(genome),
      }),
    })

    const gen0 = result.generations[0]!
    expect(gen0.gamesPlayed).toBe(92)
    const counts = new Map<number, number>()
    for (const ind of gen0.individuals) {
      counts.set(ind.games, (counts.get(ind.games) ?? 0) + 1)
    }
    expect(counts.get(2)).toBe(10)
    expect(counts.get(4)).toBe(6)
    expect(counts.get(8)).toBe(2)
    expect(counts.get(16)).toBe(2)

    const byFitness = [...gen0.individuals].sort((a, b) => b.meanFitness - a.meanFitness)
    expect(byFitness[0]!.games).toBe(16)
    expect(byFitness[1]!.games).toBe(16)
    expect(gen0.best.key).toBe(byFitness[0]!.key)
  })

  it('reused record: tiny space causes re-bred genomes to reuse games and spend < 94', () => {
    const tinySpace: GaSlotSpace[] = [
      { eligibleRoles: ['attacker'], hazardMax: 0 },
      { eligibleRoles: ['attacker'], hazardMax: 0 },
    ]
    const tinyHandTagged: Genome = {
      members: [
        { role: 'attacker', params: canonicalRoleParams('attacker'), sacrificePriority: 0 },
        { role: 'attacker', params: canonicalRoleParams('attacker'), sacrificePriority: 0.5 },
      ],
      lead: 0,
      purposeOrder: [...DEFAULT_TEAM_GENES.purposeOrder],
      purposeFlags: { ...DEFAULT_TEAM_GENES.purposeFlags },
      switchInSafety: DEFAULT_TEAM_GENES.switchInSafety,
      otherMoveKoRisk: DEFAULT_TEAM_GENES.otherMoveKoRisk,
    }

    const result = runRoleGa({
      space: tinySpace,
      handTagged: tinyHandTagged,
      gaSeed: 123,
      generations: 10,
      evaluate: (genome) => ({
        won: genome.lead === 0,
        fitness: (genome.lead === 0 ? 10 : 0) + genome.members[0]!.sacrificePriority,
      }),
    })

    const hasSub94 = result.generations.slice(1).some((g) => g.gamesPlayed < 94)
    expect(hasSub94).toBe(true)
  })

  it('known optimum: attacker-count fitness improves strictly after 10 generations', () => {
    const space = makeSpace()
    const handTagged = makeNonAttackerHandTagged()
    const result = runRoleGa({
      space,
      handTagged,
      gaSeed: 999,
      generations: 10,
      evaluate: (genome) => {
        const fitness = attackerCountFitness(genome)
        return { won: fitness >= 4, fitness }
      },
    })

    const gen0Best = result.generations[0]!.best.meanFitness
    const gen10Best = result.generations[10]!.best.meanFitness
    expect(gen10Best).toBeGreaterThan(gen0Best)
  })

  it('generation 0 invariants: individual 0 is handTagged and random genomes have valid eligible roles & canonical params', () => {
    const space = makeSpace()
    const handTagged = makeNonAttackerHandTagged()
    const result = runRoleGa({
      space,
      handTagged,
      gaSeed: 314,
      generations: 0,
      evaluate: () => ({ won: false, fitness: 0 }),
    })

    const gen0 = result.generations[0]!
    expect(gen0.individuals[0]!.origin).toBe('handTagged')
    expect(gen0.individuals[0]!.parents).toEqual([])
    expect(gen0.individuals[0]!.elite).toBe(false)
    expect(gen0.individuals[0]!.key).toBe(genomeKey(handTagged))

    const sortedPurposes = [...TEAM_PURPOSES].sort()
    for (let i = 1; i < 20; i++) {
      const ind = gen0.individuals[i]!
      expect(ind.origin).toBe('random')
      expect(ind.parents).toEqual([])
      expect(ind.elite).toBe(false)

      const g = ind.genome
      expect(g.lead).toBeGreaterThanOrEqual(0)
      expect(g.lead).toBeLessThan(space.length)
      expect([...g.purposeOrder].sort()).toEqual(sortedPurposes)
      expect(SWITCH_IN_SAFETY_VALUES).toContain(g.switchInSafety)
      expect(OTHER_MOVE_KO_RISK_VALUES).toContain(g.otherMoveKoRisk)

      for (let slot = 0; slot < space.length; slot++) {
        const member = g.members[slot]!
        const slotSpace = space[slot]!
        expect(slotSpace.eligibleRoles).toContain(member.role)
        expect(member.sacrificePriority).toBeGreaterThanOrEqual(0)
        expect(member.sacrificePriority).toBeLessThan(1)
        expect(Object.keys(member.params).sort()).toEqual(expectedParamKeys(member.role))
        expect(SAFETY_PCT_VALUES).toContain(member.params.safetyPct)
        if (member.role === 'pivot') {
          expect(BAD_MATCHUP_VALUES).toContain(member.params.badMatchup)
        }
        if (member.role === 'leadHazard') {
          expect(member.params.targetLayers).toBeGreaterThanOrEqual(1)
          expect(member.params.targetLayers).toBeLessThanOrEqual(slotSpace.hazardMax)
          expect(FALLBACK_ROLE_VALUES).toContain(member.params.fallbackRole)
        }
        if (member.role === 'setupSweeper') {
          expect(TARGET_STAGE_VALUES).toContain(member.params.targetStage)
        }
        if (member.role === 'staller') {
          expect(HEAL_THRESHOLD_VALUES).toContain(member.params.healThreshold)
        }
        if (member.role === 'support') {
          expect(FALLBACK_ROLE_VALUES).toContain(member.params.fallbackRole)
          expect(TARGET_STAGE_VALUES).toContain(member.params.targetStage)
          expect(SUPPORT_OVER_KO_VALUES).toContain(member.params.supportOverKo)
        }
      }
    }
  })

  it('handTaggedGenome on TRAINER_SIDNEY matches fixture and reproduces baseline playComparisonGame', () => {
    const sidney = setupBy('TRAINER_SIDNEY')
    const genome = handTaggedGenome(sidney)

    expect(genome.members).toHaveLength(sidney.party.length)
    for (let slot = 0; slot < sidney.party.length; slot++) {
      const member = genome.members[slot]!
      expect(member.role).toBe(sidney.roles[slot])
      if (sidney.roleParams[slot]?.fallbackRole !== undefined) {
        expect(member.params.fallbackRole).toBe(sidney.roleParams[slot]!.fallbackRole)
      }
      expect(member.sacrificePriority).toBeGreaterThanOrEqual(0)
      expect(member.sacrificePriority).toBeLessThan(1)
      if (slot > 0) {
        expect(member.sacrificePriority).toBeGreaterThan(genome.members[slot - 1]!.sacrificePriority)
      }
    }
    expect(genome.lead).toBe(sidney.leadIndex)
    expect(genome.purposeOrder).toEqual(DEFAULT_TEAM_GENES.purposeOrder)
    expect(genome.purposeFlags).toEqual(DEFAULT_TEAM_GENES.purposeFlags)
    expect(genome.switchInSafety).toBe(DEFAULT_TEAM_GENES.switchInSafety)
    expect(genome.otherMoveKoRisk).toBe(DEFAULT_TEAM_GENES.otherMoveKoRisk)

    const baseline = playComparisonGame(sidney, 'role', gameSeed(0, 1))
    const decoded = playComparisonGame(sidney, 'role', gameSeed(0, 1), decodeGenome(genome))
    const stripTimingAndLog = ({ ms: _ms, log: _log, ...rest }: typeof baseline) => rest
    expect(stripTimingAndLog(decoded)).toEqual(stripTimingAndLog(baseline))
  }, 120_000)
})
