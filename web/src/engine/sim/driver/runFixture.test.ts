/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { FIGHTS } from './fights'
import { loadSimData } from './loadSimData'
import { buildFightSetup, type PolicyComparisonFixture } from './policyComparison'
import { deriveRunTeams } from './runTeam'
import { buildRunFixture, type RunFixtureResult } from './runFixture'
import { parseRunFixtureArgs } from './runFixtureCli'

const data = loadSimData()

const BASE_TEAM = [
  'SPECIES_MARILL',
  'SPECIES_SUDOWOODO',
  'SPECIES_POLITOED',
  'SPECIES_HOPPIP',
  'SPECIES_AIPOM',
  'SPECIES_SUNKERN',
] as const

const referenceFixture = JSON.parse(
  readFileSync(
    resolve(
      import.meta.dirname,
      '../../../../../docs/battle-sim/role-policy-test-fights.json',
    ),
    'utf8',
  ),
) as PolicyComparisonFixture

// De-duplicated trainer ids from the reference fixture, in fixture order.
const E4_FIGHT_IDS = [...new Set(referenceFixture.fights.map((fight) => fight.trainer))]

describe('buildRunFixture', () => {
  let result: RunFixtureResult
  let rows: ReturnType<typeof deriveRunTeams>

  beforeAll(() => {
    rows = deriveRunTeams(data, BASE_TEAM)
    // Building one fight's sets is already the expensive set search; the rest
    // of the E4 ids are checked from deriveRunTeams rows instead.
    result = buildRunFixture(data, BASE_TEAM, { fightIds: [E4_FIGHT_IDS[0]!] })
  }, 600_000)

  it('builds the first E4 fight with the baseline run sets', () => {
    const fightId = E4_FIGHT_IDS[0]!
    expect(fightId, 'expected at least one E4 fight id').toBeDefined()
    expect(result.fixture.source).toBe(`runFixture baseTeam=${BASE_TEAM.join(',')}`)
    expect(result.skipped).toEqual([])
    expect(result.fightIds).toEqual([fightId])
    expect(result.fixture.fights.map((fight) => fight.trainer)).toEqual(result.fightIds)

    expect(result.fixture.fights).toHaveLength(1)
    const fight = result.fixture.fights[0]!
    expect(fight.kind).toBe('attack')
    expect(fight.lead).toBe(0)

    const row = rows.find((candidate) => candidate.fightId === fight.trainer)
    expect(row, `missing run row ${fight.trainer}`).toBeDefined()
    expect(row!.cap).toBe(80)
    expect(row!.status).toBe('placed')
    expect(row!.warnings).toEqual([])

    expect(fight.team).toHaveLength(6)
    expect(fight.team.map((member) => member.species)).toEqual(row!.species)
    // Sudowoodo has evolved by cap 80.
    expect(fight.team[1]!.species).toBe('SPECIES_DUELUMBER')

    for (const member of fight.team) {
      expect(member.role).toBe('attacker')
      expect(member.moves).toHaveLength(4)
      expect(member.moves.filter((move) => move !== null).length).toBeGreaterThan(0)
    }

    const setup = buildFightSetup(data, fight)
    expect(setup.levelCap).toBe(80)
  })

  it('has placed singles run rows for every E4 fight id', () => {
    expect(E4_FIGHT_IDS.length).toBeGreaterThan(0)
    for (const fightId of E4_FIGHT_IDS) {
      const row = rows.find((candidate) => candidate.fightId === fightId)
      expect(row, `missing run row ${fightId}`).toBeDefined()
      expect(row!.status).toBe('placed')
      expect(row!.cap).toBe(80)
      expect(row!.warnings).toEqual([])
      expect(row!.species).toHaveLength(6)
      expect(row!.species[1]).toBe('SPECIES_DUELUMBER')
      const figRow = FIGHTS.find((candidate) => candidate.fightId === fightId)
      expect(figRow, `missing FIGHTS row ${fightId}`).toBeDefined()
      expect(figRow!.format).toBe('single')
    }
  })

  it('skips deferred and non-single fights without building them', () => {
    const deferredRow = FIGHTS.find((row) => row.deferred === true)
    expect(deferredRow, 'expected a deferred FIGHTS row').toBeDefined()
    const nonSingleRow = FIGHTS.find(
      (row) =>
        row.format !== 'single' &&
        row.excluded === undefined &&
        row.deferred !== true &&
        row.awaitingRoute !== true,
    )
    expect(nonSingleRow, 'expected a placed non-single FIGHTS row').toBeDefined()

    const skippedResult = buildRunFixture(data, BASE_TEAM, {
      fightIds: [deferredRow!.fightId, nonSingleRow!.fightId],
    })
    expect(skippedResult.fixture.fights).toEqual([])
    expect(skippedResult.fightIds).toEqual([])
    expect(skippedResult.skipped).toEqual([
      { fightId: deferredRow!.fightId, reason: 'deferred' },
      { fightId: nonSingleRow!.fightId, reason: `format ${nonSingleRow!.format}` },
    ])
  })

  it('skips a placed fight whose run team has a branch warning', () => {
    const branchTeam = [...BASE_TEAM.slice(0, 5), 'SPECIES_RALTS']
    const warningResult = buildRunFixture(data, branchTeam, {
      fightIds: ['TRAINER_SIDNEY'],
    })
    expect(warningResult.fixture.fights).toEqual([])
    expect(warningResult.fightIds).toEqual([])
    expect(warningResult.skipped).toHaveLength(1)
    expect(warningResult.skipped[0]!.fightId).toBe('TRAINER_SIDNEY')
    expect(warningResult.skipped[0]!.reason).toContain('SPECIES_KIRLIA')
  })

  it('throws on a fight id that is not in FIGHTS', () => {
    expect(() =>
      buildRunFixture(data, BASE_TEAM, { fightIds: ['TRAINER_NOT_A_REAL_FIGHT'] }),
    ).toThrow(/unknown fight id TRAINER_NOT_A_REAL_FIGHT/)
  })
})

describe('parseRunFixtureArgs', () => {
  it('requires --species and --out with a usage string', () => {
    expect(() => parseRunFixtureArgs(['--out', 'x.json'])).toThrow(/Usage:/)
    expect(() => parseRunFixtureArgs(['--species', 'A,B,C,D,E,F'])).toThrow(/Usage:/)
  })

  it('parses species, out, fights and branch choices', () => {
    expect(
      parseRunFixtureArgs([
        '--species',
        'SPECIES_MARILL,SPECIES_SUDOWOODO,SPECIES_POLITOED,SPECIES_HOPPIP,SPECIES_AIPOM,SPECIES_SUNKERN',
        '--out',
        'out.json',
        '--fights',
        'TRAINER_SIDNEY,TRAINER_STEVEN',
        '--branch',
        'SPECIES_KIRLIA=SPECIES_GALLADE',
      ]),
    ).toEqual({
      species: [
        'SPECIES_MARILL',
        'SPECIES_SUDOWOODO',
        'SPECIES_POLITOED',
        'SPECIES_HOPPIP',
        'SPECIES_AIPOM',
        'SPECIES_SUNKERN',
      ],
      out: 'out.json',
      fightIds: ['TRAINER_SIDNEY', 'TRAINER_STEVEN'],
      branchChoice: { SPECIES_KIRLIA: 'SPECIES_GALLADE' },
    })
  })
})
