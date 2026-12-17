/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'
import { loadSimData } from './loadSimData'
import { buildFightSetup, gameSeed, playComparisonGame } from './policyComparison'
import { deriveRunTeams } from './runTeam'
import { buildRunFixture, type RunFixtureResult } from './runFixture'
import { stubUnitSets } from './stubUnitSets'

const data = loadSimData()

const BASE_TEAM = [
  'SPECIES_MARILL',
  'SPECIES_SUDOWOODO',
  'SPECIES_POLITOED',
  'SPECIES_HOPPIP',
  'SPECIES_AIPOM',
  'SPECIES_SUNKERN',
] as const

// In FIGHTS order: Courtney (Meteor Falls) precedes Maxie (Mossdeep).
const MULTI_FIGHT_IDS = [
  'TRAINER_COURTNEY_METEOR_FALLS',
  'TRAINER_MAXIE_MOSSDEEP',
] as const

describe('buildRunFixture', () => {
  const rows = deriveRunTeams(data, BASE_TEAM)
  let multiResult: RunFixtureResult | undefined

  // The multi build is the expensive part; the Maxie comparison test reuses it
  // instead of rebuilding the Maxie set search a second time.
  function getMultiResult(): RunFixtureResult {
    multiResult ??= buildRunFixture(data, BASE_TEAM, {
      fightIds: MULTI_FIGHT_IDS,
      includeDoubles: true,
      setBuilder: stubUnitSets,
    })
    return multiResult
  }

  it('emits the two partner multi fights with includeDoubles', () => {
    const result = getMultiResult()
    expect(result.skipped).toEqual([])
    expect(result.fightIds).toEqual(MULTI_FIGHT_IDS)
    expect(result.fixture.fights.map((fight) => fight.trainer)).toEqual(MULTI_FIGHT_IDS)
    expect(result.fixture.fights).toHaveLength(MULTI_FIGHT_IDS.length)
    for (const fight of result.fixture.fights) {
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
    const result = getMultiResult()
    expect(result.skipped).toEqual([])
    const fight = result.fixture.fights.find((f) => f.trainer === 'TRAINER_MAXIE_MOSSDEEP')!
    expect(fight).toBeDefined()
    expect(fight.format).toBe('multi')
    const setup = buildFightSetup(data, fight)
    expect(setup.fightSpec.format.partner).toBeDefined()
    const record = playComparisonGame(setup, 'role', gameSeed(0, 1))
    expect(record.won === true || record.won === false).toBe(true)
    expect(['WON', 'LOST']).toContain(record.outcome)
  }, 600_000)
})
