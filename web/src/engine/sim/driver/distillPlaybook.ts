// Distils the role policy's observed play into a per-fight playbook decision
// tree, then evaluates the tree on the same seeds. Pure and headless: no React,
// no node:fs.

import { playDaggerGames } from './distillDagger'
import { entrySplit } from './distillEntrySplit'
import { replaceVsOf } from './distillReplaceVs'
import { playRoleGames } from './distillRoleGames'
import { actionsEqual, bestHpSplit, bestKoSplit, majorityAction } from './distillSplit'
import { selectedFightIndices } from './evalFixture'
import type { SimDataBundle } from './loadSimData'
import {
  createPlaybookPolicy,
  validatePlaybook,
  type Playbook,
  type PlaybookAction,
  type PlaybookCondition,
  type PlaybookFight,
  type PlaybookRule,
} from './playbook'
import { buildFightSetup, gameSeed, playSetupBattle, type PolicyComparisonFixture } from './policyComparison'

/** One turn's observed decision. `ourHpPct` is the integer percentage
 * `Math.floor(hp * 100 / maxHp)`, compared with the playbook condition's
 * `ourHpPctBelow` threshold chosen by `bestHpSplit`. */
export interface DistillSample {
  ourSpecies: string
  foeSpecies: string
  ourHpPct: number
  action: PlaybookAction
  onEntry: boolean
  foeCanKo: boolean
}

/** One completed game's record for a fight. `replacements` lists, in order,
 * the species my side sent in as faint replacements and the foe species on
 * the field at that moment. */
const SAMPLE_CHECKABLE_CONDITIONS = new Set<string>([
  'foe',
  'ourHpPctBelow',
  'ourHpPctAtLeast',
  'onEntry',
  'foeCanKo',
])

function conditionMatchesSample(cond: PlaybookCondition, sample: DistillSample): boolean {
  for (const key of Object.keys(cond)) {
    if (!SAMPLE_CHECKABLE_CONDITIONS.has(key)) return false
  }
  if (cond.foe !== undefined && !cond.foe.includes(sample.foeSpecies)) return false
  if (cond.ourHpPctBelow !== undefined && !(sample.ourHpPct < cond.ourHpPctBelow)) return false
  if (cond.ourHpPctAtLeast !== undefined && !(sample.ourHpPct >= cond.ourHpPctAtLeast)) return false
  if (cond.onEntry !== undefined && cond.onEntry !== sample.onEntry) return false
  if (cond.foeCanKo !== undefined && cond.foeCanKo !== sample.foeCanKo) return false
  return true
}

/** How many of the samples the playbook reproduces when walked from the same
 * sample features; a sample with no matching rule counts as disagreeing. */
export function sampleAgreement(
  fight: PlaybookFight,
  samples: readonly DistillSample[],
): { agree: number; total: number } {
  let agree = 0
  for (const sample of samples) {
    const rules = fight.rules[sample.ourSpecies] ?? []
    const matched = rules.find((rule) => !rule.if || conditionMatchesSample(rule.if, sample))
    if (matched && actionsEqual(matched.do, sample.action)) agree++
  }
  return { agree, total: samples.length }
}

export interface DistillGame {
  won: boolean
  samples: DistillSample[]
  replacements: { species: string; foe: string | null }[]
}

export interface DistillFightSpec {
  trainer: string
  team: string[]
}

/** The foe list when `rule` has only a `foe` condition, else null. */
function foeOnlyList(rule: PlaybookRule): string[] | null {
  if (!rule.if || rule.note !== undefined) return null
  const keys = Object.keys(rule.if)
  if (keys.length !== 1 || keys[0] !== 'foe') return null
  return rule.if.foe ?? null
}

function mergeConsecutiveFoeRules(rules: readonly PlaybookRule[]): PlaybookRule[] {
  const out: PlaybookRule[] = []
  for (const rule of rules) {
    const prev = out[out.length - 1]
    const prevFoes = prev ? foeOnlyList(prev) : null
    const foes = foeOnlyList(rule)
    if (prev && prevFoes && foes && actionsEqual(prev.do, rule.do)) {
      const union = [...prevFoes]
      for (const foe of foes) {
        if (!union.includes(foe)) union.push(foe)
      }
      out[out.length - 1] = { if: { foe: union }, do: prev.do }
    } else {
      out.push(rule)
    }
  }
  return out
}

function orderReplacements(
  team: readonly string[],
  selectedGames: readonly DistillGame[],
): string[] {
  const counts = new Map<string, number>()
  const firstSeen = new Map<string, number>()
  let seen = 0
  for (const game of selectedGames) {
    for (const { species } of game.replacements) {
      counts.set(species, (counts.get(species) ?? 0) + 1)
      if (!firstSeen.has(species)) firstSeen.set(species, seen++)
    }
  }
  const teamOrder: string[] = []
  for (const species of team) {
    if (!teamOrder.includes(species)) teamOrder.push(species)
  }
  const teamRank = new Map<string, number>()
  for (let i = 0; i < teamOrder.length; i++) teamRank.set(teamOrder[i]!, i)
  const rank = (species: string): number =>
    teamRank.get(species) ?? teamOrder.length + (firstSeen.get(species) ?? 0)

  const observed = [...counts.keys()].sort((a, b) => {
    const countDiff = (counts.get(b) ?? 0) - (counts.get(a) ?? 0)
    if (countDiff !== 0) return countDiff
    return rank(a) - rank(b)
  })
  const out = [...observed]
  for (const species of teamOrder) {
    if (!out.includes(species)) out.push(species)
  }
  return out
}

/** Pure distillation: builds one fight's playbook from its played games. */
export function distillFight(
  spec: DistillFightSpec,
  games: readonly DistillGame[],
): PlaybookFight {
  const wonGames = games.filter((game) => game.won)
  const selected = wonGames.length > 0 ? wonGames : games

  interface SpeciesBucket {
    samples: DistillSample[]
    foes: Map<string, DistillSample[]>
  }
  const buckets = new Map<string, SpeciesBucket>()
  for (const game of selected) {
    for (const sample of game.samples) {
      let bucket = buckets.get(sample.ourSpecies)
      if (!bucket) {
        bucket = { samples: [], foes: new Map() }
        buckets.set(sample.ourSpecies, bucket)
      }
      bucket.samples.push(sample)
      let cell = bucket.foes.get(sample.foeSpecies)
      if (!cell) {
        cell = []
        bucket.foes.set(sample.foeSpecies, cell)
      }
      cell.push(sample)
    }
  }

  const rules: Record<string, PlaybookRule[]> = {}
  for (const [ourSpecies, bucket] of buckets) {
    const generated: PlaybookRule[] = []
    for (const [foeSpecies, cell] of bucket.foes) {
      const entry = entrySplit(cell)
      if (entry) generated.push({ if: { foe: [foeSpecies], onEntry: true }, do: entry.entry })
      const remaining = entry ? entry.rest : cell
      const hpSplit = bestHpSplit(remaining)
      const koSplit = bestKoSplit(remaining)
      if (koSplit && (!hpSplit || koSplit.score > hpSplit.score)) {
        generated.push({
          if: { foe: [foeSpecies], foeCanKo: true },
          do: koSplit.ko,
        })
        generated.push({ if: { foe: [foeSpecies] }, do: koSplit.safe })
      } else if (hpSplit) {
        generated.push({
          if: { foe: [foeSpecies], ourHpPctBelow: hpSplit.threshold },
          do: hpSplit.low,
        })
        generated.push({ if: { foe: [foeSpecies] }, do: hpSplit.high })
      } else {
        const cellMajority = majorityAction(remaining)
        if (!cellMajority) continue
        generated.push({ if: { foe: [foeSpecies] }, do: cellMajority })
      }
    }
    const merged = mergeConsecutiveFoeRules(generated)
    const nonEntry = bucket.samples.filter((s) => !s.onEntry)
    const overall = majorityAction(nonEntry.length > 0 ? nonEntry : bucket.samples)
    if (overall) merged.push({ do: overall })
    rules[ourSpecies] = merged
  }

  const replace = orderReplacements(spec.team, selected)
  const replaceVs = replaceVsOf(selected, replace)
  return {
    trainer: spec.trainer,
    rules,
    replace,
    ...(Object.keys(replaceVs).length > 0 ? { replaceVs } : {}),
  }
}

export interface DistillFixtureOptions {
  fixturePath: string
  games: number
  seedOffset?: number
  fights?: number[]
  maxTurns?: number
  trainGames?: number
  trainSeedOffset?: number
  daggerRounds?: number
}

export interface DistillFightResult {
  fight: number
  trainer: string
  playbook: PlaybookFight
  ruleCount: number
  roleWins: number
  roleGames: number
  playbookWins: number
  playbookGames: number
  agree: number
  agreeTotal: number
  /** Labelled samples added by DAgger rounds; present only when daggerRounds > 0. */
  daggerSamples?: number
}

export interface DistillFixtureResult {
  playbook: Playbook
  fights: DistillFightResult[]
}

export function ruleCountOf(fight: PlaybookFight): number {
  let count = 0
  for (const rules of Object.values(fight.rules)) count += rules.length
  return count
}

/** Plays the role-policy games on the training seeds, distils each fight's
 * playbook, then plays the eval seeds with that playbook policy and counts
 * wins. */
export function distillFixture(
  data: SimDataBundle,
  fixture: PolicyComparisonFixture,
  options: DistillFixtureOptions,
): DistillFixtureResult {
  const { fixturePath, games } = options
  const seedOffset = options.seedOffset ?? 0
  const trainGames = options.trainGames ?? games
  const trainSeedOffset = options.trainSeedOffset ?? seedOffset
  const sameSeeds = trainGames === games && trainSeedOffset === seedOffset
  const indices = selectedFightIndices(fixture, options.fights)
  const maxTurnsOption = options.maxTurns !== undefined ? { maxTurns: options.maxTurns } : {}
  const daggerRounds = options.daggerRounds ?? 0
  const trainSeeds = Array.from({ length: trainGames }, (_, g) => gameSeed(trainSeedOffset, g + 1))
  const evalSeeds = Array.from({ length: games }, (_, g) => gameSeed(seedOffset, g + 1))
  const results: DistillFightResult[] = []

  for (const index of indices) {
    const fight = fixture.fights[index]
    if (!fight) throw new Error(`distillFixture: fight index ${index} is out of range`)
    const setup = buildFightSetup(data, fight)

    const training = playRoleGames(setup, trainSeeds, maxTurnsOption)
    const evaluation = sameSeeds ? training : playRoleGames(setup, evalSeeds, maxTurnsOption)
    const sampledGames = [...training.games]
    const roleWins = evaluation.wins
    const roleGames = evaluation.played

    const spec: DistillFightSpec = {
      trainer: fight.trainer,
      team: fight.team.map((member) => member.species),
    }
    let fightPlaybook = distillFight(spec, sampledGames)
    let daggerSamples = 0
    for (let round = 0; round < daggerRounds; round++) {
      const labelled = playDaggerGames(setup, trainSeeds, fightPlaybook, maxTurnsOption)
      sampledGames.push(...labelled.games)
      daggerSamples += labelled.samples
      fightPlaybook = distillFight(spec, sampledGames)
    }

    // Evaluate on a single-fight playbook: fixture trainers can repeat (Glacia
    // has an attack and a stall fight) and createPlaybookPolicy looks a fight
    // up by trainer alone.
    const singleFightPlaybook: Playbook = { version: 1, fights: [fightPlaybook] }
    const { policy, replacement } = createPlaybookPolicy(singleFightPlaybook, fight.trainer)
    let playbookWins = 0
    let playbookGames = 0
    for (let game = 1; game <= games; game++) {
      const seed = gameSeed(seedOffset, game)
      try {
        const result = playSetupBattle(setup, seed, {
          policy,
          playerReplacement: replacement,
          ...maxTurnsOption,
        })
        playbookGames++
        if (result.outcome === 'WON') playbookWins++
      } catch {
        continue
      }
    }

    const trainingSamples = sampledGames.flatMap((game) => game.samples)
    const { agree, total: agreeTotal } = sampleAgreement(fightPlaybook, trainingSamples)

    results.push({
      fight: index,
      trainer: fight.trainer,
      playbook: fightPlaybook,
      ruleCount: ruleCountOf(fightPlaybook),
      roleWins,
      roleGames,
      playbookWins,
      playbookGames,
      agree,
      agreeTotal,
      ...(daggerRounds > 0 ? { daggerSamples } : {}),
    })
  }

  const trainSuffix =
    trainGames !== games || trainSeedOffset !== seedOffset
      ? ` trainGames=${trainGames} trainSeedOffset=${trainSeedOffset}`
      : ''
  const playbook = validatePlaybook({
    version: 1,
    source: `fixture=${fixturePath} games=${games} seedOffset=${seedOffset}${trainSuffix}`,
    fights: results.map((result) => result.playbook),
  })
  return { playbook, fights: results }
}

export function formatFightResultLine(result: DistillFightResult): string {
  const dagger = result.daggerSamples !== undefined ? ` dagger ${result.daggerSamples}` : ''
  return `f${result.fight} ${result.trainer} role ${result.roleWins}/${result.roleGames} playbook ${result.playbookWins}/${result.playbookGames} rules ${result.ruleCount}${dagger} agree ${result.agree}/${result.agreeTotal}`
}

export function formatTotalLine(results: readonly DistillFightResult[]): string {
  let roleWins = 0
  let roleGames = 0
  let playbookWins = 0
  let playbookGames = 0
  let rules = 0
  let agree = 0
  let agreeTotal = 0
  for (const result of results) {
    roleWins += result.roleWins
    roleGames += result.roleGames
    playbookWins += result.playbookWins
    playbookGames += result.playbookGames
    rules += result.ruleCount
    agree += result.agree
    agreeTotal += result.agreeTotal
  }
  return `total role ${roleWins}/${roleGames} playbook ${playbookWins}/${playbookGames} rules ${rules} agree ${agree}/${agreeTotal}`
}

export function formatDistillLines(result: DistillFixtureResult): string[] {
  return [...result.fights.map(formatFightResultLine), formatTotalLine(result.fights)]
}
