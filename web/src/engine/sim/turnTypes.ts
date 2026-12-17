import type { BattleState } from './state'
import type { ChosenAction, TurnOrderContext } from './turnOrder'
import type { GroundingContext } from './grounding'
import type { SimDataContext } from './dataContext'
import type { ReplacementDeps } from './switchIn'
import type { MoveBehaviors } from '../basePower'
import type { HazardTypeDeps } from './hazards'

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
  /** `gMoveResultFlags & MOVE_RESULT_NOT_VERY_EFFECTIVE`: CalcTypeEffectivenessMultiplier's UQ_4_12
   * result is nonzero and below 1.0 (`result.typeEffectiveness < 8192`), read by Cmd_adjustdamage's
   * Survivor Bias clause (battle_script_commands.c:1654). */
  isNotVeryEffective?: boolean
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
