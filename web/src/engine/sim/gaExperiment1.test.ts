/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'vitest'

import { loadSimData } from './driver/loadSimData'
import {
  buildFightSetup,
  fightKey,
  gameSeed,
  gradedFitness,
  playComparisonGame,
  summarizePolicy,
  type ComparisonGameRecord,
  type PolicyComparisonFixture,
  type PolicySummary,
} from './driver/policyComparison'
import {
  canonicalRoleParams,
  decodeGenome,
  gaSpaceFor,
  handTaggedGenome,
  runRoleGa,
  type GaGeneration,
  type GaIndividual,
  type GaOrigin,
  type Genome,
} from './driver/roleGa'
import { TEAM_PURPOSES } from './driver/teamLayer'

const GA_SEED = 1
const POPULATION_SIZE = 20
const GENERATIONS = 10
const MAX_TURNS = 200
const REPORT_GAMES = 80
const REPORT_SEED_OFFSET = 10_000_000
const MIN_BEST_GAMES = 16

const REPO_ROOT = resolve(import.meta.dirname, '../../../../')
const FIXTURE_PATH = resolve(REPO_ROOT, 'docs/battle-sim/role-policy-test-fights.json')
const OUT_DIR = resolve(REPO_ROOT, 'docs/battle-sim/ga-experiment-1')
const RENDER_OUT_PATH = resolve(REPO_ROOT, 'ga3-section.md')

const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as PolicyComparisonFixture

interface LineageEntry {
  key: string
  generation: number
  origin: GaOrigin
  parents: string[]
}

interface GaFightOutput {
  fightKey: string
  trainer: string
  kind: string
  settings: {
    gaSeed: number
    populationSize: number
    generations: number
    maxTurns: number
    tuningSeedOffset: number
    reportGames: number
    reportSeedOffset: number
  }
  totalGames: number
  generations: GaGeneration[]
  best: GaIndividual
  lineage: LineageEntry[]
  report: {
    gaBest: PolicySummary
    handTagged: PolicySummary
    expectimax: PolicySummary
  }
}

function writeAtomic(path: string, contents: string): void {
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, contents)
  renameSync(temp, path)
}

function selectFinalBest(generation: GaGeneration): GaIndividual {
  const eligible = generation.individuals.filter((ind) => ind.games >= MIN_BEST_GAMES)
  if (eligible.length === 0) {
    throw new Error(`No individual with >= ${MIN_BEST_GAMES} games in generation ${generation.generation}`)
  }
  eligible.sort((a, b) => {
    if (a.meanFitness !== b.meanFitness) return b.meanFitness - a.meanFitness
    const aRate = a.wins / a.games
    const bRate = b.wins / b.games
    if (aRate !== bRate) return bRate - aRate
    if (a.key < b.key) return -1
    if (a.key > b.key) return 1
    return 0
  })
  return eligible[0]!
}

function buildLineage(generations: readonly GaGeneration[], bestKey: string): LineageEntry[] {
  const firstSeen = new Map<string, LineageEntry>()
  for (const gen of generations) {
    for (const ind of gen.individuals) {
      if (!firstSeen.has(ind.key)) {
        firstSeen.set(ind.key, {
          key: ind.key,
          generation: gen.generation,
          origin: ind.origin,
          parents: [...ind.parents],
        })
      }
    }
  }
  const visited = new Set<string>()
  const queue: string[] = [bestKey]
  const lineage: LineageEntry[] = []
  while (queue.length > 0) {
    const k = queue.shift()!
    if (visited.has(k)) continue
    visited.add(k)
    const entry = firstSeen.get(k)
    if (!entry) continue
    lineage.push(entry)
    for (const parentKey of entry.parents) {
      if (!visited.has(parentKey)) queue.push(parentKey)
    }
  }
  lineage.sort((a, b) => {
    if (a.generation !== b.generation) return a.generation - b.generation
    if (a.key < b.key) return -1
    if (a.key > b.key) return 1
    return 0
  })
  return lineage
}

function formatPct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`
}

function formatSummaryCell(summary: PolicySummary): string {
  const lower = Math.max(0, summary.lower)
  return `${summary.wins}/${summary.games} [${lower.toFixed(3)}, ${summary.upper.toFixed(3)}]`
}

function formatRoleParams(role: Genome['members'][number]['role'], params: Genome['members'][number]['params']): string {
  const c = canonicalRoleParams(role, params)
  const parts: string[] = []
  for (const [k, v] of Object.entries(c)) {
    if (v !== undefined) parts.push(`${k}=${String(v)}`)
  }
  return parts.join(', ')
}

describe.skipIf(process.env.SIM_GA !== '1')('GA experiment 1', () => {
  it('runs GA and report comparison for SIM_GA_FIGHT', { timeout: 36_000_000 }, () => {
    const key = process.env.SIM_GA_FIGHT
    if (!key) throw new Error('SIM_GA_FIGHT is required when SIM_GA=1')
    const fight = fixture.fights.find((f) => fightKey(f) === key)
    if (!fight) throw new Error(`Unknown SIM_GA_FIGHT: ${key}`)

    const jsonPath = resolve(OUT_DIR, `${key}.json`)
    if (existsSync(jsonPath)) {
      console.log(`GA ${key} skipped (${jsonPath} already exists)`)
      return
    }

    mkdirSync(OUT_DIR, { recursive: true })
    const data = loadSimData()
    const setup = buildFightSetup(data, fight)
    const space = gaSpaceFor(setup)
    const handTagged = handTaggedGenome(setup)

    let tuningCount = 0
    const evaluate = (genome: Genome, seed: number) => {
      const record = playComparisonGame(setup, 'role', seed, {
        ...decodeGenome(genome),
        maxTurns: MAX_TURNS,
      })
      tuningCount++
      if (tuningCount % 50 === 0) {
        console.log(`GA ${key} tuning=${tuningCount}`)
      }
      return { won: record.won, fitness: gradedFitness(record) }
    }

    const gaResult = runRoleGa({
      space,
      handTagged,
      gaSeed: GA_SEED,
      evaluate,
      generations: GENERATIONS,
    })
    console.log(`GA ${key} tuningGames=${gaResult.totalGames}`)

    const lastGen = gaResult.generations[GENERATIONS]
    if (!lastGen) throw new Error(`Missing generation ${GENERATIONS} for ${key}`)
    const best = selectFinalBest(lastGen)
    const bestDecoded = decodeGenome(best.genome)

    const gaBestRecords: ComparisonGameRecord[] = []
    const handTaggedRecords: ComparisonGameRecord[] = []
    const expectimaxRecords: ComparisonGameRecord[] = []
    const logChunks: string[] = []

    for (let g = 1; g <= REPORT_GAMES; g++) {
      const seed = gameSeed(REPORT_SEED_OFFSET, g)
      const gaRec = playComparisonGame(setup, 'role', seed, {
        ...bestDecoded,
        maxTurns: MAX_TURNS,
        collectLog: g <= 2,
      })
      if (g <= 2 && gaRec.log) {
        logChunks.push(`== ${key} ga-best report game ${g} seed ${seed} ==\n${gaRec.log}`)
      }
      gaBestRecords.push(gaRec)
      handTaggedRecords.push(playComparisonGame(setup, 'role', seed, { maxTurns: MAX_TURNS }))
      expectimaxRecords.push(playComparisonGame(setup, 'expectimax', seed, { maxTurns: MAX_TURNS }))

      if (g % 20 === 0) {
        console.log(`GA ${key} report=${g}/${REPORT_GAMES}`)
      }
    }

    const gaBestSummary = summarizePolicy('role', gaBestRecords)
    const handTaggedSummary = summarizePolicy('role', handTaggedRecords)
    const expectimaxSummary = summarizePolicy('expectimax', expectimaxRecords)

    writeAtomic(resolve(OUT_DIR, `${key}.log`), logChunks.join('\n\n'))

    const output: GaFightOutput = {
      fightKey: key,
      trainer: fight.trainer,
      kind: fight.kind,
      settings: {
        gaSeed: GA_SEED,
        populationSize: POPULATION_SIZE,
        generations: GENERATIONS,
        maxTurns: MAX_TURNS,
        tuningSeedOffset: 0,
        reportGames: REPORT_GAMES,
        reportSeedOffset: REPORT_SEED_OFFSET,
      },
      totalGames: gaResult.totalGames,
      generations: gaResult.generations,
      best,
      lineage: buildLineage(gaResult.generations, best.key),
      report: {
        gaBest: gaBestSummary,
        handTagged: handTaggedSummary,
        expectimax: expectimaxSummary,
      },
    }
    writeAtomic(jsonPath, JSON.stringify(output, null, 2))
    console.log(
      `GA ${key} done: gaBest=${gaBestSummary.wins}/${gaBestSummary.games} handTagged=${handTaggedSummary.wins}/${handTaggedSummary.games} expectimax=${expectimaxSummary.wins}/${expectimaxSummary.games}`,
    )
  })
})

describe.skipIf(process.env.SIM_GA !== 'render')('GA experiment 1 render', () => {
  it('renders ga3-section.md from per-fight JSON files', () => {
    const commit = 'a0d7d6e'
    const lines: string[] = []
    lines.push('### Experiment 1 results')
    lines.push('')
    lines.push('**Not re-tested on the C engine.**')
    lines.push('')
    lines.push(
      `Settings: commit \`${commit}\`, \`gaSeed\` ${GA_SEED}, P ${POPULATION_SIZE}, G ${GENERATIONS}, ${MAX_TURNS}-turn cap, tuning seeds \`gameSeed(0, g)\`, ${REPORT_GAMES} report games on \`gameSeed(10_000_000, g)\`, six processes in parallel on 8 cores.`,
    )
    lines.push('')
    lines.push(
      "Lineage ids have the form `g<generation>-i<index>` (generation first seen and 0-based index in that generation's `individuals` array); full genomes are in `docs/battle-sim/ga-experiment-1/<fightKey>.json`.",
    )
    lines.push('')
    lines.push(
      'Success criterion (from the experiment 1 plan Goal): on REPORT seeds, the GA\'s best individual beats the hand-tagged fixture configuration with disjoint 95% Wilson intervals on `TRAINER_SIDNEY-attack` and `TRAINER_DRAKE-attack` (Run 5, tuning seeds: hand-tagged role 1/80 on both), and its win rate is reported next to expectimax on every fight.',
    )
    lines.push('')

    const finished: { fight: (typeof fixture.fights)[number]; key: string; data: GaFightOutput }[] = []
    const missing: string[] = []
    for (const fight of fixture.fights) {
      const key = fightKey(fight)
      const jsonPath = resolve(OUT_DIR, `${key}.json`)
      if (!existsSync(jsonPath)) {
        missing.push(key)
        continue
      }
      const data = JSON.parse(readFileSync(jsonPath, 'utf8')) as GaFightOutput
      finished.push({ fight, key, data })
    }

    if (missing.length > 0) {
      lines.push(`Missing fights (did not finish): ${missing.join(', ')}.`)
      lines.push('')
    }

    lines.push(
      '| Fight | GA best report wins/80 [Wilson] | hand-tagged report wins/80 [Wilson] | expectimax report wins/80 [Wilson] | GA best tuning win rate | tuning games spent |',
    )
    lines.push('| --- | --- | --- | --- | --- | --- |')
    for (const { key, data } of finished) {
      const tuneRate = formatPct(data.best.wins / data.best.games)
      lines.push(
        `| ${key} | ${formatSummaryCell(data.report.gaBest)} | ${formatSummaryCell(data.report.handTagged)} | ${formatSummaryCell(data.report.expectimax)} | ${tuneRate} (${data.best.wins}/${data.best.games}) | ${data.totalGames} |`,
      )
    }
    lines.push('')

    lines.push('Capped report games (out of 80):')
    lines.push('')
    lines.push('| Fight | GA best capped | hand-tagged capped | expectimax capped |')
    lines.push('| --- | --- | --- | --- |')
    for (const { key, data } of finished) {
      lines.push(
        `| ${key} | ${data.report.gaBest.capped} | ${data.report.handTagged.capped} | ${data.report.expectimax.capped} |`,
      )
    }
    lines.push('')

    for (const { fight, key, data } of finished) {
      lines.push(`#### ${key}`)
      lines.push('')
      lines.push('Per-generation learning curve:')
      lines.push('')
      lines.push('| Gen | Best mean fitness | Pop mean fitness | Best tuning wins/games | Games played |')
      lines.push('| --- | --- | --- | --- | --- |')
      for (const gen of data.generations) {
        const popMean =
          gen.individuals.reduce((sum, ind) => sum + ind.meanFitness, 0) / gen.individuals.length
        lines.push(
          `| ${gen.generation} | ${gen.best.meanFitness.toFixed(4)} | ${popMean.toFixed(4)} | ${gen.best.wins}/${gen.best.games} | ${gen.gamesPlayed} |`,
        )
      }
      lines.push('')

      const genome = data.best.genome
      lines.push('GA best genome:')
      lines.push('')
      lines.push('| Slot | Species | Role | Parameters | Sacrifice priority |')
      lines.push('| --- | --- | --- | --- | --- |')
      genome.members.forEach((member, idx) => {
        const species = fight.team[idx]?.species ?? `slot_${idx}`
        lines.push(
          `| ${idx} | ${species} | ${member.role} | ${formatRoleParams(member.role, member.params)} | ${member.sacrificePriority.toFixed(4)} |`,
        )
      })
      lines.push('')

      const leadSpecies = fight.team[genome.lead]?.species ?? `slot_${genome.lead}`
      const sacOrder = genome.members
        .map((m, idx) => ({
          idx,
          priority: m.sacrificePriority,
          species: fight.team[idx]?.species ?? `slot_${idx}`,
        }))
        .sort((a, b) => (a.priority !== b.priority ? a.priority - b.priority : a.idx - b.idx))
        .map((entry) => `${entry.species} (${entry.idx})`)
        .join(' -> ')
      const flagsStr = TEAM_PURPOSES.map((p) => `${p}=${String(genome.purposeFlags[p])}`).join(', ')

      const idByKey = new Map<string, string>()
      for (const gen of data.generations) {
        gen.individuals.forEach((ind, idx) => {
          if (!idByKey.has(ind.key)) {
            idByKey.set(ind.key, `g${gen.generation}-i${idx}`)
          }
        })
      }
      const idFor = (k: string): string => {
        const id = idByKey.get(k)
        if (!id) throw new Error(`Missing lineage id for key in ${key}`)
        return id
      }

      lines.push(`- Lead: slot ${genome.lead} (${leadSpecies})`)
      lines.push(`- Sacrifice order (first to last): ${sacOrder}`)
      lines.push(`- Purpose order: ${genome.purposeOrder.join(', ')}`)
      lines.push(`- Purpose flags: ${flagsStr}`)
      lines.push(`- Thresholds: \`switchInSafety\`=${genome.switchInSafety}, \`otherMoveKoRisk\`=${genome.otherMoveKoRisk}`)
      lines.push(`- Origin: \`${data.best.origin}\` (\`${idFor(data.best.key)}\`)`)
      lines.push('- Lineage:')
      for (const entry of data.lineage) {
        const parentsStr =
          entry.parents.length > 0 ? entry.parents.map((p) => `\`${idFor(p)}\``).join(', ') : 'none'
        lines.push(`  - \`${idFor(entry.key)}\` \`${entry.origin}\` (parents: ${parentsStr})`)
      }
      const tuneRate = formatPct(data.best.wins / data.best.games)
      const repRate = formatPct(data.report.gaBest.rate)
      lines.push(
        `- Overfitting: tuning win rate ${tuneRate} (${data.best.wins}/${data.best.games}) vs report win rate ${repRate} (${data.report.gaBest.wins}/${data.report.gaBest.games}).`,
      )
      lines.push(`- Battle log (report games 1 and 2): \`docs/battle-sim/ga-experiment-1/${key}.log\``)
      lines.push('')
    }

    writeAtomic(RENDER_OUT_PATH, lines.join('\n'))
    console.log(`Rendered ${RENDER_OUT_PATH} (${finished.length} fights, ${missing.length} missing)`)
  })
})
