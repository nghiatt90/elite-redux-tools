import type { PlayerChoice } from './expectimax'
import {
  damageDistribution,
  evaluateMoves,
  koProbability,
  outspeeds,
  switchChoice,
  type MoveChoiceInfo,
  type PredictionView,
} from './rolePolicy'
import type { BattleSession } from './session'
import {
  acceptableSwitchIn,
  benchFastHeavy,
  livingBenchSlots,
  pickBestBench,
  preserveSlotFor,
  theirActiveHp,
  type BenchScore,
  type TeamGenes,
} from './teamBench'
import type { ChosenAction } from '../turnOrder'

// ---------------------------------------------------------------------------
// Stay test
// ---------------------------------------------------------------------------

/** Fixed threshold for the stay test: active mon stays when KO probability
 * times accuracy is at least 50% (MODEL CHOICE: fixed, not a gene). */
export const STAY_KO_CHANCE = 0.5

export interface StayDecision {
  stay: boolean
  outspeedsWithKo: boolean
}

/** Whether a move qualifies as a KO move under the stay / usefulness test. */
export function isKoMove(
  session: BattleSession,
  info: MoveChoiceInfo,
  theirHp: number,
): boolean {
  if (!info.range || info.range.isImmune) return false
  const effect = session.data.dataContext.move(info.moveId)?.effect
  if (effect === 'EFFECT_FAKE_OUT' && !session.state.battlers[0]?.volatiles.isFirstTurn) {
    return false
  }
  const koChance =
    koProbability(damageDistribution(info.range), theirHp) * (info.accuracy / 100)
  return koChance >= STAY_KO_CHANCE
}

/**
 * Stay test: switching gives the opponent a free hit, so never switch when we
 * can KO.
 *
 * Checks candidate moves from `evaluateMoves(session, null)` (active mon vs
 * battler 1). A move qualifies as a KO move when:
 *   koProbability(damageDistribution(info.range), theirActiveHp(session)) * (info.accuracy / 100) >= STAY_KO_CHANCE
 *
 * Fake Out off the first turn is excluded.
 *
 * The active mon STAYS when some KO move satisfies:
 *   outspeeds(session, thatMove.choice.action, view.predictedAction) OR !view.koThreat
 */
export function stayTest(
  session: BattleSession,
  view: PredictionView,
): StayDecision {
  const theirHp = theirActiveHp(session)
  if (theirHp <= 0) return { stay: false, outspeedsWithKo: false }

  let hasOutspeedingKo = false
  let hasSurvivingKo = false

  for (const info of evaluateMoves(session, null)) {
    if (!isKoMove(session, info, theirHp)) continue

    if (outspeeds(session, info.choice.action, view.predictedAction)) {
      hasOutspeedingKo = true
    } else if (!view.koThreat) {
      hasSurvivingKo = true
    }
  }

  return {
    stay: hasOutspeedingKo || hasSurvivingKo,
    outspeedsWithKo: hasOutspeedingKo,
  }
}

// ---------------------------------------------------------------------------
// Purposes
// ---------------------------------------------------------------------------

/** preserve: the preserve member is threatened. A bench mon is not hit this
 * turn, so the rule only fires while the preserve member IS the active mon
 * (`battlers[0].partyIndex === preserveSlotFor(...)`) and the prediction
 * threatens it; then switch to the best teammate that can enter safely under
 * the predicted move (`acceptableSwitchIn`). No acceptable teammate: no fire,
 * so the later purposes and the role rule act. */
export function rulePreserve(
  session: BattleSession,
  view: PredictionView,
  genes: TeamGenes,
): PlayerChoice | null {
  const active = session.state.battlers[0]
  if (!active) return null
  if (active.partyIndex !== preserveSlotFor(session, genes) || !view.threatened) return null
  const predictedMoveIds = view.predictedMoveId ? [view.predictedMoveId] : []
  const candidates: BenchScore[] = []
  for (const slot of livingBenchSlots(session)) {
    const scored = acceptableSwitchIn(session, slot, predictedMoveIds, genes)
    if (scored) candidates.push(scored)
  }
  if (candidates.length === 0) return null
  return switchChoice(session, pickBestBench(candidates)!.slot, view)
}

/** Whether a bench candidate qualifies as a good counter to their active mon. */
export function isGoodCounter(
  session: BattleSession,
  slot: number,
  score: BenchScore,
  theirHp: number,
  predictedAction: ChosenAction | null,
): boolean {
  return 2 * score.lowestRoll >= theirHp || benchFastHeavy(session, slot, theirHp, predictedAction)
}
