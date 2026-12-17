// The decide step of chooseAiAction: the STATE_BEFORE_ACTION_CHOSEN /
// OpponentHandleChooseAction pass (battle_controller_opponent.c:1557-1561), which
// runs `AI_TrySwitchOrUseItem` (battle_ai_switch_items.c:699+) and then
// OpponentHandleChooseMove's read of step 1's `aiMoveOrAction`. Split out of
// chooseAiAction.ts (cycle pl1217al) so a double battle can finish scoring
// every AI battler before any battler's switch check starts; it takes the score
// step's result (chooseAiScore.ts).
//
// PRIORITY BETWEEN STEP 1's AND STEP 2's SWITCH DECISIONS: step 2 always runs
// before step 1's choice is ever consulted (CHOOSEACTION precedes CHOOSEMOVE
// unconditionally), so a TRUE `ShouldSwitch` (step 2) always wins outright,
// regardless of what step 1 decided -- `OpponentHandleChoosePokemon`
// (`battle_controller_opponent.c:1652`) reads `AI_monToSwitchIntoId` (step 2's
// own resolved slot, written by `aiShouldSwitch.ts`'s `decide` closure) FIRST,
// before ever falling back to a fresh `GetMostSuitableMonToSwitchInto` call --
// see aiSwitching.ts's own header for that citation. When step 2 says FALSE
// and step 1 chose `AI_CHOICE_SWITCH` on its own (its second switch check,
// `battle_ai_main.c:294-318`, which does NOT itself resolve a party slot),
// the switch is honored via `deps.replacement` at `executeTurn`'s SWITCH
// handling, reusing `GetMostSuitableMonToSwitchInto`+fallback exactly as
// `AI_monToSwitchIntoId` being `PARTY_SIZE` would make `OpponentHandleChoosePokemon`
// do in the C.
//
// NOT MODELLED: when step 1 chooses `AI_CHOICE_SWITCH` and step 2's FIRST
// evaluation of `ShouldSwitch` is FALSE, `OpponentHandleChooseMove`'s own
// `AI_CHOICE_SWITCH` branch emits `(1, 10, 0xFFFF)`
// (`battle_controller_opponent.c:1593-1594`), which `HandleTurnActionSelectionState`'s
// `STATE_WAIT_ACTION_CASE_CHOSEN` default branch (`battle_main.c:3888-3894`,
// `bufferB[2]|bufferB[3]<<8 == 0xFFFF`) turns into `comm = STATE_BEFORE_ACTION_CHOSEN`
// -- bouncing back to redo action selection, which re-runs CHOOSEACTION (a
// SECOND, independent `ShouldSwitch` evaluation with fresh RNG). This port
// does not model that re-entry loop: the byte-level mechanism by which
// `gChosenActionByBattler`/`bufferB[gActiveBattler][1]` ultimately resolves
// to `B_ACTION_SWITCH` for a switch decided this way (`AI_TrySwitchOrUseItem`'s
// own switch branch never itself calls `BtlController_Emit*`, so this
// necessarily depends on the buffer's PRIOR contents, which this reading of
// the decomp could not conclusively pin down within this batch) is UNVERIFIED.
// `decideAiAction` therefore evaluates step 2 exactly ONCE per call: if that
// one evaluation says FALSE, step 1's own switch choice (if any) is honored
// as-is, with no second `ShouldSwitch` draw. This is a real, named gap, not a
// silent simplification.
//
// `partnerAction` (ga9d) is `BATTLE_PARTNER(battlerId)`'s already-chosen action,
// passed only for battler 3 by `selectDoublesActions` / `sampleOpponent` (battler 1
// chooses first, battle_main.c:3629), and for the in-game partner battler 2 the
// player's action. It exists for the Sleep Clause: the AI scores before any choice
// exists, so it can pick a second EFFECT_SLEEP/EFFECT_YAWN in the same turn;
// IsSleepClauseDisablingMove (battle_util.c:4977-5018) then refuses the pick and
// the game re-scores (battle_main.c:3895-3904) -- see the refusal loop below.
// A null `partnerAction` leaves every path byte-identical to before.

import type { BattleState } from '../state'
import type { ChosenAction } from '../turnOrder'
import type { AiScoreResult, ChooseAiActionDeps } from './chooseAiScore'
import { buildMoveView, scoreDoublesChoice } from './chooseAiScore'
import { aiTrySwitchOrUseItem } from './aiShouldSwitch'
import { getMostSuitableMonToSwitchInto } from './aiSwitching'
import { computeMoveLimitations } from './aiMoveLimitations'
import { isBattlerAlive } from './aiPipeline'
import { BATTLE_TYPE_INGAME_PARTNER, hasFlag } from '../constants'
import { canMegaEvolve } from '../formChange'
import { getOpponentSelectedMoveTarget, getPartnerSelectedMoveTarget } from '../moveTargetFlags'

export function decideAiAction(
  state: BattleState,
  deps: ChooseAiActionDeps,
  score: AiScoreResult,
  partnerAction: ChosenAction | null = null,
): { action: ChosenAction; unmodelled: string[] } {
  const unmodelled: string[] = []
  const { battlerId, flaggedState, choice } = score
  let battlerTarget = score.battlerTarget
  let chosenMoveId = score.chosenMoveId
  let moveView = score.moveView
  const isPartner = battlerId === 2 && hasFlag(state.battleTypeFlags, BATTLE_TYPE_INGAME_PARTNER)
  const battler = flaggedState.battlers[battlerId]

  // Step 2, battle_ai_switch_items.c:699+ (AI_TrySwitchOrUseItem, run from
  // OpponentHandleChooseAction, battle_controller_opponent.c:1557-1561) --
  // see this function's own doc for the priority this gives step 2 over step
  // 1's own choice, and the re-entry gap this port does not model.
  const trySwitchResult = aiTrySwitchOrUseItem(flaggedState, battlerId, deps, getMostSuitableMonToSwitchInto, battlerTarget, choice, moveView)
  unmodelled.push(...trySwitchResult.unmodelled)
  if (trySwitchResult.switched) {
    return { action: { action: 'SWITCH', moveToBeUsed: null, chosenMove: null, target: null }, unmodelled }
  }

  if (choice.kind === 'switch') {
    // ChooseMoveOrAction_Singles' OWN second switch check (battle_ai_main.c:
    // 294-318) does NOT resolve or store a specific party slot -- it only sets
    // AI_THINKING_STRUCT->switchMon and returns AI_CHOICE_SWITCH; the actual
    // mon is picked later, when OpponentHandleChoosePokemon runs (a SEPARATE,
    // later call to GetMostSuitableMonToSwitchInto plus its own fallback --
    // exactly what aiSwitching.ts's `createAiOpponentReplacement` already
    // ports). `state.battlers[battlerId].monToSwitchIntoId` is left at
    // PARTY_SIZE here on purpose; `executeTurn`'s SWITCH handling resolves it
    // via `deps.replacement`, reusing that same mechanism rather than
    // duplicating it.
    return { action: { action: 'SWITCH', moveToBeUsed: null, chosenMove: null, target: null }, unmodelled }
  }

  // Sleep Clause, ga9d. IsSleepClauseDisablingMove (battle_util.c:4977-5018)
  // refuses EFFECT_SLEEP / EFFECT_YAWN when the partner has already committed to
  // one this turn (`gChosenMoveByBattler[BATTLE_PARTNER(battlerId)]`, :4981,
  // switched on at :5003-5008) and the partner is alive (:4990). The AI scores
  // its moves BEFORE any choice exists, so it can still pick one; the game then
  // refuses the picked move (TrySetCantSelectMoveBattleScript, battle_util.c:
  // 1532-1541, reached from battle_main.c:3895) and, because the battler is
  // AI-controlled, recomputes the limits and re-scores (battle_main.c:3902-3904).
  // `partnerAction` is battler 1's action, passed only for battler 3 -- the only
  // battler whose partner chose first (action selection runs battler
  // 0..gBattlersCount-1, :3629).
  const sleepMoveEffect = (moveId: string | null): string | null =>
    moveId ? deps.moveData(moveId)?.effect ?? null : null
  const isSleepMove = (effect: string | null): boolean => effect === 'EFFECT_SLEEP' || effect === 'EFFECT_YAWN'
  const partnerId = battlerId ^ 2
  const partnerMoveId = partnerAction?.action === 'USE_MOVE' ? partnerAction.chosenMove?.id ?? null : null
  if (battler && isSleepMove(sleepMoveEffect(chosenMoveId)) && isSleepMove(sleepMoveEffect(partnerMoveId)) && isBattlerAlive(state, partnerId)) {
    // gChosenMoveByBattler with only the partner's slot filled: nothing else has
    // committed yet, and IsSleepClauseDisablingMove reads no other entry.
    const chosenMoveByBattler: (string | null)[] = new Array<string | null>(state.battlersCount).fill(null)
    chosenMoveByBattler[partnerId] = partnerMoveId
    let rounds = 0
    while (isSleepMove(sleepMoveEffect(chosenMoveId))) {
      if (rounds >= 20) {
        // The C has no iteration cap: it bounces back to STATE_WAIT_ACTION_CHOSEN
        // (battle_main.c:3902) until the choice sticks. A port that loops forever
        // on a scoring tie would hang the sim, so stop and name the gap.
        unmodelled.push(
          'chooseAiAction: the Sleep Clause re-score (battle_main.c:3893-3907) still chose a sleep move after 20 rounds; keeping the last choice (the C would keep re-entering STATE_WAIT_ACTION_CHOSEN)',
        )
        break
      }
      rounds++
      const rescoreDeps: ChooseAiActionDeps = { ...deps, chosenMoveByBattler }
      // battle_main.c:3903 -- AI_DATA->moveLimitations[gActiveBattler] =
      // CheckMoveLimitations(gActiveBattler, 0, 0xFF), now with the partner's
      // chosen move visible. AreAllMovesUnusable (battle_util.c:1668-1681, called
      // at battle_main.c:3683 before the new choice) turns a fully-refused mask
      // into Struggle.
      const limits = computeMoveLimitations(flaggedState, battlerId, rescoreDeps, battlerId, chosenMoveByBattler)
      unmodelled.push(...limits.unmodelled)
      if (limits.mask === 0xf) {
        chosenMoveId = 'MOVE_STRUGGLE'
        moveView = buildMoveView(flaggedState, battlerId, chosenMoveId, rescoreDeps, unmodelled, battler.mon.itemId)
        break
      }
      // battle_main.c:3904 -- ComputeBattleAiScores(gActiveBattler), i.e. the
      // whole doubles chooser again, draws included. AI_TrySwitchOrUseItem is NOT
      // re-run: the C only reaches this branch from the CHOOSEMOVE dispatch, after
      // CHOOSEACTION's switch attempt already happened (battle_controller_opponent.c:
      // 1557-1568).
      const rescored = scoreDoublesChoice(flaggedState, battlerId, rescoreDeps)
      unmodelled.push(...rescored.unmodelled)
      battlerTarget = rescored.target
      const newMoveId = battler.mon.moves[rescored.moveIndex] ?? null
      if (!newMoveId) {
        throw new Error(`chooseAiAction: re-scored move slot ${rescored.moveIndex} for battler ${battlerId} has no move`)
      }
      chosenMoveId = newMoveId
      moveView = buildMoveView(flaggedState, battlerId, newMoveId, rescoreDeps, unmodelled, battler.mon.itemId)
    }
  }

  // OpponentHandleChooseMove, battle_controller_opponent.c:1608:
  // "if (CanMegaEvolve(gActiveBattler) && ItemId_GetHoldEffect(mon.item) != HOLD_EFFECT_PRIMAL_ORB) -> RET_MEGA_EVOLUTION"
  // PlayerPartnerHandleChooseMove, battle_controller_player_partner.c:1545-1548:
  // "if (CanMegaEvolve(gActiveBattler)) -> RET_MEGA_EVOLUTION" (no primal orb check)
  const holdEffect = battler?.mon.itemId ? deps.dataContext.item(battler.mon.itemId)?.resolvedHoldEffect ?? null : null
  const isPrimalOrb = holdEffect === ('HOLD_' + 'EFFECT_PRIMAL_ORB')
  const canMega = canMegaEvolve(state, battlerId, deps.dataContext)
  const mega = isPartner ? canMega : canMega && !isPrimalOrb

  const staticTarget = chosenMoveId === null ? undefined : deps.moveData(chosenMoveId)?.target
  const target = isPartner
    ? getPartnerSelectedMoveTarget(
        battlerId,
        staticTarget,
        battlerTarget,
        state.absentBattlerFlags,
      )
    : getOpponentSelectedMoveTarget(
        battlerId,
        staticTarget,
        battlerTarget,
        state.absentBattlerFlags,
      )

  return {
    action: {
      action: 'USE_MOVE',
      moveToBeUsed: moveView!,
      chosenMove: moveView!,
      target,
      ...(mega ? { mega: true } : {}),
    },
    unmodelled,
  }
}
