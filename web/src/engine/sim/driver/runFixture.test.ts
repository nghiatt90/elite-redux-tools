/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { FIGHTS } from './fights'
import { loadSimData } from './loadSimData'
import { buildFightSetup, gameSeed, playComparisonGame, type PolicyComparisonFixture } from './policyComparison'
import { deriveRunTeams } from './runTeam'
import { buildRunFixture, type RunFixtureResult } from './runFixture'
import { parseRunFixtureArgs } from './runFixtureCli'
import { buildUnitSets } from './setBuilder'

vi.mock('./setBuilder', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./setBuilder')>()
  return {
    ...actual,
    buildUnitSets: vi.fn(actual.buildUnitSets),
  }
})

const realBuildUnitSets = vi.mocked(buildUnitSets).getMockImplementation()!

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

const DEFERRED_SINGLE_IDS = [
  'TRAINER_MAY_ROUTE_103_TORCHIC',
  'TRAINER_GRUNT_SUNHOLLOW_1',
  'TRAINER_GRUNT_SPACE_CENTER_2',
  'TRAINER_TIFFANY',
] as const

const DEFERRED_CHAIN_IDS = ['TRAINER_BRIDGET', 'TRAINER_DAPHNE', 'TRAINER_OLIVIA'] as const
const EXCLUDED_IDS = ['TRAINER_WALLY_VR_1', 'TRAINER_WALLY_VR_2'] as const
// In FIGHTS order: Courtney (Meteor Falls) precedes Maxie (Mossdeep).
const MULTI_FIGHT_IDS = [
  'TRAINER_COURTNEY_METEOR_FALLS',
  'TRAINER_MAXIE_MOSSDEEP',
] as const

const DEFERRED_CAPS: Record<(typeof DEFERRED_SINGLE_IDS)[number], number> = {
  TRAINER_MAY_ROUTE_103_TORCHIC: 16,
  TRAINER_GRUNT_SUNHOLLOW_1: 50,
  TRAINER_GRUNT_SPACE_CENTER_2: 70,
  TRAINER_TIFFANY: 70,
}

function stubBuildUnitSetsForGuardTests(): void {
  vi.mocked(buildUnitSets).mockImplementation(
    (_data, _trainerIds, speciesIds) => ({
      sets: speciesIds.map((species) => [
        {
          species,
          ability: null,
          evs: {},
          moves: [null, null, null, null],
        },
      ]),
      itemsPerFight: speciesIds.map(() => [['ITEM_NONE']]),
      unitScores: speciesIds.map(() => [0]),
    }),
  )
}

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

  it('skips the forced-double fight without includeDoubles', () => {
    const skippedResult = buildRunFixture(data, BASE_TEAM, {
      fightIds: ['TRAINER_TATE_AND_LIZA_1'],
    })
    expect(skippedResult.fixture.fights).toEqual([])
    expect(skippedResult.fightIds).toEqual([])
    expect(skippedResult.skipped).toEqual([
      { fightId: 'TRAINER_TATE_AND_LIZA_1', reason: 'format double' },
    ])
  })

  it('emits the forced-double fight with includeDoubles', () => {
    const doubleResult = buildRunFixture(data, BASE_TEAM, {
      fightIds: ['TRAINER_TATE_AND_LIZA_1'],
      includeDoubles: true,
    })
    expect(doubleResult.skipped).toEqual([])
    expect(doubleResult.fightIds).toEqual(['TRAINER_TATE_AND_LIZA_1'])
    expect(doubleResult.fixture.fights).toHaveLength(1)
    const fight = doubleResult.fixture.fights[0]!
    expect(fight.trainer).toBe('TRAINER_TATE_AND_LIZA_1')
    expect(fight.format).toBe('double')
    expect(fight.kind).toBe('attack')
    expect(fight.lead).toBe(0)
    expect(fight.team).toHaveLength(6)
    for (const member of fight.team) {
      expect(member.moves).toHaveLength(4)
      expect(member.moves.filter((move) => move !== null).length).toBeGreaterThan(0)
    }
  }, 600_000)

  it('skips the two partner multi fights without includeDoubles', () => {
    const skippedResult = buildRunFixture(data, BASE_TEAM, {
      fightIds: MULTI_FIGHT_IDS,
    })
    expect(skippedResult.fixture.fights).toEqual([])
    expect(skippedResult.fightIds).toEqual([])
    expect(skippedResult.skipped).toEqual(
      MULTI_FIGHT_IDS.map((fightId) => ({ fightId, reason: 'format multi_2_vs_2' })),
    )
  })

  it('emits the two partner multi fights with includeDoubles', () => {
    const multiResult = buildRunFixture(data, BASE_TEAM, {
      fightIds: MULTI_FIGHT_IDS,
      includeDoubles: true,
    })
    expect(multiResult.skipped).toEqual([])
    expect(multiResult.fightIds).toEqual(MULTI_FIGHT_IDS)
    expect(multiResult.fixture.fights.map((fight) => fight.trainer)).toEqual(MULTI_FIGHT_IDS)
    expect(multiResult.fixture.fights).toHaveLength(MULTI_FIGHT_IDS.length)
    for (const fight of multiResult.fixture.fights) {
      expect(fight.format).toBe('multi')
      expect(fight.kind).toBe('attack')
      expect(fight.lead).toBe(0)
      expect(fight.team).toHaveLength(6)
      const row = rows.find((candidate) => candidate.fightId === fight.trainer)!
      expect(row.warnings).toEqual([])
      expect(fight.team.map((member) => member.species)).toEqual(row.species)
      for (const member of fight.team) {
        expect(member.moves).toHaveLength(4)
        expect(member.moves.filter((move) => move !== null).length).toBeGreaterThan(0)
      }
    }
  }, 600_000)

  it('finishes one comparison game on the emitted Maxie multi fight', () => {
    const multiResult = buildRunFixture(data, BASE_TEAM, {
      fightIds: ['TRAINER_MAXIE_MOSSDEEP'],
      includeDoubles: true,
    })
    expect(multiResult.skipped).toEqual([])
    const fight = multiResult.fixture.fights[0]!
    expect(fight.format).toBe('multi')
    const setup = buildFightSetup(data, fight)
    expect(setup.fightSpec.format.partner).toBeDefined()
    const record = playComparisonGame(setup, 'role', gameSeed(0, 1))
    expect(record.won === true || record.won === false).toBe(true)
    expect(['WON', 'LOST']).toContain(record.outcome)
  }, 600_000)

  it('does not add a format key to a single fight with includeDoubles', () => {
    const singleResult = buildRunFixture(data, BASE_TEAM, {
      fightIds: [E4_FIGHT_IDS[0]!],
      includeDoubles: true,
    })
    expect(singleResult.skipped).toEqual([])
    expect(singleResult.fixture.fights).toHaveLength(1)
    const fight = singleResult.fixture.fights[0]!
    expect('format' in fight).toBe(false)
  }, 600_000)

  it('throws on a fight id that is not in FIGHTS', () => {
    expect(() =>
      buildRunFixture(data, BASE_TEAM, { fightIds: ['TRAINER_NOT_A_REAL_FIGHT'] }),
    ).toThrow(/unknown fight id TRAINER_NOT_A_REAL_FIGHT/)
  })

  it('keeps the default built set at the unchanged 30 fights', () => {
    vi.mocked(buildUnitSets).mockClear()
    stubBuildUnitSetsForGuardTests()
    try {
      const built = buildRunFixture(data, BASE_TEAM)
      expect(built.fightIds).toHaveLength(30)
      expect(built.fixture.fights).toHaveLength(30)
      expect(vi.mocked(buildUnitSets)).toHaveBeenCalledTimes(30)
      for (const id of [...DEFERRED_SINGLE_IDS, ...DEFERRED_CHAIN_IDS, ...EXCLUDED_IDS]) {
        expect(built.fightIds).not.toContain(id)
      }
      expect(built.skipped).toEqual([
        { fightId: 'TRAINER_MAY_ROUTE_103_TORCHIC', reason: 'deferred' },
        { fightId: 'TRAINER_TATE_AND_LIZA_1', reason: 'format double' },
        { fightId: 'TRAINER_JUAN_1', reason: 'format tag' },
        { fightId: 'TRAINER_COURTNEY_METEOR_FALLS', reason: 'format multi_2_vs_2' },
        { fightId: 'TRAINER_GRUNT_SUNHOLLOW_1', reason: 'deferred' },
        { fightId: 'TRAINER_GRUNT_SPACE_CENTER_2', reason: 'deferred' },
        { fightId: 'TRAINER_MAXIE_MOSSDEEP', reason: 'format multi_2_vs_2' },
        { fightId: 'TRAINER_WALLY_VR_1', reason: 'excluded' },
        { fightId: 'TRAINER_WALLY_VR_2', reason: 'excluded' },
        { fightId: 'TRAINER_TIFFANY', reason: 'deferred' },
        { fightId: 'TRAINER_BRIDGET', reason: 'deferred' },
        { fightId: 'TRAINER_DAPHNE', reason: 'deferred' },
        { fightId: 'TRAINER_OLIVIA', reason: 'deferred' },
      ])
    } finally {
      vi.mocked(buildUnitSets).mockImplementation(realBuildUnitSets)
      vi.mocked(buildUnitSets).mockClear()
    }
  }, 60_000)

  it('adds the four deferred singles with includeDeferred and keeps chain/excluded rows skipped', () => {
    vi.mocked(buildUnitSets).mockClear()
    stubBuildUnitSetsForGuardTests()
    try {
      const built = buildRunFixture(data, BASE_TEAM, { includeDeferred: true })
      expect(built.fightIds).toHaveLength(34)
      expect(built.fixture.fights).toHaveLength(34)
      for (const id of DEFERRED_SINGLE_IDS) {
        expect(built.fightIds).toContain(id)
      }
      for (const id of [...DEFERRED_CHAIN_IDS, ...EXCLUDED_IDS]) {
        expect(built.fightIds).not.toContain(id)
      }
      expect(built.skipped).toEqual([
        { fightId: 'TRAINER_TATE_AND_LIZA_1', reason: 'format double' },
        { fightId: 'TRAINER_JUAN_1', reason: 'format tag' },
        { fightId: 'TRAINER_COURTNEY_METEOR_FALLS', reason: 'format multi_2_vs_2' },
        { fightId: 'TRAINER_MAXIE_MOSSDEEP', reason: 'format multi_2_vs_2' },
        { fightId: 'TRAINER_WALLY_VR_1', reason: 'excluded' },
        { fightId: 'TRAINER_WALLY_VR_2', reason: 'excluded' },
        { fightId: 'TRAINER_BRIDGET', reason: 'deferred chain' },
        { fightId: 'TRAINER_DAPHNE', reason: 'deferred chain' },
        { fightId: 'TRAINER_OLIVIA', reason: 'deferred chain' },
      ])
      for (const id of DEFERRED_SINGLE_IDS) {
        const call = vi.mocked(buildUnitSets).mock.calls.find((args) => args[1][0] === id)
        expect(call, `expected a buildUnitSets call for ${id}`).toBeDefined()
        expect(call![4]).toEqual({ levelCaps: { [id]: DEFERRED_CAPS[id] } })
      }
    } finally {
      vi.mocked(buildUnitSets).mockImplementation(realBuildUnitSets)
      vi.mocked(buildUnitSets).mockClear()
    }
  }, 60_000)

  it('builds deferred singles for real with includeDeferred, using their derived level', () => {
    const baseTeam = ['SPECIES_MARILL']
    const rows = deriveRunTeams(data, baseTeam)
    for (const id of DEFERRED_SINGLE_IDS) {
      const row = rows.find((candidate) => candidate.fightId === id)
      expect(row, `missing run row ${id}`).toBeDefined()
      expect(row!.status).toBe('deferred')
      expect(row!.cap).toBe(DEFERRED_CAPS[id])
    }

    const skippedByDefault = buildRunFixture(data, baseTeam, { fightIds: [...DEFERRED_SINGLE_IDS] })
    expect(skippedByDefault.fightIds).toEqual([])
    expect(skippedByDefault.skipped).toEqual(
      DEFERRED_SINGLE_IDS.map((id) => ({ fightId: id, reason: 'deferred' })),
    )

    const built = buildRunFixture(data, baseTeam, {
      fightIds: [...DEFERRED_SINGLE_IDS],
      includeDeferred: true,
    })
    expect(built.skipped).toEqual([])
    expect(built.fightIds).toEqual([...DEFERRED_SINGLE_IDS])
    expect(built.fixture.fights.map((fight) => fight.trainer)).toEqual([...DEFERRED_SINGLE_IDS])
    for (const fight of built.fixture.fights) {
      const row = rows.find((candidate) => candidate.fightId === fight.trainer)!
      expect(fight.team.map((member) => member.species)).toEqual(row.species)
      for (const member of fight.team) {
        expect(member.moves).toHaveLength(4)
        expect(member.moves.filter((move) => move !== null).length).toBeGreaterThan(0)
      }
    }
  }, 600_000)
})

describe('parseRunFixtureArgs', () => {
  it('requires --species and --out with a usage string', () => {
    expect(() => parseRunFixtureArgs(['--out', 'x.json'])).toThrow(/Usage:/)
    expect(() => parseRunFixtureArgs(['--species', 'A,B,C,D,E,F'])).toThrow(/Usage:/)
  })

  it('parses --include-deferred without consuming another flag as its value', () => {
    expect(
      parseRunFixtureArgs([
        '--include-deferred',
        '--species',
        'SPECIES_MARILL,SPECIES_SUDOWOODO,SPECIES_POLITOED,SPECIES_HOPPIP,SPECIES_AIPOM,SPECIES_SUNKERN',
        '--out',
        'out.json',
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
      includeDeferred: true,
    })
  })

  it('parses --include-doubles as a boolean flag', () => {
    expect(
      parseRunFixtureArgs([
        '--include-doubles',
        '--species',
        'SPECIES_MARILL,SPECIES_SUDOWOODO,SPECIES_POLITOED,SPECIES_HOPPIP,SPECIES_AIPOM,SPECIES_SUNKERN',
        '--out',
        'out.json',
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
      includeDoubles: true,
    })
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
