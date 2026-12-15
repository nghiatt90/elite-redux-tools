// Command line entry for evaluating a C-bridge fixture with the TS role policy.
//
//   node evalFixtureCli.mjs --fixture PATH --out PATH [--games N=10] \
//     [--fights 0,3,5] [--seed-offset K=0] [--log-dir PATH] [--log-games N=1]

import * as fs from 'node:fs'
import { realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { evalFixture } from './evalFixture'
import { loadSimData } from './loadSimData'
import type { PolicyComparisonFixture } from './policyComparison'

const USAGE =
  'Usage: evalFixtureCli --fixture PATH --out PATH [--games N=10] [--fights 0,3,5] [--seed-offset K=0] [--log-dir PATH] [--log-games N=1]'

function parseNumberFlag(raw: string, flag: string): number {
  if (raw.trim() === '') throw new Error(`${USAGE}\nInvalid ${flag}: "${raw}"`)
  const n = Number(raw)
  if (!Number.isFinite(n)) throw new Error(`${USAGE}\nInvalid ${flag}: "${raw}"`)
  return n
}

function parseIndexList(raw: string, flag: string): number[] {
  const parts = raw.split(',').map((s) => s.trim())
  if (parts.length === 0 || parts.some((s) => s.length === 0)) {
    throw new Error(`${USAGE}\nInvalid ${flag}: "${raw}"`)
  }
  return parts.map((part) => {
    const n = Number(part)
    if (!Number.isInteger(n) || n < 0) {
      throw new Error(`${USAGE}\nInvalid ${flag}: "${raw}"`)
    }
    return n
  })
}

export interface EvalFixtureArgs {
  fixture: string
  out: string
  games: number
  fights?: number[]
  seedOffset: number
  logDir?: string
  logGames?: number
}

export function parseEvalFixtureArgs(argv: readonly string[]): EvalFixtureArgs {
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
    'fixture',
    'out',
    'games',
    'fights',
    'seed-offset',
    'log-dir',
    'log-games',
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

  const fixture = requireFlag('fixture')
  const out = requireFlag('out')

  const games = flags.has('games') ? parseNumberFlag(flags.get('games')!, '--games') : 10
  if (!Number.isInteger(games) || games < 1) {
    throw new Error(`${USAGE}\n--games must be an integer >= 1`)
  }

  const seedOffset = flags.has('seed-offset')
    ? parseNumberFlag(flags.get('seed-offset')!, '--seed-offset')
    : 0
  if (!Number.isInteger(seedOffset)) {
    throw new Error(`${USAGE}\n--seed-offset must be an integer`)
  }

  const fights = flags.has('fights')
    ? parseIndexList(flags.get('fights')!, '--fights')
    : undefined

  const logDir = flags.get('log-dir')
  if (flags.has('log-games') && logDir === undefined) {
    throw new Error(`${USAGE}\n--log-games requires --log-dir`)
  }
  const logGames =
    logDir === undefined
      ? undefined
      : flags.has('log-games')
        ? parseNumberFlag(flags.get('log-games')!, '--log-games')
        : 1
  if (logGames !== undefined && (!Number.isInteger(logGames) || logGames < 1)) {
    throw new Error(`${USAGE}\n--log-games must be an integer >= 1`)
  }

  return {
    fixture,
    out,
    games,
    seedOffset,
    ...(fights !== undefined ? { fights } : {}),
    ...(logDir !== undefined ? { logDir } : {}),
    ...(logGames !== undefined ? { logGames } : {}),
  }
}

async function main(): Promise<void> {
  const args = parseEvalFixtureArgs(process.argv.slice(2))
  const dataDir = process.env.ER_DATA_DIR ?? resolve(process.cwd(), 'data/v2.65beta')
  const data = loadSimData({ dataDir })
  const fixture = JSON.parse(fs.readFileSync(args.fixture, 'utf8')) as PolicyComparisonFixture

  const score = evalFixture(data, fixture, {
    games: args.games,
    seedOffset: args.seedOffset,
    ...(args.fights !== undefined ? { fights: args.fights } : {}),
    ...(args.logGames !== undefined ? { logGames: args.logGames } : {}),
  })

  const { logs, ...scoreJson } = score
  fs.mkdirSync(dirname(resolve(args.out)), { recursive: true })
  fs.writeFileSync(args.out, JSON.stringify(scoreJson, null, 2))

  if (args.logDir !== undefined) {
    const logDir = resolve(args.logDir)
    fs.mkdirSync(logDir, { recursive: true })
    for (const entry of logs ?? []) {
      const name = `f${entry.fight}_g${String(entry.game).padStart(3, '0')}.log`
      fs.writeFileSync(
        join(logDir, name),
        `seed=${entry.seed} won=${entry.won}\n${entry.log}`,
      )
    }
  }

  let passed = 0
  for (const row of score.fights) {
    if (row.pass) passed++
    console.log(
      `f${row.fight} ${row.trainer}-${row.kind} ${row.wins}/${row.clean} (${row.games}) ${row.pass ? 'pass' : 'fail'}`,
    )
  }
  console.log(`passed ${passed}/${score.fights.length}`)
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
