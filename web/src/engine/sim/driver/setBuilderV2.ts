// sbv2c: set builder v2 -- swap loop over phantom-pass queues, then halving
// over item, ability and nature/EV candidates.

import { STAT_KEYS, type StatKey } from '../../types'
import {
  gameSeed,
  type PolicyComparisonFight,
  type PolicyComparisonMember,
} from './policyComparison'
import { runPhantomPass, withUtilityOn, type PhantomPassResult } from './phantomPass'
import type { Genome } from './roleGa'
import { runHalvingRound, type TrialDeps, type TrialGameJob } from './trialSolve'

export interface MonCandidates {
  shortlist: string[]
  tieScore?: number[]
  items: (string | null)[][]
  abilities: (string | null)[]
  presets: { nature: string; evs: Partial<Record<StatKey, number>> }[]
}

export interface RefineOptions {
  fights: PolicyComparisonFight[]
  genomeFor: (fight: PolicyComparisonFight) => Genome
  candidates: MonCandidates[]
  fightCosts: { meanSeconds: number; maxSeconds: number }[]
  workers: number
  seed: number
  G: number
  N: number
  margin: number
  S: number
  cap: number
  halvingRoundSeconds: number
}

export type RefineLogEntry =
  | {
      kind: 'phantom'
      mon: number
      kStar: number | null
      best: { moveId: string; score: number } | null
      decisions: number
      seconds: number
    }
  | {
      kind: 'ab'
      mon: number
      slot: number
      from: string | null
      to: string
      winsA: number
      winsB: number
      games: number
      accepted: boolean
    }
  | {
      kind: 'halving'
      stage: 'item' | 'ability' | 'preset'
      mon: number
      fight: number | null
      ranked: { candidate: string; wins: number; games: number }[]
      chosen: string
    }

export type RefineStage = 'swaps' | 'items' | 'abilities' | 'presets'

export interface RefineResult {
  fights: PolicyComparisonFight[]
  log: RefineLogEntry[]
  skipped: RefineStage[]
}

type Preset = MonCandidates['presets'][number]

interface MonPatch {
  moves?: (string | null)[]
  ability?: string | null
  item?: string | null
  nature?: string
  evs?: Partial<Record<StatKey, number>>
}

interface SwapEntry {
  moveId: string
  kStar: number
  score: number
}

interface HalvingFightSpec<T> {
  trainer: string
  meanSeconds: number
  maxSeconds: number
  makeJob: (candidate: T, seed: number) => TrialGameJob
}

const STAGES: readonly RefineStage[] = ['swaps', 'items', 'abilities', 'presets']

function presetEquals(a: Preset, b: Preset): boolean {
  if (a.nature !== b.nature) return false
  for (const key of STAT_KEYS) {
    if ((a.evs[key] ?? 0) !== (b.evs[key] ?? 0)) return false
  }
  return true
}

function withCurrentFirst<T>(candidates: readonly T[], current: T): T[] {
  const out: T[] = [current]
  for (const candidate of candidates) {
    if (!out.includes(candidate)) out.push(candidate)
  }
  return out
}

function labelNullable(candidate: string | null): string {
  return candidate === null ? 'none' : candidate
}

/** Copy of `fights` with a member's fields changed. Move, ability, nature and
 * EV changes apply to every fight; an item change applies only to `fight`. */
function withMon(
  fights: PolicyComparisonFight[],
  mon: number,
  patch: MonPatch,
  fight?: number,
): PolicyComparisonFight[] {
  return fights.map((source, fi) => {
    const team = source.team.map((member, slot) => {
      const next: PolicyComparisonMember = {
        ...member,
        moves: [...member.moves],
        evs: { ...member.evs },
      }
      if (slot !== mon) return next
      if (patch.moves !== undefined) next.moves = [...patch.moves]
      if (patch.ability !== undefined) next.ability = patch.ability
      if (patch.nature !== undefined) next.nature = patch.nature
      if (patch.evs !== undefined) next.evs = { ...patch.evs }
      if (patch.item !== undefined && fi === fight) next.item = patch.item
      return next
    })
    return { ...source, team }
  })
}

function buildSwapQueue(result: PhantomPassResult, shortlist: readonly string[]): SwapEntry[] {
  const kStar = result.kStar
  if (kStar === null) return []
  const meanLoss = result.meanLoss[kStar]
  if (meanLoss === undefined || Number.isNaN(meanLoss)) return []
  const entries: { entry: SwapEntry; order: number }[] = []
  const seen = new Set<string>()
  shortlist.forEach((moveId, order) => {
    if (seen.has(moveId)) return
    seen.add(moveId)
    const gain = result.meanGain[moveId]
    if (gain === undefined) return
    const score = gain - meanLoss
    if (!(score > 0)) return
    entries.push({ entry: { moveId, kStar, score }, order })
  })
  entries.sort((a, b) => b.entry.score - a.entry.score || a.order - b.order)
  return entries.map((item) => item.entry)
}

function pickSlot(queues: readonly SwapEntry[][]): number {
  let best = -1
  let bestScore = -Infinity
  for (let i = 0; i < queues.length; i++) {
    const queue = queues[i]
    if (!queue || queue.length === 0) continue
    const score = queue[0]!.score
    if (best < 0 || score > bestScore) {
      best = i
      bestScore = score
    }
  }
  return best
}

async function runHalving<T>(params: {
  candidates: readonly T[]
  stage: 'item' | 'ability' | 'preset'
  mon: number
  fight: number | null
  label: (candidate: T) => string
  fights: readonly HalvingFightSpec<T>[]
  workers: number
  halvingRoundSeconds: number
  capEnd: number
  now: () => number
  evaluate: TrialDeps['evaluate']
}): Promise<{ winner: T; entry: RefineLogEntry }> {
  const {
    candidates,
    stage,
    mon,
    fight,
    label,
    fights,
    workers,
    halvingRoundSeconds,
    capEnd,
    now,
    evaluate,
  } = params
  const seedCounts = new Map<T, number[]>()

  const round1 = await runHalvingRound<T>({
    candidates,
    roundEnd: Math.min(now() + halvingRoundSeconds, capEnd),
    workers,
    fights,
    seedCounts,
    keepCount: 2,
    now,
    evaluate,
  })
  const round1Survivors =
    round1.survivors.length > 0
      ? round1.survivors.map((s) => s.item)
      : candidates.slice(0, 2)

  const round2 = await runHalvingRound<T>({
    candidates: round1Survivors,
    roundEnd: Math.min(now() + halvingRoundSeconds, capEnd),
    workers,
    fights,
    seedCounts,
    keepCount: 1,
    now,
    evaluate,
  })

  const winner = round2.survivors[0]?.item ?? candidates[0]!
  const ranked = round2.ranked.length > 0 ? round2.ranked : round1.ranked
  const entry: RefineLogEntry = {
    kind: 'halving',
    stage,
    mon,
    fight,
    ranked: ranked.map((record) => ({
      candidate: label(record.item),
      wins: record.wins,
      games: record.games,
    })),
    chosen: label(winner),
  }
  return { winner, entry }
}

export async function refineTeamSets(
  opts: RefineOptions,
  deps: Pick<TrialDeps, 'evaluate' | 'now'>,
): Promise<RefineResult> {
  const capEnd = deps.now() + opts.cap
  let current = structuredClone(opts.fights)
  const log: RefineLogEntry[] = []
  const slotCount = opts.candidates.length

  const skipFrom = (stage: RefineStage): RefineResult => {
    const index = STAGES.indexOf(stage)
    return { fights: current, log, skipped: [...STAGES.slice(index)] }
  }

  // ---- Stage 1: swaps ------------------------------------------------------

  const queues: SwapEntry[][] = Array.from({ length: slotCount }, () => [])

  for (let i = 0; i < slotCount; i++) {
    const cand = opts.candidates[i]
    if (!cand || cand.shortlist.length === 0) continue
    if (deps.now() >= capEnd) return skipFrom('swaps')
    const result = await runPhantomPass(
      {
        fights: current,
        genomes: current.map((fight) => opts.genomeFor(fight)),
        mon: i,
        shortlist: cand.shortlist,
        games: opts.G,
        seed: opts.seed + 101 * i,
        ...(cand.tieScore !== undefined ? { tieScore: cand.tieScore } : {}),
      },
      deps,
    )
    log.push({
      kind: 'phantom',
      mon: i,
      kStar: result.kStar,
      best: result.best,
      decisions: result.decisions,
      seconds: result.seconds,
    })
    queues[i] = buildSwapQueue(result, cand.shortlist)
  }

  let trials = 0
  while (trials < opts.S) {
    const slot = pickSlot(queues)
    if (slot < 0) break
    if (deps.now() >= capEnd) return skipFrom('swaps')
    const entry = queues[slot]!.shift()!
    const { moveId, kStar } = entry
    const armA = current
    const baseMoves = armA[0]!.team[slot]!.moves
    const from = baseMoves[kStar] ?? null
    const newMoves = [...baseMoves]
    newMoves[kStar] = moveId
    const armB = withMon(armA, slot, { moves: newMoves })

    // genomes are read once per (arm, fight), not per job
    const genomesA = armA.map((fight) => withUtilityOn(opts.genomeFor(fight)))
    const genomesB = armB.map((fight) => withUtilityOn(opts.genomeFor(fight)))
    const jobsA: TrialGameJob[] = []
    const jobsB: TrialGameJob[] = []
    for (let f = 0; f < armA.length; f++) {
      for (let g = 1; g <= opts.N; g++) {
        const seed = gameSeed(opts.seed + 7919 * (trials + 1) + f, g)
        jobsA.push({
          fight: armA[f]!,
          player: { kind: 'role', genome: genomesA[f]! },
          seed,
        })
        jobsB.push({
          fight: armB[f]!,
          player: { kind: 'role', genome: genomesB[f]! },
          seed,
        })
      }
    }
    const jobs = [...jobsA, ...jobsB]
    const results = await deps.evaluate(jobs)
    const half = jobs.length / 2
    let winsA = 0
    let winsB = 0
    for (let k = 0; k < half; k++) {
      if (results[k]?.won) winsA++
      if (results[k + half]?.won) winsB++
    }
    const accepted = winsB >= winsA + opts.margin
    log.push({
      kind: 'ab',
      mon: slot,
      slot: kStar,
      from,
      to: moveId,
      winsA,
      winsB,
      games: armA.length * opts.N,
      accepted,
    })
    trials += 1

    if (accepted) {
      current = armB
      const cand = opts.candidates[slot]!
      const reResult = await runPhantomPass(
        {
          fights: current,
          genomes: current.map((fight) => opts.genomeFor(fight)),
          mon: slot,
          shortlist: cand.shortlist,
          games: opts.G,
          seed: opts.seed + 101 * slot + 13 * trials,
          ...(cand.tieScore !== undefined ? { tieScore: cand.tieScore } : {}),
        },
        deps,
      )
      log.push({
        kind: 'phantom',
        mon: slot,
        kStar: reResult.kStar,
        best: reResult.best,
        decisions: reResult.decisions,
        seconds: reResult.seconds,
      })
      queues[slot] = buildSwapQueue(reResult, cand.shortlist)
    }
  }

  // ---- Stage 2: items, per slot and fight ----------------------------------

  for (let i = 0; i < slotCount; i++) {
    const cand = opts.candidates[i]
    if (!cand) continue
    for (let f = 0; f < current.length; f++) {
      const member = current[f]?.team[i]
      if (!member) continue
      const ordered = withCurrentFirst(cand.items[f] ?? [], member.item)
      if (ordered.length <= 1) continue
      if (deps.now() >= capEnd) return skipFrom('items')
      const fightsNow = current
      const fightEntries: HalvingFightSpec<string | null>[] = [
        {
          trainer: fightsNow[f]!.trainer,
          meanSeconds: opts.fightCosts[f]?.meanSeconds ?? 0,
          maxSeconds: opts.fightCosts[f]?.maxSeconds ?? 0,
          makeJob: (candidate: string | null, seed: number): TrialGameJob => {
            const fightWithCandidate = withMon(fightsNow, i, { item: candidate }, f)[f]!
            return {
              fight: fightWithCandidate,
              player: {
                kind: 'role',
                genome: withUtilityOn(opts.genomeFor(fightWithCandidate)),
              },
              seed,
            }
          },
        },
      ]
      const { winner, entry } = await runHalving({
        candidates: ordered,
        stage: 'item',
        mon: i,
        fight: f,
        label: labelNullable,
        fights: fightEntries,
        workers: opts.workers,
        halvingRoundSeconds: opts.halvingRoundSeconds,
        capEnd,
        now: deps.now,
        evaluate: deps.evaluate,
      })
      log.push(entry)
      current = withMon(current, i, { item: winner }, f)
    }
  }

  // ---- Stage 3: abilities, per slot over all fights ------------------------

  for (let i = 0; i < slotCount; i++) {
    const cand = opts.candidates[i]
    if (!cand) continue
    const firstMember = current[0]?.team[i]
    if (!firstMember) continue
    const ordered = withCurrentFirst(cand.abilities, firstMember.ability)
    if (ordered.length <= 1) continue
    if (deps.now() >= capEnd) return skipFrom('abilities')
    const fightsNow = current
    const fightEntries: HalvingFightSpec<string | null>[] = fightsNow.map((fight, f) => ({
      trainer: fight.trainer,
      meanSeconds: opts.fightCosts[f]?.meanSeconds ?? 0,
      maxSeconds: opts.fightCosts[f]?.maxSeconds ?? 0,
      makeJob: (candidate: string | null, seed: number): TrialGameJob => {
        const fightWithCandidate = withMon(fightsNow, i, { ability: candidate })[f]!
        return {
          fight: fightWithCandidate,
          player: {
            kind: 'role',
            genome: withUtilityOn(opts.genomeFor(fightWithCandidate)),
          },
          seed,
        }
      },
    }))
    const { winner, entry } = await runHalving({
      candidates: ordered,
      stage: 'ability',
      mon: i,
      fight: null,
      label: labelNullable,
      fights: fightEntries,
      workers: opts.workers,
      halvingRoundSeconds: opts.halvingRoundSeconds,
      capEnd,
      now: deps.now,
      evaluate: deps.evaluate,
    })
    log.push(entry)
    current = withMon(current, i, { ability: winner })
  }

  // ---- Stage 4: nature/EV presets, per slot over all fights ----------------

  for (let i = 0; i < slotCount; i++) {
    const cand = opts.candidates[i]
    if (!cand) continue
    const firstMember = current[0]?.team[i]
    if (!firstMember) continue
    const currentPreset: Preset = { nature: firstMember.nature, evs: { ...firstMember.evs } }
    const equalIndex = cand.presets.findIndex((preset) => presetEquals(preset, currentPreset))
    let ordered: Preset[]
    if (equalIndex >= 0) {
      ordered = [
        cand.presets[equalIndex]!,
        ...cand.presets.slice(0, equalIndex),
        ...cand.presets.slice(equalIndex + 1),
      ]
    } else {
      ordered = [currentPreset, ...cand.presets]
    }
    if (ordered.length <= 1) continue
    if (deps.now() >= capEnd) return skipFrom('presets')
    const fightsNow = current
    const fightEntries: HalvingFightSpec<Preset>[] = fightsNow.map((fight, f) => ({
      trainer: fight.trainer,
      meanSeconds: opts.fightCosts[f]?.meanSeconds ?? 0,
      maxSeconds: opts.fightCosts[f]?.maxSeconds ?? 0,
      makeJob: (candidate: Preset, seed: number): TrialGameJob => {
        const fightWithCandidate = withMon(fightsNow, i, {
          nature: candidate.nature,
          evs: candidate.evs,
        })[f]!
        return {
          fight: fightWithCandidate,
          player: {
            kind: 'role',
            genome: withUtilityOn(opts.genomeFor(fightWithCandidate)),
          },
          seed,
        }
      },
    }))
    const { winner, entry } = await runHalving({
      candidates: ordered,
      stage: 'preset',
      mon: i,
      fight: null,
      label: (preset) => preset.nature,
      fights: fightEntries,
      workers: opts.workers,
      halvingRoundSeconds: opts.halvingRoundSeconds,
      capEnd,
      now: deps.now,
      evaluate: deps.evaluate,
    })
    log.push(entry)
    current = withMon(current, i, { nature: winner.nature, evs: winner.evs })
  }

  return { fights: current, log, skipped: [] }
}
