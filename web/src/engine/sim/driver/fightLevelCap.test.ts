/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it, vi } from 'vitest'
import { loadSimData } from './loadSimData'
import { buildFightSetup, type PolicyComparisonFight } from './policyComparison'
import { buildRunFixture, type RunFixtureResult } from './runFixture'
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

function stubBuildUnitSets(): void {
  vi.mocked(buildUnitSets).mockImplementation((_data, _trainerIds, speciesIds) => ({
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
  }))
}

function buildWithStub(
  options: Parameters<typeof buildRunFixture>[2],
): RunFixtureResult {
  stubBuildUnitSets()
  try {
    return buildRunFixture(data, BASE_TEAM, options)
  } finally {
    vi.mocked(buildUnitSets).mockImplementation(realBuildUnitSets)
    vi.mocked(buildUnitSets).mockClear()
  }
}

describe('deferred fixture fights carry their level cap into buildFightSetup', () => {
  it('sets levelCap on a deferred fight and resolves the same cap in buildFightSetup', () => {
    const built = buildWithStub({
      includeDeferred: true,
      fightIds: ['TRAINER_TIFFANY'],
    })
    expect(built.skipped).toEqual([])
    expect(built.fightIds).toEqual(['TRAINER_TIFFANY'])
    const fight = built.fixture.fights[0]!
    expect(fight.trainer).toBe('TRAINER_TIFFANY')
    expect(typeof fight.levelCap).toBe('number')
    expect(fight.levelCap).toBe(70)

    const setup = buildFightSetup(data, fight)
    expect(setup.levelCap).toBe(fight.levelCap)
    expect(setup.levelCap).toBe(70)
  })

  it('leaves a placed fight without levelCap and resolves it via levelCapForTrainer', () => {
    const built = buildWithStub({ fightIds: ['TRAINER_SIDNEY'] })
    expect(built.skipped).toEqual([])
    const fight = built.fixture.fights[0]!
    expect(fight.trainer).toBe('TRAINER_SIDNEY')
    expect('levelCap' in fight).toBe(false)
    expect(buildFightSetup(data, fight).levelCap).toBe(80)
  })

  it('still throws no level cap for a deferred trainer without levelCap', () => {
    const built = buildWithStub({
      includeDeferred: true,
      fightIds: ['TRAINER_TIFFANY'],
    })
    const fight = built.fixture.fights[0]!
    const withoutCap: PolicyComparisonFight = {
      trainer: fight.trainer,
      kind: fight.kind,
      lead: fight.lead,
      team: fight.team,
    }
    expect(() => buildFightSetup(data, withoutCap)).toThrow(
      'buildFightSetup: no level cap for TRAINER_TIFFANY',
    )
  })

  it('ignores a non-finite levelCap and still throws for a deferred trainer', () => {
    const built = buildWithStub({
      includeDeferred: true,
      fightIds: ['TRAINER_TIFFANY'],
    })
    const fight = built.fixture.fights[0]!
    expect(() => buildFightSetup(data, { ...fight, levelCap: Number.NaN })).toThrow(
      /no level cap for TRAINER_TIFFANY/,
    )
    expect(() =>
      buildFightSetup(data, { ...fight, levelCap: Number.POSITIVE_INFINITY }),
    ).toThrow(/no level cap for TRAINER_TIFFANY/)
  })
})
