/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import {
  canonicalRoleParams,
  genomeKey,
  runRoleGa,
  type GaEvaluate,
  type GaSlotSpace,
  type Genome,
} from './driver/roleGa'
import { DEFAULT_TEAM_GENES, TEAM_PURPOSES, type TeamPurpose } from './driver/teamLayer'

const PRIORITIES = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6]

/** A genome that differs from its siblings only in the fields under test. */
function makeGenome(priorities: number[]): Genome {
  return {
    members: priorities.map((sacrificePriority) => ({
      role: 'attacker',
      params: canonicalRoleParams('attacker'),
      sacrificePriority,
    })),
    lead: 0,
    purposeOrder: [...TEAM_PURPOSES],
    purposeFlags: { ...DEFAULT_TEAM_GENES.purposeFlags },
    switchInSafety: DEFAULT_TEAM_GENES.switchInSafety,
    otherMoveKoRisk: DEFAULT_TEAM_GENES.otherMoveKoRisk,
  }
}

function swapPurposes(order: readonly TeamPurpose[], i: number, j: number): TeamPurpose[] {
  const next = [...order]
  const tmp = next[i]!
  next[i] = next[j]!
  next[j] = tmp
  return next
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

function attackerCountFitness(genome: Genome): number {
  let count = 0
  for (const member of genome.members) {
    if (member.role === 'attacker') count++
  }
  return count
}

describe('cycle ga14 - genomeKey collapses genomes that play identically', () => {
  it('two strictly ascending priority sets share a key', () => {
    const a = makeGenome([0.1, 0.2, 0.3, 0.4, 0.5, 0.6])
    const b = makeGenome([0.01, 0.02, 0.5, 0.6, 0.7, 0.9])
    expect(genomeKey(a)).toBe(genomeKey(b))
  })

  it('swapping the first two priorities changes the key', () => {
    const a = makeGenome([0.1, 0.2, 0.3, 0.4, 0.5, 0.6])
    const b = makeGenome([0.2, 0.1, 0.3, 0.4, 0.5, 0.6])
    expect(genomeKey(a)).not.toBe(genomeKey(b))
  })

  it('a tie breaks by lower slot, matching compareSacrificeRank', () => {
    const equal = makeGenome([0.1, 0.1, 0.3, 0.4, 0.5, 0.6])
    const slot0Lower = makeGenome([0.05, 0.1, 0.3, 0.4, 0.5, 0.6])
    const slot1Lower = makeGenome([0.1, 0.05, 0.3, 0.4, 0.5, 0.6])
    expect(genomeKey(equal)).toBe(genomeKey(slot0Lower))
    expect(genomeKey(equal)).not.toBe(genomeKey(slot1Lower))
  })

  it('only enabled purposes enter the key, and their relative order matters', () => {
    const base = makeGenome(PRIORITIES)
    const bothDisabled: Genome = {
      ...base,
      purposeFlags: { ...base.purposeFlags, preserve: false, ppLoop: false },
    }
    // Swapping the two disabled purposes cannot change what plays: preserve is
    // at index 0 and ppLoop at index 6 in TEAM_PURPOSES' order.
    const disabledSwap: Genome = {
      ...bothDisabled,
      purposeOrder: swapPurposes(base.purposeOrder, 0, 6),
    }
    expect(genomeKey(disabledSwap)).toBe(genomeKey(bothDisabled))

    // Two enabled purposes swap, so the checked order changes.
    const enabledSwap: Genome = {
      ...base,
      purposeOrder: swapPurposes(base.purposeOrder, 1, 2),
    }
    expect(genomeKey(enabledSwap)).not.toBe(genomeKey(base))

    // Turning a purpose on inserts it into the key.
    const enabled: Genome = {
      ...bothDisabled,
      purposeFlags: { ...bothDisabled.purposeFlags, preserve: true },
    }
    expect(genomeKey(enabled)).not.toBe(genomeKey(bothDisabled))
  })

  it('a 10-generation run has no duplicate keys in a generation and no (key, seed) evaluated twice', () => {
    const calls: { key: string; seed: number }[] = []
    const evaluate: GaEvaluate = (genome, seed) => {
      calls.push({ key: genomeKey(genome), seed })
      const fitness = attackerCountFitness(genome) + (seed % 7000) / 100_000
      return { won: attackerCountFitness(genome) >= 3, fitness }
    }

    const result = runRoleGa({
      space: makeSpace(),
      handTagged: makeNonAttackerHandTagged(),
      gaSeed: 2026,
      generations: 10,
      evaluate,
    })

    expect(result.generations).toHaveLength(11)
    for (const generation of result.generations) {
      const keys = generation.individuals.map((individual) => individual.key)
      expect(new Set(keys).size).toBe(keys.length)
    }

    const seenPairs = new Set<string>()
    for (const call of calls) {
      const pair = `${call.key}::${call.seed}`
      expect(seenPairs.has(pair)).toBe(false)
      seenPairs.add(pair)
    }
    expect(calls.length).toBeGreaterThan(0)
  })
})
