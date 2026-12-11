// Command line entry for the time-capped trial runner.
//
//   node trialSolveCli.mjs --trainers TRAINER_A,TRAINER_B --species S1,S2,S3,S4,S5,S6 \
//     --kind attack|stall --outdir DIR --c-reserve SECONDS [--cap 5400] [--workers 8] \
//     [--seed 1] [--max-utility 1] [--ga-share 0.5] \
//     [--fixed-team TRAINER_GLACIA-stall] [--ga-max-generations N]

import * as fs from 'node:fs'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { loadSimData } from './loadSimData'
import {
  runTrial,
  writeTrialOutput,
  type TrialGameJob,
  type TrialGameResult,
  type TrialInputs,
  type TrialKind,
} from './trialSolve'

const USAGE =
  'Usage: trialSolveCli --trainers T1,T2 --species S1,S2,S3,S4,S5,S6 --kind attack|stall --outdir DIR --c-reserve SEC [--cap 5400] [--workers 8] [--seed 1] [--max-utility 1] [--ga-share 0.5] [--fixed-team KEY] [--ga-max-generations N]'

function parseNumberFlag(raw: string, flag: string): number {
  if (raw.trim() === '') throw new Error(`${USAGE}\nInvalid ${flag}: "${raw}"`)
  const n = Number(raw)
  if (!Number.isFinite(n)) throw new Error(`${USAGE}\nInvalid ${flag}: "${raw}"`)
  return n
}

function parseListFlag(raw: string, flag: string): string[] {
  const parts = raw.split(',').map((s) => s.trim())
  if (parts.length === 0 || parts.some((s) => s.length === 0)) {
    throw new Error(`${USAGE}\nInvalid ${flag}: "${raw}"`)
  }
  return parts
}

export function parseTrialArgs(argv: readonly string[]): TrialInputs & { outdir: string } {
  const flags = new Map<string, string>()
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (!token.startsWith('--')) {
      throw new Error(`${USAGE}\nUnexpected argument: ${token}`)
    }
    const name = token.slice(2)
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`${USAGE}\nMissing value for --${name}`)
    }
    flags.set(name, value)
    i++
  }

  const allowedFlags = new Set([
    'trainers',
    'species',
    'kind',
    'outdir',
    'cap',
    'c-reserve',
    'workers',
    'seed',
    'max-utility',
    'ga-share',
    'fixed-team',
    'ga-max-generations',
  ])
  for (const key of flags.keys()) {
    if (!allowedFlags.has(key)) {
      throw new Error(`${USAGE}\nUnknown flag: --${key}`)
    }
  }

  const requireFlag = (name: string): string => {
    const val = flags.get(name)
    if (val === undefined || val === '') {
      throw new Error(`${USAGE}\nMissing required flag: --${name}`)
    }
    return val
  }

  const trainers = parseListFlag(requireFlag('trainers'), '--trainers')
  const species = parseListFlag(requireFlag('species'), '--species')
  if (species.length !== 6) {
    throw new Error(`${USAGE}\n--species must list exactly 6 species (got ${species.length})`)
  }

  const kindRaw = requireFlag('kind')
  if (kindRaw !== 'attack' && kindRaw !== 'stall') {
    throw new Error(`${USAGE}\nInvalid --kind: "${kindRaw}" (expected attack or stall)`)
  }
  const kind: TrialKind = kindRaw

  const outdir = requireFlag('outdir')
  const cReserve = parseNumberFlag(requireFlag('c-reserve'), '--c-reserve')
  if (cReserve < 0) {
    throw new Error(`${USAGE}\n--c-reserve must be >= 0`)
  }

  const cap = flags.has('cap') ? parseNumberFlag(flags.get('cap')!, '--cap') : 5400
  if (cap <= 0) {
    throw new Error(`${USAGE}\n--cap must be > 0`)
  }

  const workers = flags.has('workers') ? parseNumberFlag(flags.get('workers')!, '--workers') : 8
  if (!Number.isInteger(workers) || workers < 1) {
    throw new Error(`${USAGE}\n--workers must be an integer >= 1`)
  }

  const seed = flags.has('seed') ? parseNumberFlag(flags.get('seed')!, '--seed') : 1
  if (!Number.isInteger(seed)) {
    throw new Error(`${USAGE}\n--seed must be an integer`)
  }

  const maxUtility = flags.has('max-utility')
    ? parseNumberFlag(flags.get('max-utility')!, '--max-utility')
    : 1
  if (maxUtility < 0) {
    throw new Error(`${USAGE}\n--max-utility must be >= 0`)
  }

  const gaShare = flags.has('ga-share') ? parseNumberFlag(flags.get('ga-share')!, '--ga-share') : 0.5
  if (gaShare < 0 || gaShare > 1) {
    throw new Error(`${USAGE}\n--ga-share must be in [0, 1]`)
  }

  const fixedTeam = flags.get('fixed-team')
  if (fixedTeam !== undefined && fixedTeam.trim() === '') {
    throw new Error(`${USAGE}\nInvalid --fixed-team: "${fixedTeam}"`)
  }

  // Absent means "use the runner's default cap": 10 for a normal run, none for
  // a fixed-team run. Do not default it here.
  const gaMaxGenerations = flags.has('ga-max-generations')
    ? parseNumberFlag(flags.get('ga-max-generations')!, '--ga-max-generations')
    : undefined
  if (gaMaxGenerations !== undefined && (!Number.isInteger(gaMaxGenerations) || gaMaxGenerations < 0)) {
    throw new Error(`${USAGE}\n--ga-max-generations must be an integer >= 0`)
  }

  return {
    trainers,
    species,
    kind,
    outdir,
    cap,
    cReserve,
    workers,
    seed,
    maxUtility,
    gaShare,
    ...(fixedTeam !== undefined ? { fixedTeam } : {}),
    ...(gaMaxGenerations !== undefined ? { gaMaxGenerations } : {}),
  }
}

/** The slice of a Node worker the trial pool needs, so a test can supply a
 * fake without spawning a thread. */
export interface TrialWorker {
  on(event: 'message', listener: (message: { id: number; result: TrialGameResult }) => void): unknown
  on(event: 'error', listener: (err: Error) => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
  off(event: 'message', listener: (message: { id: number; result: TrialGameResult }) => void): unknown
  off(event: 'error', listener: (err: Error) => void): unknown
  off(event: 'exit', listener: (code: number) => void): unknown
  postMessage(message: { id: number; job: TrialGameJob }): void
  terminate?(): Promise<unknown> | unknown
}

export interface TrialWorkerPool {
  evaluate(jobs: TrialGameJob[]): Promise<TrialGameResult[]>
  acquire(): Promise<TrialWorker>
  release(worker: TrialWorker): void
  terminate(): Promise<void>
}

/**
 * Builds a fixed-size pool over `workerCount` workers. A worker that exits is
 * dropped from the free list, so the next `acquire` never hands out a dead
 * worker; a job already running on it rejects, and once every worker is dead
 * `acquire` rejects rather than waiting forever.
 */
export function createTrialWorkerPool(
  workerCount: number,
  createWorker: () => TrialWorker,
): TrialWorkerPool {
  const live = new Set<TrialWorker>()
  const idle: TrialWorker[] = []
  const waiting: { resolve: () => void; reject: (err: Error) => void }[] = []
  // A worker that exits without emitting 'error' would otherwise leave every
  // job posted to it pending forever. Track the reject handler of every job a
  // worker owns so its 'exit' can fail them all.
  const pendingByWorker = new Map<TrialWorker, Set<(err: Error) => void>>()
  let nextId = 0

  const rejectWaiters = (err: Error): void => {
    while (waiting.length > 0) waiting.shift()!.reject(err)
  }

  const workers = Array.from({ length: workerCount }, () => {
    const worker = createWorker()
    worker.on('exit', (code) => {
      const pending = pendingByWorker.get(worker)
      if (pending && pending.size > 0) {
        const err = new Error(
          `Trial worker exited (code ${code}) with ${pending.size} job(s) still pending`,
        )
        for (const reject of [...pending]) reject(err)
        pending.clear()
        pendingByWorker.delete(worker)
      }
      // Drop a dead worker from the free list so it is never handed the next
      // job. A worker that emitted 'error' and was released back to `idle`
      // lands here too.
      const idleIndex = idle.indexOf(worker)
      if (idleIndex >= 0) idle.splice(idleIndex, 1)
      live.delete(worker)
      if (live.size === 0) rejectWaiters(new Error('Trial worker pool has no live workers'))
    })
    live.add(worker)
    idle.push(worker)
    return worker
  })

  const acquire = async (): Promise<TrialWorker> => {
    for (;;) {
      if (idle.length > 0) {
        const worker = idle.pop()!
        if (live.has(worker)) return worker
        continue
      }
      if (live.size === 0) throw new Error('Trial worker pool has no live workers')
      await new Promise<void>((resolve, reject) => waiting.push({ resolve, reject }))
    }
  }

  const release = (worker: TrialWorker): void => {
    if (!live.has(worker)) {
      if (live.size === 0) rejectWaiters(new Error('Trial worker pool has no live workers'))
      return
    }
    idle.push(worker)
    waiting.shift()?.resolve()
  }

  const evaluate = (jobs: TrialGameJob[]): Promise<TrialGameResult[]> =>
    Promise.all(
      jobs.map(async (job) => {
        const worker = await acquire()
        const id = nextId++
        return new Promise<TrialGameResult>((resolvePromise, reject) => {
          const onExitReject = (err: Error): void => {
            removePending()
            reject(err)
          }
          const removePending = (): void => {
            const pending = pendingByWorker.get(worker)
            if (!pending) return
            pending.delete(onExitReject)
            if (pending.size === 0) pendingByWorker.delete(worker)
          }
          const onMessage = (msg: { id: number; result: TrialGameResult }): void => {
            if (msg.id !== id) return
            worker.off('message', onMessage)
            worker.off('error', onError)
            removePending()
            release(worker)
            resolvePromise(msg.result)
          }
          const onError = (err: Error): void => {
            worker.off('message', onMessage)
            worker.off('error', onError)
            removePending()
            release(worker)
            reject(err)
          }
          let pending = pendingByWorker.get(worker)
          if (!pending) {
            pending = new Set()
            pendingByWorker.set(worker, pending)
          }
          pending.add(onExitReject)
          worker.on('message', onMessage)
          worker.on('error', onError)
          worker.postMessage({ id, job })
        })
      }),
    )

  const terminate = async (): Promise<void> => {
    for (const worker of workers) await worker.terminate?.()
  }

  return { evaluate, acquire, release, terminate }
}

async function main(): Promise<void> {
  const { outdir, ...inputs } = parseTrialArgs(process.argv.slice(2))
  const dataDir = process.env.ER_DATA_DIR ?? resolve(process.cwd(), 'data/v2.65beta')
  const data = loadSimData({ dataDir })

  const workerPath = new URL('./trialWorker.mjs', import.meta.url)
  const pool = createTrialWorkerPool(inputs.workers!, () => new Worker(workerPath))

  try {
    const result = await runTrial(data, inputs, {
      evaluate: pool.evaluate,
      now: () => performance.now() / 1000,
    })
    writeTrialOutput(result, outdir, fs)
    console.log(outdir)
  } finally {
    await pool.terminate()
  }
}

const isMain = (() => {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return import.meta.url === pathToFileURL(realpathSync(resolve(entry))).href
  } catch {
    return import.meta.url === pathToFileURL(resolve(entry)).href
  }
})()

if (isMain) {
  main().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
