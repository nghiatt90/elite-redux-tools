/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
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
  genomeKey,
  handTaggedGenome,
  runRoleGa,
  type GaGeneration,
  type GaIndividual,
  type GaOrigin,
  type Genome,
} from './driver/roleGa'
import { TEAM_PURPOSES } from './driver/teamLayer'

const POPULATION_SIZE = 20
const GENERATIONS = 10
const MAX_TURNS = 200
const REPORT_GAMES = 80
const REPORT_SEED_OFFSET = 10_000_000
const MIN_BEST_GAMES = 16
const RERUN_FIGHT_KEYS = [
  'TRAINER_SIDNEY-attack',
  'TRAINER_PHOEBE-attack',
  'TRAINER_GLACIA-attack',
  'TRAINER_DRAKE-attack',
  'TRAINER_STEVEN-attack',
  'TRAINER_GLACIA-stall',
] as const
const RERUN_SEEDS = [1] as const

const REPO_ROOT = resolve(import.meta.dirname, '../../../../')
const FIXTURE_PATH = resolve(REPO_ROOT, 'docs/battle-sim/role-policy-test-fights.json')
const OUT_DIR = resolve(REPO_ROOT, 'docs/battle-sim/ga-experiment-1-fixed2')
const FIRST_RUN_DIR = resolve(REPO_ROOT, 'docs/battle-sim/ga-experiment-1')
const RENDER_OUT_PATH = resolve(REPO_ROOT, 'ga15-section.md')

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
    const gaSeed = Number(process.env.SIM_GA_SEED ?? '1')
    if (gaSeed !== 1 && gaSeed !== 2) {
      throw new Error(`SIM_GA_SEED must be 1 or 2, got ${process.env.SIM_GA_SEED}`)
    }
    const fight = fixture.fights.find((f) => fightKey(f) === key)
    if (!fight) throw new Error(`Unknown SIM_GA_FIGHT: ${key}`)

    const jsonPath = resolve(OUT_DIR, `${key}-seed${gaSeed}.json`)
    if (existsSync(jsonPath)) {
      console.log(`GA ${key} seed=${gaSeed} skipped (${jsonPath} already exists)`)
      return
    }

    mkdirSync(OUT_DIR, { recursive: true })
    const cachePath = resolve(REPO_ROOT, `ga-cache-${key}-seed${gaSeed}.jsonl`)
    const cache = new Map<string, { won: boolean; fitness: number }>()
    if (existsSync(cachePath)) {
      for (const rawLine of readFileSync(cachePath, 'utf8').split('\n')) {
        const line = rawLine.trim()
        if (!line) continue
        try {
          const parsed = JSON.parse(line) as { k?: unknown; won?: unknown; fitness?: unknown }
          if (
            typeof parsed.k === 'string' &&
            typeof parsed.won === 'boolean' &&
            typeof parsed.fitness === 'number'
          ) {
            cache.set(parsed.k, { won: parsed.won, fitness: parsed.fitness })
          }
        } catch {
          // Ignore partial or malformed lines left by an interrupted process.
        }
      }
      console.log(`GA ${key} seed=${gaSeed} loaded ${cache.size} cached tuning games`)
    }

    const data = loadSimData()
    const setup = buildFightSetup(data, fight)
    const space = gaSpaceFor(setup)
    const handTagged = handTaggedGenome(setup)

    let tuningCount = 0
    const evaluate = (genome: Genome, seed: number) => {
      const k = `${genomeKey(genome)}|${seed}`
      let result = cache.get(k)
      if (!result) {
        const record = playComparisonGame(setup, 'role', seed, {
          ...decodeGenome(genome),
          maxTurns: MAX_TURNS,
        })
        result = { won: record.won, fitness: gradedFitness(record) }
        cache.set(k, result)
        appendFileSync(cachePath, `${JSON.stringify({ k, ...result })}\n`)
      }
      tuningCount++
      if (tuningCount % 50 === 0) {
        console.log(`GA ${key} seed=${gaSeed} tuning=${tuningCount}`)
      }
      return result
    }

    const gaResult = runRoleGa({
      space,
      handTagged,
      gaSeed,
      evaluate,
      generations: GENERATIONS,
    })
    console.log(`GA ${key} seed=${gaSeed} tuningGames=${gaResult.totalGames}`)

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
        logChunks.push(`== ${key} seed=${gaSeed} ga-best report game ${g} seed ${seed} ==\n${gaRec.log}`)
      }
      gaBestRecords.push(gaRec)
      handTaggedRecords.push(playComparisonGame(setup, 'role', seed, { maxTurns: MAX_TURNS }))
      expectimaxRecords.push(playComparisonGame(setup, 'expectimax', seed, { maxTurns: MAX_TURNS }))

      if (g % 20 === 0) {
        console.log(`GA ${key} seed=${gaSeed} report=${g}/${REPORT_GAMES}`)
      }
    }

    const gaBestSummary = summarizePolicy('role', gaBestRecords)
    const handTaggedSummary = summarizePolicy('role', handTaggedRecords)
    const expectimaxSummary = summarizePolicy('expectimax', expectimaxRecords)

    writeAtomic(resolve(OUT_DIR, `${key}-seed${gaSeed}.log`), logChunks.join('\n\n'))

    const output: GaFightOutput = {
      fightKey: key,
      trainer: fight.trainer,
      kind: fight.kind,
      settings: {
        gaSeed,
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
      `GA ${key} seed=${gaSeed} done: gaBest=${gaBestSummary.wins}/${gaBestSummary.games} handTagged=${handTaggedSummary.wins}/${handTaggedSummary.games} expectimax=${expectimaxSummary.wins}/${expectimaxSummary.games}`,
    )
  })
})

const COMMITS_SINCE_80FFB30 = [
  '`08b0b16` cancelled and immunity-blocked moves no longer leave a stale lastMove',
  '`9be7585` effective priority ignores Grassy Glide, Mycelium Might and Higher Rank',
  '`16d3f90` legalChoices offers moves the game refuses to select',
  '`d59d9a3` immunity abilities of other battlers on the field are ignored',
  '`6ebb989` immunity abilities of other battlers on the field are ignored',
  '`70d6c63` a multi-turn move that an immunity ability blocks spends PP again',
  '`748ec11` Throat Spray does not work with status moves',
  '`4bb7f7c` Throat Spray does not work with status moves',
  '`8c1f96a` role policy picks priority status moves that Psychic Terrain cancels',
  '`66c8ec6` the pivot role hard switches into danger and the fallback picks failing moves',
  '`9c5530f` genomes that play identically get different keys in the GA',
  '`d4b5164` primal weather does not stop Fire and Water moves',
  '`99ce934` primal weather does not stop Fire and Water moves',
  '`4286faa` primal weather does not stop Fire and Water moves',
  '`fb4dff4` moves with two types pick the wrong type after a retype',
  "`a4d1ddd` the AI's turn order ignores Weather Ball and other type changes",
  '`51814c6` three on-hit ability groups miss the effect of an earlier hit',
  "`fd90a99` Angel's Wrath does not lower the stats of an attacker it blocked",
  '`69f14ae` an AI move score above 127 must wrap to negative, as in the game',
  "`a14468d` start a battle with the first living mon, and report the lead's final status",
  '`f9f9270` remove the sampler options that give overlapping seeds',
  '`2aa9fbc` correct two evidence texts in the fight list',
  '`050b099` cancelled and blocked moves skip the Charge and Dancer steps',
  '`e0ac30d` cancelled and blocked moves skip the Charge and Dancer steps',
  '`6f0dd81` the AI and Upper Hand ignore ability and terrain priority',
  "`9bb784f` the AI's damage estimate wrongly counts absorbing and immunity abilities",
  '`6cca3ce` Radiance does not protect the user’s partner, and Ability Shield does not stop Mold Breaker',
  '`bc9611e` in doubles both mons of a side can choose a sleep move in one turn',
  '`7106fa1` in doubles both mons of a side can choose a sleep move in one turn',
  '`072f763` in doubles both opposing mons can choose a sleep move in one turn',
  '`7b57586` a fizzled two-type move checks the wrong type for absorbing abilities',
  '`e45a75a` Blunder Policy is not modelled',
  '`2bd5c4f` Blunder Policy is not modelled',
  "`e948dd8` on-hit abilities check the declared type instead of Weather Ball's or Terrain Pulse's real type",
  '`ff3e182` the in-game partner AI can choose a sleep move after the player already chose one',
] as const

describe.skipIf(process.env.SIM_GA !== 'render')('GA experiment 1 render', () => {
  it('renders ga15-section.md from per-fight JSON files', () => {
    const commit = 'ff3e182'
    const lines: string[] = []
    lines.push('### Experiment 1 results on the fixed engine (ga15)')
    lines.push('')
    lines.push(
      `Settings: commit \`${commit}\`, \`gaSeed\` 1, P ${POPULATION_SIZE}, G ${GENERATIONS}, ${MAX_TURNS}-turn cap, tuning seeds \`gameSeed(0, g)\`, ${REPORT_GAMES} report games on \`gameSeed(10_000_000, g)\`, six processes in parallel on 8 cores. All six fights: \`TRAINER_SIDNEY-attack\`, \`TRAINER_PHOEBE-attack\`, \`TRAINER_GLACIA-attack\`, \`TRAINER_DRAKE-attack\`, \`TRAINER_STEVEN-attack\`, and \`TRAINER_GLACIA-stall\`.`,
    )
    lines.push('')
    lines.push('Commits since `80ffb30` that changed non-test files under `web/src/engine/`:')
    lines.push('')
    for (const entry of COMMITS_SINCE_80FFB30) lines.push(`- ${entry}`)
    lines.push('')
    lines.push(
      "Lineage ids have the form `g<generation>-i<index>` (generation first seen and 0-based index in that generation's `individuals` array); full genomes are in `docs/battle-sim/ga-experiment-1-fixed2/<fightKey>-seed<N>.json`.",
    )
    lines.push('')
    lines.push(
      "Success criterion (experiment 1 plan Goal): on REPORT seeds, the GA's best individual beats the hand-tagged fixture configuration with disjoint 95% Wilson intervals on `TRAINER_SIDNEY-attack` and `TRAINER_DRAKE-attack`, and its win rate is reported next to expectimax on every fight.",
    )
    lines.push('')

    const finished: { fight: (typeof fixture.fights)[number]; key: string; gaSeed: number; data: GaFightOutput }[] = []
    const missing: string[] = []
    for (const key of RERUN_FIGHT_KEYS) {
      const fight = fixture.fights.find((f) => fightKey(f) === key)
      if (!fight) throw new Error(`Unknown fight key in RERUN_FIGHT_KEYS: ${key}`)
      for (const gaSeed of RERUN_SEEDS) {
        const jsonPath = resolve(OUT_DIR, `${key}-seed${gaSeed}.json`)
        if (!existsSync(jsonPath)) {
          missing.push(`${key} (gaSeed ${gaSeed})`)
          continue
        }
        const data = JSON.parse(readFileSync(jsonPath, 'utf8')) as GaFightOutput
        finished.push({ fight, key, gaSeed, data })
      }
    }

    if (missing.length > 0) {
      lines.push(`Missing runs (did not finish): ${missing.join(', ')}.`)
      lines.push('')
    }

    lines.push(
      '| Fight | gaSeed | GA best report wins/80 [Wilson] | hand-tagged report wins/80 [Wilson] | expectimax report wins/80 [Wilson] | GA best tuning win rate | tuning games spent |',
    )
    lines.push('| --- | --- | --- | --- | --- | --- | --- |')
    for (const { key, gaSeed, data } of finished) {
      const tuneRate = formatPct(data.best.wins / data.best.games)
      lines.push(
        `| ${key} | ${gaSeed} | ${formatSummaryCell(data.report.gaBest)} | ${formatSummaryCell(data.report.handTagged)} | ${formatSummaryCell(data.report.expectimax)} | ${tuneRate} (${data.best.wins}/${data.best.games}) | ${data.totalGames} |`,
      )
    }
    lines.push('')

    lines.push('First run (commit `a0d7d6e`, `gaSeed` 1) report wins/80 [Wilson]:')
    lines.push('')
    lines.push('| Fight | first run GA best | first run hand-tagged | first run expectimax |')
    lines.push('| --- | --- | --- | --- |')
    for (const key of RERUN_FIGHT_KEYS) {
      const firstPath = resolve(FIRST_RUN_DIR, `${key}.json`)
      const firstData = JSON.parse(readFileSync(firstPath, 'utf8')) as GaFightOutput
      lines.push(
        `| ${key} | ${formatSummaryCell(firstData.report.gaBest)} | ${formatSummaryCell(firstData.report.handTagged)} | ${formatSummaryCell(firstData.report.expectimax)} |`,
      )
    }
    lines.push('')

    lines.push(
      "Replay of the first run's configurations on report seeds 1-40, at the commits `87172c0`, `185313b`, `316eeeb`, `5fa08a6`, `13bae7c`, `b4e511c` and `e3cfc05` (2026-12-05). Wins out of 40 as first-run GA best / hand-tagged / expectimax. Drake and both Glacia fights were not replayed.",
    )
    lines.push('')
    lines.push('| Fight | Wins | Commits | Cause |')
    lines.push('| --- | --- | --- | --- |')
    lines.push('| Sidney | 35/34/39 | `87172c0` | |')
    lines.push(
      '| Sidney | 15/20/32 | `185313b` and later | The AI now applies the Sucker Punch penalty (`battle_ai_main.c:2072-2079`) |',
    )
    lines.push('| Phoebe | 39/37/33 | `87172c0`, `185313b` | |')
    lines.push(
      "| Phoebe | 31/21/6 | `316eeeb` and later | Pheromosa's Queenly Majesty blocks Mega Scyther's moves that get priority from Perfectionist or Cutthroat (`abilities.cc:2982-2992`, `battle_main.c:4278`) |",
    )
    lines.push(
      "| Steven | 40/0/3 | all seven | No change: the new run's 0/80 is the GA not finding a winning genome, not a sim or policy change |",
    )
    lines.push('')

    lines.push('Capped report games (out of 80):')
    lines.push('')
    lines.push('| Fight | gaSeed | GA best capped | hand-tagged capped | expectimax capped |')
    lines.push('| --- | --- | --- | --- | --- |')
    for (const { key, gaSeed, data } of finished) {
      lines.push(
        `| ${key} | ${gaSeed} | ${data.report.gaBest.capped} | ${data.report.handTagged.capped} | ${data.report.expectimax.capped} |`,
      )
    }
    lines.push('')

    for (const { fight, key, gaSeed, data } of finished) {
      lines.push(`#### ${key} gaSeed ${gaSeed}`)
      lines.push('')
      lines.push('Per-generation learning curve:')
      lines.push('')
      lines.push(
        '| Gen | Best mean fitness | Best mean fitness (>= 16 games) | Pop mean fitness | Best tuning wins/games | Games played |',
      )
      lines.push('| --- | --- | --- | --- | --- | --- |')
      for (const gen of data.generations) {
        const popMean =
          gen.individuals.reduce((sum, ind) => sum + ind.meanFitness, 0) / gen.individuals.length
        const eligible = gen.individuals.filter((ind) => ind.games >= MIN_BEST_GAMES)
        const best16 =
          eligible.length > 0
            ? Math.max(...eligible.map((ind) => ind.meanFitness)).toFixed(4)
            : '-'
        lines.push(
          `| ${gen.generation} | ${gen.best.meanFitness.toFixed(4)} | ${best16} | ${popMean.toFixed(4)} | ${gen.best.wins}/${gen.best.games} | ${gen.gamesPlayed} |`,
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
      lines.push(`- Battle log (report games 1 and 2): \`docs/battle-sim/ga-experiment-1-fixed2/${key}-seed${gaSeed}.log\``)
      lines.push('')
    }

    writeAtomic(RENDER_OUT_PATH, lines.join('\n'))
    console.log(`Rendered ${RENDER_OUT_PATH} (${finished.length} fights, ${missing.length} missing)`)
  })
})
