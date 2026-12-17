/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { distillFixture } from './distillPlaybook'
import { loadSimData } from './loadSimData'
import { gameSeed, type PolicyComparisonFixture } from './policyComparison'

const h = vi.hoisted(() => ({
  seeds: [] as number[],
  play: null as null | ((setup: unknown, seed: number, options: unknown) => unknown),
}))

vi.mock('./evalFixture', async (importOriginal) => {
  const orig = await importOriginal<typeof import('./evalFixture')>()
  return {
    ...orig,
    playRoleFixtureGame: (
      setup: Parameters<typeof orig.playRoleFixtureGame>[0],
      seed: number,
      options?: Parameters<typeof orig.playRoleFixtureGame>[2],
    ) => {
      h.seeds.push(seed)
      return (h.play ?? orig.playRoleFixtureGame)(setup, seed, options)
    },
  }
})

const FIXTURE_PATH = resolve(
  import.meta.dirname,
  '../../../../../docs/battle-sim/role-policy-test-fights.json',
)
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as PolicyComparisonFixture
const data = loadSimData()

beforeEach(() => {
  h.seeds = []
  h.play = null
})

describe('distillFixture train seeds', () => {
  it(
    'defaults match explicit trainGames/trainSeedOffset and do not replay games',
    { timeout: 300_000 },
    () => {
      const base = distillFixture(data, fixture, {
        fixturePath: FIXTURE_PATH,
        games: 2,
        fights: [0],
      })
      expect(h.seeds).toHaveLength(2)
      expect(base.playbook.source).toBe(
        `fixture=${FIXTURE_PATH} games=2 seedOffset=0`,
      )

      h.seeds = []
      const explicit = distillFixture(data, fixture, {
        fixturePath: FIXTURE_PATH,
        games: 2,
        fights: [0],
        trainGames: 2,
        trainSeedOffset: 0,
      })
      expect(h.seeds).toHaveLength(2)
      expect(explicit.playbook).toEqual(base.playbook)
      expect(explicit.fights).toEqual(base.fights)
      expect(explicit.playbook.source).toBe(base.playbook.source)
    },
  )

  it(
    'distils on train seeds and scores roleGames on eval seeds',
    { timeout: 300_000 },
    () => {
      h.play = () => ({ won: true })
      const result = distillFixture(data, fixture, {
        fixturePath: FIXTURE_PATH,
        games: 2,
        fights: [0],
        trainGames: 3,
        trainSeedOffset: 5000,
      })
      expect(h.seeds).toEqual([
        gameSeed(5000, 1),
        gameSeed(5000, 2),
        gameSeed(5000, 3),
        gameSeed(0, 1),
        gameSeed(0, 2),
      ])
      const fight = result.fights[0]!
      expect(fight.roleGames).toBe(2)
      expect(fight.roleWins).toBe(2)
      expect(result.playbook.source).toContain('trainGames=3')
      expect(result.playbook.source).toContain('trainSeedOffset=5000')
    },
  )
})
