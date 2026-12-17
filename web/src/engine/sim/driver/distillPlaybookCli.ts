// Command line entry for distilling the TS role policy into a per-fight
// playbook and measuring the tree's wins on the same seeds.
//
//   node distillPlaybookCli.mjs --fixture PATH --out PATH [--md PATH] \
//     [--games N=10] [--seed-offset K=0] [--fights 0,3,5] \
//     [--train-games N] [--train-seed-offset K] [--dagger-rounds N=0]

import * as fs from 'node:fs'
import { realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { distillFixture, formatDistillLines } from './distillPlaybook'
import { loadSimData } from './loadSimData'
import { renderPlaybookMarkdown } from './playbookMarkdown'
import type { PolicyComparisonFixture } from './policyComparison'

const USAGE =
  'Usage: distillPlaybookCli --fixture PATH --out PATH [--md PATH] [--games N=10] [--fights 0,3,5] [--seed-offset K=0] [--train-games N] [--train-seed-offset K] [--dagger-rounds N=0]'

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

export interface DistillPlaybookArgs {
  fixture: string
  out: string
  md?: string
  games: number
  fights?: number[]
  seedOffset: number
  trainGames?: number
  trainSeedOffset?: number
  daggerRounds: number
}

export function parseDistillPlaybookArgs(argv: readonly string[]): DistillPlaybookArgs {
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

  const allowedFlags = new Set(['fixture', 'out', 'md', 'games', 'fights', 'seed-offset', 'train-games', 'train-seed-offset', 'dagger-rounds'])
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
  const md = flags.get('md')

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

  const trainGames = flags.has('train-games')
    ? parseNumberFlag(flags.get('train-games')!, '--train-games')
    : undefined
  if (trainGames !== undefined && (!Number.isInteger(trainGames) || trainGames < 1)) {
    throw new Error(`${USAGE}\n--train-games must be an integer >= 1`)
  }

  const trainSeedOffset = flags.has('train-seed-offset')
    ? parseNumberFlag(flags.get('train-seed-offset')!, '--train-seed-offset')
    : undefined
  if (trainSeedOffset !== undefined && !Number.isInteger(trainSeedOffset)) {
    throw new Error(`${USAGE}\n--train-seed-offset must be an integer`)
  }

  const daggerRounds = flags.has('dagger-rounds')
    ? parseNumberFlag(flags.get('dagger-rounds')!, '--dagger-rounds')
    : 0
  if (!Number.isInteger(daggerRounds) || daggerRounds < 0) {
    throw new Error(`${USAGE}\n--dagger-rounds must be an integer >= 0`)
  }

  return {
    fixture,
    out,
    games,
    seedOffset,
    daggerRounds,
    ...(md !== undefined ? { md } : {}),
    ...(fights !== undefined ? { fights } : {}),
    ...(trainGames !== undefined ? { trainGames } : {}),
    ...(trainSeedOffset !== undefined ? { trainSeedOffset } : {}),
  }
}

async function main(): Promise<void> {
  const args = parseDistillPlaybookArgs(process.argv.slice(2))
  const dataDir = process.env.ER_DATA_DIR ?? resolve(process.cwd(), 'data/v2.65beta')
  const data = loadSimData({ dataDir })
  const fixture = JSON.parse(fs.readFileSync(args.fixture, 'utf8')) as PolicyComparisonFixture

  const result = distillFixture(data, fixture, {
    fixturePath: args.fixture,
    games: args.games,
    seedOffset: args.seedOffset,
    daggerRounds: args.daggerRounds,
    ...(args.fights !== undefined ? { fights: args.fights } : {}),
    ...(args.trainGames !== undefined ? { trainGames: args.trainGames } : {}),
    ...(args.trainSeedOffset !== undefined ? { trainSeedOffset: args.trainSeedOffset } : {}),
  })

  fs.mkdirSync(dirname(resolve(args.out)), { recursive: true })
  fs.writeFileSync(args.out, JSON.stringify(result.playbook, null, 2))
  if (args.md !== undefined) {
    fs.mkdirSync(dirname(resolve(args.md)), { recursive: true })
    fs.writeFileSync(args.md, renderPlaybookMarkdown(result.playbook))
  }

  for (const line of formatDistillLines(result)) console.log(line)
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
