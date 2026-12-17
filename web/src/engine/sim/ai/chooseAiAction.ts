// chooseAiAction: the AI's entry point. Ports battle_main.c:3636-3639
// (STATE_TURN_START_RECORD: "Do AI score computations here so we can use them
// in AI_TrySwitchOrUseItem" -- ComputeBattleAiScores/ChooseMoveOrAction_Singles
// run FIRST, including the tie-break RNG and the scoring's own second switch
// check) together with battle_controller_opponent.c:1557-1568
// (OpponentHandleChooseAction -> AI_TrySwitchOrUseItem, THEN
// OpponentHandleChooseMove reading gBattleStruct->aiMoveOrAction). See
// aiShouldSwitch.ts for ShouldSwitch/ShouldUseItem's own port (cycle 15).
//
// CYCLE pl1217al SPLIT: the score step lives in chooseAiScore.ts and the
// decide step in chooseAiDecide.ts, so a double battle can score every AI
// battler before any battler's switch check (see driver/doublesSelectionOrder.ts).
// `chooseAiAction` keeps the two in sequence for its other callers, unchanged.
//
// WIRING: in the real game the AI decides its action BEFORE the player's menu
// even opens (there is no "the AI reacts to what the player chose" step at
// selection time -- both sides commit, then turn order decides who acts
// first). This sim's `executeTurn` (turn.ts) takes already-chosen actions, so
// `chooseAiAction` runs BEFORE `executeTurn`, not inside it, and its result
// feeds straight into the `actions` array `executeTurn` is called with --
// `executeTurn`'s own signature is unchanged by this batch.

import type { BattleState } from '../state'
import type { ChosenAction } from '../turnOrder'
import { decideAiAction } from './chooseAiDecide'
import { scoreAiAction, type AiScoreResult, type ChooseAiActionDeps } from './chooseAiScore'

export type { AiScoreResult, ChooseAiActionDeps }
export { buildMoveView, scoreAiAction, scoreDoublesChoice } from './chooseAiScore'
export { decideAiAction }

/**
 * chooseAiAction -- the batch's own entry point. Ports, in the C's own order
 * (cycle13 diagnose-output.md §2, lead-verified correction; cycle15's fix
 * pass applies it here): `BattleAI_SetupFlags`'s trainer branch (aiFlags.ts,
 * applied to `state.aiFlags` before scoring), `ComputeBattleAiScores`
 * (aiPipeline.ts), `ChooseMoveOrAction_Singles` (aiPipeline.ts, including its
 * own second switch check and tie-break) -- STEP 1, run at
 * `STATE_TURN_START_RECORD` in the C -- THEN `AI_TrySwitchOrUseItem`'s
 * trainer-battle branch (aiShouldSwitch.ts) -- STEP 2, run at the CHOOSEACTION
 * dispatch, `battle_controller_opponent.c:1557-1561`, structurally before
 * OpponentHandleChooseMove (`:1568+`) ever consults step 1's own choice.
 *
 * `battlerId` must be an opponent battler (odd id): 1 or 3 in the four-battler
 * states `buildBattleState` produces. Both flanks are supported as of dbl-4e --
 * `BattleAI_SetupFlags` reads gTrainerBattleOpponent_A for every AI battler
 * (`battle_ai_main.c:147`, :152), so `deps.trainer` stays the battle-wide
 * opponent-A row rather than the battler's own trainer (see
 * `trainerForBattler` in driver/battleFormat.ts for the roster-side lookup).
 * Even ids still throw, with one exception: 0 is player-controlled, while the
 * in-game partner (battler 2, BATTLE_TYPE_INGAME_PARTNER) is driven by the
 * opponent's AI flags through PlayerPartnerHandleChooseMove / PlayerPartnerHandleChooseAction
 * (battle_controller_player_partner.c:1517-1550) -- dbl-6b2.
 *
 * `partnerAction` (ga9d) is `BATTLE_PARTNER(battlerId)`'s already-chosen action,
 * passed only for battler 3 by `stepTurn` and `sampleOpponent` (battler 1 chooses
 * first, battle_main.c:3629). It exists for the Sleep Clause: the AI scores before
 * any choice exists, so it can pick a second EFFECT_SLEEP/EFFECT_YAWN in the same
 * turn; IsSleepClauseDisablingMove (battle_util.c:4977-5018) then refuses the pick
 * and the game re-scores (battle_main.c:3895-3904) -- see the refusal loop in
 * chooseAiDecide.ts. A null `partnerAction` leaves every path byte-identical to
 * before.
 */
export function chooseAiAction(
  state: BattleState,
  battlerId: number,
  deps: ChooseAiActionDeps,
  partnerAction: ChosenAction | null = null,
): { action: ChosenAction; unmodelled: string[] } {
  const score = scoreAiAction(state, battlerId, deps)
  const decided = decideAiAction(state, deps, score, partnerAction)
  return { action: decided.action, unmodelled: [...score.unmodelled, ...decided.unmodelled] }
}
