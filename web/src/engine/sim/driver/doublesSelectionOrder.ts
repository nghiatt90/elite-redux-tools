// Doubles action-selection order (cycle pl1217al): all AI scores first, then
// all switch/decide passes, matching HandleTurnActionSelectionState's
// STATE_TURN_START_RECORD / STATE_BEFORE_ACTION_CHOSEN loop passes.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/):
//   battle_main.c:3629       `for (gActiveBattler = 0; gActiveBattler < gBattlersCount; gActiveBattler++)`
//                            -- battler-id order: 0, 1, 2, 3.
//   battle_main.c:3632-3639  STATE_TURN_START_RECORD runs ComputeBattleAiScores(gActiveBattler)
//                            for every AI-controlled battler in one loop pass, before the
//                            STATE_BEFORE_ACTION_CHOSEN pass below.
//   battle_main.c:3641-3642  STATE_BEFORE_ACTION_CHOSEN resets monToSwitchIntoId and runs
//                            action choice on a later pass; a right-flank battler chooses only
//                            after its partner confirmed (battle_main.c:3643-3645).
//   battle_controller_opponent.c:1557-1561 OpponentHandleChooseAction -> AI_TrySwitchOrUseItem.
//   battle_ai_switch_items.c:242-245 FindMonThatAbsorbsOpponentsMove skips the party slot
//                            queued in the partner's monToSwitchIntoId (the other
//                            ShouldSwitch sites do the same via isInvalidReserveSlot), so
//                            battler 1's chosen switch slot must be written before battler 3's
//                            decide step runs.

import type { BattleState } from '../state'
import type { ChosenAction } from '../turnOrder'
import type { ReplacementDeps } from '../switchIn'
import { BATTLE_TYPE_INGAME_PARTNER, PARTY_SIZE, hasFlag } from '../constants'
import { decideAiAction, scoreAiAction, type ChooseAiActionDeps } from '../ai/chooseAiAction'

export interface DoublesSelection {
  opponentAction: ChosenAction | null
  partnerAction: ChosenAction | null
  secondOpponentAction: ChosenAction | null
  unmodelled: string[]
}

/**
 * Chooses battlers 1, 2 (in-game partner only) and 3 in the game's order: score
 * 1, 2, 3 at STATE_TURN_START_RECORD, then decide 1, 2, 3 at
 * STATE_BEFORE_ACTION_CHOSEN. `slotActions` keeps its stepTurn meaning: a
 * supplied battler 2 or 3 action is passed through untouched and skipped.
 *
 * When battler 1's decide step chooses a switch whose monToSwitchIntoId is still
 * PARTY_SIZE, the slot is resolved with `replacement` (the same
 * ReplacementDeps.chooseReplacement `executeTurn` falls back to) and written to
 * the battler before battler 3's decide step runs. executeTurn's switch handler
 * then reads that value directly and does not call replacement a second time.
 */
export function selectDoublesActions(
  state: BattleState,
  deps: ChooseAiActionDeps,
  replacement: ReplacementDeps | undefined,
  playerAction: ChosenAction | null,
  slotActions?: { 2?: ChosenAction | null; 3?: ChosenAction | null },
): DoublesSelection {
  const unmodelled: string[] = []
  const battler1 = state.battlers[1]
  const battler2 = state.battlers[2]
  const battler3 = state.battlers[3]
  const scoreBattler1 = !!battler1 && battler1.mon.hp > 0
  const scoreBattler2 =
    hasFlag(state.battleTypeFlags, BATTLE_TYPE_INGAME_PARTNER) &&
    !!battler2 &&
    battler2.mon.hp > 0 &&
    slotActions?.[2] === undefined
  const scoreBattler3 = !!battler3 && battler3.mon.hp > 0 && slotActions?.[3] === undefined

  // STATE_TURN_START_RECORD (battle_main.c:3632-3639): score every AI battler
  // before any STATE_BEFORE_ACTION_CHOSEN pass.
  const score1 = scoreBattler1 ? scoreAiAction(state, 1, deps) : null
  if (score1) unmodelled.push(...score1.unmodelled)
  const score2 = scoreBattler2 ? scoreAiAction(state, 2, deps) : null
  if (score2) unmodelled.push(...score2.unmodelled)
  const score3 = scoreBattler3 ? scoreAiAction(state, 3, deps) : null
  if (score3) unmodelled.push(...score3.unmodelled)

  // STATE_BEFORE_ACTION_CHOSEN / OpponentHandleChooseAction
  // (battle_controller_opponent.c:1557-1561), in battler-id order.
  let opponentAction: ChosenAction | null = null
  if (score1) {
    const decided = decideAiAction(state, deps, score1)
    opponentAction = decided.action
    unmodelled.push(...decided.unmodelled)
    if (opponentAction.action === 'SWITCH' && battler1 && battler1.monToSwitchIntoId === PARTY_SIZE && replacement) {
      battler1.monToSwitchIntoId = replacement.chooseReplacement(state, 1, unmodelled)
    }
  }

  let partnerAction: ChosenAction | null = slotActions?.[2] ?? null
  if (score2) {
    const decided = decideAiAction(state, deps, score2, playerAction)
    partnerAction = decided.action
    unmodelled.push(...decided.unmodelled)
  }

  let secondOpponentAction: ChosenAction | null = slotActions?.[3] ?? null
  if (score3) {
    const decided = decideAiAction(state, deps, score3, opponentAction)
    secondOpponentAction = decided.action
    unmodelled.push(...decided.unmodelled)
  }

  return { opponentAction, partnerAction, secondOpponentAction, unmodelled }
}
