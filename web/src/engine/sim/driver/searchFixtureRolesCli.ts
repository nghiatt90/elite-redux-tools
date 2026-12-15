// Command line entry for searching a C-bridge fixture's per-slot role labels
// with the TS role policy.
//
//   node searchFixtureRolesCli.mjs --fixture PATH --out PATH --report PATH \
//     [--games N=10] [--fights 0,3,5] [--seed-offset K=0] \
//     [--roles attacker,setupSweeper,...]

import * as fs from 'node:fs'
import { realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadSimData } from './loadSimData'
import { roleNameFor, type PolicyComparisonFixture } from './policyComparison'
import type { RoleName } from './rolePolicy'
import { searchFixtureRoles } from './searchFixtureRoles'

const USAGE =
  'Usage: searchFixtureRolesCli --fixture PATH --out PATH --report PATH [--games N=10] [--fights 0,3,5] [--seed-offset K=0] [--roles attacker,setupSweeper,...]'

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

function parseRoleList(raw: string): RoleName[] {
  const parts = raw.split(',').map((s) => s.trim())
  if (parts.length === 0 || parts.some((s) => s.length === 0)) {
    throw new Error(`${USAGE}\nInvalid --roles: "${raw}"`)
  }
  return parts.map((part) => {
    try {
      return roleNameFor(part)
    } catch {
      throw new Error(`${USAGE}\nUnknown role: ${part}`)
    }
  })
}

export interface SearchFixtureRolesArgs {
  fixture: string
  out: string
  report: string
  games: number
  fights?: number[]
  seedOffset: number
  roles?: RoleName[]
}

export function parseSearchFixtureRolesArgs(
  argv: readonly string[],
): SearchFixtureRolesArgs {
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
    'roles',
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

  const fights = flags.has('fights')
    ? parseIndexList(flags.get('fights')!, '--fights')
    : undefined

  const roles = flags.has('roles') ? parseRoleList(flags.get('roles')!) : undefined

  return {
    fixture,
    out,
    report,
    games,
    seedOffset,
    ...(fights !== undefined ? { fights } : {}),
    ...(roles !== undefined ? { roles } : {}),
  }
}

async function main(): Promise<void> {
  const args = parseSearchFixtureRolesArgs(process.argv.slice(2))
  const dataDir = process.env.ER_DATA_DIR ?? resolve(process.cwd(), 'data/v2.65beta')
  const data = loadSimData({ dataDir })
  const fixture = JSON.parse(fs.readFileSync(args.fixture, 'utf8')) as PolicyComparisonFixture

  const result = searchFixtureRoles(data, fixture, {
    games: args.games,
    seedOffset: args.seedOffset,
    ...(args.fights !== undefined ? { fights: args.fights } : {}),
    ...(args.roles !== undefined ? { roles: args.roles } : {}),
  })

  fs.mkdirSync(dirname(resolve(args.out)), { recursive: true })
  fs.writeFileSync(args.out, JSON.stringify(result.fixture, null, 2))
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
