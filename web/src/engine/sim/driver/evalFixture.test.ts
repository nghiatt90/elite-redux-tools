/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { evalFixture } from './evalFixture'
import { parseEvalFixtureArgs } from './evalFixtureCli'
import { loadSimData } from './loadSimData'
import type { PolicyComparisonFixture } from './policyComparison'

const FIXTURE_PATH = resolve(
  import.meta.dirname,
  '../../../../../docs/battle-sim/role-policy-test-fights.json',
)
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as PolicyComparisonFixture
const data = loadSimData()

describe('evalFixture', () => {
  it('scores the first fight with the role policy only', { timeout: 120_000 }, () => {
    const score = evalFixture(data, fixture, { games: 2, fights: [0] })
    expect(score.engine).toBe('ts')
    expect(score.config).toBe('role')
    expect(score.need).toBe(2)
    expect(score.fights).toHaveLength(1)
    const row = score.fights[0]!
    expect(row.fight).toBe(0)
    expect(row.trainer).toBe(fixture.fights[0]!.trainer)
    expect(row.kind).toBe(fixture.fights[0]!.kind)
    expect(row.games).toBe(2)
    expect(row.level).toBeGreaterThan(0)
    expect(row.clean).toBeGreaterThanOrEqual(0)
    expect(row.clean).toBeLessThanOrEqual(2)
    expect(row.wins).toBeGreaterThanOrEqual(0)
    expect(row.wins).toBeLessThanOrEqual(row.clean)
    expect(row.error).toBeUndefined()
    expect(row.pass).toBe(row.clean >= score.need && row.win_rate >= score.pass_rate)
  })

  it('is deterministic for identical inputs', { timeout: 120_000 }, () => {
    const first = evalFixture(data, fixture, { games: 2, fights: [0] })
    const second = evalFixture(data, fixture, { games: 2, fights: [0] })
    expect(second.fights[0]!.wins).toBe(first.fights[0]!.wins)
    expect(second.fights[0]!.clean).toBe(first.fights[0]!.clean)
  })

  it('records a fight with an unknown trainer as an error without throwing', () => {
    const source = fixture.fights[0]!
    const broken: PolicyComparisonFixture = {
      source: fixture.source,
      fights: [
        {
          trainer: 'TRAINER_DOES_NOT_EXIST',
          kind: source.kind,
          lead: 0,
          team: source.team,
        },
      ],
    }
    const score = evalFixture(data, broken, { games: 2 })
    expect(score.fights).toHaveLength(1)
    const row = score.fights[0]!
    expect(row.error).toBeDefined()
    expect(row.error).toContain('TRAINER_DOES_NOT_EXIST')
    expect(row.games).toBe(0)
    expect(row.clean).toBe(0)
    expect(row.wins).toBe(0)
    expect(row.pass).toBe(false)
  })
})

describe('parseEvalFixtureArgs', () => {
  it('parses the documented flags and defaults', () => {
    expect(parseEvalFixtureArgs(['--fixture', 'fix.json', '--out', 'out.json'])).toEqual({
      fixture: 'fix.json',
      out: 'out.json',
      games: 10,
      seedOffset: 0,
    })
    expect(
      parseEvalFixtureArgs([
        '--fixture',
        'fix.json',
        '--out',
        'out.json',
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
      games: 3,
      fights: [0, 3, 5],
      seedOffset: 7,
    })
  })

  it('rejects an unknown flag', () => {
    expect(() =>
      parseEvalFixtureArgs(['--fixture', 'fix.json', '--out', 'out.json', '--bogus', '1']),
    ).toThrow(/Usage:/)
  })

  it('rejects a missing --out', () => {
    expect(() => parseEvalFixtureArgs(['--fixture', 'fix.json'])).toThrow(/Usage:/)
  })
})
