// Pure, headless core of the time-capped trial runner for a multi-fight unit
// (e.g. Elite Four + Champion). Never plays games or touches Node fs directly:
// games go through an injected async `evaluate`, time comes from `now()`, and
// `writeTrialOutput` takes an injected `fs` interface.

import rolePolicyFixture from '../../../../../docs/battle-sim/role-policy-test-fights.json'
import type { PlayerMonSpec } from './buildParty'
import {
  DEFAULT_EXPECTIMAX,
  playExpectimaxBattle,
  type ExpectimaxOptions,
  type PlayerChoice,
} from './expectimax'
import { movePlyValues, type SlotVariant } from './phantomValue'
import type { BattleSession } from './session'
import type { SimDataBundle } from './loadSimData'
import {
  buildFightSetup,
  eligibleRoles,
  fightKey,
  gameSeed,
  gradedFitness,
  playComparisonGame,
  roleNameFor,
  type PolicyComparisonFight,
  type PolicyComparisonFixture,
  type PolicyComparisonMember,
  type PolicyFightSetup,
} from './policyComparison'
import {
  decodeGenome,
  gaSpaceFor,
  handTaggedGenome,
  runRoleGaAsync,
  selectFinalBest,
  type GaEvalJob,
  type Genome,
} from './roleGa'
import type { RoleName } from './rolePolicy'
import {
  buildUnitSets,
  fightTableScore,
  oneFoeTableScore,
  scoreFoesForSpec,
  type BuildUnitSetsResult,
  type FoeMatchupEntry,
} from './setBuilder'
import { wilsonInterval } from './wilson'

export type TrialKind = 'attack' | 'stall'
export type TrialPlayerKind = 'role' | 'depth1' | 'depth2'

export type TrialPlayerConfig =
  | { kind: 'role'; genome: Genome }
  | { kind: 'expectimax'; options: ExpectimaxOptions; lead: number }

export interface PhantomJob {
  /** Party slot in the fight's team (setup.party index). */
  mon: number
  /** Outside moves to value (gain sweep); ignored when kStar is null. */
  shortlist: string[]
  /** null = loss sweep; a slot = gain sweep into that slot. */
  kStar: number | null
  seed: number
}

export interface PhantomSums {
  /** Length 4, per slot: sum over decisions of (full - masked); 0 for an empty slot. */
  losses: number[]
  /** Per shortlist move: sum over decisions of (phantom in kStar - full). */
  gains: Record<string, number>
  decisions: number
  /** Length 4: how often the policy's returned choice used the move in that slot. */
  chosenCounts: number[]
}

export interface TrialGameJob {
  fight: PolicyComparisonFight
  player: TrialPlayerConfig
  seed: number
  phantom?: PhantomJob
}

export interface TrialGameResult {
  won: boolean
  remainingFoeHp: number
  fitness: number
  seconds: number
  phantom?: PhantomSums
}

export interface TrialInputs {
  trainers: string[]
  species: string[]
  kind: TrialKind
  cap?: number
  cReserve: number
  workers?: number
  seed: number
  maxUtility?: number
  gaShare?: number
  /** Play a hand-written fixture team (looked up by `fightKey`) instead of
   * building sets. All five fights use the entry's team, order, item and lead. */
  fixedTeam?: string
  /** Override the GA generation cap. Absent: 10 for a normal run, uncapped for
   * a `fixedTeam` run. */
  gaMaxGenerations?: number
}

export interface TrialDeps {
  evaluate(jobs: TrialGameJob[]): Promise<TrialGameResult[]>
  now(): number
  buildSets?: typeof buildUnitSets
}

export interface RoleTag {
  role: RoleName
  fallbackRole?: 'attacker' | 'staller'
}

export interface TrialRecord {
  wins: number
  games: number
}

export interface TrialPlayerCost {
  meanSeconds: number
  maxSeconds: number
  games: number
}

export interface TrialDepth2Finalist {
  lead: number
  preserveSlot: number | null
  preserveWeight: number
  options: ExpectimaxOptions
  round2Record: TrialRecord
  record: TrialRecord
}

export interface TrialGaFinalist {
  genome: Genome
  generationsRun: number
  gamesPlayed: number
  /** The selected individual's record from the last complete generation. */
  phase2Record: TrialRecord
  /** The Phase 3 confirmation record; overwritten by the pooled Phase 3 run. */
  record: TrialRecord
}

export interface TrialFightResult {
  trainer: string
  itemPerSpecies: string[]
  tsChoice: 'ga' | 'depth2'
  depth2: TrialDepth2Finalist
  ga: TrialGaFinalist | null
  phase2Timings: {
    depth2Seconds: number
    gaSeconds: number
    depth2Passes: number[]
    gaGenerations: number
    gaGames: number
  }
  phase3Timings: {
    /** This fight's share of the pooled Phase 3 wall-clock time. */
    seconds: number
    gaGames: number
    depth2Games: number
  }
}

export interface TrialTimings {
  tsBudgetSeconds: number
  setBuildSeconds: number
  phase0Seconds: number
  phase1Seconds: number
  phase2Seconds: number
  phase3Seconds: number
  /** Phase budget split from the remaining TS budget: 30/60/10 normally and
   * 0/90/10 for a `fixedTeam` run, which skips Phase 1. */
  phase1BudgetSeconds: number
  phase2BudgetSeconds: number
  phase3BudgetSeconds: number
  totalSeconds: number
  phase1Passes: number[]
}

export interface TrialResult {
  inputs: Required<Pick<TrialInputs, 'trainers' | 'species' | 'kind' | 'cap' | 'cReserve' | 'workers' | 'seed' | 'maxUtility' | 'gaShare'>>
  /** True when the sets came from the user-authored fixture team rather than
   * the set builder. */
  userAuthoredSets: boolean
  sets: PlayerMonSpec[]
  roles: Record<string, RoleTag[]>
  fights: TrialFightResult[]
  phase0Costs: Record<string, Record<TrialPlayerKind, TrialPlayerCost>>
  timings: TrialTimings
}

export interface TrialFs {
  mkdirSync(path: string, options?: { recursive?: boolean }): unknown
  writeFileSync(path: string, data: string, encoding?: BufferEncoding): void
}

const DEFAULT_CAP_SECONDS = 5400
const DEFAULT_WORKERS = 8
const DEFAULT_MAX_UTILITY = 1
const DEFAULT_GA_SHARE = 0.5
const PHASE0_GAMES_PER_PLAYER = 8
const PHASE3_MAX_GAMES = 40
const PHASE3_SEED_OFFSET = 10_000_000
const WILSON_Z = 1.96
const WIN_RATE_ADVANTAGE_THRESHOLD = 0.2
const MIN_FINALIST_GAMES = 20

export const DEPTH2_OPTIONS: ExpectimaxOptions = {
  ...DEFAULT_EXPECTIMAX,
  depth: 2,
  samples: 3,
  innerSamples: 1,
}

const DEFAULT_FIXTURE = rolePolicyFixture as PolicyComparisonFixture

/** Copies the `PlayerMonSpec` fields of a fixture member exactly, `ironPill`
 * included. The fixture has no level/hidden-power/gender, so those stay unset
 * exactly as `buildFightSetup` leaves them. */
function fixedTeamSpec(member: PolicyComparisonMember): PlayerMonSpec {
  return {
    species: member.species,
    ability: member.ability,
    item: member.item,
    nature: member.nature,
    evs: member.evs,
    moves: [...member.moves],
    ironPill: member.ironPill,
  }
}

/**
 * Looks up a fixture entry by `fightKey` (trainer + kind) and turns its team
 * into the `buildUnitSets` result shape (one set per species, K = 1). Throws
 * unless the requested species match the entry's species in entry order: the
 * party slots, lead and genome slots are all party indices.
 */
function buildFixedTeamSets(
  entry: PolicyComparisonFight,
  inputs: Pick<TrialInputs, 'trainers' | 'species'>,
): BuildUnitSetsResult {
  const entrySpecies = entry.team.map((member) => member.species)
  const sameOrder =
    entrySpecies.length === inputs.species.length &&
    entrySpecies.every((species, i) => species === inputs.species[i])
  if (!sameOrder) {
    throw new Error(
      `runTrial: --species does not match the fixed team order: expected ${entrySpecies.join(',')}, got ${inputs.species.join(',')}`,
    )
  }

  return {
    sets: entry.team.map((member) => [fixedTeamSpec(member)]),
    itemsPerFight: entry.team.map((member) => [
      inputs.trainers.map(() => member.item ?? 'ITEM_NONE'),
    ]),
    unitScores: entry.team.map(() => [0]),
  }
}

function fixedTeamEntryFor(fixedTeam: string): PolicyComparisonFight {
  const entry = DEFAULT_FIXTURE.fights.find((fight) => fightKey(fight) === fixedTeam)
  if (!entry) throw new Error(`runTrial: unknown fixed team '${fixedTeam}'`)
  return entry
}

function normalizeFallbackRole(raw: string | undefined): 'attacker' | 'staller' | undefined {
  if (raw === 'attacker' || raw === 'staller') return raw
  return undefined
}

/**
 * Computes normalised role tags and fallback roles for a 6-member set assembly
 * across each fight in `inputs.trainers`.
 */
export function roleTagsFor(
  data: SimDataBundle,
  inputs: Pick<TrialInputs, 'trainers' | 'kind'>,
  sets: readonly PlayerMonSpec[],
  fixture: PolicyComparisonFixture = DEFAULT_FIXTURE,
): Record<string, RoleTag[]> {
  const glaciaEntry = fixture.fights.find(
    (entry) => entry.trainer === 'TRAINER_GLACIA' && entry.kind === inputs.kind,
  )
  const out: Record<string, RoleTag[]> = {}

  for (const trainer of inputs.trainers) {
    const entry =
      fixture.fights.find((f) => f.trainer === trainer && f.kind === inputs.kind) ?? glaciaEntry
    const baseFight: PolicyComparisonFight = {
      trainer,
      kind: inputs.kind,
      lead: 0,
      ...(entry?.levelCap !== undefined ? { levelCap: entry.levelCap } : {}),
      team: sets.map((spec) => ({
        species: spec.species,
        ability: spec.ability ?? null,
        item: spec.item ?? null,
        nature: spec.nature ?? 'NATURE_HARDY',
        evs: spec.evs ?? {},
        moves: spec.moves,
        role: 'attacker',
        ironPill: spec.ironPill,
      })),
    }
    const setup = buildFightSetup(data, baseFight)

    const tags: RoleTag[] = sets.map((spec, slot) => {
      const eligible = eligibleRoles(setup, slot)
      const fixtureMember = entry?.team.find((m) => m.species === spec.species)
      if (!fixtureMember) return { role: eligible[0]! }

      const normalised = roleNameFor(fixtureMember.role)
      if (!eligible.includes(normalised)) {
        return { role: eligible[0]! }
      }

      if (normalised === 'leadHazard' || normalised === 'support') {
        const fallbackRole = normalizeFallbackRole(fixtureMember.fallbackRole)
        return fallbackRole ? { role: normalised, fallbackRole } : { role: normalised }
      }
      return { role: normalised }
    })

    out[trainer] = tags
  }

  return out
}

export function wilson95(wins: number, games: number): [number, number] {
  const interval = wilsonInterval(wins, games, WILSON_Z)
  return [interval.lower, interval.upper]
}

export function chooseFinalist(
  ga: TrialRecord | null,
  depth2: TrialRecord,
): 'ga' | 'depth2' {
  if (!ga) return 'depth2'
  if (ga.games <= 0) return depth2.games > 0 ? 'depth2' : 'ga'
  if (depth2.games <= 0) return 'ga'

  const [, gaUpper] = wilson95(ga.wins, ga.games)
  const [d2Lower] = wilson95(depth2.wins, depth2.games)
  if (d2Lower > gaUpper) return 'depth2'

  const gaRate = ga.wins / ga.games
  const d2Rate = depth2.wins / depth2.games
  // The outright rate advantage needs a real sample on both sides: without the
  // floor, a 1-1 depth-2 record would beat a 30-40 GA record on rate alone.
  if (
    ga.games >= MIN_FINALIST_GAMES &&
    depth2.games >= MIN_FINALIST_GAMES &&
    d2Rate - gaRate + 1e-12 >= WIN_RATE_ADVANTAGE_THRESHOLD
  ) {
    return 'depth2'
  }

  return 'ga'
}

export function writeTrialOutput(result: TrialResult, outdir: string, fs: TrialFs): void {
  const base = outdir.replace(/\/+$/, '')
  const genomesDir = `${base}/genomes`
  fs.mkdirSync(base, { recursive: true })
  fs.mkdirSync(genomesDir, { recursive: true })
  fs.writeFileSync(`${base}/result.json`, JSON.stringify(result, null, 2), 'utf8')

  for (const fight of result.fights) {
    if (!fight.ga) continue
    const key = fightKey({ trainer: fight.trainer, kind: result.inputs.kind })
    const path = `${genomesDir}/${key}-seed1.json`
    fs.writeFileSync(path, JSON.stringify({ best: { genome: fight.ga.genome } }, null, 2), 'utf8')
  }
}

function sumRemainingHpFraction(
  hpList: readonly number[],
  maxHpList: readonly number[],
): number {
  let remaining = 0
  for (let i = 0; i < maxHpList.length; i++) {
    const maxHp = maxHpList[i] ?? 0
    if (maxHp <= 0) continue
    const hp = hpList[i] ?? 0
    remaining += hp / maxHp
  }
  return remaining
}

export function playTrialGame(
  data: SimDataBundle,
  job: TrialGameJob,
  setupCache?: Map<string, PolicyFightSetup>,
): TrialGameResult {
  let setup: PolicyFightSetup | undefined
  if (setupCache) {
    const key = JSON.stringify(job.fight)
    setup = setupCache.get(key)
    if (!setup) {
      setup = buildFightSetup(data, job.fight)
      setupCache.set(key, setup)
    }
  } else {
    setup = buildFightSetup(data, job.fight)
  }

  const started = performance.now()

  if (job.player.kind === 'role') {
    const phantomJob = job.phantom
    let phantomSums: PhantomSums | undefined
    let onDecision:
      | ((session: BattleSession, turn: number, choice: PlayerChoice | null) => void)
      | undefined
    if (phantomJob) {
      const sums: PhantomSums = {
        losses: [0, 0, 0, 0],
        gains: Object.fromEntries(phantomJob.shortlist.map((moveId) => [moveId, 0])),
        decisions: 0,
        chosenCounts: [0, 0, 0, 0],
      }
      phantomSums = sums
      onDecision = (session, turn, choice) => {
        const active = session.state.battlers[0]
        if (!active || active.mon.hp <= 0 || active.partyIndex !== phantomJob.mon) return
        const seed = (phantomJob.seed + turn * 0x9e3779b1) >>> 0
        const moves = active.mon.moves
        let variants: SlotVariant[]
        let slots: number[] = []
        if (phantomJob.kStar === null) {
          for (let k = 0; k < 4; k++) {
            if (moves[k] != null) slots.push(k)
          }
          variants = [
            { slot: -1, moveId: null },
            ...slots.map((k) => ({ slot: k, moveId: null })),
          ]
        } else {
          variants = [
            { slot: -1, moveId: null },
            ...phantomJob.shortlist.map((moveId) => ({ slot: phantomJob.kStar!, moveId })),
          ]
        }
        const values = movePlyValues(session, session.data, 0, variants, { seed })
        if (!Number.isFinite(values[0])) return
        const vFull = values[0]!
        if (phantomJob.kStar === null) {
          for (let i = 0; i < slots.length; i++) {
            sums.losses[slots[i]!] = (sums.losses[slots[i]!] ?? 0) + (vFull - values[i + 1]!)
          }
        } else {
          for (let i = 0; i < phantomJob.shortlist.length; i++) {
            const moveId = phantomJob.shortlist[i]!
            sums.gains[moveId] = (sums.gains[moveId] ?? 0) + (values[i + 1]! - vFull)
          }
        }
        sums.decisions += 1
        if (choice && choice.action.action === 'USE_MOVE') {
          const chosenId = choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? null
          if (chosenId !== null) {
            const slot = moves.findIndex((moveId) => moveId === chosenId)
            if (slot >= 0) sums.chosenCounts[slot] = (sums.chosenCounts[slot] ?? 0) + 1
          }
        }
      }
    }
    const record = playComparisonGame(setup, 'role', job.seed, {
      ...decodeGenome(job.player.genome),
      maxTurns: 200,
      ...(onDecision ? { onDecision } : {}),
    })
    const seconds = (performance.now() - started) / 1000
    return {
      won: record.won,
      remainingFoeHp: sumRemainingHpFraction(record.opponentPartyHp, record.opponentPartyMaxHp),
      fitness: gradedFitness(record),
      seconds,
      ...(phantomSums ? { phantom: phantomSums } : {}),
    }
  }

  const res = playExpectimaxBattle({
    data,
    playerParty: setup.party,
    opponentTrainer: setup.trainer,
    tier: setup.tier,
    seed: job.seed,
    maxTurns: 200,
    expectimax: job.player.options,
    leadIndex: job.player.lead,
    inverseBattle: setup.fightSpec.inverseBattle,
    battleEvents: setup.fightSpec.battleEvents,
    format: setup.fightSpec.format,
    startFieldEffects: setup.fightSpec.startFieldEffects,
  })
  const seconds = (performance.now() - started) / 1000

  const oppParty = res.finalOpponentParty ?? []
  const active = res.finalOpponentActive
  const opponentPartyHp = oppParty.map((mon, slot) => {
    if (!mon || mon.speciesId === null) return 0
    return active && active.partyIndex === slot ? active.mon.hp : mon.hp
  })
  const opponentPartyMaxHp = oppParty.map((mon, slot) => {
    if (!mon || mon.speciesId === null) return 0
    return active && active.partyIndex === slot ? active.mon.maxHp : mon.maxHp
  })

  const won = res.outcome === 'WON'
  return {
    won,
    remainingFoeHp: sumRemainingHpFraction(opponentPartyHp, opponentPartyMaxHp),
    fitness: gradedFitness({ won, opponentPartyHp, opponentPartyMaxHp }),
    seconds,
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function buildFightObject(
  trainer: string,
  kind: TrialKind,
  lead: number,
  sets: readonly PlayerMonSpec[],
  items: readonly string[],
  tags: readonly RoleTag[],
  levelCap?: number,
): PolicyComparisonFight {
  return {
    trainer,
    kind,
    lead,
    ...(levelCap !== undefined ? { levelCap } : {}),
    team: sets.map((spec, slot) => {
      const tag = tags[slot] ?? { role: 'attacker' as RoleName }
      return {
        species: spec.species,
        ability: spec.ability ?? null,
        item: items[slot] ?? spec.item ?? null,
        nature: spec.nature ?? 'NATURE_HARDY',
        evs: spec.evs ?? {},
        moves: spec.moves,
        role: tag.role,
        ...(tag.fallbackRole ? { fallbackRole: tag.fallbackRole } : {}),
        ...(spec.ironPill !== undefined ? { ironPill: spec.ironPill } : {}),
      }
    }),
  }
}

async function evaluateChunked(
  evaluate: TrialDeps['evaluate'],
  jobs: TrialGameJob[],
  maxBatch: number,
): Promise<TrialGameResult[]> {
  const results: TrialGameResult[] = []
  const batchSize = Math.max(1, maxBatch)
  for (let i = 0; i < jobs.length; i += batchSize) {
    const chunk = jobs.slice(i, i + batchSize)
    const chunkResults = await evaluate(chunk)
    for (const r of chunkResults) results.push(r)
  }
  return results
}

interface AssemblyCandidate {
  indices: number[]
  unitScore: number
  sets: PlayerMonSpec[]
  itemsPerFight: string[][]
  roles: Record<string, RoleTag[]>
  leads: number[]
}

function enumerateTopAssemblies(
  data: SimDataBundle,
  inputs: Required<Pick<TrialInputs, 'trainers' | 'species' | 'kind'>>,
  built: BuildUnitSetsResult,
  getFoeTable: (fightIndex: number, speciesIndex: number, setIndex: number) => FoeMatchupEntry[],
  limit: number,
): AssemblyCandidate[] {
  const numSpecies = built.sets.length
  const assemblies: { indices: number[]; unitScore: number }[] = []

  function recurse(s: number, current: number[], scoreSum: number): void {
    if (s === numSpecies) {
      assemblies.push({ indices: [...current], unitScore: scoreSum })
      return
    }
    const count = built.sets[s]!.length
    for (let i = 0; i < count; i++) {
      current.push(i)
      recurse(s + 1, current, scoreSum + (built.unitScores[s]![i] ?? 0))
      current.pop()
    }
  }
  recurse(0, [], 0)

  assemblies.sort((a, b) => b.unitScore - a.unitScore)
  const top = assemblies.slice(0, limit)

  return top.map((item) => {
    const sets = item.indices.map((setIdx, s) => built.sets[s]![setIdx]!)
    const itemsPerFight = inputs.trainers.map((_, f) =>
      item.indices.map((setIdx, s) => built.itemsPerFight[s]![setIdx]![f]!),
    )
    const roles = roleTagsFor(data, inputs, sets)
    const leads = inputs.trainers.map((_, f) =>
      bestLeadForFight(sets, (s) => getFoeTable(f, s, item.indices[s]!)),
    )
    return {
      indices: item.indices,
      unitScore: item.unitScore,
      sets,
      itemsPerFight,
      roles,
      leads,
    }
  })
}

function bestLeadForFight(
  sets: readonly PlayerMonSpec[],
  getFoeTableForSlot: (slot: number) => FoeMatchupEntry[],
): number {
  let bestSlot = 0
  let bestScore = -Infinity
  for (let s = 0; s < sets.length; s++) {
    const foes = getFoeTableForSlot(s)
    const leadFoe = foes[0]
    if (!leadFoe) continue
    const score = oneFoeTableScore(leadFoe, sets[s]!.moves)
    if (score > bestScore) {
      bestScore = score
      bestSlot = s
    }
  }
  return bestSlot
}

function topLeadsForFight(
  sets: readonly PlayerMonSpec[],
  getFoeTableForSlot: (slot: number) => FoeMatchupEntry[],
  count: number,
): number[] {
  const scored = sets.map((spec, s) => {
    const leadFoe = getFoeTableForSlot(s)[0]
    const score = leadFoe ? oneFoeTableScore(leadFoe, spec.moves) : -Infinity
    return { slot: s, score }
  })
  scored.sort((a, b) => b.score - a.score || a.slot - b.slot)
  return scored.slice(0, count).map((entry) => entry.slot)
}

function top2HkoMembersForFight(
  sets: readonly PlayerMonSpec[],
  getFoeTableForSlot: (slot: number) => FoeMatchupEntry[],
  count: number,
): number[] {
  const scored = sets.map((spec, s) => {
    const foes = getFoeTableForSlot(s)
    let twoHkoCount = 0
    for (const foe of foes) {
      const has2Hko = spec.moves.some((m) => m !== null && (foe.moves[m]?.minPct ?? 0) >= 50)
      if (has2Hko) twoHkoCount++
    }
    const totalScore = fightTableScore(foes, spec.moves)
    return { slot: s, twoHkoCount, totalScore }
  })
  scored.sort(
    (a, b) => b.twoHkoCount - a.twoHkoCount || b.totalScore - a.totalScore || a.slot - b.slot,
  )
  return scored.slice(0, count).map((entry) => entry.slot)
}

interface PassRecord {
  wins: number
  games: number
  remainingFoeHpSum: number
}

export interface RankedRoundCandidate<T> {
  item: T
  wins: number
  games: number
  remainingFoeHpSum: number
  passesCompleted: number
  priorRank: number
  /** Results grouped by the pass that produced them. A partial pass still has
   * a bucket; it only enters the ranking once every candidate has finished it. */
  passes: PassRecord[]
}

function firstPassScore<T>(
  rec: RankedRoundCandidate<T>,
  rankedPasses: number,
): PassRecord {
  let wins = 0
  let games = 0
  let remainingFoeHpSum = 0
  for (let p = 0; p < rankedPasses; p++) {
    const entry = rec.passes[p]
    if (!entry) continue
    wins += entry.wins
    games += entry.games
    remainingFoeHpSum += entry.remainingFoeHpSum
  }
  return { wins, games, remainingFoeHpSum }
}

function compareRoundCandidates<T>(
  a: RankedRoundCandidate<T>,
  b: RankedRoundCandidate<T>,
  rankedPasses: number,
): number {
  // No candidate finished a single pass: nothing is comparable, keep prior order.
  if (rankedPasses <= 0) return a.priorRank - b.priorRank
  const aScore = firstPassScore(a, rankedPasses)
  const bScore = firstPassScore(b, rankedPasses)
  if (aScore.wins !== bScore.wins) return bScore.wins - aScore.wins
  const aMeanHp = aScore.games > 0 ? aScore.remainingFoeHpSum / aScore.games : Infinity
  const bMeanHp = bScore.games > 0 ? bScore.remainingFoeHpSum / bScore.games : Infinity
  if (aMeanHp !== bMeanHp) return aMeanHp - bMeanHp
  return a.priorRank - b.priorRank
}

export async function runHalvingRound<T>(params: {
  candidates: readonly T[]
  roundEnd: number
  workers: number
  fights: readonly {
    trainer: string
    meanSeconds: number
    maxSeconds: number
    makeJob: (candidate: T, seed: number) => TrialGameJob
  }[]
  seedCounts: Map<T, number[]>
  keepCount: number
  now: () => number
  evaluate: TrialDeps['evaluate']
}): Promise<{
  survivors: RankedRoundCandidate<T>[]
  passesPlanned: number
  ranked: RankedRoundCandidate<T>[]
}> {
  const { candidates, roundEnd, workers, fights, seedCounts, keepCount, now, evaluate } = params
  if (candidates.length === 0) {
    return { survivors: [], passesPlanned: 0, ranked: [] }
  }

  const perCandidateCost = fights.reduce((sum, f) => sum + f.meanSeconds, 0)
  const remainingTime = Math.max(0, roundEnd - now())

  let kept = [...candidates]
  let passes = 0
  if (perCandidateCost > 0) {
    passes = Math.floor((remainingTime * workers) / (kept.length * perCandidateCost))
    if (passes < 2) {
      const maxFit = Math.floor((remainingTime * workers) / (2 * perCandidateCost))
      if (maxFit >= 1 && maxFit < kept.length) {
        kept = kept.slice(0, maxFit)
        passes = Math.floor((remainingTime * workers) / (kept.length * perCandidateCost))
      } else if (maxFit < 1) {
        passes = 0
      }
    }
  } else {
    passes = 2
  }

  const records: RankedRoundCandidate<T>[] = kept.map((item, idx) => ({
    item,
    wins: 0,
    games: 0,
    remainingFoeHpSum: 0,
    passesCompleted: 0,
    priorRank: idx,
    passes: [],
  }))

  interface PendingEntry {
    rec: RankedRoundCandidate<T>
    job: TrialGameJob
    pass: number
  }
  let pending: PendingEntry[] = []

  const flush = async (): Promise<void> => {
    if (pending.length === 0) return
    const batch = pending
    pending = []
    const results = await evaluate(batch.map((e) => e.job))
    for (let i = 0; i < batch.length; i++) {
      const { rec, pass } = batch[i]!
      const res = results[i]!
      const passRecord = (rec.passes[pass] ??= { wins: 0, games: 0, remainingFoeHpSum: 0 })
      passRecord.games++
      if (res.won) passRecord.wins++
      passRecord.remainingFoeHpSum += res.remainingFoeHp
      rec.games++
      if (res.won) rec.wins++
      rec.remainingFoeHpSum += res.remainingFoeHp
    }
  }

  let aborted = false
  for (let pass = 0; pass < passes && !aborted; pass++) {
    for (const rec of records) {
      if (aborted) break
      let playedAllFights = true
      for (let f = 0; f < fights.length; f++) {
        const fight = fights[f]!
        if (roundEnd - now() < fight.maxSeconds) {
          aborted = true
          playedAllFights = false
          break
        }
        let counts = seedCounts.get(rec.item)
        if (!counts) {
          counts = fights.map(() => 0)
          seedCounts.set(rec.item, counts)
        }
        const nextSeedNum = counts[f]! + 1
        counts[f] = nextSeedNum
        pending.push({
          rec,
          job: fight.makeJob(rec.item, gameSeed(0, nextSeedNum)),
          pass,
        })
        if (pending.length >= workers) {
          await flush()
        }
      }
      if (playedAllFights) {
        rec.passesCompleted++
      }
    }
  }
  await flush()

  // Every candidate is ranked on the same passes: the first m passes of the
  // candidate that completed the fewest. Games from a later, partial pass stay
  // in the reported aggregate but do not decide the round.
  const rankedPasses =
    records.length > 0
      ? records.reduce((min, r) => Math.min(min, r.passesCompleted), records[0]!.passesCompleted)
      : 0
  const ranked = [...records].sort((a, b) => compareRoundCandidates(a, b, rankedPasses))
  const survivors = ranked.slice(0, keepCount)
  return { survivors, passesPlanned: passes, ranked }
}

export interface Phase3FightPlan {
  trainer: string
  sets: readonly PlayerMonSpec[]
  items: readonly string[]
  tags: readonly RoleTag[]
  ga: TrialGaFinalist | null
  depth2: TrialDepth2Finalist
  roleMaxSeconds: number
  depth2MaxSeconds: number
  levelCap?: number
}

export interface Phase3PoolResult {
  records: { ga: TrialRecord | null; depth2: TrialRecord }[]
  /** The pooled phase wall-clock split by each fight's share of summed game
   * seconds. A fight that played nothing gets 0 when others played. */
  secondsByFight: number[]
}

/**
 * One pooled confirmation phase across every fight. Splitting the budget per
 * fight never let the expensive depth-2 policy start when a fight's share was
 * smaller than a depth-2 game; pooling lets the cheap GA games and the costly
 * depth-2 games share one clock while still checking each job against the
 * full phase's remaining time.
 *
 * Job order is game-major: for n = 1..40, every fight's GA finalist game n
 * (fights without a GA finalist skip), then for n = 1..40 every fight's
 * depth-2 finalist game n. Seeds are `gameSeed(10_000_000, n)` for both.
 */
export async function runPooledPhase3(params: {
  kind: TrialKind
  fights: readonly Phase3FightPlan[]
  workers: number
  phase3EndTarget: number
  now: () => number
  evaluate: TrialDeps['evaluate']
}): Promise<Phase3PoolResult> {
  const { kind, fights, workers, phase3EndTarget, now, evaluate } = params
  const startedAt = now()

  const records = fights.map((fight) => ({
    ga: fight.ga ? { wins: 0, games: 0 } : null,
    depth2: { wins: 0, games: 0 },
  }))
  const gameSeconds = fights.map(() => 0)

  interface PooledJob {
    fightIndex: number
    playerKind: 'ga' | 'depth2'
    player: TrialPlayerConfig
    maxSeconds: number
    seed: number
  }

  const jobs: PooledJob[] = []
  for (let n = 1; n <= PHASE3_MAX_GAMES; n++) {
    for (let f = 0; f < fights.length; f++) {
      const fight = fights[f]!
      if (!fight.ga) continue
      jobs.push({
        fightIndex: f,
        playerKind: 'ga',
        player: { kind: 'role', genome: fight.ga.genome },
        maxSeconds: fight.roleMaxSeconds,
        seed: gameSeed(PHASE3_SEED_OFFSET, n),
      })
    }
  }
  for (let n = 1; n <= PHASE3_MAX_GAMES; n++) {
    for (let f = 0; f < fights.length; f++) {
      const fight = fights[f]!
      jobs.push({
        fightIndex: f,
        playerKind: 'depth2',
        player: { kind: 'expectimax', options: fight.depth2.options, lead: fight.depth2.lead },
        maxSeconds: fight.depth2MaxSeconds,
        seed: gameSeed(PHASE3_SEED_OFFSET, n),
      })
    }
  }

  const fightObjects = new Map<string, PolicyComparisonFight>()
  const fightObjectFor = (fightIndex: number, playerKind: 'ga' | 'depth2'): PolicyComparisonFight => {
    const key = `${fightIndex}|${playerKind}`
    const cached = fightObjects.get(key)
    if (cached) return cached
    const fight = fights[fightIndex]!
    const lead = playerKind === 'ga' ? fight.ga!.genome.lead : fight.depth2.lead
    const built = buildFightObject(
      fight.trainer,
      kind,
      lead,
      fight.sets,
      fight.items,
      fight.tags,
      fight.levelCap,
    )
    fightObjects.set(key, built)
    return built
  }

  let pending: { job: PooledJob; fight: PolicyComparisonFight }[] = []
  const flush = async (): Promise<void> => {
    if (pending.length === 0) return
    const batch = pending
    pending = []
    const results = await evaluate(
      batch.map(({ job, fight }) => ({ fight, player: job.player, seed: job.seed })),
    )
    for (let i = 0; i < batch.length; i++) {
      const job = batch[i]!.job
      const res = results[i]!
      const rec =
        job.playerKind === 'ga' ? records[job.fightIndex]!.ga! : records[job.fightIndex]!.depth2
      rec.games++
      if (res.won) rec.wins++
      gameSeconds[job.fightIndex] += res.seconds
    }
  }

  for (const job of jobs) {
    // Start only when the whole pooled phase still has this player's Phase 0
    // max s/game left; otherwise skip it and keep scanning (a cheaper job may fit).
    if (phase3EndTarget - now() < job.maxSeconds) continue
    pending.push({ job, fight: fightObjectFor(job.fightIndex, job.playerKind) })
    if (pending.length >= workers) await flush()
  }
  await flush()

  const totalSeconds = now() - startedAt
  const totalGameSeconds = gameSeconds.reduce((sum, seconds) => sum + seconds, 0)
  const secondsByFight = fights.map((_, f) =>
    totalGameSeconds > 0
      ? (totalSeconds * gameSeconds[f]!) / totalGameSeconds
      : fights.length > 0
        ? totalSeconds / fights.length
        : 0,
  )

  return { records, secondsByFight }
}

function makeExtraGaSeed(handTagged: Genome): Genome {
  return {
    members: handTagged.members.map((m) => ({
      role: m.role,
      params: m.role === 'support' ? { ...m.params, supportOverKo: false } : { ...m.params },
      sacrificePriority: m.sacrificePriority,
    })),
    lead: handTagged.lead,
    purposeOrder: [...handTagged.purposeOrder],
    purposeFlags: { ...handTagged.purposeFlags },
    switchInSafety: handTagged.switchInSafety,
    otherMoveKoRisk: handTagged.otherMoveKoRisk,
  }
}

/**
 * Scores one spec's foe table for a fight. The foe lead (index 0) really does
 * start under the field the fight's opening sets up, so it keeps the
 * battle-start pass; later foes switch in after that field is gone, so they
 * are scored without it.
 */
export function scoreFoeTableForEntryField(
  data: SimDataBundle,
  trainer: string,
  spec: PlayerMonSpec,
): FoeMatchupEntry[] {
  const lead = scoreFoesForSpec(data, trainer, spec)
  if (lead.length === 0) return lead
  const rest = scoreFoesForSpec(data, trainer, spec, { skipBattleStartPass: true })
  return [lead[0]!, ...rest.slice(1)]
}

// ---------------------------------------------------------------------------
// Main runner
// ---------------------------------------------------------------------------

export async function runTrial(
  data: SimDataBundle,
  inputs: TrialInputs,
  deps: TrialDeps,
): Promise<TrialResult> {
  const cap = inputs.cap ?? DEFAULT_CAP_SECONDS
  const workers = inputs.workers ?? DEFAULT_WORKERS
  const maxUtility = inputs.maxUtility ?? DEFAULT_MAX_UTILITY
  const gaShare = inputs.gaShare ?? DEFAULT_GA_SHARE
  const buildSetsFn = deps.buildSets ?? buildUnitSets

  const fixedEntry = inputs.fixedTeam ? fixedTeamEntryFor(inputs.fixedTeam) : null

  const startTime = deps.now()
  const tsBudgetSeconds = Math.max(0, cap - inputs.cReserve)
  const tsDeadline = startTime + tsBudgetSeconds

  // Set building (charged to TS budget). A fixed team skips the builder.
  const built = fixedEntry
    ? buildFixedTeamSets(fixedEntry, inputs)
    : buildSetsFn(data, inputs.trainers, inputs.species, 3, { maxUtility })
  const setBuildEnd = deps.now()
  const setBuildSeconds = setBuildEnd - startTime

  // Cache foe tables per (fightIndex, speciesIndex, setIndex)
  const foeTableCache = new Map<string, FoeMatchupEntry[]>()
  const getFoeTable = (f: number, s: number, setIdx: number): FoeMatchupEntry[] => {
    const key = `${f}|${s}|${setIdx}`
    let cached = foeTableCache.get(key)
    if (!cached) {
      const set = built.sets[s]![setIdx]!
      // `set.item` is always null: the item lives in `itemsPerFight`, and the
      // same set uses a different item in each fight.
      const item = built.itemsPerFight[s]![setIdx]![f]!
      cached = scoreFoeTableForEntryField(data, inputs.trainers[f]!, { ...set, item })
      foeTableCache.set(key, cached)
    }
    return cached
  }

  // Top 24 assemblies by summed unit score
  const top24 = enumerateTopAssemblies(
    data,
    { trainers: inputs.trainers, species: inputs.species, kind: inputs.kind },
    built,
    getFoeTable,
    24,
  )
  const topAssembly = top24[0]!

  // The fixture entry supplies the lead; the party slots and genome slots are
  // party indices into the entry's order, so `bestLeadForFight` must not
  // re-rank them.
  if (fixedEntry) {
    topAssembly.leads = inputs.trainers.map(() => fixedEntry.lead)
  }

  // Phase 0: 8 games per fight with role, depth 1, depth 2 on the top assembly
  const phase0Start = deps.now()
  const phase0Costs: Record<string, Record<TrialPlayerKind, TrialPlayerCost>> = {}
  const phase0Jobs: {
    trainer: string
    playerKind: TrialPlayerKind
    job: TrialGameJob
  }[] = []

  const topSetups: PolicyFightSetup[] = inputs.trainers.map((trainer, f) => {
    const fight = buildFightObject(
      trainer,
      inputs.kind,
      topAssembly.leads[f]!,
      topAssembly.sets,
      topAssembly.itemsPerFight[f]!,
      topAssembly.roles[trainer]!,
      fixedEntry?.levelCap,
    )
    return buildFightSetup(data, fight)
  })

  for (let f = 0; f < inputs.trainers.length; f++) {
    const trainer = inputs.trainers[f]!
    const lead = topAssembly.leads[f]!
    const fight = buildFightObject(
      trainer,
      inputs.kind,
      lead,
      topAssembly.sets,
      topAssembly.itemsPerFight[f]!,
      topAssembly.roles[trainer]!,
      fixedEntry?.levelCap,
    )
    const handTagged = handTaggedGenome(topSetups[f]!)
    // Depth 1 only serves Phase 1, which a fixed-team run skips.
    const players: { kind: TrialPlayerKind; config: TrialPlayerConfig }[] = [
      { kind: 'role', config: { kind: 'role', genome: handTagged } },
      ...(fixedEntry
        ? []
        : [{ kind: 'depth1' as const, config: { kind: 'expectimax' as const, options: DEFAULT_EXPECTIMAX, lead } }]),
      { kind: 'depth2', config: { kind: 'expectimax', options: DEPTH2_OPTIONS, lead } },
    ]
    for (const p of players) {
      for (let g = 1; g <= PHASE0_GAMES_PER_PLAYER; g++) {
        phase0Jobs.push({
          trainer,
          playerKind: p.kind,
          job: { fight, player: p.config, seed: gameSeed(0, g) },
        })
      }
    }
  }

  const phase0Results = await evaluateChunked(
    deps.evaluate,
    phase0Jobs.map((e) => e.job),
    workers,
  )

  for (const trainer of inputs.trainers) {
    phase0Costs[trainer] = {
      role: { meanSeconds: 0, maxSeconds: 0, games: 0 },
      depth1: { meanSeconds: 0, maxSeconds: 0, games: 0 },
      depth2: { meanSeconds: 0, maxSeconds: 0, games: 0 },
    }
  }

  for (let i = 0; i < phase0Jobs.length; i++) {
    const { trainer, playerKind } = phase0Jobs[i]!
    const res = phase0Results[i]!
    const entry = phase0Costs[trainer]![playerKind]
    entry.meanSeconds += res.seconds
    if (res.seconds > entry.maxSeconds) entry.maxSeconds = res.seconds
    entry.games++
  }
  for (const trainer of inputs.trainers) {
    for (const kind of ['role', 'depth1', 'depth2'] as const) {
      const entry = phase0Costs[trainer]![kind]
      if (entry.games > 0) entry.meanSeconds /= entry.games
    }
  }

  const phase0End = deps.now()
  const phase0Seconds = phase0End - phase0Start

  // Phase split of the remaining TS budget: 30 / 60 / 10 normally, and
  // 0 / 90 / 10 for a fixed-team run whose Phase 1 has nothing to halve.
  const remainingAfterPhase0 = Math.max(0, tsDeadline - phase0End)
  const phase1Budget = (fixedEntry ? 0 : 0.3) * remainingAfterPhase0
  const phase2Budget = (fixedEntry ? 0.9 : 0.6) * remainingAfterPhase0
  const phase3Budget = 0.1 * remainingAfterPhase0

  // -------------------------------------------------------------------------
  // Phase 1 (30%, or 0% for a fixed team): shared sets at depth 1 (24 -> 6 -> 1)
  // -------------------------------------------------------------------------
  const phase1Start = deps.now()
  const phase1EndTarget = phase1Start + phase1Budget

  let winningAssembly: AssemblyCandidate
  let phase1Passes: [number, number]
  if (fixedEntry) {
    // Exactly one assembly and no depth-1 games: there is nothing to halve.
    winningAssembly = topAssembly
    phase1Passes = [0, 0]
  } else {
    const phase1Round1End = phase1Start + phase1Budget / 2

    const phase1SeedCounts = new Map<AssemblyCandidate, number[]>()
    const phase1Fights = inputs.trainers.map((trainer, f) => ({
      trainer,
      meanSeconds: phase0Costs[trainer]!.depth1.meanSeconds,
      maxSeconds: phase0Costs[trainer]!.depth1.maxSeconds,
      makeJob: (cand: AssemblyCandidate, seed: number): TrialGameJob => ({
        fight: buildFightObject(
          trainer,
          inputs.kind,
          cand.leads[f]!,
          cand.sets,
          cand.itemsPerFight[f]!,
          cand.roles[trainer]!,
        ),
        player: {
          kind: 'expectimax',
          options: DEFAULT_EXPECTIMAX,
          lead: cand.leads[f]!,
        },
        seed,
      }),
    }))

    const p1Round1 = await runHalvingRound({
      candidates: top24,
      roundEnd: phase1Round1End,
      workers,
      fights: phase1Fights,
      seedCounts: phase1SeedCounts,
      keepCount: 6,
      now: deps.now,
      evaluate: deps.evaluate,
    })
    const p1Round1Survivors =
      p1Round1.survivors.length > 0
        ? p1Round1.survivors.map((s) => s.item)
        : top24.slice(0, 6)

    const p1Round2 = await runHalvingRound({
      candidates: p1Round1Survivors,
      roundEnd: phase1EndTarget,
      workers,
      fights: phase1Fights,
      seedCounts: phase1SeedCounts,
      keepCount: 1,
      now: deps.now,
      evaluate: deps.evaluate,
    })
    winningAssembly = p1Round2.survivors[0]?.item ?? p1Round1Survivors[0] ?? topAssembly
    phase1Passes = [p1Round1.passesPlanned, p1Round2.passesPlanned]
  }

  const phase1End = deps.now()
  const phase1Seconds = phase1End - phase1Start

  // -------------------------------------------------------------------------
  // Phase 2 (60%): per fight (GA lane + depth-2 lane)
  // -------------------------------------------------------------------------
  const phase2Start = deps.now()
  const phase2EndTarget = phase1EndTarget + phase2Budget
  const fightCount = inputs.trainers.length
  const fightShare = fightCount > 0 ? phase2Budget / fightCount : 0

  const gaWorkers = workers === 1 ? 1 : Math.max(1, Math.min(workers - 1, Math.round(gaShare * workers)))
  const d2Workers = workers === 1 ? 1 : Math.max(1, workers - gaWorkers)

  interface Depth2Config {
    lead: number
    preserveSlot: number | null
    preserveWeight: number
    options: ExpectimaxOptions
  }

  const fightFinalists: {
    trainer: string
    items: string[]
    depth2: TrialDepth2Finalist
    ga: TrialGaFinalist | null
    phase2Timings: TrialFightResult['phase2Timings']
  }[] = []

  for (let f = 0; f < fightCount; f++) {
    const trainer = inputs.trainers[f]!
    const fightStart = deps.now()
    const fightEndTarget = phase1EndTarget + (f + 1) * fightShare
    const items = winningAssembly.itemsPerFight[f]!
    const tags = winningAssembly.roles[trainer]!
    const defaultLead = winningAssembly.leads[f]!
    const baseFight = buildFightObject(
      trainer,
      inputs.kind,
      defaultLead,
      winningAssembly.sets,
      items,
      tags,
      fixedEntry?.levelCap,
    )
    const setup = buildFightSetup(data, baseFight)

    const getSlotFoeTable = (s: number): FoeMatchupEntry[] =>
      getFoeTable(f, s, winningAssembly.indices[s]!)

    const top3Leads = topLeadsForFight(winningAssembly.sets, getSlotFoeTable, 3)
    const top3Preserve = top2HkoMembersForFight(winningAssembly.sets, getSlotFoeTable, 3)
    const preserveOptions: (number | null)[] = [null, ...top3Preserve]

    const d2Configs: Depth2Config[] = []
    for (const lead of top3Leads) {
      for (const preserveSlot of preserveOptions) {
        const preserveWeight = preserveSlot === null ? 0 : 1
        d2Configs.push({
          lead,
          preserveSlot,
          preserveWeight,
          options: { ...DEPTH2_OPTIONS, preserveSlot, preserveWeight },
        })
      }
    }

    const runD2Lane = async (): Promise<{
      finalist: TrialDepth2Finalist
      passes: number[]
      seconds: number
    }> => {
      const laneStart = deps.now()
      const r1End = fightStart + fightShare / 2
      const seedCounts = new Map<Depth2Config, number[]>()
      const fightSpec = [
        {
          trainer,
          meanSeconds: phase0Costs[trainer]!.depth2.meanSeconds,
          maxSeconds: phase0Costs[trainer]!.depth2.maxSeconds,
          makeJob: (cfg: Depth2Config, seed: number): TrialGameJob => ({
            fight: buildFightObject(
              trainer,
              inputs.kind,
              cfg.lead,
              winningAssembly.sets,
              items,
              tags,
              fixedEntry?.levelCap,
            ),
            player: { kind: 'expectimax', options: cfg.options, lead: cfg.lead },
            seed,
          }),
        },
      ]

      const r1 = await runHalvingRound({
        candidates: d2Configs,
        roundEnd: r1End,
        workers: d2Workers,
        fights: fightSpec,
        seedCounts,
        keepCount: 4,
        now: deps.now,
        evaluate: deps.evaluate,
      })
      const r1Survivors =
        r1.survivors.length > 0 ? r1.survivors.map((s) => s.item) : d2Configs.slice(0, 4)

      const r2 = await runHalvingRound({
        candidates: r1Survivors,
        roundEnd: fightEndTarget,
        workers: d2Workers,
        fights: fightSpec,
        seedCounts,
        keepCount: 1,
        now: deps.now,
        evaluate: deps.evaluate,
      })
      const winnerRec = r2.survivors[0]
      const winner = winnerRec?.item ?? r1Survivors[0] ?? d2Configs[0]!
      const laneEnd = deps.now()

      return {
        finalist: {
          lead: winner.lead,
          preserveSlot: winner.preserveSlot,
          preserveWeight: winner.preserveWeight,
          options: winner.options,
          round2Record: {
            wins: winnerRec?.wins ?? 0,
            games: winnerRec?.games ?? 0,
          },
          record: { wins: 0, games: 0 },
        },
        passes: [r1.passesPlanned, r2.passesPlanned],
        seconds: laneEnd - laneStart,
      }
    }

    const runGaLane = async (): Promise<{
      finalist: TrialGaFinalist | null
      generationsRun: number
      gamesPlayed: number
      seconds: number
    }> => {
      const laneStart = deps.now()
      const roleMean = phase0Costs[trainer]!.role.meanSeconds
      const laneWorkerSeconds = fightShare * gaWorkers
      // Plan T4: G = lane worker-seconds / Phase 0 role-policy mean s/game.
      // A normal run caps at 10; a fixed-team run with no explicit cap is
      // sized from the budget. `gaMaxGenerations` overrides either.
      const uncappedFixed = Boolean(fixedEntry) && inputs.gaMaxGenerations === undefined
      const generationCap = inputs.gaMaxGenerations ?? (fixedEntry ? Infinity : 10)
      let generations: number
      if (roleMean > 0) {
        const affordable = Math.max(
          0,
          Math.floor((laneWorkerSeconds / roleMean - 92) / 94),
        )
        generations = uncappedFixed ? affordable : Math.max(0, Math.min(generationCap, affordable))
      } else {
        // No measurement to size from: generation 0 only for an uncapped
        // fixed-team run, otherwise the old 10 capped by any explicit flag.
        generations = uncappedFixed ? 0 : Math.min(generationCap, 10)
      }

      const space = gaSpaceFor(setup)
      const handTagged = handTaggedGenome(setup)
      const extraSeeds = [makeExtraGaSeed(handTagged)]

      const gaResult = await runRoleGaAsync({
        space,
        handTagged,
        gaSeed: inputs.seed + f,
        generations,
        extraSeeds,
        deadline: () => deps.now() >= fightEndTarget,
        evaluateBatch: async (jobs: GaEvalJob[]) => {
          const trialJobs: TrialGameJob[] = jobs.map((job) => ({
            fight: buildFightObject(
              trainer,
              inputs.kind,
              job.genome.lead,
              winningAssembly.sets,
              items,
              tags,
              fixedEntry?.levelCap,
            ),
            player: { kind: 'role', genome: job.genome },
            seed: job.seed,
          }))
          const results = await evaluateChunked(deps.evaluate, trialJobs, gaWorkers)
          return results.map((r) => ({ won: r.won, fitness: r.fitness }))
        },
      })

      const lastGen = gaResult.generations[gaResult.generations.length - 1]
      const best = lastGen ? selectFinalBest(lastGen.individuals, 16) : null
      const laneEnd = deps.now()

      return {
        finalist: best
          ? {
              genome: best.genome,
              generationsRun: gaResult.generations.length,
              gamesPlayed: gaResult.totalGames,
              phase2Record: { wins: best.wins, games: best.games },
              record: { wins: 0, games: 0 },
            }
          : null,
        generationsRun: gaResult.generations.length,
        gamesPlayed: gaResult.totalGames,
        seconds: laneEnd - laneStart,
      }
    }

    const [d2LaneResult, gaLaneResult] = await Promise.all([runD2Lane(), runGaLane()])

    fightFinalists.push({
      trainer,
      items,
      depth2: d2LaneResult.finalist,
      ga: gaLaneResult.finalist,
      phase2Timings: {
        depth2Seconds: d2LaneResult.seconds,
        gaSeconds: gaLaneResult.seconds,
        depth2Passes: d2LaneResult.passes,
        gaGenerations: gaLaneResult.generationsRun,
        gaGames: gaLaneResult.gamesPlayed,
      },
    })
  }

  const phase2End = deps.now()
  const phase2Seconds = phase2End - phase2Start

  // -------------------------------------------------------------------------
  // Phase 3 (10%): one pooled confirmation round across all fights (up to 40
  // games each, GA first). Pooling is what lets the expensive depth-2 policy
  // start at all when a per-fight share would be below its max s/game.
  // -------------------------------------------------------------------------
  const phase3Start = deps.now()
  const phase3EndTarget = phase2EndTarget + phase3Budget

  const phase3Plans: Phase3FightPlan[] = fightFinalists.map((ff) => ({
    trainer: ff.trainer,
    sets: winningAssembly.sets,
    items: ff.items,
    tags: winningAssembly.roles[ff.trainer]!,
    ga: ff.ga,
    depth2: ff.depth2,
    roleMaxSeconds: phase0Costs[ff.trainer]!.role.maxSeconds,
    depth2MaxSeconds: phase0Costs[ff.trainer]!.depth2.maxSeconds,
    ...(fixedEntry?.levelCap !== undefined ? { levelCap: fixedEntry.levelCap } : {}),
  }))

  const phase3Pool = await runPooledPhase3({
    kind: inputs.kind,
    fights: phase3Plans,
    workers,
    phase3EndTarget,
    now: deps.now,
    evaluate: deps.evaluate,
  })

  const finalFights: TrialFightResult[] = []
  for (let f = 0; f < fightFinalists.length; f++) {
    const ff = fightFinalists[f]!
    const pooled = phase3Pool.records[f]!
    if (ff.ga && pooled.ga) ff.ga.record = pooled.ga
    ff.depth2.record = pooled.depth2
    const tsChoice = chooseFinalist(pooled.ga, pooled.depth2)

    finalFights.push({
      trainer: ff.trainer,
      itemPerSpecies: ff.items,
      tsChoice,
      depth2: ff.depth2,
      ga: ff.ga,
      phase2Timings: ff.phase2Timings,
      phase3Timings: {
        seconds: phase3Pool.secondsByFight[f]!,
        gaGames: pooled.ga?.games ?? 0,
        depth2Games: pooled.depth2.games,
      },
    })
  }

  const phase3End = deps.now()
  const phase3Seconds = phase3End - phase3Start

  return {
    inputs: {
      trainers: inputs.trainers,
      species: inputs.species,
      kind: inputs.kind,
      cap,
      cReserve: inputs.cReserve,
      workers,
      seed: inputs.seed,
      maxUtility,
      gaShare,
    },
    sets: winningAssembly.sets,
    userAuthoredSets: Boolean(fixedEntry),
    roles: winningAssembly.roles,
    fights: finalFights,
    phase0Costs,
    timings: {
      tsBudgetSeconds,
      setBuildSeconds,
      phase0Seconds,
      phase1Seconds,
      phase2Seconds,
      phase3Seconds,
      phase1BudgetSeconds: phase1Budget,
      phase2BudgetSeconds: phase2Budget,
      phase3BudgetSeconds: phase3Budget,
      totalSeconds: phase3End - startTime,
      phase1Passes,
    },
  }
}
