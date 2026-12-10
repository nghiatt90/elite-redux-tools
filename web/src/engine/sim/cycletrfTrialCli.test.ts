/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { DEFAULT_EXPECTIMAX, type ExpectimaxOptions } from './driver/expectimax'
import { loadSimData } from './driver/loadSimData'
import {
  buildFightSetup,
  gradedFitness,
  playComparisonGame,
  type PolicyComparisonFixture,
  type PolicyFightSetup,
} from './driver/policyComparison'
import { decodeGenome, handTaggedGenome } from './driver/roleGa'
import { playTrialGame, type TrialGameJob } from './driver/trialSolve'
import { parseTrialArgs } from './driver/trialSolveCli'

const REPO = resolve(import.meta.dirname, '../../../../')
const fixture = JSON.parse(
  readFileSync(resolve(REPO, 'docs/battle-sim/role-policy-test-fights.json'), 'utf8'),
) as PolicyComparisonFixture
const data = loadSimData()
const FIGHT4 = fixture.fights[4]!

describe('cycletrf: trial runner CLI and playTrialGame', () => {
  it('(a) parseTrialArgs parses full flags, applies defaults, and rejects missing/bad flags', () => {
    const full = parseTrialArgs([
      '--trainers',
      'TRAINER_SIDNEY,TRAINER_PHOEBE',
      '--species',
      'S1,S2,S3,S4,S5,S6',
      '--kind',
      'stall',
      '--outdir',
      '/tmp/trial-out',
      '--c-reserve',
      '600',
      '--cap',
      '3600',
      '--workers',
      '4',
      '--seed',
      '7',
      '--max-utility',
      '2',
      '--ga-share',
      '0.25',
    ])
    expect(full).toEqual({
      trainers: ['TRAINER_SIDNEY', 'TRAINER_PHOEBE'],
      species: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'],
      kind: 'stall',
      outdir: '/tmp/trial-out',
      cReserve: 600,
      cap: 3600,
      workers: 4,
      seed: 7,
      maxUtility: 2,
      gaShare: 0.25,
    })

    const withDefaults = parseTrialArgs([
      '--trainers',
      'TRAINER_GLACIA',
      '--species',
      'S1,S2,S3,S4,S5,S6',
      '--kind',
      'attack',
      '--outdir',
      '/tmp/trial-default',
      '--c-reserve',
      '300',
    ])
    expect(withDefaults).toEqual({
      trainers: ['TRAINER_GLACIA'],
      species: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'],
      kind: 'attack',
      outdir: '/tmp/trial-default',
      cReserve: 300,
      cap: 5400,
      workers: 8,
      seed: 1,
      maxUtility: 1,
      gaShare: 0.5,
    })

    const baseArgs = [
      '--trainers',
      'TRAINER_GLACIA',
      '--species',
      'S1,S2,S3,S4,S5,S6',
      '--kind',
      'attack',
      '--outdir',
      '/tmp/out',
      '--c-reserve',
      '300',
    ]

    const withoutFlag = (flag: string): string[] => {
      const idx = baseArgs.indexOf(flag)
      return [...baseArgs.slice(0, idx), ...baseArgs.slice(idx + 2)]
    }

    expect(() => parseTrialArgs(withoutFlag('--kind'))).toThrow(/--kind/)
    expect(() => parseTrialArgs(withoutFlag('--outdir'))).toThrow(/--outdir/)
    expect(() => parseTrialArgs(withoutFlag('--c-reserve'))).toThrow(/--c-reserve/)

    const fiveSpecies = baseArgs.map((v, i) => (baseArgs[i - 1] === '--species' ? 'S1,S2,S3,S4,S5' : v))
    expect(() => parseTrialArgs(fiveSpecies)).toThrow(/6 species/)

    const sevenSpecies = baseArgs.map((v, i) =>
      baseArgs[i - 1] === '--species' ? 'S1,S2,S3,S4,S5,S6,S7' : v,
    )
    expect(() => parseTrialArgs(sevenSpecies)).toThrow(/6 species/)
  })

  it('(b) playTrialGame plays a role job on fixture entry 4 matching playComparisonGame', () => {
    const setup = buildFightSetup(data, FIGHT4)
    const genome = handTaggedGenome(setup)
    const seed = 1
    const job: TrialGameJob = {
      fight: FIGHT4,
      player: { kind: 'role', genome },
      seed,
    }

    const result = playTrialGame(data, job)
    const expected = playComparisonGame(setup, 'role', seed, {
      ...decodeGenome(genome),
      maxTurns: 200,
    })

    expect(result.seconds).toBeGreaterThan(0)
    expect(result.remainingFoeHp).toBeGreaterThanOrEqual(0)
    expect(result.remainingFoeHp).toBeLessThanOrEqual(6)
    expect(result.won).toBe(expected.won)
    expect(result.fitness).toBeCloseTo(gradedFitness(expected), 10)
  })

  it('(c) playTrialGame plays a depth-1 expectimax job on fixture entry 4', () => {
    const options: ExpectimaxOptions = {
      ...DEFAULT_EXPECTIMAX,
      depth: 1,
      preserveSlot: 0,
      preserveWeight: 1,
    }
    const job: TrialGameJob = {
      fight: FIGHT4,
      player: { kind: 'expectimax', options, lead: FIGHT4.lead },
      seed: 1,
    }

    const result = playTrialGame(data, job)
    expect(typeof result.won).toBe('boolean')
    expect(result.seconds).toBeGreaterThan(0)
    expect(result.remainingFoeHp).toBeGreaterThanOrEqual(0)
    expect(result.remainingFoeHp).toBeLessThanOrEqual(6)
    expect(Number.isFinite(result.fitness)).toBe(true)
  })

  it('(d) setup cache builds a fight setup once for two jobs on the same fight', () => {
    const setup = buildFightSetup(data, FIGHT4)
    const genome = handTaggedGenome(setup)
    const cache = new Map<string, PolicyFightSetup>()
    const setSpy = vi.spyOn(cache, 'set')
    const getSpy = vi.spyOn(cache, 'get')

    playTrialGame(data, { fight: FIGHT4, player: { kind: 'role', genome }, seed: 1 }, cache)
    const cachedSetup = cache.get(JSON.stringify(FIGHT4))
    expect(cachedSetup).toBeDefined()
    expect(setSpy).toHaveBeenCalledTimes(1)

    playTrialGame(data, { fight: FIGHT4, player: { kind: 'role', genome }, seed: 2 }, cache)
    expect(cache.size).toBe(1)
    expect(setSpy).toHaveBeenCalledTimes(1)
    expect(getSpy).toHaveBeenCalledTimes(3)
    expect(cache.get(JSON.stringify(FIGHT4))).toBe(cachedSetup)
  })
})
