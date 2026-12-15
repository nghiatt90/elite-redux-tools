// sbv2b: phantom pass -- per-decision move values inside role games.

import { gameSeed, type PolicyComparisonFight } from './policyComparison'
import type { Genome } from './roleGa'
import type { TrialDeps, TrialGameJob } from './trialSolve'

export interface PhantomPassInput {
  /** The unit's fights, each with the team whose sets are being refined. */
  fights: PolicyComparisonFight[]
  /** One per fight, aligned with `fights`. */
  genomes: Genome[]
  /** Party slot under study. */
  mon: number
  shortlist: string[]
  /** G: games per fight. */
  games: number
  seed: number
  /** Optional, length 4: lower wins a tie after chosenCounts (v1 table score). */
  tieScore?: number[]
}

export interface PhantomPassResult {
  mon: number
  /** Length 4; NaN for an empty slot. */
  meanLoss: number[]
  /** null when the mon made no decision. */
  kStar: number | null
  meanGain: Record<string, number>
  /** score = meanGain[moveId] - meanLoss[kStar]. */
  best: { moveId: string; score: number } | null
  /** Loss-sweep decisions (the gain sweep plays the same games). */
  decisions: number
  /** `deps.now()` difference over the whole pass. */
  seconds: number
}

/** The slot with the smallest non-NaN mean loss; ties go to the smaller
 * `chosenCounts`, then the smaller `tieScore[k]` when given, then the lower
 * slot. Null when every entry is NaN. */
export function pickKStar(
  meanLoss: number[],
  chosenCounts: number[],
  tieScore?: number[],
): number | null {
  let best: number | null = null
  for (let k = 0; k < meanLoss.length; k++) {
    const loss = meanLoss[k]
    if (loss === undefined || Number.isNaN(loss)) continue
    if (best === null) {
      best = k
      continue
    }
    const bestLoss = meanLoss[best]!
    if (loss < bestLoss) {
      best = k
      continue
    }
    if (loss > bestLoss) continue
    const chosen = chosenCounts[k] ?? 0
    const bestChosen = chosenCounts[best] ?? 0
    if (chosen < bestChosen) {
      best = k
      continue
    }
    if (chosen > bestChosen) continue
    if (tieScore !== undefined) {
      const score = tieScore[k]
      const bestScore = tieScore[best]
      if (score !== undefined && bestScore !== undefined && score < bestScore) {
        best = k
      }
    }
  }
  return best
}

/** Copy of a genome with every member's utility flag set. The pass plays games
 * with utility on so a low-value move shows up as a loss. */
export function withUtilityOn(genome: Genome): Genome {
  return {
    ...genome,
    members: genome.members.map((member) => ({
      ...member,
      params: { ...member.params },
      utility: true,
    })),
    purposeOrder: [...genome.purposeOrder],
    purposeFlags: { ...genome.purposeFlags },
  }
}

export async function runPhantomPass(
  input: PhantomPassInput,
  deps: Pick<TrialDeps, 'evaluate' | 'now'>,
): Promise<PhantomPassResult> {
  const started = deps.now()

  const firstFight = input.fights[0]
  if (!firstFight) throw new Error('runPhantomPass: no fights')
  const firstMon = firstFight.team[input.mon]
  if (!firstMon) throw new Error(`runPhantomPass: no party slot ${input.mon} in fight 0`)
  for (let f = 1; f < input.fights.length; f++) {
    const member = input.fights[f]!.team[input.mon]
    if (!member) throw new Error(`runPhantomPass: no party slot ${input.mon} in fight ${f}`)
    if (member.species !== firstMon.species) {
      throw new Error(`runPhantomPass: fight ${f} species differs from fight 0 at slot ${input.mon}`)
    }
    const sameMoves =
      member.moves.length === firstMon.moves.length &&
      member.moves.every((moveId, i) => moveId === firstMon.moves[i])
    if (!sameMoves) {
      throw new Error(`runPhantomPass: fight ${f} moves differ from fight 0 at slot ${input.mon}`)
    }
  }

  const carried = new Set<string>(
    firstMon.moves.filter((moveId): moveId is string => moveId !== null),
  )
  const shortlist: string[] = []
  for (const moveId of input.shortlist) {
    if (carried.has(moveId)) continue
    if (shortlist.includes(moveId)) continue
    shortlist.push(moveId)
  }

  const utilityOn: Genome[] = input.genomes.map((genome) => withUtilityOn(genome))

  const makeJobs = (kStar: number | null, moves: string[]): TrialGameJob[] => {
    const jobs: TrialGameJob[] = []
    for (let f = 0; f < input.fights.length; f++) {
      for (let g = 1; g <= input.games; g++) {
        const seed = gameSeed(input.seed + f, g)
        jobs.push({
          fight: input.fights[f]!,
          player: { kind: 'role', genome: utilityOn[f]! },
          seed,
          phantom: { mon: input.mon, shortlist: moves, kStar, seed },
        })
      }
    }
    return jobs
  }

  const lossResults = await deps.evaluate(makeJobs(null, []))
  const losses = [0, 0, 0, 0]
  const chosenCounts = [0, 0, 0, 0]
  let decisions = 0
  for (const result of lossResults) {
    const sums = result.phantom
    if (!sums) throw new Error('runPhantomPass: result missing phantom sums')
    for (let k = 0; k < 4; k++) {
      losses[k] = (losses[k] ?? 0) + (sums.losses[k] ?? 0)
      chosenCounts[k] = (chosenCounts[k] ?? 0) + (sums.chosenCounts[k] ?? 0)
    }
    decisions += sums.decisions
  }

  const isCarried = (k: number): boolean => firstMon.moves[k] != null

  if (decisions === 0) {
    const meanLoss = [0, 1, 2, 3].map((k) => (isCarried(k) ? 0 : NaN))
    return {
      mon: input.mon,
      meanLoss,
      kStar: null,
      meanGain: {},
      best: null,
      decisions: 0,
      seconds: deps.now() - started,
    }
  }

  const meanLoss = [0, 1, 2, 3].map((k) => (isCarried(k) ? (losses[k] ?? 0) / decisions : NaN))
  const kStar = pickKStar(meanLoss, chosenCounts, input.tieScore)

  if (kStar === null || shortlist.length === 0) {
    return {
      mon: input.mon,
      meanLoss,
      kStar,
      meanGain: {},
      best: null,
      decisions,
      seconds: deps.now() - started,
    }
  }

  const gainResults = await deps.evaluate(makeJobs(kStar, shortlist))
  const gains: Record<string, number> = Object.fromEntries(shortlist.map((moveId) => [moveId, 0]))
  let gainDecisions = 0
  for (const result of gainResults) {
    const sums = result.phantom
    if (!sums) throw new Error('runPhantomPass: result missing phantom sums')
    for (const moveId of shortlist) {
      gains[moveId] = (gains[moveId] ?? 0) + (sums.gains[moveId] ?? 0)
    }
    gainDecisions += sums.decisions
  }
  if (gainDecisions !== decisions) {
    throw new Error(
      `runPhantomPass: gain batch decisions ${gainDecisions} != loss batch decisions ${decisions}`,
    )
  }

  const meanGain: Record<string, number> = {}
  for (const moveId of shortlist) {
    meanGain[moveId] = (gains[moveId] ?? 0) / gainDecisions
  }

  let bestMove = shortlist[0]!
  for (const moveId of shortlist) {
    if (meanGain[moveId]! > meanGain[bestMove]!) bestMove = moveId
  }
  const best = {
    moveId: bestMove,
    score: meanGain[bestMove]! - meanLoss[kStar]!,
  }

  return {
    mon: input.mon,
    meanLoss,
    kStar,
    meanGain,
    best,
    decisions,
    seconds: deps.now() - started,
  }
}
