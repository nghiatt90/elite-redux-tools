// Command line entry for searching a C-bridge fixture's sets and held items
// with the TS role policy.
//
//   node searchFixtureSetsCli.mjs --fixture PATH --out PATH --report PATH \
//     [--games N=10] [--fights 0,3,5] [--seed-offset K=0] [--k 3] [--items 3]

import * as fs from 'node:fs'
import { realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { applyLeagueMoveLock, leagueMoveLockViolations } from './leagueLock'
import { loadSimData } from './loadSimData'
import type { PolicyComparisonFixture } from './policyComparison'
import { searchFixtureSets } from './searchFixtureSets'

const USAGE =
  'Usage: searchFixtureSetsCli --fixture PATH --out PATH --report PATH [--games N=10] [--fights 0,3,5] [--seed-offset K=0] [--k 3] [--items 3]'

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

export interface SearchFixtureSetsArgs {
  fixture: string
  out: string
  report: string
  games: number
  fights?: number[]
  seedOffset: number
  k: number
  items: number
}

export function parseSearchFixtureSetsArgs(
  argv: readonly string[],
): SearchFixtureSetsArgs {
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
    'report',
    'games',
    'fights',
    'seed-offset',
    'k',
    'items',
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
  const report = requireFlag('report')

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

  const k = flags.has('k') ? parseNumberFlag(flags.get('k')!, '--k') : 3
  if (!Number.isInteger(k) || k < 1) {
    throw new Error(`${USAGE}\n--k must be an integer >= 1`)
  }

  const items = flags.has('items') ? parseNumberFlag(flags.get('items')!, '--items') : 3
  if (!Number.isInteger(items) || items < 1) {
    throw new Error(`${USAGE}\n--items must be an integer >= 1`)
  }

  const fights = flags.has('fights')
    ? parseIndexList(flags.get('fights')!, '--fights')
    : undefined

  return {
    fixture,
    out,
    report,
    games,
    seedOffset,
    k,
    items,
    ...(fights !== undefined ? { fights } : {}),
  }
}

async function main(): Promise<void> {
  const args = parseSearchFixtureSetsArgs(process.argv.slice(2))
  const dataDir = process.env.ER_DATA_DIR ?? resolve(process.cwd(), 'data/v2.65beta')
  const data = loadSimData({ dataDir })
  const fixture = JSON.parse(fs.readFileSync(args.fixture, 'utf8')) as PolicyComparisonFixture

  const result = searchFixtureSets(data, fixture, {
    games: args.games,
    seedOffset: args.seedOffset,
    k: args.k,
    items: args.items,
    ...(args.fights !== undefined ? { fights: args.fights } : {}),
  })

  const locked = applyLeagueMoveLock(data, result.fixture, {
    games: args.games,
    seedOffset: args.seedOffset,
  })
  for (const entry of locked.chosen) {
    console.log(
      `leagueLock ${entry.species}: ${entry.moves.join(', ')} (wins=${entry.wins}/${entry.clean})`,
    )
  }
  const violations = leagueMoveLockViolations(locked.fixture)
  if (violations.length > 0) {
    console.error(
      `leagueMoveLockViolations remained after applyLeagueMoveLock: ${JSON.stringify(violations)}`,
    )
    process.exit(1)
  }

  fs.mkdirSync(dirname(resolve(args.out)), { recursive: true })
  fs.writeFileSync(args.out, JSON.stringify(locked.fixture, null, 2))
  fs.mkdirSync(dirname(resolve(args.report)), { recursive: true })
  fs.writeFileSync(args.report, JSON.stringify(result.report, null, 2))

  for (const row of result.report) {
    console.log(
      `f${row.fight} ${row.trainer}-${row.kind} wins ${row.baseline.wins}->${row.final.wins}/${args.games} changes ${row.changes.length} evals ${row.evals}`,
    )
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
