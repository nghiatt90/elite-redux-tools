// AtkCanceller_UnableToUseMove, battle_util.c:3199-3567 -- the ladder
// Cmd_attackcanceler (battle_script_commands.c:1046-1081, the call at :1081)
// runs before every move, and which can stop the move outright. Script order
// confirmed from BattleScript_EffectHit (data/battle_scripts_1.s:216-219):
// attackcanceler -> accuracycheck -> attackstring -> ppreduce, and a cancelled
// action's own script (e.g. BattleScript_MoveUsedIsAsleep, :8594-8598) `goto`s
// straight to BattleScript_MoveEnd -- none of those three run for a cancelled
// move. Verified by reading BattleScript_MoveUsedIsAsleep/-IsFrozen/
// -IsParalyzed/-Flinched, all of which `goto BattleScript_MoveEnd` with no
// intervening ppreduce.
//
// THE LOOP-EXIT RULE, easy to miss from the C: AtkCanceller_UnableToUseMove is
// a do-while over the enum below (gBattleStruct->atkCancellerTracker), and the
// loop exits the INSTANT any case sets its local `effect` nonzero -- not only
// on a hard cancel (effect=1), but also on a "resolved, not cancelled" event
// like waking from sleep or a confusion-wore-off (effect=3) or thawing
// (effect=2). An action that wakes up this turn therefore skips every LATER
// enum entry (paralysis, confusion, ...) for that same call. This port is a
// straight-line function that returns at the first branch that produces ANY
// outcome, cancelling or not, to match that exactly.
//
// Enum order (battle_util.c:3164-3187), and what this batch does with each:
//
//   CANCELLER_FLAGS       Ported -- unconditional, no RNG, never stops the ladder.
//   CANCELLER_ASLEEP      Ported.
//   CANCELLER_FROZEN      Ported.
//   CANCELLER_TRUANT      Ported -- volatiles.abilityState is real per-battler
//                          state (state.ts's own doc names it GetAbilityState's
//                          backing store); nothing else in the sim writes it,
//                          same as sleep/paralysis/confusion being externally
//                          settable statuses a caller can construct directly.
//   CANCELLER_RECHARGE    Ported -- STATUS2_RECHARGE's writer is the
//                          MOVE_EFFECT_RECHARGE move effect
//                          (battle_script_commands.c:2813-2819, reached from
//                          BattleScript_EffectRecharge), which also arms
//                          volatiles.rechargeTimer = 2. It is ported at
//                          moveEffects.ts, searched as
//                          `baseEffectNum === MOVE_EFFECT_RECHARGE` (~line 12330).
//                          This branch rejects the forced next move and clears
//                          the flag plus the timer (:3296-3297).
//   CANCELLER_FLINCH      Ported.
//   CANCELLER_DISABLED    Ported (:3315-3325) -- cancels move if it matches
//                          volatiles.disabledMove.
//   CANCELLER_GRAVITY     Ported (:3337-3347) -- cancels moves named by
//                          IsGravityPreventingMove (battle_util.c:1379-1398)
//                          when STATUS_FIELD_GRAVITY is active and Clueless is not.
//   CANCELLER_HEAL_BLOCKED Ported (:3326-3336) -- cancels status healing moves
//                          under STATUS3_HEAL_BLOCK or opposing Permanence.
//   CANCELLER_TAUNTED     Ported (:3348-3357) -- cancels power == 0 moves under
//                          volatiles.tauntTimer.
//   CANCELLER_IMPRISONED  Ported (:3358-3367) -- cancels moves known by an opposing
//                          battler with STATUS3_IMPRISONED_OTHERS.
//   CANCELLER_PARALYSED   Ported. Hell mode's disableParalysisCancel clause
//                          (isHellMode() && side !== B_SIDE_PLAYER, :3402) is
//                          not modelled -- Hell mode is out of scope (CLAUDE.md,
//                          plan decision 2) -- so it is always false here and
//                          every paralysis draw applies to both sides equally.
//   CANCELLER_BIDE        Ported (:3414-3435) -- decrements status2 bide counter; stores energy or unleashes.
//   CANCELLER_THAW        Ported.
//   CANCELLER_POWDER_MOVE Ported when the caller supplies a data context and grounding
//                          (turn.ts always does): a powder move (FLAG_POWDER) aimed at
//                          someone else is cancelled when IsPowderImmune
//                          (battle_util.c:3190-3197 -- Mycelium Might bypass, Grass,
//                          Safety Goggles, powderImmune, Bug pollinateImmunities)
//                          returns true. This jumps to BattleScript_PowderMoveNoEffect
//                          (data/battle_scripts_1.s:8707-8723), which still spends one
//                          PP (:8709) and cancels multi-turn moves (:8721) but draws no
//                          accuracy -- turn.ts does the PP deduction for this reason.
//   CANCELLER_POWDER_STATUS Ported (:3468-3477) -- a STATUS2_POWDER attacker whose
//                          move type resolves to Fire (GET_MOVE_TYPE,
//                          include/battle.h:735-740; the sim resolves the -ate
//                          hooks through resolveEffectiveMoveType) is cancelled for
//                          maxHP / 4 (0 under IsMagicGuardProtected,
//                          battle_util.c:2384, :3474), after
//                          BattleScript_MoveUsedPowder's own ppreduce
//                          (data/battle_scripts_1.s:8772). turn.ts applies the
//                          self-damage and spends the PP.
//   CANCELLER_THROAT_CHOP Ported (:3481-3490) -- sound moves blocked while throatChopTimer > 0.
//   CANCELLER_SKY_DROP    Ported (:3264-3271) -- cancels moves if attacker is skyDropped (no PP deducted).
//   CANCELLER_QUICK_GUARD Ported (:3272-3280) -- gProcessingExtraAttacks is never
//                          set in the sim. Priority comes from the action's own
//                          TurnOrderMoveView; with none supplied the check is skipped.
//   CANCELLER_PSYCHIC_TERRAIN Ported (:3542-3551) -- gProcessingExtraAttacks is
//                          never set in the sim. Priority comes from the action's
//                          own TurnOrderMoveView; with none supplied the check is
//                          skipped.
//   CANCELLER_CONFUSED    Ported, except the self-hit's own damage (see below).
//                          NOTE: this case's C SOURCE TEXT appears earlier in the
//                          file than CANCELLER_PARALYSED/THAW/POWDER_*, but its
//                          ENUM value (20) places it near the very end of the
//                          ladder; ported in ENUM order, not source order.
//   CANCELLER_MULTIHIT_MOVES Ported (fix cycle 6). Never stops the ladder in
//                          the C either -- no case in GetMultihitType's own
//                          switch (:3568-3605) or the CANCELLER_MULTIHIT_MOVES
//                          switch (:3491-3541) sets `effect`, only
//                          gTurnStructs.multiHitCounter. Draws RNG from
//                          state.rng for MULTIHIT_FOUR_OR_FIVE (one draw,
//                          :3516) and MULTIHIT_TWO_TO_FIVE (two draws, :3520)
//                          -- every other MultihitType is a fixed count with
//                          no draw at all. GetMultihitType's `hitCountOverride`
//                          check (:3569-3575) is GAPPED, only when the move is
//                          one of the six moves.json/er-config's own MoveList
//                          textproto (pinned SHA) actually sets it on
//                          (MOVE_TWINEEDLE, MOVE_CROSS_POISON,
//                          MOVE_DOUBLE_IRON_BASH, MOVE_DOUBLE_SHOCK,
//                          MOVE_RAPID_RIVER: hit_count=2; MOVE_CHILLER:
//                          hit_count=3) -- the field exists in the C
//                          (pokemon.h:290) and in the source proto
//                          (MoveList.proto:135 hit_count) but nothing in the
//                          pipeline emits it into moves.json/SimMoveData, and
//                          none of these six moves' own effects
//                          (EFFECT_POISON_HIT/FLINCH_HIT/BURN_UP/DRENCH_HIT/
//                          FROSTBITE_HIT) is one GetMultihitType's effect
//                          switch recognises either, so without the override
//                          this port sees them as MULTIHIT_SINGLE. Both of the
//                          override's own values (2, 3) are fixed counts with
//                          NO Random() call, so this gap costs multiHitCounter
//                          fidelity for exactly these six moves, never an RNG
//                          draw. EFFECT_DOUBLE_HIT's own `argument == 3` check
//                          (:3589) is ported for real via SimMoveData's new
//                          `argumentInt` (moves.json already carries it; see
//                          dataContext.ts) -- also a fixed count either way,
//                          no draw. MULTIHIT_BEAT_UP (:3523-3538) is ported
//                          for real from `state.sides[...].party`: HP,
//                          species-presence and status are all real
//                          SimPartyMon fields; the C's egg check
//                          (MON_DATA_IS_EGG) is always false here, matching
//                          state.ts's SimPartyMon doc ("Eggs cannot occur in
//                          the 40 fights and are not modelled"), not a
//                          per-call gap. PREPARE_BYTE_NUMBER_BUFFER (:3540) is
//                          a UI-only display-string prep with no gameplay
//                          effect, same "nothing to be wrong about" precedent
//                          as turn.ts's deductPp transformed/mimicked-move
//                          branch -- not modelled, not a gap.
//
// Every RNG draw below is state.rng.random16(), in this exact order, matching
// the C's Random() call sites cited on each branch.

import type { BattleState, BattlerState } from './state'
import type { SimDataContext, SimMoveData } from './dataContext'
import type { AbilitySlots } from '../abilities/dispatch'
import { battlerHasAbility } from '../abilities/dispatch'
import { getMovePriority, type TurnOrderMoveView } from './turnOrder'
import {
  STATUS1_FREEZE,
  STATUS1_FROSTBITE,
  STATUS1_PARALYSIS,
  STATUS1_SLEEP,
  STATUS2_BIDE,
  STATUS2_BIDE_TURN,
  STATUS2_CONFUSION,
  STATUS2_DESTINY_BOND,
  STATUS2_FLINCHED,
  STATUS2_MULTIPLETURNS,
  STATUS2_NIGHTMARE,
  STATUS2_POWDER,
  STATUS2_RECHARGE,
  STATUS3_GRUDGE,
  STATUS3_HEAL_BLOCK,
  STATUS3_IMPRISONED_OTHERS,
  STATUS_FIELD_GRAVITY,
  STATUS_FIELD_PSYCHIC_TERRAIN,
  clearFlag,
  getCounter,
  hasFlag,
  setCounter,
} from './constants'
import { cancelMultiTurnMoves, isBattlerTerrainAffected, isPowderImmune, isSoundMove, type StatusDeps } from './statusEffects'
import { isAbilityAliveOnOpposingSide } from './turn'
import { isGravityActive, type GroundingContext } from './grounding'
import { NO_GROUNDING } from './endTurn'
import { weatherFromBitfield } from './bridge'
import { isMoveAffectedByParentalBond, parentalBondHitCount } from '../multiHit'
import { computeParentalBondTrigger, resolveEffectiveMoveType } from '../abilities/dispatchCalc'
import type { OnParentalBondInputs } from '../abilities/types'

export const CANCEL_REASONS = [
  'SLEEP',
  'FREEZE',
  'PARALYSIS',
  'FLINCH',
  'TRUANT',
  'RECHARGE',
  'CONFUSION',
  'DISABLE',
  'GRAVITY',
  'HEAL_BLOCK',
  'TAUNT',
  'IMPRISON',
  'BIDE',
  'SKY_DROP',
  'QUICK_GUARD',
  'PSYCHIC_TERRAIN',
  'THROAT_CHOP',
  'POWDER',
  'POWDER_STATUS',
] as const
export type CancelReason = (typeof CANCEL_REASONS)[number]

export interface AttackCancellerResult {
  cancelledBy: CancelReason | null
  /** HP removed from the ATTACKER by the confusion self-hit -- always null in
   * this batch (see CANCELLER_CONFUSED below): the damage engine call it needs
   * (CalculateMoveDamage, battle_util.c:3376-3378) is the same
   * `engine/` <-> sim bridge turn.ts's own DamageResolver seam defers, so this
   * is gapped by name rather than computed. Kept as its own field, distinct
   * from `targetDamage`, so a caller can tell a confusion self-hit apart from
   * ordinary target damage once that seam exists. */
  confusionSelfHitDamage: number | null
}

const bareType = (type: string | null | undefined): string => (type ?? '').replace(/^TYPE_/, '')

/** All-empty AbilitySlots -- `GetParentalBondType` still needs a defender for
 * HasFortKnox (battle_script_commands.c:1005-1008), which a null target cannot
 * have, and an empty slot set reads exactly like a battler with no abilities. */
const NO_ABILITY_SLOTS: AbilitySlots = { ability: null, innates: [null, null, null] }

/**
 * GetParentalBondCount's MINION_CONTROL branch, battle_script_commands.c:1020-1041:
 * `count = 1`, then +1 for every party slot that is not the attacker's own
 * (`FILTER(gBattlerPartyIndexes[gBattlerAttacker] != i)`) and has nonzero HP, a real
 * species and no non-volatile status (`FILTER_NOT(GetMonData ... MON_DATA_STATUS)`).
 * The egg filter (MON_DATA_SPECIES2 != SPECIES_EGG) is always true here -- eggs
 * cannot occur (state.ts's SimPartyMon doc). No Random() draw.
 */
export function getParentalBondCountMinionControl(state: BattleState, attackerId: number): number {
  const attacker = state.battlers[attackerId]
  const party = state.sides[attackerId & 1].party
  let count = 1
  for (let i = 0; i < party.length; i++) {
    if (attacker && i === attacker.partyIndex) continue
    const mon = party[i]
    if (mon.hp !== 0 && mon.speciesId !== null && mon.status1 === 0) count++
  }
  return count
}

/**
 * Moves prevented under Gravity.
 * src/battle_util.c:1379-1398 (IsGravityPreventingMove).
 */
export const GRAVITY_PREVENTED_MOVES = new Set<string>([
  'MOVE_BOUNCE',
  'MOVE_FLY',
  'MOVE_FLYING_PRESS',
  'MOVE_HIGH_JUMP_KICK',
  'MOVE_JUMP_KICK',
  'MOVE_MAGNET_RISE',
  'MOVE_SKY_DROP',
  'MOVE_SPLASH',
  'MOVE_TELEKINESIS',
  'MOVE_FLOATY_FALL',
  'MOVE_SEISMIC_TOSS',
])

/**
 * IsGravityPreventingMove, src/battle_util.c:1379-1398, through IsGravityActive (:8689-8696),
 * which Clueless suppresses (grounding.isCluelessOnField).
 */
export function isGravityPreventingMove(state: BattleState, moveId: string, grounding: GroundingContext | undefined): boolean {
  if (grounding ? !isGravityActive(state, grounding) : !hasFlag(state.field.statuses, STATUS_FIELD_GRAVITY)) return false
  return GRAVITY_PREVENTED_MOVES.has(moveId)
}

/** The six moves whose C hitCountOverride (pokemon.h:290) is nonzero, read
 * directly off er-config's MoveList.textproto at the pinned SHA (sources.lock.json)
 * because the pipeline does not emit this field into moves.json/SimMoveData --
 * see this module's header. Used ONLY to know when to emit the gap line, never
 * to apply a value: applying the value without a real data field would be
 * exactly the kind of guess CLAUDE.md's "verify game-mechanic claims" note
 * warns against, so the override itself stays unported. */
const HIT_COUNT_OVERRIDE_MOVES = new Set([
  'MOVE_TWINEEDLE',
  'MOVE_CROSS_POISON',
  'MOVE_DOUBLE_IRON_BASH',
  'MOVE_DOUBLE_SHOCK',
  'MOVE_RAPID_RIVER',
  'MOVE_CHILLER',
])

/** GetMultihitType's own return enum (battle_util.c:3568-3605), minus
 * MULTIHIT_SINGLE which this port represents as `null` (see resolveMultihitType). */
export type MultihitType = 'TWO' | 'THREE' | 'FIVE' | 'TEN' | 'TEN_CAN_MISS' | 'FOUR_OR_FIVE' | 'TWO_TO_FIVE' | 'TRIPLE_KICK' | 'BEAT_UP'

/**
 * GetMultihitType, battle_util.c:3568-3605. Returns null for MULTIHIT_SINGLE
 * (every move this function does not recognise as multi-hit).
 */
export function resolveMultihitType(attacker: BattlerState, moveId: string, move: SimMoveData | undefined, attackerHoldEffect: string | null, unmodelled: string[]): MultihitType | null {
  // :3569-3575 -- gapped, see this module's header.
  if (HIT_COUNT_OVERRIDE_MOVES.has(moveId)) {
    unmodelled.push(
      `${moveId}'s C hitCountOverride (pokemon.h:290, from er-config's MoveList.textproto hit_count) is not in moves.json/SimMoveData; multiHitCounter was not set for it here`,
    )
  }

  switch (move?.effect) {
    case 'EFFECT_MULTI_HIT': {
      // :3579 -- Giant Shuriken cancels Water Shuriken's own multi-hit entirely.
      if (moveId === 'MOVE_WATER_SHURIKEN' && battlerHasAbility(attacker.mon.abilities, 'ABILITY_GIANT_SHURIKEN', () => false)) return null
      // :3581.
      if (battlerHasAbility(attacker.mon.abilities, 'ABILITY_SKILL_LINK', () => false)) return 'FIVE'
      // :3583-3584.
      if (moveId === 'MOVE_WATER_SHURIKEN' && battlerHasAbility(attacker.mon.abilities, 'ABILITY_BATTLE_BOND', () => false) && attacker.mon.speciesId === 'SPECIES_GRENINJA_ASH') return 'THREE'
      // :3586.
      return attackerHoldEffect === 'HOLD_EFFECT_LOADED_DICE' ? 'FOUR_OR_FIVE' : 'TWO_TO_FIVE'
    }
    case 'EFFECT_DOUBLE_HIT':
      // :3589 -- argumentInt is a real SimMoveData field (dataContext.ts), not gapped.
      return move.argumentInt === 3 ? 'THREE' : 'TWO'
    case 'EFFECT_TRIPLE_KICK':
      // :3593.
      return battlerHasAbility(attacker.mon.abilities, 'ABILITY_SKILL_LINK', () => false) ? 'THREE' : 'TRIPLE_KICK'
    case 'EFFECT_TEN_HITS':
      // :3597.
      return battlerHasAbility(attacker.mon.abilities, 'ABILITY_SKILL_LINK', () => false) ? 'TEN' : 'TEN_CAN_MISS'
    case 'EFFECT_BEAT_UP':
      return 'BEAT_UP'
    default:
      return null
  }
}

/** GetAbilityIndex's own linear scan (battle_util.c:9299-9313), minus its
 * suppression check (GetAbilityState's caller passes checkMoldBreaker=FALSE at
 * every call site relevant to CANCELLER_TRUANT) -- just "which of the four
 * slots holds this ability id", same slot order as
 * abilities/dispatch.ts's forEachAbility (0=ability, 1-3=innates). -1 when
 * absent, matching Array.indexOf rather than the C's abilityCount sentinel. */
function findAbilitySlot(slots: AbilitySlots, abilityId: string): number {
  return [slots.ability, ...slots.innates].indexOf(abilityId)
}

/** IsHealingMoveEffect, src/battle_util.c:8880-8904. Exported for
 * `ai/aiMoveLimitations.ts`'s IsHealBlockPreventingMove port (:1400-1404). */
export function isHealingMoveEffect(effect: string | null): boolean {
  switch (effect) {
    case 'EFFECT_ABSORB':
    case 'EFFECT_MORNING_SUN':
    case 'EFFECT_MOONLIGHT':
    case 'EFFECT_RESTORE_HP':
    case 'EFFECT_REST':
    case 'EFFECT_ROOST':
    case 'EFFECT_WISH':
    case 'EFFECT_HEALING_WISH':
    case 'EFFECT_REVIVAL_BLESSING':
    case 'EFFECT_SOFTBOILED':
    case 'EFFECT_SYNTHESIS':
    case 'EFFECT_SHORE_UP':
    case 'EFFECT_JUNGLE_HEALING':
    case 'EFFECT_HEAL_PULSE':
    case 'EFFECT_MATCHA_GOTCHA':
    case 'EFFECT_STRENGTH_SAP':
    case 'EFFECT_DRAIN_BRAIN':
    case 'EFFECT_PARTY_FAVORS':
      return true
    default:
      return false
  }
}

/**
 * GetImprisonedMovesCount, src/battle_util.c:1683-1699.
 * Checks whether an opposing battler has STATUS3_IMPRISONED_OTHERS and knows the move.
 * Exported for `ai/aiMoveLimitations.ts`'s CheckMoveLimitations port (:1644).
 */
export function getImprisonedMovesCount(state: BattleState, battlerId: number, moveId: string): number {
  let imprisonedMoves = 0
  const battlerSide = battlerId & 1
  for (let i = 0; i < state.battlers.length; i++) {
    const foe = state.battlers[i]
    if (foe && (i & 1) !== battlerSide && hasFlag(foe.statuses3, STATUS3_IMPRISONED_OTHERS)) {
      if (foe.mon.moves.includes(moveId)) {
        imprisonedMoves++
      }
    }
  }
  return imprisonedMoves
}

const NO_CANCEL: AttackCancellerResult = { cancelledBy: null, confusionSelfHitDamage: null }

/**
 * Runs the canceller ladder for one USE_MOVE action, in enum order, stopping
 * at the first branch that produces an outcome (see this module's header).
 * Mutates `state` for every branch that reaches a real effect (status1/status2
 * clears, the sleep/confusion counters, RoundState's flinchImmobility/
 * prlzImmobility/confusionSelfDmg/attackCancelled -- the same fields the C
 * itself writes at these exact sites). Push gap notes onto `unmodelled`;
 * does not return them, since a caller may need to keep accumulating gaps
 * whether or not this call cancels the move.
 */
export function runAttackCanceller(
  state: BattleState,
  attackerId: number,
  targetId: number | null,
  moveId: string,
  move: SimMoveData | undefined,
  unmodelled: string[],
  attackerHoldEffect: string | null = null,
  grounding?: GroundingContext,
  moveView: TurnOrderMoveView | null = null,
  dataContext?: SimDataContext,
  /** GET_MOVE_TYPE's answer for this use (include/battle.h:735-740), i.e.
   * gBattleStruct->dynamicMoveType as Cmd_attackcanceler writes it at
   * battle_script_commands.c:1048-1056: GetMoveTypeInternal's full resolution,
   * then -- for a `type2` move -- the type that CalculateMoveDamageAndEffectiveness
   * found stronger (battle_util.c:7775-7785). Bare type name (`'FIRE'`), already
   * stripped of `TYPE_`. `undefined` means the caller has no damage resolver and
   * this module falls back to the onMoveType (-ate) subset, which is all a test
   * double can answer; `null` means the caller's resolver could not name the type
   * either, so the declared type stands (GET_MOVE_TYPE's own fallback). */
  resolvedMoveType?: string | null,
): AttackCancellerResult {
  const attacker = state.battlers[attackerId]
  if (!attacker) return NO_CANCEL

  // CANCELLER_FLAGS, :3204-3208 -- unconditional every action, never stops the
  // ladder.
  attacker.mon.status2 = clearFlag(attacker.mon.status2, STATUS2_DESTINY_BOND)
  attacker.statuses3 = clearFlag(attacker.statuses3, STATUS3_GRUDGE)

  // CANCELLER_ASLEEP, :3209-3247. UproarWakeUpCheck (:3211) is not modelled:
  // STATUS2_UPROAR has no writer anywhere in this sim (Uproar's own move effect
  // is not ported), so it is unreachable rather than gapped -- the branch it
  // guards can never fire.
  // :3210 -- sleep check does not run if gProcessingExtraAttacks && gTurnStructs[gBattlerAttacker].sleepTalk
  if (hasFlag(attacker.mon.status1, STATUS1_SLEEP) && !(state.processingExtraAttacks && attacker.turn.sleepTalk)) {
    const earlyBird = battlerHasAbility(attacker.mon.abilities, 'ABILITY_EARLY_BIRD', () => false)
    const toSub = earlyBird ? 2 : 1
    const sleepCounter = getCounter(attacker.mon.status1, STATUS1_SLEEP)
    const newCounter = sleepCounter < toSub ? 0 : sleepCounter - toSub
    attacker.mon.status1 = setCounter(attacker.mon.status1, STATUS1_SLEEP, newCounter)
    if (newCounter > 0) {
      // :3224-3232 -- Snore/Sleep Talk are the only moves usable while still
      // asleep; the C sets effect=1 ONLY in the else branch below, so a
      // Snore/Sleep-Talk user with turns remaining sets neither -- falls
      // through to CANCELLER_FROZEN with no cancellation and no ladder stop.
      if (moveId !== 'MOVE_SNORE' && moveId !== 'MOVE_SLEEP_TALK') {
        attacker.round.attackCancelled = true
        return { cancelledBy: 'SLEEP', confusionSelfHitDamage: null }
      }
    } else {
      // :3239-3243 -- woke up naturally. Not a cancellation (effect=3): the
      // move still proceeds to the accuracy check, but the ladder stops here.
      attacker.mon.status2 = clearFlag(attacker.mon.status2, STATUS2_NIGHTMARE)
      return NO_CANCEL
    }
  }

  // CANCELLER_FROZEN, :3248-3263.
  if (hasFlag(attacker.mon.status1, STATUS1_FREEZE) && !move?.flags.thawUser) {
    if (state.rng.random16() % 5 !== 0) {
      attacker.round.attackCancelled = true
      return { cancelledBy: 'FREEZE', confusionSelfHitDamage: null }
    }
    // :3256-3260 -- 1-in-5, unfroze. Not a cancellation; the ladder stops here.
    attacker.mon.status1 = clearFlag(attacker.mon.status1, STATUS1_FREEZE)
    return NO_CANCEL
  }

  // CANCELLER_TRUANT, :3281-3293.
  const truantSlot = findAbilitySlot(attacker.mon.abilities, 'ABILITY_TRUANT')
  if (truantSlot !== -1 && attacker.volatiles.abilityState[truantSlot] !== 0 && move?.split !== 'STATUS') {
    attacker.round.attackCancelled = true
    return { cancelledBy: 'TRUANT', confusionSelfHitDamage: null }
  }

  // CANCELLER_RECHARGE, :3294-3304.
  if (hasFlag(attacker.mon.status2, STATUS2_RECHARGE) && !state.processingExtraAttacks) {
    attacker.mon.status2 = clearFlag(attacker.mon.status2, STATUS2_RECHARGE)
    attacker.volatiles.rechargeTimer = 0
    cancelMultiTurnMoves(attacker)
    attacker.round.attackCancelled = true
    return { cancelledBy: 'RECHARGE', confusionSelfHitDamage: null }
  }

  // CANCELLER_FLINCH, :3305-3314.
  if (hasFlag(attacker.mon.status2, STATUS2_FLINCHED) && !state.processingExtraAttacks) {
    attacker.round.flinchImmobility = true
    // :3308 -- `CancelMultiTurnMoves(gBattlerAttacker)`, the same call the recharge branch
    // makes: a flinch also breaks a charge in progress (Fly's MULTIPLETURNS/SEMI_INVULNERABLE).
    cancelMultiTurnMoves(attacker)
    attacker.round.attackCancelled = true
    return { cancelledBy: 'FLINCH', confusionSelfHitDamage: null }
  }

  // CANCELLER_DISABLED, :3315-3325.
  if (attacker.volatiles.disabledMove && attacker.volatiles.disabledMove === moveId) {
    attacker.round.usedDisabledMove = true
    attacker.round.attackCancelled = true
    cancelMultiTurnMoves(attacker)
    return { cancelledBy: 'DISABLE', confusionSelfHitDamage: null }
  }

  // CANCELLER_GRAVITY, :3337-3347.
  if (isGravityPreventingMove(state, moveId, grounding)) {
    attacker.round.usedGravityPreventedMove = true
    attacker.round.attackCancelled = true
    cancelMultiTurnMoves(attacker)
    return { cancelledBy: 'GRAVITY', confusionSelfHitDamage: null }
  }

  // CANCELLER_HEAL_BLOCKED, :3326-3336.
  if (
    (hasFlag(attacker.statuses3, STATUS3_HEAL_BLOCK) ||
      isAbilityAliveOnOpposingSide(state, attackerId, 'ABILITY_PERMANENCE', dataContext)) &&
    move?.split === 'STATUS' &&
    isHealingMoveEffect(move?.effect ?? null)
  ) {
    attacker.round.usedHealBlockedMove = true
    attacker.round.attackCancelled = true
    cancelMultiTurnMoves(attacker)
    return { cancelledBy: 'HEAL_BLOCK', confusionSelfHitDamage: null }
  }

  // CANCELLER_TAUNTED, :3348-3357.
  if (attacker.volatiles.tauntTimer > 0 && (move ? move.power === 0 : false)) {
    attacker.round.usedTauntedMove = true
    attacker.round.attackCancelled = true
    cancelMultiTurnMoves(attacker)
    return { cancelledBy: 'TAUNT', confusionSelfHitDamage: null }
  }

  // CANCELLER_IMPRISONED, :3358-3367.
  if (getImprisonedMovesCount(state, attackerId, moveId) > 0) {
    attacker.round.usedImprisonedMove = true
    attacker.round.attackCancelled = true
    cancelMultiTurnMoves(attacker)
    return { cancelledBy: 'IMPRISON', confusionSelfHitDamage: null }
  }

  // CANCELLER_PARALYSED, :3400-3413.
  if (hasFlag(attacker.mon.status1, STATUS1_PARALYSIS) && !state.processingExtraAttacks) {
    if (state.rng.random16() % 4 === 0) {
      attacker.round.prlzImmobility = true
      attacker.round.attackCancelled = true
      return { cancelledBy: 'PARALYSIS', confusionSelfHitDamage: null }
    }
  }

  // CANCELLER_BIDE, battle_util.c:3414-3435:
  // Decrements STATUS2_BIDE counter when set. If counter remains nonzero, move is cancelled
  // with "storing energy" (BattleScript_BideStoringEnergy, data/battle_scripts_1.s:7511-7514).
  // When counter reaches 0: if no damage was taken, clears MULTIPLETURNS and fails
  // (BattleScript_BideNoEnergyToAttack:7540-7546); if damage was taken, does not cancel, proceeding
  // to BattleScript_BideAttack unleash.
  if (!state.processingExtraAttacks && hasFlag(attacker.mon.status2, STATUS2_BIDE)) {
    const bideTurns = (attacker.mon.status2 & STATUS2_BIDE) >> 8
    attacker.mon.status2 = (attacker.mon.status2 & ~STATUS2_BIDE) | STATUS2_BIDE_TURN(bideTurns - 1)
    if (bideTurns - 1 > 0) {
      attacker.round.attackCancelled = true
      return { cancelledBy: 'BIDE', confusionSelfHitDamage: null }
    } else {
      // Counter reached 0. C does not clear MULTIPLETURNS here (:3420), but the attack/fail scripts do (:7519, :7543).
      if (attacker.takenDmg === 0) {
        attacker.mon.status2 = clearFlag(attacker.mon.status2, STATUS2_MULTIPLETURNS)
        attacker.round.attackCancelled = true
        return { cancelledBy: 'BIDE', confusionSelfHitDamage: null }
      }
      // If attacker.takenDmg > 0, do not cancel: proceed to BattleScript_BideAttack unleash.
    }
  }

  // CANCELLER_THAW, :3436-3454. Reached with STATUS1_FREEZE still set only
  // when the move has FLAG_THAW_USER (otherwise CANCELLER_FROZEN above already
  // resolved -- cancelled or thawed -- and stopped the ladder), so no separate
  // flag check is needed here; that is exactly the C's own control flow, not
  // an assumption.
  if (hasFlag(attacker.mon.status1, STATUS1_FREEZE)) {
    const attackerIsFire = attacker.mon.types.includes('FIRE')
    if (!(move?.effect === 'EFFECT_BURN_UP' && !attackerIsFire)) {
      attacker.mon.status1 = clearFlag(attacker.mon.status1, STATUS1_FREEZE)
    }
    return NO_CANCEL
  }
  if (hasFlag(attacker.mon.status1, STATUS1_FROSTBITE) && move?.flags.thawUser) {
    const attackerIsFire = attacker.mon.types.includes('FIRE')
    if (!(move?.effect === 'EFFECT_BURN_UP' && !attackerIsFire)) {
      attacker.mon.status1 = clearFlag(attacker.mon.status1, STATUS1_FROSTBITE)
    }
    return NO_CANCEL
  }

  // CANCELLER_POWDER_MOVE, :3455-3466. The C's entry condition is the powder flag, a target that is
  // not the attacker, and no Mycelium Might on the attacker (:3455-3458); IsPowderImmune
  // (battle_util.c:3190-3197) then decides. Needs dataContext for the powderImmune /
  // pollinateImmunities ability flags and grounding for Safety Goggles; without them the immune
  // check cannot be evaluated, so keep the by-name gap.
  if (move?.flags.powderAffected && targetId !== null && targetId !== attackerId) {
    if (dataContext && grounding) {
      const statusDeps: StatusDeps = { dataContext, grounding }
      if (isPowderImmune(state, attackerId, targetId, statusDeps)) {
        attacker.round.attackCancelled = true
        cancelMultiTurnMoves(attacker)
        return { cancelledBy: 'POWDER', confusionSelfHitDamage: null }
      }
    } else {
      unmodelled.push(
        'CANCELLER_POWDER_MOVE (battle_util.c:3455-3466): IsPowderImmune (battle_util.c:3190-3197) needs the data context and grounding, which this call did not supply',
      )
    }
  }

  // CANCELLER_POWDER_STATUS, battle_util.c:3468-3480:
  //   if (gBattleMons[gBattlerAttacker].status2 & STATUS2_POWDER) {
  //       GET_MOVE_TYPE(gCurrentMove, moveType);
  //       if (moveType == TYPE_FIRE) { powderSelfDmg = TRUE; gBattleMoveDamage = ...; effect = 1; }
  //   }
  // GET_MOVE_TYPE (include/battle.h:735-740) reads dynamicMoveType when bit 7 is set, else the
  // declared type. This stage runs AFTER Cmd_attackcanceler's type2 write
  // (battle_script_commands.c:1048-1056, CalculateMoveDamageAndEffectiveness -> battle_util.c:
  // 7775-7785), so for a `type2` move it reads the type2 pick; the caller now passes that
  // whole answer as `resolvedMoveType` (turn.ts computes it with the damage resolver).
  // When the parameter is undefined (test doubles with no resolver) this still answers with
  // the -ate onMoveType subset only -- the one part resolveEffectiveMoveType can reach -- so
  // the item/effect/field/type2 branches stay unmodelled at THIS check for such callers.
  // The script that follows (BattleScript_MoveUsedPowder, data/battle_scripts_1.s:8769-8787)
  // is one of the two cancel scripts that still runs attackstring and ppreduce (:8772), so
  // turn.ts spends the PP.
  if (hasFlag(attacker.mon.status2, STATUS2_POWDER)) {
    const declaredType = bareType(moveView?.resolvedType ?? move?.type) || 'NORMAL'
    const resolvedType =
      resolvedMoveType === undefined
        ? resolveEffectiveMoveType(attacker.mon.abilities, moveId, declaredType, move?.flags ?? {}).moveType
        : (resolvedMoveType ?? declaredType)
    if (resolvedType === 'FIRE') {
      attacker.round.powderSelfDmg = true
      cancelMultiTurnMoves(attacker)
      // AtkCanceller_UnableToUseMove (:3558-3560) sets attackCancelled for every effect == 1.
      attacker.round.attackCancelled = true
      return { cancelledBy: 'POWDER_STATUS', confusionSelfHitDamage: null }
    }
  }

  // CANCELLER_THROAT_CHOP, battle_util.c:3481-3490:
  if (attacker.volatiles.throatChopTimer > 0) {
    if (!dataContext) {
      unmodelled.push(
        'CANCELLER_THROAT_CHOP (battle_util.c:3481-3490): dataContext is required to evaluate isSoundMove',
      )
    } else {
      const statusDeps: StatusDeps = {
        dataContext,
        grounding: grounding ?? NO_GROUNDING,
      }
      if (isSoundMove(state, attackerId, moveId, statusDeps, unmodelled)) {
        attacker.round.usedThroatChopPreventedMove = true
        cancelMultiTurnMoves(attacker)
        attacker.round.attackCancelled = true
        return { cancelledBy: 'THROAT_CHOP', confusionSelfHitDamage: null }
      }
    }
  }

  // CANCELLER_SKY_DROP, battle_util.c:3264-3271:
  // If the attacker was carried into the air by Sky Drop, its move is cancelled.
  // BattleScript_SkyDropInAir (data/battle_scripts_1.s:5782-5785) prints
  // STRINGID_SKY_DROP_STUCK, no ppreduce, and jumps straight to MoveEnd.
  if (attacker.volatiles.skyDropped) {
    attacker.round.attackCancelled = true
    return { cancelledBy: 'SKY_DROP', confusionSelfHitDamage: null }
  }

  // CANCELLER_QUICK_GUARD, battle_util.c:3272-3280:
  // BattleScript_ButItFailed with HITMARKER_NO_ATTACKSTRING -- no ppreduce.
  if (
    !state.processingExtraAttacks &&
    targetId !== null &&
    moveView &&
    (attackerId & 1) !== (targetId & 1) &&
    state.sides[targetId & 1].timers.quickGuardTimer &&
    getMovePriority(state, attackerId, moveView, targetId) > 0
  ) {
    attacker.round.attackCancelled = true
    return { cancelledBy: 'QUICK_GUARD', confusionSelfHitDamage: null }
  }

  // CANCELLER_PSYCHIC_TERRAIN, battle_util.c:3542-3551:
  // BattleScript_MoveUsedPsychicTerrainPrevents (data/battle_scripts_1.s:10143-10146)
  // jumps straight to MoveEnd with no attackstring and no ppreduce.
  if (
    !state.processingExtraAttacks &&
    targetId !== null &&
    moveView &&
    (attackerId & 1) !== (targetId & 1)
  ) {
    if (!dataContext) {
      unmodelled.push(
        'CANCELLER_PSYCHIC_TERRAIN (battle_util.c:3542-3551): dataContext is required to evaluate isBattlerTerrainAffected',
      )
    } else if (
      isBattlerTerrainAffected(state, targetId, STATUS_FIELD_PSYCHIC_TERRAIN, {
        dataContext,
        grounding: grounding ?? NO_GROUNDING,
      }) &&
      getMovePriority(state, attackerId, moveView, targetId) > 0
    ) {
      cancelMultiTurnMoves(attacker)
      attacker.round.attackCancelled = true
      return { cancelledBy: 'PSYCHIC_TERRAIN', confusionSelfHitDamage: null }
    }
  }

  // CANCELLER_CONFUSED, :3368-3399 (source order; enum value 20 -- see header).
  // :3372 -- REQUIRE(!gProcessingExtraAttacks)
  if (!state.processingExtraAttacks) {
    const confusionCounter = getCounter(attacker.mon.status2, STATUS2_CONFUSION)
    if (confusionCounter !== 0) {
      const newConfusion = confusionCounter - 1
      attacker.mon.status2 = setCounter(attacker.mon.status2, STATUS2_CONFUSION, newConfusion)
      if (newConfusion === 0) {
        // :3372-3374 -- wore off. Not a cancellation; the ladder stops here.
        return NO_CANCEL
      }
      if (state.rng.random16() % 3 === 0) {
        // :3375-3388 -- self-hit. The damage itself (CalculateMoveDamage :3376-3378) is computed by turn.ts through
        // DamageResolver.confusionSelfHit, which owns the damage engine; this canceller only decides that it happens.
        attacker.round.confusionSelfDmg = true
        attacker.round.attackCancelled = true
        return { cancelledBy: 'CONFUSION', confusionSelfHitDamage: null }
      }
      // :3395-3398 -- confused but acted through it. Not a cancellation; the
      // ladder stops here.
      return NO_CANCEL
    }
  }

  // CANCELLER_MULTIHIT_MOVES, :3491-3541 -- never stops the ladder in the C
  // either (see header); ported for real here (fix cycle 6). Runs even after
  // CANCELLER_CONFUSED resolves without cancelling, matching the C's own enum
  // order (21 comes after 20).
  const multihitType = resolveMultihitType(attacker, moveId, move, attackerHoldEffect, unmodelled)
  if (multihitType) {
    switch (multihitType) {
      case 'TWO':
        attacker.turn.multiHitCounter = 2
        break
      case 'THREE':
      case 'TRIPLE_KICK':
        attacker.turn.multiHitCounter = 3
        break
      case 'FIVE':
        attacker.turn.multiHitCounter = 5
        break
      case 'TEN':
      case 'TEN_CAN_MISS':
        attacker.turn.multiHitCounter = 10
        break
      case 'FOUR_OR_FIVE':
        // :3516 -- one Random() draw.
        attacker.turn.multiHitCounter = 4 + (state.rng.random16() % 2)
        break
      case 'TWO_TO_FIVE': {
        // :3520 -- `2 + (Random() % 2) + 2 * (Random() % 3 == 0)` is one C
        // expression with two Random() calls; their evaluation order is
        // unspecified by the C standard. ASSUMPTION: drawn left to right, the
        // same order the expression is written in.
        const first = state.rng.random16() % 2
        const second = state.rng.random16() % 3 === 0 ? 2 : 0
        attacker.turn.multiHitCounter = 2 + first + second
        break
      }
      case 'BEAT_UP': {
        // :3523-3538 -- a live count of the attacker's own party: HP nonzero,
        // a real species (SPECIES_NONE excluded), not an egg (never true here,
        // see header) and no non-volatile status. No Random() draw.
        const party = state.sides[attackerId & 1].party
        let count = 0
        for (const mon of party) {
          if (mon.hp !== 0 && mon.speciesId !== null && mon.status1 === 0) count++
        }
        attacker.turn.multiHitCounter = count
        break
      }
    }
  }

  // Cmd_attackcanceler's Parental Bond setup, battle_script_commands.c:1082-1091:
  //
  //   if (!gTurnStructs[gBattlerAttacker].multiHitCounter) {
  //       parentalBondTrigger = GetParentalBondType(...);
  //       i = GetParentalBondCount(gBattlerAttacker, parentalBondTrigger);
  //       if (i > 1) { multiHitCounter = parentalBondOn = parentalBondInitialCount = i; }
  //   }
  //
  // It runs AFTER AtkCanceller_UnableToUseMove (:1081), i.e. after
  // CANCELLER_MULTIHIT_MOVES had its chance to set the counter, so Parental Bond
  // only applies when the move's own multi-hit logic left multiHitCounter at 0.
  // Reached only on the not-cancelled path: every canceller branch above returns
  // early, exactly as the C returns at :1081. No Random() anywhere in the setup.
  if (!attacker.turn.multiHitCounter) {
    const attackerSlots = attacker.mon.abilities
    const defenderBattler = targetId !== null ? state.battlers[targetId] : undefined
    const defenderSlots = defenderBattler ? defenderBattler.mon.abilities : NO_ABILITY_SLOTS
    // GetParentalBondType's moveType argument is GET_MOVE_TYPE's answer
    // (battle_script_commands.c:1033,1084) -- the RESOLVED type with the type2
    // pick Cmd_attackcanceler already wrote into dynamicMoveType (:1048-1056),
    // not the declared `gBattleMoves[move].type`. The caller supplies that whole
    // answer as `resolvedMoveType`; when it is undefined (test doubles with no
    // resolver) this stage can only reach the -ate onMoveType subset, the same
    // limitation as CANCELLER_POWDER_STATUS above, and the item/effect/field
    // retypes stay unmodelled here. `declaredMoveType` keeps the declared type for
    // the IS_MOVE_TYPE readers (matchesMoveFlag's declaredMoveType argument).
    // Weather is weatherFromBitfield(state.field.weather), the same fact
    // sim/damageResolver.ts's buildFieldBattleState supplies.
    const declaredParentalBondType = bareType(move?.type) || 'NORMAL'
    const parentalBondCtx: OnParentalBondInputs = {
      moveType:
        resolvedMoveType === undefined
          ? resolveEffectiveMoveType(attackerSlots, moveId, declaredParentalBondType, move?.flags ?? {}).moveType
          : (resolvedMoveType ?? declaredParentalBondType),
      declaredMoveType: declaredParentalBondType,
      moveFlags: move?.flags ?? {},
      moveSplit: move?.split ?? 'STATUS',
      weather: weatherFromBitfield(state.field.weather).weather,
      attackerHeads: dataContext?.species(attacker.mon.speciesId)?.heads ?? 1,
    }
    if (move && isMoveAffectedByParentalBond(move, attackerSlots, parentalBondCtx)) {
      const trigger = computeParentalBondTrigger(attackerSlots, defenderSlots, parentalBondCtx)
      // The C always assigns parentalBondTrigger here, even when the type is
      // MULTIHIT_SINGLE (0); the count switch then falls through to `return 1`.
      attacker.turn.parentalBondTrigger = trigger ? `ABILITY_${trigger}` : null
      if (trigger) {
        const countResult = parentalBondHitCount(
          trigger,
          trigger === 'MINION_CONTROL' ? getParentalBondCountMinionControl(state, attackerId) : undefined,
        )
        const count = 'hitCount' in countResult ? countResult.hitCount : 1
        if (count > 1) {
          attacker.turn.multiHitCounter = count
          attacker.turn.parentalBondOn = count
          attacker.turn.parentalBondInitialCount = count
        }
      }
    } else {
      // Not eligible: GetParentalBondType's own IsMoveAffectedByParentalBond gate
      // (:992) returns MULTIHIT_SINGLE without consulting any ability.
      attacker.turn.parentalBondTrigger = null
    }
  }

  return NO_CANCEL
}
