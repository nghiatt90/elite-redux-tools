import type { BattleState } from './state'
import type { ChosenAction, TurnOrderContext } from './turnOrder'
import type { GroundingContext } from './grounding'
import type { SimDataContext } from './dataContext'
import type { ReplacementDeps } from './switchIn'
import type { MoveBehaviors } from '../basePower'
import { weatherBallType } from '../basePower'
import type { HazardTypeDeps } from './hazards'
import { gapsToUnmodelled, weatherFromBitfield } from './bridge'
import { buildAccuracyInputs } from './accuracyBridge'
import { getTotalAccuracy } from './accuracy'
import { resolveEffectiveMoveType } from '../abilities/dispatchCalc'
import { CHLOROPLAST_ABILITIES } from './moveEffects'
import {
  MOVE_EFFECT_ATK_MINUS_1,
  MOVE_EFFECT_BLEED,
  MOVE_EFFECT_BURN,
  MOVE_EFFECT_DEF_MINUS_1,
  MOVE_EFFECT_PARALYSIS,
  MOVE_EFFECT_POISON,
  MOVE_EFFECT_SPD_MINUS_1,
  MOVE_EFFECT_SP_DEF_MINUS_1,
  NUM_STATS,
  SIDE_STATUS_CRAFTY_SHIELD,
  SIDE_STATUS_MAT_BLOCK,
  SIDE_STATUS_WIDE_GUARD,
  STAT_ATK,
} from './constants'
import {
  attackerHasMoldBreakerActive,
  battlerHasSimAbility,
  B_MSG_DEFENDER_STAT_FELL,
  changeStatBuffsImplicit,
  dispatchOnStatLowered,
  STAT_BUFF_DONT_SET_BUFFERS,
  STAT_BUFF_UPDATE_MOVE_EFFECT,
} from './statBuffs'
import {
  applyPrimaryStatusEffect,
  doesSubstituteBlockMove,
  isKeenEdgeMove,
  isPreventableSecondaryEffect,
  PRIMARY_STATUS_MOVE_EFFECT,
  testSheerForceFlag,
  type StatusDeps,
} from './statusEffects'

export interface StatChangeOutcome {
  battlerId: number
  stat: number
  change: number
}

export interface StatusAppliedOutcome {
  battlerId: number
  status: string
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
