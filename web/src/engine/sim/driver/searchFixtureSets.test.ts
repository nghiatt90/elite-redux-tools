/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { evalFixture } from './evalFixture'
import { loadSimData } from './loadSimData'
import type { PolicyComparisonFixture } from './policyComparison'
import { searchFixtureSets } from './searchFixtureSets'
import { parseSearchFixtureSetsArgs } from './searchFixtureSetsCli'
import { stubUnitSets } from './stubUnitSets'

const FIXTURE_PATH = resolve(
  import.meta.dirname,
  '../../../../../docs/battle-sim/role-policy-test-fights.json',
)
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as PolicyComparisonFixture
const data = loadSimData()

describe('searchFixtureSets', () => {
  it(
    'searches fight 0 without moving the baseline out of reach or mutating the input',
    { timeout: 60_000 },
    () => {
      const before = JSON.stringify(fixture)
      const original = structuredClone(fixture.fights[0]!)
      const result = searchFixtureSets(data, fixture, {
        games: 1,
        fights: [0],
        k: 2,
        items: 2,
        setBuilder: stubUnitSets,
      })

      expect(JSON.stringify(fixture)).toBe(before)
      expect(result.report).toHaveLength(1)
      const entry = result.report[0]!
      expect(entry.fight).toBe(0)
      expect(entry.trainer).toBe(original.trainer)
      expect(entry.kind).toBe(original.kind)
      expect(entry.final.wins).toBeGreaterThanOrEqual(entry.baseline.wins)
      expect(entry.evals).toBeGreaterThan(0)
      expect(entry.evals).toBeGreaterThan(1)

      const searched = result.fixture.fights[0]!
      expect(searched.trainer).toBe(original.trainer)
      expect(searched.kind).toBe(original.kind)
      expect(searched.lead).toBe(original.lead)
      expect(searched.team).toHaveLength(original.team.length)

      const fresh = evalFixture(
        data,
        { source: result.fixture.source, fights: [searched] },
        { games: 1, seedOffset: 0 },
      )
      expect(entry.final).toEqual({
        wins: fresh.fights[0]!.wins,
        clean: fresh.fights[0]!.clean,
        margin: fresh.fights[0]!.margin,
      })

      for (let i = 1; i < fixture.fights.length; i++) {
        expect(result.fixture.fights[i]).toEqual(fixture.fights[i])
      }
    },
  )

  it('throws on an out-of-range fight index', () => {
    expect(() =>
      searchFixtureSets(data, fixture, { games: 1, fights: [99], k: 2, items: 2 }),
    ).toThrow(/out of range/)
  })
})

describe('parseSearchFixtureSetsArgs', () => {
  it('parses the documented flags and defaults', () => {
    expect(
      parseSearchFixtureSetsArgs([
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
      k: 3,
      items: 3,
    })
    expect(
      parseSearchFixtureSetsArgs([
        '--fixture',
        'fix.json',
        '--out',
        'out.json',
        '--report',
        'report.json',
        '--games',
        '3',
        '--fights',
        '0,3',
        '--seed-offset',
        '7',
        '--k',
        '4',
        '--items',
        '5',
      ]),
    ).toEqual({
      fixture: 'fix.json',
      out: 'out.json',
      report: 'report.json',
      games: 3,
      fights: [0, 3],
      seedOffset: 7,
      k: 4,
      items: 5,
    })
  })

  it('rejects an unknown flag', () => {
    expect(() =>
      parseSearchFixtureSetsArgs([
        '--fixture',
        'fix.json',
        '--out',
        'out.json',
        '--report',
        'report.json',
        '--bogus',
        '1',
      ]),
    ).toThrow(/Unknown flag/)
  })

  it('rejects --k 0', () => {
    expect(() =>
      parseSearchFixtureSetsArgs([
        '--fixture',
        'fix.json',
        '--out',
        'out.json',
        '--report',
        'report.json',
        '--k',
        '0',
      ]),
    ).toThrow(/--k must be an integer >= 1/)
  })

  it('rejects a missing --report', () => {
    expect(() =>
      parseSearchFixtureSetsArgs(['--fixture', 'fix.json', '--out', 'out.json']),
    ).toThrow(/Usage:/)
  })
})
