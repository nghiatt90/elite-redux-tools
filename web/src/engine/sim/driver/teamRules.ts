import { PARTY_SIZE } from '../constants'
import type { ChosenAction } from '../turnOrder'
import type { PlayerChoice } from './expectimax'
import { predictAi } from './policyInputs'
import {
  SAMPLE_COUNT,
  evaluateMoves,
  lowestRoll,
  meanRoll,
  outspeeds,
  stateWithReserve,
  supportEffectPending,
  switchChoice,
  type MoveChoiceInfo,
  type PredictionView,
  type RoleName,
} from './rolePolicy'
import { activeLosesRace, predictedFoeHigh } from './raceCheck'
import { beginTurn, cloneSession, stepTurn, type BattleSession } from './session'
import {
  PREDICTION_SEED,
  acceptableSwitchIn,
  betterBench,
  livingBenchSlots,
  pickBestBench,
  theirActiveHp,
  type BenchScore,
  type TeamGenes,
} from './teamBench'
import { isGoodCounter } from './teamStay'

// The support probe's own clone seed, for the same reason.
const SUPPORT_PROBE_SEED = 0

/** Whether our active mon "does neither": no move KOes in two AND no move
 * outspeeds with heavy damage, with `view.threatened` keeping a slower active
 * mon eligible for a switch. Decision 14's active-mon gate, shared by the
 * counter and doubleSwitch purposes so the two cannot drift. */
function activeDoesNeither(
  session: BattleSession,
  view: PredictionView,
  theirHp: number,
): boolean {
  const damaging = evaluateMoves(session, null).filter(
    (info) => info.range !== null && !info.range.isImmune,
  )
  // Each side of the matchup decides over its WHOLE move list, so a mon that
  // threatens through any one move counts. "KO in two" is a floor question (as
  // everywhere else in decision 14): any move whose worst roll doubled reaches
  // their HP.
  const activeKoInTwo = damaging.some((info) => 2 * lowestRoll(info.range!) >= theirHp)
  // The active's own gate, as decision 14 puts it: no KO in two, and when it
  // does not outspeed it must be the one at risk. The move with the highest
  // WORST roll is the one that answers that.
  let activeBest: MoveChoiceInfo | null = null
  for (const info of damaging) {
    if (activeBest === null || lowestRoll(info.range!) > lowestRoll(activeBest.range!)) activeBest = info
  }
  const activeOutspeeds =
    activeBest !== null ? outspeeds(session, activeBest.choice.action, view.predictedAction) : false
  // Decision 14's other side of "does neither": outspeeding with heavy damage
  // (mean roll of at least half their HP) also threatens them, so a fast heavy
  // hitter must not be switched out just because its worst roll falls short of
  // the two-hit KO. Priority rides on the action, so Extreme Speed counts as
  // outspeeding even from a slower mon. The damage test runs first so
  // `outspeeds` only probes when it can matter. The bench side uses the same
  // test below via benchFastHeavy (battle_main.c:4386).
  const activeFastHeavy = damaging.some(
    (info) =>
      2 * meanRoll(info.range!) >= theirHp &&
      outspeeds(session, info.choice.action, view.predictedAction),
  )
  const ourHp = session.state.battlers[0]?.mon.hp ?? 0
  const ourBestLow = activeBest !== null ? lowestRoll(activeBest.range!) : 0
  if (activeLosesRace({ ourHp, theirHp, ourBestLow, foeHigh: predictedFoeHigh(session, view), activeOutspeeds })) return true
  return !activeKoInTwo && !activeFastHeavy && (activeOutspeeds || view.threatened)
}

/** counter: a bench teammate takes the predicted move for at most
 * `switchInSafety`% of its current HP AND threatens their active mon -- any of
 * its moves has a worst roll that KOs in two or fewer hits, or any of its moves
 * outspeeds with a mean roll of at least half their HP -- while our active mon
 * does neither: no move KOes in two AND no move outspeeds with heavy damage,
 * with `view.threatened` keeping a slower active mon eligible for the switch.
 * Pick the best such teammate by the replacement score and switch to it. No
 * predicted move: no fire.
 *
 * MODEL CHOICE: "heavy damage = a mean roll of at least half their HP" is a
 * threshold the player chose, not a game fact. */
export function ruleCounter(
  session: BattleSession,
  view: PredictionView,
  genes: TeamGenes,
): PlayerChoice | null {
  if (view.predictedMoveId === null) return null
  const theirHp = theirActiveHp(session)
  if (theirHp <= 0) return null

  if (!activeDoesNeither(session, view, theirHp)) return null

  const candidates: BenchScore[] = []
  for (const slot of livingBenchSlots(session)) {
    const scored = acceptableSwitchIn(session, slot, [view.predictedMoveId], genes)
    if (!scored) continue
    if (!isGoodCounter(session, slot, scored, theirHp, view.predictedAction)) continue
    candidates.push(scored)
  }
  if (candidates.length === 0) return null
  return switchChoice(session, pickBestBench(candidates)!.slot, view)
}

export const DOUBLE_SWITCH_PROBE_SEED = 0

export interface DoubleSwitchPlan {
  choice: PlayerChoice // the FIRST switch, as switchChoice returns it
  firstSlot: number
  secondSlot: number
  secondMoveId: string
}

/**
 * doubleSwitch: switch in to take a hit, predict the next move the opponent is
 * going to use, and switch again to a counter that takes that predicted move
 * well.
 *
 * 2-of-3 prediction majority, the ordering of the second counter by smallest
 * incoming fraction, and the single probe seed are MODEL CHOICE.
 *
 * The active-mon gate is shared with the counter rule (`activeDoesNeither`): it
 * fires only while our active mon does neither, so a mon that is winning is not
 * switched out.
 */
export function planDoubleSwitch(
  session: BattleSession,
  view: PredictionView,
  genes: TeamGenes,
): DoubleSwitchPlan | null {
  if (view.predictedMoveId === null || view.predictedAction === null) return null
  const theirHp = theirActiveHp(session)
  if (theirHp <= 0) return null
  if (!activeDoesNeither(session, view, theirHp)) return null

  const firstCandidates: BenchScore[] = []
  for (const slot of livingBenchSlots(session)) {
    const scored = acceptableSwitchIn(session, slot, [view.predictedMoveId], genes)
    if (scored) firstCandidates.push(scored)
  }
  firstCandidates.sort((a, b) => (betterBench(a, b) ? -1 : betterBench(b, a) ? 1 : 0))

  for (const candidate of firstCandidates) {
    const choice = switchChoice(session, candidate.slot, view)
    if (!choice) continue

    const base: BattleSession = {
      ...session,
      playerReplacement: () => PARTY_SIZE,
    }
    const probe = cloneSession(base, DOUBLE_SWITCH_PROBE_SEED)
    probe.turnDeps = { ...probe.turnDeps, replacement: undefined }

    if (probe.state.battlers[0]) {
      probe.state.battlers[0].monToSwitchIntoId = choice.switchTo ?? PARTY_SIZE
    }
    stepTurn(probe, structuredClone(choice.action), structuredClone(view.predictedAction))

    if (
      probe.state.battleOutcome != null ||
      !probe.state.battlers[0] ||
      probe.state.battlers[0].mon.hp <= 0 ||
      probe.state.battlers[0].partyIndex !== candidate.slot ||
      theirActiveHp(probe) <= 0
    ) {
      continue
    }

    beginTurn(probe)
    const samples = predictAi(probe, SAMPLE_COUNT, PREDICTION_SEED)
    const moveCounts = new Map<string, number>()
    const firstActionByMove = new Map<string, ChosenAction>()

    for (const sample of samples) {
      const action = sample.action
      if (!action || action.action !== 'USE_MOVE') continue
      const moveId = action.chosenMove?.id ?? action.moveToBeUsed?.id ?? null
      if (!moveId) continue
      moveCounts.set(moveId, (moveCounts.get(moveId) ?? 0) + 1)
      if (!firstActionByMove.has(moveId)) {
        firstActionByMove.set(moveId, action)
      }
    }

    let secondMoveId: string | null = null
    let secondAction: ChosenAction | null = null
    for (const [moveId, count] of moveCounts) {
      if (count >= 2) {
        secondMoveId = moveId
        secondAction = firstActionByMove.get(moveId) ?? null
        break
      }
    }
    if (!secondMoveId || !secondAction) continue

    const secondCandidates: BenchScore[] = []
    for (const slot of livingBenchSlots(probe)) {
      const scored = acceptableSwitchIn(probe, slot, [secondMoveId], genes)
      if (!scored) continue
      if (!isGoodCounter(probe, slot, scored, theirActiveHp(probe), secondAction)) continue
      secondCandidates.push(scored)
    }
    if (secondCandidates.length === 0) continue

    let bestSecond: BenchScore | null = null
    for (const cand of secondCandidates) {
      if (bestSecond === null) {
        bestSecond = cand
      } else if (cand.incomingFraction < bestSecond.incomingFraction) {
        bestSecond = cand
      } else if (cand.incomingFraction === bestSecond.incomingFraction && betterBench(cand, bestSecond)) {
        bestSecond = cand
      }
    }
    if (!bestSecond) continue

    return {
      choice,
      firstSlot: candidate.slot,
      secondSlot: bestSecond.slot,
      secondMoveId,
    }
  }

  return null
}

export function ruleDoubleSwitch(
  session: BattleSession,
  view: PredictionView,
  genes: TeamGenes,
): PlayerChoice | null {
  const plan = planDoubleSwitch(session, view, genes)
  return plan ? plan.choice : null
}

/** support: bring in a support teammate whose effect is not up yet. Does not
 * fire while the active mon is itself a support with an effect still to set,
 * otherwise two supports would ping-pong before either sets anything. A
 * candidate must be a living bench slot with role 'support', still have an
 * effect to set from its own position (`supportEffectPending` on a probe with
 * the candidate as battler 0 -- the role's own setter logic, not a copy), and
 * qualify under the switch-in rule (acceptable under `switchInSafety` and no
 * other move KOs with >= `otherMoveKoRisk`). */
export function ruleSupport(
  session: BattleSession,
  view: PredictionView,
  genes: TeamGenes,
  roles: RoleName[],
): PlayerChoice | null {
  const active = session.state.battlers[0]
  if (!active) return null
  if (roles[active.partyIndex] === 'support' && supportEffectPending(session, view)) return null

  const predictedIds = view.predictedMoveId ? [view.predictedMoveId] : []
  const candidates: BenchScore[] = []
  for (const slot of livingBenchSlots(session)) {
    if (roles[slot] !== 'support') continue
    const reserve = session.state.sides[0].party[slot]
    if (!reserve || reserve.speciesId === null) continue
    const probe = cloneSession(
      { ...session, state: stateWithReserve(session.state, 0, reserve, slot) },
      SUPPORT_PROBE_SEED,
    )
    if (!supportEffectPending(probe, view)) continue
    const scored = acceptableSwitchIn(session, slot, predictedIds, genes)
    if (!scored) continue
    candidates.push(scored)
  }
  if (candidates.length === 0) return null
  return switchChoice(session, pickBestBench(candidates)!.slot, view)
}
