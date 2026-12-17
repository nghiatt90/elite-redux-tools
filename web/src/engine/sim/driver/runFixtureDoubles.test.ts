/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'
import { loadSimData } from './loadSimData'
import { buildRunFixture } from './runFixture'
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

describe('buildRunFixture', () => {
  it('emits the forced-double fight with includeDoubles', () => {
    const doubleResult = buildRunFixture(data, BASE_TEAM, {
      fightIds: ['TRAINER_TATE_AND_LIZA_1'],
      includeDoubles: true,
      setBuilder: stubUnitSets,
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
})
