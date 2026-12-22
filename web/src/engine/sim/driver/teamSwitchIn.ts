import type { BattleState } from '../state'
import type { AiPrediction } from './policyInputs'
import { predictAi } from './policyInputs'
import {
  SAMPLE_COUNT,
  evaluateMoves,
  outspeeds,
  stateWithReserve,
} from './rolePolicy'
import type { BattleSession } from './session'
import { buildMoveAction, cloneSession } from './session'

// Deterministic probe seeds: the layer is a pure function of the position.
// 0 matches rolePolicy.ts's PREDICTION_SEED / SPEED_PROBE_SEED.
export const PREDICTION_SEED = 0
export const SPEED_PROBE_SEED = 0

/** Whether the bench candidate has at least one damaging, non-immune move that
 * acts before EVERY predicted opponent move. MODEL CHOICE (policy, not a game
 * fact): the switch-in counter turn cares about the order the predicted moves
 * really produce, so each predicted move becomes a real ChosenAction
 * (`buildMoveAction`, battler 1) and `outspeeds` reads the sim's own
 * getWhoStrikesFirst -- priority and its ability bonuses included
 * (battle_main.c:4257-4292, :4386-4398), unlike a raw-Speed comparison. The
 * substitute state puts the reserve in as battler 0. With no predicted move,
 * `scoreBench` keeps `benchOutspeedsTheirActive`'s raw-speed answer. */
export function benchOutspeedsPredicted(
  session: BattleSession,
  slot: number,
  predictedMoveIds: readonly string[],
): boolean {
  const reserve = session.state.sides[0].party[slot]
  if (!reserve || reserve.speciesId === null) return false
  const substituted = stateWithReserve(session.state, 0, reserve, slot)
  const probe = cloneSession({ ...session, state: substituted }, SPEED_PROBE_SEED)
  const theirActions = predictedMoveIds.map((moveId) =>
    buildMoveAction(probe.state, probe.data, 1, moveId, probe.turnDeps.damage),
  )
  const moves = evaluateMoves(probe, null).filter(
    (info) => info.range !== null && !info.range.isImmune,
  )
  return moves.some((info) =>
    theirActions.every((theirAction) => outspeeds(probe, info.choice.action, theirAction)),
  )
}

/** The predicted AI moves of a 3-sample `predictAi`, in sample order, deduped.
 * The replacement makes one prediction PER CANDIDATE, with the candidate sent
 * in as battler 0 (`stateWithReserve`), because the AI picks its move for its
 * target (decision 14: "a fresh 3-sample prediction against each candidate").
 * Each candidate is then scored against the WORST of its own predicted moves
 * (the maximum incoming roll): the three samples disagree about the move, so
 * all the evidence is kept instead of picking one sample. MODEL CHOICE (sample
 * folding only). */
function predictedMoveIds(predictions: AiPrediction[]): string[] {
  const ids: string[] = []
  for (const sample of predictions) {
    const action = sample.action
    if (!action || action.action !== 'USE_MOVE') continue
    const moveId = action.chosenMove?.id ?? action.moveToBeUsed?.id ?? null
    if (moveId && !ids.includes(moveId)) ids.push(moveId)
  }
  return ids
}

/** The AI's predicted move ids against a specific bench candidate. The AI
 * chooses its move FOR ITS TARGET, so the prediction has to be made with the
 * candidate standing in at battler 0 (`stateWithReserve`). `predictAi` clones
 * the session it is handed, so neither the real state nor its RNG moves.
 *
 * gAbsentBattlerFlags can hold bit 0 when this runs -- in DOUBLES only:
 * battleFormat.ts:342/346 marks a lead that starts fainted absent, and
 * switchIn.ts:324 marks a battler that fainted with no reserve, while
 * hasNoMonsToSwitch is FALSE outside BATTLE_TYPE_DOUBLE (:3611) so singles
 * never sets it. The candidate IS the live battler 0 in this copy, so the
 * stale bit must not survive into the AI's target scan (IsBattlerAlive,
 * battle_util.c:6685-6694). Cleared on the copy only. A missing reserve
 * returns no predicted moves, like the loop that skips it. */
export function predictedAgainstCandidate(session: BattleSession, state: BattleState, slot: number): string[] {
  const reserve = state.sides[0].party[slot]
  if (!reserve || reserve.speciesId === null) return []
  const substituted = stateWithReserve(state, 0, reserve, slot)
  const candidateState: BattleState =
    (substituted.absentBattlerFlags & (1 << 0)) === 0
      ? substituted
      : { ...substituted, absentBattlerFlags: substituted.absentBattlerFlags & ~(1 << 0) }
  return predictedMoveIds(
    predictAi({ ...session, state: candidateState }, SAMPLE_COUNT, PREDICTION_SEED),
  )
}

/** Their active mon's moves that still have PP and therefore can be forced. */
export function theirUsableMoves(session: BattleSession): string[] {
  const their = session.state.battlers[1]
  if (!their) return []
  const moves: string[] = []
  for (let i = 0; i < their.mon.moves.length; i++) {
    const moveId = their.mon.moves[i]
    const pp = their.mon.pp[i]
    if (moveId && pp > 0) moves.push(moveId)
  }
  return moves
}

