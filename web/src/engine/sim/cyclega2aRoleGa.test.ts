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
  breedUnique,
  canonicalRoleParams,
  createGaRng,
  crossoverGenomes,
  decodeGenome,
  gaSpaceFor,
  genomeKey,
  mutateGenome,
  orderCrossover,
  type GaSlotSpace,
  type Genome,
} from './driver/roleGa'
import { HAZARD_EFFECTS, type RoleName, type RoleParams } from './driver/rolePolicy'
import { DEFAULT_TEAM_GENES, TEAM_PURPOSES, type TeamPurpose } from './driver/teamLayer'

const data = loadSimData()

const fixture = JSON.parse(
  readFileSync(
    resolve(import.meta.dirname, '../../../../docs/battle-sim/role-policy-test-fights.json'),
    'utf8',
  ),
) as PolicyComparisonFixture

const setups: PolicyFightSetup[] = fixture.fights.map((fight) => buildFightSetup(data, fight))

function setupBy(trainer: string, kind?: string): PolicyFightSetup {
  const fight = fixture.fights.find(
    (entry) => entry.trainer === trainer && (kind === undefined || entry.kind === kind),
  )
  if (!fight) throw new Error(`Missing fixture fight ${trainer} (${kind ?? 'any'})`)
  return buildFightSetup(data, fight)
}

function scriptedRng(draws: number[]): () => number {
  let idx = 0
  return () => {
    const val = draws[idx]
    if (val === undefined) throw new Error(`scriptedRng exhausted at draw ${idx}`)
    idx++
    return val
  }
}

function makeSpace(): GaSlotSpace[] {
  return [
    { eligibleRoles: ['attacker', 'pivot', 'setupSweeper'], hazardMax: 0 },
    { eligibleRoles: ['attacker', 'leadHazard'], hazardMax: 3 },
    { eligibleRoles: ['attacker', 'staller', 'support'], hazardMax: 0 },
    { eligibleRoles: ['attacker'], hazardMax: 0 },
    { eligibleRoles: ['attacker', 'leadHazard'], hazardMax: 1 },
    { eligibleRoles: ['attacker', 'support'], hazardMax: 0 },
  ]
}

function makeGenomeA(): Genome {
  return {
    members: [
      { role: 'pivot', params: canonicalRoleParams('pivot', { safetyPct: 25, badMatchup: 'threatened' }), sacrificePriority: 0.1 },
      { role: 'leadHazard', params: canonicalRoleParams('leadHazard', { targetLayers: 2, fallbackRole: 'staller' }), sacrificePriority: 0.2 },
      { role: 'staller', params: canonicalRoleParams('staller', { healThreshold: 33 }), sacrificePriority: 0.3 },
      { role: 'attacker', params: canonicalRoleParams('attacker', { safetyPct: 75 }), sacrificePriority: 0.4 },
      { role: 'leadHazard', params: canonicalRoleParams('leadHazard', { targetLayers: 1 }), sacrificePriority: 0.5 },
      { role: 'support', params: canonicalRoleParams('support', { targetStage: 6, supportOverKo: false }), sacrificePriority: 0.6 },
    ],
    lead: 1,
    purposeOrder: [...TEAM_PURPOSES],
    purposeFlags: { ...DEFAULT_TEAM_GENES.purposeFlags },
    switchInSafety: 20,
    otherMoveKoRisk: 0.15,
  }
}

function makeGenomeB(): Genome {
  return {
    members: [
      { role: 'setupSweeper', params: canonicalRoleParams('setupSweeper', { safetyPct: 75, targetStage: 6 }), sacrificePriority: 0.9 },
      { role: 'attacker', params: canonicalRoleParams('attacker', { safetyPct: 25 }), sacrificePriority: 0.8 },
      { role: 'support', params: canonicalRoleParams('support', { safetyPct: 75, fallbackRole: 'staller', targetStage: 1, supportOverKo: false }), sacrificePriority: 0.7 },
      { role: 'attacker', params: canonicalRoleParams('attacker', { safetyPct: 25 }), sacrificePriority: 0.6 },
      { role: 'attacker', params: canonicalRoleParams('attacker', { safetyPct: 25 }), sacrificePriority: 0.55 },
      { role: 'attacker', params: canonicalRoleParams('attacker', { safetyPct: 75 }), sacrificePriority: 0.45 },
    ],
    lead: 4,
    purposeOrder: [...TEAM_PURPOSES].reverse(),
    purposeFlags: {
      preserve: false,
      sacrifice: false,
      counter: true,
      doubleSwitch: false,
      entryAbility: true,
      support: false,
      ppLoop: true,
    },
    switchInSafety: 30,
    otherMoveKoRisk: 0.05,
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

describe('cycle ga2a - GA genome, PRNG, and operators', () => {
  it('determinism: same seed gives identical PRNG, crossover, and mutation sequences; different seed differs', () => {
    const rng1 = createGaRng(12345)
    const rng2 = createGaRng(12345)
    const rng3 = createGaRng(54321)

    const seq1 = Array.from({ length: 50 }, () => rng1())
    const seq2 = Array.from({ length: 50 }, () => rng2())
    const seq3 = Array.from({ length: 50 }, () => rng3())
    expect(seq1).toEqual(seq2)
    expect(seq1).not.toEqual(seq3)
    for (const v of seq1) {
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThan(1)
    }

    const space = makeSpace()
    const a = makeGenomeA()
    const b = makeGenomeB()
    const runOps = (seed: number): string[] => {
      const rng = createGaRng(seed)
      const keys: string[] = []
      let cur = a
      for (let i = 0; i < 40; i++) {
        cur = crossoverGenomes(cur, b, rng)
        cur = mutateGenome(cur, space, rng)
        keys.push(genomeKey(cur))
      }
      return keys
    }

    expect(runOps(99)).toEqual(runOps(99))
    expect(runOps(99)).not.toEqual(runOps(100))
  })

  it('OX: always produces a permutation of TEAM_PURPOSES and matches hand-derived scripted case', () => {
    const a = [...TEAM_PURPOSES]
    const b = [...TEAM_PURPOSES].reverse()
    const rng = createGaRng(7)
    const sortedExpected = [...TEAM_PURPOSES].sort()

    for (let i = 0; i < 100; i++) {
      const out = orderCrossover(a, b, rng)
      expect(out).toHaveLength(TEAM_PURPOSES.length)
      expect([...out].sort()).toEqual(sortedExpected)
    }

    // Segment [2, 4] of a: ['counter', 'doubleSwitch', 'entryAbility']
    // Remaining filled starting after index 4 (index 5) in b's order:
    // b[5]='sacrifice', b[6]='preserve', b[0]='ppLoop', b[1]='support'
    const scripted = orderCrossover(a, b, scriptedRng([2 / 7 + 0.01, 4 / 7 + 0.01]))
    expect(scripted).toEqual([
      'ppLoop',
      'support',
      'counter',
      'doubleSwitch',
      'entryAbility',
      'sacrifice',
      'preserve',
    ])
  })

  it('mutation: preserves invariants over 200 chained steps, never mutates input, and changes key on role/lead/param', () => {
    const space = makeSpace()
    const start = makeGenomeA()
    const startSnapshot = JSON.stringify(start)
    const rng = createGaRng(2026)
    const sortedPurposes = [...TEAM_PURPOSES].sort()

    let cur = start
    for (let step = 0; step < 200; step++) {
      const beforeSnapshot = JSON.stringify(cur)
      const next = mutateGenome(cur, space, rng)
      expect(JSON.stringify(cur)).toBe(beforeSnapshot)

      expect(next.lead).toBeGreaterThanOrEqual(0)
      expect(next.lead).toBeLessThan(next.members.length)
      expect([...next.purposeOrder].sort()).toEqual(sortedPurposes)
      expect(SWITCH_IN_SAFETY_VALUES).toContain(next.switchInSafety)
      expect(OTHER_MOVE_KO_RISK_VALUES).toContain(next.otherMoveKoRisk)

      for (let slot = 0; slot < next.members.length; slot++) {
        const member = next.members[slot]!
        const slotSpace = space[slot]!
        expect(slotSpace.eligibleRoles).toContain(member.role)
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
      cur = next
    }
    expect(JSON.stringify(start)).toBe(startSnapshot)

    // Scripted role, lead, and param outcomes change the genome key
    const base = makeGenomeA()
    const baseKey = genomeKey(base)

    // kinds = ['param', 'priority', 'team', 'role', 'lead']
    const paramMut = mutateGenome(base, space, scriptedRng([0.0, 0.0]))
    expect(genomeKey(paramMut)).not.toBe(baseKey)

    const roleMut = mutateGenome(base, space, scriptedRng([0.6, 0.0, 0.0]))
    expect(genomeKey(roleMut)).not.toBe(baseKey)
    expect(roleMut.members[0]!.role).not.toBe(base.members[0]!.role)
    expect(roleMut.members[0]!.params).toEqual(canonicalRoleParams(roleMut.members[0]!.role))
    expect(roleMut.members[0]!.sacrificePriority).toBe(base.members[0]!.sacrificePriority)

    const leadMut = mutateGenome(base, space, scriptedRng([0.8, 0.0]))
    expect(genomeKey(leadMut)).not.toBe(baseKey)
    expect(leadMut.lead).not.toBe(base.lead)
  })

  it('role mutation skips when every slot has 1 eligible role and another mutation still happens', () => {
    const singleRoleSpace: GaSlotSpace[] = Array.from({ length: 6 }, () => ({
      eligibleRoles: ['attacker'],
      hazardMax: 0,
    }))
    const base: Genome = {
      ...makeGenomeA(),
      members: makeGenomeA().members.map((m) => ({
        role: 'attacker',
        params: canonicalRoleParams('attacker'),
        sacrificePriority: m.sacrificePriority,
      })),
    }
    const rng = createGaRng(11)
    let cur = base
    for (let i = 0; i < 60; i++) {
      const next = mutateGenome(cur, singleRoleSpace, rng)
      expect(next.members.every((m) => m.role === 'attacker')).toBe(true)
      // Since ga14 the key holds the sacrifice ORDER and only the enabled
      // purposes, so a mutation that draws a new priority without changing the
      // rank order, or swaps two disabled purposes, plays identically and keeps
      // the key. The genome itself still changes, which is what this test means.
      expect(JSON.stringify(next)).not.toBe(JSON.stringify(cur))
      cur = next
    }
  })

  it('crossover: child members move as whole units and purpose flags come independently from either parent', () => {
    const a = makeGenomeA()
    const b = makeGenomeB()
    const rng = createGaRng(33)
    const flagFromA: Record<TeamPurpose, boolean> = {
      preserve: false,
      sacrifice: false,
      counter: false,
      doubleSwitch: false,
      entryAbility: false,
      support: false,
      ppLoop: false,
    }
    const flagFromB: Record<TeamPurpose, boolean> = { ...flagFromA }

    for (let i = 0; i < 60; i++) {
      const child = crossoverGenomes(a, b, rng)
      for (let slot = 0; slot < child.members.length; slot++) {
        const cm = child.members[slot]!
        const am = a.members[slot]!
        const bm = b.members[slot]!
        const matchesA =
          cm.role === am.role &&
          JSON.stringify(cm.params) === JSON.stringify(am.params) &&
          cm.sacrificePriority === am.sacrificePriority
        const matchesB =
          cm.role === bm.role &&
          JSON.stringify(cm.params) === JSON.stringify(bm.params) &&
          cm.sacrificePriority === bm.sacrificePriority
        expect(matchesA || matchesB).toBe(true)
      }
      for (const purpose of TEAM_PURPOSES) {
        if (child.purposeFlags[purpose] === a.purposeFlags[purpose]) flagFromA[purpose] = true
        if (child.purposeFlags[purpose] === b.purposeFlags[purpose]) flagFromB[purpose] = true
      }
    }

    for (const purpose of TEAM_PURPOSES) {
      if (a.purposeFlags[purpose] !== b.purposeFlags[purpose]) {
        expect(flagFromA[purpose]).toBe(true)
        expect(flagFromB[purpose]).toBe(true)
      }
    }
  })

  it('breedUnique: mutates duplicate up to 10 times, drops and re-breeds if still duplicate, and adds key to taken', () => {
    const dup = makeGenomeA()
    const unique1 = makeGenomeB()
    const taken = new Set<string>([genomeKey(dup)])

    let breedCalls = 0
    let mutateCalls = 0
    const child1 = breedUnique(
      () => {
        breedCalls++
        return dup
      },
      () => {
        mutateCalls++
        return mutateCalls === 3 ? unique1 : dup
      },
      taken,
    )
    expect(breedCalls).toBe(1)
    expect(mutateCalls).toBe(3)
    expect(genomeKey(child1)).toBe(genomeKey(unique1))
    expect(taken.has(genomeKey(unique1))).toBe(true)

    // Still duplicate after 10 mutations -> drop and call breed a second time
    const unique2: Genome = { ...makeGenomeB(), lead: 0 }
    let breedCalls2 = 0
    let mutateCalls2 = 0
    const child2 = breedUnique(
      () => {
        breedCalls2++
        return breedCalls2 === 1 ? dup : unique2
      },
      () => {
        mutateCalls2++
        return dup
      },
      taken,
    )
    expect(breedCalls2).toBe(2)
    expect(mutateCalls2).toBe(10)
    expect(genomeKey(child2)).toBe(genomeKey(unique2))
    expect(taken.has(genomeKey(unique2))).toBe(true)
  })

  it('genomeKey, canonicalRoleParams, decodeGenome, and playComparisonGame integration', () => {
    const emptyAttacker = canonicalRoleParams('attacker', {})
    const explicitAttacker = canonicalRoleParams('attacker', { safetyPct: 50 })
    expect(emptyAttacker).toEqual({ safetyPct: 50 })
    expect(emptyAttacker).toEqual(explicitAttacker)
    expect(canonicalRoleParams('attacker', { safetyPct: 50, badMatchup: 'either' })).toEqual({
      safetyPct: 50,
    })

    const g1 = makeGenomeA()
    const g2: Genome = {
      ...g1,
      members: g1.members.map((m, idx) => (idx === 3 ? { ...m, params: {} } : m)),
    }
    expect(genomeKey(g2)).toBe(
      genomeKey({
        ...g1,
        members: g1.members.map((m, idx) => (idx === 3 ? { ...m, params: { safetyPct: 50 } } : m)),
      }),
    )

    // Changing one gene changes genomeKey
    expect(genomeKey({ ...g1, lead: 2 })).not.toBe(genomeKey(g1))
    expect(genomeKey({ ...g1, switchInSafety: 30 })).not.toBe(genomeKey(g1))
    expect(
      genomeKey({
        ...g1,
        members: g1.members.map((m, idx) =>
          idx === 0 ? { ...m, sacrificePriority: 0.99 } : m,
        ),
      }),
    ).not.toBe(genomeKey(g1))

    // Mutating decoded output does not change genomeKey
    const beforeKey = genomeKey(g1)
    const decoded = decodeGenome(g1)
    decoded.roles[0] = 'attacker'
    decoded.roleParams[0]!.safetyPct = 999
    decoded.genes.purposeOrder.reverse()
    decoded.genes.purposeFlags.preserve = false
    decoded.genes.sacrificePriority[0] = 999
    expect(genomeKey(g1)).toBe(beforeKey)

    const sidney = setupBy('TRAINER_SIDNEY')
    const sidneyGenome: Genome = {
      members: sidney.roles.map((role, idx) => ({
        role,
        params: canonicalRoleParams(role, sidney.roleParams[idx]),
        sacrificePriority: idx / sidney.roles.length,
      })),
      lead: sidney.leadIndex,
      purposeOrder: [...DEFAULT_TEAM_GENES.purposeOrder],
      purposeFlags: { ...DEFAULT_TEAM_GENES.purposeFlags },
      switchInSafety: DEFAULT_TEAM_GENES.switchInSafety,
      otherMoveKoRisk: DEFAULT_TEAM_GENES.otherMoveKoRisk,
    }
    const sidneyDecoded = decodeGenome(sidneyGenome)
    const record = playComparisonGame(sidney, 'role', gameSeed(0, 1), {
      ...sidneyDecoded,
      maxTurns: 1,
    })
    expect(record.turns).toBe(1)
  }, 120_000)

  it('gaSpaceFor matches Sidney spot-checks and hazardMax across all fixture fights', () => {
    const sidney = setupBy('TRAINER_SIDNEY')
    const sidneySpace = gaSpaceFor(sidney)
    expect(sidneySpace).toHaveLength(sidney.party.length)

    const mrMime = sidney.party.findIndex((mon) => mon.speciesId === 'SPECIES_MR_MIME')
    const kingdra = sidney.party.findIndex((mon) => mon.speciesId === 'SPECIES_KINGDRA_MEGA')
    const scyther = sidney.party.findIndex((mon) => mon.speciesId === 'SPECIES_SCYTHER_MEGA')

    expect(sidneySpace[mrMime]!.eligibleRoles).toEqual([
      'attacker',
      'pivot',
      'setupSweeper',
      'support',
    ])
    expect(sidneySpace[kingdra]!.eligibleRoles).toEqual(['attacker', 'support'])
    expect(sidneySpace[scyther]!.eligibleRoles).toEqual(['attacker'])

    let sawHazard = false
    for (const setup of setups) {
      const space = gaSpaceFor(setup)
      for (let slot = 0; slot < setup.party.length; slot++) {
        const expectedMax = setup.party[slot]!.moves.reduce((acc, moveId) => {
          if (moveId === null) return acc
          const effect = setup.data.dataContext.move(moveId)?.effect
          const row = HAZARD_EFFECTS.find((entry) => entry.effect === effect)
          return row && row.max > acc ? row.max : acc
        }, 0)
        expect(space[slot]!.hazardMax).toBe(expectedMax)
        if (expectedMax > 0) sawHazard = true
      }
    }
    expect(sawHazard).toBe(true)
  })
})
