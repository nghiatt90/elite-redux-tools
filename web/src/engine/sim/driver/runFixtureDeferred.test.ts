/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'
import { loadSimData } from './loadSimData'
import { deriveRunTeams } from './runTeam'
import { buildRunFixture } from './runFixture'
import { lastStubOptions, stubUnitSets } from './stubUnitSets'

const data = loadSimData()

const DEFERRED_SINGLE_IDS = [
  'TRAINER_MAY_ROUTE_103_TORCHIC',
  'TRAINER_GRUNT_SUNHOLLOW_1',
  'TRAINER_GRUNT_SPACE_CENTER_2',
  'TRAINER_TIFFANY',
] as const

const DEFERRED_CAPS: Record<(typeof DEFERRED_SINGLE_IDS)[number], number> = {
  TRAINER_MAY_ROUTE_103_TORCHIC: 16,
  TRAINER_GRUNT_SUNHOLLOW_1: 50,
  TRAINER_GRUNT_SPACE_CENTER_2: 70,
  TRAINER_TIFFANY: 70,
}

describe('buildRunFixture', () => {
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
      setBuilder: stubUnitSets,
    })
    expect(built.skipped).toEqual([])
    expect(built.fightIds).toEqual([...DEFERRED_SINGLE_IDS])
    expect(built.fixture.fights.map((fight) => fight.trainer)).toEqual([...DEFERRED_SINGLE_IDS])
    for (const fight of built.fixture.fights) {
      const row = rows.find((candidate) => candidate.fightId === fight.trainer)!
      expect(fight.levelCap).toBe(DEFERRED_CAPS[fight.trainer as keyof typeof DEFERRED_CAPS])
      expect(fight.team.map((member) => member.species)).toEqual(row.species)
      for (const member of fight.team) {
        expect(member.moves).toHaveLength(4)
        expect(member.moves.filter((move) => move !== null).length).toBeGreaterThan(0)
      }
    }
  }, 600_000)

  it('builds one deferred single with the real set builder', () => {
    const built = buildRunFixture(data, ['SPECIES_MARILL'], {
      fightIds: ['TRAINER_MAY_ROUTE_103_TORCHIC'],
      includeDeferred: true,
    })
    expect(built.skipped).toEqual([])
    expect(built.fixture.fights).toHaveLength(1)
    const fight = built.fixture.fights[0]!
    expect(fight.trainer).toBe('TRAINER_MAY_ROUTE_103_TORCHIC')
    expect(fight.levelCap).toBe(16)
    for (const member of fight.team) {
      expect(member.moves).toHaveLength(4)
      expect(member.moves.filter((move) => move !== null).length).toBeGreaterThan(0)
    }
  }, 600_000)

  it('passes the deferred row level cap to the set builder', () => {
    const built = buildRunFixture(data, ['SPECIES_MARILL'], {
      fightIds: ['TRAINER_GRUNT_SUNHOLLOW_1'],
      includeDeferred: true,
      setBuilder: stubUnitSets,
    })
    expect(built.skipped).toEqual([])
    expect(built.fightIds).toEqual(['TRAINER_GRUNT_SUNHOLLOW_1'])
    expect(lastStubOptions?.levelCaps).toEqual({ TRAINER_GRUNT_SUNHOLLOW_1: 50 })
  })
})
