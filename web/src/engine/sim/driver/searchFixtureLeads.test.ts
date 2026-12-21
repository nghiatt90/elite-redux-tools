/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { benchOrders } from './benchStatus'
import { fightSpecFor } from './fightSpec'
import { loadSimData } from './loadSimData'
import type { PolicyComparisonFixture } from './policyComparison'
import { pickLead, searchFixtureLeads } from './searchFixtureLeads'
import { parseSearchFixtureLeadsArgs } from './searchFixtureLeadsCli'

const FIXTURE_PATH = resolve(
  import.meta.dirname,
  '../../../../../docs/battle-sim/role-policy-test-fights.json',
)
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as PolicyComparisonFixture
const data = loadSimData()

describe('pickLead', () => {
  it('picks the clear winner on wins', () => {
    expect(
      pickLead(0, [
        { lead: 0, wins: 1, clean: 1 },
        { lead: 1, wins: 3, clean: 3 },
        { lead: 2, wins: 2, clean: 2 },
      ]),
    ).toBe(1)
  })

  it('breaks a wins tie on clean', () => {
    expect(
      pickLead(0, [
        { lead: 0, wins: 2, clean: 2 },
        { lead: 1, wins: 2, clean: 4 },
        { lead: 2, wins: 2, clean: 3 },
      ]),
    ).toBe(1)
  })

  it('keeps the original lead on a full tie', () => {
    expect(
      pickLead(2, [
        { lead: 0, wins: 2, clean: 2 },
        { lead: 1, wins: 2, clean: 2 },
        { lead: 2, wins: 2, clean: 2 },
      ]),
    ).toBe(2)
  })

  it('picks the lowest index when the original is not among the best', () => {
    expect(
      pickLead(3, [
        { lead: 0, wins: 1, clean: 1 },
        { lead: 2, wins: 4, clean: 4 },
        { lead: 3, wins: 1, clean: 1 },
        { lead: 4, wins: 4, clean: 4 },
      ]),
    ).toBe(2)
  })
})

describe('searchFixtureLeads', () => {
  it(
    'searches fight 0 and returns a fixture differing only in that lead',
    { timeout: 300_000 },
    () => {
      const original = fixture.fights[0]!
      const result = searchFixtureLeads(data, fixture, { games: 1, fights: [0] })
      expect(result.report).toHaveLength(1)
      const entry = result.report[0]!
      expect(entry.fight).toBe(0)
      expect(entry.trainer).toBe(original.trainer)
      expect(entry.kind).toBe(original.kind)
      expect(entry.original).toBe(original.lead)
      expect(entry.perLead).toHaveLength(original.team.length)
      expect(entry.perLead.map((row) => row.lead)).toEqual(
        original.team.map((_, index) => index),
      )
      expect(entry.chosen).toBe(pickLead(original.lead, entry.perLead))

      const expected = structuredClone(fixture)
      expected.fights[0]!.lead = entry.chosen
      expect(result.fixture).toEqual(expected)
      expect(result.fixture.fights[0]!.lead).toBe(entry.chosen)
      expect(result.report[0]!.chosen).toBe(entry.chosen)
      // No status event in this fight, so no bench-order search or report field.
      expect(entry.benchOrder).toBeUndefined()
      expect('benchOrder' in entry).toBe(false)
    },
  )

  it(
    'searches bench orders for a gym fight and keeps the same lead mon',
    { timeout: 300_000 },
    () => {
      const gymFight = {
        ...structuredClone(fixture.fights[0]!),
        trainer: 'TRAINER_WINONA_1',
        lead: 3,
      }
      const gymFixture: PolicyComparisonFixture = {
        source: fixture.source,
        fights: [gymFight],
      }
      const before = JSON.stringify(gymFixture)
      const result = searchFixtureLeads(data, gymFixture, { games: 1, fights: [0] })
      expect(JSON.stringify(gymFixture)).toBe(before)

      const entry = result.report[0]!
      const spec = fightSpecFor(data, 'TRAINER_WINONA_1')
      const expectedOrders = benchOrders(spec, gymFight.team.length, entry.chosen)
      expect(expectedOrders.length).toBeGreaterThan(1)
      expect(entry.benchOrder).toBeDefined()
      expect(entry.benchOrder!.tried).toBe(expectedOrders.length)

      const final = result.fixture.fights[0]!
      expect(entry.benchOrder!.species).toEqual(
        final.team.map((member) => member.species),
      )
      // The mon that led before the reorder still leads, whatever slot it is in.
      expect(final.team[final.lead]!.species).toBe(gymFight.team[entry.chosen]!.species)
      // The team is a permutation of the input team, member fields included.
      const sortMembers = (team: typeof final.team) =>
        team.map((member) => JSON.stringify(member)).sort()
      expect(sortMembers(final.team)).toEqual(sortMembers(gymFight.team))
      expect(final.team).toHaveLength(gymFight.team.length)
    },
  )
})

describe('parseSearchFixtureLeadsArgs', () => {
  it('parses the documented flags and defaults', () => {
    expect(
      parseSearchFixtureLeadsArgs([
        '--fixture',
        'fix.json',
        '--out',
        'out.json',
        '--report',
        'report.json',
      ]),
    ).toEqual({
      fixture: 'fix.json',
      out: 'out.json',
      report: 'report.json',
      games: 10,
      seedOffset: 0,
    })
    expect(
      parseSearchFixtureLeadsArgs([
        '--fixture',
        'fix.json',
        '--out',
        'out.json',
        '--report',
        'report.json',
        '--games',
        '3',
        '--fights',
        '0,3,5',
        '--seed-offset',
        '7',
      ]),
    ).toEqual({
      fixture: 'fix.json',
      out: 'out.json',
      report: 'report.json',
      games: 3,
      fights: [0, 3, 5],
      seedOffset: 7,
    })
  })

  it('rejects a missing --report', () => {
    expect(() =>
      parseSearchFixtureLeadsArgs(['--fixture', 'fix.json', '--out', 'out.json']),
    ).toThrow(/Usage:/)
  })
})
