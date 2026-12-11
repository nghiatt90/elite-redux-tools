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
import { playTrialGame, type TrialGameJob, type TrialGameResult } from './driver/trialSolve'
import {
  createTrialWorkerPool,
  parseTrialArgs,
  type TrialWorker,
} from './driver/trialSolveCli'

const REPO = resolve(import.meta.dirname, '../../../../')
const fixture = JSON.parse(
  readFileSync(resolve(REPO, 'docs/battle-sim/role-policy-test-fights.json'), 'utf8'),
) as PolicyComparisonFixture
const data = loadSimData()
const FIGHT4 = fixture.fights[4]!

type FakeListener = (arg: unknown) => void

/** A worker the pool can drive without a thread. `autoReply` answers every
 * posted job with a won result. */
class FakeWorker implements TrialWorker {
  private readonly listeners = new Map<string, Set<FakeListener>>()
  private readonly autoReply: boolean

  constructor(options: { autoReply?: boolean } = {}) {
    this.autoReply = options.autoReply ?? false
  }

  on(event: 'message', listener: (message: { id: number; result: TrialGameResult }) => void): void
  on(event: 'error', listener: (err: Error) => void): void
  on(event: 'exit', listener: (code: number) => void): void
  on(event: string, listener: (arg: never) => void): void {
    const set = this.listeners.get(event) ?? new Set<FakeListener>()
    set.add(listener as FakeListener)
    this.listeners.set(event, set)
  }

  off(event: 'message', listener: (message: { id: number; result: TrialGameResult }) => void): void
  off(event: 'error', listener: (err: Error) => void): void
  off(event: 'exit', listener: (code: number) => void): void
  off(event: string, listener: (arg: never) => void): void {
    this.listeners.get(event)?.delete(listener as FakeListener)
  }

  postMessage(message: { id: number; job: TrialGameJob }): void {
    if (!this.autoReply) return
    this.emit('message', {
      id: message.id,
      result: { won: true, remainingFoeHp: 0, fitness: 2, seconds: 1 },
    })
  }

  terminate(): Promise<void> {
    return Promise.resolve()
  }

  emit(event: 'message' | 'error' | 'exit', arg: unknown): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(arg)
  }
}

function anyJob(): TrialGameJob {
  return {
    fight: FIGHT4,
    player: { kind: 'expectimax', options: DEFAULT_EXPECTIMAX, lead: FIGHT4.lead },
    seed: 1,
  }
}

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

  it('(e) a worker that exits while idle fails the next job instead of hanging', async () => {
    const fakes: FakeWorker[] = []
    const pool = createTrialWorkerPool(1, () => {
      const fake = new FakeWorker()
      fakes.push(fake)
      return fake
    })

    // The worker dies with nothing running: it must leave the free list rather
    // than be handed the next job, which would never be answered.
    fakes[0]!.emit('exit', 0)
    await expect(pool.evaluate([anyJob()])).rejects.toThrow(/no live workers/)
  })

  it('(f) acquire rejects once every worker is dead', async () => {
    const fakes: FakeWorker[] = []
    const pool = createTrialWorkerPool(2, () => {
      const fake = new FakeWorker()
      fakes.push(fake)
      return fake
    })

    fakes[0]!.emit('exit', 0)
    fakes[1]!.emit('exit', 1)
    await expect(pool.acquire()).rejects.toThrow(/no live workers/)
  })

  it('(g) a live worker still answers jobs after another worker dies', async () => {
    const fakes: FakeWorker[] = []
    const pool = createTrialWorkerPool(2, () => {
      const fake = new FakeWorker({ autoReply: true })
      fakes.push(fake)
      return fake
    })

    // One idle worker exits; the other keeps serving.
    fakes[0]!.emit('exit', 0)
    const results = await pool.evaluate([anyJob(), anyJob()])
    expect(results.map((r) => r.won)).toEqual([true, true])
  })

  it('(h) --fixed-team and --ga-max-generations reach TrialInputs, which default to undefined', () => {
    const base = [
      '--trainers',
      'TRAINER_GLACIA',
      '--species',
      'S1,S2,S3,S4,S5,S6',
      '--kind',
      'stall',
      '--outdir',
      '/tmp/out',
      '--c-reserve',
      '300',
    ]

    const parsed = parseTrialArgs([
      ...base,
      '--fixed-team',
      'TRAINER_GLACIA-stall',
      '--ga-max-generations',
      '7',
    ])
    expect(parsed.fixedTeam).toBe('TRAINER_GLACIA-stall')
    expect(parsed.gaMaxGenerations).toBe(7)

    // Neither flag: the runner keeps its own defaults (10 normal, none fixed),
    // so the parser must not invent a cap.
    const defaults = parseTrialArgs(base)
    expect(defaults.fixedTeam).toBeUndefined()
    expect(defaults.gaMaxGenerations).toBeUndefined()
    expect('gaMaxGenerations' in defaults).toBe(false)

    expect(() => parseTrialArgs([...base, '--ga-max-generations', '-1'])).toThrow(
      /ga-max-generations/,
    )
    expect(() => parseTrialArgs([...base, '--ga-max-generations', '1.5'])).toThrow(
      /ga-max-generations/,
    )
  })
})
