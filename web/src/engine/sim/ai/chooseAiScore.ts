// The score step of chooseAiAction: HandleTurnActionSelectionState's
// STATE_TURN_START_RECORD pass (battle_main.c:3632-3639), "Do AI score
// computations here so we can use them in AI_TrySwitchOrUseItem" --
// ComputeBattleAiScores/ChooseMoveOrAction_Singles run FIRST, including the
// tie-break RNG and the scoring's own second switch check. Split out of
// chooseAiAction.ts (cycle pl1217al) so a double battle can score every AI
// battler before any battler runs its STATE_BEFORE_ACTION_CHOSEN switch check.
//
// DOUBLES (dbl-4e): BattleAI_ChooseMoveOrAction's own branch
// (battle_ai_main.c:195-198) is now modelled -- `!(gBattleTypeFlags &
// BATTLE_TYPE_DOUBLE)` -> ChooseMoveOrAction_Singles, else
// ChooseMoveOrAction_Doubles (aiPipeline.ts:351). The doubles chooser owns its
// own per-target scoring loop, so the singles scoring sequence is NOT run for a
// double; only ComputeBattleAiScores' outer BattleAI_SetupAIData(0xF)'s
// SetRandomTarget draw (:186, one draw in a double, battle_util.c:6334) still
// happens first, because ComputeBattleAiScores (:208-212) runs before
// BattleAI_ChooseMoveOrAction in the C.
//
// CYCLE15 FIX PASS (carried over): the scoring runs BEFORE AI_TrySwitchOrUseItem,
// matching STATE_TURN_START_RECORD running before STATE_BEFORE_ACTION_CHOSEN's
// CHOOSEACTION dispatch. `state.rng` is drawn in the order score->tie-break->
// ShouldSwitch's own helpers, not the reverse.

import type { AiSwitchingDeps } from './aiSwitching'
import type { BattleState } from '../state'
import type { TurnOrderMoveView } from '../turnOrder'
import { naturalGiftPriority } from '../turnOrder'
import type { DamageResolver } from '../turn'
import { battleAiSetupFlags, type TrainerAiRow } from './aiFlags'
import {
  chooseMoveOrActionDoubles,
  chooseMoveOrActionSingles,
  computeBattleAiScores,
  isBattlerAlive,
  setRandomTarget,
  setRandomTargetSingles,
  type AiChoice,
} from './aiPipeline'
import { isBattlerAIControlled } from './aiCalcDamage'
import { recordKnownMove } from './aiHistory'
import { BATTLE_TYPE_DOUBLE, BATTLE_TYPE_INGAME_PARTNER, hasFlag, PARTY_SIZE } from '../constants'
import { isKeenEdgeMove, resolvePriorityMoveFields } from '../statusEffects'
import { isSimAbilitySuppressed } from '../statBuffs'
import { resolveEffectiveMoveType } from '../../abilities/dispatchCalc'
import type { AbilitySlots } from '../../abilities/dispatch'

/** `TurnOrderMoveView` fields this batch cannot resolve without a wiring this
 * sim does not have yet (the onMoveType "-ate" subset when the caller supplies no
 * resolver -- see `resolvedType` below) default to their NEUTRAL value --
 * same precedent turn.test.ts's own hand-built `moveView()` fixture already uses
 * for every caller that does not care about ability-priority edge cases.
 * `hasStrongJawBoostFlag` is unconditionally false because FLAG_STRONG_JAW_BOOST
 * is never emitted on this build (grep-verified against
 * tools/codegen/src/er/move/BattleMovesGenerator.kt's `bitFlags` sources: three
 * hardcoded names plus MoveList.proto's own `flag_code_value` options, neither
 * of which include it) -- same "ported as dead code stays dead code" precedent
 * as aiCalcDamage.ts's FLAG_TWO_STRIKES note, not an approximation.
 * `isKeenEdge` IS resolved here: `AiSwitchingDeps` extends `BridgeDeps`, which
 * carries both `dataContext` and `grounding`, so Cutthroat's +1 priority
 * (battle_main.c:4278) sees the AI's granted keen-edge moves too.
 * `isGrassyTerrainAffected` and `myceliumMightAffected` are likewise resolved
 * through resolvePriorityMoveFields (battle_main.c:4266, :4294-4295). */
export function buildMoveView(
  state: BattleState,
  battlerId: number,
  moveId: string,
  deps: ChooseAiActionDeps,
  unmodelled: string[],
  itemId: string | null,
): TurnOrderMoveView {
  const move = deps.moveData(moveId)
  if (!move) unmodelled.push(`buildMoveView: move data is unavailable for ${moveId}`)

  const declaredType = move?.type ?? 'MYSTERY'
  // GetTypeBeforeUsingMove (battle_main.c:5206-5209 -> GetMoveTypeInternal
  // :5093-5204) is this view's source. With the session's resolver
  // (`deps.moveType`, wired to `damageResolver.moveType` in session.ts's buildDeps)
  // this is the FULL resolution -- Weather Ball, Hidden Power, Judgment/Plate,
  // Natural Gift, Fling gem, Revelation Dance, Terrain Pulse, Electrify/Ion
  // Deluge/Plasma Fists and the "-ate" abilities -- the same answer
  // buildMoveAction gives the player's view, so the Gale Wings family
  // (abilities.cc:126-131) and the AI's own priority comparisons see it too.
  // Without a resolver (test doubles) only the onMoveType "-ate" subset below is
  // reachable.
  const attacker = state.battlers[battlerId]
  let resolvedType = declaredType
  if (move) {
    if (deps.moveType && attacker) {
      resolvedType = deps.moveType(state, battlerId, (battlerId & 1) ^ 1, moveId).moveType ?? declaredType
    } else {
      // GetMoveTypeInternal's final loop runs through ON_ABILITY (battle_main.c:
      // :5200-5201), whose FILTER_NOT(IsSuppressed) (include/battle_util.h:269-275)
      // drops a Gastro Acid / Neutralizing Gas ability, so clear the suppressed raw
      // slots for this call. (checkMoldBreaker FALSE: the attacker's own ability is
      // never Mold-Breaker-suppressed -- battle_util.c:9257's `battler != attacker`.)
      const rawSlots = attacker?.mon.abilities ?? { ability: null, innates: [null, null, null] }
      const alive = (id: string | null): string | null =>
        id && attacker && !isSimAbilitySuppressed(state, attacker, id, false, battlerId, false, deps.dataContext) ? id : null
      const abilitySlots: AbilitySlots = {
        ability: alive(rawSlots.ability),
        innates: [alive(rawSlots.innates[0]), alive(rawSlots.innates[1]), alive(rawSlots.innates[2])],
      }
      resolvedType = resolveEffectiveMoveType(abilitySlots, moveId, declaredType, move.flags ?? {}).moveType
    }
  }

  return {
    id: moveId,
    priority: move?.priority ?? 0,
    effect: move?.effect ?? null,
    isStatus: move?.split === 'STATUS',
    resolvedType,
    declaredType,
    power: move?.power ?? 0,
    flags: move?.flags ?? {},
    split: move?.split ?? 'STATUS',
    hasStrongJawBoostFlag: false,
    // IsKeenEdge(battler, move, GetTypeBeforeUsingMove(move, battler)), battle_main.c:4278.
    // Pass the resolved type, as turn.ts's moveViewFor does: Chestnut Axe's grant
    // (abilities.cc:11709) reads the RESOLVED type, not the declared one.
    isKeenEdge: isKeenEdgeMove(
      state,
      battlerId,
      moveId,
      { dataContext: deps.dataContext, grounding: deps.grounding },
      undefined,
      resolvedType,
    ),
    naturalGiftPriority: move?.effect === 'EFFECT_NATURAL_GIFT' ? naturalGiftPriority(itemId) : 0,
    ...resolvePriorityMoveFields(state, battlerId, move, {
      dataContext: deps.dataContext,
      grounding: deps.grounding,
    }),
  }
}

export interface ChooseAiActionDeps extends AiSwitchingDeps {
  trainer: TrainerAiRow
  /** GetMoveTypeInternal's full answer for one move use -- the same resolver the
   * player's `buildMoveAction` receives as `session.turnDeps.damage`
   * (battle_main.c:5206-5209 -> :5093-5204). When set, `buildMoveView` resolves
   * the chosen move's `resolvedType` through it, so turn order and the AI's own
   * priority abilities (the Gale Wings family, Cutthroat) see Weather Ball /
   * Hidden Power / Terrain Pulse / Electrify and the "-ate" family exactly as
   * the player side does. Optional: a caller with no resolver falls back to the
   * onMoveType "-ate" subset. */
  moveType?: DamageResolver['moveType']
}

/** The score step's own result, threaded into `decideAiAction` (chooseAiDecide.ts)
 * so the decide step's step-2 switch check and Sleep Clause re-score see exactly
 * what step 1 scored. */
export interface AiScoreResult {
  battlerId: number
  flaggedState: BattleState
  battlerTarget: number
  choice: AiChoice
  chosenMoveId: string | null
  moveView: TurnOrderMoveView | null
  unmodelled: string[]
}

/** BattleAI_ChooseMoveOrAction's doubles branch (battle_ai_main.c:195-198),
 * shared by the score step and the Sleep Clause re-score (battle_main.c:3904).
 * SetRandomTarget (:186) is the FIRST draw in a double (battle_util.c:6334) --
 * its return value is discarded because :363 and :437 overwrite gBattlerTarget,
 * so only the draw is observable. */
export function scoreDoublesChoice(
  flaggedState: BattleState,
  battlerId: number,
  deps: ChooseAiActionDeps,
): { moveIndex: number; target: number; unmodelled: string[] } {
  const unmodelled: string[] = []
  setRandomTarget(flaggedState, battlerId)

  const doubles = chooseMoveOrActionDoubles(flaggedState, battlerId, deps)
  unmodelled.push(...doubles.unmodelled)

  let moveIndex = doubles.moveIndex
  if (moveIndex === null) {
    // :382-385/:438 -- 0xFF means "no action scored for the winning target"
    // (the AI itself or a fainted battler won the -1 tie at :421-435).
    // OpponentHandleChooseMove's `default:` case then evaluates
    // `moveInfo->moves[chosenMoveId]` with chosenMoveId == 0xFF
    // (battle_controller_opponent.c:1600), an index past the 4-slot array
    // with no defined behaviour in the C. Rather than invent one, fall back
    // to slot 0 and report it.
    unmodelled.push(
      'chooseAiAction: ChooseMoveOrAction_Doubles returned 0xFF (battle_ai_main.c:355/:438); OpponentHandleChooseMove reads moveInfo->moves[0xFF] (battle_controller_opponent.c:1600) with no defined behaviour -- using move slot 0',
    )
    moveIndex = 0
  }
  return { moveIndex, target: doubles.target, unmodelled }
}

/**
 * The score step (part of `chooseAiAction`, split out for cycle pl1217al):
 * `BattleAI_SetupFlags`'s trainer branch (aiFlags.ts, applied to
 * `state.aiFlags` before scoring), the GetAiLogicData RecordKnownMove reveal
 * (battle_ai_main.c:223-268), then `ComputeBattleAiScores` +
 * `ChooseMoveOrAction_Singles`/`ChooseMoveOrAction_Doubles` -- STEP 1, run at
 * `STATE_TURN_START_RECORD` (battle_main.c:3632-3639) for every AI-controlled
 * battler before any switch check. The state-side reset `STATE_BEFORE_ACTION_CHOSEN`
 * performs (battle_main.c:3642: monToSwitchIntoId = PARTY_SIZE) runs at the end
 * of this step, still before the battler's own decide step.
 */
export function scoreAiAction(state: BattleState, battlerId: number, deps: ChooseAiActionDeps): AiScoreResult {
  if (battlerId < 0 || battlerId >= state.battlersCount) {
    throw new Error(`chooseAiAction: battler ${battlerId} is not in this battle (${state.battlersCount} battlers)`)
  }
  const isPartner = battlerId === 2 && hasFlag(state.battleTypeFlags, BATTLE_TYPE_INGAME_PARTNER)
  if ((battlerId & 1) !== 1 && !isPartner) {
    throw new Error(
      `chooseAiAction: battler ${battlerId} is not on the opponent side (battler 0 is player-controlled; battler 2 requires BATTLE_TYPE_INGAME_PARTNER; see dbl-6b)`,
    )
  }
  const unmodelled: string[] = []

  const aiFlags = battleAiSetupFlags(deps.trainer, state.battleTypeFlags)
  const flaggedState: BattleState = { ...state, aiFlags }

  // GetAiLogicData, battle_ai_main.c:223-268, runs at battle_main.c:3434/:3526
  // (turn start, before the player's action prompt and before ComputeBattleAiScores).
  // Its RecordKnownMove loop (:248) reveals gLastMoves[battlerDef] to every
  // AI-controlled attacker before their damage loop. The sim recomputes the
  // damage on demand instead of filling AI_DATA, but this reveal is real state
  // that must land on the live `state.battleHistory` (flaggedState is a shallow
  // spread, so its battleHistory IS state.battleHistory -- writing via `state`
  // says so outright). It runs before either scoring branch: the doubles chooser
  // is reached from this function too.
  for (let battlerAtk = 0; battlerAtk < state.battlersCount; battlerAtk++) {
    if (!isBattlerAlive(state, battlerAtk) || !isBattlerAIControlled(battlerAtk)) continue
    for (let battlerDef = 0; battlerDef < state.battlersCount; battlerDef++) {
      if (battlerAtk === battlerDef) continue
      recordKnownMove(state, battlerDef, state.battlers[battlerDef]?.lastMove ?? null)
    }
  }

  // Step 1, battle_main.c:3632-3639 (STATE_TURN_START_RECORD) -- scoring and
  // the chooser's own tie-break/second switch check, BEFORE
  // AI_TrySwitchOrUseItem ever runs.
  let battlerTarget: number
  let choice: AiChoice
  if (hasFlag(state.battleTypeFlags, BATTLE_TYPE_DOUBLE)) {
    const doubles = scoreDoublesChoice(flaggedState, battlerId, deps)
    unmodelled.push(...doubles.unmodelled)
    // :438 -- gBattleStruct->aiChosenTarget[sBattler_AI] = gBattlerTarget: the
    // per-battler target this port takes as its battlerTarget.
    battlerTarget = doubles.target

    // The doubles chooser returns a move slot or 0xFF only (:382-385's
    // AI_CHOICE_FLEE/ai_CHOICE_WATCH are unreachable for a trainer's aiFlags),
    // so there is no AI_CHOICE_SWITCH to carry here.
    choice = { kind: 'move', moveIndex: doubles.moveIndex }
  } else {
    battlerTarget = setRandomTargetSingles(battlerId)

    const { scores, unmodelled: scoreUnmodelled } = computeBattleAiScores(flaggedState, battlerId, battlerTarget, deps)
    unmodelled.push(...scoreUnmodelled)

    const { choice: singlesChoice, unmodelled: choiceUnmodelled } = chooseMoveOrActionSingles(flaggedState, battlerId, scores, deps)
    unmodelled.push(...choiceUnmodelled)
    choice = singlesChoice
  }

  const battler = flaggedState.battlers[battlerId]
  let moveView: TurnOrderMoveView | null = null
  let chosenMoveId: string | null = null
  if (choice.kind === 'move') {
    chosenMoveId = battler?.mon.moves[choice.moveIndex] ?? null
    if (!battler || !chosenMoveId) {
      throw new Error(`chooseAiAction: chosen move slot ${choice.moveIndex} for battler ${battlerId} has no move`)
    }
    moveView = buildMoveView(flaggedState, battlerId, chosenMoveId, deps, unmodelled, battler.mon.itemId)
  }

  // STATE_BEFORE_ACTION_CHOSEN (battle_main.c:3641-3642) resets the
  // pending-switch slot after scoring and before CHOOSEACTION.
  if (battler) battler.monToSwitchIntoId = PARTY_SIZE

  return { battlerId, flaggedState, battlerTarget, choice, chosenMoveId, moveView, unmodelled }
}
