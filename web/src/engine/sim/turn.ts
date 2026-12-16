// The turn loop skeleton: run one turn's actions in order, apply damage, faint.
//
// Ported from the action-dispatch loop, not invented: RunTurnActionsFunctions
// (src/battle_main.c:4653-4669) calls one handler per slot;
// HandleAction_ActionFinished (src/battle_util.c:848-861) advances
// gCurrentTurnActionNumber and re-sorts the NEXT slot before reading its action;
// HandleAction_UseMove (:177-186) aborts the action if its battler is not alive.
// Those three are the whole shape of this module.
//
// DELIBERATELY ABSENT, all of it the next batches: move EFFECTS (status
// application, stat changes, hazards, ...), the AI, multi-hit sequencing, and
// every battle-script behaviour besides the attack canceller, the accuracy
// check and PP deduction below. A move may be cancelled before it is even
// attempted; a move may miss; PP is deducted; a hit deals damage; a battler
// may faint. Nothing else happens during the action loop itself.
//
// SWITCHING is now PARTIAL, not absent: this batch (faint-replacement) ports
// end-of-turn replacement only -- see switchIn.ts's own header. Still absent:
// mid-turn switching (a chosen SWITCH action, U-turn/Baton-Pass/Roar-class
// forced switches), and the AI's own replacement choice
// (GetMostSuitableMonToSwitchInto) -- this batch takes the replacement choice
// as an injected dependency (TurnLoopDeps.replacement) instead.
//
// End-of-turn residuals: DoFieldEndTurnEffects (weather/terrain/field timers,
// battle_util.c:1768-2318) runs FIRST -- see fieldEndTurn.ts's own header for
// its enum-ordered classification and the loop-suspension mechanism it shares
// with the battler ladder below. Its own ENDTURN_ORDER case recomputes
// gBattlerByTurnOrder; that recomputed order (fieldEndTurn.ts's `order`, NOT
// this module's own action-loop `order`) is what DoBattlerEndTurnEffects
// (battle_util.c:2398-2992, endTurn.ts) then iterates, matching the C's single
// shared array -- ported for poison/toxic/burn only, see endTurn.ts's own
// header for the full enum-ordered classification of every other ENDTURN_*
// case.
//
// Cmd_attackcanceler (battle_script_commands.c:1046-1081, its own call to
// AtkCanceller_UnableToUseMove at :1081) is ported in attackCanceller.ts --
// see that module's header for the full enum-ordered ladder (ported/
// unreachable/gapped) and the RNG draws it makes. It runs BEFORE the accuracy
// check, matching BattleScript_EffectHit's own script order (data/
// battle_scripts_1.s:2857-2863): attackcanceler -> accuracycheck -> attackstring
// -> ppreduce. A cancelled action draws no accuracy, deals no damage, and
// deducts no PP -- its own cancel script (e.g. BattleScript_MoveUsedIsAsleep)
// `goto`s straight to BattleScript_MoveEnd, verified by reading each cancel
// script rather than assumed.
//
// Accuracy (Cmd_accuracycheck, battle_script_commands.c:1398-1447) and PP
// deduction (Cmd_ppreduce, :1460-1506) are ported for every USE_MOVE action
// that reaches them (not cancelled, with a living target), in that C order:
// the accuracy draw happens first (its own RandomSource draw), then PP is
// deducted UNCONDITIONALLY -- the miss branch BattleScript_PrintMoveMissed
// (battle_scripts_1.s:3092-3094) runs ppreduce as well, so a miss still costs
// PP. Two branches of Cmd_accuracycheck are NOT reachable by this loop, by
// construction rather than by omission, and are documented rather than
// gapped at runtime:
//   - the multi-hit/Parental-Bond second-hit accuracy exemption (:1412-1416)
//     needs gTurnStructs.multiHitsUsed/parentalBondOn. Both are now real:
//     CANCELLER_MULTIHIT_MOVES and Cmd_attackcanceler's own Parental Bond setup
//     (attackCanceller.ts, battle_script_commands.c:1082-1091) set them, and
//     the hit loop increments multiHitsUsed per extra hit. The loop only rolls
//     accuracy again for `checksEveryHit` (Triple Kick / Population Bomb), so
//     a Parental Bond bonus hit skips the roll exactly as the C does.
//   - JumpIfMoveAffectedByProtect (:1422) needs a Protecting target, which
//     RoundState.protectMove can represent but which nothing in this loop
//     ever sets (Protect is not modelled), so it is always unset.
// Cmd_accuracycheck's own Anticipation miss branch (:1427-1432, distinct from
// GetTotalAccuracy's ability loop) IS modelled: accuracyBridge.ts's
// tryAnticipationMiss ports the three conditions (mold-breaker-aware
// BATTLER_HAS_ABILITY for ABILITY_ANTICIPATION, GetSingleUseAbilityCounter ==
// 0, CalcTypeEffectivenessMultiplier >= UQ_4_12(2.0)), sets the counter, and
// returns true so the loop skips the Random() draw -- the C's `else if` means
// a fired Anticipation consumes no accuracy roll at all.
//
// Absent from the three functions above SPECIFICALLY, listed because a reader
// comparing this loop against them should not have to spot the gaps:
//
//   HandleAction_ActionFinished (:848-861) -- this loop ports only the advance
//   and the re-sort, plus TurnStructsClear:
//     :856  TurnStructsClear() -- ported as turnStructsClear() below. ZERO(
//           gTurnStructs) (battle_main.c:4511) wipes EVERY battler's turn
//           struct after every action; without it a Bullet Seed's
//           multiHitCounter would leak into the attacker's next move.
//     :849  monToSwitchIntoId[...] = 6 -- ported as resetPendingSwitch();
//           once chosen switches exist, a stale slot would be reused by every
//           later GetMostSuitableMonToSwitchInto call.
//     :857  gLastLandedMoves[gBattlerAttacker] = 0 -- ported below (resets
//           battler.lastLandedMove to null).
//     :858  gLastHitByType[gBattlerAttacker] = 0 -- ported below (resets
//           battler.lastHitByType to null).
//   Its other two statements are omitted:
//     :859  ClearMiscTurnFlags()
//     :860  TryPreemptiveActions() -- PORTED in preempt.ts (cycle 95b): the
//           onPreemptAction hook of Tag, Dreamcatcher, Dreamscape, Super Sniper
//           and Surprise (battle_util.c:826), plus the :829-834 pop-and-park
//           that executeTurn now performs at the top of every slot.
//
//   HandleAction_NothingIsFainted (:837-846) is the SIBLING handler and is not
//   ported at all. It is the same advance-and-re-sort, minus :849's sentinel
//   reset, minus TurnStructsClear and minus the two last-move resets -- it runs
//   for the B_ACTION_NOTHING_FAINTED slot, where no move was used, so there is
//   nothing move-specific to clear. A batch that models fainting mid-turn needs
//   the distinction; this one has no path that produces that action.
//
//   RunTurnActionsFunctions (:4654) opens with
//   `if (gBattleOutcome != 0) gCurrentActionFuncId = B_ACTION_FINISHED;` -- the
//   battle-over short-circuit, and the loop's real termination condition.
//   PORTED (faint-replacement batch): state.battleOutcome is recomputed after
//   every damage application (applyDamage below, via outcome.ts's
//   computeBattleOutcome) and checked at the top of every remaining slot in
//   THIS loop -- see the loop body's own citation on why that is a deliberate
//   extension past the literal C timing (checkteamslost is not actually
//   called after an ordinary move's tryfaintmon in the real game) rather than
//   a guess. Both end-turn ladders and end-of-turn replacement are gated on
//   it too -- see executeTurn's own citation at the bottom of this file.
//
// Two constraints this batch was given, and how each is met:
//
//   - Quash is FIELD-WIDE. gFieldTimers.quashTimer is a single field timer
//     (include/battle.h:326), not per-battler, so a quashed and an unquashed
//     battler cannot coexist. This loop never stores or varies quash per
//     battler; it reads state.field.timers.quashTimer through getMoveSpeed like
//     everything else, and assertNoPerBattlerQuash below states the invariant
//     for callers tempted to model it otherwise.
//   - Grounding is supplied FOR REAL, from sim/grounding.ts, not taken from
//     NEUTRAL_TURN_ORDER_CONTEXT (whose doc says a turn loop must not use it).
//     buildTurnOrderContext below assembles a context whose isBattlerGrounded is
//     the real port.

import type { BattleOutcome, BattleState, BattlerState, ExtraAttackAction, SimPartyMon } from './state'
import type { ChosenAction, TurnOrderContext, TurnOrder, TurnOrderMoveView } from './turnOrder'
import { getMovePriority, recalculateMoveOrder, setActionsAndBattlersTurnOrder, naturalGiftPriority } from './turnOrder'
import type { GroundingContext } from './grounding'
import { isBattlerGrounded } from './grounding'
import type { SimDataContext, SimMoveData } from './dataContext'
import { calculatePlayerPpWithBonus, calculatePpWithBonus } from './maxPp'
import { gapsToUnmodelled, weatherFromBitfield } from './bridge'
import { armBlunderPolicy, buildAccuracyInputs, tryAnticipationMiss } from './accuracyBridge'
import { getTotalAccuracy } from './accuracy'
export { buildAccuracyInputs, getTotalAccuracy }
import { applyModifier } from '../fixed'
import {
  computeAbsorbingAbility,
  computeAttackerHasMoldBreaker,
  computeIsImmune,
  getParentalBondMultiplier,
  resolveEffectiveMoveType,
} from '../abilities/dispatchCalc'
import { isUnmodelledBasePowerNote, weatherBallType } from '../basePower'
import { isUnmodelled, type ParentalBondTrigger } from '../abilities/types'
import { lookupAbility } from '../abilities/registry'
import { battlerHasAbility, type AbilitySlots } from '../abilities/dispatch'
import type { CancelReason } from './attackCanceller'
import { runAttackCanceller } from './attackCanceller'
import { createFieldBeganThisTurn, createRoundState, createSideBeganThisTurn, createTurnState, createVolatileBeganThisTurn } from './create'
import type { EndTurnEffectResult } from './endTurn'
import { canBattlerHeal, isMagicGuardProtected, runEndTurnEffects, strikeoutClearFlags } from './endTurn'
import { runFieldEndTurnEffects, weatherHasEffect } from './fieldEndTurn'
import { computeBattleOutcome, syncPartyHp } from './outcome'
import type { ReplacementDeps } from './switchIn'
import { applyEndOfTurnReplacements, hasLiveReserve, switchIn } from './switchIn'
import { applySwitchInHazards, type HazardTypeDeps } from './hazards'
import {
  applyMoveEndClearBits,
  applyMoveEndItemEffectsAll,
  ATTACKER_FOLLOWUP_ABILITIES,
  dispatchMoveEndAttackerAbilities,
  dispatchMoveEndDefenderAbilities,
  getBattlerAbilitySlotsReverse,
  HALF_RECOIL_ABILITIES,
  NO_RECOIL_ABILITIES,
  runMoveEnd,
  runMoveEndBookkeeping,
  runMoveEndDancer,
} from './moveEnd'
import { applyAbsorbEffect } from './absorb'
import { tryPreemptiveActions } from './preempt'
import { checkMegaEvolutionBeforeTurn, undoFormChange, undoMegaEvolution } from './formChange'
import { setSingleUseAbilityCounter, tryEndNeutralizingGas } from './switchInAbility'
import { resolveBeforeAttackTypeChange } from './beforeAttack'
import {
  BATTLE_TYPE_ARENA,
  BATTLE_TYPE_DOUBLE,
  BIT_FLANK,
  B_SIDE_PLAYER,
  clearFlag,
  hasFlag,
  NUM_STATS,
  PARTY_SIZE,
  setFlag,
  SIDE_STATUS_CRAFTY_SHIELD,
  SIDE_STATUS_FUTUREATTACK,
  SIDE_STATUS_MAT_BLOCK,
  SIDE_STATUS_SCREEN_ANY,
  SIDE_STATUS_SMOKESCREEN,
  SIDE_STATUS_WIDE_GUARD,
  STAT_ATK,
  STAT_DEF,
  STAT_SPDEF,
  STATUS2_BIDE,
  STATUS2_BIDE_TURN,
  STATUS2_DEFENSE_CURL,
  STATUS1_ANY,
  STATUS1_FREEZE,
  STATUS1_SLEEP,
  STATUS2_CONFUSION,
  STATUS2_CURSED,
  STATUS2_DESTINY_BOND,
  STATUS2_ENRAGED,
  STATUS2_ESCAPE_PREVENTION,
  STATUS2_MULTIPLETURNS,
  STATUS2_POWDER,
  STATUS2_RECHARGE,
  STATUS2_SUBSTITUTE,
  STATUS2_TORMENT,
  STATUS3_ALWAYS_HITS,
  STATUS3_ALWAYS_HITS_TURN,
  STATUS3_AQUA_RING,
  STATUS3_CHARGED_UP,
  STATUS3_EMBARGO,
  STATUS3_GASTRO_ACID,
  STATUS3_GRUDGE,
  STATUS3_HEAL_BLOCK,
  STATUS3_LASER_FOCUS,
  STATUS3_LEECHSEED,
  STATUS3_LEECHSEED_BATTLER,
  STATUS3_MAGNET_RISE,
  STATUS3_ON_AIR,
  STATUS3_PERISH_SONG,
  STATUS3_PHANTOM_FORCE,
  STATUS3_POWER_TRICK,
  STATUS3_ROOTED,
  STATUS3_SEMI_INVULNERABLE,
  STATUS3_TELEKINESIS,
  STATUS3_UNDERGROUND,
  STATUS3_UNDERWATER,
  STATUS4_SALT_CURE,
  STATUS4_GHASTLY_ECHO,
  STATUS_FIELD_TRICK_ROOM,
  WEATHER_FOG_ANY,
  WEATHER_SUN_ANY,
  WEATHER_RAIN_ANY,
  WEATHER_RAIN_PRIMAL,
  WEATHER_SUN_PRIMAL,
  MOVE_EFFECT_ATK_PLUS_1,
  MOVE_EFFECT_EVS_PLUS_1,
  // Status MoveEffectEnum values and the minus-1 stat drops: from the leaf ./constants
  // module, not re-exported through ./statusEffects or ./statBuffs, because
  // PROTECT_LIKE_MOVE_EFFECTS below is built at module load and a re-export read during
  // the import cycle is undefined. pipeline/.upstream/er-config/MoveEffect.proto:11-22, 46, 108
  MOVE_EFFECT_POISON,
  MOVE_EFFECT_BURN,
  MOVE_EFFECT_BLEED,
  MOVE_EFFECT_PARALYSIS,
  MOVE_EFFECT_ATK_MINUS_1,
  MOVE_EFFECT_DEF_MINUS_1,
  MOVE_EFFECT_SPD_MINUS_1,
  MOVE_EFFECT_SP_DEF_MINUS_1,
  MOVE_UNSET,
} from './constants'
import { canBattlerEscape, isAbilityPreventingEscape, type EscapeDeps } from './escape'
import type { MoveBehaviors } from '../basePower'
import { applySecondaryMoveEffects, canBattlerSwitch, CHLOROPLAST_ABILITIES, consumeBerryWithOverride, forceRandomSwitch, getMoveEffectHandler, SECONDARY_MOVE_EFFECT_MAP, tryCheekPouch } from './moveEffects'
import {
  attackerHasMoldBreakerActive,
  battlerHasMagicBounce,
  battlerHasSimAbility,
  B_MSG_DEFENDER_STAT_FELL,
  changeStatBuffs,
  changeStatBuffsImplicit,
  STAT_BUFF_DONT_SET_BUFFERS,
  tryResetBattlerStatChanges,
  RESET_ALL_STATS,
  MOVE_EFFECT_AFFECTS_USER,
  consumeHeldItem,
  dispatchOnStatLowered,
  isBattlerWeatherAffected,
  isSimAbilitySuppressed,
  hasAbilityShieldItem,
  isUnnerveAbilityOnOpposingSide,
  STAT_BUFF_UPDATE_MOVE_EFFECT,
  runReactiveAbilityEffects,
} from './statBuffs'
import {
  applyPrimaryStatusEffect,
  cancelMultiTurnMoves,
  doesSubstituteBlockMove,
  findAbilitySlot,
  isKeenEdgeMove,
  isPowderImmune,
  isPreventableSecondaryEffect,
  PRIMARY_STATUS_MOVE_EFFECT,
  clearFaintedBattlerCrossLinks,
  resolvePriorityMoveFields,
  testSheerForceFlag,
  type StatusDeps,
} from './statusEffects'
import { runBattleEvents } from './battleEvents'
import { runLegacyPostHit, runLegacyPreHit } from './hitScripts'
import { SOUNDPROOF_ABILITIES } from './ai/aiAbilityHelpers'
import { getBattlerBattleMoveTargetFlags } from './moveTargetFlags'

/**
 * Cmd_setsemiinvulnerablebit, src/battle_script_commands.c:11541-11566.
 * Sets the appropriate semi-invulnerable status flag on battler.statuses3 for two-turn moves.
 */
export function setSemiInvulnerableBit(battler: BattlerState, moveId: string): void {
  switch (moveId) {
    case 'MOVE_FLY':
    case 'MOVE_BOUNCE':
    case 'MOVE_ROCK_CLIMB':
    case 'MOVE_SKY_DROP':
    case 'MOVE_SEISMIC_TOSS':
      battler.statuses3 = setFlag(battler.statuses3, STATUS3_ON_AIR)
      break
    case 'MOVE_DIG':
      battler.statuses3 = setFlag(battler.statuses3, STATUS3_UNDERGROUND)
      break
    case 'MOVE_DIVE':
    case 'MOVE_TOXIC_PLUNGE':
      battler.statuses3 = setFlag(battler.statuses3, STATUS3_UNDERWATER)
      break
    case 'MOVE_PHANTOM_FORCE':
    case 'MOVE_SHADOW_FORCE':
    case 'MOVE_CHEAP_SHOT':
    case 'MOVE_READY_OR_NOT':
      battler.statuses3 = setFlag(battler.statuses3, STATUS3_PHANTOM_FORCE)
      break
  }
}

/** IsBattlerAlive, src/battle_util.c:6685-6694 -- all three conditions, in
 * order: zero HP, an id past gBattlersCount, or the absent-battler bit. A null
 * slot in this model is the analogue of the second.
 *
 * NOT the whole of HandleAction_UseMove's guard. That guard (:181-186) is
 *
 *     if (field_91 & 1 << attacker ||
 *         (!IsBattlerAlive(attacker) &&
 *          !(gProcessingExtraAttacks && gQueuedExtraAttackData[0].ability &&
 *            gBattleMoves[gQueuedExtraAttackData[0].move].effect == EFFECT_EXPLOSION)))
 *
 * so two clauses are unmodelled here:
 *
 *   - `gBattleStruct->field_91`, whose own declaration says only "related to
 *     gAbsentBattlerFlags, possibly absent flags turn ago?" (battle.h:638). Low
 *     impact and genuinely unexplained in the source; not guessed at.
 *   - The explosion exception, which is NOT low impact: a battler that is dead
 *     DOES still act when an ability has queued an extra attack whose move
 *     effect is EFFECT_EXPLOSION. "Alive" is therefore not the whole test, and
 *     a loop that models queued extra attacks must restore this clause or dead
 *     Explosion users will silently stop going off. This batch has no queued
 *     extra attacks at all, so the clause is unreachable rather than wrong. */
export function isBattlerAlive(state: BattleState, battlerId: number): boolean {
  if (battlerId >= state.battlersCount) return false
  const battler = state.battlers[battlerId]
  if (!battler) return false
  if (battler.mon.hp === 0) return false
  return !(state.absentBattlerFlags & (1 << battlerId))
}

export interface StatChangeOutcome {
  battlerId: number
  stat: number
  change: number
}

export interface StatusAppliedOutcome {
  battlerId: number
  status: string
}

/** One pass of a spread move's effect script (MOVEEND_NEXT_TARGET,
 * battle_script_commands.c:4782-4822). Recorded in `ActionOutcome.targets` for a
 * BOTH / FOES_AND_ALLY move in a double battle, in the order the passes ran. */
export interface ActionOutcomeTarget {
  targetId: number | null
  missed: boolean
  targetDamage: number | null
  fainted: number[]
  statChanges: StatChangeOutcome[] | null
  statusApplied: StatusAppliedOutcome | null
}

/** What one battler's action did. Returned rather than logged so tests and the
 * eventual solver can assert on a turn without re-deriving it. */
export interface ActionOutcome {
  /** The slot in turn order this was, 0-based. */
  turnOrderIndex: number
  battlerId: number
  action: ChosenAction['action']
  /** True when HandleAction_UseMove's own liveness guard (:181-186) aborted the
   * action because its battler was not alive. */
  skippedBecauseFainted: boolean
  /** True when RunTurnActionsFunctions's own short-circuit (battle_main.c:4654,
   * `if (gBattleOutcome != 0) gCurrentActionFuncId = B_ACTION_FINISHED;`) ran
   * for this slot -- the outcome was already decided (by an earlier action's
   * faint this SAME turn) before this slot was even reached. Distinct from
   * `skippedBecauseFainted`: THIS battler may well still be alive; its action
   * simply never runs because the battle is already over. Not attempted, not
   * cancelled, not missed -- every other outcome field stays at its blank
   * default. */
  battleOver: boolean
  /** Cmd_accuracycheck's own miss roll (battle_script_commands.c:1433), via
   * buildAccuracyInputs/getTotalAccuracy. Kept separate from `targetDamage`
   * being null rather than overloading it: null already means "nothing was
   * attempted" (no living target, a status move with no resolver support),
   * which is a different outcome from "the move was attempted and the
   * accuracy roll failed". False for every action that never reached the
   * accuracy check at all (skipped, no living target). */
  missed: boolean
  targetId: number | null
  /** HP removed from the TARGET. null means nothing happened at all, which is
   * distinct from 0. */
  targetDamage: number | null
  /** HP removed from the ATTACKER by its own action -- recoil, Life Orb, Rough
   * Skin, Destiny Bond. Carried from the start rather than added later, because
   * retrofitting it would change this interface, every resolver and every test,
   * and because the game's faint handling branches on WHICH battler fainted. */
  attackerDamage: number | null
  /** attackCanceller.ts's AtkCanceller_UnableToUseMove -- non-null means the
   * move was stopped before the accuracy check ever ran (no accuracy draw, no
   * damage, no PP deducted). Distinct from `missed` (the move was attempted
   * and failed its accuracy roll) and from "nothing was attempted" (no living
   * target, a status move with no resolver support, both still `targetDamage:
   * null` with `cancelledBy: null`). */
  cancelledBy: CancelReason | null
  /** HP removed from the ATTACKER by a CANCELLER_CONFUSED self-hit -- distinct
   * from `targetDamage` and from `attackerDamage` (which is the damage
   * engine's own recoil/Life-Orb/etc. channel for a move that was NOT
   * cancelled). Always null in this batch: see attackCanceller.ts's own doc on
   * why the self-hit's damage is gapped rather than computed. */
  confusionSelfHitDamage: number | null
  /** Stat changes applied during this action. null when not attempted/applicable (e.g. damaging moves or unhandled actions). */
  statChanges: StatChangeOutcome[] | null
  /** Status applied during this action. null when not attempted/applicable or no status was applied. */
  statusApplied: StatusAppliedOutcome | null
  /** The damage engine's own "I could not model this" channel, passed through
   * rather than dropped at the boundary. Anything in here means the numbers
   * above are incomplete. */
  unmodelled: string[]
  /** Battler ids that reached 0 HP as a result of THIS action, in the order they
   * did. Target before attacker: the real ordering is decided by the move's
   * battle script, which this batch does not model, so the order here is the
   * loop's own and a later batch should assert against the script. */
  fainted: number[]
  /**
   * MOVEEND_NEXT_TARGET's per-target passes (battle_script_commands.c:4782-4822):
   * one entry per pass over the effect script, in the order they ran. Present only
   * for a BOTH / FOES_AND_ALLY move in a double battle (plus any move an ability or
   * terrain widens to BOTH); absent in singles and for every other target flag.
   * The primary fields above describe the FIRST entry.
   */
  targets?: ActionOutcomeTarget[]
  /**
   * Overrides gChosenMove for move-end bookkeeping (src/battle_script_commands.c:10483, 10836).
   * E.g. Transform and Sketch set gChosenMove = 0xFFFF (MOVE_UNSET).
   */
  chosenMoveId?: string
  /**
   * Cmd_jumptocalledmove (battle_script_commands.c:5906-5914):
   * When set on a handler outcome, instructs executeAction to re-enter the move pipeline for moveId.
   */
  jumpToCalledMove?: {
    moveId: string
    keepChosenMove?: boolean
    targetId?: number | null
  }
  /**
   * The handler already ran Throat Spray's HOLD_EFFECT_THROAT_SPRAY case on the original
   * user before switching it in place (EFFECT_PARTING_SHOT). The C's
   * BattleScript_MoveSwitch (data/battle_scripts_1.s:5371-5373) runs the whole move end,
   * item case included, for the user before the switch. Set so move-end bookkeeping does
   * not run the case again on the replacement now occupying the battler slot.
   */
  throatSprayHandled?: boolean
}

export interface TurnOutcome {
  actions: ActionOutcome[]
  /** The final turn order, after every lazy re-sort. Exposed because the order
   * is the thing this batch is really testing. */
  order: TurnOrder
  /** DoBattlerEndTurnEffects's residual HP effects (poison/toxic/burn) -- see
   * endTurn.ts. Separate from `actions`: these happen in their own phase after
   * the action loop, not as part of any battler's chosen action. */
  endTurn: EndTurnEffectResult[]
  /** endTurn.ts's own gap channel, kept apart from each ActionOutcome's
   * `unmodelled` because these gaps belong to the end-of-turn phase, not to
   * any one action. */
  endTurnUnmodelled: string[]
  /** The turn-level non-action gap channel: drainQueuedSwitches's own gaps (the
   * forced switch's switch-in path via performSwitchAction, and the explicit
   * arena skip), plus checkCustapBerryActivation's gaps (a Custap removal that
   * hits the not-modelled half of consumeHeldItem). Kept apart from every
   * ActionOutcome's `unmodelled` because neither a queued switch nor the
   * pre-action berry removal is an action. Empty when neither produced a note. */
  switchUnmodelled: string[]
  /** DoFieldEndTurnEffects's residual HP effects (sandstorm/hail damage) --
   * see fieldEndTurn.ts. Runs BEFORE `endTurn` above, matching the real C's
   * DoFieldEndTurnEffects-before-DoBattlerEndTurnEffects order. */
  fieldEndTurn: EndTurnEffectResult[]
  /** fieldEndTurn.ts's own gap channel, kept apart from `endTurnUnmodelled`
   * because these gaps belong to the FIELD phase specifically. */
  fieldEndTurnUnmodelled: string[]
  /** fieldEndTurn.ts's own ENDTURN_ORDER result -- the recomputed
   * gBattlerByTurnOrder the C threads into BOTH the weather-damage loop above
   * AND the battler ladder afterwards. Distinct from `order` above (this
   * module's own action-loop order, established before either end-turn ladder
   * runs). Exposed so a test can assert the field ladder's own re-sort
   * happened, the same way `order` lets a test assert the action loop's. Empty
   * when the field ladder never ran at all (the outcome was already decided
   * before this turn's end-turn phases started -- see `outcome` below). */
  endTurnOrder: number[]
  /** `state.battleOutcome` as it stands when this turn finishes -- see
   * state.ts's own `BattleOutcome` doc and outcome.ts's `computeBattleOutcome`
   * for how it gets set. Mirrors the state field rather than replacing it, the
   * same precedent as `order`/`endTurn` exposing state the loop mutates in
   * place. */
  outcome: BattleOutcome
  /** switchIn.ts's own gap channel (switch-in abilities/items whose real C
   * condition was true for the mon that just took the field) -- kept apart
   * from `endTurnUnmodelled` because these gaps belong to the replacement
   * phase, which runs after both end-turn ladders, not to either ladder
   * itself. Empty when no replacement happened this turn (nothing fainted, no
   * live reserve, the battle was already decided, or the caller supplied no
   * `deps.replacement` at all). */
  replacementUnmodelled: string[]
  /** Number of Mega Evolutions that took place this turn. */
  megaEvolutions?: number
  /** Which battlers evolved this turn, in battler order (CheckMegaEvolutionBeforeTurn, battle_main.c:4513-4541). */
  megaEvolved?: { battlerId: number; speciesId: string; unmodelled: string[] }[]
  /** battleEvents.ts's own gap channel. */
  battleEventsUnmodelled?: string[]
}

/**
 * Resolves the damage one move does. A seam, and the honest boundary of this
 * batch.
 *
 * The existing damage engine's entry point (`calculateMoveDamage`) consumes a
 * `DamageCalcScenario`, whose `BattlerBattleState` carries roughly fifty fields
 * that the sim's `SimBattleMon` does not: item hold-effect strength and type,
 * Natural Gift data, species weight, evolution eligibility, and the whole
 * `ConditionBattlerContext`. Building one needs a species/item data context the
 * sim does not have, and the existing builder
 * (`features/damageCalc/scenario.ts:185`, 105 lines) cannot be reused because
 * `engine/` must not depend on `features/` -- see the layering rule in
 * CLAUDE.md. That bridge is its own batch; this interface is where it will
 * attach.
 *
 * The return shape is deliberately wider than this batch needs, because
 * narrowing it later would change the interface, every implementation and every
 * test:
 *
 *   - `unmodelled` is the damage engine's own channel (calculate.ts:170) for
 *     "this could not be modelled". A resolver that dropped it would discard the
 *     engine's honesty signal at exactly the boundary whose whole point is
 *     refusing to fail silently.
 *   - `attackerDamage` exists because the target is not the only battler a move
 *     can damage: recoil, Life Orb, Rough Skin and Destiny Bond all hit the
 *     attacker, and the game's faint handling branches on which one fainted.
 *
 * Each damage figure is HP to remove, already rolled. null means nothing
 * happened on that side, which is distinct from 0.
 */
export interface DamageResolution {
  targetDamage: number | null
  attackerDamage: number | null
  unmodelled: string[]
  absorbingAbility?: string | null
  isCriticalHit?: boolean
  berryReduced?: boolean
  isSuperEffective?: boolean
  /** GetMoveTypeInternal's answer for this hit (after -ate abilities, Electrify/Ion Deluge, Plasma Fists), bare name
   * (`'DRAGON'`). Cmd_adjustdamage's gem check (battle_script_commands.c:1687-1690) only knows gemBoost, which
   * SetTypeBeforeUsingMove/ApplyTypeOverrideInformation (battle_main.c:5222-5233, :5246-5257) set from this type. */
  resolvedMoveType?: string | null
}

export interface DamageResolveContext {
  /** Whether the target's action slot was already reached this turn. */
  targetHasActedThisTurn: boolean
  /** 0-based index of the hit being resolved in a multi-hit sequence. The turn loop re-runs the move script once per hit
   * (MOVEEND_MULTIHIT_MOVE, battle_script_commands.c:4880-4921), so a resolver given this returns that ONE hit's damage
   * (Triple Kick's power scaling, Beat Up's party-slot power) with its own roll and crit. Absent: the one-shot total. */
  hitIndex?: number
  /** gCritRoll for this hit (`MakeCritRoll()`, Random() % 24, battle_script_commands.c:1586), drawn by the turn loop at
   * MOVEEND_MULTIHIT_MOVE (:4885). Absent: the resolver draws the crit check itself, as it does for a first hit. */
  critRoll?: number
  /** Whether the defender's chosen action for this turn is a switch (B_ACTION_SWITCH, battle_util.c:6835). */
  defenderIsSwitching?: boolean
}

export interface DamageResolver {
  resolve(state: BattleState, attackerId: number, targetId: number, action: ChosenAction, context?: DamageResolveContext): DamageResolution
  /** CalcTypeEffectivenessMultiplier's UQ_4_12 result for one move, with no
   * damage, no RNG draw and no state mutation. GetTotalAccuracy's onAccuracy
   * loop (:1354-1362) runs BEFORE the damage step, so Fatal Precision and its
   * aliases (abilities.cc:4397-4407) need this number before the accuracy
   * roll. Optional: a resolver without it leaves AccuracyInputs.isSuperEffective
   * undefined, which accuracy.ts reports as a gap.
   *
   * `effectiveMoveType` is calculateMoveDamage's chosen type -- for a `type2`
   * move the pick of battle_util.c:7775-7785 that Cmd_attackcanceler stores
   * into dynamicMoveType before the protect check (:1048-1056). Camouflage
   * reads it; the accuracy check ignores it. */
  typeEffectiveness?(
    state: BattleState,
    attackerId: number,
    targetId: number,
    moveId: string,
    context?: DamageResolveContext,
  ): { effectiveness: number | null; effectiveMoveType?: string | null; unmodelled: string[] }
  /** CANCELLER_CONFUSED's CalculateMoveDamage(MOVE_NONE, battler, battler, &TYPE_MYSTERY, power, FALSE, 0, TRUE),
   * battle_util.c:3376-3378: a typeless physical hit on itself with no crit and no random roll. Optional: a resolver without
   * a damage engine behind it leaves the self-hit unmodelled. */
  confusionSelfHit?(state: BattleState, battlerId: number, power: number): { damage: number | null; unmodelled: string[] }
  /** GetMoveTypeInternal's answer for one move use -- the value
   * gBattleStruct->dynamicMoveType ends up holding, i.e. the move's type AFTER
   * SetTypeBeforeUsingMove (battle_main.c:5231-5253) has applied the whole
   * resolution: Weather Ball, Hidden Power, Judgment/Plate, Natural Gift, Fling
   * gem, Revelation Dance/Spit Up, Synchronoise/Ivy Cudgel, Terrain Pulse, Ion
   * Deluge/Electrify/Plasma Fists and the onMoveType ("-ate") abilities -- in
   * that order. Deterministic and side-effect free (no RNG draw, no state
   * mutation); `unmodelled` carries the same informational gaps the damage
   * formula would report for the type (e.g. an unset Hidden Power type).
   * Optional: a resolver without a type engine behind it leaves the Camouflage
   * branch on its narrow fallback (see handleProtectLikeMoveEnd). */
  moveType?(state: BattleState, attackerId: number, targetId: number, moveId: string): { moveType: string | null; unmodelled: string[] }
}

/** A resolver that THROWS rather than returning zero.
 *
 * Deliberately not a neutral default: a resolver that quietly deals no damage
 * would make every turn end with both battlers at full HP and every test pass,
 * which is the silent-wrong-number failure this project has now hit twice (the
 * empty ability registry, the grounding seam). A caller must supply a real
 * resolver or a test double it chose on purpose. */
export const THROWING_DAMAGE_RESOLVER: DamageResolver = {
  resolve() {
    throw new Error('no DamageResolver supplied -- the turn loop will not silently deal zero damage; see turn.ts DamageResolver')
  },
}

/** Everything the loop needs beyond the state. `grounding` is separate from
 * `turnOrder` because the grounding port needs facts (Clueless on field, Mold
 * Breaker) that turn order itself never asks about. */
export interface TurnLoopDeps {
  /** A TurnOrderContext with isBattlerGrounded left out -- this module supplies
   * it from the real port, so a caller cannot substitute the neutral guess. */
  turnOrder: Omit<TurnOrderContext, 'isBattlerGrounded'>
  grounding: GroundingContext
  damage: DamageResolver
  statStageRatios: [number, number][]
  /** accuracyBridge.ts's move/item lookups for the accuracy check. Separate
   * from the DamageResolver's own data access, which the loop has no
   * visibility into. */
  dataContext: SimDataContext
  /** switchIn.ts's own injected choice for which reserve replaces a fainted
   * active battler at end of turn -- AND (cycle 15) for resolving a chosen
   * SWITCH action's target party slot when `state.battlers[id].monToSwitchIntoId`
   * was left at PARTY_SIZE (ChooseMoveOrAction_Singles' own second switch
   * check does not resolve a specific mon itself, matching
   * OpponentHandleChoosePokemon reaching the SAME `GetMostSuitableMonToSwitchInto`
   * + fallback this deps object already runs for end-of-turn replacement).
   * Optional and defaulting to "no replacement": every caller that predates
   * this batch (every existing test in this directory) supplies no party
   * roster at all, so there is never a live reserve to replace regardless --
   * but making this optional rather than mandatory keeps those callers'
   * `TurnLoopDeps` literals compiling unchanged. */
  replacement?: ReplacementDeps
  /** moveBehaviors.json's `behaviors` map. Optional: when absent, structured
   * behaviors read from moveData.customBehavior instead. */
  moveBehaviors?: MoveBehaviors
  /** Type tables for Stealth Rock's GetStealthHazardDamage (hazards.ts).
   * Optional for the same reason as `replacement`; a Stealth Rock switch-in
   * without it is gapped rather than guessed. */
  hazardTypes?: HazardTypeDeps
  /** Look-ahead clone hook: called once at action phase end, before end-of-turn ladders. */
  onActionsEnd?: () => void
}

/** Assembles the TurnOrderContext the loop actually runs with: the caller's
 * fields plus a REAL isBattlerGrounded. Exported so a test can assert the
 * substitution happened rather than trusting it. */
export function buildTurnOrderContext(state: BattleState, deps: TurnLoopDeps): TurnOrderContext {
  return {
    ...deps.turnOrder,
    get isTrickRoomActive() {
      if (deps.grounding.isCluelessOnField || deps.grounding.monotypeChampType === 'FLYING') return false
      return deps.turnOrder.isTrickRoomActive || hasFlag(state.field.statuses, STATUS_FIELD_TRICK_ROOM)
    },
    isBattlerGrounded: (battlerId: number) => isBattlerGrounded(state, battlerId, deps.grounding),
  }
}

/** The field-wide-quash invariant, stated as code because the temptation to
 * model quash per battler is real -- it reads like a per-battler status and is
 * not one. Throws rather than returning a boolean so a caller cannot ignore it.
 */
export function assertNoPerBattlerQuash(state: BattleState): void {
  // There is nowhere in the state model to PUT a per-battler quash, which is the
  // point: gFieldTimers.quashTimer (include/battle.h:326) is the only storage
  // the game has for it. This checks the one thing that could still go wrong --
  // a negative or non-integer timer smuggled in by a caller building state by
  // hand -- and documents why no per-battler variant exists.
  const t = state.field.timers.quashTimer
  if (!Number.isInteger(t) || t < 0) {
    throw new Error(`quashTimer must be a non-negative integer (it is one field-wide timer, not per battler); got ${String(t)}`)
  }
}

/** IsAbilityOnField(ability), battle_util.c: any alive battler with the ability, no mold-breaker suppression. */
function isAbilityOnField(state: BattleState, abilityId: string, deps: { dataContext: SimDataContext }): boolean {
  return state.battlers.some(
    (b) => b !== null && b.mon.hp > 0 && battlerHasSimAbility(state, b, abilityId, false, b.id, false, deps.dataContext),
  )
}

/** The `jumpifabilityflag ... ABILITY_ROCK_HEAD` / `jumpifmagicguard` pair guarding Steel Beam's and Mind Blown's dmg_1_2_attackerhp
 * (data/battle_scripts_1.s:80-82, 3540-3542): the noRecoil ability flag, or Magic Guard. */
function attackerIsRecoilImmune(state: BattleState, attacker: BattlerState, battlerId: number, deps: { dataContext: SimDataContext }): boolean {
  return (
    isMagicGuardProtected(state, attacker, deps.dataContext) ||
    [...NO_RECOIL_ABILITIES].some((ab) => battlerHasSimAbility(state, attacker, ab, false, battlerId, false, deps.dataContext))
  )
}

/** ON_ABILITY(gBattlerAttacker, FALSE, halfRecoil, ...) in Cmd_manipulatedamage, battle_script_commands.c:9358-9362. */
function hasHalfRecoilAbility(state: BattleState, attacker: BattlerState, battlerId: number, deps: { dataContext: SimDataContext }): boolean {
  return [...HALF_RECOIL_ABILITIES].some((ab) => battlerHasSimAbility(state, attacker, ab, false, battlerId, false, deps.dataContext))
}

/**
 * Runs one turn.
 *
 * The loop mirrors the game's own control flow rather than sorting once and
 * iterating: `recalculateMoveOrder` is called for each slot AS IT IS REACHED
 * (battle_util.c:839, :851), so a Speed change or a faint caused by the first
 * action is visible to the second. That is the whole reason this is a loop with
 * a re-sort inside it and not a sorted array.
 */
/** Every battler, alive, on the SIDE OPPOSITE `battlerId` -- IsAbilityOnSide's
 * own scan (battle_util.c:4792-4799), generalised past singles' one opponent
 * since nothing here assumes battlersCount === 2.
 *
 * `BATTLER_HAS_ABILITY_AND_ALIVE(battlerId, ability, TRUE)` (include/
 * battle_util.h:74) routes the holder through `BattlerHasAbility` -> `IsSuppressed`
 * (battle_util.c:9255-9260), so Neutralizing Gas, Gastro Acid and the ability
 * shield all apply, and the C's mold-breaker clause (gated on
 * `gAbilities[ability].breakable`, :9255) applies when `dataContext` is supplied.
 * Every in-tree caller supplies one -- attackCanceller.ts's Permanence check,
 * endTurn.ts's CanBattlerHeal port (reached from moveEffects.ts, hitScripts.ts,
 * absorb.ts, switchInAbility.ts, fieldEndTurn.ts and endTurn.ts's own healers),
 * moveEnd.ts's Enraged recoil doubling, and in this file deductPp's Pressure
 * check and the Cosmic Daze power check -- except a `deductPp` caller that omits
 * its optional `deps`. None exists today, so the `dataContext`-less raw lookup
 * below is reached only by such a deps-less `deductPp` caller (see the comment
 * in `deductPp`); it stays as the documented no-bundle shape.
 * `attackerHasMoldBreaker` is the switching/pressuring move's mold-breaker
 * state (gHitMarker & HITMARKER_MOLD_BREAKER, :9255); Pressure is not breakable,
 * so it never changes Pressure's result. */
export function isAbilityAliveOnOpposingSide(
  state: BattleState,
  battlerId: number,
  abilityId: string,
  dataContext?: SimDataContext,
  attackerHasMoldBreaker = false,
): boolean {
  const side = battlerId & 1
  for (let id = 0; id < state.battlersCount; id++) {
    if ((id & 1) === side) continue
    if (!isBattlerAlive(state, id)) continue
    const battler = state.battlers[id]
    if (!battler) continue
    if (dataContext) {
      // checkMoldBreaker = TRUE (:4793/4795); gBattlerAttacker is `battlerId`
      // at every call site that supplies a dataContext.
      if (battlerHasSimAbility(state, battler, abilityId, true, battlerId, attackerHasMoldBreaker, dataContext)) return true
    } else if (battlerHasAbility(battler.mon.abilities, abilityId, () => false)) {
      return true
    }
  }
  return false
}

/** TurnStructsClear, battle_main.c:4511 -- ZERO(gTurnStructs) for every battler. */
export function turnStructsClear(state: BattleState): void {
  for (const battler of state.battlers) {
    if (battler) battler.turn = createTurnState()
  }
}

/** HandleAction_ActionFinished:849 -- monToSwitchIntoId[battler] = PARTY_SIZE. */
function resetPendingSwitch(state: BattleState, battlerId: number): void {
  const battler = state.battlers[battlerId]
  if (battler) battler.monToSwitchIntoId = PARTY_SIZE
}

/** TurnValuesCleanUp(FALSE), battle_main.c:4490-4510 -- ZERO(gRoundStructs[i]) for every battler,
 * decrement isFirstTurn, decrement rechargeTimer and clear STATUS2_RECHARGE when 0,
 * clear STATUS2_SUBSTITUTE when there is no live substitute, zero parentalBondOn,
 * clear the one-turn side shields (Wide Guard, Crafty Shield, Mat Block),
 * and clear followmeTimer.
 *
 * The sim only models the turnPassOnly==FALSE call (the battle-start and end-of-turn
 * sites). The substitute/status2 and parentalBondOn lines are outside C's
 * `if (!turnPassOnly)` block, so they run on both shapes; both live here rather
 * than in turnStructsClear because this is where TurnValuesCleanUp is modelled. */
export function roundStructsClear(state: BattleState): void {
  for (const battler of state.battlers) {
    if (battler) {
      battler.round = createRoundState()
      if (battler.volatiles.isFirstTurn) {
        battler.volatiles.isFirstTurn--
      }
      if (battler.volatiles.rechargeTimer) {
        battler.volatiles.rechargeTimer--
        if (battler.volatiles.rechargeTimer === 0) {
          battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_RECHARGE)
        }
      }
      // battle_main.c:4500
      if (!battler.volatiles.substituteHp) {
        battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_SUBSTITUTE)
      }
      // battle_main.c:4502
      battler.turn.parentalBondOn = 0
    }
  }
  for (const side of state.sides) {
    side.statuses = clearFlag(side.statuses, SIDE_STATUS_WIDE_GUARD | SIDE_STATUS_CRAFTY_SHIELD | SIDE_STATUS_MAT_BLOCK)
    side.timers.followmeTimer = 0
  }
}

/** CheckFocusPunch_ClearVarsBeforeTurnStarts, battle_main.c:4589-4595 -- every `started`
 * flag is cleared before the turn's actions, not at the end of the previous turn, so a
 * timer set by a between-turns switch-in is still counted down this turn. */
export function clearStartedFlags(state: BattleState): void {
  for (const battler of state.battlers) {
    if (battler) battler.volatiles.started = createVolatileBeganThisTurn()
  }
  for (const side of state.sides) {
    side.timers.started = createSideBeganThisTurn()
  }
  state.field.timers.started = createFieldBeganThisTurn()
}

/**
 * ProtectType enum, include/battle_util.h:286-291.
 */
export const ProtectType = {
  PROTECT_NONE: 0,
  PROTECT_BLOCK: 1 << 0,
  PROTECT_TOUCH_BUT_DAMAGED: 1 << 1,
  PROTECT_BLOCK_ALWAYS_TOUCH: (1 << 0) | (1 << 2),
} as const
export type ProtectType = (typeof ProtectType)[keyof typeof ProtectType]

/** FLAG_PROTECT_AFFECTED as the codegen emits it (BattleMovesGenerator.kt:16-24, :89):
 * `!move.ignoresProtect && move.target in PROTECT_AFFECTED_TARGETS`. */
const PROTECT_AFFECTED_TARGETS = new Set(['BOTH', 'DEPENDS', 'FOES_AND_ALLY', 'RANDOM', 'SELECTED', 'USER_OR_SELECTED'])
function isProtectAffected(moveData: { flags?: Record<string, true>; target?: string } | undefined): boolean {
  return !moveData?.flags?.ignoresProtect && PROTECT_AFFECTED_TARGETS.has(moveData?.target ?? '')
}

/**
 * IsAffectedByFollowMe, src/battle_util.c:118-126.
 * Checks whether an incoming move from battlerAtk is redirected by defSide's Follow Me / Rage Powder.
 */
export function isAffectedByFollowMe(
  state: BattleState,
  battlerAtk: number,
  defSide: number,
  moveId: string,
  deps: TurnLoopDeps,
): boolean {
  const sideTimers = state.sides[defSide]?.timers
  if (!sideTimers || sideTimers.followmeTimer === 0) return false
  const targetId = sideTimers.followmeTarget
  const targetMon = state.battlers[targetId]
  if (!targetMon || targetMon.mon.hp === 0) return false

  const moveData = deps.dataContext.move(moveId)
  if (moveData?.effect === 'EFFECT_SNIPE_SHOT') return false

  // IsAbilityStatusProtected(battlerAtk, CHECK_REDIRECTION) (src/battle_script_commands.c:6579, src/abilities.cc:10606, 10615)
  const attacker = state.battlers[battlerAtk]
  if (attacker) {
    if (
      battlerHasSimAbility(state, attacker, 'ABILITY_PROPELLER_TAIL', false, battlerAtk, false, deps.dataContext) ||
      battlerHasSimAbility(state, attacker, 'ABILITY_STALWART', false, battlerAtk, false, deps.dataContext)
    ) {
      return false
    }
  }

  // if (gSideTimers[defSide].followmePowder && IsPowderImmune(battlerAtk, TRUE)) return FALSE;
  if (sideTimers.followmePowder && isPowderImmune(state, battlerAtk, battlerAtk, deps)) {
    return false
  }

  return true
}

/**
 * GetMoveTarget, src/battle_util.c:6343-6416.
 * Resolves the target battler for a move (defaulting setTarget = 0).
 */
export function getMoveTarget(
  state: BattleState,
  attacker: number,
  moveId: string,
  deps: TurnLoopDeps,
  setTarget: number = 0,
): number {
  let moveTarget: string
  const moveData = deps.dataContext.move(moveId)

  if (setTarget) {
    moveTarget = moveData?.target ?? 'SELECTED'
  } else {
    // setTarget == 0 reads the DYNAMIC flags, battle_util.c:6350.
    const statusDeps: StatusDeps = { dataContext: deps.dataContext, grounding: deps.grounding }
    moveTarget = getBattlerBattleMoveTargetFlags(state, attacker, moveId, moveData, deps, statusDeps)
  }

  // Special cases (src/battle_util.c:6353-6360)
  if (moveId === 'MOVE_CURSE') {
    const attackerBattler = state.battlers[attacker]
    const isGhost = attackerBattler?.mon.types.includes('GHOST') ?? false
    if (isGhost || isBattlerWeatherAffected(state, attacker, WEATHER_FOG_ANY, deps)) {
      moveTarget = 'SELECTED'
    } else {
      moveTarget = 'USER'
    }
  }

  const getPartner = (id: number): number => id ^ 2
  const isAlive = (id: number): boolean => isBattlerAlive(state, id)

  // SetRandomTarget (src/battle_util.c:6326-6341)
  const setRandomTarget = (battlerId: number): number => {
    const side = battlerId & 1
    const targets = [
      [1, 3], // B_SIDE_PLAYER -> OPPONENT_LEFT (1), OPPONENT_RIGHT (3)
      [0, 2], // B_SIDE_OPPONENT -> PLAYER_LEFT (0), PLAYER_RIGHT (2)
    ]
    if (hasFlag(state.battleTypeFlags, BATTLE_TYPE_DOUBLE)) {
      // :6334 -- `Random() % 2` picks the left or right foe; exactly one draw.
      const target = targets[side][state.rng.random16() % 2]
      // :6335-6336 -- a dead pick flips to the flank, and the C does NOT re-check that
      // the flank is alive: it returns it even when both foes are down.
      return isAlive(target) ? target : target ^ BIT_FLANK
    }
    // :6337 -- singles never draws and always takes the left slot of the table.
    return targets[side][0]
  }

  let targetBattler = 0
  const side = (attacker & 1) ^ 1

  switch (moveTarget) {
    case 'SELECTED': {
      if (isAffectedByFollowMe(state, attacker, side, moveId, deps)) {
        targetBattler = state.sides[side]?.timers.followmeTarget ?? (attacker ^ 1)
      } else {
        targetBattler = setRandomTarget(attacker)
      }
      break
    }
    case 'DEPENDS':
    case 'BOTH':
    case 'FOES_AND_ALLY':
    case 'OPPONENTS_FIELD': {
      // battle_util.c:6380 -- GetBattlerAtPosition((GetBattlerPosition(attacker) & BIT_SIDE) ^ BIT_SIDE),
      // the opposing LEFT battler. The old opposite flip wrongly yielded 3 for attacker 2 (right).
      targetBattler = (attacker & 1) ^ 1
      if (!isAlive(targetBattler)) {
        const partner = getPartner(targetBattler)
        if (isAlive(partner)) {
          targetBattler = partner
        } else if (moveTarget === 'FOES_AND_ALLY' && isAlive(getPartner(attacker))) {
          targetBattler = getPartner(attacker)
        }
      }
      break
    }
    case 'RANDOM': {
      // src/battle_util.c:6393-6401: follow-me redirect, then
      // `gBattleTypeFlags & BATTLE_TYPE_DOUBLE` picks SetRandomTarget, else the
      // opposing left position. Keyed on the battle flag, not on the battler count,
      // so singles takes the no-draw branch even if the state carries four slots.
      if (isAffectedByFollowMe(state, attacker, side, moveId, deps)) {
        targetBattler = state.sides[side]?.timers.followmeTarget ?? (attacker ^ 1)
      } else if (hasFlag(state.battleTypeFlags, BATTLE_TYPE_DOUBLE)) {
        targetBattler = setRandomTarget(attacker)
      } else {
        // battle_util.c:6399-6400 -- the same opposing-left position in the non-double arm.
        targetBattler = (attacker & 1) ^ 1
      }
      break
    }
    case 'USER_OR_SELECTED':
    case 'USER':
    default:
      targetBattler = attacker
      break
    case 'ALLY': {
      const partner = getPartner(attacker)
      if (isAlive(partner)) {
        targetBattler = partner
      } else {
        targetBattler = attacker
      }
      break
    }
  }

  return targetBattler
}

/**
 * BlocksPrankster, src/battle_util.c:8622-8635.
 * Returns true if battlerPrankster's status move is blocked by battlerDef's Dark typing.
 */
export function blocksPrankster(
  state: BattleState,
  moveId: string,
  battlerPranksterId: number,
  battlerDefId: number,
  checkTarget: boolean,
  deps: { dataContext: SimDataContext },
): boolean {
  // battle_util.c:8623-8628
  if (state.processingExtraAttacks) {
    if (!state.currentExtraAttack?.prankster) return false
  } else {
    const moveData = deps.dataContext.move(moveId)
    if (moveData?.split !== 'STATUS') return false
    const pranksterBattler = state.battlers[battlerPranksterId]
    if (!pranksterBattler) return false
    if (!battlerHasSimAbility(state, pranksterBattler, 'ABILITY_PRANKSTER', false, battlerPranksterId, false, deps.dataContext)) {
      return false
    }
  }
  if ((battlerPranksterId & 1) === (battlerDefId & 1)) return false
  const moveData = deps.dataContext.move(moveId)
  if (checkTarget && (moveData?.target === 'OPPONENTS_FIELD' || moveData?.target === 'DEPENDS')) return false
  const defBattler = state.battlers[battlerDefId]
  if (!defBattler) return false
  if (!defBattler.mon.types.includes('DARK')) return false
  if (hasFlag(defBattler.statuses3, STATUS3_SEMI_INVULNERABLE)) return false

  return true
}

export type StatusBlockDeps = {
  dataContext: SimDataContext
  grounding: GroundingContext
  damage?: {
    moveType?: (state: BattleState, attackerId: number, targetId: number, moveId: string) => { moveType: string | null }
  }
}

/**
 * Extracts ability slots unsuppressed by Gastro Acid / Neutralizing Gas.
 * checkMoldBreaker stays false here because computeIsImmune / computeAbsorbingAbility
 * handles Mold Breaker itself.
 */
function getUnsuppressedSlots(
  state: BattleState,
  battler: BattlerState,
  attackerId: number,
  dataContext: SimDataContext,
): AbilitySlots {
  const live = (id: string | null): string | null =>
    id && !isSimAbilitySuppressed(state, battler, id, false, attackerId, false, dataContext) ? id : null
  const slots: AbilitySlots = {
    ability: live(battler.mon.abilities.ability),
    innates: [
      live(battler.mon.abilities.innates[0]),
      live(battler.mon.abilities.innates[1]),
      live(battler.mon.abilities.innates[2]),
    ],
  }
  // DoesBattlerHaveAbilityShield, battle_util.c:6539-6545: IsSuppressed returns
  // `!DoesBattlerHaveAbilityShield(battler)` for its Mold Breaker branch too, so
  // the engine must skip Mold Breaker for a shielded holder.
  return hasAbilityShieldItem(battler, dataContext) ? { ...slots, abilityShield: true } : slots
}

/** The living partner's unsuppressed ability slots for TestImmunityAbilities'
 * other-battler scan, or null when there is no living partner. `excludeId` is the
 * battler already supplied in another position (the target when it is the
 * attacker's partner, or the attacker when it is the target's partner), which must
 * not be tested twice. Singles reads the out-of-range partner as dead. */
function getLivingPartnerSlots(
  state: BattleState,
  battlerId: number,
  excludeId: number,
  attackerId: number,
  dataContext: SimDataContext,
): AbilitySlots | null {
  const partnerId = battlerId ^ 2
  if (partnerId === excludeId || !isBattlerAlive(state, partnerId)) return null
  const partner = state.battlers[partnerId]
  if (!partner) return null
  return getUnsuppressedSlots(state, partner, attackerId, dataContext)
}

/** TestImmunityAbilities' `targetFoes`: every living battler on the other side
 * than the target, except the attacker (computeIsImmune scans the attacker
 * separately). Battle_util.c:8953-8964 -- the C loops over all `gBattlersCount`
 * and IsApplyOnFlagAppropriate (:190-198) lets an opposite-side holder count only
 * for APPLY_ON_ANY. With an ordinary target this is the attacker's partner; when
 * the target is the attacker's own partner it is both foes. Singles reads the
 * out-of-range ids as dead. */
function getTargetFoeSlots(
  state: BattleState,
  targetId: number,
  attackerId: number,
  dataContext: SimDataContext,
): AbilitySlots[] {
  const foes: AbilitySlots[] = []
  for (let id = 0; id < state.battlersCount; id++) {
    if (id === attackerId || (id & 1) === (targetId & 1)) continue
    if (!isBattlerAlive(state, id)) continue
    const battler = state.battlers[id]
    if (!battler) continue
    foes.push(getUnsuppressedSlots(state, battler, attackerId, dataContext))
  }
  return foes
}

/**
 * The result of TestImmunityAbilities (src/battle_util.c:8953-8977) plus the Prankster block.
 * `dazzling` marks the Queenly Majesty family (abilities.cc:2981-2991): the block exists only because
 * the move's effective priority is > 0, and BattleScript_DazzlingProtected sets NO move-result flag
 * (data/battle_scripts_1.s:10134-10141), unlike the Soundproof / Radiance / Dark-Prankster scripts.
 */
export interface AbilityMoveBlock {
  blocked: boolean
  dazzling: boolean
}

/**
 * Shared body of blocksStatusMove: evaluates ability immunity and Prankster block for a move of the
 * given split. `blocksStatusMove` gates on STATUS first (its exported contract for the Magic Coat
 * callers); Cmd_attackcanceler :1093-1097 applies the same check to damaging moves too.
 */
function evaluateAbilityMoveBlock(
  state: BattleState,
  attackerId: number,
  targetId: number,
  moveId: string,
  deps: StatusBlockDeps,
  moveSplit: 'STATUS' | 'PHYSICAL' | 'SPECIAL',
  precomputed?: { resolvedType: string; moveView: TurnOrderMoveView },
): AbilityMoveBlock {
  const none: AbilityMoveBlock = { blocked: false, dazzling: false }
  const attackerBattler = state.battlers[attackerId]
  if (!attackerBattler) return none

  const moveData = deps.dataContext.move(moveId)
  if (!moveData) return none

  const cTarget = moveData.target === 'USER' || moveData.target === 'ALL_BATTLERS' ? attackerId : targetId
  const targetBattler = state.battlers[cTarget]
  if (!targetBattler) return none

  // Cmd_attackcanceler's GET_MOVE_TYPE (:1048) already resolved the type for this action. Reusing
  // the view's answer (bare-typed) avoids a second resolver call and, in a double with an absent
  // partner, a resolver call that cannot build the missing battler.
  const resolvedType = precomputed
    ? precomputed.resolvedType.replace(/^TYPE_/, '')
    : ((deps.damage?.moveType ? deps.damage.moveType(state, attackerId, cTarget, moveId).moveType : null) ??
      moveData.type ??
      'NORMAL')

  const attackerUnsuppressedSlots = getUnsuppressedSlots(state, attackerBattler, attackerId, deps.dataContext)
  const attackerHasMoldBreaker =
    Boolean(moveData.flags?.ignoresAbility) ||
    computeAttackerHasMoldBreaker(attackerUnsuppressedSlots, moveId, moveSplit, resolvedType) ||
    attackerHasMoldBreakerActive(attackerBattler, deps)

  // Attacker-held Radiance (abilities.cc:5545-5551): APPLY_ON_ANY, blocks DARK status moves
  // on any target including the user's own (e.g. Hone Claws). Attacker cannot mold-break itself.
  if (resolvedType === 'DARK' && battlerHasAbility(attackerUnsuppressedSlots, 'ABILITY_RADIANCE', () => false)) {
    return { blocked: true, dazzling: false }
  }

  const skipImmunityScan = cTarget === attackerId || moveData.target === 'USER_OR_ALLY'

  if (skipImmunityScan) {
    if (resolvedType === 'DARK' && !attackerHasMoldBreaker) {
      // TestImmunityAbilities (battle_util.c:8953-8968): Radiance has APPLY_ON_ANY, tested across all live battlers.
      for (let id = 0; id < state.battlersCount; id++) {
        if (id === attackerId || !isBattlerAlive(state, id)) continue
        const battler = state.battlers[id]
        if (!battler) continue
        const unsuppressedSlots = getUnsuppressedSlots(state, battler, attackerId, deps.dataContext)
        if (battlerHasAbility(unsuppressedSlots, 'ABILITY_RADIANCE', () => false)) {
          return { blocked: true, dazzling: false }
        }
      }
    }
  } else {
    const targetUnsuppressedSlots = getUnsuppressedSlots(state, targetBattler, attackerId, deps.dataContext)
    let movePriority = 0
    if (!state.processingExtraAttacks) {
      // GetMovePriority lives inside Queenly Majesty's onImmune (abilities.cc:2981-2991), so it
      // reads the same resolved type and the action's own priority fields.
      const moveView = precomputed ? { ...precomputed.moveView, resolvedType } : buildMoveView(moveId, deps, state, attackerId)
      movePriority = getMovePriority(state, attackerId, moveView, cTarget)
    }

    const weather = isBattlerWeatherAffected(state, cTarget, state.field.weather, deps)
      ? weatherFromBitfield(state.field.weather).weather
      : 'NONE'

    const immunityInputs = {
      moveType: resolvedType,
      declaredMoveType: moveData.type ?? 'NORMAL',
      moveFlags: moveData.flags ?? {},
      moveSplit,
      weather,
      // Queenly Majesty's side test (abilities.cc:2985-2986): the battler being
      // hit (cTarget) and the move's user on the same side means no block.
      attackerOnTargetSide: (attackerId & 1) === (cTarget & 1),
    }
    // TestImmunityAbilities also scans the other battlers on the field
    // (battle_util.c:8953-8964). The target's partner and every living battler on
    // the target's opposite side except the attacker: with an ordinary target
    // that is the attacker's partner, and when the target IS the attacker's
    // partner it is both foes.
    const immunityOthers = {
      targetAlly: getLivingPartnerSlots(state, cTarget, attackerId, attackerId, deps.dataContext),
      targetFoes: getTargetFoeSlots(state, cTarget, attackerId, deps.dataContext),
    }

    if (computeIsImmune(targetUnsuppressedSlots, attackerUnsuppressedSlots, { ...immunityInputs, movePriority }, attackerHasMoldBreaker, immunityOthers)) {
      // The Dazzling check: the SAME immunity scan with priority 0 does not block (abilities.cc:2981-2991).
      // Prankster is a separate path below and never reaches this branch.
      const blockedWithoutPriority =
        movePriority > 0
          ? computeIsImmune(
              targetUnsuppressedSlots,
              attackerUnsuppressedSlots,
              { ...immunityInputs, movePriority: 0 },
              attackerHasMoldBreaker,
              immunityOthers,
            )
          : true
      return { blocked: true, dazzling: movePriority > 0 && !blockedWithoutPriority }
    }
  }

  // Prankster check with Magic Bounce exception (battle_util.c:8970-8975):
  // !(FLAG_MAGIC_COAT_AFFECTED && !gRoundStructs[attacker].usesBouncedMove && BATTLER_HAS_ABILITY(battler, ABILITY_MAGIC_BOUNCE))
  const targetHasMagicBounce = battlerHasSimAbility(
    state,
    targetBattler,
    'ABILITY_MAGIC_BOUNCE',
    true,
    attackerId,
    attackerHasMoldBreaker,
    deps.dataContext,
  )
  const isMagicBounceExempt =
    Boolean(moveData.flags?.magicCoatAffected) &&
    !attackerBattler.round.usesBouncedMove &&
    targetHasMagicBounce

  if (!isMagicBounceExempt && blocksPrankster(state, moveId, attackerId, cTarget, true, deps)) {
    return { blocked: true, dazzling: false }
  }

  return none
}

/**
 * TestImmunityAbilities (src/battle_util.c:8953-8977) and Cmd_attackcanceler (:1093-1097).
 * Evaluates ability immunity and Prankster block for status moves.
 */
export function blocksStatusMove(
  state: BattleState,
  attackerId: number,
  targetId: number,
  moveId: string,
  deps: StatusBlockDeps,
): boolean {
  const moveData = deps.dataContext.move(moveId)
  if (moveData?.split !== 'STATUS') return false
  return evaluateAbilityMoveBlock(state, attackerId, targetId, moveId, deps, 'STATUS').blocked
}

/**
 * TestAbsorbingAbilities (src/battle_util.c:8935-8942) / Cmd_accuracycheck (:1445-1447).
 * Returns the ability id that absorbs this status move, or null.
 */
export function getStatusMoveAbsorbingAbility(
  state: BattleState,
  attackerId: number,
  targetId: number,
  moveId: string,
  deps: StatusBlockDeps,
  moveTypeOverride?: string,
): string | null {
  const attackerBattler = state.battlers[attackerId]
  const targetBattler = state.battlers[targetId]
  if (!attackerBattler || !targetBattler) return null

  const moveData = deps.dataContext.move(moveId)
  if (!moveData) return null

  const resolvedMoveType =
    moveTypeOverride ??
    (deps.damage?.moveType ? deps.damage.moveType(state, attackerId, targetId, moveId).moveType : null) ??
    moveData.type ??
    'NORMAL'

  const attackerUnsuppressedSlots = getUnsuppressedSlots(state, attackerBattler, attackerId, deps.dataContext)
  const attackerHasMoldBreaker =
    Boolean(moveData.flags?.ignoresAbility) ||
    computeAttackerHasMoldBreaker(attackerUnsuppressedSlots, moveId, moveData.split ?? 'STATUS', resolvedMoveType) ||
    attackerHasMoldBreakerActive(attackerBattler, deps)

  const targetUnsuppressedSlots = getUnsuppressedSlots(state, targetBattler, attackerId, deps.dataContext)

  return computeAbsorbingAbility(
    targetUnsuppressedSlots,
    { moveType: resolvedMoveType, moveFlags: moveData.flags ?? {} },
    targetId !== attackerId && attackerHasMoldBreaker,
  )
}

/**
 * Port of IsBattlerProtected, src/battle_util.c:6571-6645.
 */
export function isBattlerProtected(
  state: BattleState,
  attackerId: number,
  targetId: number,
  moveId: string,
  targetHasActedThisTurn: boolean,
  deps: TurnLoopDeps,
  unmodelled: string[],
): ProtectType {
  const targetBattler = state.battlers[targetId]
  const attackerBattler = state.battlers[attackerId]
  if (!targetBattler || !attackerBattler) return ProtectType.PROTECT_NONE

  const moveData = deps.dataContext.move(moveId)
  const isStatus = moveData?.split === 'STATUS'
  const moveType = moveData?.type ?? null

  // :6578 -- if (IS_MOVE_STATUS(move) && !(gBattleMoves[move].flags & FLAG_PROTECT_AFFECTED)) return PROTECT_NONE;
  const protectAffected = isProtectAffected(moveData)
  if (isStatus && !protectAffected) {
    return ProtectType.PROTECT_NONE
  }

  // :6580-6588 -- switch (gRoundStructs[battlerId].protectMove) for Merculight and Detect
  switch (targetBattler.round.protectMove) {
    case 'MOVE_MERCULIGHT': {
      // IsBattlerProtected (battle_util.c:6579-6588) only calls GetTotalAccuracy;
      // Cmd_accuracycheck's Anticipation branch is in a different function and
      // never runs for this protect check.
      const { inputs, gaps } = buildAccuracyInputs(state, attackerId, targetId, moveId, targetHasActedThisTurn, deps)
      unmodelled.push(...gapsToUnmodelled(gaps))
      const accResult = getTotalAccuracy(inputs)
      unmodelled.push(...gapsToUnmodelled(accResult.gaps))
      if (accResult.accuracy < 101 && !isStatus) {
        return ProtectType.PROTECT_BLOCK_ALWAYS_TOUCH
      }
      break
    }
    case 'MOVE_DETECT': {
      // IsBattlerProtected (battle_util.c:6579-6588) only calls GetTotalAccuracy;
      // Cmd_accuracycheck's Anticipation branch is in a different function and
      // never runs for this protect check.
      const { inputs, gaps } = buildAccuracyInputs(state, attackerId, targetId, moveId, targetHasActedThisTurn, deps)
      unmodelled.push(...gapsToUnmodelled(gaps))
      const accResult = getTotalAccuracy(inputs)
      unmodelled.push(...gapsToUnmodelled(accResult.gaps))
      if (accResult.accuracy < 101) {
        return ProtectType.PROTECT_BLOCK
      }
      break
    }
  }

  // :6590-6603 -- evadesProtect logic
  let evadesProtect = false
  const isContact = moveData?.flags?.contact === true

  // battle_util.c:6574 GET_MOVE_TYPE(move, moveType) reads the ATTACKER's resolved
  // type (GetMoveTypeInternal / gBattleStruct->dynamicMoveType), which the Pinnacle
  // Blade branch below passes to IsKeenEdge (:6597). For a `type2` move that
  // dynamicMoveType already holds Cmd_attackcanceler's type2 pick (:1048-1056,
  // battle_util.c:7775-7785), so the resolver's typeEffectiveness answer -- the same
  // one Camouflage reads -- wins over the plain GetMoveTypeInternal answer below.
  const attackerHasPinnacleBlade = battlerHasSimAbility(
    state,
    attackerBattler,
    'ABILITY_PINNACLE_BLADE',
    false,
    attackerId,
    false,
    deps.dataContext,
  )

  // Resolved lazily, only on the Pinnacle Blade branch (below): a resolver that
  // cannot name the type leaves the onMoveType fallback to run inside the predicate.
  // The type2 pick comes first; for any other move both calls agree
  // (typeEffectiveness' effectiveMoveType for a non-type2 move is exactly
  // resolveMoveType's answer), but there is nothing to gain from the heavier call then.
  const attackerResolvedMoveType = (): string | null => {
    if (moveData?.type2 && deps.damage.typeEffectiveness) {
      const pick = deps.damage.typeEffectiveness(state, attackerId, targetId, moveId)
      if (pick.effectiveMoveType) return pick.effectiveMoveType.replace(/^TYPE_/, '')
    }
    if (deps.damage.moveType) return deps.damage.moveType(state, attackerId, targetId, moveId).moveType
    return moveData?.type
      ? resolveEffectiveMoveType(attackerBattler.mon.abilities, moveId, moveData.type, moveData.flags ?? {}).moveType
      : null
  }

  if (
    (battlerHasSimAbility(state, attackerBattler, 'ABILITY_UNSEEN_FIST', false, attackerId, false, deps.dataContext) ||
      battlerHasSimAbility(state, attackerBattler, 'ABILITY_FINAL_BLOW', false, attackerId, false, deps.dataContext)) &&
    isContact
  ) {
    evadesProtect = true
  } else if (
    battlerHasSimAbility(state, attackerBattler, 'ABILITY_DEMOLITIONIST', false, attackerId, false, deps.dataContext) &&
    attackerBattler.volatiles.readiedAction
  ) {
    evadesProtect = true
  } else if (
    attackerHasPinnacleBlade &&
    // battle_util.c:6597: IsKeenEdge(battlerId, move, moveType). The first argument is this
    // function's own `battlerId` parameter (:6571) -- the PROTECTING battler -- not
    // gBattlerAttacker, so DoesMoveMatchFlag scans the TARGET's ability slots. That is a C
    // quirk (see REPORT.md); the sim passes targetId for the same reason. The MOVE TYPE,
    // however, is the attacker's (:6574): passing attackerResolvedMoveType() stops the
    // target's "-ate" abilities from deciding it (isKeenEdgeMove's own fallback reads
    // whoever it is given, which here is the target).
    isKeenEdgeMove(
      state,
      targetId,
      moveId,
      { dataContext: deps.dataContext, grounding: deps.grounding },
      unmodelled,
      attackerResolvedMoveType(),
    )
  ) {
    evadesProtect = true
  } else if (!protectAffected) {
    evadesProtect = true
  } else if (moveData?.effect === 'EFFECT_FEINT' || moveData?.effect === 'EFFECT_HYPERSPACE_FURY') {
    evadesProtect = true
  }

  // :6604-6636
  if (!evadesProtect) {
    const protectMove = targetBattler.round.protectMove
    if (protectMove) {
      switch (protectMove) {
        case 'MOVE_NONE':
          break

        case 'MOVE_OBSTRUCT':
        case 'MOVE_SILK_TRAP':
        case 'MOVE_BURNING_BULWARK':
        case 'MOVE_KINGS_SHIELD':
        case 'MOVE_IRON_DEFENSE':
          if (!isStatus) return ProtectType.PROTECT_BLOCK
          break

        case 'MOVE_TANGLING_HUSK':
          if (moveType !== 'FIRE') return ProtectType.PROTECT_BLOCK
          break

        case 'MOVE_CAMOUFLAGE':
          return ProtectType.PROTECT_BLOCK_ALWAYS_TOUCH

        case 'MOVE_ICE_BURN':
        case 'MOVE_FREEZE_SHOCK':
          break

        default:
          return ProtectType.PROTECT_BLOCK
      }
    }

    const side = targetId & 1
    const sideStatuses = state.sides[side]?.statuses ?? 0
    if (
      (sideStatuses & SIDE_STATUS_WIDE_GUARD) &&
      (moveData?.target === 'BOTH' || moveData?.target === 'FOES_AND_ALLY')
    ) {
      return ProtectType.PROTECT_BLOCK
    } else if ((sideStatuses & SIDE_STATUS_CRAFTY_SHIELD) && isStatus) {
      return ProtectType.PROTECT_BLOCK
    } else if ((sideStatuses & SIDE_STATUS_MAT_BLOCK) && !isStatus) {
      return ProtectType.PROTECT_BLOCK
    }
  }

  // :6638-6642
  const protectMove = targetBattler.round.protectMove
  if (protectMove === 'MOVE_ICE_BURN' || protectMove === 'MOVE_FREEZE_SHOCK') {
    return ProtectType.PROTECT_TOUCH_BUT_DAMAGED
  }

  return ProtectType.PROTECT_NONE
}

/**
 * MOVEEND_PROTECT_LIKE_EFFECT, src/battle_script_commands.c:4343-4433. Every
 * shield but Camouflage sets gBattleScripting.moveEffect and calls
 * BattleScript_KingsShieldEffect (data/battle_scripts_1.s:10550-10557), which
 * swaps attacker and target around `seteffectsecondary` -- SetMoveEffect(FALSE,
 * FALSE) with the protector as gBattlerAttacker, the contact attacker as
 * gEffectBattler, and gCurrentMove still the contact attacker's move. The
 * script's HITMARKER_IGNORE_SUBSTITUTE is never read by DoesSubstituteBlockMove
 * (:12252-12260), so a Substitute still blocks the effect.
 *
 * MOVE_IRON_DEFENSE (Angel's Wrath) is NOT in this map: its response is a stat
 * drop, not a single MOVE_EFFECT_* value, and it has its own case in
 * handleProtectLikeMoveEnd (:4353-4374). It is reachable because the ability
 * itself writes gRoundStructs[battler].protectMove = MOVE_IRON_DEFENSE
 * (abilities.cc:5635-5641); the ordinary EFFECT_DEFENSE_UP_2 move script is not
 * what sets it. Mirror Armor's STAT_BUFF_ALLOW_PTR (:2774) is not applied, as in
 * applySecondaryMoveEffects.
 */
export const PROTECT_LIKE_MOVE_EFFECTS: Record<string, number> = {
  MOVE_BANEFUL_BUNKER: MOVE_EFFECT_POISON,
  MOVE_SILK_TRAP: MOVE_EFFECT_SPD_MINUS_1,
  MOVE_TANGLING_HUSK: MOVE_EFFECT_SPD_MINUS_1,
  MOVE_BURNING_BULWARK: MOVE_EFFECT_BURN,
  MOVE_ICE_BURN: MOVE_EFFECT_BURN,
  MOVE_SPIKY_SHIELD: MOVE_EFFECT_BLEED,
  MOVE_MERCULIGHT: MOVE_EFFECT_PARALYSIS,
  MOVE_FREEZE_SHOCK: MOVE_EFFECT_PARALYSIS,
  MOVE_OBSTRUCT: MOVE_EFFECT_DEF_MINUS_1,
  MOVE_MIND_READER: MOVE_EFFECT_SP_DEF_MINUS_1,
  MOVE_KINGS_SHIELD: MOVE_EFFECT_ATK_MINUS_1,
}

export function handleProtectLikeMoveEnd(
  state: BattleState,
  attackerId: number,
  targetId: number,
  currentMoveId: string,
  deps: TurnLoopDeps,
  unmodelled: string[],
): { statChanges: StatChangeOutcome[] | null; statusApplied: StatusAppliedOutcome | null } {
  const none = { statChanges: null, statusApplied: null }
  const attacker = state.battlers[attackerId]
  const target = state.battlers[targetId]
  if (!attacker?.round.touchedProtectLike || !target) return none
  attacker.round.touchedProtectLike = false
  const protectMove = target.round.protectMove
  if (!protectMove) return none

  // battle_script_commands.c:4415-4427 (MOVEEND_PROTECT_LIKE_EFFECT's MOVE_CAMOUFLAGE case).
  if (protectMove === 'MOVE_CAMOUFLAGE') {
    const moveData = deps.dataContext.move(currentMoveId)
    if (!moveData?.type) return none
    // GET_MOVE_TYPE(gCurrentMove, moveType) (include/battle.h:735-741) reads the
    // RESOLVED type gBattleStruct->dynamicMoveType holds. SetTypeBeforeUsingMove
    // (battle_main.c:5231-5253) writes it from GetMoveTypeInternal's full switch
    // (battle_main.c:5093-5204) -- Weather Ball, Hidden Power, Judgment/Plate,
    // Natural Gift, Fling gem, Revelation Dance/Spit Up, Synchronoise/Ivy Cudgel,
    // Terrain Pulse, Ion Deluge/Electrify/Plasma Fists and the onMoveType ("-ate")
    // abilities, in that order. After that, and BEFORE the protect check,
    // Cmd_attackcanceler (:1048-1056) runs CalculateMoveDamageAndEffectiveness for a
    // move with a `type2` and no dynamicMoveType, and stores the type2 pick into
    // dynamicMoveType when its damage is strictly higher (battle_util.c:7775-7785).
    // Camouflage therefore stacks the type2 pick for such a move, not the declared or
    // -ate type. calculateMoveDamage's `effectiveMoveType` is exactly that pick; the
    // resolver's `moveType` method is the GetMoveTypeInternal answer.
    let moveType: string
    const type2 = moveData.type2 ?? null
    const type2Pick =
      type2 && deps.damage.typeEffectiveness ? deps.damage.typeEffectiveness(state, attackerId, targetId, currentMoveId) : null
    if (type2Pick) unmodelled.push(...type2Pick.unmodelled)
    if (type2Pick?.effectiveMoveType) {
      moveType = type2Pick.effectiveMoveType.replace(/^TYPE_/, '')
    } else if (deps.damage.moveType) {
      const resolved = deps.damage.moveType(state, attackerId, targetId, currentMoveId)
      unmodelled.push(...resolved.unmodelled)
      // The move's data existed for the type check above; a resolver that
      // nonetheless cannot name the type leaves the type3 untouched, same as the C's
      // GET_MOVE_TYPE falling back to gBattleMoves[gCurrentMove].type (which is what
      // moveData.type is) -- resolved.moveType is only null when the resolver has no
      // move data at all.
      if (resolved.moveType === null) return none
      moveType = resolved.moveType.replace(/^TYPE_/, '')
    } else {
      // Narrow fallback for a resolver with no type engine behind it (test doubles and
      // stubs): the onMoveType (-ate) branch plus Weather Ball, which is everything a
      // stub resolver can be expected to answer. A real resolver (createBridgeDamageResolver)
      // always supplies moveType, so this branch is never taken in the simulator proper.
      const dynamicWeatherBall =
        moveData.effect === 'EFFECT_WEATHER_BALL'
          ? weatherBallType(
              weatherFromBitfield(state.field.weather).weather,
              battlerHasSimAbility(state, attacker, 'ABILITY_AURORA_BOREALIS', false, attackerId, false, deps.dataContext),
              CHLOROPLAST_ABILITIES.some((ab) => battlerHasSimAbility(state, attacker, ab, false, attackerId, false, deps.dataContext)),
            )
          : null
      moveType = (
        dynamicWeatherBall ??
        resolveEffectiveMoveType(attacker.mon.abilities, currentMoveId, moveData.type, moveData.flags ?? {}).moveType
      ).replace(/^TYPE_/, '')
      unmodelled.push(
        "Camouflage applies GET_MOVE_TYPE's onMoveType (-ate) resolution only; the item/effect/field dynamic-type branches (Judgment/Plate, Natural Gift, Hidden Power, Fling gem, Revelation Dance/Spit Up/Synchronoise/Ivy Cudgel, Terrain Pulse, Ion Deluge/Electrify/Plasma Fists) are not applied",
      )
    }
    if (target.mon.types.includes(moveType)) return none
    target.mon.types[2] = moveType
    return none
  }

  const protectorId = targetId
  const statusDeps: StatusDeps = { dataContext: deps.dataContext, grounding: deps.grounding }

  // battle_script_commands.c:4353-4374 (MOVEEND_PROTECT_LIKE_EFFECT's MOVE_IRON_DEFENSE
  // case, Angel's Wrath). The C swaps attacker and target (:4355-4358), so
  // gBattleMons[gBattlerTarget] is the CONTACT ATTACKER and the stat drop lands on it.
  // `statStages[j] > 0` is "not at the minimum" (MIN_STAT_STAGE is stored as 0, so a
  // neutral stage 6 is lowered too). `change = change || ChangeStatBuffs(...)` short-
  // circuits: only the FIRST stat that actually changes is dropped, in the
  // STAT_ATK..STAT_SPDEF order of `j = 1; j < NUM_STATS` (:4359-4361). A blocked drop
  // (Clear Body, Mist, ...) returns 0 and the loop tries the next stat.
  if (protectMove === 'MOVE_IRON_DEFENSE') {
    const changes: StatChangeOutcome[] = []
    for (let stat = STAT_ATK; stat < NUM_STATS; stat++) {
      if (attacker.mon.statStages[stat] === 0) continue
      // ChangeStatBuffs(gBattlerTarget, -1, j, STAT_BUFF_DONT_SET_BUFFERS, NULL) (:4361).
      // Without MOVE_EFFECT_AFFECTS_USER, changeStatBuffsImplicit lowers its SECOND battler
      // argument -- after the swap that is the contact attacker; the first is gBattlerAttacker
      // (the protector). Same call shape as the Kings-Shield drops at the end of this function.
      const res = changeStatBuffsImplicit(
        state,
        protectorId,
        attackerId,
        -1,
        stat,
        STAT_BUFF_DONT_SET_BUFFERS,
        false,
        statusDeps,
        unmodelled,
        currentMoveId,
      )
      if (res.delta !== 0) {
        changes.push({ battlerId: attackerId, stat, change: res.delta })
        break
      }
    }
    return changes.length > 0 ? { statChanges: changes, statusApplied: null } : none
  }

  const moveEffect = PROTECT_LIKE_MOVE_EFFECTS[protectMove]
  if (moveEffect === undefined) return none

  if (moveEffect <= PRIMARY_STATUS_MOVE_EFFECT) {
    const res = applyPrimaryStatusEffect(state, protectorId, attackerId, moveEffect, currentMoveId, statusDeps, unmodelled, false, false)
    return {
      statChanges: null,
      statusApplied: res.applied && res.status ? { battlerId: attackerId, status: res.status } : null,
    }
  }

  // SetMoveEffect's preamble (:2348-2388) for the stat drops; Safeguard
  // (:2352) only covers effects <= MOVE_EFFECT_CONFUSION, so it never applies.
  if (isPreventableSecondaryEffect(moveEffect)) {
    const protector = state.battlers[protectorId]
    const protectorHasMoldBreaker = protector ? attackerHasMoldBreakerActive(protector, statusDeps) : false
    const hasShieldDust = battlerHasSimAbility(
      state,
      attacker,
      'ABILITY_SHIELD_DUST',
      true,
      protectorId,
      protectorHasMoldBreaker,
      deps.dataContext,
    )
    if (hasShieldDust || deps.grounding.holdEffectOf(attackerId) === 'HOLD_EFFECT_COVERT_CLOAK') return none
  }
  if (testSheerForceFlag(state, protectorId, currentMoveId, statusDeps)) return none
  if (attacker.mon.hp === 0) return none
  if (doesSubstituteBlockMove(state, protectorId, attackerId, currentMoveId, statusDeps, unmodelled)) return none

  // :2765-2781
  const statId = moveEffect - MOVE_EFFECT_ATK_MINUS_1 + 1
  const res = changeStatBuffsImplicit(
    state,
    protectorId,
    attackerId,
    -1,
    statId,
    STAT_BUFF_UPDATE_MOVE_EFFECT,
    true,
    statusDeps,
    unmodelled,
    currentMoveId,
  )
  const changes: StatChangeOutcome[] = []
  if (res.delta !== 0) {
    changes.push({ battlerId: attackerId, stat: statId, change: res.delta })
  }
  if (res.multistringChooser === B_MSG_DEFENDER_STAT_FELL && (protectorId & 1) !== (attackerId & 1)) {
    dispatchOnStatLowered(state, attackerId, protectorId, statusDeps, unmodelled, changes)
  }
  return changes.length > 0 ? { statChanges: changes, statusApplied: null } : none
}

/**
 * Cmd_ppreduce, battle_script_commands.c:1460-1506. Runs for every USE_MOVE
 * action that reaches this point (a living attacker with a living target),
 * UNCONDITIONALLY of the accuracy result -- see this module's header.
 *
 * Ported: the base-1 deduction, Pressure's extra PP, the PP floor,
 * notFirstStrike, and sameMoveTurns (state.ts's own field doc explains why
 * the latter is always reset to 0 in this batch, never incremented).
 *
 * Not reachable: the HITMARKER_NO_PPDEDUCT / HITMARKER_NO_ATTACKSTRING early
 * returns (:1467-1472). gHitMarker is not modelled and nothing in this loop
 * would set either bit, so both guards are always false.
 *
 * Gapped: Stockpile's Spit Up/Swallow PP-refund branch (:1476-1483 --
 * TryUseStockpile has no port anywhere in this codebase; this falls through
 * to the ordinary deduction, the correct answer whenever Stockpile was never
 * used) and the transformed/mimicked-move branch (:1500-1504, a pure
 * UI/link-battle controller sync call with no gameplay effect for a headless
 * sim to model -- not a gap, since there is nothing for it to be wrong
 * about).
 */
export function deductPp(
  state: BattleState,
  attackerId: number,
  moveId: string,
  moveEffect: string | null,
  unmodelled: string[],
  /** What TryUseStockpile's ChangeStatBuffs needs; without it a Spit Up / Swallow user with Stockpile charges is gapped. */
  deps?: { dataContext: SimDataContext; grounding?: GroundingContext },
): void {
  const attacker = state.battlers[attackerId]
  if (!attacker) return
  const slot = attacker.mon.moves.findIndex((id) => id === moveId)
  if (slot === -1) return

  let ppToDeduct = 1
  // Pressure, :1474: `!BATTLER_HAS_ABILITY(gBattlerAttacker, ABILITY_PRESSURE)
  // && IsAbilityOnOpposingSide(gBattlerAttacker, ABILITY_PRESSURE)`.
  // BATTLER_HAS_ABILITY uses checkMoldBreaker=TRUE (include/battle_util.h:73),
  // but a battler cannot Mold-Break itself, so only Neutralizing Gas / Gastro
  // Acid matter for the attacker's own check. The opposing check goes through
  // BATTLER_HAS_ABILITY_AND_ALIVE(..., TRUE) (:4793/4795) -> IsSuppressed
  // (battle_util.c:9255-9260). Pressure has no `.breakable` (abilities.cc:1090-
  // 1106), so Mold Breaker does not bypass it; what DOES bypass it is
  // Neutralizing Gas / Gastro Acid unless the holder has an ability shield.
  // With no `deps` (a direct caller that supplies none; every turn-loop call
  // goes through performPpDeduct below, which always passes them) there is no
  // dataContext to read the item/suppression state from, so the raw lookup is
  // kept for that case (REPORT.md).
  const moldBreaker = deps ? attackerHasMoldBreakerActive(attacker, deps) : false
  const attackerHasPressure = deps
    ? battlerHasSimAbility(state, attacker, 'ABILITY_PRESSURE', true, attackerId, false, deps.dataContext)
    : battlerHasAbility(attacker.mon.abilities, 'ABILITY_PRESSURE', () => false)
  const opposingHasPressure = isAbilityAliveOnOpposingSide(state, attackerId, 'ABILITY_PRESSURE', deps?.dataContext, moldBreaker)
  if (!attackerHasPressure && opposingHasPressure) {
    ppToDeduct++
  }

  if (moveEffect === 'EFFECT_SPIT_UP' || moveEffect === 'EFFECT_SWALLOW') {
    // :1476-1483. Each Stockpile charge is spent INSTEAD of a PP (TryUseStockpile, :9521-9535: one charge, and one stage back off
    // Defense / Sp. Def for each stage that Stockpile raised); the PP is only touched once the charges run out.
    const volatiles = attacker.volatiles
    while (ppToDeduct) {
      if (!volatiles.stockpileCounter) break
      if (!deps) {
        unmodelled.push('Spit Up/Swallow PP refund via TryUseStockpile (battle_script_commands.c:1476-1483): no stat deps supplied, so the Stockpile charges were not spent')
        break
      }
      volatiles.stockpileCounter--
      if (volatiles.stockpileDef) {
        volatiles.stockpileDef--
        changeStatBuffs(state, attackerId, attackerId, attackerId, -1, STAT_DEF, MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_DONT_SET_BUFFERS, false, deps, unmodelled, moveId)
      }
      if (volatiles.stockpileSpDef) {
        volatiles.stockpileSpDef--
        changeStatBuffs(state, attackerId, attackerId, attackerId, -1, STAT_SPDEF, MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_DONT_SET_BUFFERS, false, deps, unmodelled, moveId)
      }
      ppToDeduct--
    }
    if (!ppToDeduct) return
  }

  // :1485. Reads the PP slot BEFORE deduction; a slot already at 0 deducts
  // nothing and sets neither notFirstStrike nor sameMoveTurns.
  if (attacker.mon.pp[slot] > 0) {
    attacker.round.notFirstStrike = true
    // gBattleStruct->sameMoveTurns[attacker], :1486-1493 -- the increment
    // branch needs `parentalBondOn > 0 && parentalBondOn != parentalBondInitialCount`,
    // i.e. a later hit of a Parental Bond sequence (Parental Bond is now set up
    // by attackCanceller.ts). Cmd_ppreduce still returns before that branch on
    // every such hit: MOVEEND_MULTIHIT_MOVE sets HITMARKER_NO_ATTACKSTRING for
    // the restarted hits (battle_script_commands.c:4903), and :1472 returns for it.
    // The first hit has parentalBondOn == parentalBondInitialCount, so the reset
    // branch runs. This loop only calls deductPp once per action, before the hit
    // loop, so the reset-to-0 branch is the correct one here.
    attacker.sameMoveTurns = 0
    attacker.mon.pp[slot] = Math.max(0, attacker.mon.pp[slot] - ppToDeduct)
  }
}

/** Removes HP from one battler, floors at 0, and records a faint. Shared by the
 * target and attacker halves so they cannot drift apart.
 *
 * Also syncs the battler's party slot (outcome.ts's `syncPartyHp`) and
 * recomputes `state.battleOutcome` (outcome.ts's `computeBattleOutcome`) --
 * this is this batch's own "after each action's faints" call site (see this
 * module's header and outcome.ts's own header on why party HP, not battler
 * HP, is what checkteamslost actually sums). Recomputing unconditionally
 * (not just when `fainted` grew) matches Cmd_checkteamslost's own
 * unconditional call: a damage application that does NOT faint anyone cannot
 * change the outcome, but computing it fresh every time is cheaper than a
 * second conditional and cannot disagree with one. */
export function applyDamage(
  state: BattleState,
  battlerId: number,
  damage: number | null,
  fainted: number[],
  /** What Cmd_tryfaintmon's onRevive scan needs (src/battle_script_commands.c:3184-3197):
   * IsBattlerWeatherAffected's WEATHER_HAS_EFFECT (grounding) and IsSuppressed's item
   * lookup (dataContext). Optional so callers that cannot reach one -- every pre-existing
   * direct test call -- keep compiling; without it the onRevive latch is skipped. */
  deps?: { dataContext: SimDataContext; grounding?: GroundingContext },
  sourceBattlerId?: number,
  skipDmgTrack?: boolean,
  deferFaintClear?: boolean,
  /** The caller's unmodelled-notes channel. tryEndNeutralizingGas re-fires the surviving
   * battlers' switch-in abilities, and every note they raise (and the "no grounding"
   * note) needs to reach the same list the caller reports. Defaulted so the direct test
   * callers that have no list keep compiling. */
  unmodelled: string[] = [],
): void {
  if (damage === null) return
  const battler = state.battlers[battlerId]
  if (!battler || battler.mon.hp === 0) return

  // Cmd_datahpupdate, src/battle_script_commands.c:1914-1923:
  // Unless HITMARKER_SKIP_DMG_TRACK is set, accumulates gTakenDmg and tracks source battler.
  if (damage > 0 && !skipDmgTrack) {
    battler.takenDmg += damage
    // battle_script_commands.c:1921-1923 sets gTakenDmgByBattler to gBattlerAttacker
    // (BS_TARGET) or gBattlerTarget (BS_ATTACKER). The sim does not track gBattlerTarget,
    // so a caller with no sourceBattlerId falls back to the opposing-left default.
    battler.takenDmgBy = sourceBattlerId !== undefined ? sourceBattlerId : (battlerId & 1) ^ 1
  }

  // HP floors at 0; the C never stores a negative hp.
  battler.mon.hp = Math.max(0, battler.mon.hp - damage)
  if (battler.mon.hp === 0) {
    fainted.push(battlerId)
    // Cmd_tryfaintmon runs its onRevive scan (:3184-3197), then `gFaintedMonCount++`
    // (:3233), before the faint script does anything. Keep that order here.
    // gFaintedMonCount[side], battle.h:1002 -- the count Soul Harvest and
    // Supreme Overlord read.
    state.sides[battlerId & 1].faintedCount++
    // Cmd_tryfaintmon (src/battle_script_commands.c:3238, 3242): retaliateTimer set to 2 on faint
    state.sides[battlerId & 1].timers.retaliateTimer = 2
    if (deps) latchRecurringNightmareOnFaint(state, battlerId, deps)
    // Then the faint script: tryendneutralizinggas (BattleScript_FaintAttacker/FaintTarget,
    // data/battle_scripts_1.s:6890,6909) runs just before cleareffectsonfaint (:6891,6910).
    // The C runs this whole script AFTER the move's secondary effect (seteffectwithchance,
    // :2880-2882) and after Cmd_tryfaintmon's Destiny Bond / Grudge handling (:3184-3263).
    // A deferred-faint caller (deferFaintClear) still has secondary-effect work to do, so
    // it ends Neutralizing Gas itself at its own faint-processing point; ending it here
    // would let the holder's death un-suppress abilities before that work runs.
    if (!deferFaintClear && deps?.dataContext) {
      tryEndNeutralizingGas(state, battlerId, { dataContext: deps.dataContext, grounding: deps.grounding }, unmodelled)
    }
    // FaintClearSetData, battle_main.c:2948-3018:
    // reached from cleareffectsonfaint in BattleScript_FaintAttacker/FaintTarget.
    // Callers that still read target status2/statuses3/statStages (Destiny Bond,
    // Grudge, Spectral Thief) before the faint script runs pass deferFaintClear.
    if (!deferFaintClear) {
      clearFaintedBattlerCrossLinks(state, battlerId, deps?.dataContext)
      if (deps?.dataContext) {
        undoFormChange(state, battlerId & 1, battler.partyIndex, false, deps.dataContext)
        if ((battlerId & 1) === B_SIDE_PLAYER) {
          undoMegaEvolution(state, B_SIDE_PLAYER, battler.partyIndex, deps.dataContext)
        }
      }
    }
  }
  syncPartyHp(state, battlerId)
  state.battleOutcome = computeBattleOutcome(state)
}

/** The onRevive scan at the top of Cmd_tryfaintmon (src/battle_script_commands.c:3184-3197):
 *
 *   if (!IsBattlerAlive(gActiveBattler))
 *     ON_ABILITY(gActiveBattler, FALSE,
 *       gAbilities[ability].onRevive && !GetSingleUseAbilityCountByIndex(gActiveBattler, idx),
 *       reviveMsg = gAbilities[ability].onRevive(gActiveBattler);
 *       if (reviveMsg) { reviveAbility = ability; SetSingleUseAbilityCountByIndex(gActiveBattler, idx, 1); break; })
 *
 * ON_ABILITY scans slots reverse (3 -> 0), tests the condition, then IsSuppressed
 * (include/battle_util.h:269-275). Its `idx` is the raw slot index, so the counter is read and
 * written BY INDEX -- GetSingleUseAbilityCountByIndex/SetSingleUseAbilityCountByIndex
 * (src/battle_util.c:3943-3961) touch gBattleStruct->singleuseability[partyIndex][idx][side],
 * which state.singleUseAbility mirrors.
 *
 * Only Recurring Nightmare has an `onRevive` hook whose body returns a message in the pinned
 * snapshot (`CHECK(IsBattlerWeatherAffected(battler, WEATHER_FOG_ANY)); return B_MSG_FADE_OUT;`
 * -- src/abilities.cc:7896-7902). Its counter value 1 is what VARIOUS_TRY_RECURRING_NIGHTMARE
 * later revives the mon from (battle_script_commands.c:8645-8655). BackUp Power's onRevive
 * (electric terrain) is a second hook in the same snapshot and is NOT ported -- see REPORT.md. */
function latchRecurringNightmareOnFaint(
  state: BattleState,
  battlerId: number,
  deps: { dataContext: SimDataContext; grounding?: GroundingContext },
): void {
  const battler = state.battlers[battlerId]
  if (!battler) return
  for (const { abilityId, slotIndex } of getBattlerAbilitySlotsReverse(battler.mon.abilities)) {
    // Positive equality (not `!== ... continue`): the ability-hook inventory treats only
    // `===`/`case` as branch evidence, and this IS the onRevive port branch.
    if (abilityId === 'ABILITY_RECURRING_NIGHTMARE') {
      if ((state.singleUseAbility[battler.partyIndex]?.[slotIndex]?.[battlerId & 1] ?? 0) !== 0) continue
      if (isSimAbilitySuppressed(state, battler, abilityId, false, battlerId, false, deps.dataContext)) continue
      if (!isBattlerWeatherAffected(state, battlerId, WEATHER_FOG_ANY, deps)) continue
      const slot = state.singleUseAbility[battler.partyIndex]?.[slotIndex]
      if (slot) slot[battlerId & 1] = 1
      break
    }
  }
}

/** Cmd_tryfaintmon's Destiny Bond block (src/battle_script_commands.c:3248-3250):
 *
 *   // Destiny Bond disables recurring nightmare
 *   ON_ABILITY(gBattlerAttacker, FALSE, gAbilities[ability].onRevive, SetSingleUseAbilityCountByIndex(gBattlerAttacker, idx, 2))
 *   ON_ABILITY(gBattlerTarget,   FALSE, gAbilities[ability].onRevive, SetSingleUseAbilityCountByIndex(gBattlerTarget, idx, 2))
 *
 * No counter test and no break: every unsuppressed slot whose ability has the onRevive hook is
 * set to 2. As in the latch above, only Recurring Nightmare is handled here (BackUp Power is
 * unported -- REPORT.md); 2 is the value VARIOUS_TRY_RECURRING_NIGHTMARE's `== 1` test rejects. */
function clearRecurringNightmareRevive(
  state: BattleState,
  battlerId: number,
  deps: { dataContext: SimDataContext; grounding?: GroundingContext },
): void {
  const battler = state.battlers[battlerId]
  if (!battler) return
  for (const { abilityId, slotIndex } of getBattlerAbilitySlotsReverse(battler.mon.abilities)) {
    // Positive equality for the same reason as latchRecurringNightmareOnFaint's guard above.
    if (abilityId === 'ABILITY_RECURRING_NIGHTMARE') {
      if (isSimAbilitySuppressed(state, battler, abilityId, false, battlerId, false, deps.dataContext)) continue
      const slot = state.singleUseAbility[battler.partyIndex]?.[slotIndex]
      if (slot) slot[battlerId & 1] = 2
    }
  }
}

/**
 * HandleAction_Switch, battle_util.c:378-410, through BattleScript_ActionSwitch
 * (data/battle_scripts_1.s:7194-7224) to `switchindataupdate`/
 * `SwitchInClearSetData` -- a CHOSEN (not faint-triggered) mid-turn switch.
 *
 * Reuses switchIn.ts's `switchIn` for the incoming half exactly as the brief
 * requires ("don't write a second one") -- that function already performs
 * everything `Cmd_switchindataupdate` does (species/stats/moves/pp/hp/item/
 * status1 copied in, stat stages and volatiles reset, switch-in ability/item
 * gap reporting). The one thing `switchIn` does NOT do, because the
 * end-of-turn faint-replacement caller never needs it (a fainted mon's status1
 * is moot), is persist the OUTGOING mon's own current state back to its party
 * record before it is overwritten -- `saveattackerandtargetto34` plus the
 * party sync every other HP writer in this file already performs (outcome.ts's
 * `syncPartyHp`) covers HP, but `status1` (state.ts's own doc: "Persists
 * across switches ... copied back to the party mon") has no writer until now,
 * since nothing previously switched OUT a still-living battler mid-turn.
 *
 * The target party slot comes from `battler.monToSwitchIntoId`
 * (`gBattleStruct->monToSwitchIntoId[gActiveBattler]`) when a caller already
 * resolved it (aiShouldSwitch.ts's `aiTrySwitchOrUseItem` writes this as a
 * side effect of `ShouldSwitch` deciding TRUE); when it is still `PARTY_SIZE`
 * (ChooseMoveOrAction_Singles' own second switch check never resolves a
 * specific mon -- see chooseAiAction.ts's own citation), `deps.replacement` is
 * asked instead, reusing the SAME `GetMostSuitableMonToSwitchInto` + fallback
 * mechanism `applyEndOfTurnReplacements` already runs, matching
 * `OpponentHandleChoosePokemon` being the one real function both call sites
 * reach in the C.
 *
 * Ported: `switchoutabilities` (BattleScript_DoSwitchOut, battle_scripts_1.s:7211;
 * Cmd_switchoutabilities, src/battle_script_commands.c:12102-12120), dispatching
 * Regenerator, Eternal Blessing, Natural Cure, Self-Repair, Natural Recovery,
 * and reporting gaps for abilities requiring unmodelled state (Toxic Spill, Trash Heap,
 * Generator, Energized, Zero to Hero, Retriever, Strikeout).
 *
 * Ported: `jumpifnopursuitswitchdmg` (an opposing Pursuit user's pre-switch hit) --
 * see `findPursuitAttacker` / `runPursuitPreSwitchHit`. aiCalcDamage.ts still hardcodes
 * `defenderIsSwitching: false`, which is the AI's damage estimate, not this branch.
 * Hazards on entry stay unreachable, same precedent as switchIn.ts's own header.
 */
export const SWITCH_OUT_HOOK_ABILITIES: ReadonlySet<string> = new Set([
  'ABILITY_REGENERATOR',
  'ABILITY_ETERNAL_BLESSING',
  'ABILITY_NATURAL_CURE',
  'ABILITY_SELF_REPAIR',
  'ABILITY_NATURAL_RECOVERY',
  'ABILITY_TOXIC_SPILL',
  'ABILITY_TRASH_HEAP',
  'ABILITY_GENERATOR',
  'ABILITY_ENERGIZED',
  'ABILITY_ZERO_TO_HERO',
  'ABILITY_RETRIEVER',
  'ABILITY_STRIKEOUT',
])

/**
 * Port of Cmd_switchoutabilities (src/battle_script_commands.c:12102-12120).
 *
 * Runs on-field exit hooks when a living battler switches out (battle_scripts_1.s:7211).
 *
 * Evaluates battlers in order starting from the switching battler:
 *   for (int i = 0; i < gBattlersCount; i++) {
 *     int battler = (gActiveBattler + i) % gBattlersCount;
 *     FILTER(i == 0 || IsBattlerAlive(battler))
 *     ON_ABILITY(battler, FALSE,
 *       gAbilities[ability].onExit && IsApplyOnFlagAppropriate(gActiveBattler, battler, gAbilities[ability].onExitFor),
 *       ...)
 *   }
 *
 * Within each battler, scans ability slots in reverse order (slot 3 -> 2 -> 1 -> 0, matching ON_ABILITY).
 * Checks suppression (IsSuppressed, checkMoldBreaker=FALSE -> Neutralizing Gas / Gastro Acid).
 */
export function dispatchSwitchOutAbilities(
  state: BattleState,
  switchingBattlerId: number,
  outgoingSlot: SimPartyMon | undefined,
  deps: TurnLoopDeps,
  unmodelled: string[],
): void {
  for (let i = 0; i < state.battlersCount; i++) {
    const battlerId = (switchingBattlerId + i) % state.battlersCount
    if (i !== 0 && !isBattlerAlive(state, battlerId)) continue
    const battler = state.battlers[battlerId]
    if (!battler) continue

    const slots = getBattlerAbilitySlotsReverse(battler.mon.abilities)
    for (const { abilityId } of slots) {
      if (!SWITCH_OUT_HOOK_ABILITIES.has(abilityId)) continue

      // IsApplyOnFlagAppropriate(contextBattler=switchingBattler, sourceBattler=battler, onExitFor), abilities.cc:190-198.
      // Strikeout has onExitFor = APPLY_ON_FOE, which without APPLY_IGNORE_SELF also passes for the switching
      // battler itself (:192). All other onExit abilities default to APPLY_ON_SELF.
      const isFoe = (battlerId & 1) !== (switchingBattlerId & 1)
      const isSelf = battlerId === switchingBattlerId

      if (abilityId === 'ABILITY_STRIKEOUT') {
        if (!isFoe && !isSelf) continue
      } else {
        if (!isSelf) continue
      }

      // IsSuppressed(battler, ability, checkMoldBreaker=FALSE)
      if (isSimAbilitySuppressed(state, battler, abilityId, false, 0, false, deps.dataContext)) {
        continue
      }

      switch (abilityId) {
        case 'ABILITY_REGENERATOR':
        case 'ABILITY_ETERNAL_BLESSING': {
          // Impl<ABILITY_REGENERATOR>.onExit (abilities.cc:2106-2111) / Impl<ABILITY_ETERNAL_BLESSING>.onExit (abilities.cc:8156):
          //   CHECK(IsBattlerAlive(battler))
          //   CHECK_NOT(BATTLER_MAX_HP(battler))
          //   BattleScriptCall(BattleScript_RegeneratorExits) -> tryhealpercenthealth BS_STACK_1, 33 + datahpupdate BS_STACK_1
          // Cmd_tryhealpercenthealth (battle_script_commands.c:7896-7907):
          //   maxHP * 33 / 100, clamped min 1. Fails if max HP or !CanBattlerHeal.
          if (battler.mon.hp <= 0) break
          if (battler.mon.hp >= battler.mon.maxHp) break
          if (!canBattlerHeal(state, battlerId, battler, unmodelled, deps.dataContext)) break

          const heal = Math.max(1, Math.trunc((battler.mon.maxHp * 33) / 100))
          battler.mon.hp = Math.min(battler.mon.maxHp, battler.mon.hp + heal)
          if (outgoingSlot) outgoingSlot.hp = battler.mon.hp
          break
        }

        case 'ABILITY_NATURAL_CURE':
        case 'ABILITY_SELF_REPAIR': {
          // Impl<ABILITY_NATURAL_CURE>.onExit (abilities.cc:866-876) / Impl<ABILITY_SELF_REPAIR>.onExit (abilities.cc:5295):
          //   CHECK(IsBattlerAlive(battler))
          //   CHECK(gBattleMons[battler].status1 & STATUS1_ANY)
          //   gBattleMons[battler].status1 &= ~STATUS1_ANY;
          //   BattleScriptCall(BattleScript_NaturalCureExits) -> curestatus BS_STACK_1 (status1 = 0)
          if (battler.mon.hp <= 0) break
          if (!hasFlag(battler.mon.status1, STATUS1_ANY)) break

          battler.mon.status1 = 0
          if (outgoingSlot) outgoingSlot.status1 = 0
          break
        }

        case 'ABILITY_NATURAL_RECOVERY': {
          // Impl<ABILITY_NATURAL_RECOVERY>.onExit (abilities.cc:6263):
          //   return Impl<ABILITY_NATURAL_CURE>.onExit(DELEGATE_EXIT) | Impl<ABILITY_REGENERATOR>.onExit(DELEGATE_EXIT)
          if (battler.mon.hp > 0 && hasFlag(battler.mon.status1, STATUS1_ANY)) {
            battler.mon.status1 = 0
            if (outgoingSlot) outgoingSlot.status1 = 0
          }
          if (battler.mon.hp > 0 && battler.mon.hp < battler.mon.maxHp && canBattlerHeal(state, battlerId, battler, unmodelled, deps.dataContext)) {
            const heal = Math.max(1, Math.trunc((battler.mon.maxHp * 33) / 100))
            battler.mon.hp = Math.min(battler.mon.maxHp, battler.mon.hp + heal)
            if (outgoingSlot) outgoingSlot.hp = battler.mon.hp
          }
          break
        }

        case 'ABILITY_TOXIC_SPILL':
        case 'ABILITY_TRASH_HEAP':
          // Impl<ABILITY_TOXIC_SPILL>.onExit (abilities.cc:5245-5249), Trash Heap aliases it (:8978):
          // BattleScript_TheToxicWasHasDissapeared (battle_scripts_1.s:9370-9373) only prints a message.
          break

        case 'ABILITY_GENERATOR': {
          // Impl<ABILITY_GENERATOR>.onExit (abilities.cc:6200-6204):
          //   CHECK(gStatuses3[battler] & STATUS3_CHARGED_UP)
          //   SetSingleUseAbilityCounter(battler, ability, FALSE)
          if (hasFlag(battler.statuses3, STATUS3_CHARGED_UP)) {
            unmodelled.push(`battler ${battlerId}: switch-out Generator SetSingleUseAbilityCounter is not modelled (ABILITY_GENERATOR)`)
          }
          break
        }

        case 'ABILITY_ENERGIZED': {
          // Impl<ABILITY_ENERGIZED>.onExit (abilities.cc:8730): Impl<ABILITY_GENERATOR>.onExit
          if (hasFlag(battler.statuses3, STATUS3_CHARGED_UP)) {
            unmodelled.push(`battler ${battlerId}: switch-out Energized SetSingleUseAbilityCounter is not modelled (ABILITY_ENERGIZED)`)
          }
          break
        }

        case 'ABILITY_ZERO_TO_HERO': {
          // Impl<ABILITY_ZERO_TO_HERO>.onExit (abilities.cc:7136-7139):
          //   SetSingleUseAbilityCounter(battler, ability, TRUE)
          // arms the onEntry reform (formChange.ts zeroToHeroHandler).
          setSingleUseAbilityCounter(state, battlerId, 'ABILITY_ZERO_TO_HERO', 1, deps.dataContext)
          break
        }

        case 'ABILITY_RETRIEVER': {
          // Impl<ABILITY_RETRIEVER>.onExit (abilities.cc:6575-6591):
          //   CHECK(IsBattlerAlive(battler))
          //   CHECK_NOT(gBattleMons[battler].item)
          //   restores originalItem from itemStolen / opposingOriginalItems
          if (battler.mon.hp > 0 && battler.mon.itemId === null) {
            unmodelled.push(`battler ${battlerId}: switch-out Retriever item restoration is not modelled (ABILITY_RETRIEVER)`)
          }
          break
        }

        case 'ABILITY_STRIKEOUT': {
          // Impl<ABILITY_STRIKEOUT>.onExit (abilities.cc:11158-11160, onExitFor = APPLY_ON_FOE):
          //   StrikeoutClearFlags(battler, ability, switchingBattler)
          strikeoutClearFlags(battler, abilityId, switchingBattlerId)
          break
        }
      }
    }
  }
}

/** IsSoundproof, battle_util.c:8864-8871: the battler's own abilities, then a living partner's (isSoundproof is set only on Soundproof and Noise Cancel). */
function isSoundproof(state: BattleState, battlerId: number, deps: TurnLoopDeps): boolean {
  const check = (id: number) => {
    const b = state.battlers[id]
    return Boolean(b) && SOUNDPROOF_ABILITIES.some((a) => battlerHasSimAbility(state, b!, a, true, id, false, deps.dataContext))
  }
  if (check(battlerId)) return true
  const ally = battlerId ^ 2
  return isBattlerAlive(state, ally) && check(ally)
}

export interface SwitchActionOptions {
  /** Ghastly Echo's BattleScript_SwitchGhastlyEcho (data/battle_scripts_1.s:2816-2840): `setghastlyecho BS_ATTACKER` on the incoming mon. */
  ghastlyEcho?: boolean
  ignoreEscapePrevention?: boolean
  forcedPartyIndex?: number
  healingWish?: boolean
  lunarDance?: boolean
  batonPass?: boolean
  shedTail?: boolean
  /**
   * HandleAction_Switch (src/battle_util.c:380): `UndoFormChange(gBattlerPartyIndexes[gBattlerAttacker],
   * GetBattlerSide(gBattlerAttacker), TRUE)` runs on `gBattlerAttacker`, which can differ from
   * `battlerId` (the switching battler) on queued switches (Roar, Dragon Tail, Eject Button,
   * Emergency Exit) and on chosen switches (where `gBattlerAttacker` still holds the previous
   * action's attacker, or `gBattlersCount - 1` at action 0). Defaults to `battlerId` when omitted;
   * `null` skips the undo.
   */
  undoFormChangeOf?: number | null
}

export function performSwitchAction(
  state: BattleState,
  battlerId: number,
  deps: TurnLoopDeps,
  options?: SwitchActionOptions,
): string[] {
  const unmodelled: string[] = []
  const battler = state.battlers[battlerId]
  if (!battler) return unmodelled

  const escapeDeps: EscapeDeps = { dataContext: deps.dataContext, grounding: deps.grounding }

  if (!options?.ignoreEscapePrevention) {
    // battle_main.c:3747-3755: the party menu refuses the switch (PARTY_ACTION_CANT_SWITCH /
    // PARTY_ACTION_ABILITY_PREVENTS), so the game never queues it; the sim drops the action.
    if (hasFlag(state.battleTypeFlags, BATTLE_TYPE_ARENA) || !canBattlerEscape(state, battlerId, escapeDeps)) {
      unmodelled.push(`executeTurn: SWITCH action for battler ${battlerId} refused (cannot escape)`)
      return unmodelled
    }
    const abilityTrap = isAbilityPreventingEscape(state, battlerId, escapeDeps)
    unmodelled.push(...abilityTrap.unmodelled)
    if (abilityTrap.prevents) {
      unmodelled.push(`executeTurn: SWITCH action for battler ${battlerId} refused (prevented by ability of battler ${abilityTrap.trappingBattlerId})`)
      return unmodelled
    }
  }

  let partyIndex = options?.forcedPartyIndex !== undefined ? options.forcedPartyIndex : battler.monToSwitchIntoId
  if (partyIndex === PARTY_SIZE) {
    if (!deps.replacement) {
      unmodelled.push(`executeTurn: SWITCH action for battler ${battlerId} had no monToSwitchIntoId set and no deps.replacement was supplied -- nothing to switch into`)
      return unmodelled
    }
    partyIndex = deps.replacement.chooseReplacement(state, battlerId, unmodelled)
  }
  if (partyIndex === PARTY_SIZE) {
    unmodelled.push(`executeTurn: SWITCH action for battler ${battlerId} could not resolve a replacement party slot`)
    return unmodelled
  }

  // HandleAction_Switch (battle_util.c:380): revert non-keepOnSwitch battle forms on the
  // party record of gBattlerAttacker before switch-out; battler.mon stays as-is so Pursuit
  // still sees the old species.
  const undoBattlerId = options?.undoFormChangeOf === undefined ? battlerId : options.undoFormChangeOf
  if (undoBattlerId !== null) {
    const undoBattler = state.battlers[undoBattlerId]
    if (undoBattler) {
      undoFormChange(state, undoBattlerId & 1, undoBattler.partyIndex, true, deps.dataContext)
    }
  }

  const party = state.sides[battlerId & 1].party
  const outgoingSlot = party[battler.partyIndex]
  if (outgoingSlot) {
    // saveattackerandtargetto34 + status1's own "persists across switches"
    // rule (state.ts) -- HP is already current via syncPartyHp, carried here
    // too defensively so this function does not depend on every damage path
    // upstream having synced it.
    outgoingSlot.hp = battler.mon.hp
    outgoingSlot.status1 = battler.mon.status1
    // Cmd_ppreduce emits REQUEST_PP_DATA_BATTLE, so the party mon carries the spent PP.
    outgoingSlot.pp = [...battler.mon.pp] as typeof outgoingSlot.pp
    // UpdateBattlerItem ends with BtlController_EmitSetMonData(REQUEST_HELDITEM_BATTLE)
    // (battle_script_commands.c:2203-2224), so any item the battler gained, lost or recycled
    // (Fetch's tryrecycleitem, a consumed berry) is already on the party mon when it leaves.
    outgoingSlot.itemId = battler.mon.itemId
  }

  // Cmd_switchoutabilities (battle_scripts_1.s:7211, battle_script_commands.c:12102)
  dispatchSwitchOutAbilities(state, battlerId, outgoingSlot, deps, unmodelled)
  // Neutralizing Gas is NOT ended here: VARIOUS_TRY_END_NEUTRALIZING_GAS's only callers
  // are the faint scripts (data/battle_scripts_1.s:6890,6909), and no other code writes
  // gFieldTimers.neutralizingGas = FALSE (battle_script_commands.c:7986 is the only
  // write of FALSE). Switching the holder out leaves the flag TRUE for the rest of the
  // battle -- a C quirk, ported as-is.

  if (outgoingSlot) {
    outgoingSlot.hp = battler.mon.hp
    outgoingSlot.status1 = battler.mon.status1
    // Kept consistent with the block above: an exit hook that healed (Regenerator) must not
    // resurrect a stale item write either.
    outgoingSlot.itemId = battler.mon.itemId
  }

  // State carry-over capture for Baton Pass and Shed Tail
  // (Cmd_switchindataupdate, battle_script_commands.c:5023-5026; SwitchInClearSetData, battle_main.c:2808-2838, 2878-2892)
  const savedStatStages = options?.batonPass ? [...battler.mon.statStages] : null
  const savedStatus2 = options?.batonPass
    ? (battler.mon.status2 &
        (STATUS2_CONFUSION |
          STATUS2_SUBSTITUTE |
          STATUS2_ESCAPE_PREVENTION |
          STATUS2_CURSED |
          STATUS2_POWDER |
          STATUS2_ENRAGED))
    : options?.shedTail
      ? (battler.mon.status2 & STATUS2_SUBSTITUTE)
      : null
  const savedStatuses3 = options?.batonPass
    ? (battler.statuses3 &
        (STATUS3_LEECHSEED_BATTLER |
          STATUS3_LEECHSEED |
          STATUS3_ALWAYS_HITS |
          STATUS3_PERISH_SONG |
          STATUS3_ROOTED |
          STATUS3_GASTRO_ACID |
          STATUS3_EMBARGO |
          STATUS3_TELEKINESIS |
          STATUS3_MAGNET_RISE |
          STATUS3_HEAL_BLOCK |
          STATUS3_AQUA_RING |
          STATUS3_POWER_TRICK))
    : null
  const savedStatuses4 = options?.batonPass ? (battler.statuses4 & STATUS4_SALT_CURE) : null
  const savedVolatiles = options?.batonPass
    ? {
        started: { ...battler.volatiles.started },
        substituteHp: battler.volatiles.substituteHp,
        battlerWithSureHit: battler.volatiles.battlerWithSureHit,
        perishSongTimer: battler.volatiles.perishSongTimer,
        perishSongTimerStartValue: battler.volatiles.perishSongTimerStartValue,
        battlerPreventingEscape: battler.volatiles.battlerPreventingEscape,
        critBoost: battler.volatiles.critBoost,
        parasiticSpores: battler.volatiles.parasiticSpores,
        dazed: battler.volatiles.dazed,
        trepidation: battler.volatiles.trepidation,
        drenched: battler.volatiles.drenched,
      }
    : null
  const savedSubstituteHp = options?.shedTail ? battler.volatiles.substituteHp : 0

  if (options?.batonPass) {
    // battle_main.c:2826-2832: update opposing battlers with sure-hit targeting active battler
    for (let i = 0; i < state.battlersCount; i++) {
      const opp = state.battlers[i]
      if (
        opp &&
        (battlerId & 1) !== (i & 1) &&
        hasFlag(opp.statuses3, STATUS3_ALWAYS_HITS) &&
        opp.volatiles.battlerWithSureHit === battlerId
      ) {
        opp.statuses3 = clearFlag(opp.statuses3, STATUS3_ALWAYS_HITS) | STATUS3_ALWAYS_HITS_TURN(2)
      }
    }
  }

  if (options?.healingWish) {
    const incomingSlot = party[partyIndex]
    if (incomingSlot) {
      incomingSlot.hp = incomingSlot.maxHp
      incomingSlot.status1 = 0
      if (options.lunarDance) {
        // VARIOUS_RESTORE_PP (battle_scripts_1.s:2396, battle_script_commands.c:7116-7129):
        // the player side (battlers 0 and 2, partner included) uses
        // CalculatePPWithBonusPlayer (pokemon.c:2239-2258), the foe side
        // CalculatePPWithBonus (pokemon.c:2260-2263).
        for (let mIdx = 0; mIdx < incomingSlot.moves.length; mIdx++) {
          const mId = incomingSlot.moves[mIdx]
          if (mId) {
            const mData = deps.dataContext.move(mId)
            if (mData?.pp !== undefined) {
              incomingSlot.pp[mIdx] =
                (battlerId & 1) === 0
                  ? calculatePlayerPpWithBonus(mData.pp, mData.effect, state.tier === 'hell')
                  : calculatePpWithBonus(mData.pp)
            }
          }
        }
      }
    }
  }

  switchIn(state, battlerId, partyIndex, deps, unmodelled, (newBattler) => {
    // VARIOUS_GHASTLY_ECHO (battle_script_commands.c:8379-8384), run after switchinanim and before switchineffects.
    if (options?.ghastlyEcho && !hasFlag(newBattler.statuses4, STATUS4_GHASTLY_ECHO) && !isSoundproof(state, battlerId, deps)) {
      newBattler.statuses4 = setFlag(newBattler.statuses4, STATUS4_GHASTLY_ECHO)
      newBattler.volatiles.ghastlyEchoTimer = 2
    }
    if (options?.batonPass) {
      if (savedStatStages) newBattler.mon.statStages = [...savedStatStages]
      if (savedStatus2 !== null) newBattler.mon.status2 = savedStatus2
      if (savedStatuses3 !== null) newBattler.statuses3 = savedStatuses3
      if (savedStatuses4 !== null) newBattler.statuses4 = savedStatuses4
      if (savedVolatiles) {
        newBattler.volatiles.started = { ...savedVolatiles.started }
        newBattler.volatiles.substituteHp = savedVolatiles.substituteHp
        newBattler.volatiles.battlerWithSureHit = savedVolatiles.battlerWithSureHit
        newBattler.volatiles.perishSongTimer = savedVolatiles.perishSongTimer
        newBattler.volatiles.perishSongTimerStartValue = savedVolatiles.perishSongTimerStartValue
        newBattler.volatiles.battlerPreventingEscape = savedVolatiles.battlerPreventingEscape
        newBattler.volatiles.critBoost = savedVolatiles.critBoost
        newBattler.volatiles.parasiticSpores = savedVolatiles.parasiticSpores
        newBattler.volatiles.dazed = savedVolatiles.dazed
        newBattler.volatiles.trepidation = savedVolatiles.trepidation
        newBattler.volatiles.drenched = savedVolatiles.drenched
      }
      // Power trick swap (battle_main.c:2833)
      if (savedStatuses3 !== null && hasFlag(savedStatuses3, STATUS3_POWER_TRICK)) {
        newBattler.mon.rawStats = { ...newBattler.mon.rawStats }
        const atk = newBattler.mon.rawStats.atk
        newBattler.mon.rawStats.atk = newBattler.mon.rawStats.def
        newBattler.mon.rawStats.def = atk
      }
    } else if (options?.shedTail) {
      if (savedStatus2 !== null) newBattler.mon.status2 = savedStatus2
      newBattler.volatiles.substituteHp = savedSubstituteHp
    }
  }, options?.batonPass === true)
  return unmodelled
}

/** The TurnOrderMoveView of `moveId`, built from its move data over `base` (whose
 * battler-dependent fields are kept, as chooseAiAction's buildMoveView leaves them).
 * `isKeenEdge` is recomputed for the NEW move because `base` carried the one for the
 * move this view replaces (Encore / a locked move swap it, battle_main.c:4278). */
function moveViewFor(
  base: TurnOrderMoveView,
  moveId: string,
  deps: TurnLoopDeps,
  state: BattleState,
  battlerId: number,
): TurnOrderMoveView {
  const move = deps.dataContext.move(moveId)
  // IsKeenEdge(battler, move, GetTypeBeforeUsingMove(move, battler)), battle_main.c:4278.
  // GetTypeBeforeUsingMove is target-independent (resolveMoveType reads the attacker,
  // move and field only), and turn order is computed before a target is fixed, so the
  // opposing battler is passed only to satisfy the resolver's signature.
  const resolvedMoveType =
    deps.damage.moveType && state.battlers[battlerId]
      ? deps.damage.moveType(state, battlerId, battlerId ^ 1, moveId).moveType
      : null
  return {
    ...base,
    id: moveId,
    priority: move?.priority ?? 0,
    effect: move?.effect ?? null,
    isStatus: move?.split === 'STATUS',
    // GetTypeBeforeUsingMove (battle_main.c:5206-5209, -> GetMoveTypeInternal
    // :5093-5204): the RESOLVED type, not the declared one. getMovePriority forwards
    // this as the onPriority `moveType`, so an -ate / Weather Ball / Electrify retype
    // reaches the Gale Wings family (abilities.cc:126-131).
    resolvedType: resolvedMoveType ?? move?.type ?? 'MYSTERY',
    declaredType: move?.type ?? 'MYSTERY',
    power: move?.power ?? 0,
    flags: move?.flags ?? {},
    split: move?.split ?? 'STATUS',
    isKeenEdge: isKeenEdgeMove(
      state,
      battlerId,
      moveId,
      { dataContext: deps.dataContext, grounding: deps.grounding },
      undefined,
      resolvedMoveType,
    ),
    // `...base` carried the fields for the move this view replaces; recompute both
    // for the new move. The terrain is re-read live, as getMovePriority does at
    // use time, so an Encore into Grassy Glide under a changed field is correct.
    ...resolvePriorityMoveFields(state, battlerId, move, {
      dataContext: deps.dataContext,
      grounding: deps.grounding,
    }),
  }
}

/**
 * Encore, selection half (battle_main.c:3689-3691). Selection sets
 * `gChosenMoveByBattler = encoredMove` and `chosenMovePositions = encoredMovePos`, and
 * GetChosenMove (`:4241-4247`) returns the former, so EVERY ordering value -- priority
 * included -- is read from encoredMove: the slot's move is not consulted here even when it
 * differs (that is only HandleAction_UseMove's branch :228-236, at use time). The target
 * resolved here likewise exists only to order the turn: GetFullChosenTarget (:167) calls
 * GetMoveTarget with its `move` argument, which is GetChosenMove's encoredMove.
 *
 * Execution is separate. executeAction runs both HandleAction_UseMove Encore branches
 * (:222-236, after the alive check at :176) at the battler's own action -- it must, because
 * a faster foe's Encore landed this turn never reached selection. This function therefore
 * only swaps the selection-time view/target for ordering and records that a re-derivation
 * is due with `targetFromGetMoveTarget`.
 *
 * Branch :217-219 (STATUS2_MULTIPLETURNS / STATUS2_RECHARGE with gLockedMoves) precedes both
 * Encore branches: such a battler uses gLockedMoves and keeps the stored
 * gBattleStruct->moveTarget, so the encore is neither re-targeted nor ended here.
 */
function applyEncore(state: BattleState, battlerId: number, action: ChosenAction | null, deps: TurnLoopDeps): ChosenAction | null {
  const battler = state.battlers[battlerId]
  const encoredMove = battler?.volatiles.encoredMove ?? null
  if (!action || action.action !== 'USE_MOVE' || !action.chosenMove || !battler || encoredMove === null) return action
  // battle_util.c:215-219: noValidMoves (the forced Struggle) is tested before both Encore
  // branches, so an encored battler with no usable move still uses Struggle.
  if (action.chosenMove.id === 'MOVE_STRUGGLE') return action
  // Same gate as applyLockedMove (:217-219), which runs before the Encore branches.
  if (battler.mon.hp !== 0 && state.lockedMoves[battlerId] && hasFlag(battler.mon.status2, STATUS2_MULTIPLETURNS | STATUS2_RECHARGE)) return action
  // An empty slot has no move to run; the C's :229-235 would set gCurrentMove = MOVE_NONE,
  // which the sim cannot execute, so leave the action alone (same as before).
  if (!battler.mon.moves[battler.volatiles.encoredMovePos]) return action
  const view = encoredMove === action.chosenMove.id ? action.chosenMove : moveViewFor(action.chosenMove, encoredMove, deps, state, battlerId)
  return {
    ...action,
    chosenMove: view,
    moveToBeUsed: view,
    // Selection-time only: GetFullChosenTarget (:167) reads GetMoveTarget(encoredMove) to
    // order the turn. The execution-time re-derivation happens in executeAction (:226, :236).
    target: getMoveTarget(state, battlerId, encoredMove, deps),
    targetFromGetMoveTarget: true,
  }
}

/**
 * battle_util.c:217-219: a living battler with gLockedMoves set and STATUS2_MULTIPLETURNS or
 * STATUS2_RECHARGE on it uses that move whatever it chose, and battle_main.c:3653-3655 skips
 * selection for it entirely (no move menu, no switch, no item). Returns the locked move, or
 * null when the battler is not locked. Shared with the expectimax policy's legalChoices.
 */
export function lockedMoveOf(state: BattleState, battlerId: number): string | null {
  const battler = state.battlers[battlerId]
  if (!battler || battler.mon.hp === 0) return null
  const locked = state.lockedMoves[battlerId]
  if (!locked || !hasFlag(battler.mon.status2, STATUS2_MULTIPLETURNS | STATUS2_RECHARGE)) return null
  return locked
}

/**
 * HandleAction_UseMove (battle_util.c:217-219): a battler with STATUS2_MULTIPLETURNS or STATUS2_RECHARGE uses
 * gLockedMoves[battler] whatever it chose, against the target it picked on the charge turn, and the party
 * menu is never offered (the controllers skip move selection, battle_main.c:3653-3655).
 * A lock the sim never wrote (lockedMoves null) leaves the action alone.
 */
function applyLockedMove(state: BattleState, battlerId: number, action: ChosenAction | null, deps: TurnLoopDeps): ChosenAction | null {
  if (!action) return action
  const locked = lockedMoveOf(state, battlerId)
  if (locked === null) return action
  // battle_util.c:217-219: gCurrentMove = gChosenMove = gLockedMoves[attacker] and
  // gBattlerTarget = gBattleStruct->moveTarget[attacker]. moveTarget still holds the value the
  // charge turn's controller wrote (battle_main.c:3916) because a locked battler never selects a
  // new move, so the new choice's target must not be used (a self-targeted Wish would otherwise
  // redirect the locked Seismic Toss onto its own user).
  const target = state.moveTarget[battlerId]
  // battle_main.c:3641-3642: STATE_BEFORE_ACTION_CHOSEN resets monToSwitchIntoId to PARTY_SIZE
  // for every battler, and a locked battler then takes the :3653-3655 branch that skips
  // selection, so a SWITCH choice's pending party slot cannot survive into a later forced switch.
  state.battlers[battlerId]!.monToSwitchIntoId = PARTY_SIZE
  if (action.action === 'USE_MOVE' && action.chosenMove?.id === locked) {
    // battle_main.c:3653-3655 hands a locked battler B_ACTION_USE_MOVE and skips the menu
    // altogether; `mega.toEvolve` is set only in the move-chosen branch just after :3916,
    // which that path never reaches. The choice this replaces may have carried `mega`
    // (buildMoveAction sets it from canMegaEvolve), so it is dropped here.
    return { action: 'USE_MOVE', moveToBeUsed: action.moveToBeUsed, chosenMove: action.chosenMove, target }
  }
  const view = action.chosenMove ? moveViewFor(action.chosenMove, locked, deps, state, battlerId) : buildMoveView(locked, deps, state, battlerId, state.battlers[battlerId]?.mon.itemId ?? null)
  return { action: 'USE_MOVE', chosenMove: view, moveToBeUsed: view, target }
}

const FIXED_DAMAGE_EFFECTS: ReadonlySet<string> = new Set([
  'EFFECT_COUNTER',
  'EFFECT_MIRROR_COAT',
  'EFFECT_METAL_BURST',
  'EFFECT_ENDEAVOR',
  'EFFECT_SUPER_FANG',
  'EFFECT_SUPER_FANG_HAZE',
  'EFFECT_LEVEL_DAMAGE',
  'EFFECT_FINAL_GAMBIT',
])

/** True for the moves `fixedDamageFor` answers: every FIXED_DAMAGE_EFFECTS
 * member, plus Seismic Toss, which shares EFFECT_SKY_DROP with the ordinary-formula
 * Sky Drop (`jumpifmove MOVE_SEISMIC_TOSS`, data/battle_scripts_1.s:5822-5827).
 * The type predicate narrows `moveEffect` for callers that then read it. */
export function isFixedDamageMove(moveId: string, moveEffect: string | null): moveEffect is string {
  return moveEffect !== null && (FIXED_DAMAGE_EFFECTS.has(moveEffect) || (moveEffect === 'EFFECT_SKY_DROP' && moveId === 'MOVE_SEISMIC_TOSS'))
}

/** The subset of FIXED_DAMAGE_EFFECTS whose C script calls
 * AdjustFixedDamageForParentalBond (battle_script_commands.c:10615-10624):
 * Cmd_calculatesetdamage (:10653, LEVEL_DAMAGE / SUPER_FANG / SUPER_FANG_HAZE),
 * Cmd_counterdamagecalculator (:10680), Cmd_mirrorcoatdamagecalculator (:10702)
 * and Cmd_metalburstdamagecalculator (:13130). Endeavor
 * (Cmd_setdamagetohealthdifference) and Final Gambit do NOT. */
const PARENTAL_BOND_FIXED_DAMAGE_EFFECTS: ReadonlySet<string> = new Set([
  'EFFECT_COUNTER',
  'EFFECT_MIRROR_COAT',
  'EFFECT_METAL_BURST',
  'EFFECT_SUPER_FANG',
  'EFFECT_SUPER_FANG_HAZE',
  'EFFECT_LEVEL_DAMAGE',
  'EFFECT_SKY_DROP',
])

/**
 * The fixed damage of the moves whose scripts bypass damagecalc (battle_script_commands.c): Cmd_counterdamagecalculator
 * (:10663-10682), Cmd_mirrorcoatdamagecalculator (:10684-10704), Cmd_metalburstdamagecalculator (:13102-13130),
 * Cmd_setdamagetohealthdifference (:11857-11864), Cmd_calculatesetdamage (:10626-10659) and DMG_CURR_ATTACKER_HP (:9381).
 * `fail` is the script's jump to BattleScript_ButItFailedAtkStringPpReduce, taken before the accuracy check.
 */
export function fixedDamageFor(state: BattleState, battlerId: number, targetId: number, moveEffect: string): { fail: boolean; damage: number } {
  const attacker = state.battlers[battlerId]
  const target = state.battlers[targetId]
  if (!attacker || !target) return { fail: true, damage: 0 }
  const hitBy = (damage: number, byId: number) => damage > 0 && (byId & 1) !== (battlerId & 1) && (state.battlers[byId]?.mon.hp ?? 0) > 0
  switch (moveEffect) {
    case 'EFFECT_COUNTER':
      return hitBy(attacker.round.physicalDmg, attacker.round.physicalBattlerId)
        ? { fail: false, damage: Math.max(1, attacker.round.physicalDmg * 2) }
        : { fail: true, damage: 0 }
    case 'EFFECT_MIRROR_COAT':
      return hitBy(attacker.round.specialDmg, attacker.round.specialBattlerId)
        ? { fail: false, damage: Math.max(1, attacker.round.specialDmg * 2) }
        : { fail: true, damage: 0 }
    case 'EFFECT_METAL_BURST':
      if (hitBy(attacker.round.physicalDmg, attacker.round.physicalBattlerId)) {
        return { fail: false, damage: Math.max(1, Math.trunc((attacker.round.physicalDmg * 150) / 100)) }
      }
      if (hitBy(attacker.round.specialDmg, attacker.round.specialBattlerId)) {
        return { fail: false, damage: Math.max(1, Math.trunc((attacker.round.specialDmg * 150) / 100)) }
      }
      return { fail: true, damage: 0 }
    case 'EFFECT_ENDEAVOR':
      return target.mon.hp <= attacker.mon.hp ? { fail: true, damage: 0 } : { fail: false, damage: target.mon.hp - attacker.mon.hp }
    case 'EFFECT_SUPER_FANG':
    case 'EFFECT_SUPER_FANG_HAZE':
      return { fail: false, damage: Math.max(1, Math.trunc(target.mon.hp / 2)) }
    case 'EFFECT_LEVEL_DAMAGE':
    case 'EFFECT_SKY_DROP':
      // Cmd_calculatesetdamage, battle_script_commands.c:10632-10635:
      // EFFECT_SKY_DROP with MOVE_SEISMIC_TOSS inflicts attacker's level.
      return { fail: false, damage: Math.max(1, attacker.mon.level) }
    case 'EFFECT_FINAL_GAMBIT':
      return { fail: false, damage: Math.max(1, attacker.mon.hp) }
    default:
      return { fail: true, damage: 0 }
  }
}

/**
 * Cmd_adjustdamage (battle_script_commands.c:1626-1676) -- Endure / falseSwipe / Focus Sash stops HP at 1 (:1645-1673).
 * Focus Band, Sturdy and Lucky Halo are not modelled here yet.
 */
function adjustDamage(
  state: BattleState,
  targetId: number,
  damage: number | null,
  deps: TurnLoopDeps,
  options: { isFalseSwipe?: boolean } = {},
): number | null {
  if (damage === null) return null
  const targetBattler = state.battlers[targetId]
  if (!targetBattler || targetBattler.mon.hp <= 0 || damage < targetBattler.mon.hp) {
    return damage
  }
  const isFalseSwipe = Boolean(options.isFalseSwipe)
  const targetHoldEffect = deps.grounding.holdEffectOf(targetId)
  const hasFocusSash =
    targetHoldEffect === 'HOLD_EFFECT_FOCUS_SASH' &&
    !isUnnerveAbilityOnOpposingSide(state, targetId, deps.dataContext) &&
    targetBattler.mon.hp === targetBattler.mon.maxHp
  if (targetBattler.round.endured || isFalseSwipe || hasFocusSash) {
    const clipped = Math.max(0, targetBattler.mon.hp - 1)
    if (hasFocusSash && !targetBattler.round.endured) {
      targetBattler.mon.itemId = null
    }
    return clipped
  }
  return damage
}

const TWO_TURN_EFFECTS: ReadonlySet<string> = new Set([
  'EFFECT_SEMI_INVULNERABLE',
  'EFFECT_SOLARBEAM',
  'EFFECT_TWO_TURN_SECONDARY',
  'EFFECT_TWO_TURN_RETALIATION',
  'EFFECT_ELECTRO_SHOT',
  'EFFECT_SKY_DROP',
])

/** One Pursuit user a chosen switch has to survive before it leaves, resolved by
 * `findPursuitAttacker` from the CHOSEN actions (the C reads `gChosenActionByBattler`, not
 * `gActionsByTurnOrder`). */
export interface PursuitSwitchHit {
  attackerId: number
  action: ChosenAction
}

/**
 * Cmd_jumpifnopursuitswitchdmg (src/battle_script_commands.c:11294-11325), reached from
 * BattleScript_ActionSwitch (data/battle_scripts_1.s:7196-7209) right after STRINGID_RETURNMON.
 *
 * Foe selection (:11295-11307): `multiHitCounter == 1` picks OPPONENT_LEFT / PLAYER_LEFT, any
 * other counter value picks OPPONENT_RIGHT / PLAYER_RIGHT. BattleScript_ActionSwitch sets the
 * counter to 1 in singles (`setmultihit 1`, :7197-7198) but to 2 in doubles (:7200-7201), and
 * `decrementmultihit` (:7209) takes 2 -> 1 for the second pass. So singles has one pass
 * (the LEFT foe) and doubles has two passes in this order: RIGHT foe (counter 2), then LEFT foe
 * (counter 1). The battler ids are constants.ts:72-75 (PLAYER_LEFT 0, OPPONENT_LEFT 1,
 * PLAYER_RIGHT 2, OPPONENT_RIGHT 3), so the LEFT foe is `(switcherId & 1) ^ 1` and the RIGHT foe
 * is that value `| 2`.
 *
 * A hit fires only when ALL of these hold (:11310-11313):
 *   - `gChosenActionByBattler[foe] == B_ACTION_USE_MOVE`            -> the foe chose a move
 *   - `gBattlerAttacker == moveTarget[foe]`                        -> that move targets the switcher
 *   - the foe has neither STATUS1_SLEEP nor STATUS1_FREEZE
 *   - the switcher's hp is nonzero
 *   - NOT (`GetAbilityState(foe, ABILITY_TRUANT)` and the move is not status)
 *   - `gChosenMoveByBattler[foe] == MOVE_PURSUIT`
 * The C compares `moveTarget`, which is the selection-time target, so this reads the chosen action
 * rather than the slot's current action kind: a foe whose slot was already changed to
 * B_ACTION_TRY_FINISH still satisfies it.
 *
 * The switcher-hp test is NOT applied here: the C evaluates it at the start of every pass, so
 * executeAction re-tests it before each hit (a first hit that faints the switcher makes the
 * second pass take the `else` branch, :11321-11324).
 */
export function findPursuitAttacker(
  state: BattleState,
  switcherId: number,
  actions: (ChosenAction | null)[],
): PursuitSwitchHit[] {
  const leftFoeId = (switcherId & 1) ^ 1
  // :7197-7201 -- singles `setmultihit 1` (one pass, LEFT); doubles `setmultihit 2`
  // (counter 2 -> RIGHT first, then counter 1 -> LEFT).
  const foeIds = hasFlag(state.battleTypeFlags, BATTLE_TYPE_DOUBLE) ? [leftFoeId | 2, leftFoeId] : [leftFoeId]
  const hits: PursuitSwitchHit[] = []
  for (const foeId of foeIds) {
    const foe = state.battlers[foeId]
    const foeAction = actions[foeId]
    if (!foe || !foeAction || foeAction.action !== 'USE_MOVE' || !foeAction.chosenMove) continue
    if (foeAction.target !== switcherId) continue
    if (hasFlag(foe.mon.status1, STATUS1_SLEEP | STATUS1_FREEZE)) continue
    const truantSlot = findAbilitySlot(foe.mon.abilities, 'ABILITY_TRUANT')
    if (truantSlot !== -1 && foe.volatiles.abilityState[truantSlot] !== 0 && foeAction.chosenMove.split !== 'STATUS') continue
    if (foeAction.chosenMove.id !== 'MOVE_PURSUIT') continue
    hits.push({ attackerId: foeId, action: foeAction })
  }
  return hits
}

/**
 * BattleScript_PursuitDmgOnSwitchOut (data/battle_scripts_1.s:7235-7259), run with the Pursuit user
 * as gBattlerAttacker and the switching mon as gBattlerTarget (`swapattackerwithtarget`, :7203-7205).
 *
 * There is NO attackcanceler and NO accuracycheck: the hit never misses and no canceller (sleep,
 * paralysis, flinch, Protect) runs. `ppreduce` still spends one PP; `damagecalc` + `adjustdamage`
 * run once, so the resolver draws exactly one crit roll and one damage roll. `tryfaintmon BS_TARGET`
 * follows. `moveendfromto MOVEEND_ABILITIES, MOVEEND_CHOICE_MOVE` and the `getexp` tail are not
 * run here -- see REPORT.md.
 */
function runPursuitPreSwitchHit(
  state: BattleState,
  switcherId: number,
  pursuit: PursuitSwitchHit,
  order: TurnOrder,
  deps: TurnLoopDeps,
  unmodelled: string[],
): { damage: number | null; fainted: number[] } {
  const attackerId = pursuit.attackerId
  const attacker = state.battlers[attackerId]
  const chosenMove = pursuit.action.chosenMove
  if (!attacker || !chosenMove) return { damage: null, fainted: [] }

  // `gActionsByTurnOrder[i] = B_ACTION_TRY_FINISH` for the foe's slot (:11317-11319): its chosen
  // move has now been used, so it must not act again later in the turn.
  const attackerSlot = order.battlerByTurnOrder.indexOf(attackerId)
  if (attackerSlot !== -1) order.actionsByTurnOrder[attackerSlot] = 'FINISHED'

  // ppreduce (:7238). gCurrentMove is MOVE_PURSUIT, so the move and its effect are the chosen ones.
  deductPp(state, attackerId, chosenMove.id, chosenMove.effect, unmodelled, deps)

  // damagecalc + adjustdamage (:7239-7240). defenderIsSwitching is TRUE: the target's slot action is
  // still SWITCH, which is what doubles Pursuit's power (battle_util.c:6860-6861).
  const resolution = deps.damage.resolve(state, attackerId, switcherId, pursuit.action, {
    targetHasActedThisTurn: false,
    defenderIsSwitching: true,
  })
  unmodelled.push(...resolution.unmodelled)
  const targetDamage = adjustDamage(state, switcherId, resolution.targetDamage, deps)

  // tryfaintmon BS_TARGET, FALSE, NULL (:7249). Defer FaintClearSetData until
  // after Destiny Bond reads switcher.mon.status2 (Cmd_tryfaintmon :3244-3248).
  const fainted: number[] = []
  const switcherHpBefore = state.battlers[switcherId]?.mon.hp ?? 0
  applyDamage(state, switcherId, targetDamage, fainted, deps, attackerId, false, true, unmodelled)

  // trysetdestinybondtohappen (:7204), TrySetDestinyBondToHappen (battle_script_commands.c:10948-10954):
  // with gBattlerAttacker now the Pursuit user, a switching mon holding STATUS2_DESTINY_BOND takes the
  // attacker with it when it faints (Cmd_tryfaintmon, :3244-3248). Mirrors the inline Destiny Bond block
  // in the normal damage path below.
  const switcher = state.battlers[switcherId]
  const attackerAlive = state.battlers[attackerId]
  if (fainted.includes(switcherId) && switcher && attackerAlive && attackerAlive.mon.hp > 0 && hasFlag(switcher.mon.status2, STATUS2_DESTINY_BOND)) {
    const bondHp = attackerAlive.mon.hp
    clearRecurringNightmareRevive(state, attackerId, deps)
    clearRecurringNightmareRevive(state, switcherId, deps)
    applyDamage(state, attackerId, bondHp, fainted, deps, undefined, false, false, unmodelled)
  }
  if (switcherHpBefore > 0 && switcher?.mon.hp === 0) {
    // tryendneutralizinggas runs before cleareffectsonfaint in BattleScript_FaintTarget
    // (data/battle_scripts_1.s:6909-6910). applyDamage deferred it (deferFaintClear) so
    // the Destiny Bond block above could read the fainted switcher's status2 first; end
    // it now, after that handling, as Cmd_tryfaintmon does.
    tryEndNeutralizingGas(state, switcherId, deps, unmodelled)
    clearFaintedBattlerCrossLinks(state, switcherId, deps.dataContext)
    undoFormChange(state, switcherId & 1, switcher.partyIndex, false, deps.dataContext)
    if ((switcherId & 1) === B_SIDE_PLAYER) {
      undoMegaEvolution(state, B_SIDE_PLAYER, switcher.partyIndex, deps.dataContext)
    }
  }

  return { damage: targetDamage, fainted }
}

export function executeAction(
  state: BattleState,
  battlerId: number,
  action: ChosenAction | null,
  actionKind: 'USE_MOVE' | 'USE_ITEM' | 'SWITCH',
  index: number,
  order: TurnOrder,
  deps: TurnLoopDeps,
  /** BattleScript_ActionSwitch's `jumpifnopursuitswitchdmg` (:7202), resolved by the caller from the
   * foes' CHOSEN actions -- executeAction only receives this battler's own action. In pass order:
   * the RIGHT foe first, then the LEFT foe in doubles; just the LEFT foe in singles
   * (data/battle_scripts_1.s:7197-7209, src/battle_script_commands.c:11295-11307). */
  pursuit?: PursuitSwitchHit[] | null,
  /** HandleAction_Switch (battle_util.c:380): stale gBattlerAttacker from before this action. */
  staleAttackerId?: number,
): ActionOutcome {
  // ClearMiscTurnFlags (battle_util.c:727-731, :759, :779, :844, :859).
  state.myceliumMightMarker = false

  // HandleAction_UseMove:181-186 -- a battler that fainted earlier this turn
  // does not act. Its slot is still consumed; the action is simply finished.
  const blank: ActionOutcome = {
    turnOrderIndex: index,
    battlerId,
    action: actionKind,
    skippedBecauseFainted: false,
    battleOver: false,
    missed: false,
    targetId: null,
    targetDamage: null,
    attackerDamage: null,
    cancelledBy: null,
    confusionSelfHitDamage: null,
    statChanges: null,
    statusApplied: null,
    unmodelled: [],
    fainted: [],
  }

  // RunTurnActionsFunctions, battle_main.c:4654 -- `if (gBattleOutcome != 0)
  // gCurrentActionFuncId = B_ACTION_FINISHED;`, checked BEFORE the action
  // handler for this slot ever runs (so it takes priority over the
  // liveness check right below: a battler that is still alive but whose
  // opponent has no mons left does not act either). This batch's own
  // extension of the C's timing -- see outcome.ts's header and this
  // module's own header on "after each action's faints" -- means
  // state.battleOutcome can already be set here even in a case the literal
  // C would not have decided until later (checkteamslost is not called
  // after an ordinary move's tryfaintmon in the real game); that is a
  // deliberate simplification this batch's brief asks for, not an
  // oversight.
  if (state.battleOutcome) {
    return { ...blank, skippedBecauseFainted: false, battleOver: true }
  }

  // HandleAction_UseMove:181-186, battle_util.c:182-183 -- alive check has an exception
  // for extra attack explosions queued by abilities
  if (!isBattlerAlive(state, battlerId)) {
    const isExplosion =
      state.processingExtraAttacks &&
      Boolean(state.currentExtraAttack?.ability) &&
      deps.dataContext.move(action?.chosenMove?.id ?? '')?.effect === 'EFFECT_EXPLOSION'
    if (!isExplosion) {
      return { ...blank, skippedBecauseFainted: true, battleOver: false }
    }
  }

  // HandleAction_Switch, battle_util.c:378 -- runs in this slot, before any
  // USE_MOVE slot (SWITCH actions are grouped first by
  // setActionsAndBattlersTurnOrder; see performSwitchAction's own header).
  if (actionKind === 'SWITCH') {
    // BattleScript_ActionSwitch: `jumpifnopursuitswitchdmg` (:7202) runs BEFORE the switch-out. The C
    // does not skip BattleScript_DoSwitchOut when the hit faints the switching mon, so the switch runs
    // either way; the fainted mon's party slot is written with hp 0 and it is replaced by the incoming
    // mon in the same action (see REPORT.md).
    //
    // The candidates arrive in pass order (data/battle_scripts_1.s:7197-7209: `setmultihit 2` in
    // doubles makes pass 1 the RIGHT foe, `decrementmultihit` then makes pass 2 the LEFT foe).
    // Cmd_jumpifnopursuitswitchdmg tests `gBattleMons[gBattlerAttacker].hp` (the switcher) at the
    // start of every pass (:11310-11313), so a first hit that faints the switcher makes the second
    // pass fire nothing.
    const pursuitUnmodelled: string[] = []
    let pursuitDamage: number | null = null
    let pursuitRan = false
    const pursuitFainted: number[] = []
    for (const hit of pursuit ?? []) {
      if (state.battlers[battlerId]!.mon.hp === 0) break
      const result = runPursuitPreSwitchHit(state, battlerId, hit, order, deps, pursuitUnmodelled)
      pursuitRan = true
      if (result.damage !== null) pursuitDamage = (pursuitDamage ?? 0) + result.damage
      pursuitFainted.push(...result.fainted)
    }
    const switchUnmodelled = performSwitchAction(state, battlerId, deps, {
      undoFormChangeOf: staleAttackerId,
    })
    return {
      ...blank,
      skippedBecauseFainted: false,
      battleOver: false,
      ...(pursuitRan ? { targetId: battlerId, targetDamage: pursuitDamage, fainted: pursuitFainted } : {}),
      unmodelled: [...pursuitUnmodelled, ...switchUnmodelled],
    }
  }

  if (actionKind !== 'USE_MOVE' || !action || action.chosenMove === null) {
    return { ...blank, skippedBecauseFainted: false, battleOver: false }
  }

  const attackerBattler = state.battlers[battlerId]!
  // HandleAction_UseMove:255: if (BattlerHasAbility(gBattlerAttacker, ABILITY_MYCELIUM_MIGHT, FALSE)) gHitMarker |= HITMARKER_MYCELIUM_MIGHT
  state.myceliumMightMarker = battlerHasSimAbility(
    state,
    attackerBattler,
    'ABILITY_MYCELIUM_MIGHT',
    false,
    battlerId,
    false,
    deps.dataContext,
  )
  state.myceliumMightBattler = battlerId
  let targetId = action.target
  // The move this action actually performs. Encore can replace it at this battler's OWN
  // action, so every read of the chosen move below (PP, Follow Me, Torment, the canceller's
  // type lookups, the damage call) goes through this local rather than the SELECTION-time
  // `action`, which no longer describes what is used.
  let performedMove = action.chosenMove
  // HandleAction_UseMove:222-236 -- both Encore branches run at the battler's own action,
  // after the alive check at :176 and after every faster mover has acted. So an Encore landed
  // earlier THIS turn by a faster foe reaches this action even though selection
  // (battle_main.c:3689-3691) happened before the encore existed: the target keeps the move it
  // chose, but uses the encored one. Both branches re-derive gBattlerTarget with
  // GetMoveTarget(attacker, currentMove, 0) (:226, :236); that call reads the DYNAMIC target
  // flags and the Curse rule against the field as it stands NOW, so a faster foe that set
  // Psychic Terrain this turn changes an encored Expanding Force's flag to BOTH.
  //
  // Branch :217-219 (STATUS2_MULTIPLETURNS / STATUS2_RECHARGE with gLockedMoves) precedes both
  // and keeps the STORED gBattleStruct->moveTarget: such a battler's encore is left for
  // ENDTURN_ENCORE exactly as the C does. `usesLockedMove` is the same guard applyLockedMove
  // and applyEncore use. The C's two earlier branches are untouched too: :206-214 extra
  // attacks (state.processingExtraAttacks) and :215-219 noValidMoves, which the sim receives
  // as the chosen move MOVE_STRUGGLE.
  const usesLockedMove =
    attackerBattler.mon.hp !== 0 &&
    Boolean(state.lockedMoves[battlerId]) &&
    hasFlag(attackerBattler.mon.status2, STATUS2_MULTIPLETURNS | STATUS2_RECHARGE)
  const encore = attackerBattler.volatiles
  // moves[encoredMovePos]: the slot the encore points at, which Mimic / Sketch / Transform can
  // overwrite (:229-230's second test).
  const encoreSlotMove = encore.encoredMove ? attackerBattler.mon.moves[encore.encoredMovePos] : null
  let targetFromGetMoveTarget = action.targetFromGetMoveTarget === true
  if (
    !usesLockedMove &&
    !state.processingExtraAttacks &&
    performedMove.id !== 'MOVE_STRUGGLE' &&
    encore.encoredMove !== null &&
    encoreSlotMove !== null
  ) {
    // :221-225 -- the slot still holds the encored move: use it.
    // :228-235 -- it does not (overwritten): use the slot's move and end the encore. Both set
    // gCurrMovePos = gChosenMovePos = encoredMovePos; the slot itself is left holding whatever
    // is there now.
    const encorePos = encore.encoredMovePos
    const usedMoveId = encoreSlotMove === encore.encoredMove ? encore.encoredMove : encoreSlotMove
    if (encoreSlotMove !== encore.encoredMove) {
      encore.encoredMove = null
      encore.encoredMovePos = 0
      encore.encoreTimer = 0
    }
    // gChosenMovePos (:225, :231). The sim carries the selected slot in
    // state.chosenMovePositions, which the Cursed Body / Spiteful PP checks read as
    // gChosenMovePos (moveEnd.ts:2529, :2735); HandleAction_UseMove overwrites it here too.
    state.chosenMovePositions[battlerId] = encorePos
    performedMove = usedMoveId === action.chosenMove.id ? action.chosenMove : moveViewFor(action.chosenMove, usedMoveId, deps, state, battlerId)
    // :226 / :236 -- gBattlerTarget = gBattleStruct->moveTarget[battler] = GetMoveTarget(...).
    // Both Encore branches STORE the derived target, so the next turn's locked branch
    // (:217-219) reads it back. Without the store an encored charge turn would leave the
    // selection-time target in moveTarget -- a Wish choice (target USER, 0) followed by an
    // encored Fly would charge and then aim the release at its own user. getMoveTarget can
    // draw rng in a double (SetRandomTarget, :6334), so the derived id is reused, never called twice.
    targetId = getMoveTarget(state, battlerId, usedMoveId, deps)
    state.moveTarget[battlerId] = targetId
    targetFromGetMoveTarget = true
  }
  const unmodelled: string[] = []

  // One MOVEEND_ABILITIES (case 5) defender pass shared by every move-end exit below that never
  // reaches runMoveEnd's own case 5 (accuracy miss, Protect block, no living target, an attacker
  // that could not act, Sky Drop failure, preFail). In the C every one of those scripts ends in
  // `goto BattleScript_MoveEnd` (data/battle_scripts_1.s:2883-2885 `moveendall`), which runs case 5
  // (battle_script_commands.c:4527-4531; AbilityBattleEffects(ABILITYEFFECT_MOVE_END),
  // battle_util.c:4485-4489) with no damage gate, BEFORE the case 9/17 bookkeeping that
  // runMoveEndBookkeeping performs. Callers dispatch first, then bookkeep, and merge the result
  // into their ActionOutcome exactly as the status-move site (turn.ts:2673-2692) does.
  // `targetIdForDispatch === null` means the sim has no target at all; otherwise the C's
  // gBattlerTarget is the target the controller chose at SELECTION:
  // - Player (battle_controller_player.c:2385-2398): the Curse rule and the dynamic
  //   GetBattlerBattleMoveTargetFlags (battle_util.c:128-150) decide between self and the foe
  //   then -- `moveTarget & MOVE_TARGET_USER` -> gActiveBattler, else the opposing side -- and
  //   that id is stored in gBattleStruct->moveTarget[]. HandleAction_UseMove reads the STORED
  //   target back (battle_util.c:242) and does not re-read the flags, so the action's target is
  //   authoritative here: a type or weather change between selection and execution (a
  //   Trick-or-Treat adding GHOST before a non-Ghost Curse runs) does not move the dispatch.
  //   The sole exception is the MOVE_TARGET_ALLY re-check at execution, which re-reads dynamic
  //   flags and picks the live partner, else the attacker (battle_util.c:283-287).
  // - Opponent (battle_controller_opponent.c:1598-1601, 1625-1626): reads static gBattleMoves[].target,
  //   no Curse special case or dynamic flags; MOVE_TARGET_USER / USER_OR_SELECTED -> gActiveBattler.
  // Both controllers test the MOVE_TARGET_USER BIT, so USER, USER_OR_ALLY (USER|ALLY) and
  // ALL_BATTLERS (0x100|USER, include/constants/battle.h:499-501) all select the attacker, while
  // the opponent's mask additionally contains USER_OR_SELECTED. MOVE_TARGET_ALLY picks the live
  // partner, else the attacker (battle_util.c:283-287), on either side.
  const targetHasUserBit = (flag: string): boolean =>
    flag === 'USER' || flag === 'USER_OR_ALLY' || flag === 'ALL_BATTLERS'
  const resolveMoveEndDispatchTarget = (
    targetIdForDispatch: number,
    moveId: string,
    moveDataForDispatch: SimMoveData | undefined,
  ): number => {
    // executeAction already applied GetMoveTarget on the Encore path at the battler's
    // own action (battle_util.c:226, :236), including the dynamic flags and the Curse
    // rule, and `targetIdForDispatch` is that execution-time re-derivation; no controller
    // code runs after it before MOVEEND_ABILITIES (battle_script_commands.c:4527-4531).
    if (targetFromGetMoveTarget) return targetIdForDispatch
    const isPlayerSide = (battlerId & 1) === 0
    if (isPlayerSide) {
      // The stored selection target is authoritative (battle_util.c:242); only the ALLY
      // re-check reads flags again, and it does so with the move as it is being used now.
      const statusDeps: StatusDeps = { dataContext: deps.dataContext, grounding: deps.grounding }
      const moveTarget = getBattlerBattleMoveTargetFlags(state, battlerId, moveId, moveDataForDispatch, deps, statusDeps)
      if (moveTarget === 'ALLY') {
        const partner = battlerId ^ 2
        return isBattlerAlive(state, partner) ? partner : battlerId
      }
      return targetIdForDispatch
    }

    const moveTarget = moveDataForDispatch?.target ?? 'SELECTED'
    if (targetHasUserBit(moveTarget) || moveTarget === 'USER_OR_SELECTED') return battlerId
    if (moveTarget === 'ALLY') {
      const partner = battlerId ^ 2
      return isBattlerAlive(state, partner) ? partner : battlerId
    }
    return targetIdForDispatch
  }
  const dispatchDefenderMoveEnd = (
    targetIdForDispatch: number | null,
    moveId: string,
    chosenMoveId: string,
    moveDataForDispatch: SimMoveData | undefined,
    fainted: number[],
  ): { statChanges: StatChangeOutcome[]; statusApplied: StatusAppliedOutcome | null } => {
    if (targetIdForDispatch === null) return { statChanges: [], statusApplied: null }
    const res = dispatchMoveEndDefenderAbilities({
      state,
      attackerId: battlerId,
      targetId: resolveMoveEndDispatchTarget(targetIdForDispatch, moveId, moveDataForDispatch),
      moveId,
      chosenMoveId,
      moveData: moveDataForDispatch,
      targetDamage: 0,
      hpDealt: 0,
      noEffect: true,
      deps,
      unmodelled,
      fainted,
    })
    return { statChanges: res.statChanges, statusApplied: res.statusApplied }
  }

  // The two per-action hitmarker bits MOVEEND_NEXT_TARGET manipulates. The C clears both
  // between actions (RunTurnActionsFunctions, battle_main.c:4661-4667), so they are
  // closure-local here rather than state fields. `noPpDeduct` is HITMARKER_NO_PPDEDUCT,
  // which Cmd_ppreduce clears and consumes on its first call (:1465-1467); `noAttackString`
  // is HITMARKER_NO_ATTACKSTRING, on which Cmd_ppreduce returns without deducting (:1472)
  // and Cmd_attackcanceler skips its attacker-alive test (:1074).
  let noPpDeduct = false
  let noAttackString = false

  // MOVEEND_NEXT_TARGET's tail split (MoveEndContext.part). A BOTH / FOES_AND_ALLY move resets moveendState and re-enters the
  // effect script for every target but the last (:4806-4814), so cases 22-30 of Cmd_moveend run ONCE, after the last pass,
  // against the SUM in savedDmg (:4334-4342). `spreadDeferTail` switches the main runMoveEnd call to 'SPREAD_PASS';
  // `spreadTail` accumulates what the single 'SPREAD_TAIL' call needs; `spreadPassSerial` / `spreadTailEndSerial` say whether
  // the action's LAST pass was one that reached move-end at all (a miss, a Protect block and a cancellation return early).
  let spreadDeferTail = false
  // HITMARKER_OBEYS persists across the passes of a spread move: Cmd_attackcanceler sets it once
  // (:1146) and MoveValuesCleanUp (:3761-3769) does not clear it before the next target. Set after the
  // attacker's own ability-block checks (the :1093 MOVES_BLOCK gate runs before :1146) so a later
  // target blocked by an immunity ability still sees obeys=true and keeps lastMove as the move.
  let obeysMarker = false
  let spreadPassSerial = 0
  let spreadTailEndSerial = -1
  let spreadChangedItems: Map<number, string> | null = null
  type SpreadTailAccumulator = {
    targetId: number
    /** Sum of every pass's targetDamage (the sim's stand-in for gTurnStructs[attacker].damagedMons). */
    targetDamage: number
    /** Sum of every pass's gHpDealt -- gTurnStructs[attacker].savedDmg (:4335). */
    hpDealt: number
    noEffect: boolean
    moveEffect2: string | null
    isCriticalHit: boolean | undefined
    isSuperEffective: boolean | undefined
    resolvedMoveType: string | null | undefined
  }
  let spreadTail: SpreadTailAccumulator | null = null

  // battle_util.c:205-207, data/battle_scripts_1.s:4776: PP is not deducted for extra attacks
  // without movePos (Metronome) or under sleepTalk (Sleep Talk), or when noPpDeduct is set.
  const shouldDeductPp = () =>
    !state.processingExtraAttacks ||
    (Boolean(state.currentExtraAttack?.movePos) &&
      !state.battlers[battlerId]?.turn.sleepTalk &&
      !state.currentExtraAttack?.noPpDeduct)

  // Cmd_ppreduce (battle_script_commands.c:1460-1500) has no "already deducted" state: only
  // HITMARKER_NO_PPDEDUCT skips it, once. A script that reaches ppreduce twice (Gastro Acid's
  // failure into BattleScript_EffectPoison, Assist's ppreduce before jumptocalledmove) deducts twice.
  const performPpDeduct = () => {
    // :1465-1467 -- HITMARKER_NO_PPDEDUCT short-circuits and is cleared by this very call.
    if (noPpDeduct) {
      noPpDeduct = false
      return
    }
    // :1472 -- HITMARKER_NO_ATTACKSTRING returns without deducting (BOTH's second pass).
    if (noAttackString) return
    // Cmd_ppreduce charges the move actually used (gCurrentMove), i.e. the encore swap.
    if (shouldDeductPp()) {
      deductPp(state, battlerId, performedMove.id, performedMove.effect, unmodelled, deps)
    }
  }

  // Target selection: IsAffectedByFollowMe (src/battle_util.c:118-126, 263-265, 6365-6366, 6395-6396)
  const initialMoveData = deps.dataContext.move(performedMove.id)
  const defSide = (battlerId & 1) ^ 1
  const isSingleTargetMove = initialMoveData?.target === 'SELECTED' || initialMoveData?.target === 'RANDOM'
  if (
    isSingleTargetMove &&
    isAffectedByFollowMe(state, battlerId, defSide, performedMove.id, deps) &&
    (battlerId & 1) !== (state.sides[defSide].timers.followmeTarget & 1)
  ) {
    targetId = state.sides[defSide].timers.followmeTarget
  }

  // Torment move restriction (battle_util.c:1443-1452, 1641-1642).
  // In C, Torment prevents selecting lastMove during move selection; when
  // evaluated directly at action execution, gap the unmodelled restriction.
  if (
    hasFlag(attackerBattler.mon.status2, STATUS2_TORMENT) &&
    performedMove.id === attackerBattler.lastMove &&
    attackerBattler.lastMove !== 'MOVE_STRUGGLE'
  ) {
    unmodelled.push(
      `battler ${battlerId}: Torment move restriction (battle_util.c:1443-1452) is not enforced at selection time`,
    )
  }

  // Cmd_attackcanceler, battle_script_commands.c:1046-1081 -- runs BEFORE any
  // target-liveness consideration, matching the C: AtkCanceller_UnableToUseMove
  // only ever tests the ATTACKER's own state (status1/status2/abilities), so a
  // sleeping/frozen/paralysed/flinched/confused/loafing attacker is cancelled
  // even when its target has already fainted this turn.
  // attackerHoldEffect: attackCanceller.ts's own CANCELLER_MULTIHIT_MOVES
  // needs GetBattlerHoldEffect (battle_util.c:3586) for the Loaded Dice
  // check, same item-lookup precedent as accuracyBridge.ts's
  // attackerHoldEffect.
  const attackerMon = state.battlers[battlerId]?.mon
  const attackerHoldEffect = attackerMon?.itemId ? (deps.dataContext.item(attackerMon.itemId)?.resolvedHoldEffect ?? null) : null
  // Cmd_attackcanceler's GET_MOVE_TYPE (battle_script_commands.c:1048) is the same
  // answer Camouflage re-derives at :1232: CalculateMoveDamageAndEffectiveness writes
  // the type2 pick into dynamicMoveType (:1048-1056, battle_util.c:7775-7785), and
  // GetMoveTypeInternal is that same function's answer when there is no type2. Three
  // canceller sites read it -- CANCELLER_POWDER_STATUS (:3468-3480),
  // GetParentalBondType (:1084) and the primal-weather fizzle (:1058-1068) -- so
  // resolve it only when one of them can read it: the powder check needs
  // STATUS2_POWDER, and the parental-bond setup needs multiHitCounter still zero (its
  // own guard) on a move IsMoveAffectedByParentalBond can accept (a STATUS move fails
  // its first check, :13165) AND an attacker ability bearing an onParentalBond hook --
  // GetParentalBondType loops the attacker's slots and returns null when none has one
  // (dispatchCalc.ts computeParentalBondTrigger), so without such a slot nothing can
  // read this answer. The primal check reads it under either strong weather and a
  // nonzero-power move (its own two guards). Anything else leaves the parameter
  // undefined, keeping the extra evaluation and its notes off every action that cannot
  // read the type.
  const attackerCanBondTrigger = [
    attackerBattler.mon.abilities.ability,
    ...attackerBattler.mon.abilities.innates,
  ].some((id) => {
    const entry = id ? lookupAbility(id) : undefined
    return !!entry && !isUnmodelled(entry) && !!entry.onParentalBond
  })
  const moveCanReachParentalBond =
    !attackerBattler.turn.multiHitCounter &&
    initialMoveData !== undefined &&
    initialMoveData.split !== 'STATUS' &&
    attackerCanBondTrigger
  // The same GET_MOVE_TYPE answer, resolved only where a reader can see it. It is a
  // local function because a move called by another move re-runs attackcanceler with
  // its own gCurrentMove, and that path resolves its own type (runMovePipeline).
  const resolveCancellerMoveType = (
    moveId: string,
    moveTargetId: number | null,
    moveData: SimMoveData | undefined,
  ): string | null | undefined => {
    const type2Pick =
      moveData?.type2 && moveTargetId !== null && deps.damage.typeEffectiveness
        ? deps.damage.typeEffectiveness(state, battlerId, moveTargetId, moveId)
        : null
    if (type2Pick) unmodelled.push(...type2Pick.unmodelled)
    if (type2Pick?.effectiveMoveType) return type2Pick.effectiveMoveType.replace(/^TYPE_/, '')
    if (deps.damage.moveType) {
      const resolved = deps.damage.moveType(state, battlerId, moveTargetId ?? battlerId, moveId)
      unmodelled.push(...resolved.unmodelled)
      return resolved.moveType === null ? null : resolved.moveType.replace(/^TYPE_/, '')
    }
    return undefined
  }
  // Cmd_attackcanceler's primal-weather branch, battle_script_commands.c:1058-1068:
  //
  //   if (moveType == TYPE_FIRE && (gBattleWeather & WEATHER_RAIN_PRIMAL) &&
  //       WEATHER_HAS_EFFECT && gBattleMoves[gCurrentMove].power) {
  //       BattleScriptCall(BattleScript_PrimordialSeaFizzlesOutFireTypeMoves);
  //       CancelMultiTurnMoves(gBattlerAttacker);
  //       return;
  //   }
  //   if (moveType == TYPE_WATER && (gBattleWeather & WEATHER_SUN_PRIMAL) && ...) { ... }
  //
  // This runs BEFORE every AtkCanceller_UnableToUseMove check (:1081), so a sleeping
  // Fire user gets the fizzle script and its sleep counter does not move. Both scripts
  // (data/battle_scripts_1.s:9903-9926) are `accuracycheck
  // BattleScript_PrintMoveMissed, ACC_CURR_MOVE` / attackstring / ppreduce / message /
  // MoveEnd; the miss branch (:3092-3101) runs the same attackstring and ppreduce, so
  // either roll spends PP and deals no damage. HITMARKER_OBEYS is only set at :1146,
  // after this return, so case 17 records lastMove = 0xFFFF.
  //
  // `resolveType` is a thunk so the executeAction call site reuses the answer the guard
  // above already computed, and the called-move call site resolves its own.
  const primalWeatherFizzle = (
    moveId: string,
    chosenMoveId: string,
    moveTargetId: number | null,
    targetActed: boolean,
    resolveType: () => string | null | undefined,
    obeys: boolean,
  ): ActionOutcome | null => {
    const moveData = deps.dataContext.move(moveId)
    if (!moveData?.power) return null
    if (!hasFlag(state.field.weather, WEATHER_RAIN_PRIMAL | WEATHER_SUN_PRIMAL)) return null
    if (!weatherHasEffect(state, deps.grounding)) return null
    if (moveTargetId === null) return null
    const resolvedType = resolveType()
    const fizzles =
      (resolvedType === 'FIRE' && hasFlag(state.field.weather, WEATHER_RAIN_PRIMAL)) ||
      (resolvedType === 'WATER' && hasFlag(state.field.weather, WEATHER_SUN_PRIMAL))
    if (!fizzles) return null

    // :1060/:1066 -- CancelMultiTurnMoves runs before the script reaches accuracycheck.
    cancelMultiTurnMoves(attackerBattler, state)
    // Cmd_accuracycheck's JumpIfMoveAffectedByProtect(move) (:1422, body :1240-1249) runs
    // BEFORE GetTotalAccuracy and the Random() draw. The fizzle script's first opcode is
    // the same `accuracycheck`, so a Protect user blocks it, and the jump goes to
    // BattleScript_PrintMoveMissed (data/battle_scripts_1.s:3092-3101), which still runs
    // attackstring and ppreduce; no Anticipation check and no accuracy draw happen.
    // `JumpIfMoveAffectedByProtect` does NOT set touchedProtectLike: the only assignment is
    // Cmd_attackcanceler's tail (:1198-1201), and the fizzle returned at :1061/:1067 before
    // reaching it and never resumes attackcanceler (both scripts `goto BattleScript_MoveEnd`,
    // :9910/:9926). So MOVEEND_PROTECT_LIKE_EFFECT (:4343-4347) sees the flag clear and does
    // nothing -- no Baneful Bunker poison, Spiky Shield damage, stat drop or bleed.
    const protectType = isBattlerProtected(state, battlerId, moveTargetId, moveId, targetActed, deps, unmodelled)
    if ((protectType & ProtectType.PROTECT_BLOCK) !== 0) {
      performPpDeduct()
      const protectDispatch = dispatchDefenderMoveEnd(moveTargetId, moveId, chosenMoveId, moveData, [])
      runMoveEndBookkeeping({
        state,
        attackerId: battlerId,
        targetId: moveTargetId,
        currentMoveId: moveId,
        chosenMoveId,
        deps,
        noEffect: true,
        moveFailed: false,
        obeys,
        attackStringPrinted: !noAttackString,
        fainted: [],
      })
      const protectStatChanges = protectDispatch.statChanges
      return {
        turnOrderIndex: index,
        battlerId,
        action: actionKind,
        skippedBecauseFainted: false,
        battleOver: false,
        missed: true,
        targetId: moveTargetId,
        targetDamage: null,
        attackerDamage: null,
        cancelledBy: null,
        confusionSelfHitDamage: null,
        statChanges: protectStatChanges.length > 0 ? protectStatChanges : null,
        statusApplied: protectDispatch.statusApplied,
        unmodelled,
        fainted: [],
      }
    }
    // Cmd_accuracycheck, :1398-1447, exactly as the normal path (:4599+).
    const { inputs, gaps } = buildAccuracyInputs(state, battlerId, moveTargetId, moveId, targetActed, deps)
    unmodelled.push(...gapsToUnmodelled(gaps))
    const accResult = getTotalAccuracy(inputs)
    unmodelled.push(...gapsToUnmodelled(accResult.gaps))
    // :1383-1384 -- the Micle Berry is consumed before the roll.
    if (state.battlers[battlerId]?.round.usedMicleBerry) {
      state.battlers[battlerId]!.round.usedMicleBerry = false
    }
    // :1427-1432 -- Anticipation's miss branch is an `else if`, so it skips the draw.
    // :1433 -- (Random() % 100) >= accuracy. Cmd_accuracycheck itself sets
    // MOVE_RESULT_MISSED on a miss (:1430), and MOVE_RESULT_NO_EFFECT includes it
    // (include/constants/battle.h:389); a hit carries no move-result flag. Either branch
    // reaches BattleScript_MoveEnd with no damage.
    const fizzleAnticipationMissed = tryAnticipationMiss(
      state,
      battlerId,
      moveTargetId,
      moveId,
      accResult.accuracy,
      deps,
      unmodelled,
    )
    // :1433-1436 -- only the random-roll miss arms Blunder Policy (the `else if` skips the
    // draw, and therefore the arming write, when Anticipation answered first).
    const fizzleRollMissed = !fizzleAnticipationMissed && state.rng.random16() % 100 >= accResult.accuracy
    if (fizzleRollMissed) armBlunderPolicy(state, battlerId, deps)
    const fizzleMissed = fizzleAnticipationMissed || fizzleRollMissed
    // The script's own ppreduce (:9907 Desolate Land, :9923 Primordial Sea), after
    // accuracycheck on both paths.
    performPpDeduct()

    // After a passed accuracy check, Cmd_accuracycheck's JumpIfMoveFailed (:1445-1447,
    // body :1212-1228) runs ABILITYEFFECT_ABSORBING on the target (battle_util.c:4422-4481).
    // Water Absorb still heals 1/4 max HP, Flash Fire still sets its boost, etc. A miss
    // sets MOVE_RESULT_MISSED before JumpIfMoveFailed, whose first branch returns on
    // MOVE_RESULT_NO_EFFECT -- so no absorb on a miss. The absorb path spends PP once
    // (BattleScript_PPReduce, battle_util.c:4481) and then BattleScript_AfterAbsorbEffect
    // (data/battle_scripts_1.s:10038-10042) sets MOVE_RESULT_DOESNT_AFFECT_FOE and jumps
    // to MoveEnd, so the outer ppreduce above already covered the single deduction.
    let absorbingAbility: string | null = null
    let absorbStatChanges: StatChangeOutcome[] = []
    if (!fizzleMissed) {
      // battle_util.c:4342 GET_MOVE_TYPE reads dynamicMoveType, which Cmd_attackcanceler
      // wrote with the type2 pick (battle_script_commands.c:1052-1056); the fizzle gated on
      // that same type, so the absorbing check must test it too, not the primary type.
      absorbingAbility = getStatusMoveAbsorbingAbility(state, battlerId, moveTargetId, moveId, deps, resolvedType ?? undefined)
      if (absorbingAbility) {
        const absorbOutcome = applyAbsorbEffect({
          state,
          attackerId: battlerId,
          targetId: moveTargetId,
          absorbingAbility,
          moveId,
          deps,
          unmodelled,
        })
        absorbStatChanges = absorbOutcome.statChanges
      }
    }

    const fizzleDispatch = dispatchDefenderMoveEnd(moveTargetId, moveId, chosenMoveId, moveData, [])
    // BattleScript_MoveEnd -> moveendall (:2883-2885). case 17 writes lastMove/lastResultingMove
    // = 0xFFFF and lastLandedMove = 0xFFFF when OBEYS is clear (the canceller returned
    // before :1146), and records gChosenMove/gCurrentMove when the called-move path
    // inherited OBEYS; case 21 still records the attempted move. Neither script sets
    // MOVE_RESULT_FAILED; only the accuracy roll's MISSED flag or the absorb path's
    // DOESNT_AFFECT_FOE applies.
    runMoveEndBookkeeping({
      state,
      attackerId: battlerId,
      targetId: moveTargetId,
      currentMoveId: moveId,
      chosenMoveId,
      deps,
      noEffect: fizzleMissed || absorbingAbility !== null,
      moveFailed: false,
      obeys,
      // Cmd_attackstring (:1450-1457) skips and leaves ATTACKSTRING_PRINTED clear when
      // HITMARKER_NO_ATTACKSTRING is set (a BOTH move's second pass).
      attackStringPrinted: !noAttackString,
      fainted: [],
    })
    const statChanges = [...absorbStatChanges, ...fizzleDispatch.statChanges]
    return {
      turnOrderIndex: index,
      battlerId,
      action: actionKind,
      skippedBecauseFainted: false,
      battleOver: false,
      missed: true,
      targetId: moveTargetId,
      targetDamage: null,
      attackerDamage: null,
      cancelledBy: null,
      confusionSelfHitDamage: null,
      statChanges: statChanges.length > 0 ? statChanges : null,
      statusApplied: fizzleDispatch.statusApplied,
      unmodelled,
      fainted: [],
    }
  }
  const primalWeatherCouldFizzle =
    hasFlag(state.field.weather, WEATHER_RAIN_PRIMAL | WEATHER_SUN_PRIMAL) && (initialMoveData?.power ?? 0) !== 0
  let cancellerResolvedMoveType: string | null | undefined
  if (
    hasFlag(attackerMon?.status2 ?? 0, STATUS2_POWDER) ||
    moveCanReachParentalBond ||
    primalWeatherCouldFizzle
  ) {
    cancellerResolvedMoveType = resolveCancellerMoveType(performedMove.id, targetId, initialMoveData)
  }
  // fizzleTargetHasActedThisTurn is the same fact runMovePipeline derives at :4246.
  const fizzleTargetIndex = targetId === null ? -1 : order.battlerByTurnOrder.indexOf(targetId)
  const fizzleTargetHasActedThisTurn = fizzleTargetIndex >= 0 && fizzleTargetIndex < index
  const primalFizzle = primalWeatherFizzle(
    performedMove.id,
    performedMove.id,
    targetId,
    fizzleTargetHasActedThisTurn,
    () => cancellerResolvedMoveType,
    // The top-level canceller returns before HITMARKER_OBEYS is set (:1146).
    false,
  )
  if (primalFizzle) return primalFizzle
  const cancelResult = runAttackCanceller(
    state,
    battlerId,
    targetId,
    performedMove.id,
    deps.dataContext.move(performedMove.id),
    unmodelled,
    attackerHoldEffect,
    deps.grounding,
    performedMove,
    deps.dataContext,
    cancellerResolvedMoveType,
  )
  if (cancelResult.cancelledBy) {
    // CANCELLER_POWDER_MOVE jumps to BattleScript_PowderMoveNoEffect (battle_util.c:3459-3461) and
    // CANCELLER_POWDER_STATUS to BattleScript_MoveUsedPowder (battle_util.c:3474-3476). Those are
    // the two canceller scripts that still run attackstring and ppreduce (data/battle_scripts_1.s:
    // 8708-8709 and 8772). Every other cancel script goes straight to MoveEnd, so these are the
    // only cancelledBy values that spend PP.
    if (cancelResult.cancelledBy === 'POWDER' || cancelResult.cancelledBy === 'POWDER_STATUS') performPpDeduct()
    let confusionSelfHitDamage = cancelResult.confusionSelfHitDamage
    let attackerDamage = confusionSelfHitDamage
    const cancelFainted: number[] = []
    if (cancelResult.cancelledBy === 'CONFUSION') {
      // BattleScript_MoveUsedIsConfused (data/battle_scripts_1.s): datahpupdate BS_ATTACKER, tryfaintmon BS_ATTACKER.
      // Power is 80 with an opposing Cosmic Daze, else 40 (battle_util.c:3376-3378).
      const power = isAbilityAliveOnOpposingSide(state, battlerId, 'ABILITY_COSMIC_DAZE', deps.dataContext) ? 80 : 40
      const selfHit = deps.damage.confusionSelfHit?.(state, battlerId, power)
      if (selfHit && selfHit.damage !== null) {
        unmodelled.push(...selfHit.unmodelled)
        confusionSelfHitDamage = selfHit.damage
        attackerDamage = selfHit.damage
        applyDamage(state, battlerId, selfHit.damage, cancelFainted, deps, undefined, false, false, unmodelled)
      } else {
        unmodelled.push(
          "CANCELLER_CONFUSED's self-hit damage (CalculateMoveDamage MOVE_NONE, battle_util.c:3376-3378, power 40 or 80 with an opposing Cosmic Daze) is not modelled; no HP was removed from the attacker",
        )
      }
    } else if (cancelResult.cancelledBy === 'POWDER_STATUS') {
      // battle_util.c:3473-3474: `gBattleMoveDamage = BATTLER_HAS_MAGIC_GUARD(attacker) ? 0 : maxHP / 4`,
      // then BattleScript_MoveUsedPowder's healthbarupdate/datahpupdate (data/battle_scripts_1.s:8780-8783).
      const attackerBattler = state.battlers[battlerId]!
      const powderDamage = isMagicGuardProtected(state, attackerBattler, deps.dataContext) ? 0 : Math.trunc(attackerBattler.mon.maxHp / 4)
      attackerDamage = powderDamage
      applyDamage(state, battlerId, powderDamage, cancelFainted, deps, undefined, false, false, unmodelled)
    }
    // Every canceller script reaches BattleScript_MoveEnd: MoveUsedIsAsleep (:8594-8598), IsFrozen
    // (:8682-8687), MustRecharge (:4538-4541), Flinched (:8725-8731), IsDisabled (:7651-7655),
    // HealBlockPrevents (:8178-8182), GravityPrevents (:8165-8169), IsTaunted (:8083-8087),
    // IsImprisoned (:8294-8298), IsParalyzed (:8700-8706), IsThroatChopPrevented (:8096-8100),
    // PsychicTerrainPrevents (:10143-10147), PowderMoveNoEffect (:8707-8737), MoveUsedPowder
    // (:8771-8785), SkyDropInAir (:5782-5785), ButItFailed for Quick Guard (:5942-5946), and the
    // Truant loafing script's `moveendto MOVEEND_NEXT_TARGET` (:10678-10688, which includes case 5).
    // That pass runs on the selected target, except for a confusion self-hit: battle_util.c:3388
    // sets `gRoundStructs[gBattlerAttacker].confusionSelfDmg = TRUE`, and the MOVEEND_ABILITIES
    // case (battle_script_commands.c:4529) is guarded by
    // `REQUIRE_NOT(!gProcessingExtraAttacks && ...confusionSelfDmg)`, i.e. `if (...) break;`
    // (include/global.h:56-57). A self-hit therefore skips MOVEEND_ABILITIES entirely -- no
    // defender ability runs, on the attacker or on the target. 'CONFUSION' here is only the
    // self-hit: the "confused no more" and "acted through" branches return NO_CANCEL
    // (attackCanceller.ts:674 and :685).
    // Result flags carried by the canceller script, computed before the move-end cases that read them:
    // - POWDER (data/battle_scripts_1.s:8722) and POWDER_STATUS (:8788) set MOVE_RESULT_FAILED,
    // - QUICK_GUARD's BattleScript_ButItFailed sets MOVE_RESULT_FAILED (:5945),
    // - TRUANT sets only MOVE_RESULT_MISSED (battle_util.c CANCELLER_TRUANT),
    // - BIDE has two meanings (attackCanceller.ts CANCELLER_BIDE): BattleScript_BideStoringEnergy
    //   (:7511-7514) is a normal cancel; BattleScript_BideNoEnergyToAttack (:7540-7546) re-runs
    //   attackcanceler (OBEYS set) and then ButItFailed, so obeys=true with moveFailed+noEffect and no
    //   attackstring. STATUS2_BIDE is zero only after the latter.
    const bideNoEnergy = cancelResult.cancelledBy === 'BIDE' && !hasFlag(attackerBattler.mon.status2, STATUS2_BIDE)
    const setsFailedFlag =
      cancelResult.cancelledBy === 'POWDER' ||
      cancelResult.cancelledBy === 'POWDER_STATUS' ||
      cancelResult.cancelledBy === 'QUICK_GUARD'
    // noEffect is MOVE_RESULT_NO_EFFECT (MOVE_RESULT_FAILED | MISSED | DOESNT_AFFECT_FOE,
    // include/constants/battle.h:389). Case 4 and the case 9/17/30 bookkeeping below read it.
    const cancelNoEffect = setsFailedFlag || cancelResult.cancelledBy === 'TRUANT' || bideNoEnergy
    // Case 4: MOVEEND_DANCER (:4854-4879) runs before case 5. Most canceller scripts leave
    // gMoveResultFlags clear, so a dance move still gets copied; the confusion self-hit skips the case
    // through its REQUIRE_NOT guard (:4856). The target is the same dispatch target case 5 uses.
    if (cancelResult.cancelledBy !== 'CONFUSION' && targetId !== null) {
      runMoveEndDancer(
        state,
        battlerId,
        resolveMoveEndDispatchTarget(targetId, performedMove.id, deps.dataContext.move(performedMove.id)),
        performedMove.id,
        deps.dataContext.move(performedMove.id),
        cancelNoEffect,
        deps,
        unmodelled,
      )
    }
    const cancelDispatch =
      cancelResult.cancelledBy === 'CONFUSION'
        ? { statChanges: [] as StatChangeOutcome[], statusApplied: null as StatusAppliedOutcome | null }
        : dispatchDefenderMoveEnd(
            targetId,
            performedMove.id,
            performedMove.id,
            deps.dataContext.move(performedMove.id),
            cancelFainted,
          )
    // Every canceller script jumps to BattleScript_MoveEnd, whose `moveendall` (data/battle_scripts_1.s:
    // 2883-2885) walks Cmd_moveend through cases 9/17/18/21/30. OBEYS is clear for every canceller (each
    // returns before battle_script_commands.c:1146), so obeys=false: case 17 writes lastMove/lastResultingMove
    // = 0xFFFF (:4760-4767), suppresses Mirror Move (:4775) and the landed-move write, and case 9's Choice
    // lock is gated off (:4550). Result flags come from the script each branch jumped to: the POWDER,
    // POWDER_STATUS, QUICK_GUARD, TRUANT and BIDE values are folded into cancelNoEffect above.
    // TRUANT's script ends in `moveendto MOVEEND_NEXT_TARGET` (:10678-10688), stopping before case 21 and
    // case 30, which is why it also passes recordLastUsedMove/clearBits false.
    runMoveEndBookkeeping({
      state,
      attackerId: battlerId,
      // CANCELLER_CONFUSED sets gBattlerTarget = gBattlerAttacker (battle_util.c), so a self-hit's
      // case 17/18 target is the attacker itself.
      targetId: cancelResult.cancelledBy === 'CONFUSION' ? battlerId : targetId,
      currentMoveId: performedMove.id,
      chosenMoveId: performedMove.id,
      deps,
      noEffect: cancelNoEffect,
      moveFailed: setsFailedFlag || bideNoEnergy,
      obeys: bideNoEnergy,
      attackStringPrinted: cancelResult.cancelledBy === 'POWDER' || cancelResult.cancelledBy === 'POWDER_STATUS',
      recordLastUsedMove: cancelResult.cancelledBy !== 'TRUANT',
      clearBits: cancelResult.cancelledBy !== 'TRUANT',
      fainted: cancelFainted,
    })
    return {
      turnOrderIndex: index,
      battlerId,
      action: actionKind,
      skippedBecauseFainted: false,
      battleOver: false,
      missed: false,
      targetId,
      targetDamage: null,
      attackerDamage,
      cancelledBy: cancelResult.cancelledBy,
      confusionSelfHitDamage,
      statChanges: cancelDispatch.statChanges.length > 0 ? cancelDispatch.statChanges : null,
      statusApplied: cancelDispatch.statusApplied,
      unmodelled,
      fainted: cancelFainted,
    }
  }

  let deferredPreFaintClear = false
  const flushDeferredPreFaintClear = (): void => {
    if (!deferredPreFaintClear) return
    deferredPreFaintClear = false
    // tryfaintmon BS_ATTACKER runs here, after the target loop / on a miss. Its faint
    // script ends Neutralizing Gas before cleareffectsonfaint (data/battle_scripts_1.s:
    // 6890-6891); applyDamage deferred that so the pre-accuracy self-KO kept the field
    // flag set through damagecalc and seteffectwithchance.
    tryEndNeutralizingGas(state, battlerId, deps, unmodelled)
    clearFaintedBattlerCrossLinks(state, battlerId, deps.dataContext)
    const atk = state.battlers[battlerId]
    if (atk) {
      undoFormChange(state, battlerId & 1, atk.partyIndex, false, deps.dataContext)
      if ((battlerId & 1) === B_SIDE_PLAYER) {
        undoMegaEvolution(state, B_SIDE_PLAYER, atk.partyIndex, deps.dataContext)
      }
    }
  }

  const runMovePipeline = (
    currentMove: TurnOrderMoveView,
    chosenMove: TurnOrderMoveView,
    currentTargetId: number | null,
    isCalledJump: boolean,
  ): ActionOutcome => {
    let currentChosenMoveId = chosenMove.id
    const moveData = deps.dataContext.move(currentMove.id)
    const moveFlags = moveData?.flags

    // A called move re-runs attackcanceler (the C's `jumptocalledmove` returns to the
    // called move's own script, whose first opcode is `attackcanceler`), so the primal
    // weather check belongs here too, ahead of the ABILITYEFFECT_MOVES_BLOCK below.
    if (isCalledJump) {
      const calledTargetIndex = currentTargetId === null ? -1 : order.battlerByTurnOrder.indexOf(currentTargetId)
      const calledTargetHasActed = calledTargetIndex >= 0 && calledTargetIndex < index
      const calledFizzle = primalWeatherFizzle(
        currentMove.id,
        currentChosenMoveId,
        currentTargetId,
        calledTargetHasActed,
        () => resolveCancellerMoveType(currentMove.id, currentTargetId, moveData),
        // Cmd_jumptocalledmove (:5907-5914) does not clear HITMARKER_OBEYS, which the
        // calling move's attackcanceler set at :1146; case 17 must write
        // gChosenMove/gCurrentMove rather than 0xFFFF (:4748-4752).
        isCalledJump,
      )
      if (calledFizzle) return calledFizzle
    }

    // Cmd_attackcanceler: AbilityBattleEffects(ABILITYEFFECT_MOVES_BLOCK, ...) (src/battle_script_commands.c:1093-1097)
    if (currentMove.split === 'STATUS' && currentTargetId !== null) {
      const block = evaluateAbilityMoveBlock(state, battlerId, currentTargetId, currentMove.id, deps, 'STATUS', {
        resolvedType: currentMove.resolvedType,
        moveView: currentMove,
      })
      if (block.blocked) {
        // battle_util.c:4419: an immunity block sets HITMARKER_NO_PPDEDUCT when the attacker is
        // mid multi-turn move (STATUS2_MULTIPLETURNS), so the block script's ppreduce
        // (data/battle_scripts_1.s:10117) skips. Read the flag before cancelMultiTurnMoves
        // (statusEffects.ts:744) clears STATUS2_MULTIPLETURNS.
        const duringMultiTurn = hasFlag(attackerBattler.mon.status2, STATUS2_MULTIPLETURNS)
        if (!duringMultiTurn) performPpDeduct()
        cancelMultiTurnMoves(attackerBattler, state)
        attackerBattler.round.attackCancelled = true
        // :1093 is before OBEYS (:1146). A called move re-runs attackcanceler with OBEYS already set by
        // the outer move; a spread move's later target sees the marker the first pass set.
        // moveFailed/noEffect: SoundproofProtected / RadianceProtected set MOVE_RESULT_DOESNT_AFFECT_FOE
        // (data/battle_scripts_1.s:10122, :10130), DarkTypePreventsPrankster sets MOVE_RESULT_NO_EFFECT
        // (:11396), but DazzlingProtected sets none (:10134-10141).
        // Case 4: MOVEEND_DANCER (:4854-4879) runs before case 5. A block script that sets no result flag
        // (Dazzling) still lets a dance move be copied; the others skip it. The target is the case-5 target.
        runMoveEndDancer(
          state,
          battlerId,
          resolveMoveEndDispatchTarget(currentTargetId, currentMove.id, moveData),
          currentMove.id,
          moveData,
          !block.dazzling,
          deps,
          unmodelled,
        )
        // Case 5: MOVEEND_ABILITIES (:4527-4531); the status block never had this pass before.
        const blockDispatch = dispatchDefenderMoveEnd(currentTargetId, currentMove.id, currentChosenMoveId, moveData, [])
        runMoveEndBookkeeping({
          state,
          attackerId: battlerId,
          targetId: currentTargetId,
          currentMoveId: currentMove.id,
          chosenMoveId: currentChosenMoveId,
          deps,
          noEffect: !block.dazzling,
          moveFailed: !block.dazzling,
          obeys: isCalledJump || obeysMarker,
          fainted: [],
        })
        return {
          turnOrderIndex: index,
          battlerId,
          action: actionKind,
          skippedBecauseFainted: false,
          battleOver: false,
          missed: true,
          targetId: currentTargetId,
          targetDamage: null,
          attackerDamage: null,
          cancelledBy: null,
          confusionSelfHitDamage: null,
          statChanges: blockDispatch.statChanges.length > 0 ? blockDispatch.statChanges : null,
          statusApplied: blockDispatch.statusApplied,
          unmodelled,
          fainted: [],
        }
      }
    }

    // The same ABILITYEFFECT_MOVES_BLOCK check applies to damaging moves: it runs at :1093, before the
    // PP-less check and before the accuracy roll, so a blocked move draws no accuracy or secondary RNG.
    // A spread move's passes defer their tail accounting, so leave those on the existing path (reported
    // in REPORT.md).
    if (currentMove.split !== 'STATUS' && currentTargetId !== null && !spreadDeferTail) {
      const block = evaluateAbilityMoveBlock(state, battlerId, currentTargetId, currentMove.id, deps, currentMove.split, {
        resolvedType: currentMove.resolvedType,
        moveView: currentMove,
      })
      if (block.blocked) {
        // battle_util.c:4419: an immunity block sets HITMARKER_NO_PPDEDUCT when the attacker is
        // mid multi-turn move (STATUS2_MULTIPLETURNS), so the block script's ppreduce
        // (data/battle_scripts_1.s:10117) skips. Read the flag before cancelMultiTurnMoves
        // (statusEffects.ts:744) clears STATUS2_MULTIPLETURNS.
        const duringMultiTurn = hasFlag(attackerBattler.mon.status2, STATUS2_MULTIPLETURNS)
        if (!duringMultiTurn) performPpDeduct()
        cancelMultiTurnMoves(attackerBattler, state)
        attackerBattler.round.attackCancelled = true
        // Cases 0-8 still run in the C; the on-hit defender pass is case 5.
        // Case 4: MOVEEND_DANCER (:4854-4879) runs before case 5; the block's result flags decide the copy.
        runMoveEndDancer(
          state,
          battlerId,
          resolveMoveEndDispatchTarget(currentTargetId, currentMove.id, moveData),
          currentMove.id,
          moveData,
          !block.dazzling,
          deps,
          unmodelled,
        )
        const blockDispatch = dispatchDefenderMoveEnd(currentTargetId, currentMove.id, currentChosenMoveId, moveData, [])
        runMoveEndBookkeeping({
          state,
          attackerId: battlerId,
          targetId: currentTargetId,
          currentMoveId: currentMove.id,
          chosenMoveId: currentChosenMoveId,
          deps,
          noEffect: !block.dazzling,
          moveFailed: !block.dazzling,
          obeys: isCalledJump || obeysMarker,
          fainted: [],
        })
        return {
          turnOrderIndex: index,
          battlerId,
          action: actionKind,
          skippedBecauseFainted: false,
          battleOver: false,
          missed: false,
          targetId: currentTargetId,
          targetDamage: 0,
          attackerDamage: null,
          cancelledBy: null,
          confusionSelfHitDamage: null,
          statChanges: blockDispatch.statChanges.length > 0 ? blockDispatch.statChanges : null,
          statusApplied: blockDispatch.statusApplied,
          unmodelled,
          fainted: [],
        }
      }
    }

    // Cmd_attackcanceler's onBeforeAttack loop, src/battle_script_commands.c:1104-1131.
    // Runs after the :1093 MOVES_BLOCK checks above and before HITMARKER_OBEYS (:1146),
    // magic coat (:1153) and the accuracy check. Protean's SET_BATTLER_TYPE here is
    // what makes StabMultiplierInHalves (battle_util.c:7450-7461) see the move's type.
    const beforeAttackTypes = resolveBeforeAttackTypeChange(
      state,
      battlerId,
      attackerBattler.mon.types,
      currentMove.id,
      currentMove.resolvedType.replace(/^TYPE_/, ''),
      deps.dataContext,
      true,
    )
    if (beforeAttackTypes) attackerBattler.mon.types = beforeAttackTypes

    // Past the :1093 ability blocks, Cmd_attackcanceler sets HITMARKER_OBEYS (:1146). The marker stays set
    // for every later target of a spread move (:3761-3769 does not clear it).
    obeysMarker = true

    // Cmd_attackcanceler: Magic Coat bounce, src/battle_script_commands.c:1153-1173,
    // and BattleScript_MagicCoatBounce / BattleScript_MagicCoatBouncePrankster (data/battle_scripts_1.s:8325-8344)
    if (moveFlags?.magicCoatAffected && !state.battlers[battlerId]?.round.usesBouncedMove) {
      const isBouncedByCoat = currentTargetId !== null && Boolean(state.battlers[currentTargetId]?.round.bounceMove)
      const isBouncedByAbility =
        currentTargetId !== null &&
        battlerHasMagicBounce(
          state,
          state.battlers[currentTargetId]!,
          battlerId,
          attackerHasMoldBreakerActive(attackerBattler, deps),
          deps.dataContext,
        )

      if (isBouncedByCoat || isBouncedByAbility) {
        if (isBouncedByCoat) {
          state.battlers[currentTargetId!]!.round.bounceMove = false
        }
        state.battlers[currentTargetId!]!.round.usesBouncedMove = true
        performPpDeduct()

        if (isBouncedByCoat && blocksPrankster(state, currentMove.id, currentTargetId!, battlerId, true, deps)) {
          // BattleScript_MagicCoatBouncePrankster (:8335-8344)
          runMoveEndBookkeeping({
            state,
            attackerId: battlerId,
            targetId: currentTargetId,
            currentMoveId: currentMove.id,
            chosenMoveId: currentChosenMoveId,
            deps,
            noEffect: true,
            obeys: true,
            fainted: [],
          })
          return {
            turnOrderIndex: index,
            battlerId,
            action: actionKind,
            skippedBecauseFainted: false,
            battleOver: false,
            missed: true,
            targetId: battlerId,
            targetDamage: null,
            attackerDamage: null,
            cancelledBy: null,
            confusionSelfHitDamage: null,
            statChanges: null,
            statusApplied: null,
            unmodelled,
            fainted: [],
          }
        }

        // setmagiccoattarget BS_ATTACKER (VARIOUS_SET_MAGIC_COAT_TARGET, battle_script_commands.c:6933-6940)
        const bounceAttackerId = currentTargetId!
        // battle_script_commands.c:6933-6934: gBattlerAttacker = gBattlerTarget;
        // The marker is NOT cleared or re-set, so the bouncer becomes the marked attacker.
        state.myceliumMightBattler = bounceAttackerId
        const bounceDefSide = (bounceAttackerId & 1) ^ 1
        const bounceTargetId = isAffectedByFollowMe(state, bounceAttackerId, bounceDefSide, currentMove.id, deps)
          ? state.sides[bounceDefSide].timers.followmeTarget
          : battlerId

        // Magic Coat bounce re-enters attackcanceler (:8325-8333): check MOVES_BLOCK on reflected move
        if (blocksStatusMove(state, bounceAttackerId, bounceTargetId, currentMove.id, deps)) {
          runMoveEndBookkeeping({
            state,
            attackerId: bounceAttackerId,
            targetId: bounceTargetId,
            currentMoveId: currentMove.id,
            chosenMoveId: currentChosenMoveId,
            deps,
            noEffect: true,
            moveFailed: true,
            obeys: true,
            fainted: [],
          })
          return {
            turnOrderIndex: index,
            battlerId,
            action: actionKind,
            skippedBecauseFainted: false,
            battleOver: false,
            missed: true,
            targetId: bounceTargetId,
            targetDamage: null,
            attackerDamage: null,
            cancelledBy: null,
            confusionSelfHitDamage: null,
            statChanges: null,
            statusApplied: null,
            unmodelled,
            fainted: [],
          }
        }

        const bouncedMoveEffect = currentMove.effect ?? moveData?.effect ?? null
        const bouncedHandler = getMoveEffectHandler(bouncedMoveEffect)
        if (bouncedHandler) {
          let bouncedChosenMoveId = chosenMove.id
          const effectOutcome = bouncedHandler({
            state,
            battlerId: bounceAttackerId,
            targetId: bounceTargetId,
            action: { action: 'USE_MOVE', chosenMove: currentMove, moveToBeUsed: currentMove, target: bounceTargetId },
            turnOrderIndex: index,
            order,
            deps,
            unmodelled,
            deductPp: () => {}, // PP already deducted with HITMARKER_NO_PPDEDUCT (:8331)
            applyDamage,
            setChosenMove: (mId: string) => {
              bouncedChosenMoveId = mId
            },
          })
          if (effectOutcome.chosenMoveId !== undefined) {
            bouncedChosenMoveId = effectOutcome.chosenMoveId
          }
          const reactiveStatChanges: StatChangeOutcome[] = []
          runReactiveAbilityEffects(state, deps, unmodelled, reactiveStatChanges, order.battlerByTurnOrder)
          if (reactiveStatChanges.length > 0) {
            effectOutcome.statChanges = [...(effectOutcome.statChanges ?? []), ...reactiveStatChanges]
          }
          runMoveEndBookkeeping({
            state,
            attackerId: bounceAttackerId,
            targetId: bounceTargetId,
            currentMoveId: currentMove.id,
            chosenMoveId: bouncedChosenMoveId,
            deps,
            noEffect: Boolean(effectOutcome.missed),
            moveFailed: Boolean(effectOutcome.missed),
            obeys: true,
            fainted: effectOutcome.fainted ?? [],
            unmodelled,
            throatSprayHandled: effectOutcome.throatSprayHandled,
          })
          return { ...effectOutcome, turnOrderIndex: index, battlerId }
        } else {
          unmodelled.push(
            `BattleScript_MagicCoatBounce: unhandled move effect ${bouncedMoveEffect} for bounced move ${currentMove.id} is not modelled`,
          )
          return {
            turnOrderIndex: index,
            battlerId,
            action: actionKind,
            skippedBecauseFainted: false,
            battleOver: false,
            missed: false,
            targetId: bounceTargetId,
            targetDamage: null,
            attackerDamage: null,
            cancelledBy: null,
            confusionSelfHitDamage: null,
            statChanges: null,
            statusApplied: null,
            unmodelled,
            fainted: [],
          }
        }
      }
    }

    // Cmd_attackcanceler: Snatch consumer, src/battle_script_commands.c:1175-1182,
    // and BattleScript_SnatchedMove (data/battle_scripts_1.s:8346-8355)
    let snatcherId: number | null = null
    for (const bId of order.battlerByTurnOrder) {
      if (state.battlers[bId]?.round.stealMove) {
        snatcherId = bId
        break
      }
    }
    if (snatcherId !== null && moveFlags?.snatchAffected) {
      state.battlers[snatcherId]!.round.stealMove = false
      performPpDeduct()

      // Cmd_snatchsetbattlers (:12372-12382) + swapattackerwithtarget (:5850-5853):
      // If attacker == target (or self-targeting move), target becomes snatcher
      const isSelfTargeting = currentTargetId === battlerId || moveData?.target === 'USER' || moveData?.target === 'USER_OR_ALLY'
      const snatchedTargetId = isSelfTargeting ? snatcherId : battlerId

      const snatchedMoveEffect = currentMove.effect ?? moveData?.effect ?? null
      const snatchedHandler = getMoveEffectHandler(snatchedMoveEffect)
      if (snatchedHandler) {
        let snatchedChosenMoveId = chosenMove.id
        const effectOutcome = snatchedHandler({
          state,
          battlerId: snatcherId,
          targetId: snatchedTargetId,
          action: { action: 'USE_MOVE', chosenMove: currentMove, moveToBeUsed: currentMove, target: snatchedTargetId },
          turnOrderIndex: index,
          order,
          deps,
          unmodelled,
          deductPp: () => {}, // PP already deducted with HITMARKER_NO_PPDEDUCT (:8353)
          applyDamage,
          setChosenMove: (mId: string) => {
            snatchedChosenMoveId = mId
          },
        })
        if (effectOutcome.chosenMoveId !== undefined) {
          snatchedChosenMoveId = effectOutcome.chosenMoveId
        }
        const reactiveStatChanges: StatChangeOutcome[] = []
        runReactiveAbilityEffects(state, deps, unmodelled, reactiveStatChanges, order.battlerByTurnOrder)
        if (reactiveStatChanges.length > 0) {
          effectOutcome.statChanges = [...(effectOutcome.statChanges ?? []), ...reactiveStatChanges]
        }
        runMoveEndBookkeeping({
          state,
          attackerId: snatcherId,
          targetId: snatchedTargetId,
          currentMoveId: currentMove.id,
          chosenMoveId: snatchedChosenMoveId,
          deps,
          noEffect: Boolean(effectOutcome.missed),
            moveFailed: Boolean(effectOutcome.missed),
          obeys: true,
          fainted: effectOutcome.fainted ?? [],
        })
        return { ...effectOutcome, turnOrderIndex: index, battlerId }
      } else {
        unmodelled.push(
          `BattleScript_SnatchedMove: unhandled move effect ${snatchedMoveEffect} for snatched move ${currentMove.id} is not modelled`,
        )
        return {
          turnOrderIndex: index,
          battlerId,
          action: actionKind,
          skippedBecauseFainted: false,
          battleOver: false,
          missed: false,
          targetId: snatchedTargetId,
          targetDamage: null,
          attackerDamage: null,
          cancelledBy: null,
          confusionSelfHitDamage: null,
          statChanges: null,
          statusApplied: null,
          unmodelled,
          fainted: [],
        }
      }
    }

    // Move effect dispatch runs between attackcanceler and the accuracy/damage path.
    // Handled status moves (Swords Dance, Belly Drum, etc.) do not draw accuracy in
    // C battle scripts; their script runs ppreduce and applies their effects directly.
    const moveEffect = currentMove.effect ?? moveData?.effect ?? null
    const handler = getMoveEffectHandler(moveEffect)
    if (handler) {
      let jumpedOutcome: ActionOutcome | null = null
      const effectOutcome = handler({
        state,
        battlerId,
        targetId: currentTargetId,
        action: {
          action: 'USE_MOVE',
          chosenMove,
          moveToBeUsed: currentMove,
          target: currentTargetId,
        },
        turnOrderIndex: index,
        order,
        deps,
        unmodelled,
        deductPp: performPpDeduct,
        applyDamage,
        setChosenMove: (mId: string) => {
          currentChosenMoveId = mId
        },
        jumpToCalledMove: (calledMoveId: string, keepChosenMove: boolean = true, overrideTargetId?: number | null): ActionOutcome => {
          const nextChosenMove = keepChosenMove ? chosenMove : buildMoveView(calledMoveId, deps, state, battlerId, state.battlers[battlerId]?.mon.itemId ?? null)
          const nextCurrentMove = buildMoveView(calledMoveId, deps, state, battlerId, state.battlers[battlerId]?.mon.itemId ?? null)
          const nextTargetId = overrideTargetId !== undefined && overrideTargetId !== null
            ? overrideTargetId
            : getMoveTarget(state, battlerId, calledMoveId, deps)
          jumpedOutcome = runMovePipeline(nextCurrentMove, nextChosenMove, nextTargetId, true)
          return jumpedOutcome
        },
      })

      if (jumpedOutcome) {
        return jumpedOutcome
      }

      if (effectOutcome.jumpToCalledMove) {
        const { moveId: calledMoveId, keepChosenMove = true, targetId: overrideTargetId } = effectOutcome.jumpToCalledMove
        const nextChosenMove = keepChosenMove ? chosenMove : buildMoveView(calledMoveId, deps, state, battlerId, state.battlers[battlerId]?.mon.itemId ?? null)
        const nextCurrentMove = buildMoveView(calledMoveId, deps, state, battlerId, state.battlers[battlerId]?.mon.itemId ?? null)
        const nextTargetId = overrideTargetId !== undefined && overrideTargetId !== null
          ? overrideTargetId
          : getMoveTarget(state, battlerId, calledMoveId, deps)
        return runMovePipeline(nextCurrentMove, nextChosenMove, nextTargetId, true)
      }

      if (effectOutcome.chosenMoveId !== undefined) {
        currentChosenMoveId = effectOutcome.chosenMoveId
      }

      if (currentTargetId !== null && state.battlers[battlerId]?.round.touchedProtectLike) {
        const protectMoveEnd = handleProtectLikeMoveEnd(state, battlerId, currentTargetId, currentMove.id, deps, unmodelled)
        if (protectMoveEnd.statChanges) {
          effectOutcome.statChanges = [...(effectOutcome.statChanges ?? []), ...protectMoveEnd.statChanges]
        }
        if (protectMoveEnd.statusApplied) {
          effectOutcome.statusApplied = protectMoveEnd.statusApplied
        }
      }
      // BattleScript_EffectInstruct's SUCCESS tail is `moveendfrom MOVEEND_CLEAR_BITS; end`
      // (data/battle_scripts_1.s:1614). The ladder therefore SKIPS every case before CLEAR_BITS: no
      // MOVEEND_CHOICE_MOVE (:4547-4568, so a first-use Choice holder is not locked into Instruct), no
      // MOVEEND_UPDATE_LAST_MOVES (:4723-4772, so the user's lastMove/lastResultingMove/lastPrintedMove and
      // the global gLastUsedMove keep their previous values), no attacker ability hooks and no
      // ABILITYEFFECT_REACTIVE. Only CLEAR_BITS (:4934-4957) runs. A FAILED tryinstruct jumps to
      // BattleScript_ButItFailed, whose `goto BattleScript_MoveEnd` (:5945) walks the full ladder, so
      // failures keep the normal path below.
      if (currentMove.effect === 'EFFECT_INSTRUCT' && !effectOutcome.missed) {
        applyMoveEndClearBits(state, battlerId, currentTargetId, currentMove.id, deps, false)
        return effectOutcome
      }

      // MOVEEND_ABILITIES (case 5, :4527-4531) also runs after a status move: its script ends in
      // `goto BattleScript_MoveEnd` (e.g. BattleScript_EffectConfuse, data/battle_scripts_1.s:4219-4231),
      // and AbilityBattleEffects(ABILITYEFFECT_MOVE_END) (battle_util.c:4485-4489) has no damage gate. The
      // hooks carry their own ShouldApplyOnHitEffect checks, so a status move that dealt nothing
      // (targetDamage 0 here) only reaches the ungated ones: Ape Shift's onDefender and the
      // fainted-holder Aftermath family. Pain Split is the one handled status move that DOES deal
      // "damage": its target `datahpupdate BS_TARGET` sets gHpDealt to the target's HP loss
      // (battle_script_commands.c:1928-1935, data/battle_scripts_1.s:4698-4704), so
      // handlePainSplit carries that in `targetDamage` and it is used here.
      const statusTargetId = currentTargetId ?? getMoveTarget(state, battlerId, currentMove.id, deps)
      // gBattlerTarget for MOVEEND_ABILITIES is the controller's selection target, i.e. the attacker
      // itself for USER / USER_OR_SELECTED moves (battle_controller_opponent.c:1600-1601).
      const statusDispatchTargetId = resolveMoveEndDispatchTarget(statusTargetId, currentMove.id, moveData)
      const statusDamage = effectOutcome.targetDamage ?? 0
      // MOVEEND_DANCER (case 4, :4854-4879) runs before MOVEEND_ABILITIES on this `goto BattleScript_MoveEnd`
      // tail. Status dance moves (Swords Dance, Dragon Dance, ...) only take this handler path, so the
      // copy must be queued here too; the hooks filter by move and a missed move copies nothing.
      runMoveEndDancer(state, battlerId, statusDispatchTargetId, currentMove.id, moveData, Boolean(effectOutcome.missed), deps, unmodelled)
      const statusDefenderAbilities = dispatchMoveEndDefenderAbilities({
        state,
        attackerId: battlerId,
        targetId: statusDispatchTargetId,
        moveId: currentMove.id,
        chosenMoveId: currentChosenMoveId,
        moveData,
        targetDamage: statusDamage,
        hpDealt: statusDamage,
        noEffect: Boolean(effectOutcome.missed),
        deps,
        unmodelled,
        fainted: effectOutcome.fainted ?? [],
      })
      if (statusDefenderAbilities.statChanges.length > 0) {
        effectOutcome.statChanges = [...(effectOutcome.statChanges ?? []), ...statusDefenderAbilities.statChanges]
      }
      if (statusDefenderAbilities.statusApplied && !effectOutcome.statusApplied) {
        effectOutcome.statusApplied = statusDefenderAbilities.statusApplied
      }
      // Nearest sim point for handled status moves (Swords Dance, Weather moves, etc.) to trigger
      // MOVEEND_ABILITIES_ATTACKER follow-up hooks (battle_script_commands.c:4532-4536, battle_util.c:4491-4495, 9011-9041)
      // and ABILITYEFFECT_REACTIVE (:4330). Restricted to ATTACKER_FOLLOWUP_ABILITIES via onlyFollowupAbilities so
      // non-follow-up attacker abilities in other slots do not run after status moves.
      const statusAttacker = state.battlers[battlerId]
      if (
        statusAttacker &&
        !(!state.processingExtraAttacks && statusAttacker.round.confusionSelfDmg) &&
        getBattlerAbilitySlotsReverse(statusAttacker.mon.abilities).some(({ abilityId }) => ATTACKER_FOLLOWUP_ABILITIES.has(abilityId))
      ) {
        dispatchMoveEndAttackerAbilities({
          state,
          attackerId: battlerId,
          targetId: currentTargetId ?? getMoveTarget(state, battlerId, currentMove.id, deps),
          moveId: currentMove.id,
          moveData,
          targetDamage: 0,
          hpDealt: 0,
          noEffect: Boolean(effectOutcome.missed),
          onlyFollowupAbilities: true,
          deps,
          unmodelled,
          fainted: effectOutcome.fainted ?? [],
        })
      }
      const reactiveStatChanges: StatChangeOutcome[] = []
      runReactiveAbilityEffects(state, deps, unmodelled, reactiveStatChanges, order.battlerByTurnOrder)
      if (reactiveStatChanges.length > 0) {
        effectOutcome.statChanges = [...(effectOutcome.statChanges ?? []), ...reactiveStatChanges]
      }
      runMoveEndBookkeeping({
        state,
        attackerId: battlerId,
        targetId: currentTargetId,
        currentMoveId: currentMove.id,
        chosenMoveId: currentChosenMoveId,
        deps,
        noEffect: Boolean(effectOutcome.missed),
        moveFailed: Boolean(effectOutcome.missed),
        obeys: true,
        fainted: effectOutcome.fainted ?? [],
        unmodelled,
        throatSprayHandled: effectOutcome.throatSprayHandled,
      })
      return effectOutcome
    }

    // EFFECT_BIDE (data/battle_scripts_1.s:3734-3743, 7511-7546)
    if (moveEffect === 'EFFECT_BIDE') {
      const attackerBattler = state.battlers[battlerId]!
      if (!hasFlag(attackerBattler.mon.status2, STATUS2_MULTIPLETURNS)) {
        // Turn 1: Cmd_setbide (src/battle_script_commands.c:9997-10006)
        performPpDeduct()
        attackerBattler.mon.status2 = setFlag(attackerBattler.mon.status2, STATUS2_MULTIPLETURNS)
        attackerBattler.mon.status2 = (attackerBattler.mon.status2 & ~STATUS2_BIDE) | STATUS2_BIDE_TURN(2)
        state.lockedMoves[battlerId] = currentMove.id
        attackerBattler.takenDmg = 0
        runMoveEndBookkeeping({
          state,
          attackerId: battlerId,
          targetId: currentTargetId,
          currentMoveId: currentMove.id,
          chosenMoveId: currentChosenMoveId,
          deps,
          noEffect: false,
          obeys: true,
          fainted: [],
        })
        return {
          turnOrderIndex: index,
          battlerId,
          action: actionKind,
          skippedBecauseFainted: false,
          battleOver: false,
          missed: false,
          targetId: currentTargetId,
          targetDamage: null,
          attackerDamage: null,
          cancelledBy: null,
          confusionSelfHitDamage: null,
          statChanges: null,
          statusApplied: null,
          unmodelled,
          fainted: [],
        }
      } else {
        // Turn 3: BattleScript_BideAttack (data/battle_scripts_1.s:7516-7538)
        // Unleashes 2 * takenDmg to takenDmgBy without crit or random roll.
        attackerBattler.mon.status2 = clearFlag(attackerBattler.mon.status2, STATUS2_MULTIPLETURNS)
        // battle_util.c:3422-3429: gBattlerTarget = gTakenDmgByBattler; if that battler is
        // ABSENT (not merely fainted -- a KO'd damager with the bit clear is still targeted),
        // C re-derives it with GetMoveTarget(gBattlerAttacker, MOVE_BIDE, 1). setTarget = 1
        // means MOVE_TARGET_SELECTED (include/constants/battle.h:491); MOVE_BIDE's own data
        // target is USER, so pass a SELECTED move exactly as moveEnd.ts:1419 does.
        const bideTargetId =
          attackerBattler.takenDmgBy !== undefined && !hasFlag(state.absentBattlerFlags, 1 << attackerBattler.takenDmgBy)
            ? attackerBattler.takenDmgBy
            : getMoveTarget(state, battlerId, 'MOVE_POUND', deps, 1)
        const bideTargetOrderIndex = order.battlerByTurnOrder.indexOf(bideTargetId)
        const bideTargetHasActedThisTurn = bideTargetOrderIndex >= 0 && bideTargetOrderIndex < index

        // accuracycheck BattleScript_MoveMissed, ACC_CURR_MOVE (:7522)
        // Bide has accuracy 0 in moves.json (MoveList.textproto:1968-1982).
        // In GetTotalAccuracy (src/battle_script_commands.c:1251-1371), accuracy 0 sets
        // prio = ACCURACY_HITS_IF_POSSIBLE (returns 101), except against semi-invulnerable targets
        // (STATUS3_ON_AIR, STATUS3_UNDERGROUND, STATUS3_UNDERWATER, STATUS3_PHANTOM_FORCE; :1267-1275)
        // where prio is ACCURACY_ALWAYS_MISSES (returns 0).
        const { inputs: accInputs, gaps: accGaps } = buildAccuracyInputs(
          state,
          battlerId,
          bideTargetId,
          currentMove.id,
          bideTargetHasActedThisTurn,
          deps,
        )
        unmodelled.push(...gapsToUnmodelled(accGaps))
        const accResult = getTotalAccuracy(accInputs)
        unmodelled.push(...gapsToUnmodelled(accResult.gaps))
        // :1427-1432 -- Anticipation's miss branch runs after GetTotalAccuracy
        // and BEFORE the `(Random() % 100) >= accuracy` roll; the C's `else if`
        // means a fired branch consumes NO draw. GetTotalAccuracy returns 0
        // against a semi-invulnerable target (:1267-1275), so `accuracy <= 100`
        // holds there even for Bide's accuracy-0 sentinel.
        const bideAnticipationMissed = tryAnticipationMiss(state, battlerId, bideTargetId, currentMove.id, accResult.accuracy, deps, unmodelled)
        // :1433-1436 -- a random-roll miss arms Blunder Policy; Anticipation's branch skips the draw.
        const bideRollMissed = !bideAnticipationMissed && state.rng.random16() % 100 >= accResult.accuracy
        if (bideRollMissed) armBlunderPolicy(state, battlerId, deps)
        const missed = bideAnticipationMissed || bideRollMissed
        if (missed) {
          runMoveEndBookkeeping({
            state,
            attackerId: battlerId,
            targetId: bideTargetId,
            currentMoveId: currentMove.id,
            chosenMoveId: currentChosenMoveId,
            deps,
            noEffect: true,
            obeys: true,
            fainted: [],
          })
          return {
            turnOrderIndex: index,
            battlerId,
            action: actionKind,
            skippedBecauseFainted: false,
            battleOver: false,
            missed: true,
            targetId: bideTargetId,
            targetDamage: null,
            attackerDamage: null,
            cancelledBy: null,
            confusionSelfHitDamage: null,
            statChanges: null,
            statusApplied: null,
            unmodelled,
            fainted: [],
          }
        }

        // typecalc (:7523): CalcTypeEffectivenessMultiplier.
        // Type immunity (UQ_4_12(0.0), battle_util.c:7900-7902) sets MOVE_RESULT_DOESNT_AFFECT_FOE,
        // causing Cmd_datahpupdate (:1871) to skip HP update (dealing 0 damage).
        let bideDamage: number | null = attackerBattler.takenDmg * 2
        let noEffect = false
        if (deps.damage?.typeEffectiveness) {
          const eff = deps.damage.typeEffectiveness(state, battlerId, bideTargetId, currentMove.id, {
            targetHasActedThisTurn: bideTargetHasActedThisTurn,
          })
          unmodelled.push(...eff.unmodelled)
          if (eff.effectiveness === 0) {
            bideDamage = 0
            noEffect = true
          }
        }

        // adjustdamage (:7526): Cmd_adjustdamage (battle_script_commands.c:1626-1676)
        if (bideDamage !== null && bideDamage > 0) {
          bideDamage = adjustDamage(state, bideTargetId, bideDamage, deps) ?? 0
        }

        const targetBattler = state.battlers[bideTargetId]
        const targetHpBefore = targetBattler?.mon.hp ?? 0
        const fainted: number[] = []
        if (bideDamage !== null && bideDamage > 0) {
          applyDamage(state, bideTargetId, bideDamage, fainted, deps, battlerId, false, false, unmodelled)
        }
        const hpDealt = targetHpBefore - (targetBattler?.mon.hp ?? 0)
        if (targetBattler && hpDealt > 0) {
          targetBattler.round.physicalDmg = hpDealt
          targetBattler.turn.physicalDmg = hpDealt
          targetBattler.round.physicalBattlerId = battlerId
          targetBattler.turn.physicalBattlerId = battlerId
          targetBattler.round.damaged = true
        }

        runMoveEndBookkeeping({
          state,
          attackerId: battlerId,
          targetId: bideTargetId,
          currentMoveId: currentMove.id,
          chosenMoveId: currentChosenMoveId,
          deps,
          noEffect,
          obeys: true,
          fainted,
        })
        return {
          turnOrderIndex: index,
          battlerId,
          action: actionKind,
          skippedBecauseFainted: false,
          battleOver: false,
          missed: false,
          targetId: bideTargetId,
          targetDamage: bideDamage,
          attackerDamage: null,
          cancelledBy: null,
          confusionSelfHitDamage: null,
          statChanges: null,
          statusApplied: null,
          unmodelled,
          fainted,
        }
      }
    }

    // Two-turn moves: semi-invulnerable (Fly, Bounce, Dig, Dive, Phantom Force, etc.; BattleScript_EffectSemiInvulnerable,
    // data/battle_scripts_1.s:5848-5895), Solar Beam / Solar Blade (:5706-5722), Meteor Beam / Skull Bash / Sky Attack (:4399-4416)
    // and Freeze Shock / Ice Burn (:4424-4438). `isSecondTurnSemiInvuln` also marks "no PP on this pass".
    let isSecondTurnSemiInvuln = false
    if (moveEffect !== null && TWO_TURN_EFFECTS.has(moveEffect)) {
      const attackerBattler = state.battlers[battlerId]!
      // BattleScript_EffectSolarbeam (:5706-5709): Chloroplast-flag abilities, Accelerate and sun skip the charge turn entirely.
      const solarSkipsCharge =
        moveEffect === 'EFFECT_SOLARBEAM' &&
        (['ABILITY_BIG_LEAVES', 'ABILITY_CHLOROPLAST', 'ABILITY_SOLAR_FLARE', 'ABILITY_ACCELERATE'].some((ab) =>
          battlerHasSimAbility(state, attackerBattler, ab, false, battlerId, false, deps.dataContext),
        ) ||
          isBattlerWeatherAffected(state, battlerId, WEATHER_SUN_ANY, deps))
      if (solarSkipsCharge && !hasFlag(attackerBattler.mon.status2, STATUS2_MULTIPLETURNS)) {
        // BattleScript_SolarbeamOnFirstTurn (:5716-5722): ppreduce, then straight into the second-turn hit.
        performPpDeduct()
        isSecondTurnSemiInvuln = true
      } else if (!hasFlag(attackerBattler.mon.status2, STATUS2_MULTIPLETURNS)) {
        if (moveEffect === 'EFFECT_SKY_DROP') {
          // BattleScript_EffectSkyDrop (data/battle_scripts_1.s:5793-5811)
          if (currentTargetId === null) {
            performPpDeduct()
            runMoveEndBookkeeping({
              state,
              attackerId: battlerId,
              targetId: currentTargetId,
              currentMoveId: currentMove.id,
              chosenMoveId: currentChosenMoveId,
              deps,
              noEffect: true,
              moveFailed: true,
              obeys: true,
              fainted: [],
            })
            return {
              turnOrderIndex: index,
              battlerId,
              action: actionKind,
              skippedBecauseFainted: false,
              battleOver: false,
              missed: false,
              targetId: currentTargetId,
              targetDamage: null,
              attackerDamage: null,
              cancelledBy: null,
              confusionSelfHitDamage: null,
              statChanges: null,
              statusApplied: null,
              unmodelled,
              fainted: [],
            }
          }
          const tIndex = order.battlerByTurnOrder.indexOf(currentTargetId)
          const tActed = tIndex >= 0 && tIndex < index
          const { inputs: accInputs, gaps: accGaps } = buildAccuracyInputs(state, battlerId, currentTargetId, currentMove.id, tActed, deps)
          unmodelled.push(...gapsToUnmodelled(accGaps))
          const accResult = getTotalAccuracy(accInputs)
          unmodelled.push(...gapsToUnmodelled(accResult.gaps))
          // :1427-1432 -- Sky Drop's script reaches the same Cmd_accuracycheck
          // else-branch; Anticipation fires before the roll and consumes no draw.
          const skyDropAnticipationMissed = tryAnticipationMiss(
            state,
            battlerId,
            currentTargetId,
            currentMove.id,
            accResult.accuracy,
            deps,
            unmodelled,
          )
          // :1433-1436 -- arm only on the random-roll miss; the type-immunity branch below
          // also sets `missed`, but Cmd_accuracycheck never ran its roll there.
          const skyDropRollMissed = !skyDropAnticipationMissed && state.rng.random16() % 100 >= accResult.accuracy
          if (skyDropRollMissed) armBlunderPolicy(state, battlerId, deps)
          let missed = skyDropAnticipationMissed || skyDropRollMissed
          // BattleScript_EffectSkyDrop (data/battle_scripts_1.s:5795-5798):
          // runs typecalc then accuracycheck BattleScript_PrintMoveMissed.
          // Type immunity (UQ_4_12(0.0), battle_util.c:7900-7902) sets MOVE_RESULT_DOESNT_AFFECT_FOE,
          // which JumpIfMoveFailed (:1213-1218, :1446) detects in accuracycheck to branch to
          // BattleScript_PrintMoveMissed (ppreduce, no charge, MoveEnd).
          if (deps.damage?.typeEffectiveness) {
            const eff = deps.damage.typeEffectiveness(state, battlerId, currentTargetId, currentMove.id, { targetHasActedThisTurn: tActed })
            unmodelled.push(...eff.unmodelled)
            if (eff.effectiveness === 0) {
              missed = true
            }
          }
          if (missed) {
            performPpDeduct()
            runMoveEndBookkeeping({
              state,
              attackerId: battlerId,
              targetId: currentTargetId,
              currentMoveId: currentMove.id,
              chosenMoveId: currentChosenMoveId,
              deps,
              noEffect: false,
              moveFailed: true,
              obeys: true,
              fainted: [],
            })
            return {
              turnOrderIndex: index,
              battlerId,
              action: actionKind,
              skippedBecauseFainted: false,
              battleOver: false,
              missed: true,
              targetId: currentTargetId,
              targetDamage: null,
              attackerDamage: null,
              cancelledBy: null,
              confusionSelfHitDamage: null,
              statChanges: null,
              statusApplied: null,
              unmodelled,
              fainted: [],
            }
          }

          const targetBattler = currentTargetId !== null ? state.battlers[currentTargetId] : null
          if (!targetBattler || targetBattler.volatiles.skyDropped || currentTargetId === battlerId) {
            // VARIOUS_SKY_DROP clear=0 fail branch -> BattleScript_ButItFailed
            performPpDeduct()
            runMoveEndBookkeeping({
              state,
              attackerId: battlerId,
              targetId: currentTargetId,
              currentMoveId: currentMove.id,
              chosenMoveId: currentChosenMoveId,
              deps,
              noEffect: true,
              moveFailed: true,
              obeys: true,
              fainted: [],
            })
            return {
              turnOrderIndex: index,
              battlerId,
              action: actionKind,
              skippedBecauseFainted: false,
              battleOver: false,
              missed: false,
              targetId: currentTargetId,
              targetDamage: null,
              attackerDamage: null,
              cancelledBy: null,
              confusionSelfHitDamage: null,
              statChanges: null,
              statusApplied: null,
              unmodelled,
              fainted: [],
            }
          }

          targetBattler.volatiles.skyDropped = true
          targetBattler.volatiles.skyDroppedBy = battlerId
          targetBattler.statuses3 = setFlag(targetBattler.statuses3, STATUS3_ON_AIR)
          cancelMultiTurnMoves(targetBattler, state)
        }

        // BattleScriptFirstChargingTurn (data/battle_scripts_1.s:4079-4093) + BattleScript_FirstTurnSemiInvulnerable (:5876-5879)
        performPpDeduct()
        attackerBattler.mon.status2 = setFlag(attackerBattler.mon.status2, STATUS2_MULTIPLETURNS)
        attackerBattler.round.chargingTurn = true
        // MOVE_EFFECT_CHARGING (battle_script_commands.c:2670-2674)
        state.lockedMoves[battlerId] = currentMove.id

        // Cmd_setsemiinvulnerablebit (src/battle_script_commands.c:11541-11566)
        if (moveEffect === 'EFFECT_SEMI_INVULNERABLE' || moveEffect === 'EFFECT_SKY_DROP') setSemiInvulnerableBit(attackerBattler, currentMove.id)

        // BattleScript_EffectTwoTurnSecondary (:4405-4408): argumenttomoveeffect; seteffectprimary on the charge turn
        // (Meteor Beam's Sp. Atk boost, Skull Bash's Defense boost), then setmoveeffect 0.
        // BattleScript_EffectElectroShot (:5723-5732) names the effect itself (`setmoveeffect MOVE_EFFECT_SP_ATK_PLUS_1 |
        // MOVE_EFFECT_AFFECTS_USER; seteffectprimary`) instead of reading the move's argument.
        if (moveEffect === 'EFFECT_TWO_TURN_SECONDARY' || moveEffect === 'EFFECT_ELECTRO_SHOT') {
          const arg = moveData?.argument
          const effectName =
            moveEffect === 'EFFECT_ELECTRO_SHOT'
              ? 'MOVE_EFFECT_SP_ATK_PLUS_1'
              : arg && typeof arg === 'object' && arg.kind === 'effect' && typeof arg.effect === 'string'
                ? arg.effect
                : null
          const effectNum = effectName ? SECONDARY_MOVE_EFFECT_MAP[effectName] : undefined
          if (effectNum !== undefined && effectNum >= MOVE_EFFECT_ATK_PLUS_1 && effectNum <= MOVE_EFFECT_EVS_PLUS_1) {
            changeStatBuffsImplicit(
              state, battlerId, currentTargetId!, 1, effectNum - MOVE_EFFECT_ATK_PLUS_1 + 1,
              MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_UPDATE_MOVE_EFFECT, false, deps, unmodelled, currentMove.id,
            )
          } else {
            unmodelled.push(`EFFECT_TWO_TURN_SECONDARY: charge-turn effect ${effectName} is not modelled`)
          }
        }

        // twoturnmoveacceleratecheck (:5879)
        const hasAccelerate = battlerHasSimAbility(
          state,
          attackerBattler,
          'ABILITY_ACCELERATE',
          false,
          battlerId,
          false,
          deps.dataContext,
        )
        // Electro Shot (s:5730) checks `jumpifweatheraffected BS_ATTACKER, WEATHER_RAIN_ANY` ahead of twoturnmoveacceleratecheck: in rain it
        // goes straight to the second-turn hit (after the Sp. Atk raise) without touching a Power Herb.
        let accelerated = hasAccelerate || (moveEffect === 'EFFECT_ELECTRO_SHOT' && isBattlerWeatherAffected(state, battlerId, WEATHER_RAIN_ANY, deps))
        if (!accelerated) {
          const itemId = attackerBattler.mon.itemId
          const itemNegated =
            hasFlag(attackerBattler.statuses3, STATUS3_EMBARGO) ||
            battlerHasSimAbility(state, attackerBattler, 'ABILITY_KLUTZ', false, battlerId, false, deps.dataContext)
          const holdEffect = !itemNegated && itemId ? (deps.dataContext.item(itemId)?.resolvedHoldEffect ?? null) : null
          if (holdEffect === 'HOLD_EFFECT_POWER_HERB' && !isUnnerveAbilityOnOpposingSide(state, battlerId, deps.dataContext)) {
            consumeHeldItem(state, attackerBattler, unmodelled)
            accelerated = true
          }
        }

        if (!accelerated) {
          if (moveEffect === 'EFFECT_TWO_TURN_RETALIATION') {
            // BattleScript_EffectTwoTurnRetaliation_SetRetaliation (data/battle_scripts_1.s:4433-4435): setbeakblast BS_ATTACKER, i.e.
            // VARIOUS_SET_BEAK_BLAST (battle_script_commands.c:7815-7817) gRoundStructs[].protectMove = gCurrentMove. Ice Burn / Freeze
            // Shock then protect the charging user (IsBattlerProtected's default case, battle_util.c:6625-6626) and burn / paralyse
            // contact attackers (MOVEEND_PROTECT_LIKE_EFFECT, handleProtectLikeMoveEnd).
            attackerBattler.round.protectMove = currentMove.id
          }
          runMoveEndBookkeeping({
            state,
            attackerId: battlerId,
            targetId: currentTargetId,
            currentMoveId: currentMove.id,
            chosenMoveId: currentChosenMoveId,
            deps,
            noEffect: false,
            obeys: true,
            fainted: [],
          })
          return {
            turnOrderIndex: index,
            battlerId,
            action: actionKind,
            skippedBecauseFainted: false,
            battleOver: false,
            missed: false,
            targetId: currentTargetId,
            targetDamage: null,
            attackerDamage: null,
            cancelledBy: null,
            confusionSelfHitDamage: null,
            statChanges: null,
            statusApplied: null,
            unmodelled,
            fainted: [],
          }
        }
      }

      // Turn 2 (or accelerated Turn 1): BattleScript_SecondTurnSemiInvulnerable (data/battle_scripts_1.s:5880-5895)
      // clearstatusfromeffect BS_ATTACKER (:5884)
      attackerBattler.mon.status2 = clearFlag(attackerBattler.mon.status2, STATUS2_MULTIPLETURNS)
      if (battlerHasSimAbility(state, attackerBattler, 'ABILITY_ACCELERATE', false, battlerId, false, deps.dataContext)) {
        attackerBattler.round.chargingTurn = false
      }
      isSecondTurnSemiInvuln = true
    }

    // BattleScript_EffectRampage (data/battle_scripts_1.s:3749-3750): jumpifstatus2 STATUS2_MULTIPLETURNS skips ppreduce, so only
    // the first turn of Outrage / Thrash / Petal Dance costs PP.
    const rampageContinues = moveEffect === 'EFFECT_RAMPAGE' && hasFlag(attackerBattler.mon.status2, STATUS2_MULTIPLETURNS)

    if (currentTargetId === null || !isBattlerAlive(state, currentTargetId)) {
      if (isSecondTurnSemiInvuln) {
        state.battlers[battlerId]!.statuses3 = clearFlag(state.battlers[battlerId]!.statuses3, STATUS3_SEMI_INVULNERABLE)
      }
      // Cmd_attackcanceler's no-living-target branch sends the script to
      // BattleScript_ButItFailedAtkStringPpReduce (battle_script_commands.c:1145-1149), whose failure
      // tail is `goto BattleScript_MoveEnd` (data/battle_scripts_1.s:5938-5945): MOVEEND_ABILITIES
      // (case 5) runs on the still-selected gBattlerTarget. The sim does not model the fail messages
      // or the ppreduce this branch also performs; it models the move-end pass.
      const noTargetDispatch = dispatchDefenderMoveEnd(
        currentTargetId ?? targetId,
        currentMove.id,
        currentChosenMoveId,
        moveData,
        [],
      )
      return {
        ...blank,
        skippedBecauseFainted: false,
        battleOver: false,
        targetId: currentTargetId,
        statChanges: noTargetDispatch.statChanges.length > 0 ? noTargetDispatch.statChanges : null,
        statusApplied: noTargetDispatch.statusApplied,
        unmodelled,
      }
    }

    const targetIndex = order.battlerByTurnOrder.indexOf(currentTargetId)
    const targetHasActedThisTurn = targetIndex >= 0 && targetIndex < index

    const targetBattlerPre = state.battlers[currentTargetId]
    let preFail = false
    let preFailDeductsPp = true
    const preHitStatChanges: StatChangeOutcome[] = []
    if (moveEffect === 'EFFECT_FAKE_OUT') {
      // BattleScript_EffectFakeOut (data/battle_scripts_1.s:5932-5934): jumpifnotfirstturn -> BattleScript_ButItFailedAtkStringPpReduce;
      // Cmd_jumpifnotfirstturn, battle_script_commands.c:9439-9446
      if (!attackerBattler.volatiles.isFirstTurn && !state.processingExtraAttacks) {
        preFail = true
      }
    } else if (moveEffect === 'EFFECT_SUCKER_PUNCH') {
      // BattleScript_EffectSuckerPunch (data/battle_scripts_1.s:2336-2340) -> VARIOUS_SUCKER_PUNCH_CHECK (src/battle_script_commands.c:7213-7219)
      if (targetHasActedThisTurn) {
        preFail = true
      } else {
        const targetMovePos = state.chosenMovePositions[currentTargetId] ?? 0
        const targetMoveId = targetBattlerPre?.mon.moves[targetMovePos]
        const targetMove = targetMoveId ? deps.dataContext.move(targetMoveId) : null
        if (!targetMove || targetMove.split === 'STATUS') {
          preFail = true
        }
      }
    } else if (moveEffect === 'EFFECT_DREAM_EATER') {
      // BattleScript_EffectDreamEater (data/battle_scripts_1.s:3564-3573): substitute blocks, or the target is neither asleep nor Comatose
      const isTargetAsleep =
        targetBattlerPre &&
        (hasFlag(targetBattlerPre.mon.status1, STATUS1_SLEEP) ||
          battlerHasSimAbility(state, targetBattlerPre, 'ABILITY_COMATOSE', true, battlerId, false, deps.dataContext))
      if (
        doesSubstituteBlockMove(state, battlerId, currentTargetId, currentMove.id, { dataContext: deps.dataContext, grounding: deps.grounding }, unmodelled) ||
        !isTargetAsleep
      ) {
        preFail = true
      }
    } else if (
      isFixedDamageMove(currentMove.id, moveEffect) &&
      fixedDamageFor(state, battlerId, currentTargetId, moveEffect).fail
    ) {
      // counterdamagecalculator / mirrorcoatdamagecalculator / metalburstdamagecalculator / setdamagetohealthdifference jump to
      // BattleScript_ButItFailedAtkStringPpReduce (data/battle_scripts_1.s:3589-3590, 4143, 4154).
      preFail = true
    } else if (moveEffect === 'EFFECT_MIND_BLOWN' && isAbilityOnField(state, 'ABILITY_DAMP', deps)) {
      // BattleScript_EffectMindBlown (data/battle_scripts_1.s:3536-3538): jumpifabilitypresent ABILITY_DAMP -> _Failed
      preFail = true
    } else if (moveEffect === 'EFFECT_EXPLOSION' && !state.processingExtraAttacks && isAbilityOnField(state, 'ABILITY_DAMP', deps)) {
      // Cmd_faintifabilitynotdamp (battle_script_commands.c:9208-9215) -> BattleScript_DampStopsExplosion
      preFail = true
    } else if (moveEffect !== null) {
      // The legacy scripts' own checks between ppreduce and the hit (hitScripts.ts).
      const gate = runLegacyPreHit({
        state,
        attackerId: battlerId,
        targetId: currentTargetId,
        moveId: currentMove.id,
        moveEffect,
        deps,
        unmodelled,
        deductPp: performPpDeduct,
      })
      if (gate) {
        if (gate.retarget !== undefined) currentTargetId = gate.retarget
        preHitStatChanges.push(...gate.statChanges)
        if (gate.fail) {
          preFail = true
          preFailDeductsPp = gate.deductPpOnFail
        }
      }
    }

    if (preFail) {
      if (!isSecondTurnSemiInvuln && !rampageContinues && preFailDeductsPp) {
        performPpDeduct()
      }
      // BattleScript_EffectFakeOut (:5932-5934) and the rest of the preFail gates jump to
      // BattleScript_ButItFailedAtkStringPpReduce / BattleScript_ButItFailed, whose `goto
      // BattleScript_MoveEnd` (:5938-5945) runs MOVEEND_ABILITIES (case 5) before the case 9/17
      // bookkeeping.
      const preFailDispatch = dispatchDefenderMoveEnd(currentTargetId, currentMove.id, currentChosenMoveId, moveData, [])
      runMoveEndBookkeeping({
        state,
        attackerId: battlerId,
        targetId: currentTargetId,
        currentMoveId: currentMove.id,
        chosenMoveId: currentChosenMoveId,
        deps,
        noEffect: true,
        moveFailed: true,
        obeys: true,
        fainted: [],
      })
      return {
        turnOrderIndex: index,
        battlerId,
        action: actionKind,
        skippedBecauseFainted: false,
        battleOver: false,
        missed: true,
        targetId: currentTargetId,
        targetDamage: null,
        attackerDamage: null,
        cancelledBy: null,
        confusionSelfHitDamage: null,
        statChanges:
          preHitStatChanges.length > 0 || preFailDispatch.statChanges.length > 0
            ? [...preHitStatChanges, ...preFailDispatch.statChanges]
            : null,
        statusApplied: preFailDispatch.statusApplied,
        unmodelled,
        fainted: [],
      }
    }

    // Explosion / Mind Blown pay their cost after ppreduce and before accuracy (BattleScript_EffectExplosion,
    // data/battle_scripts_1.s:3492-3499; BattleScript_EffectMindBlown, :3536-3548), so a miss or a Protect still costs it.
    const preFainted: number[] = []
    let preAttackerDamage = 0
    if (moveEffect === 'EFFECT_EXPLOSION' && !state.processingExtraAttacks && spreadPassSerial <= 1) {
      // Cmd_faintifabilitynotdamp / Cmd_setatkhptozero (battle_script_commands.c:9217-9238):
      // sets hp = 0 before accuracycheck, while FaintClearSetData only runs later in tryfaintmon
      // BS_ATTACKER after the target loop / on miss (data/battle_scripts_1.s:3526, :3535), so
      // damagecalc / accuracycheck still read attacker's round counters and statStages.
      preAttackerDamage = attackerBattler.mon.hp
      const preLen = preFainted.length
      applyDamage(state, battlerId, attackerBattler.mon.hp, preFainted, deps, undefined, false, true, unmodelled)
      if (preFainted.length > preLen) deferredPreFaintClear = true
    } else if (moveEffect === 'EFFECT_MIND_BLOWN' && spreadPassSerial <= 1) {
      // jumpifabilityflag ROCK_HEAD / jumpifmagicguard skip dmg_1_2_attackerhp (maxHP / 2);
      // shares BattleScript_ExplosionLoop (data/battle_scripts_1.s:3552), so FaintClearSetData
      // defers to tryfaintmon BS_ATTACKER (:3526, :3535).
      if (!attackerIsRecoilImmune(state, attackerBattler, battlerId, deps)) {
        preAttackerDamage = Math.floor(attackerBattler.mon.maxHp / 2)
        const preLen = preFainted.length
        applyDamage(state, battlerId, preAttackerDamage, preFainted, deps, undefined, false, true, unmodelled)
        if (preFainted.length > preLen) deferredPreFaintClear = true
      }
    } else if (moveEffect === 'EFFECT_HYPERSPACE_FURY') {
      // BattleScript_EffectHyperspaceFury (data/battle_scripts_1.s:364-386)
      if (attackerBattler.mon.speciesId === 'SPECIES_HOOPA_UNBOUND') {
        // BattleScript_EffectHyperspaceFuryUnbound (:371): proceeds to accuracycheck, ppreduce, hit
      } else if (attackerBattler.mon.speciesId === 'SPECIES_HOOPA') {
        // BattleScript_ButHoopaCantUseIt (:382): prints STRINGID_BUTHOOPACANTUSEIT, skips PP deduct, fails
        runMoveEndBookkeeping({
          state,
          attackerId: battlerId,
          targetId: currentTargetId,
          currentMoveId: currentMove.id,
          chosenMoveId: currentChosenMoveId,
          deps,
          noEffect: true,
          obeys: true,
          moveFailed: true,
          fainted: preFainted,
        })
        return {
          turnOrderIndex: index,
          battlerId,
          action: actionKind,
          skippedBecauseFainted: false,
          battleOver: false,
          missed: true,
          targetId: currentTargetId,
          targetDamage: null,
          attackerDamage: null,
          cancelledBy: null,
          confusionSelfHitDamage: null,
          statChanges: [],
          statusApplied: null,
          unmodelled,
          fainted: preFainted,
        }
      } else {
        // Other species (:367): prints STRINGID_BUTPOKEMONCANTUSETHEMOVE, skips PP deduct, fails
        runMoveEndBookkeeping({
          state,
          attackerId: battlerId,
          targetId: currentTargetId,
          currentMoveId: currentMove.id,
          chosenMoveId: currentChosenMoveId,
          deps,
          noEffect: true,
          obeys: true,
          moveFailed: true,
          fainted: preFainted,
        })
        return {
          turnOrderIndex: index,
          battlerId,
          action: actionKind,
          skippedBecauseFainted: false,
          battleOver: false,
          missed: true,
          targetId: currentTargetId,
          targetDamage: null,
          attackerDamage: null,
          cancelledBy: null,
          confusionSelfHitDamage: null,
          statChanges: [],
          statusApplied: null,
          unmodelled,
          fainted: preFainted,
        }
      }
    } else if (moveEffect === 'EFFECT_BURN_UP') {
      // BattleScript_EffectBurnUp (data/battle_scripts_1.s:847-857, Cmd_jumpbasedontype battle_script_commands.c:3406-3427):
      // ppreduce, then jumpiftype BS_ATTACKER, TYPE_CURRENT_MOVE. Fails if user is not of move's type.
      const moveData = deps.dataContext.move(currentMove.id)
      const rawMoveType = moveData?.type ?? ''
      const bareMoveType = rawMoveType.replace(/^TYPE_/, '')
      const hasMoveType = Boolean(
        bareMoveType &&
          (attackerBattler.mon.types.includes(bareMoveType) ||
            attackerBattler.mon.types.includes(`TYPE_${bareMoveType}`)),
      )
      if (!hasMoveType) {
        performPpDeduct()
        runMoveEndBookkeeping({
          state,
          attackerId: battlerId,
          targetId: currentTargetId,
          currentMoveId: currentMove.id,
          chosenMoveId: currentChosenMoveId,
          deps,
          noEffect: true,
          obeys: true,
          moveFailed: true,
          fainted: preFainted,
        })
        return {
          turnOrderIndex: index,
          battlerId,
          action: actionKind,
          skippedBecauseFainted: false,
          battleOver: false,
          missed: true,
          targetId: currentTargetId,
          targetDamage: null,
          attackerDamage: null,
          cancelledBy: null,
          confusionSelfHitDamage: null,
          statChanges: [],
          statusApplied: null,
          unmodelled,
          fainted: preFainted,
        }
      }
    } else if (moveEffect === 'EFFECT_UPPER_HAND') {
      // BattleScript_EffectUpperHand (data/battle_scripts_1.s:11986-11990, VARIOUS_TRY_UPPER_HAND battle_script_commands.c:8485-8498)
      // Fails if target has already acted or target's chosen move priority is not > 0.
      const targetMovePos = state.chosenMovePositions[currentTargetId] ?? 0
      const targetMoveId = targetBattlerPre?.mon.moves[targetMovePos]
      const targetPriority = targetMoveId
        ? getMovePriority(
            state,
            currentTargetId,
            buildMoveView(targetMoveId, deps, state, currentTargetId, targetBattlerPre?.mon.itemId ?? null),
            state.moveTarget[currentTargetId] ?? battlerId,
          )
        : 0
      if (targetHasActedThisTurn || targetPriority <= 0) {
        performPpDeduct()
        runMoveEndBookkeeping({
          state,
          attackerId: battlerId,
          targetId: currentTargetId,
          currentMoveId: currentMove.id,
          chosenMoveId: currentChosenMoveId,
          deps,
          noEffect: true,
          obeys: true,
          moveFailed: true,
          fainted: preFainted,
        })
        return {
          turnOrderIndex: index,
          battlerId,
          action: actionKind,
          skippedBecauseFainted: false,
          battleOver: false,
          missed: true,
          targetId: currentTargetId,
          targetDamage: null,
          attackerDamage: null,
          cancelledBy: null,
          confusionSelfHitDamage: null,
          statChanges: [],
          statusApplied: null,
          unmodelled,
          fainted: preFainted,
        }
      }
    }

    const isContact = moveData?.flags?.contact === true

    // Check Protect before accuracy check (battle_util.c:6571-6645, battle_script_commands.c:1198-1210, 1422)
    const protectType = isBattlerProtected(state, battlerId, currentTargetId, currentMove.id, targetHasActedThisTurn, deps, unmodelled)
    if (protectType !== ProtectType.PROTECT_NONE) {
      if (protectType === ProtectType.PROTECT_BLOCK_ALWAYS_TOUCH || isContact) {
        state.battlers[battlerId]!.round.touchedProtectLike = true
      }
    }
    if ((protectType & ProtectType.PROTECT_BLOCK) !== 0) {
      cancelMultiTurnMoves(state.battlers[battlerId]!)
      if (!isSecondTurnSemiInvuln && !rampageContinues && moveEffect !== 'EFFECT_BIDE') {
        performPpDeduct()
      }
      const protectMoveEnd = handleProtectLikeMoveEnd(state, battlerId, currentTargetId, currentMove.id, deps, unmodelled)
      // A blocked move's script reaches BattleScript_MoveEnd (e.g. BattleScript_EffectHit's
      // JumpIfMoveAffectedByProtect target, data/battle_scripts_1.s:2861-2885), so MOVEEND_ABILITIES
      // (case 5, battle_script_commands.c:4527-4531) runs before the case 9/17 bookkeeping.
      const protectDispatch = dispatchDefenderMoveEnd(currentTargetId, currentMove.id, currentChosenMoveId, moveData, preFainted)
      runMoveEndBookkeeping({
        state,
        attackerId: battlerId,
        targetId: currentTargetId,
        currentMoveId: currentMove.id,
        chosenMoveId: currentChosenMoveId,
        deps,
        noEffect: true,
        obeys: true,
        fainted: preFainted,
      })
      return {
        turnOrderIndex: index,
        battlerId,
        action: actionKind,
        skippedBecauseFainted: false,
        battleOver: false,
        missed: true,
        targetId: currentTargetId,
        targetDamage: null,
        attackerDamage: preAttackerDamage || null,
        cancelledBy: null,
        confusionSelfHitDamage: null,
        statChanges:
          (protectMoveEnd.statChanges?.length ?? 0) > 0 || protectDispatch.statChanges.length > 0
            ? [...(protectMoveEnd.statChanges ?? []), ...protectDispatch.statChanges]
            : null,
        statusApplied: protectMoveEnd.statusApplied ?? protectDispatch.statusApplied,
        unmodelled,
        fainted: preFainted,
      }
    }

    // BattleScript_EffectSnapJaw (data/battle_scripts_1.s:12415-12422):
    // setrandom 2 runs BEFORE BattleScript_EffectHit's accuracycheck.
    let snapJawRaiseSpeed: boolean | null = null
    if (moveEffect === 'EFFECT_SNAP_JAW') {
      snapJawRaiseSpeed = (state.rng.random16() % 2) === 0
    }

    // Cmd_accuracycheck, battle_script_commands.c:1398-1447. Drawn from
    // state.rng BEFORE the damage resolver's own crit/roll draws, matching
    // BattleScript_EffectHit (battle_scripts_1.s:2857-2863): accuracycheck,
    // then attackstring/ppreduce, then critcalc/damagecalc inside
    // deps.damage.resolve below.
    const { inputs: accInputs, gaps: accGaps } = buildAccuracyInputs(state, battlerId, currentTargetId, currentMove.id, targetHasActedThisTurn, deps)
    unmodelled.push(...gapsToUnmodelled(accGaps))
    const accResult = getTotalAccuracy(accInputs)
    unmodelled.push(...gapsToUnmodelled(accResult.gaps))
    // battle_script_commands.c:1383-1384
    if (state.battlers[battlerId]?.round.usedMicleBerry) {
      state.battlers[battlerId]!.round.usedMicleBerry = false
    }
    // :1427-1432 -- Anticipation's miss branch runs after GetTotalAccuracy and
    // BEFORE the roll; the C's `else if` means no Random() draw is made when it
    // fires. :1433 -- `(Random() % 100) >= accuracy` is a MISS. 101 ("cannot
    // miss") is not special-cased: Random() % 100 is at most 99, so the
    // comparison can never be true, and the arithmetic alone carries the sentinel.
    // BattleScript_EffectClearWeatherAndTerrainHit (s:685-715) and _EffectRemoveTerrainNoFail (s:717-744) have no accuracycheck at
    // all (attackcanceler, attackstring, ppreduce, damagecalc): they cannot miss and consume no draw.
    const scriptHasNoAccuracyCheck =
      moveEffect === 'EFFECT_CLEAR_WEATHER_AND_TERRAIN_HIT' ||
      moveEffect === 'EFFECT_REMOVE_TERRAIN_NO_FAIL' ||
      (moveEffect === 'EFFECT_SKY_DROP' && isSecondTurnSemiInvuln)
    let missed = false
    if (!scriptHasNoAccuracyCheck) {
      const anticipationMissed = tryAnticipationMiss(state, battlerId, currentTargetId, currentMove.id, accResult.accuracy, deps, unmodelled)
      // :1433-1436 -- a random-roll miss arms Blunder Policy; Anticipation's branch draws no roll.
      const rollMissed = !anticipationMissed && state.rng.random16() % 100 >= accResult.accuracy
      if (rollMissed) armBlunderPolicy(state, battlerId, deps)
      missed = anticipationMissed || rollMissed
    }

    // Cmd_clearsemiinvulnerablebit (src/battle_script_commands.c:11568-11571)
    // Cleared on both hit and miss paths: BattleScript_SemiInvulnerableTryHit (:5889) and BattleScript_SemiInvulnerableMiss (:5893).
    if (isSecondTurnSemiInvuln) {
      state.battlers[battlerId]!.statuses3 = clearFlag(state.battlers[battlerId]!.statuses3, STATUS3_SEMI_INVULNERABLE)
    }

    // Cmd_ppreduce, :1460-1506 -- after the accuracy check, on both paths:
    // the miss branch BattleScript_PrintMoveMissed (battle_scripts_1.s:3092-
    // 3094) runs ppreduce too, so a miss still costs PP.
    // HITMARKER_NO_PPDEDUCT on turn 2 skips second deduction.
    if (!isSecondTurnSemiInvuln && !rampageContinues && moveEffect !== 'EFFECT_BIDE') {
      performPpDeduct()
    }

    if (missed) {
      let missedAttackerDamage: number | null = preAttackerDamage || null
      const missedFainted: number[] = [...preFainted]

      if (moveEffect === 'EFFECT_RECOIL_IF_MISS') {
        // BattleScript_MoveMissedDoDamage / _RecoilIfMissCrashed (data/battle_scripts_1.s:4148-4165):
        // Magic Guard skips it; manipulatedamage DMG_RECOIL_FROM_MISS = maxHP / 2, halved by halfRecoil (battle_script_commands.c:9358-9362)
        if (!isMagicGuardProtected(state, attackerBattler, deps.dataContext)) {
          let crashDamage = Math.floor(attackerBattler.mon.maxHp / 2)
          if (hasHalfRecoilAbility(state, attackerBattler, battlerId, deps)) crashDamage = Math.floor(crashDamage / 2)
          applyDamage(state, battlerId, crashDamage, missedFainted, deps, undefined, false, false, unmodelled)
          missedAttackerDamage = crashDamage
        }
      } else if (moveEffect === 'EFFECT_STEEL_BEAM') {
        // BattleScript_SteelBeamMiss (data/battle_scripts_1.s:99-106): Rock Head / Magic Guard skip dmg_1_2_attackerhp
        if (!attackerIsRecoilImmune(state, attackerBattler, battlerId, deps)) {
          const selfDmg = Math.floor(attackerBattler.mon.maxHp / 2)
          applyDamage(state, battlerId, selfDmg, missedFainted, deps, undefined, false, false, unmodelled)
          missedAttackerDamage = selfDmg
        }
      }

      const protectMoveEnd = handleProtectLikeMoveEnd(state, battlerId, currentTargetId, currentMove.id, deps, unmodelled)
      // BattleScript_PrintMoveMissed -> BattleScript_MoveMissed -> `goto BattleScript_MoveEnd`
      // (data/battle_scripts_1.s:3092-3101), so MOVEEND_ABILITIES (case 5,
      // battle_script_commands.c:4527-4531) runs on the selected gBattlerTarget before the case 9/17
      // bookkeeping -- for a fainted holder that is enough for the ungated Aftermath family.
      const missDispatch = dispatchDefenderMoveEnd(currentTargetId, currentMove.id, currentChosenMoveId, moveData, missedFainted)
      runMoveEndBookkeeping({
        state,
        attackerId: battlerId,
        targetId: currentTargetId,
        currentMoveId: currentMove.id,
        chosenMoveId: currentChosenMoveId,
        deps,
        noEffect: true,
        obeys: true,
        fainted: missedFainted,
      })
      return {
        turnOrderIndex: index,
        battlerId,
        action: actionKind,
        skippedBecauseFainted: false,
        battleOver: false,
        missed: true,
        targetId: currentTargetId,
        targetDamage: null,
        attackerDamage: missedAttackerDamage,
        cancelledBy: null,
        confusionSelfHitDamage: null,
        statChanges:
          (protectMoveEnd.statChanges?.length ?? 0) > 0 || missDispatch.statChanges.length > 0
            ? [...(protectMoveEnd.statChanges ?? []), ...missDispatch.statChanges]
            : null,
        statusApplied: protectMoveEnd.statusApplied ?? missDispatch.statusApplied,
        unmodelled,
        fainted: missedFainted,
      }
    }

    if (moveEffect === 'EFFECT_SKY_DROP' && isSecondTurnSemiInvuln) {
      const targetBattler = currentTargetId !== null ? state.battlers[currentTargetId] : null
      if (!targetBattler || !targetBattler.volatiles.skyDropped) {
        // clearskydrop fail branch (battle_script_commands.c:8669) -> jumps straight to MoveEnd, deals NO damage
        const skyDropDispatch = dispatchDefenderMoveEnd(currentTargetId ?? targetId, currentMove.id, currentChosenMoveId, moveData, [])
        runMoveEndBookkeeping({
          state,
          attackerId: battlerId,
          targetId: currentTargetId,
          currentMoveId: currentMove.id,
          chosenMoveId: currentChosenMoveId,
          deps,
          noEffect: false,
          obeys: true,
          fainted: [],
        })
        return {
          turnOrderIndex: index,
          battlerId,
          action: actionKind,
          skippedBecauseFainted: false,
          battleOver: false,
          missed: false,
          targetId: currentTargetId,
          targetDamage: null,
          attackerDamage: null,
          cancelledBy: null,
          confusionSelfHitDamage: null,
          statChanges: skyDropDispatch.statChanges.length > 0 ? skyDropDispatch.statChanges : null,
          statusApplied: skyDropDispatch.statusApplied,
          unmodelled,
          fainted: [],
        }
      }
      targetBattler.volatiles.skyDropped = false
      targetBattler.volatiles.shouldClearSkyDrop = false
      targetBattler.statuses3 = clearFlag(targetBattler.statuses3, STATUS3_ON_AIR)
    }

    const currentMoveAction: ChosenAction = {
      action: 'USE_MOVE',
      chosenMove: currentMove,
      moveToBeUsed: currentMove,
      target: currentTargetId,
    }

    // BattleScript_EffectBrickBreak (data/battle_scripts_1.s:6380-6386): removelightscreenreflect runs after the
    // accuracy check and before damagecalc. Cmd_removelightscreenreflect, battle_script_commands.c:12384-12410.
    if (moveEffect === 'EFFECT_BRICK_BREAK') {
      const targetSideState = state.sides[currentTargetId & 1]
      targetSideState.statuses = clearFlag(targetSideState.statuses, SIDE_STATUS_SCREEN_ANY | SIDE_STATUS_SMOKESCREEN)
      targetSideState.timers.reflectTimer = 0
      targetSideState.timers.lightscreenTimer = 0
      targetSideState.timers.auroraVeilTimer = 0
      targetSideState.timers.smokescreenTimer = 0
    }

    // The hit loop. A multi-hit move's script is re-run once per hit from MOVEEND_MULTIHIT_MOVE (battle_script_commands.c:4880-4921)
    // -- every hit has its own damage roll and crit check, its own seteffectwithchance and its own moveend cases 0-18 (contact
    // abilities, Rocky Helmet, King's Rock, ...); cases 20-30 (recoil, Life Orb, Shell Bell, ...) run once after the last hit, on
    // the summed `savedDmg`. gTurnStructs[attacker].multiHitCounter was set by CANCELLER_MULTIHIT_MOVES (attackCanceller.ts) and
    // is counted down here the way the C does. A move whose counter is 0 (every single-hit move) takes exactly one pass and runs
    // the whole ladder in one runMoveEnd call, as before. Beat Up always goes through the per-hit resolver: its power comes from
    // the party slot of the hit (CalcBeatUpPower), even when the canceller counted no eligible mon.
    // The loop body is deliberately not re-indented so the single-hit diff stays reviewable.
    const fainted: number[] = [...preFainted]
    // Final Gambit (:1664) and Steel Beam (:95) take the attacker's HP to 0 before
    // seteffectwithchance but run `tryfaintmon BS_ATTACKER` after it. Their applyDamage
    // calls defer the faint script so the secondary effects still see Neutralizing Gas,
    // and this flag triggers that script at the same point the C does: after the
    // secondary effects and before `tryfaintmon BS_TARGET` (:1665, :96).
    let deferredAttackerFaintClear = false
    // Cmd_handlerollout (battle_script_commands.c:11151-11167), the `handlerollout` between typecalc and damagecalc of
    // BattleScript_EffectRollout (data/battle_scripts_1.s:5125-5132): Defense Curl pre-counts a first use, and the counter rises to 3.
    // The damage below reads the raised value (CalcMoveBasePower, battle_util.c:6813-6821). A type-immune target undoes it after the
    // damage call (the NO_EFFECT branch, :11152-11154).
    if (moveEffect === 'EFFECT_ROLLOUT') {
      const rolloutVolatiles = attackerBattler.volatiles
      if (hasFlag(attackerBattler.mon.status2, STATUS2_DEFENSE_CURL) && !rolloutVolatiles.rolloutCounter) rolloutVolatiles.rolloutCounter++
      if (
        !state.processingExtraAttacks &&
        attackerBattler.turn.parentalBondOn === attackerBattler.turn.parentalBondInitialCount &&
        rolloutVolatiles.rolloutCounter < 3
      ) {
        rolloutVolatiles.rolloutCounter++
      }
    }
    const perHitResolution = attackerBattler.turn.multiHitCounter > 0 || moveEffect === 'EFFECT_BEAT_UP'
    let hitIndex = 0
    let hitCritRoll: number | undefined
    let sumTargetDamage: number | null = null
    let sumHpDealt = 0
    let sumAttackerDamage: number | null = null
    let sumMoveEffect2: string | null = null
    const sumStatChanges: StatChangeOutcome[] = [...preHitStatChanges]
    let sawStatChanges = preHitStatChanges.length > 0
    let sumStatusApplied: StatusAppliedOutcome | null = null
    const sumDamageUnmodelled: string[] = []
    let lastHitNoEffect = false
    let lastCritical: boolean | undefined
    let lastSuperEffective: boolean | undefined
    // Cmd_damagecalc rewrites gBattleStruct->dynamicMoveType on EVERY damagecalc
    // (battle_script_commands.c:1606-1612), so the last landed hit's type is what Cmd_moveend's
    // GET_MOVE_TYPE (:4328) reads. Updated per hit, carried into the SECOND-part tail call.
    let lastResolvedMoveType: string | null | undefined
    for (;;) {
    // Cmd_critcalc (src/battle_script_commands.c:1568-1585): CalcCritChanceStage returns ALWAYS_CRIT
    // when the ATTACKER has STATUS3_LASER_FOCUS (:1540), and the `critChance >= ALWAYS_CRIT` arm sets
    // gIsCriticalHit without drawing Random(). The damage engine's own crit inputs do not carry
    // statuses3 (calculate.ts:734), so pass a forced roll instead: SetCritFlag (:1588-1594) tests
    // `!(critRoll % critChance)`, and a roll of 0 satisfies every divisor while ALSO suppressing the
    // resolver's one crit draw -- exactly the C's no-draw ALWAYS_CRIT path. denominator === null
    // (Lucky Chant / a NEVER_CRIT ability) still wins, matching :1523-1525 running before :1540.
    const targetTurnOrderNum = order.battlerByTurnOrder.indexOf(currentTargetId)
    const defenderIsSwitching =
      targetTurnOrderNum >= 0 && order.actionsByTurnOrder[targetTurnOrderNum] === 'SWITCH'
    const laserFocusCritRoll = hasFlag(attackerBattler.statuses3, STATUS3_LASER_FOCUS) ? 0 : undefined
    let { targetDamage, attackerDamage, unmodelled: damageUnmodelled, absorbingAbility, isCriticalHit, berryReduced, isSuperEffective, resolvedMoveType: damageMoveType } = deps.damage.resolve(
      state,
      battlerId,
      currentTargetId,
      currentMoveAction,
      perHitResolution
        ? { targetHasActedThisTurn, hitIndex, critRoll: laserFocusCritRoll ?? hitCritRoll, defenderIsSwitching }
        : { targetHasActedThisTurn, critRoll: laserFocusCritRoll, defenderIsSwitching },
    )
    if (moveEffect === 'EFFECT_ROLLOUT' && targetDamage === 0) attackerBattler.volatiles.rolloutCounter = 0
    lastResolvedMoveType = damageMoveType

    if (absorbingAbility) {
      const absorbOutcome = applyAbsorbEffect({
        state,
        attackerId: battlerId,
        targetId: currentTargetId,
        absorbingAbility,
        moveId: currentMove.id,
        deps,
        unmodelled,
      })

      // In C: JumpIfMoveFailed jumps to BattleScript_AfterAbsorbEffect (battle_script_commands.c:1221),
      // which sets MOVE_RESULT_DOESNT_AFFECT_FOE and jumps to BattleScript_MoveEnd (battle_scripts_1.s:10038-10042).
      // Damage calculation and secondary effects (seteffectwithchance) are skipped entirely.
      const moveEndOutcome = runMoveEnd({
        state,
        attackerId: battlerId,
        targetId: currentTargetId,
        moveId: currentMove.id,
        chosenMoveId: currentChosenMoveId,
        targetDamage: 0,
        hpDealt: 0,
        noEffect: true,
        moveEffect2: null,
        resolvedMoveType: damageMoveType,
        deps,
        unmodelled,
        fainted: preFainted,
        part: spreadDeferTail && !perHitResolution && !isCalledJump ? 'SPREAD_PASS' : 'FULL',
        ...(spreadDeferTail && !perHitResolution && !isCalledJump && spreadChangedItems
          ? { changedItems: spreadChangedItems }
          : {}),
      })
      if (spreadDeferTail && !perHitResolution && !isCalledJump && spreadChangedItems) {
        // An absorbed pass is a MOVE_RESULT_DOESNT_AFFECT_FOE pass: it still sums gHpDealt (0) and is the last pass if the
        // spread loop stops after it.
        spreadTail = {
          targetId: currentTargetId,
          targetDamage: spreadTail?.targetDamage ?? 0,
          hpDealt: spreadTail?.hpDealt ?? 0,
          noEffect: true,
          moveEffect2: null,
          isCriticalHit: undefined,
          isSuperEffective: undefined,
          resolvedMoveType: damageMoveType,
        }
        spreadTailEndSerial = spreadPassSerial
      }

      const finalStatChanges: StatChangeOutcome[] = []
      if (absorbOutcome.statChanges.length > 0) finalStatChanges.push(...absorbOutcome.statChanges)
      if (moveEndOutcome.statChanges) finalStatChanges.push(...moveEndOutcome.statChanges)

      return {
        turnOrderIndex: index,
        battlerId,
        action: actionKind,
        skippedBecauseFainted: false,
        battleOver: false,
        missed: false,
        targetId: currentTargetId,
        targetDamage: 0,
        attackerDamage: preAttackerDamage || moveEndOutcome.attackerDamage ? preAttackerDamage + (moveEndOutcome.attackerDamage ?? 0) : null,
        cancelledBy: null,
        confusionSelfHitDamage: null,
        statChanges: finalStatChanges.length > 0 ? finalStatChanges : null,
        statusApplied: moveEndOutcome.statusApplied,
        unmodelled: [...unmodelled, ...damageUnmodelled],
        fainted: preFainted,
      }
    }

    // Fixed-damage scripts (calculatesetdamage and friends) set gBattleMoveDamage themselves, with no crit and no random roll. The
    // resolver above still ran for the type-immunity answer (0), so the fixed amount only replaces a non-zero result.
    const isFixedDamage = isFixedDamageMove(currentMove.id, moveEffect)
    if (isFixedDamage && targetDamage !== null && targetDamage > 0) {
      targetDamage = fixedDamageFor(state, battlerId, currentTargetId, moveEffect).damage
      // AdjustFixedDamageForParentalBond, battle_script_commands.c:10615-10624, called from Cmd_calculatesetdamage
      // (:10653), Cmd_counterdamagecalculator (:10680), Cmd_mirrorcoatdamagecalculator (:10702) and
      // Cmd_metalburstdamagecalculator (:13130). Dragon Rage / Psywave are omitted because
      // fixedDamageFor does not model them. Endeavor and Final Gambit are NOT scaled (neither script calls it).
      // Order matters: the C scales first, then its `if (!damage) damage = 1` failsafe.
      if (PARENTAL_BOND_FIXED_DAMAGE_EFFECTS.has(moveEffect) && attackerBattler.turn.parentalBondOn > 0) {
        const trigger = attackerBattler.turn.parentalBondTrigger?.replace(/^ABILITY_/, '') ?? null
        targetDamage = applyModifier(
          getParentalBondMultiplier(
            trigger as ParentalBondTrigger | null,
            attackerBattler.turn.parentalBondInitialCount - attackerBattler.turn.parentalBondOn,
          ),
          targetDamage,
        )
        if (!targetDamage) targetDamage = 1
      }
      isCriticalHit = false
      // Every fixed-damage script runs typecalc and then
      // `bichalfword gMoveResultFlags, MOVE_RESULT_SUPER_EFFECTIVE | MOVE_RESULT_NOT_VERY_EFFECTIVE`
      // (Counter :4668, Mirror Coat :5662, Metal Burst :2360, Endeavor :6444, Super Fang :4101,
      // Level Damage :4645, Dragon Rage :4126, Psywave :4656, Final Gambit :1648): the chart never
      // scales the fixed amount, and the move-end item pass (Weakness Policy, battle_util.c:6172)
      // sees neutral effectiveness. MOVE_RESULT_DOESNT_AFFECT_FOE is NOT cleared, so immunity stays.
      isSuperEffective = false
    }
    if (isFixedDamage) {
      // The engine's own "not modelled" notes (basePower.ts UNMODELLED_BASE_POWER_EFFECTS /
      // _MOVE_IDS) are answered by this block: an effect-keyed script whose fixed amount the
      // block computes, and MOVE_SEISMIC_TOSS, whose own script (battle_scripts_1.s:5822-5827)
      // does `calculatesetdamage`, i.e. it sets gBattleMoveDamage itself, exactly like those
      // scripts -- fixedDamageFor (:1930) answers the user's level here. The shared predicate
      // recognises both shapes and only for THIS move's effect/id.
      damageUnmodelled = damageUnmodelled.filter((note) => !isUnmodelledBasePowerNote(note, currentMove.id, moveEffect))
    }

    // Cmd_adjustdamage (battle_script_commands.c:1626-1676) -- Endure / falseSwipe / Focus Sash stops HP at 1 (:1645-1673)
    const targetBattler = state.battlers[currentTargetId]
    // battle_script_commands.c:1689-1697: both the berry and the gem check below read
    // `!(gMoveResultFlags & MOVE_RESULT_NO_EFFECT)`, i.e. "the move connected", not the clipped damage.
    // A 1 HP target saved by Endure/Focus Sash (damage clipped to 0) still eats its berry and still
    // burns the attacker's gem, so record the pre-clip answer here.
    const damageHadEffect = targetDamage !== null && targetDamage > 0
    // battle_script_commands.c:1668-1674: the damage is clipped to hp-1 when the move is False Swipe (its own effect,
    // or gBattleScripting.forceFalseSwipeEffect, which this sim does not model), the queued extra attack is a false
    // swipe, the target endured, or Focus Band/Sash, Sturdy or Lucky Halo fired. Focus Band, Sturdy and Lucky Halo are
    // not modelled here yet, so only the two false-swipe sources and Endure/Focus Sash remain.
    const isFalseSwipe = moveEffect === 'EFFECT_FALSE_SWIPE' || Boolean(state.processingExtraAttacks && state.currentExtraAttack?.falseSwipe)
    targetDamage = adjustDamage(state, currentTargetId, targetDamage, deps, { isFalseSwipe })

    // Check damage reducing berries (battle_script_commands.c:1693-1697)
    if (berryReduced && targetBattler) {
      targetBattler.turn.berryReduced = true
    }
    if (targetBattler?.turn.berryReduced && damageHadEffect && targetBattler.mon.itemId) {
      // BattleScript_TargetAteItem (data/battle_scripts_1.s:10786-10793): removeitem BS_TARGET
      targetBattler.mon.itemId = null
    }

    // Cmd_adjustdamage's own gem check (battle_script_commands.c:1687-1690). gTurnStructs[attacker].gemBoost is set
    // by SetTypeBeforeUsingMove / ApplyTypeOverrideInformation (battle_main.c:5222-5233, :5246-5257) only when the
    // attacker's TRUE-mode hold effect is HOLD_EFFECT_GEMS, the item's secondary id (items.json holdEffectType) equals
    // the resolved move type, and no opposing Unnerve blocks it; BattleScript_GemActivates (data/battle_scripts_1.s:
    // 10777-10784) then removes the item. The `!(gMoveResultFlags & MOVE_RESULT_NO_EFFECT)` gate is the pre-clip damage
    // being positive, and because this runs from Cmd_adjustdamage a status move can never reach it.
    if (
      damageHadEffect &&
      attackerBattler.mon.itemId &&
      deps.grounding.holdEffectOf(battlerId) === 'HOLD_EFFECT_GEMS' &&
      damageMoveType &&
      deps.dataContext.item(attackerBattler.mon.itemId)?.holdEffectType?.replace(/^TYPE_/, '') === damageMoveType &&
      !isUnnerveAbilityOnOpposingSide(state, battlerId, deps.dataContext)
    ) {
      consumeHeldItem(state, attackerBattler, unmodelled)
    }

    const targetHpBefore = targetBattler?.mon.hp ?? 0
    // Defer FaintClearSetData until after Destiny Bond, Grudge, and secondary move effects
    // (Spectral Thief) finish reading the fainted target's status2/statuses3/statStages.
    applyDamage(state, currentTargetId, targetDamage, fainted, deps, battlerId, false, true, unmodelled)
    const hpDealt = targetHpBefore - (targetBattler?.mon.hp ?? 0)
    // gBattleMoveDamage as it will stand at MOVEEND_ABILITIES. Only the drain block below leaves it in a
    // state that differs from the hit's damage (Cmd_manipulatedamage, battle_script_commands.c:9359-9360,
    // :9398-9411), and BattleScript_AttackerSoulLinker (data/battle_scripts_1.s:11467-11472) reads it;
    // undefined keeps the move-end hooks on targetDamage, their pre-existing input.
    let storedBattleMoveDamage: number | undefined

    // Cmd_datahpupdate damage tracking (src/battle_script_commands.c:1935-1959)
    if (targetBattler && hpDealt > 0) {
      const isPhysical = (currentMove.split ?? moveData?.split) === 'PHYSICAL'
      if ((isPhysical && currentMove.id !== 'MOVE_PAIN_SPLIT') || !isPhysical) {
        // IncrementTimesTookDamage (:1859-1862), called from both branches below; not for Pain Split, which neither branch takes.
        const timesDamaged = state.sides[currentTargetId & 1].timesDamaged
        timesDamaged[targetBattler.partyIndex] = Math.min(100, (timesDamaged[targetBattler.partyIndex] ?? 0) + 1)
      }
      if (isPhysical && currentMove.id !== 'MOVE_PAIN_SPLIT') {
        targetBattler.round.physicalDmg = hpDealt
        targetBattler.turn.physicalDmg = hpDealt
        targetBattler.round.physicalBattlerId = battlerId
        targetBattler.turn.physicalBattlerId = battlerId
      } else if (!isPhysical) {
        targetBattler.round.specialDmg = hpDealt
        targetBattler.turn.specialDmg = hpDealt
        targetBattler.round.specialBattlerId = battlerId
        targetBattler.turn.specialBattlerId = battlerId
      }
      targetBattler.round.damaged = true
    }

    // Destiny Bond (Cmd_tryfaintmon: battle_script_commands.c:3244-3248, TrySetDestinyBondToHappen :10948-10954): a Destiny Bonded
    // target that faints to a move from the other side takes the attacker with it (BattleScript_DestinyBondTakesLife).
    if (
      fainted.includes(currentTargetId) &&
      targetBattler &&
      hasFlag(targetBattler.mon.status2, STATUS2_DESTINY_BOND) &&
      (battlerId & 1) !== (currentTargetId & 1) &&
      attackerBattler.mon.hp > 0
    ) {
      const bondHp = attackerBattler.mon.hp
      // "Destiny Bond disables recurring nightmare" (battle_script_commands.c:3248-3250): both ON_ABILITY
      // scans set that slot's single-use counter to 2 BEFORE the bond damage lands, so the attacker's own
      // faint below cannot latch it back to 1 (the C's condition for the latch is !counter, and 2 is truthy).
      clearRecurringNightmareRevive(state, battlerId, deps)
      clearRecurringNightmareRevive(state, currentTargetId, deps)
      applyDamage(state, battlerId, bondHp, fainted, deps, undefined, false, false, unmodelled)
      attackerDamage = (attackerDamage ?? 0) + bondHp
    }

    // Grudge faint trigger (Cmd_tryfaintmon: battle_script_commands.c:3252-3263)
    if (
      fainted.includes(currentTargetId) &&
      targetBattler &&
      hasFlag(targetBattler.statuses3, STATUS3_GRUDGE) &&
      (battlerId & 1) !== (currentTargetId & 1) &&
      attackerBattler.mon.hp > 0 &&
      currentMove.id !== 'MOVE_STRUGGLE'
    ) {
      // The C zeroes gBattleStruct->chosenMovePositions[attacker]; the sim has no chosen slot, so
      // it finds the slot by move id, which a called move (Metronome etc.) does not have.
      const moveIdx = attackerBattler.mon.moves.indexOf(currentMove.id)
      if (moveIdx !== -1) {
        attackerBattler.mon.pp[moveIdx] = 0
      } else {
        unmodelled.push(
          `battler ${battlerId}: Grudge's PP wipe (battle_script_commands.c:3252-3263) is not applied -- ${currentMove.id} is not in the chosen-move slot lookup`,
        )
      }
      // Not part of tryfaintmon: ClearFuryCutterDestinyBondGrudge (battle_util.c:6307-6311) on faint.
      targetBattler.statuses3 = clearFlag(targetBattler.statuses3, STATUS3_GRUDGE)
    }

    applyDamage(state, battlerId, attackerDamage, fainted, deps, undefined, false, false, unmodelled)
    if (preAttackerDamage && hitIndex === 0) attackerDamage = (attackerDamage ?? 0) + preAttackerDamage

    // BattleScript_EffectFinalGambit (data/battle_scripts_1.s:4172-4194): dmgtocurrattackerhp; datahpupdate BS_ATTACKER, so the user
    // faints unless the hit had no effect. The HP write happens here, but `tryfaintmon BS_ATTACKER`
    // is at :1664 -- AFTER seteffectwithchance (:1663) -- so defer the faint script to
    // deferredAttackerFaintClear below, which runs it after the secondary effects and before
    // `tryfaintmon BS_TARGET` (:1665).
    if (moveEffect === 'EFFECT_FINAL_GAMBIT' && targetDamage !== null && targetDamage > 0) {
      const gambitHp = attackerBattler.mon.hp
      const lenBefore = fainted.length
      applyDamage(state, battlerId, gambitHp, fainted, deps, undefined, false, true, unmodelled)
      if (fainted.length > lenBefore) deferredAttackerFaintClear = true
      attackerDamage = (attackerDamage ?? 0) + gambitHp
    }

    // normalisebuffs (Cmd_normalisebuffs, battle_script_commands.c:9988-9995): Haze for every battler. Super Fang Haze skips it when the
    // hit did not affect the foe (BattleScript_EffectSuperFangHaze); Freezy Frost does it unconditionally.
    if ((moveEffect === 'EFFECT_SUPER_FANG_HAZE' && targetDamage !== null && targetDamage > 0) || moveEffect === 'EFFECT_FREEZY_FROST') {
      for (let i = 0; i < state.battlersCount; i++) tryResetBattlerStatChanges(state, i, RESET_ALL_STATS)
    }

    // BattleScript_EffectSteelBeam (data/battle_scripts_1.s:70-98): self-damage after seteffectwithchance,
    // skipped by Rock Head / Magic Guard. Applied before the secondary effects here only because it has none.
    if (moveEffect === 'EFFECT_STEEL_BEAM' && !attackerIsRecoilImmune(state, attackerBattler, battlerId, deps)) {
      const selfDmg = Math.floor(attackerBattler.mon.maxHp / 2)
      const lenBefore = fainted.length
      // BattleScript_EffectSteelBeam: seteffectwithchance (:89), the self-damage (:92),
      // then `tryfaintmon BS_ATTACKER` (:95) and `tryfaintmon BS_TARGET` (:96). HP is
      // already 0 here; the faint script runs at deferredAttackerFaintClear below.
      applyDamage(state, battlerId, selfDmg, fainted, deps, undefined, false, true, unmodelled)
      if (fainted.length > lenBefore) deferredAttackerFaintClear = true
      attackerDamage = (attackerDamage ?? 0) + selfDmg
    }

    // Drain: BattleScript_EffectAbsorb -> BattleScript_AbsorbHeal (data/battle_scripts_1.s:3287-3291) ->
    // BattleScript_AbsorbLeech (:3293-3297) -> BattleScript_AbsorbLeech_Test (:3298-3306), also reached by
    // Dream Eater (:3567) and by Matcha Gotcha's BattleScript_EffectMatchaGotcha (:3334-3354, whose
    // `goto BattleScript_AbsorbHeal` at :3354 runs after its burn roll at :3352-3353).
    // manipulatedamage DMG_TO_HP_FROM_MOVE, battle_script_commands.c:9398-9411.
    //
    // Draw order: the C rolls the burn (setmoveeffect MOVE_EFFECT_BURN; seteffectwithchance,
    // battle_scripts_1.s:3352-3353) BEFORE jumping to BattleScript_AbsorbHeal, whereas this block runs
    // before applySecondaryMoveEffects. That is safe without reordering: the drain path draws no RNG --
    // Big Root / Absorbant / Liquid Ooze / Soul Linker are state lookups and the drain amount is
    // arithmetic on hpDealt (battle_script_commands.c:9398-9411) -- so the stream stays accuracy, then
    // the move's effectChance roll, exactly as before Matcha Gotcha was added here.
    if (
      (moveEffect === 'EFFECT_ABSORB' || moveEffect === 'EFFECT_DREAM_EATER' || moveEffect === 'EFFECT_MATCHA_GOTCHA') &&
      hpDealt > 0
    ) {
      if (canBattlerHeal(state, battlerId, attackerBattler, unmodelled, deps.dataContext)) {
        const argument = moveData?.argumentInt ?? 0
        let drainHp = argument !== 0 ? Math.floor((hpDealt * argument) / 100) : Math.floor(hpDealt / 2)
        // GetDrainedBigRootHp, battle_util.c:2369-2377
        if (drainHp === 0) drainHp = 1
        if (deps.grounding.holdEffectOf(battlerId) === 'HOLD_EFFECT_BIG_ROOT') drainHp = Math.floor((drainHp * 3) / 2)
        if (battlerHasSimAbility(state, attackerBattler, 'ABILITY_ABSORBANT', false, battlerId, false, deps.dataContext)) {
          drainHp = Math.floor((drainHp * 3) / 2)
        }
        if (targetBattler && battlerHasSimAbility(state, targetBattler, 'ABILITY_LIQUID_OOZE', false, battlerId, false, deps.dataContext)) {
          applyDamage(state, battlerId, drainHp, fainted, deps, undefined, false, false, unmodelled)
          attackerDamage = (attackerDamage ?? 0) + drainHp
          // BattleScript_AbsorbLiquidOoze (:3318-3324): DMG_CHANGE_SIGN leaves the positive drain in
          // gBattleMoveDamage, so a Soul Linker holder still takes that much at move end.
          storedBattleMoveDamage = drainHp
        } else {
          // Step 7 of BattleScript_AbsorbLeech_Test: call BattleScript_AbsorbUpdateHp heals the
          // attacker first. The jumpifhealingblocked / jumpifstatus STATUS1_BLEED returns (steps
          // 3-4) are already covered by the canBattlerHeal gate above, whose CanBattlerHeal
          // (battle_util.c:8979-8986) is exactly those two clauses.
          attackerBattler.mon.hp = Math.min(attackerBattler.mon.maxHp, attackerBattler.mon.hp + drainHp)
          syncPartyHp(state, battlerId)
          // BattleScript_AbsorbSoulLinker (data/battle_scripts_1.s:3309-3317): after the attacker
          // heal, `datahpupdate BS_TARGET` applies the same still-negative gBattleMoveDamage
          // (Cmd_datahpupdate, battle_script_commands.c:1908-1911: hp -= negative, clamp maxHP),
          // so the target heals the identical amount. Big Root / Absorbant are NOT re-applied --
          // the C reuses the stored gBattleMoveDamage. Step 5 `jumpifabsent BS_TARGET`
          // (:3303; VARIOUS_JUMP_IF_ABSENT -> !IsBattlerAlive, battle_script_commands.c:6769-6772)
          // skips the branch for a target this hit just fainted, so no revive.
          if (
            targetBattler &&
            isBattlerAlive(state, currentTargetId) &&
            (battlerHasSimAbility(state, attackerBattler, 'ABILITY_SOUL_LINKER', false, battlerId, false, deps.dataContext) ||
              battlerHasSimAbility(state, targetBattler, 'ABILITY_SOUL_LINKER', false, battlerId, false, deps.dataContext))
          ) {
            targetBattler.mon.hp = Math.min(targetBattler.mon.maxHp, targetBattler.mon.hp + drainHp)
            syncPartyHp(state, currentTargetId)
            // `manipulatedamage DMG_CHANGE_SIGN` at the end of BattleScript_AbsorbSoulLinker (:3317) flips
            // the now-spent negative heal back to +drainHp, the value MOVEEND_ABILITIES still holds and
            // BattleScript_AttackerSoulLinker applies to BS_ATTACKER. The plain heal path takes
            // `goto BattleScript_AbsorbUpdateHp` (:3304-3305) with no flip, so its stored value stays
            // negative and the move-end hook deals nothing.
            storedBattleMoveDamage = drainHp
          } else {
            storedBattleMoveDamage = -drainHp
          }
        }
      } else {
        // `manipulatedamage DMG_TO_HP_FROM_MOVE` zeroes gBattleMoveDamage when CanBattlerHeal fails
        // (battle_script_commands.c:9399-9402), before the jumpifhealingblocked / jumpifstatus BLEED
        // returns (:3301-3302), so the move-end Soul Linker hook applies 0.
        storedBattleMoveDamage = 0
      }
    }

    // Secondary move effects (BattleScript_EffectHit, seteffectwithchance).
    const secondaryResult = applySecondaryMoveEffects({
      state,
      attackerId: battlerId,
      targetId: currentTargetId,
      moveId: currentMove.id,
      targetDamage,
      targetHasActedThisTurn,
      snapJawRaiseSpeed,
      order: order.battlerByTurnOrder,
      deps: {
        dataContext: deps.dataContext,
        grounding: deps.grounding,
        moveBehaviors: deps.moveBehaviors,
      },
      // Cmd_damagecalc wrote this into gBattleStruct->dynamicMoveType
      // (battle_script_commands.c:1606-1612); Cmd_seteffectwithchance's
      // GetMoveEffectChance runs on the same move use, so Corrupted Mind reads it.
      resolvedMoveType: damageMoveType,
      unmodelled,
    })

    // Final Gambit (:1664) / Steel Beam (:95): `tryfaintmon BS_ATTACKER` runs after
    // seteffectwithchance and before `tryfaintmon BS_TARGET` (:1665, :96).
    // applyDamage deferred this faint script so the secondary effects above resolved with
    // Neutralizing Gas still on the field; run its script now -- tryendneutralizinggas then
    // cleareffectsonfaint (data/battle_scripts_1.s:6890-6891) -- before the target's.
    if (deferredAttackerFaintClear) {
      deferredAttackerFaintClear = false
      tryEndNeutralizingGas(state, battlerId, deps, unmodelled)
      clearFaintedBattlerCrossLinks(state, battlerId, deps.dataContext)
      const atk = state.battlers[battlerId]
      if (atk) {
        undoFormChange(state, battlerId & 1, atk.partyIndex, false, deps.dataContext)
        if ((battlerId & 1) === B_SIDE_PLAYER) {
          undoMegaEvolution(state, B_SIDE_PLAYER, atk.partyIndex, deps.dataContext)
        }
      }
    }

    // FaintClearSetData (battle_main.c:2948-3018) runs in Cmd_tryfaintmon after Destiny Bond,
    // Grudge, and seteffectwithchance (BattleScript_EffectHit, data/battle_scripts_1.s:2880-2882),
    // before BattleScript_MoveEnd / post-hit scripts (e.g. Eerie Spell, :4815-4816).
    if (targetHpBefore > 0 && targetBattler?.mon.hp === 0) {
      // tryendneutralizinggas precedes cleareffectsonfaint inside BattleScript_FaintTarget
      // (data/battle_scripts_1.s:6909-6910). applyDamage deferred it (deferFaintClear) so the
      // move's secondary effect above ran with the field flag still set, and both Cmd_tryfaintmon's
      // onRevive scan and the Destiny Bond/Grudge blocks already ran. End it here, at the faint.
      tryEndNeutralizingGas(state, currentTargetId, deps, unmodelled)
      clearFaintedBattlerCrossLinks(state, currentTargetId, deps.dataContext)
      undoFormChange(state, currentTargetId & 1, targetBattler.partyIndex, false, deps.dataContext)
      if ((currentTargetId & 1) === B_SIDE_PLAYER) {
        undoMegaEvolution(state, B_SIDE_PLAYER, targetBattler.partyIndex, deps.dataContext)
      }
    }

    // BattleScript_EffectNaturalGift (data/battle_scripts_1.s:3067-3068): `jumpifmovehadnoeffect; removeitem BS_ATTACKER` -- the berry
    // is spent once the hit did something. (The effect it carried was applied by seteffectsecondary above.)
    if (moveEffect === 'EFFECT_NATURAL_GIFT' && targetDamage !== null && targetDamage > 0) {
      consumeHeldItem(state, attackerBattler, unmodelled)
    }

    // Passive damage an effect took from the user (Struggle's quarter-HP recoil, BattleScript_MoveEffectRecoil).
    if (secondaryResult?.attackerDamage) {
      applyDamage(state, battlerId, secondaryResult.attackerDamage, fainted, deps, undefined, false, false, unmodelled)
      attackerDamage = (attackerDamage ?? 0) + secondaryResult.attackerDamage
    }

    // BattleScript_EffectSkyDrop's second turn ends with `tryfaintmon BS_TARGET, FALSE, NULL`
    // then `dohazarddamage BS_TARGET` (data/battle_scripts_1.s:5844-5845), before `goto
    // BattleScript_MoveEnd`. That is VARIOUS_DO_HAZARD_DAMAGE on the released target's own side
    // (hazards.ts); the target no longer has STATUS3_ON_AIR by now (clearskydrop/makevisible ran
    // above), and a target that fainted to the hit is skipped by the block's own IsBattlerAlive
    // (:8713). gBattlerAttacker is still the Sky Drop user, so pass it explicitly.
    if (moveEffect === 'EFFECT_SKY_DROP' && isSecondTurnSemiInvuln && isBattlerAlive(state, currentTargetId)) {
      applySwitchInHazards(
        state,
        currentTargetId,
        { dataContext: deps.dataContext, grounding: deps.grounding, hazardTypes: deps.hazardTypes },
        unmodelled,
        battlerId,
      )
    }

    // The steps hit-plus-X scripts run after `call BattleScript_EffectHit_Return` (seteffectwithchance + tryfaintmon) and before
    // BattleScript_MoveEnd (hitScripts.ts). These scripts do not test jumpifmovehadnoeffect, so a type-immune hit still reaches them.
    runLegacyPostHit({
      state,
      attackerId: battlerId,
      targetId: currentTargetId,
      moveId: currentMove.id,
      moveEffect,
      targetDamage,
      deps,
      unmodelled,
    })

    // Cmd_moveend state machine ladder (battle_script_commands.c:4309-4968). A multi-hit move walks only cases 0-18 here and
    // cases 19-30 after its last hit (MoveEndContext.part); a spread move walks cases 0-18 plus case 20 per target and cases
    // 22-30 once after the last pass ('SPREAD_PASS' / 'SPREAD_TAIL'). A spread move that is also multi-hit keeps the per-hit
    // path: the tail is not deferred for it (perHitResolution keeps 'FIRST' / 'SECOND').
    const deferSpreadTail = spreadDeferTail && !perHitResolution && !isCalledJump && spreadChangedItems !== null
    const moveEndOutcome = runMoveEnd({
      state,
      attackerId: battlerId,
      targetId: currentTargetId,
      moveId: currentMove.id,
      chosenMoveId: currentChosenMoveId,
      targetDamage: targetDamage ?? 0,
      hpDealt,
      storedBattleMoveDamage,
      noEffect: targetDamage === null || targetDamage === 0,
      isCriticalHit,
      isSuperEffective,
      moveEffect2: secondaryResult?.moveEffect2 ?? null,
      resolvedMoveType: damageMoveType,
      deps,
      unmodelled,
      fainted,
      targetHasActedThisTurn,
      part: perHitResolution ? 'FIRST' : deferSpreadTail ? 'SPREAD_PASS' : 'FULL',
      ...(deferSpreadTail && spreadChangedItems ? { changedItems: spreadChangedItems } : {}),
    })
    if (deferSpreadTail) {
      // MOVEEND_SUM_DAMAGE (:4334-4342) and the derived bookkeeping the tail needs. The C keeps ONE savedDmg and one set of
      // result flags for the whole action; the last pass that reached move-end wins, and only if that pass was the action's
      // LAST pass do its flags describe the tail's entry state (see the noEffect choice at the tail call).
      spreadTail = {
        targetId: currentTargetId,
        targetDamage: (spreadTail?.targetDamage ?? 0) + (targetDamage ?? 0),
        hpDealt: (spreadTail?.hpDealt ?? 0) + hpDealt,
        noEffect: targetDamage === null || targetDamage === 0,
        moveEffect2: secondaryResult?.moveEffect2 ?? null,
        isCriticalHit,
        isSuperEffective,
        resolvedMoveType: damageMoveType,
      }
      spreadTailEndSerial = spreadPassSerial
    }

    const finalStatChanges: StatChangeOutcome[] = []
    if (secondaryResult?.statChanges) finalStatChanges.push(...secondaryResult.statChanges)
    if (moveEndOutcome.statChanges) finalStatChanges.push(...moveEndOutcome.statChanges)
    const finalStatusApplied = secondaryResult?.statusApplied ?? moveEndOutcome.statusApplied

    const hitAttackerDamage = (attackerDamage !== null || moveEndOutcome.attackerDamage !== null)
      ? (attackerDamage ?? 0) + (moveEndOutcome.attackerDamage ?? 0)
      : null

    // Everything this hit contributes to the action's totals. A single-hit move passes through here exactly once.
    if (targetDamage !== null) sumTargetDamage = (sumTargetDamage ?? 0) + targetDamage
    sumHpDealt += hpDealt
    attackerBattler.turn.savedDmg = sumHpDealt // MOVEEND_SUM_DAMAGE (:4334-4337)
    if (hitAttackerDamage !== null) sumAttackerDamage = (sumAttackerDamage ?? 0) + hitAttackerDamage
    if (secondaryResult?.moveEffect2) sumMoveEffect2 = secondaryResult.moveEffect2
    if (secondaryResult?.statChanges || moveEndOutcome.statChanges) {
      sawStatChanges = true
      sumStatChanges.push(...finalStatChanges)
    }
    if (finalStatusApplied) sumStatusApplied = finalStatusApplied
    for (const note of damageUnmodelled) if (!sumDamageUnmodelled.includes(note)) sumDamageUnmodelled.push(note)
    lastCritical = isCriticalHit
    lastSuperEffective = isSuperEffective

    // MOVEEND_MULTIHIT_MOVE (:4880-4921). `!(gMoveResultFlags & MOVE_RESULT_NO_EFFECT)` is read here as "the hit dealt damage": the
    // resolver reports 0 for a type-immune target and null when no damage could be computed.
    lastHitNoEffect = targetDamage === null || targetDamage === 0
    if (!perHitResolution || lastHitNoEffect || attackerBattler.turn.multiHitCounter === 0) break

    // gCritRoll = MakeCritRoll() is drawn after EVERY counted hit, the last one included (:4885), before the counter is tested.
    hitCritRoll = state.rng.random16() % 24
    attackerBattler.turn.multiHitCounter--
    if (attackerBattler.turn.multiHitCounter === 0) break
    const nextTarget = state.battlers[currentTargetId]
    if (
      !(attackerBattler.mon.hp > 0 && nextTarget && nextTarget.mon.hp > 0) ||
      !(currentChosenMoveId === 'MOVE_SLEEP_TALK' || !hasFlag(attackerBattler.mon.status1, STATUS1_SLEEP)) ||
      hasFlag(attackerBattler.mon.status1, STATUS1_FREEZE)
    ) {
      break
    }
    // MOVEEND_MULTIHIT_MOVE (:4898-4906): on a hit that continues to another one,
    // `if (parentalBondOn) parentalBondOn--;` runs BEFORE `multiHitsUsed++`. That
    // keeps the invariant hitIndex == parentalBondInitialCount - parentalBondOn,
    // which is exactly the `turn` GetParentalBondMultiplier is called with
    // (battle_util.c:7631-7635).
    if (attackerBattler.turn.parentalBondOn > 0) attackerBattler.turn.parentalBondOn--
    attackerBattler.turn.multiHitsUsed++
    hitIndex++

    // The script restarts at attackcanceler (the ladder's tracker is already at CANCELLER_END, so it does nothing more) and
    // Cmd_accuracycheck: from the second hit on, the check is skipped unless the move is Triple Kick / Population Bomb and the
    // attacker has none of Kunoichi's Blade, Skill Link or Loaded Dice (:1412-1416).
    const checksEveryHit =
      (moveEffect === 'EFFECT_TRIPLE_KICK' || moveEffect === 'EFFECT_TEN_HITS') &&
      !battlerHasSimAbility(state, attackerBattler, 'ABILITY_KUNOICHI_BLADE', false, battlerId, false, deps.dataContext) &&
      !battlerHasSimAbility(state, attackerBattler, 'ABILITY_SKILL_LINK', false, battlerId, false, deps.dataContext) &&
      deps.grounding.holdEffectOf(battlerId) !== 'HOLD_EFFECT_LOADED_DICE'
    if (checksEveryHit) {
      const hitAcc = buildAccuracyInputs(state, battlerId, currentTargetId, currentMove.id, targetHasActedThisTurn, deps)
      unmodelled.push(...gapsToUnmodelled(hitAcc.gaps))
      const hitAccResult = getTotalAccuracy(hitAcc.inputs)
      unmodelled.push(...gapsToUnmodelled(hitAccResult.gaps))
      // :1427-1432 sits in the same `else` branch this restart reaches, so a
      // checksEveryHit move can be Anticipation-missed on any hit (the counter
      // is already set after the first one, so it fires at most once). Firing it
      // skips the Random() draw, exactly like the main site.
      const hitAnticipationMissed = tryAnticipationMiss(state, battlerId, currentTargetId, currentMove.id, hitAccResult.accuracy, deps, unmodelled)
      // :1433-1436 -- arm only on the random-roll miss, not on Anticipation's draw-free branch.
      const hitRollMissed = !hitAnticipationMissed && state.rng.random16() % 100 >= hitAccResult.accuracy
      if (hitRollMissed) armBlunderPolicy(state, battlerId, deps)
      if (hitAnticipationMissed || hitRollMissed) {
        // A miss ends the sequence: PrintMoveMissed -> BattleScript_MoveEnd with MOVE_RESULT_MISSED, so cases 0-18 run for an
        // effect-less hit (which clears the target's lastLandedMove) and MOVEEND_MULTIHIT_MOVE zeroes the counter.
        lastHitNoEffect = true
        lastCritical = undefined
        lastSuperEffective = undefined
        const missOutcome = runMoveEnd({
          state,
          attackerId: battlerId,
          targetId: currentTargetId,
          moveId: currentMove.id,
          chosenMoveId: currentChosenMoveId,
          targetDamage: 0,
          hpDealt: 0,
          noEffect: true,
          moveEffect2: null,
          // A miss skips Cmd_damagecalc, so dynamicMoveType keeps the last landed hit's write
          // (:1606-1612); that is `lastResolvedMoveType`, the hit that just resolved above.
          resolvedMoveType: lastResolvedMoveType,
          deps,
          unmodelled,
          fainted,
          part: 'FIRST',
        })
        if (missOutcome.attackerDamage !== null) sumAttackerDamage = (sumAttackerDamage ?? 0) + missOutcome.attackerDamage
        if (missOutcome.statChanges) {
          sawStatChanges = true
          sumStatChanges.push(...missOutcome.statChanges)
        }
        if (missOutcome.statusApplied) sumStatusApplied = missOutcome.statusApplied
        break
      }
    }
    }

    // MOVEEND_MULTIHIT_MOVE's tail (:4917-4919) -- the counters are cleared once the sequence is over -- then the rest of the ladder.
    let tailAttackerDamage: number | null = null
    if (perHitResolution) {
      attackerBattler.turn.multiHitCounter = 0
      attackerBattler.turn.parentalBondOn = attackerBattler.turn.parentalBondInitialCount = 0
      attackerBattler.turn.multiHitsUsed = 0
      const tailOutcome = runMoveEnd({
        state,
        attackerId: battlerId,
        targetId: currentTargetId,
        moveId: currentMove.id,
        chosenMoveId: currentChosenMoveId,
        targetDamage: sumTargetDamage ?? 0,
        hpDealt: sumHpDealt,
        noEffect: lastHitNoEffect,
        isCriticalHit: lastCritical,
        isSuperEffective: lastSuperEffective,
        moveEffect2: sumMoveEffect2,
        // Last hit wins: Cmd_damagecalc writes dynamicMoveType on every damagecalc (:1606-1612).
        resolvedMoveType: lastResolvedMoveType,
        deps,
        unmodelled,
        fainted,
        part: 'SECOND',
      })
      tailAttackerDamage = tailOutcome.attackerDamage
      if (tailOutcome.statChanges) {
        sawStatChanges = true
        sumStatChanges.push(...tailOutcome.statChanges)
      }
      if (tailOutcome.statusApplied && !sumStatusApplied) sumStatusApplied = tailOutcome.statusApplied
    }

    // BattleScript_EffectHitEscape (data/battle_scripts_1.s:2788-2790) -> BattleScript_MoveSwitch / _DoMoveSwitch
    // (:5371-5379): the switch is queued by scheduleswitch and runs after MoveEnd; skipped when the move had no effect,
    // the battle is over, or no reserve exists (jumpifcantswitch SWITCH_IGNORE_ESCAPE_PREVENTION).
    // BattleScript_EffectGhastlyEcho (:2793-2814) is the same hit + scheduleswitch; BattleScript_SwitchGhastlyEcho (:2816-2840)
    // adds `setghastlyecho BS_ATTACKER` for the incoming mon.
    if (
      (moveEffect === 'EFFECT_HIT_ESCAPE' || moveEffect === 'EFFECT_GHASTLY_ECHO') &&
      sumHpDealt > 0 &&
      isBattlerAlive(state, battlerId) &&
      !state.battleOutcome &&
      hasLiveReserve(state, battlerId)
    ) {
      unmodelled.push(
        ...performSwitchAction(state, battlerId, deps, { ignoreEscapePrevention: true, ghastlyEcho: moveEffect === 'EFFECT_GHASTLY_ECHO' }),
      )
    }

    // BattleScript_EffectHitSwitchTarget (data/battle_scripts_1.s:3799-3829): Dragon Tail, Circle Throw, Roar of Time...
    // VARIOUS_TRY_HIT_SWITCH_TARGET (battle_script_commands.c:7516-7530) queues BattleScript_ForceRandomSwitch when both sides are
    // alive and the target took damage; the pick and the Suction Cups / Ingrain / Commander checks are forceRandomSwitch's.
    // Roar of Time with Temporal Rupture is a plain hit (:3799-3800).
    if (
      moveEffect === 'EFFECT_HIT_SWITCH_TARGET' &&
      sumHpDealt > 0 &&
      isBattlerAlive(state, battlerId) &&
      isBattlerAlive(state, currentTargetId) &&
      !state.battleOutcome &&
      !(
        currentMove.id === 'MOVE_ROAR_OF_TIME' &&
        battlerHasSimAbility(state, attackerBattler, 'ABILITY_TEMPORAL_RUPTURE', false, battlerId, false, deps.dataContext)
      )
    ) {
      forceRandomSwitch(state, battlerId, currentTargetId, deps, unmodelled)
    }

    const combinedAttackerDamage = sumAttackerDamage !== null || tailAttackerDamage !== null ? (sumAttackerDamage ?? 0) + (tailAttackerDamage ?? 0) : null

    return {
      turnOrderIndex: index,
      battlerId,
      action: actionKind,
      skippedBecauseFainted: false,
      battleOver: false,
      missed: false,
      targetId: currentTargetId,
      targetDamage: sumTargetDamage,
      attackerDamage: combinedAttackerDamage,
      cancelledBy: null,
      confusionSelfHitDamage: null,
      statChanges: sawStatChanges ? sumStatChanges : null,
      statusApplied: sumStatusApplied,
      unmodelled: [...unmodelled, ...sumDamageUnmodelled],
      fainted,
    }
  }

  // -------------------------------------------------------------------------
  // MOVEEND_NEXT_TARGET, battle_script_commands.c:4782-4822
  //
  // In a double battle a BOTH / FOES_AND_ALLY move re-runs its effect script from
  // attackcanceler once per additional target: accuracy, Protect, damage, secondary
  // effects and the move's own move-end all run again with a new gBattlerTarget
  // (:4806-4813). PP is charged once: FOES_AND_ALLY sets HITMARKER_NO_PPDEDUCT before
  // the re-run (:4795) and Cmd_ppreduce clears it and returns (:1465-1467); BOTH sets
  // HITMARKER_NO_ATTACKSTRING (:4801), on which Cmd_ppreduce returns without deducting
  // (:1472). Both are closure-local markers (see performPpDeduct).
  //
  // The flag is the DYNAMIC GetBattlerBattleMoveTargetFlags (:4788-4789), not the raw
  // moveData.target: an ability or terrain can widen a SELECTED move to BOTH.
  const spreadFlags = getBattlerBattleMoveTargetFlags(
    state,
    battlerId,
    performedMove.id,
    initialMoveData,
    deps,
    { dataContext: deps.dataContext, grounding: deps.grounding },
  )
  const spreadLoopMove =
    hasFlag(state.battleTypeFlags, BATTLE_TYPE_DOUBLE) && (spreadFlags === 'BOTH' || spreadFlags === 'FOES_AND_ALLY')

  // HandleAction_UseMove, battle_util.c:283-289: in a double, a FOES_AND_ALLY move starts
  // on the first alive non-attacker scanning ids from 0 -- not on the controller's stored
  // target -- so the target+1 scan below reaches every other battler (that is how a
  // right-slot attacker's ally is hit at all). :285's Commander-state skip is not carried.
  let firstTargetId = targetId
  if (spreadLoopMove && spreadFlags === 'FOES_AND_ALLY') {
    // No alive non-attacker leaves gBattlerTarget = gBattlersCount, which the
    // pipeline's own liveness test rejects (the C's ButItFailed path).
    firstTargetId = state.battlersCount
    for (let b = 0; b < state.battlersCount; b++) {
      if (b === battlerId) continue
      if (isBattlerAlive(state, b)) {
        firstTargetId = b
        break
      }
    }
  }

  // One gBattleStruct->changedItems array for the whole action: case 20 parks a stolen item on whichever pass stole it and
  // case 27 (in 'SPREAD_TAIL') hands it over once.
  if (spreadLoopMove) {
    spreadDeferTail = true
    spreadChangedItems = new Map<number, string>()
    spreadPassSerial = 1
  }

  const wasChargedUp = hasFlag(attackerBattler.statuses3, STATUS3_CHARGED_UP)
  const first = runMovePipeline(performedMove, performedMove, firstTargetId, false)
  if (!spreadLoopMove) {
    flushDeferredPreFaintClear()
    return first
  }
  let current = first

  const passes: ActionOutcomeTarget[] = []
  const recordPass = (o: ActionOutcome) => {
    passes.push({
      targetId: o.targetId,
      missed: o.missed,
      targetDamage: o.targetDamage,
      fainted: [...o.fainted],
      statChanges: o.statChanges,
      statusApplied: o.statusApplied,
    })
    // :4784-4785 -- "the move did something" (Throat Spray's reader in the C; the sim
    // carries no reader). A miss still sets it (MOVE_RESULT_MISSED is not NO_EFFECT);
    // immunity / an absorbing ability is the modelled NO_EFFECT shape, i.e. 0 damage on
    // a hit that was not missed.
    if (o.cancelledBy === null && !(!o.missed && o.targetDamage === 0)) {
      attackerBattler.round.targetAffected = true
    }
  }
  recordPass(current)
  const allNotes = [...current.unmodelled]
  const allFainted = [...current.fainted]
  let allAttackerDamage = current.attackerDamage
  // `?? state.battlersCount` mirrors the C's out-of-range gBattlerTarget when the
  // first pass found no living target at all; the forward scan then starts past the end.
  let currentTargetId: number = current.targetId ?? state.battlersCount

  while (
    !noAttackString && // :4790
    current.cancelledBy === null && // HITMARKER_UNABLE_TO_USE_MOVE
    !current.battleOver &&
    !state.battleOutcome && // Cmd_attackcanceler :1068-1071 on the re-run
    !attackerBattler.round.chargingTurn // :4787
  ) {
    let nextTargetId: number
    if (spreadFlags === 'FOES_AND_ALLY') {
      // :4794-4798 -- first alive id after the current target, skipping the attacker.
      // Running off the end leaves gBattlersCount, which IsBattlerAlive (:6685-6694)
      // reports dead because it is not a battler.
      nextTargetId = state.battlersCount
      for (let b = currentTargetId + 1; b < state.battlersCount; b++) {
        if (b === battlerId) continue
        if (isBattlerAlive(state, b)) {
          nextTargetId = b
          break
        }
      }
      noPpDeduct = true // :4795
    } else {
      // :4800-4801 -- GetBattlerAtPosition(BATTLE_PARTNER(GetBattlerPosition(target)))
      // is the partner id, `target ^ 2` (include/constants/battle.h:37).
      nextTargetId = currentTargetId ^ 2
      noAttackString = true // :4801
    }
    if (!isBattlerAlive(state, nextTargetId)) {
      // :4815-4817 -- no further target: set NO_ATTACKSTRING and clear NO_PPDEDUCT, then
      // fall through to the rest of the move-end ladder.
      noAttackString = true
      noPpDeduct = false
      break
    }
    // Cmd_attackcanceler :1073-1077 -- the re-run's script fails an unalive attacker and
    // jumps to MoveEnd (setting UNABLE_TO_USE_MOVE, which ends this loop next iteration),
    // EXCEPT when HITMARKER_NO_ATTACKSTRING is set: that is BOTH's second pass, which the
    // game still runs after a recoil/Life-Orb faint.
    // BattleScript_EffectExplosion / _EffectMindBlown (data/battle_scripts_1.s:3525, :3534, :3552)
    // jumpifnexttargetvalid directly to BattleScript_ExplosionLoop (:3507), bypassing attackcanceler.
    const performedMoveEffect = deps.dataContext.move(performedMove.id)?.effect
    const isExplosionLoop = performedMoveEffect === 'EFFECT_EXPLOSION' || performedMoveEffect === 'EFFECT_MIND_BLOWN'
    if (!noAttackString && !isBattlerAlive(state, battlerId) && !isExplosionLoop) break

    const notesBefore = unmodelled.length
    currentTargetId = nextTargetId
    spreadPassSerial++
    // MOVEEND_NEXT_TARGET (:4782-4822) resets moveendState to 0 and returns while another target
    // is alive, so MOVEEND_CHARGE (:4922-4933) runs only after the final pass. An early-exit
    // pass (Protect / miss) calls runMoveEndBookkeeping and clears STATUS3_CHARGED_UP early;
    // restore it before the next pass so later targets keep the x2 until the final pass or tail spends it.
    if (wasChargedUp) {
      attackerBattler.statuses3 = setFlag(attackerBattler.statuses3, STATUS3_CHARGED_UP)
    }
    current = runMovePipeline(performedMove, performedMove, currentTargetId, false)
    recordPass(current)
    allNotes.push(...current.unmodelled.slice(notesBefore))
    allFainted.push(...current.fainted)
    if (current.attackerDamage !== null) allAttackerDamage = (allAttackerDamage ?? 0) + current.attackerDamage
  }

  // BattleScript_EffectExplosion (data/battle_scripts_1.s:3526, :3535): tryfaintmon BS_ATTACKER
  // runs once after the target loop finishes.
  flushDeferredPreFaintClear()

  // Cases 22-30 of Cmd_moveend, ONCE (:4782-4822). Every pass that still had a target reset moveendState to 0 and re-entered
  // the effect script (:4809-4814), so recoil (:4457-4517), Life Orb / Shell Bell (:4823-4827, battle_util.c:6066-6124),
  // changed items (:4656-4665), Pickpocket (:4828-4853) and CLEAR_BITS (:4934-4957) saw only the LAST pass's flags and the
  // action's summed savedDmg. A tail runs only when at least one pass actually reached move-end (a first pass cancelled by
  // sleep/paralysis returns from runMovePipeline before it, and the C's loop never re-enters for it).
  //
  // noEffect: the C's MoveValuesCleanUp (:3761-3768) only clears gMoveResultFlags before a RE-entry, so the flags the tail
  // reads belong to the last pass. If that pass reached move-end, use its own answer. If it did not -- it missed or was
  // blocked by Protect (:1204 sets MOVE_RESULT_MISSED) or could not move (HITMARKER_UNABLE_TO_USE_MOVE, :4463) -- NO_EFFECT
  // (battle.h:389 includes MISSED) is still set, so the tail must treat the move as ineffective: recoil is skipped while
  // Life Orb / Shell Bell, whose gates do not read result flags, still apply on the earlier passes' savedDmg.
  const notesBeforeTail = unmodelled.length
  let tailAttackerDamage: number | null = null
  const tailStatChanges: StatChangeOutcome[] = []
  let tailStatusApplied: StatusAppliedOutcome | null = null
  const tailFainted: number[] = []
  // A function boundary keeps TypeScript from narrowing the closure-assigned accumulator to its `null` initializer.
  const readSpreadTail = (): SpreadTailAccumulator | null => spreadTail
  const tailAcc = readSpreadTail()
  if (tailAcc) {
    const tailOutcome = runMoveEnd({
      state,
      attackerId: battlerId,
      targetId: tailAcc.targetId,
      moveId: performedMove.id,
      chosenMoveId: performedMove.id,
      targetDamage: tailAcc.targetDamage,
      hpDealt: tailAcc.hpDealt,
      noEffect: spreadTailEndSerial === spreadPassSerial ? tailAcc.noEffect : true,
      isCriticalHit: tailAcc.isCriticalHit,
      isSuperEffective: tailAcc.isSuperEffective,
      moveEffect2: tailAcc.moveEffect2,
      resolvedMoveType: tailAcc.resolvedMoveType,
      deps,
      unmodelled,
      fainted: tailFainted,
      ...(spreadChangedItems ? { changedItems: spreadChangedItems } : {}),
      part: 'SPREAD_TAIL',
    })
    tailAttackerDamage = tailOutcome.attackerDamage
    if (tailOutcome.statChanges) tailStatChanges.push(...tailOutcome.statChanges)
    tailStatusApplied = tailOutcome.statusApplied
    allFainted.push(...tailFainted)
    allNotes.push(...unmodelled.slice(notesBeforeTail))
  }

  // The primary fields stay the FIRST pass's (the only target in every single-target
  // consumer's world); `fainted` is the ordered union across passes, `attackerDamage` and
  // the tail's stat/status output the sums, matching what the one action did overall.
  // Per-pass detail is in `targets`.
  const combinedAttackerDamage =
    allAttackerDamage !== null || tailAttackerDamage !== null ? (allAttackerDamage ?? 0) + (tailAttackerDamage ?? 0) : null
  return {
    ...first,
    attackerDamage: combinedAttackerDamage,
    statChanges: tailStatChanges.length > 0 ? [...(first.statChanges ?? []), ...tailStatChanges] : first.statChanges,
    statusApplied: first.statusApplied ?? tailStatusApplied,
    unmodelled: allNotes,
    fainted: allFainted,
    targets: passes,
  }
}

export function buildMoveView(
  id: string,
  deps: StatusBlockDeps,
  state: BattleState,
  battlerId: number,
  attackerItemId: string | null = null,
): TurnOrderMoveView {
  const data = deps.dataContext.move(id)
  // IsKeenEdge(battler, move, GetTypeBeforeUsingMove(move, battler)), battle_main.c:4278.
  // The resolution is target-independent (resolveMoveType reads the attacker, move and
  // field only), and a locked/called/extra view is built before a target is fixed, so
  // the opposing battler is passed only to satisfy the resolver's signature.
  const resolvedMoveType =
    deps.damage?.moveType && state.battlers[battlerId]
      ? deps.damage.moveType(state, battlerId, battlerId ^ 1, id).moveType
      : null
  return {
    id,
    priority: data?.priority ?? 0,
    effect: data?.effect ?? null,
    isStatus: data?.split === 'STATUS',
    // GetTypeBeforeUsingMove's answer (see moveViewFor's comment above).
    resolvedType: resolvedMoveType ?? data?.type ?? 'NORMAL',
    declaredType: data?.type ?? 'NORMAL',
    power: data?.power ?? 0,
    flags: data?.flags ?? {},
    split: data?.split ?? 'STATUS',
    hasStrongJawBoostFlag: false,
    isKeenEdge: isKeenEdgeMove(
      state,
      battlerId,
      id,
      { dataContext: deps.dataContext, grounding: deps.grounding },
      undefined,
      resolvedMoveType,
    ),
    naturalGiftPriority: data?.effect === 'EFFECT_NATURAL_GIFT' ? naturalGiftPriority(attackerItemId) : 0,
    ...resolvePriorityMoveFields(state, battlerId, data, {
      dataContext: deps.dataContext,
      grounding: deps.grounding,
    }),
  }
}

/**
 * Drains gQueuedExtraAttackData, matching HandleAction_TryFinish (src/battle_util.c:751-769)
 * and TryPerformExtraAction (:771-783).
 *
 * In C:
 *   while (gQueuedAttackCount) {
 *       gQueuedExtraAttackData[0] = gQueuedExtraAttackData[gQueuedAttackCount--];
 *       FILTER(IsBattlerAlive(gQueuedExtraAttackData[0].attacker) ||
 *              (gQueuedExtraAttackData[0].ability && gBattleMoves[gQueuedExtraAttackData[0].move].effect == EFFECT_EXPLOSION))
 *       ClearMiscTurnFlags();
 *       gProcessingExtraAttacks = TRUE;
 *       gCurrentActionFuncId = B_ACTION_USE_MOVE;
 *       return TRUE;
 *   }
 *
 * C quirk kept: gQueuedExtraAttackData is named 'queue' but drained via gQueuedAttackCount-- (:776),
 * making it LIFO (pop from end) rather than FIFO.
 */
export function drainQueuedExtraAttacks(
  state: BattleState,
  index: number,
  order: TurnOrder,
  deps: TurnLoopDeps,
  outcomes: ActionOutcome[],
): number | undefined {
  // gBattlerAttacker after the drain is the attacker of the LAST executed extra attack: each popped
  // entry runs HandleAction_UseMove, which sets gBattlerAttacker (src/battle_util.c:180). Entries the
  // FILTER drops never reach UseMove, so they leave it unchanged (:776-778).
  let lastAttacker: number | undefined
  while (state.queuedExtraAttacks.length > 0) {
    const extraAttack = state.queuedExtraAttacks.pop()!
    if (runPoppedExtraAttack(state, extraAttack, index, order, deps, outcomes)) {
      lastAttacker = extraAttack.attacker
    }
  }
  state.processingExtraAttacks = false
  state.currentExtraAttack = null
  return lastAttacker
}

export interface QueuedAttackDrainContext {
  index: number
  order: TurnOrder
  outcomes: ActionOutcome[]
  /**
   * The extra attack's attacker when the caller drained gQueuedAttackCount immediately before this
   * drain (TryPerformExtraAction runs that half and returns BEFORE the switch half,
   * src/battle_util.c:775-787). That last HandleAction_UseMove left gBattlerAttacker on it, so it
   * seeds drainQueuedSwitches's UndoFormChange (:380) ahead of the turn-order battler.
   */
  lastExtraAttacker?: number
}

/**
 * Drains gQueuedSwitchData -- the switch half of TryPerformExtraAction
 * (src/battle_util.c:787-816), reached from HandleAction_TryFinish (:751-769)
 * AFTER the extra-attack half has emptied (in C the two halves are one
 * function that returns after scheduling a single switch; the drain loop here
 * pops continuously because performSwitchAction is synchronous).
 *
 * Per entry, in C's order:
 *   gQueuedSwitchData[0] = gQueuedSwitchData[gQueuedSwitchCount--]   LIFO (:788)
 *   FILTER(IsBattlerAlive(switching) || (SWITCH_MOVE && HEALING_WISH))  -- the
 *       exception does not apply: SWITCH_MOVE is never queued by the sim.
 *   SWITCH_ITEM (:795-799):
 *       FILTER(gBattleMons[source].item == gQueuedSwitchData[0].item)
 *       FILTER_NOT(IsItemNegated(source))
 *       FILTER_NOT(IsUnnerveAbilityOnOpposingSide(source))
 *   SWITCH_ABILITY:
 *       FILTER(BattlerHasAbility(source, ability, FALSE))            (:802)
 *       if (setAbilityState) { if (GetAbilityState(source, ability)) continue;
 *                              SetAbilityState(source, ability, TRUE); } (:803-809)
 *   FILTER(CanBattlerSwitch(switching))                              (:812)
 *   HandleAction_Switch (:383-391): gBattlerTarget = switchingBattler -- so
 *       forceRandomSwitch takes the SOURCE first and the battler being switched
 *       second. gBattlerAttacker becomes sourceBattler only for the duration of
 *       the script: every success path's Cmd_switchineffects BS_TARGET
 *       (battle_script_commands.c:5476-5479) reassigns it to the switched-in
 *       battler, so after a completed switch the local is switchingBattler. A
 *       blocked script's restoreattackerandtargetfrom34 puts sourceBattler back.
 *
 * `canProcessSwitches` (battle_util.c:785) is ported as always-true. The C gates the
 * switch half on it, and TryDoEventsBeforeFirstTurn is the one site that sets it
 * (battle_main.c:3392) before re-entering B_ACTION_TRY_FINISH (:3394-3397). That
 * battle-start drain is `createSession`'s own call to this function, made after
 * `applyBattleStartPass` returns: inside the lead loop the switch half is still
 * filtered out, so the pass must not drain switches itself. Every in-turn call
 * site runs with the flag TRUE.
 *
 * `redrain` re-empties the ATTACK queue after each switch completes: a switch-in
 * ability may queue an entry move (UseEntryMove, battle_util.c:3994-4019), and
 * TryPerformExtraAction checks `gQueuedAttackCount` on every re-entry BEFORE it
 * looks at the switch half (:775-783 before :787-816), so that move must run
 * before the next queued switch -- or, after the last one, before the turn moves
 * on -- instead of sitting in the queue until the next drain site. Callers that
 * don't have a turn position to report omit it, which keeps the old behaviour.
 *
 * Returns gBattlerAttacker after the drain when a real event (an executed extra
 * attack or a completed switch) set it, or undefined when nothing ran that did --
 * the turn-order fallback seed is not reportable because it only exists so
 * UndoFormChange has a value.
 */
export function drainQueuedSwitches(
  state: BattleState,
  deps: TurnLoopDeps,
  unmodelled: string[],
  redrain?: QueuedAttackDrainContext,
): number | undefined {
  // HandleAction_Switch (battle_util.c:378-383): UndoFormChange runs on gBattlerAttacker before
  // gQueuedSwitchData[0] is read. Every caller drains gQueuedAttackCount first, and each executed
  // extra attack left gBattlerAttacker on that attack's attacker (:771-787), so the caller's
  // lastExtraAttacker seeds the variable; absent any extra attack it falls back to the battler
  // whose action triggered the drain.
  let gBattlerAttacker: number | undefined = redrain
    ? (redrain.lastExtraAttacker ?? redrain.order.battlerByTurnOrder[redrain.index])
    : undefined
  // Reported value: only a real event (a drained extra attack or a completed switch), never the
  // turn-order fallback seeded above.
  let finalAttacker: number | undefined = redrain?.lastExtraAttacker
  while (state.queuedSwitches.length > 0) {
    if (redrain && state.queuedExtraAttacks.length > 0) {
      const lastExtra = drainQueuedExtraAttacks(state, redrain.index, redrain.order, deps, redrain.outcomes)
      if (lastExtra !== undefined) {
        gBattlerAttacker = lastExtra
        finalAttacker = lastExtra
      }
    }
    const entry = state.queuedSwitches.pop()!
    const switchingBattler = entry.switchingBattler
    const sourceBattler = entry.sourceBattler

    // FILTER(IsBattlerAlive(switching)) (:790); the HEALING_WISH exception is SWITCH_MOVE-only.
    if (!isBattlerAlive(state, switchingBattler)) continue

    const source = state.battlers[sourceBattler]
    if (entry.cause === 'ITEM') {
      // SWITCH_ITEM (battle_util.c:795-799). `ability` is empty for this cause and must not be read.
      // FILTER(gBattleMons[source].item == gQueuedSwitchData[0].item)
      if (!source || source.mon.itemId !== entry.item) continue
      // FILTER_NOT(IsItemNegated(source)) -- STATUS3_EMBARGO or ABILITY_KLUTZ (:6520-6524).
      if (
        hasFlag(source.statuses3, STATUS3_EMBARGO) ||
        battlerHasSimAbility(state, source, 'ABILITY_KLUTZ', false, sourceBattler, false, deps.dataContext)
      ) {
        continue
      }
      // FILTER_NOT(IsUnnerveAbilityOnOpposingSide(source))
      if (isUnnerveAbilityOnOpposingSide(state, sourceBattler, deps.dataContext)) continue
    } else {
      // FILTER(BattlerHasAbility(source, ability, FALSE)) (:802). FALSE = no Mold Breaker bypass;
      // Neutralizing Gas / Gastro Acid still suppress.
      if (!source || !battlerHasSimAbility(state, source, entry.ability, false, sourceBattler, false, deps.dataContext)) continue

      if (entry.setAbilityState) {
        const slot = findAbilitySlot(source.mon.abilities, entry.ability)
        // GetAbilityState returns 0 and SetAbilityState is a no-op when the ability slot is gone.
        if (slot !== -1 && source.volatiles.abilityState[slot]) continue
        if (slot !== -1) source.volatiles.abilityState[slot] = 1
      }
    }

    // FILTER(CanBattlerSwitch(switching)) (:812).
    if (!canBattlerSwitch(state, switchingBattler)) continue

    const undoBattlerId = gBattlerAttacker ?? sourceBattler

    if (entry.script === 'EJECT_BUTTON') {
      // BattleScript_EjectButtonActivates (data/battle_scripts_1.s:11352-11376). removeitem BS_ATTACKER
      // (:11357) runs BEFORE openpartyscreen (:11359), and the C filters CanBattlerSwitch (:812) before
      // running the script, so the item is consumed only when a switch will happen. The script has no
      // Ingrain / Suction Cups / arena checks -- same as BattleScript_EmergencyExit -- so it takes the
      // same forced switch path. No Random() runs on this script: the player picks through
      // openpartyscreen (:11359) and the AI through GetMostSuitableMonToSwitchInto
      // (src/battle_controller_opponent.c:1645-1656), so the pick comes from deps.replacement exactly
      // as the faint path's does. The C's SWITCH_ITEM branch also sets gLastUsedItem = item
      // (HandleAction_Switch, battle_util.c:393-396); the sim has no such field.
      if (!source) continue
      consumeHeldItem(state, source, unmodelled)
      if (!deps.replacement) {
        unmodelled.push(`drainQueuedSwitches: EJECT_BUTTON queued switch for battler ${switchingBattler} had no deps.replacement supplied -- nothing to switch into`)
        continue
      }
      const chosenIndex = deps.replacement.chooseReplacement(state, switchingBattler, unmodelled)
      const chosenSlot = state.sides[switchingBattler & 1].party[chosenIndex]
      if (!chosenSlot || chosenSlot.speciesId === null || chosenSlot.hp <= 0 || chosenIndex === state.battlers[switchingBattler]?.partyIndex) {
        unmodelled.push(`drainQueuedSwitches: EJECT_BUTTON replacement choice ${chosenIndex} for battler ${switchingBattler} is not a usable party slot`)
        continue
      }
      const switchUnmodelled = performSwitchAction(state, switchingBattler, deps, {
        ignoreEscapePrevention: true,
        forcedPartyIndex: chosenIndex,
        undoFormChangeOf: undoBattlerId,
      })
      unmodelled.push(...switchUnmodelled)
      // BattleScript_EjectButtonActivates ends `switchineffects BS_TARGET` (:11375), and
      // Cmd_switchineffects sets gBattlerAttacker = the switched-in battler (:5476-5479).
      gBattlerAttacker = switchingBattler
      finalAttacker = switchingBattler
      continue
    }

    if (entry.script === 'EMERGENCY_EXIT') {
      // BattleScript_EmergencyExit (data/battle_scripts_1.s:9479-9500) has NO forced-switch blocks:
      // no Ingrain check (STATUS3_ROOTED), no Suction Cups check, and no arena check. The arena
      // exclusion is not from this script: Wimp Out / Emergency Exit gate at schedule time through
      // CanBattlerBeForceSwitched (abilities.cc:2608-2615, called at :2622), while Hollow Ice Zone's
      // schedule (abilities.cc:12178-12196) has no such gate and names the same
      // BattleScript_EmergencyExitPopupNoPause (:12190). Nothing in the script tests BATTLE_TYPE_ARENA.
      // No Random() runs on this script either: the player picks through openpartyscreen (:9487) and
      // the AI through GetMostSuitableMonToSwitchInto (src/battle_controller_opponent.c:1645-1656), so
      // the pick comes from deps.replacement exactly as the faint path's does.
      // ignoreEscapePrevention is true because BattleScript_EmergencyExit reaches switchoutabilities /
      // switchhandleorder without a CanBattlerEscape check.
      if (!deps.replacement) {
        unmodelled.push(`drainQueuedSwitches: EMERGENCY_EXIT queued switch for battler ${switchingBattler} had no deps.replacement supplied -- nothing to switch into`)
        continue
      }
      const chosenIndex = deps.replacement.chooseReplacement(state, switchingBattler, unmodelled)
      const chosenSlot = state.sides[switchingBattler & 1].party[chosenIndex]
      if (!chosenSlot || chosenSlot.speciesId === null || chosenSlot.hp <= 0 || chosenIndex === state.battlers[switchingBattler]?.partyIndex) {
        unmodelled.push(`drainQueuedSwitches: EMERGENCY_EXIT replacement choice ${chosenIndex} for battler ${switchingBattler} is not a usable party slot`)
        continue
      }
      const switchUnmodelled = performSwitchAction(state, switchingBattler, deps, {
        ignoreEscapePrevention: true,
        forcedPartyIndex: chosenIndex,
        undoFormChangeOf: undoBattlerId,
      })
      unmodelled.push(...switchUnmodelled)
      // BattleScript_EmergencyExit ends `switchineffects BS_TARGET` (:9500); Cmd_switchineffects
      // sets gBattlerAttacker = the switched-in battler (battle_script_commands.c:5476-5479).
      gBattlerAttacker = switchingBattler
      finalAttacker = switchingBattler
      continue
    }

    // The Red Card script checks neither BATTLE_TYPE_ARENA nor BATTLE_TYPE_TRAINER, while
    // forceRandomSwitch models Roar's arena gate by returning 'ARENA'. The sim only models
    // queued switches in non-arena battles, so skip the call explicitly instead of letting it
    // return 'ARENA' with no switch and no note.
    if (hasFlag(state.battleTypeFlags, BATTLE_TYPE_ARENA)) {
      const note = `queued switch for battler ${switchingBattler} skipped: BATTLE_TYPE_ARENA is not modelled for Red Card-class switches`
      if (!unmodelled.includes(note)) unmodelled.push(note)
      continue
    }

    // forceRandomSwitch returns after the script (BattleScript_RoarSuccessSwitch ends
    // `switchineffects BS_TARGET`, :7558): a completed switch leaves gBattlerAttacker on the
    // switched-in battler (:5476-5479), while 'BLOCKED'/'ARENA' leaves the script at
    // restoreattackerandtargetfrom34 / BattleScript_ButItFailed, i.e. the sourceBattler saved at
    // HandleAction_Switch :383.
    const phased = forceRandomSwitch(state, sourceBattler, switchingBattler, deps, unmodelled, undoBattlerId)
    gBattlerAttacker = phased === 'SWITCHED' ? switchingBattler : sourceBattler
    finalAttacker = gBattlerAttacker
  }
  // The last switch's own switch-in abilities may have queued an entry move; the C
  // checks the attack queue on the next HandleAction_TryFinish re-entry before
  // anything else (battle_util.c:775-783).
  if (redrain && state.queuedExtraAttacks.length > 0) {
    const lastExtra = drainQueuedExtraAttacks(state, redrain.index, redrain.order, deps, redrain.outcomes)
    if (lastExtra !== undefined) {
      gBattlerAttacker = lastExtra
      finalAttacker = lastExtra
    }
  }
  return finalAttacker
}

/**
 * One already-popped ExtraAttackAction, as TryPerformExtraAction's loop body
 * (src/battle_util.c:771-783) handles it after the pop. Shared by
 * drainQueuedExtraAttacks and executeTurn's preempt path (TryPreemptiveActions
 * pops one entry itself at battle_util.c:829-834, and that entry must run BEFORE
 * the slot's parked action).
 *
 * Returns true when the entry executed, false when the FILTER dropped it
 * (fainted attacker, not the EXPLOSION exception). The drop is unreachable from
 * the preempt path -- TryPreemptiveActions only queues from a holder it just
 * proved alive, and nothing runs in between -- but keeping the same filter
 * means the preempt path cannot drift from the drain path.
 */
function runPoppedExtraAttack(
  state: BattleState,
  extraAttack: ExtraAttackAction,
  index: number,
  order: TurnOrder,
  deps: TurnLoopDeps,
  outcomes: ActionOutcome[],
): boolean {
  const moveData = deps.dataContext.move(extraAttack.move)
  const isExplosion = Boolean(extraAttack.ability) && moveData?.effect === 'EFFECT_EXPLOSION'

  if (!isBattlerAlive(state, extraAttack.attacker) && !isExplosion) {
    return false
  }

  state.processingExtraAttacks = true
  state.currentExtraAttack = extraAttack

  const moveView = buildMoveView(extraAttack.move, deps, state, extraAttack.attacker, state.battlers[extraAttack.attacker]?.mon.itemId ?? null)
  const extraAction: ChosenAction = {
    action: 'USE_MOVE',
    chosenMove: moveView,
    moveToBeUsed: moveView,
    target: extraAttack.target,
  }

  const extraOutcome = executeAction(state, extraAttack.attacker, extraAction, 'USE_MOVE', index, order, deps)
  outcomes.push(extraOutcome)
  state.currentExtraAttack = null
  state.processingExtraAttacks = false
  return true
}

/**
 * HandleWishPerishSongOnTurnEnd state 0 (battle_util.c:2998-3031): the Future Sight /
 * Doom Desire countdown, and the delayed hit when a counter reaches 0.
 *
 * The C walks `gBattleStruct->wishPerishSongBattlerId` from 0 to gBattlersCount-1 --
 * plain battler index order, unlike state 1's Perish Song loop, which uses
 * gBattlerByTurnOrder. `--counter` is evaluated before the `hp != 0` test (:3005), so a
 * fainted holder still ticks to 0 and simply never gets hit.
 *
 * Returns true when the hit fainted someone (the caller then runs end-of-turn
 * replacements, the same handling the Perish Song loop uses).
 *
 * BattleScript_MonTookFutureAttack (data/battle_scripts_1.s:8008-8049) has NO
 * attackcanceler and NO ppreduce: only accuracycheck, damagecalc, adjustdamage, the HP
 * update / messages, tryfaintmon, and `moveendcase MOVEEND_RAGE` +
 * `moveendfromto MOVEEND_ITEM_EFFECTS_ALL, MOVEEND_UPDATE_LAST_MOVES`. This function
 * therefore draws accuracy itself and calls the damage resolver directly rather than
 * going through executeAction's canceller/PP ladder.
 */
function runFutureSightCountdown(
  state: BattleState,
  actions: (ChosenAction | null)[],
  order: TurnOrder,
  deps: TurnLoopDeps,
  unmodelled: string[],
  replaceFainted: () => void,
): void {
  for (let holderId = 0; holderId < state.battlersCount; holderId++) {
    // gAbsentBattlerFlags check (:3003-3007): an absent slot is skipped WITHOUT a decrement.
    if (hasFlag(state.absentBattlerFlags, 1 << holderId)) continue
    const holder = state.battlers[holderId]
    if (!holder) continue
    if (state.field.futureSightCounter[holderId] === 0) continue

    // `--gWishFutureKnock.futureSightCounter[gActiveBattler] == 0` in the C condition (:3005).
    state.field.futureSightCounter[holderId]--
    if (state.field.futureSightCounter[holderId] !== 0 || holder.mon.hp === 0) continue

    const moveId = state.field.futureSightMove[holderId]
    const attackerId = state.field.futureSightAttacker[holderId]
    const power = state.field.futureSightPower[holderId]
    if (!moveId || !state.battlers[attackerId]) continue

    // SIDE_STATUS_FUTUREATTACK clears only when this battler's counter AND its flank
    // partner's are both 0 (:3023-3026). BIT_FLANK is 2 (include/constants/battle.h:46);
    // in singles the partner index is a spare MAX_BATTLERS_COUNT entry that stays 0.
    // C reaches this immediately after BattleScriptExecute -- the miss is resolved INSIDE
    // the queued script (:8010-8013), so the flag clears on a miss too.
    if (
      state.field.futureSightCounter[holderId] === 0 &&
      (state.field.futureSightCounter[holderId ^ 2] ?? 0) === 0
    ) {
      state.sides[holderId & 1].statuses = clearFlag(state.sides[holderId & 1].statuses, SIDE_STATUS_FUTUREATTACK)
    }

    // gBattlerTarget = holder; gBattlerAttacker = futureSightAttacker[holder];
    // gCurrentMove = futureSightMove[holder] (:3013-3016). Only the HOLDER's HP is
    // tested, so a fainted (or replaced) attacker slot is used as-is.
    const attackerTurnIndex = order.battlerByTurnOrder.indexOf(attackerId)
    const targetTurnIndex = order.battlerByTurnOrder.indexOf(holderId)
    const targetHasActedThisTurn =
      attackerTurnIndex >= 0 && targetTurnIndex >= 0 && targetTurnIndex < attackerTurnIndex

    // accuracycheck BattleScript_FutureAttackMiss (:8010-8013): Random() % 100 >= accuracy is a miss.
    // Anticipation's branch (:1427-1432) runs first and skips that draw when it fires.
    const { inputs, gaps } = buildAccuracyInputs(state, attackerId, holderId, moveId, targetHasActedThisTurn, deps)
    unmodelled.push(...gapsToUnmodelled(gaps))
    const accResult = getTotalAccuracy(inputs)
    unmodelled.push(...gapsToUnmodelled(accResult.gaps))
    const futureAnticipationMissed = tryAnticipationMiss(state, attackerId, holderId, moveId, accResult.accuracy, deps, unmodelled)
    // :1433-1436 -- gBattlerAttacker is futureSightAttacker[holder] here (:3013-3016), so the
    // roll's miss arms the ORIGINAL attacker's Blunder Policy. BattleScript_FutureAttackMiss has
    // no moveend, so the flag stays armed for that holder's next move end (the C's global quirk).
    const futureRollMissed = !futureAnticipationMissed && state.rng.random16() % 100 >= accResult.accuracy
    if (futureRollMissed) armBlunderPolicy(state, attackerId, deps)
    if (futureAnticipationMissed || futureRollMissed) {
      // BattleScript_FutureAttackMiss (:8043-8049) only reports failure: no damage, no moveend.
      continue
    }

    const moveView = buildMoveView(moveId, deps, state, attackerId, state.battlers[attackerId]?.mon.itemId ?? null)
    const action: ChosenAction = { action: 'USE_MOVE', chosenMove: moveView, moveToBeUsed: moveView, target: holderId }

    // Cmd_damagecalc (battle_script_commands.c:1605-1610): `if (gCurrentMove ==
    // futureSightMove[target] && futureSightCounter[target] == 0) movePower =
    // futureSightPower[target]`. The sim's resolver already reads a power override
    // from the queued-extra-attack slot, so park the recorded power there for the call.
    const previousProcessing = state.processingExtraAttacks
    const previousExtra = state.currentExtraAttack
    state.processingExtraAttacks = true
    state.currentExtraAttack = { move: moveId, movePower: power, attacker: attackerId, target: holderId }
    let resolution: DamageResolution
    try {
      // BattleScript_MonTookFutureAttack has no critcalc instruction (data/battle_scripts_1.s:8008-8049):
      // it runs accuracycheck, damagecalc, adjustdamage. Cmd_damagecalc passes the global gCritRoll
      // into CalculateMoveDamage without drawing one (battle_script_commands.c:1598-1613), and
      // HandleAction_TryFinish sets gCritRoll = CRIT_ROLL_ONLY_IF_GUARANTEED (battle_util.c:752),
      // which is 1 (include/battle_script_commands.h:78), after every action -- so at this
      // end-of-turn countdown gCritRoll is 1. SetCritFlag's `!(critRoll % critChance)`
      // (:1588-1594) then crits only for a divisor of 1 (a guaranteed crit). The delayed hit
      // therefore draws NO crit random: accuracy (above) then the damage roll.
      resolution = deps.damage.resolve(state, attackerId, holderId, action, {
        targetHasActedThisTurn,
        critRoll: 1, // CRIT_ROLL_ONLY_IF_GUARANTEED
      })
    } finally {
      state.processingExtraAttacks = previousProcessing
      state.currentExtraAttack = previousExtra
    }
    unmodelled.push(...resolution.unmodelled)

    // `tryfaintmon BS_TARGET` (:8035) -> applyDamage. Each holder's script runs on its own pass through
    // BattleTurnPassed (HandleWishPerishSongOnTurnEnd returns TRUE after the first one, battle_util.c:3028),
    // and HandleFaintedMonActions (battle_main.c:3485) replaces the fainted mon before the next holder is
    // visited, so a later holder's attacker slot already holds the replacement.
    const fainted: number[] = []
    const targetHpBefore = holder.mon.hp
    applyDamage(state, holderId, resolution.targetDamage, fainted, deps, undefined, false, false, unmodelled)
    const hpDealt = targetHpBefore - holder.mon.hp
    const noEffect = !(hpDealt > 0 || (resolution.targetDamage ?? 0) > 0)

    // MOVEEND tail (:8037-8042): `moveendcase MOVEEND_RAGE` (case 2) then
    // `moveendfromto MOVEEND_ITEM_EFFECTS_ALL, MOVEEND_UPDATE_LAST_MOVES` (cases 14-17).
    // Case 2 is a no-op here (STATUS2_RAGE is not in the sim's state). Case 14 is
    // applyMoveEndItemEffectsAll. Case 17 is folded into runMoveEndBookkeeping; case 18
    // (MIRROR_MOVE) sits inside that helper but cannot fire because Future Sight / Doom
    // Desire have no mirrorMoveAffected flag, and MOVEEND_CLEAR_BITS (case 30) is turned
    // off because it is outside the C's range. Case 16 (SUBSTITUTE) is left. Case 15's
    // Blunder Policy branch now runs here through runMoveEndBookkeeping.
    applyMoveEndItemEffectsAll(state, deps, unmodelled, { attackerId, targetId: holderId, moveId })
    const recordedAction = actions[attackerId]
    runMoveEndBookkeeping({
      state,
      attackerId,
      targetId: holderId,
      currentMoveId: moveId,
      chosenMoveId:
        recordedAction?.action === 'USE_MOVE' && recordedAction.chosenMove
          ? recordedAction.chosenMove.id
          : MOVE_UNSET,
      deps,
      noEffect,
      moveFailed: noEffect,
      obeys: true,
      fainted,
      clearBits: false,
      // The tail is `moveendfromto MOVEEND_ITEM_EFFECTS_ALL, MOVEEND_UPDATE_LAST_MOVES` (cases 14-17),
      // which stops before case 21's RecordLastUsedMoveBy, so this partial walk must not record.
      recordLastUsedMove: false,
      // Live array: case 15's Blunder Policy branch consumes the item through consumeHeldItem here,
      // which can push Greedy / Power of Alchemy notes.
      unmodelled,
    })
    if (fainted.length > 0) replaceFainted()
  }
}

/**
 * CheckQuickClaw_CustapBerryActivation (src/battle_main.c:4601-4632), the item
 * half only (the Quick Claw / Quick Draw messages are cosmetic). Runs once per
 * turn, after RecalculateMoveOrder(0) and the Focus Punch setup, before the
 * first action -- see the call site in executeTurn. For each battler id in
 * ascending order, all of these must hold:
 *
 *   gChosenActionByBattler == B_ACTION_USE_MOVE               (:4608)
 *   gChosenMoveByBattler != MOVE_FOCUS_PUNCH                 (:4609)
 *   usedCustapBerry || quickDraw                             (:4610)
 *   !(gBattleMons[b].status1 & STATUS1_SLEEP)                (:4611)
 *   !gRoundStructs[b].noValidMoves                           (:4611)
 *
 * Then only a `usedCustapBerry` holder whose RAW hold effect is Custap runs
 * BattleScript_CustapBerryActivation (`removeitem BS_ATTACKER`, data/battle_scripts_1.s:11230-11240);
 * a Quick Claw success also sets usedCustapBerry but removes nothing (:4619-4621),
 * and a Quick Draw activation removes nothing either (:4623-4629).
 *
 * `GetBattlerHoldEffect(b, FALSE)` (:4616) is the RAW read -- Embargo / Klutz are
 * not consulted (battle_util.c:6526-6537), so this must not use the negating
 * `holdEffectOf` the rolls and turn order use. There is no alive check in the C;
 * none is added here.
 *
 * gChosenMoveByBattler is the SELECTION-time move, which executeTurn's `actions`
 * already carries (applyLockedMove / applyEncore may rewrite it). noValidMoves
 * (:4608) is never set by the sim -- a battler with no usable move receives
 * MOVE_STRUGGLE instead (see executeAction's own citation, battle_util.c:212-216),
 * so both are gated.
 *
 * Cmd_removeitem (:6040-6053) clears the item and then calls TryCheekPouch
 * (:6015-6026) with the removed item; unlike the ordinary berry path
 * (finishBerryRemoval) this one sets no ateBerry bit and arms no Cud Chew.
 */
export function checkCustapBerryActivation(
  state: BattleState,
  actions: (ChosenAction | null)[],
  deps: TurnLoopDeps,
  unmodelled: string[],
): void {
  for (let i = 0; i < state.battlersCount; i++) {
    const battler = state.battlers[i]
    if (!battler) continue
    const action = actions[i] ?? null
    const chosenMoveId = action?.action === 'USE_MOVE' && action.chosenMove ? action.chosenMove.id : null
    if (action?.action !== 'USE_MOVE') continue
    if (chosenMoveId === 'MOVE_FOCUS_PUNCH') continue
    if (!battler.round.usedCustapBerry && !battler.round.quickDraw) continue
    if (hasFlag(battler.mon.status1, STATUS1_SLEEP)) continue
    if (battler.round.noValidMoves || chosenMoveId === 'MOVE_STRUGGLE') continue
    // (:4616) only the usedCustapBerry branch runs an item script; Quick Draw's
    // branch (:4626-4632) removes nothing.
    if (!battler.round.usedCustapBerry) continue
    const itemId = battler.mon.itemId
    if (!itemId || deps.dataContext.item(itemId)?.resolvedHoldEffect !== 'HOLD_EFFECT_CUSTAP_BERRY') continue
    // BattleScript_CustapBerryActivation (data/battle_scripts_1.s:11230-11240): removeitem BS_ATTACKER
    consumeHeldItem(state, battler, unmodelled)
    tryCheekPouch(state, i, itemId, deps, unmodelled)
  }
}

export function executeTurn(state: BattleState, actions: (ChosenAction | null)[], deps: TurnLoopDeps): TurnOutcome {
  // HandleBattleEvents (src/battle_main.c:5888, :3417, :3527)
  const battleEventsUnmodelled: string[] = []
  runBattleEvents(
    state,
    {
      dataContext: deps.dataContext,
      grounding: deps.grounding,
    },
    battleEventsUnmodelled,
  )

  assertNoPerBattlerQuash(state)
  clearStartedFlags(state)
  actions = actions.map((a, id) => applyEncore(state, id, applyLockedMove(state, id, a, deps), deps))

  // Start-of-turn Speed-granting rolls, one else-if chain per battler in battler id
  // order -- SetActionsAndBattlersTurnOrder, battle_main.c:4400-4414:
  //
  //   if (!IsBattlerAlive(i)) continue;
  //   else if (BattlerHasAbility(i, ABILITY_QUICK_DRAW, TRUE) && (Random() % 100) < 30) quickDraw = TRUE;
  //   else if (GetBattlerHoldEffect(i, TRUE) == HOLD_EFFECT_QUICK_CLAW && (Random() % 100) < GetBattlerHoldEffectParam(i)) usedCustapBerry = TRUE;
  //   else if (!IsUnnerveAbilityOnOpposingSide(i) && GetBattlerHoldEffect(i, TRUE) == HOLD_EFFECT_CUSTAP_BERRY
  //            && HasEnoughHpToEatBerry(i, 4, gBattleMons[i].item)) usedCustapBerry = TRUE;
  //
  // `&&` short-circuits in the C too, so only a holder draws: a Quick Draw holder whose
  // roll fails falls through and draws again for a Quick Claw it also holds, and a
  // battler holding neither item draws nothing. A Quick Draw success never reaches the
  // item branches (that is the else-if, not an independent check).
  for (let i = 0; i < state.battlersCount; i++) {
    const b = state.battlers[i]
    if (!b || b.mon.hp === 0) continue
    const holdEffect = deps.grounding.holdEffectOf(i)
    // BattlerHasAbility(i, ABILITY_QUICK_DRAW, TRUE): the holder is its own attacker, so
    // IsSuppressed's Mold Breaker half cannot apply (battle_util.c:9253-9261); the
    // Neutralizing Gas / Gastro Acid half still does.
    if (
      battlerHasSimAbility(state, b, 'ABILITY_QUICK_DRAW', true, i, false, deps.dataContext) &&
      state.rng.random16() % 100 < 30
    ) {
      b.round.quickDraw = true
    } else if (
      holdEffect === 'HOLD_EFFECT_QUICK_CLAW' &&
      // GetBattlerHoldEffectParam(i) -- gItems[item].holdEffectParam, items.json's
      // holdEffectStrength (20 for ITEM_QUICK_CLAW). Not hard-coded (aiCalcDamage.ts:84).
      state.rng.random16() % 100 < (b.mon.itemId ? (deps.dataContext.item(b.mon.itemId)?.holdEffectStrength ?? 0) : 0)
    ) {
      b.round.usedCustapBerry = true
    } else if (
      !isUnnerveAbilityOnOpposingSide(state, i, deps.dataContext) &&
      holdEffect === 'HOLD_EFFECT_CUSTAP_BERRY'
    ) {
      const hasGluttony = battlerHasSimAbility(state, b, 'ABILITY_GLUTTONY', false, i, false, deps.dataContext)
      const threshold = Math.floor(b.mon.maxHp / (hasGluttony ? 2 : 4))
      if (b.mon.hp <= threshold) {
        b.round.usedCustapBerry = true
      }
    }
  }

  const ctx = buildTurnOrderContext(state, deps)
  const order = setActionsAndBattlersTurnOrder(state, actions)
  for (let i = 0; i < state.battlersCount; i++) {
    const a = actions[i]
    if (a?.action === 'USE_MOVE' && a.chosenMove) {
      // battle_main.c:3691 -- an encored battler's chosenMovePositions is its encoredMovePos
      // outright, not the index of the move the action now carries: under
      // HandleAction_UseMove:229-235 the slot no longer holds the encored move at all, so the
      // indexOf lookup below would find nothing (and Sucker Punch / Encore's own PP test in
      // moveEnd read this slot). applyEncore is the only writer of `targetFromGetMoveTarget`
      // and it never touches a locked battler's action (:217-219 wins), whose move is a
      // locked-move swap instead.
      const encoredPos = a.targetFromGetMoveTarget ? state.battlers[i]?.volatiles.encoredMovePos : undefined
      const pos = encoredPos ?? (state.battlers[i]?.mon.moves.indexOf(a.chosenMove.id) ?? -1)
      state.chosenMovePositions[i] = pos >= 0 ? pos : 0
      // battle_main.c:3916 -- the normal move-chosen branch stores the controller's chosen
      // target in gBattleStruct->moveTarget[gActiveBattler]. The encored branch at
      // battle_main.c:3687-3692 does NOT write moveTarget, so an encored action
      // (`targetFromGetMoveTarget`) keeps whatever value was there before.
      if (!a.targetFromGetMoveTarget && a.target !== null) state.moveTarget[i] = a.target
    }
  }
  const outcomes: ActionOutcome[] = []
  // drainQueuedSwitches's own channel: performSwitchAction's switch-in gaps plus the arena skip.
  // Kept apart from every ActionOutcome's `unmodelled` because a queued switch is not an action.
  const switchUnmodelled: string[] = []

  // CheckMegaEvolutionBeforeTurn (battle_main.c:4513-4541) and TryChangeTurnOrder (:4545-4549).
  // Both CheckMegaEvolutionBeforeTurn (:4515-4517), CheckFocusPunch_ClearVarsBeforeTurnStarts
  // (:4571-4573), and CheckQuickClaw_CustapBerryActivation (:4605-4607) loop `battlerId < gBattlersCount`
  // assigning `gBattlerAttacker = battlerId`, leaving `gBattlerAttacker = gBattlersCount - 1` before
  // action 0 runs.
  const megaEvolved = checkMegaEvolutionBeforeTurn(state, actions, order, deps)
  const megaEvolutions = megaEvolved.length
  let lastAttackerId = state.battlersCount - 1

  // RunTurnActionsFunctions, battle_main.c:3320 -- drain any attacks queued before first action.
  // TryDoEventsBeforeFirstTurn's `else if (gQueuedAttackCount) { ... = B_ACTION_TRY_FINISH; }` routes
  // through TryPerformExtraAction, whose switch half then also runs before the first action.
  if (state.queuedExtraAttacks.length > 0 || state.queuedSwitches.length > 0) {
    const lastExtraAttacker = drainQueuedExtraAttacks(state, 0, order, deps, outcomes)
    const afterDrain = drainQueuedSwitches(state, deps, switchUnmodelled, { index: 0, order, outcomes, lastExtraAttacker }) ?? lastExtraAttacker
    if (afterDrain !== undefined) lastAttackerId = afterDrain
  }

  for (let index = 0; index < order.battlerByTurnOrder.length; index++) {
    // HandleAction_ActionFinished's TurnStructsClear (:856) runs after every
    // action; clearing at the top of each iteration (and once after the loop)
    // is equivalent and survives every `continue` below.
    turnStructsClear(state)
    // :849 -- the finished action's battler gets its pending-switch slot reset
    // to PARTY_SIZE before the re-sort; recalculateMoveOrder only touches slots
    // >= index, so [index - 1] is still that battler.
    if (index > 0) {
      const prevBattlerId = order.battlerByTurnOrder[index - 1]
      resetPendingSwitch(state, prevBattlerId)
      // :857-858 gLastLandedMoves[gBattlerAttacker] = 0; gLastHitByType[gBattlerAttacker] = 0;
      const prevBattler = state.battlers[prevBattlerId]
      if (prevBattler && actions[prevBattlerId]) {
        prevBattler.lastLandedMove = null
        prevBattler.lastHitByType = null
      }
    }
    // :4546 / :839 / :851 -- re-sort THIS slot before reading who is in it.
    recalculateMoveOrder(order, state, actions, index, false, ctx, deps.statStageRatios)

    // CheckQuickClaw_CustapBerryActivation (battle_main.c:4601-4632) runs ONCE, after
    // RecalculateMoveOrder(0) (:4546) and the Focus Punch setup (:4568-4599), and before
    // TryClearRageAndFuryCutter / TryPreemptiveActions (:4636-4639). It must not run before
    // the slot-0 re-sort: eating the berry can switch on Unburden, which in the C cannot
    // change who is in slot 0.
    if (index === 0) checkCustapBerryActivation(state, actions, deps, switchUnmodelled)

    const battlerId = order.battlerByTurnOrder[index]
    const action = actions[battlerId] ?? null
    const actionKind = order.actionsByTurnOrder[index]

    // TryPreemptiveActions (src/battle_util.c:821-835), called before EVERY
    // action slot including slot 0 (battle_main.c:4639; a preempt queued before
    // slot 0 is drained by the pre-loop drain above, so this only adds the
    // abilities' own queueing). If a hook queued anything, :829-834 parks the
    // pending action in gDelayedTurnActionId and pops the LAST entry, and
    // HandleAction_TryFinish (:751-769) restores the parked action only after
    // TryPerformExtraAction (:771-783) has emptied the whole queue. So every
    // entry queued here runs, LIFO, BEFORE the slot's own action -- which is
    // what drainQueuedExtraAttacks does, its first pop being :831-833's.
    tryPreemptiveActions(state, index, order, actions, deps)
    if (state.queuedExtraAttacks.length > 0 || state.queuedSwitches.length > 0) {
      const lastExtraAttacker = drainQueuedExtraAttacks(state, index, order, deps, outcomes)
      const afterDrain = drainQueuedSwitches(state, deps, switchUnmodelled, { index, order, outcomes, lastExtraAttacker }) ?? lastExtraAttacker
      if (afterDrain !== undefined) lastAttackerId = afterDrain
    }

    // B_ACTION_FINISHED (include/battle.h:37): UseTurnAttackAsPursuit overwrote
    // this slot's entry (src/abilities.cc:414) because the holder's chosen move
    // already ran as the preempt attack. The slot is still consumed; the C
    // dispatches HandleAction_ActionFinished for it, which the top of this
    // iteration already did, and no action body runs.
    if (actionKind === 'FINISHED') continue

    // BattleScript_ActionSwitch's jumpifnopursuitswitchdmg reads the FOES' chosen actions (both
    // foes in doubles, RIGHT pass then LEFT), which this battler's own `action` cannot supply, so
    // resolve them here where the whole actions array is in scope.
    const pursuit = actionKind === 'SWITCH' ? findPursuitAttacker(state, battlerId, actions) : null
    const outcome = executeAction(state, battlerId, action, actionKind, index, order, deps, pursuit, lastAttackerId)
    outcomes.push(outcome)
    if (!outcome.battleOver) {
      // HandleAction_UseMove (battle_util.c:180) and HandleAction_Switch (:406) both leave
      // gBattlerAttacker = battlerId (BattleScript_ActionSwitch's swapattackerwithtarget pairs
      // around Pursuit restore it, and Cmd_switchineffects BS_ATTACKER keeps it on battlerId).
      lastAttackerId = battlerId
    }
    // Drain queued extra attacks, then queued switches, immediately after the action finishes,
    // matching HandleAction_TryFinish -> TryPerformExtraAction (battle_util.c:751-816).
    const lastExtraAttacker = drainQueuedExtraAttacks(state, index, order, deps, outcomes)
    const afterDrain = drainQueuedSwitches(state, deps, switchUnmodelled, { index, order, outcomes, lastExtraAttacker }) ?? lastExtraAttacker
    if (afterDrain !== undefined) lastAttackerId = afterDrain
  }
  turnStructsClear(state)
  // ClearMiscTurnFlags (battle_util.c:859).
  state.myceliumMightMarker = false
  const lastActor = order.battlerByTurnOrder[order.battlerByTurnOrder.length - 1]
  if (lastActor !== undefined) {
    resetPendingSwitch(state, lastActor)
    // :857-858 gLastLandedMoves[gBattlerAttacker] = 0; gLastHitByType[gBattlerAttacker] = 0;
    const lastBattler = state.battlers[lastActor]
    if (lastBattler && actions[lastActor]) {
      lastBattler.lastLandedMove = null
      lastBattler.lastHitByType = null
    }
  }

  deps.onActionsEnd?.()

  // BattleTurnPassed, battle_main.c:3465-3481: TurnValuesCleanUp(TRUE), then
  // DoFieldEndTurnEffects (fieldEndTurn.ts) and DoBattlerEndTurnEffects
  // (endTurn.ts), in that order, THEN HandleFaintedMonActions (switchIn.ts's
  // applyEndOfTurnReplacements, below) and HandleWishPerishSongOnTurnEnd
  // (below), and only after all of that does
  // gBattleResults.battleTurnCounter++ run (:3508-3511). Both residual
  // ladders therefore belong HERE, before the counter increment below -- not
  // after it. fieldEndTurn's own ENDTURN_ORDER recomputes gBattlerByTurnOrder;
  // endTurn's battler ladder receives THAT order, not this function's own
  // `order` (see fieldEndTurn.ts's header).
  //
  // BattleTurnPassed's own gate, `if (gBattleOutcome == 0 && !ranEndTurnEffects)
  // { if (DoFieldEndTurnEffects()) return; if (DoBattlerEndTurnEffects())
  // return; ... }` (:3479): when the outcome is ALREADY decided going into
  // this phase (a mid-turn action faint, per this batch's own extension --
  // see the action loop's own citation above), NEITHER ladder runs at all.
  // When the outcome becomes decided PARTWAY THROUGH the field ladder (a
  // fainting weather/terrain tick), fieldEndTurn.ts's own per-battler loops
  // stop early (see that module's own citation), and the battler ladder
  // (endTurn.ts) is skipped entirely here -- the real C achieves the same
  // result via re-entering BattleTurnPassed on its next call and finding
  // gBattleOutcome != 0 before DoBattlerEndTurnEffects ever runs.
  let endTurnOrder: number[] = []
  let fieldEndTurn: EndTurnEffectResult[] = []
  let fieldEndTurnUnmodelled: string[] = []
  let endTurn: EndTurnEffectResult[] = []
  let endTurnUnmodelled: string[] = []
  if (!state.battleOutcome) {
    const fieldResult = runFieldEndTurnEffects(state, ctx, deps.statStageRatios, deps.grounding, deps.dataContext)
    endTurnOrder = fieldResult.order
    fieldEndTurn = fieldResult.results
    fieldEndTurnUnmodelled = fieldResult.unmodelled
    if (!state.battleOutcome) {
      const battlerResult = runEndTurnEffects(state, endTurnOrder, deps.dataContext, {
        grounding: deps.grounding,
        statStageRatios: deps.statStageRatios,
        // gChosenMoveByBattler (battle_main.c:3690, :3914): still set during the end-turn phase, cleared only after it (:3517-3520).
        chosenMoveByBattler: Array.from({ length: state.battlersCount }, (_, id) => {
          const action = actions[id]
          return action?.action === 'USE_MOVE' && action.chosenMove ? action.chosenMove.id : null
        }),
        // endTurn.ts cannot import moveEffects.ts back (moveEffects imports endTurn), so the
        // Cud Chew / Craving consumeberry is injected here with the loop's own TurnLoopDeps.
        consumeBerryWithOverride: (s, attackerId, battlerId, moveId, unmodelled, statChanges, restoreItem) =>
          consumeBerryWithOverride(s, attackerId, battlerId, moveId, deps, unmodelled, statChanges, restoreItem),
      })
      endTurn = battlerResult.results
      endTurnUnmodelled = battlerResult.unmodelled
    }
  }

  // BattleTurnPassed, battle_main.c:3483: if (gQueuedAttackCount || gQueuedSwitchCount) return;
  // Extra attacks and switches queued during end-turn run before replacements and wish/perish song.
  if (!state.battleOutcome && (state.queuedExtraAttacks.length > 0 || state.queuedSwitches.length > 0)) {
    const lastExtraAttacker = drainQueuedExtraAttacks(state, order.battlerByTurnOrder.length - 1, order, deps, outcomes)
    drainQueuedSwitches(state, deps, switchUnmodelled, {
      index: order.battlerByTurnOrder.length - 1,
      order,
      outcomes,
      lastExtraAttacker,
    })
  }

  // HandleFaintedMonActions's state-3 gate is exactly "the whole turn (both
  // ladders) is done" -- see switchIn.ts's own header for why this is the one
  // place this batch calls applyEndOfTurnReplacements, and why it is a no-op
  // both when deps.replacement was never supplied (every pre-this-batch
  // caller) and when state.battleOutcome is already set (no switch-in UI
  // exists once the battle is decided).
  const replacementUnmodelled: string[] = []
  if (deps.replacement) applyEndOfTurnReplacements(state, deps.replacement, deps, replacementUnmodelled)
  // BattleTurnPassed, battle_main.c:3474-3477, 3485: extra attacks and switches queued by replacement
  // switch-in abilities run before wish/perish song and continue-battle cleanup.
  if (!state.battleOutcome && (state.queuedExtraAttacks.length > 0 || state.queuedSwitches.length > 0)) {
    const lastExtraAttacker = drainQueuedExtraAttacks(state, Math.max(0, order.battlerByTurnOrder.length - 1), order, deps, outcomes)
    drainQueuedSwitches(state, deps, switchUnmodelled, {
      index: Math.max(0, order.battlerByTurnOrder.length - 1),
      order,
      outcomes,
      lastExtraAttacker,
    })
  }

  // HandleWishPerishSongOnTurnEnd (battle_util.c:2997-3078) in C has state 0: futureSightCounter (:2998-3031),
  // state 1: perishSongTimer (:3032-3053), state 2: arenaTurnCounter (:3060-3072). Wish itself is not
  // in HandleWishPerishSongOnTurnEnd; it is in DoFieldEndTurnEffects / ENDTURN_WISH (battle_util.c:1943-1958)
  // in fieldEndTurn.ts, which runs during runFieldEndTurnEffects above.
  // State 0 precedes state 1 (:3001 vs :3032), so the Future Sight countdown/hit runs first.
  if (!state.battleOutcome) {
    const futureSightUnmodelled: string[] = []
    runFutureSightCountdown(state, actions, order, deps, futureSightUnmodelled, () => {
      if (deps.replacement) {
        applyEndOfTurnReplacements(state, deps.replacement, deps, replacementUnmodelled)
        if (!state.battleOutcome && (state.queuedExtraAttacks.length > 0 || state.queuedSwitches.length > 0)) {
          const lastExtraAttacker = drainQueuedExtraAttacks(state, Math.max(0, order.battlerByTurnOrder.length - 1), order, deps, outcomes)
          drainQueuedSwitches(state, deps, switchUnmodelled, {
            index: Math.max(0, order.battlerByTurnOrder.length - 1),
            order,
            outcomes,
            lastExtraAttacker,
          })
        }
      }
    })
    endTurnUnmodelled.push(...futureSightUnmodelled)
  }
  // HandleWishPerishSongOnTurnEnd's perishSongTimer runs after HandleFaintedMonActions
  // (battle_main.c:3485-3489), over gBattlerByTurnOrder (endTurnOrder) skipping absent battlers.
  // BattleScript_PerishSongTakesLife's faint is then replaced on the next HandleFaintedMonActions pass.
  if (!state.battleOutcome) {
    let perishFainted = false
    for (const bId of endTurnOrder) {
      const b = state.battlers[bId]
      if (!b || hasFlag(state.absentBattlerFlags, 1 << bId) || !hasFlag(b.statuses3, STATUS3_PERISH_SONG)) continue
      if (b.volatiles.perishSongTimer === 0) {
        b.statuses3 = clearFlag(b.statuses3, STATUS3_PERISH_SONG)
        const faintedList: number[] = []
        applyDamage(state, bId, b.mon.hp, faintedList, deps, undefined, false, false, endTurnUnmodelled)
        if (faintedList.length) perishFainted = true
      } else {
        b.volatiles.perishSongTimer--
      }
    }
    if (perishFainted && deps.replacement) {
      applyEndOfTurnReplacements(state, deps.replacement, deps, replacementUnmodelled)
      if (!state.battleOutcome && (state.queuedExtraAttacks.length > 0 || state.queuedSwitches.length > 0)) {
        const lastExtraAttacker = drainQueuedExtraAttacks(state, Math.max(0, order.battlerByTurnOrder.length - 1), order, deps, outcomes)
        drainQueuedSwitches(state, deps, switchUnmodelled, {
          index: Math.max(0, order.battlerByTurnOrder.length - 1),
          order,
          outcomes,
          lastExtraAttacker,
        })
      }
    }
  }

  // TurnValuesCleanUp(FALSE), battle_main.c:3492: ZERO(gRoundStructs[i])
  roundStructsClear(state)
  // ClearMiscTurnFlags (battle_main.c:3491).
  state.myceliumMightMarker = false

  // HandleEndTurn_ContinueBattle, battle_main.c:3446-3447: gQueuedAttackCount = 0; gQueuedSwitchCount = 0;
  state.queuedExtraAttacks = []
  state.queuedSwitches = []
  state.processingExtraAttacks = false
  state.currentExtraAttack = null

  // BattleCleanUp / battle_main.c:4830: UndoMegaEvolution for all player party slots at battle end
  if (state.battleOutcome !== null) {
    for (let i = 0; i < PARTY_SIZE; i++) {
      undoMegaEvolution(state, B_SIDE_PLAYER, i, deps.dataContext)
    }
  }

  // battle_main.c increments gBattleResults.battleTurnCounter after the action
  // loop and the end-turn ladders above; state.turnCount is therefore the
  // zero-based counter while resolving this turn (turn 1 is 0), matching
  // bridge.ts's parity checks. battle_main.c:3512-3513 saturates the u8
  // counter at 0xFF.
  state.turnCount = Math.min(0xFF, state.turnCount + 1)
  state.battleEventsDone = false
  return {
    actions: outcomes,
    order,
    endTurn,
    endTurnUnmodelled,
    switchUnmodelled,
    fieldEndTurn,
    fieldEndTurnUnmodelled,
    endTurnOrder,
    outcome: state.battleOutcome,
    replacementUnmodelled,
    megaEvolutions,
    megaEvolved,
    battleEventsUnmodelled,
  }
}
