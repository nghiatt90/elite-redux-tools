/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { loadSimData } from './driver/loadSimData'
import {
  buildFightSetup,
  eligibleRoles,
  gameSeed,
  gradedFitness,
  playComparisonGame,
  type ComparisonGameRecord,
  type PolicyComparisonFixture,
  type PolicyFightSetup,
} from './driver/policyComparison'
import { createSession } from './driver/session'
import { DEFAULT_TEAM_GENES } from './driver/teamLayer'
import { createRandomSource } from './rng'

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

function stripTiming(record: ComparisonGameRecord): Omit<ComparisonGameRecord, 'ms' | 'log'> {
  const { ms: _ms, log: _log, ...rest } = record
  return rest
}

describe('cycle ga1 - gene plumbing and fitness inputs', () => {
  it('(b) explicit default overrides match playComparisonGame defaults on Sidney', () => {
    const sidney = setupBy('TRAINER_SIDNEY')
    for (const seed of [gameSeed(0, 1), gameSeed(0, 2)]) {
      const baseline = playComparisonGame(sidney, 'role', seed)
      const explicit = playComparisonGame(sidney, 'role', seed, {
        roles: sidney.roles,
        roleParams: sidney.roleParams,
        leadIndex: sidney.leadIndex,
        genes: DEFAULT_TEAM_GENES,
      })
      expect(stripTiming(explicit)).toEqual(stripTiming(baseline))
    }
  }, 120_000)

  it('(b) overrides for leadIndex, roles, and genes change observable game behavior', () => {
    const sidney = setupBy('TRAINER_SIDNEY')
    const seed = gameSeed(0, 1)

    const sidneyBase = playComparisonGame(sidney, 'role', seed, { maxTurns: 1 })
    const diffLead = playComparisonGame(sidney, 'role', seed, {
      maxTurns: 1,
      leadIndex: sidney.leadIndex === 0 ? 1 : 0,
    })
    expect(diffLead.turn1Action).not.toBe(sidneyBase.turn1Action)

    const mrMimeSlot = sidney.party.findIndex((mon) => mon.speciesId === 'SPECIES_MR_MIME')
    const sidneyMrMime = playComparisonGame(sidney, 'role', seed, {
      maxTurns: 1,
      leadIndex: mrMimeSlot,
    })
    const diffRoles = playComparisonGame(sidney, 'role', seed, {
      maxTurns: 1,
      leadIndex: mrMimeSlot,
      roles: sidney.roles.map(() => 'attacker'),
    })
    expect(diffRoles.turn1Action).not.toBe(sidneyMrMime.turn1Action)

    const sidney5 = playComparisonGame(sidney, 'role', seed, { maxTurns: 5 })
    const diffGenes = playComparisonGame(sidney, 'role', seed, {
      maxTurns: 5,
      genes: {
        purposeFlags: {
          ...DEFAULT_TEAM_GENES.purposeFlags,
          preserve: false,
          sacrifice: false,
          counter: false,
          doubleSwitch: false,
          entryAbility: false,
          support: false,
          ppLoop: false,
        },
      },
    })
    expect({
      turn1Action: diffGenes.turn1Action,
      playerPartyHp: diffGenes.playerPartyHp,
      opponentPartyHp: diffGenes.opponentPartyHp,
    }).not.toEqual({
      turn1Action: sidney5.turn1Action,
      playerPartyHp: sidney5.playerPartyHp,
      opponentPartyHp: sidney5.opponentPartyHp,
    })
  }, 120_000)

  it('(c) records opponentPartyMaxHp from turn 1', () => {
    const sidney = setupBy('TRAINER_SIDNEY')
    const record = playComparisonGame(sidney, 'role', gameSeed(0, 1), { maxTurns: 1 })
    const fresh = createSession({
      data: sidney.data,
      playerParty: sidney.party,
      opponentTrainer: sidney.trainer,
      tier: sidney.tier,
      leadIndex: sidney.leadIndex,
      rng: createRandomSource(0),
      format: sidney.fightSpec.format,
      inverseBattle: sidney.fightSpec.inverseBattle,
      battleEvents: sidney.fightSpec.battleEvents,
      startFieldEffects: sidney.fightSpec.startFieldEffects,
    })
    const expectedMaxHp = fresh.state.sides[1].party.map((mon) =>
      mon && mon.speciesId !== null ? mon.maxHp : 0,
    )
    expect(record.opponentPartyMaxHp).toEqual(expectedMaxHp)
    expect(record.opponentPartyMaxHp.length).toBe(record.opponentPartyHp.length)
    for (let i = 0; i < record.opponentPartyMaxHp.length; i++) {
      expect(record.opponentPartyMaxHp[i]!).toBeGreaterThanOrEqual(record.opponentPartyHp[i]!)
    }
  }, 120_000)

  it('(d) gradedFitness matches hand-computed values', () => {
    expect(
      gradedFitness({
        won: true,
        opponentPartyMaxHp: [100, 300, 0],
        opponentPartyHp: [0, 0, 0],
      }),
    ).toBeCloseTo(2.25)

    expect(
      gradedFitness({
        won: false,
        opponentPartyMaxHp: [100, 200, 300, 400],
        opponentPartyHp: [0, 0, 150, 400],
      }),
    ).toBeCloseTo(0.575)

    expect(
      gradedFitness({
        won: false,
        opponentPartyMaxHp: [100, 200],
        opponentPartyHp: [100, 200],
      }),
    ).toBeCloseTo(0)
  })

  it('(e) eligibleRoles covers every fixture role, fallbackRole, and expected spot-checks', () => {
    for (const setup of setups) {
      for (let slot = 0; slot < setup.party.length; slot++) {
        const eligible = eligibleRoles(setup, slot)
        expect(eligible).toContain(setup.roles[slot])
        const fallback = setup.roleParams[slot]?.fallbackRole
        if (fallback) expect(eligible).toContain(fallback)
      }
    }

    const glaciaStall = setupBy('TRAINER_GLACIA', 'stall')
    for (const species of ['SPECIES_LICKILICKY', 'SPECIES_BLISSEY', 'SPECIES_TANGROWTH']) {
      const slot = glaciaStall.party.findIndex((mon) => mon.speciesId === species)
      expect(slot).toBeGreaterThanOrEqual(0)
      expect(eligibleRoles(glaciaStall, slot)).toContain('staller')
    }

    const sidney = setupBy('TRAINER_SIDNEY')
    const mrMime = sidney.party.findIndex((mon) => mon.speciesId === 'SPECIES_MR_MIME')
    const kingdra = sidney.party.findIndex((mon) => mon.speciesId === 'SPECIES_KINGDRA_MEGA')
    const scyther = sidney.party.findIndex((mon) => mon.speciesId === 'SPECIES_SCYTHER_MEGA')
    expect(eligibleRoles(sidney, mrMime)).toEqual(['attacker', 'pivot', 'setupSweeper', 'support'])
    expect(eligibleRoles(sidney, kingdra)).toEqual(['attacker', 'support'])
    expect(eligibleRoles(sidney, scyther)).toEqual(['attacker'])
  })
})
