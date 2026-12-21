/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { evalFixture } from './evalFixture'
import { MIN_MARGIN_GAIN, isBetterFixtureScore } from './fixtureScoreCompare'
import { loadSimData } from './loadSimData'
import type {
  PolicyComparisonFight,
  PolicyComparisonFixture,
} from './policyComparison'
import { pickLead } from './searchFixtureLeads'

const FIXTURE_PATH = resolve(
  import.meta.dirname,
  '../../../../../docs/battle-sim/role-policy-test-fights.json',
)
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as PolicyComparisonFixture
const data = loadSimData()

describe('isBetterFixtureScore', () => {
  it('treats a margin gain of at least MIN_MARGIN_GAIN as better on an otherwise tied score', () => {
    expect(MIN_MARGIN_GAIN).toBe(0.03)
    const current = { wins: 0, clean: 10, margin: 0.3 }
    const candidate = { wins: 0, clean: 10, margin: 0.4 }
    expect(isBetterFixtureScore(candidate, current)).toBe(true)
  })

  it('negative: a margin gain under MIN_MARGIN_GAIN is not better', () => {
    const current = { wins: 0, clean: 10, margin: 0.3 }
    const candidate = { wins: 0, clean: 10, margin: 0.32 }
    expect(isBetterFixtureScore(candidate, current)).toBe(false)
  })

  it('negative: skips the margin step when every game was already won', () => {
    const current = { wins: 10, clean: 10, margin: 0.5 }
    const candidate = { wins: 10, clean: 10, margin: 1 }
    expect(isBetterFixtureScore(candidate, current)).toBe(false)
  })

  it('prefers more wins even with a lower margin', () => {
    const current = { wins: 2, clean: 10, margin: 0.9 }
    const candidate = { wins: 3, clean: 10, margin: 0.1 }
    expect(isBetterFixtureScore(candidate, current)).toBe(true)
  })

  it('treats a missing margin as 0', () => {
    expect(
      isBetterFixtureScore(
        { wins: 0, clean: 10, margin: 0.03 },
        { wins: 0, clean: 10 },
      ),
    ).toBe(true)
    expect(
      isBetterFixtureScore(
        { wins: 0, clean: 10, margin: 0.02 },
        { wins: 0, clean: 10 },
      ),
    ).toBe(false)
  })
})

describe('pickLead margin tie-breaks', () => {
  it('picks the best margin when all leads win 0 games', () => {
    expect(
      pickLead(0, [
        { lead: 0, wins: 0, clean: 10, margin: 0.1 },
        { lead: 1, wins: 0, clean: 10, margin: 0.5 },
        { lead: 2, wins: 0, clean: 10, margin: 0.2 },
      ]),
    ).toBe(1)
  })

  it('keeps the original lead when every margin is within 0.03 of the best', () => {
    expect(
      pickLead(2, [
        { lead: 0, wins: 0, clean: 10, margin: 0.5 },
        { lead: 1, wins: 0, clean: 10, margin: 0.49 },
        { lead: 2, wins: 0, clean: 10, margin: 0.48 },
      ]),
    ).toBe(2)
  })

  it('negative: skips the margin step when every game was won', () => {
    expect(
      pickLead(2, [
        { lead: 0, wins: 10, clean: 10, margin: 1 },
        { lead: 1, wins: 10, clean: 10, margin: 0.5 },
        { lead: 2, wins: 10, clean: 10, margin: 0.1 },
      ]),
    ).toBe(2)
  })
})

describe('evalFixture margin', () => {
  it('reports a margin between 0 and 1 for a fight', { timeout: 120_000 }, () => {
    const score = evalFixture(data, fixture, { games: 1, fights: [0] })
    const row = score.fights[0]!
    expect(row.error).toBeUndefined()
    expect(row.margin).toBeGreaterThanOrEqual(0)
    expect(row.margin).toBeLessThanOrEqual(1)
    if (row.wins < row.clean) expect(row.margin).toBeLessThan(1)
  })

  it('reports margin 1 when every game is won', { timeout: 120_000 }, () => {
    const strongFight: PolicyComparisonFight = {
      trainer: 'TRAINER_MAY_ROUTE_103_TORCHIC',
      kind: 'attack',
      lead: 0,
      levelCap: 100,
      team: fixture.fights[0]!.team,
    }
    const score = evalFixture(data, { source: 't', fights: [strongFight] }, { games: 2 })
    const row = score.fights[0]!
    expect(row.error).toBeUndefined()
    expect(row.clean).toBe(2)
    expect(row.wins).toBe(2)
    expect(row.margin).toBe(1)
  })
})
