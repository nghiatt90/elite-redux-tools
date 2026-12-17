import type { PlayerChoice } from './expectimax'
import { switchChoice, type PredictionView } from './rolePolicy'
import { activeCanDamage, activeIsSpent, stayAndAttackChoice } from './sacrificeStay'
import type { BattleSession } from './session'
import {
  acceptableSwitchIn,
  compareSacrificeRank,
  livingBenchSlots,
  pickBestBench,
  predictedAgainstCandidate,
  preserveSlotFor,
  scoreBench,
  theirActiveHp,
  type BenchScore,
  type TeamGenes,
} from './teamBench'
import { evaluateFodderCandidate } from './teamFodderBenefit'
import {
  DEFAULT_FODDER_SEEDS,
  fodderCandidates,
  staticFodderGap,
  type FodderAbilityGap,
  type FodderAbilityTriggers,
} from './teamFodderProbe'
import { isGoodCounter } from './teamStay'
import type { ChosenAction } from '../turnOrder'

/**
 * Which of a bench mon's abilities and innates fire usefully when it is hit,
 * touched or faints. The game decides applicability: the sim runs the predicted
 * turn twice on cloned sessions, once with the ability and once with it nulled,
 * and a gain in the WITH run marks it usable. No condition (contact, Long Reach,
 * canBeBurned, Clear Body, survival) is copied -- the ability's own port is the
 * only source of truth. `gaps` enumerates what the sim cannot evaluate.
 */
export function fodderAbilityTriggers(
  session: BattleSession,
  slot: number,
  view: PredictionView,
  seeds: readonly number[] = DEFAULT_FODDER_SEEDS,
): FodderAbilityTriggers {
  const reserve = session.state.sides[0].party[slot]
  if (!reserve || reserve.speciesId === null || reserve.hp <= 0) return { usable: [], gaps: [] }

  const candidates = fodderCandidates(reserve)
  if (candidates.length === 0) return { usable: [], gaps: [] }

  const action = view.predictedAction
  const hasPrediction =
    action !== null && action.action === 'USE_MOVE' && Boolean(action.chosenMove?.id ?? action.moveToBeUsed?.id)

  const usable: string[] = []
  const gaps: FodderAbilityGap[] = []
  const pushGap = (gap: FodderAbilityGap): void => {
    if (!gaps.some((g) => g.abilityId === gap.abilityId && g.hook === gap.hook)) gaps.push(gap)
  }

  for (const candidate of candidates) {
    const staticGap = staticFodderGap(candidate.abilityId, candidate.hook)
    if (staticGap) {
      pushGap(staticGap)
      continue
    }
    if (!hasPrediction) continue
    const result = evaluateFodderCandidate(session, slot, reserve, candidate, view, action as ChosenAction, seeds)
    if (result.usable) {
      if (!usable.includes(candidate.abilityId)) usable.push(candidate.abilityId)
    } else if (result.missing) {
      pushGap({ abilityId: candidate.abilityId, hook: candidate.hook, missing: result.missing })
    }
  }

  return { usable, gaps }
}

/** sacrifice: our active mon is not staying under the stay test, their active mon
 * is alive, at least one living bench slot is a good counter that cannot enter safely,
 * and no good counter can enter safely. The fodder pool is every living bench slot
 * but the designated counter. A pool slot whose ability or innate fires usefully
 * (the 32-seed probe) is switched in first: the lowest-ranked of those, even when
 * the active mon ranks lowest, and never the preserve member. With no such slot,
 * the lowest-ranked pool slot is switched in unless the active mon itself ranks
 * lowest, in which case it stays and attacks. The designated counter is returned
 * so the layer can send it in for free after the fodder faints. A `continuation`
 * (the mon this sacrifice just switched in, still facing the same foe) is the one
 * exception to the one-sacrifice-per-foe guard, and it may only return the stay
 * branch -- a switch it would otherwise take becomes null. MODEL CHOICE
 * (owner, 2026-12-03): fodder is a state, not a role. */
export function ruleSacrifice(
  session: BattleSession,
  view: PredictionView,
  genes: TeamGenes,
  sacrificedFoeIndices: ReadonlySet<number>,
  continuation: boolean,
): { choice: PlayerChoice; counterSlot: number; counterFallback: boolean } | null {
  const theirHp = theirActiveHp(session)
  if (theirHp <= 0) return null

  // One sacrifice per foe party member: a foe that switches out and back in stays guarded.
  // A continuation is the one exception: the fodder the sacrifice just switched in is
  // still active against the same foe, so its stay is the second half of that same
  // sacrifice, not a new one. It may only stay (see the switch returns below).
  const theirSlot = session.state.battlers[1]?.partyIndex ?? -1
  if (sacrificedFoeIndices.has(theirSlot) && !continuation) return null

  const predictedMoveIds = view.predictedMoveId ? [view.predictedMoveId] : []
  const goodUnsafeCounters: BenchScore[] = []
  const ownFailedCounters: BenchScore[] = []

  for (const slot of livingBenchSlots(session)) {
    const score = scoreBench(session, slot, predictedMoveIds, genes.switchInSafety)
    if (!score) continue
    if (isGoodCounter(session, slot, score, theirHp, view.predictedAction)) {
      // A sacrifice counter must survive the predicted move or move first.
      if (score.incomingFraction >= 1 && !score.outspeeds) continue
      const safe = acceptableSwitchIn(session, slot, predictedMoveIds, genes)
      if (safe !== null) {
        // A good counter can enter safely: sacrifice does not fire (counter handles it).
        return null
      }
      // Prefer counters that survive or outspeed the move the AI would use on them; fall back to the others when none does.
      // Rank a surviving counter by that move's own score, since the designated counter enters for free after the fodder faints.
      const own = scoreBench(session, slot, predictedAgainstCandidate(session, session.state, slot), genes.switchInSafety)
      if (!own || (own.incomingFraction >= 1 && !own.outspeeds)) ownFailedCounters.push(own ?? score)
      else goodUnsafeCounters.push(own)
    }
  }

  const counterFallback = goodUnsafeCounters.length === 0
  if (counterFallback && genes.sacrificeFallback === false) return null
  const counters = counterFallback ? ownFailedCounters : goodUnsafeCounters
  if (counters.length === 0) return null

  const designatedCounter = pickBestBench(counters)!
  const pool = livingBenchSlots(session).filter((slot) => slot !== designatedCounter.slot)

  const active = session.state.battlers[0]
  if (!active) return null
  if (activeIsSpent(active.mon.hp, active.mon.maxHp)) {
    const choice = stayAndAttackChoice(session)
    return choice ? { choice, counterSlot: designatedCounter.slot, counterFallback } : null
  }

  // Fodder ability exception: a pool slot whose ability or innate shows a gain
  // in the 32-seed probe is sacrificed ahead of the priority ranking. The
  // preserve member is never chosen for its ability. Probing is 32 sim runs per
  // ability, so walk the pool in ascending sacrifice rank and stop at the first
  // gain -- the same slot a full scan would pick, without probing the rest.
  const preserve = preserveSlotFor(session, genes)
  const byRank = [...pool].sort((a, b) => compareSacrificeRank(a, b, genes))
  for (const slot of byRank) {
    if (slot === preserve) continue
    if (fodderAbilityTriggers(session, slot, view).usable.length > 0) {
      // A continuation may not switch: the fodder the sacrifice brought in must
      // stay and finish the job instead of starting a new sacrifice.
      if (continuation) return null
      const choice = switchChoice(session, slot, view)
      if (!choice) return null
      return { choice, counterSlot: designatedCounter.slot, counterFallback }
    }
  }

  let lowestPool: number | null = null
  for (const slot of pool) {
    if (lowestPool === null || compareSacrificeRank(slot, lowestPool, genes) < 0) lowestPool = slot
  }

  if (lowestPool === null || (compareSacrificeRank(active.partyIndex, lowestPool, genes) <= 0 && activeCanDamage(session))) {
    // Active mon ranks lowest (and can hurt the foe): it stays and attacks.
    const choice = stayAndAttackChoice(session)
    return choice ? { choice, counterSlot: designatedCounter.slot, counterFallback } : null
  }

  // A continuation may not switch: staying is the only choice it may return.
  if (continuation) return null
  const choice = switchChoice(session, lowestPool, view)
  if (!choice) return null
  return { choice, counterSlot: designatedCounter.slot, counterFallback }
}

/** Trace text for a firing sacrifice: the purpose's choice description followed
 * by the designated counter's party slot, and `fallback` when that counter came
 * from `ownFailedCounters` (no good counter survives or outspeeds the move the
 * AI would use on it). */
export function sacrificeTraceChoice(
  base: string,
  counterSlot: number,
  counterFallback: boolean,
): string {
  return `${base} counter ${counterSlot}${counterFallback ? ' fallback' : ''}`
}
