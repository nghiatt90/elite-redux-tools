// Command line entry for the C-bridge run fixture generator.
//
//   node runFixtureCli.mjs --species S1,S2,S3,S4,S5,S6 --out PATH \
//     [--fights ID1,ID2] [--branch FROM=TO,...] [--include-deferred] [--include-doubles]
// --include-doubles also emits forced doubles and partner multi fights.

import * as fs from 'node:fs'
import { realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { applyLeagueMoveLock, leagueMoveLockViolations } from './leagueLock'
import { loadSimData } from './loadSimData'
import { buildRunFixture } from './runFixture'

const USAGE =
  'Usage: runFixtureCli --species S1,S2,S3,S4,S5,S6 --out PATH [--fights ID1,ID2] [--branch FROM=TO,...] [--include-deferred] [--include-doubles (forced doubles and partner multi fights)]'

const BOOLEAN_FLAGS = new Set(['include-deferred', 'include-doubles'])

function parseListFlag(raw: string, flag: string): string[] {
  const parts = raw.split(',').map((s) => s.trim())
  if (parts.length === 0 || parts.some((s) => s.length === 0)) {
    throw new Error(`${USAGE}\nInvalid ${flag}: "${raw}"`)
  }
  return parts
}

export interface RunFixtureArgs {
  species: string[]
  out: string
  fightIds?: string[]
  branchChoice?: Record<string, string>
  includeDeferred?: boolean
  includeDoubles?: boolean
}

export function parseRunFixtureArgs(argv: readonly string[]): RunFixtureArgs {
  const flags = new Map<string, string>()
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (!token.startsWith('--')) {
      throw new Error(`${USAGE}\nUnexpected argument: ${token}`)
    }
    const name = token.slice(2)
    if (BOOLEAN_FLAGS.has(name)) {
      flags.set(name, 'true')
      continue
    }
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`${USAGE}\nMissing value for --${name}`)
    }
    flags.set(name, value)
    i++
  }

  const allowedFlags = new Set([
    'species',
    'out',
    'fights',
    'branch',
    'include-deferred',
    'include-doubles',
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

  const species = parseListFlag(requireFlag('species'), '--species')
  if (species.length !== 6) {
    throw new Error(`${USAGE}\n--species must list exactly 6 species (got ${species.length})`)
  }
  const out = requireFlag('out')

  const fightIds = flags.has('fights')
    ? parseListFlag(flags.get('fights')!, '--fights')
    : undefined

  let branchChoice: Record<string, string> | undefined
  if (flags.has('branch')) {
    branchChoice = {}
    for (const token of parseListFlag(flags.get('branch')!, '--branch')) {
      const eq = token.indexOf('=')
      if (eq <= 0 || eq === token.length - 1) {
        throw new Error(`${USAGE}\nInvalid --branch entry: "${token}"`)
      }
      branchChoice[token.slice(0, eq).trim()] = token.slice(eq + 1).trim()
    }
  }

  return {
    species,
    out,
    ...(fightIds !== undefined ? { fightIds } : {}),
    ...(branchChoice !== undefined ? { branchChoice } : {}),
    ...(flags.has('include-deferred') ? { includeDeferred: true } : {}),
    ...(flags.has('include-doubles') ? { includeDoubles: true } : {}),
  }
}

async function main(): Promise<void> {
  const args = parseRunFixtureArgs(process.argv.slice(2))
  const dataDir = process.env.ER_DATA_DIR ?? resolve(process.cwd(), 'data/v2.65beta')
  const data = loadSimData({ dataDir })

  const result = buildRunFixture(data, args.species, {
    ...(args.fightIds !== undefined ? { fightIds: args.fightIds } : {}),
    ...(args.branchChoice !== undefined ? { branchChoice: args.branchChoice } : {}),
    ...(args.includeDeferred ? { includeDeferred: true } : {}),
    ...(args.includeDoubles ? { includeDoubles: true } : {}),
  })

  const locked = applyLeagueMoveLock(data, result.fixture, { games: 10, seedOffset: 0 })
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
  for (const skip of result.skipped) {
    console.log(`skip ${skip.fightId}: ${skip.reason}`)
  }
  console.log(
    `fights=${result.fightIds.length} skipped=${result.skipped.length} out=${args.out}`,
  )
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
