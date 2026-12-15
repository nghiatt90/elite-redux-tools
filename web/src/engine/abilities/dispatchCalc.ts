// Wires the ability registry into the damage calculation -- the actual
// CalculateAbilityMultipliers/CalculateStat/StabMultiplierInHalves/
// CalcCritChanceStage loops (src/battle_util.c:6964-6993, 7195-7202,
// 7469-7481; src/battle_script_commands.c:1529-1536), built from the primitives
// in dispatch.ts/applyOn.ts and the AbilityImpl hooks in the registry.

import { mulModifier, uq } from '../fixed'
import { NEVER_CRIT } from '../crit'
import { getTypeModifier, type TypeChart, type TypeModifierInputs } from '../typeEffectiveness'
import { isApplyOnFlagAppropriate, isTargettedApplyOnFlagAppropriate } from './applyOn'
import type { AbilitySlots } from './dispatch'
import { forEachAbility, battlerHasAbility } from './dispatch'
import { lookupAbility } from './registry'
import { isUnmodelled } from './types'
// Populates the registry. Until this line, the ONLY things that did were the two
// React routes (DamageCalculator.tsx, TrainerMatchup.tsx), each carrying their
// own side-effect import -- which made every ability in the damage path
// conditional on a page having been loaded first. lib/matchupReport.ts is
// headless by design and sits behind this module; it worked in the app solely
// because its route happened to import the registry, and a headless caller got
// an empty registry, zero ability contributions, no error and no failing test.
// The routes keep their imports (harmless, and they document the dependency at
// the point of use); this makes the module self-sufficient so the guarantee does
// not depend on who reached it. No cycle: no impl/*.ts imports dispatchCalc or
// dispatch, verified before adding this.
import './impl/index'
import type {
  AbilityEntry,
  DefensiveMultiplierContext,
  OffensiveMultiplierContext,
  OnAbsorbContext,
  OnChooseDefensiveStatContext,
  OnChooseOffensiveStatContext,
  OnCritContext,
  OnImmuneContext,
  OnInfiltrateContext,
  OnAfterTypeEffectivenessContext,
  OnMoldBreakerContext,
  OnModifyMoveFlagsContext,
  OnMoveTypeContext,
  OnParentalBondContext,
  OnParentalBondInputs,
  OnStatContext,
  OnSwapSplitContext,
  OnTypeEffectivenessContext,
  ParentalBondTrigger,
} from './types'
import type { BattleStatKey } from '../types'

// v1 has no Neutralizing Gas / Gastro Acid modelling -- a battler's own abilities
// are NEVER suppressed by ITS OWN mold breaker (IsSuppressed's `battler !=
// gBattlerAttacker` check, src/battle_util.c:9285-9291), so every call site below
// that checks a battler's OWN slots (the attacker checking itself, an ability
// checking its own holder) uses this constant rather than the real predicate.
const NEVER_SUPPRESSED = (): boolean => false

/**
 * IsSuppressed's `breakable` branch, src/battle_util.c:9285-9291 -- an ability is
 * suppressed when Mold Breaker (or an equivalent) is active on the ATTACKER and
 * the ability being checked (necessarily NOT the attacker's own, since
 * NEVER_SUPPRESSED covers that case) has the `breakable` flag. Use this predicate
 * only for a check against a battler OTHER than the one holding the active mold
 * breaker -- in this 2-battler v1 engine, that's always the defender.
 */
function suppressedByMoldBreaker(attackerHasMoldBreaker: boolean) {
  return (_id: string, entry: AbilityEntry): boolean => attackerHasMoldBreaker && !isUnmodelled(entry) && Boolean(entry.flags?.breakable)
}

/**
 * Whether the ATTACKER's own ability slots make Mold Breaker suppression active
 * for this hit. All 10 onMoldBreaker abilities are ported -- Deadly Precision/
 * Flawless Precision/Mach 3/Stonecutter read `hypotheticalTypeEffectiveness`/
 * `moveType`, Overrule reads `isForcedCrit`; see OnMoldBreakerContext's own doc
 * for what each of these three extra fields means and who computes them.
 * `moveType`/`hypotheticalTypeEffectiveness` default to null and `isForcedCrit`
 * to false for the many callers that don't need any of the 5 hypothesis-based
 * abilities' own activation (every call site outside calculate.ts's own
 * type-fold and crit-gate code).
 */
export function computeAttackerHasMoldBreaker(
  attackerSlots: AbilitySlots,
  moveId: string,
  moveSplit: OnMoldBreakerContext['moveSplit'],
  moveType: string | null = null,
  hypotheticalTypeEffectiveness: number | null = null,
  isForcedCrit: boolean = false,
): boolean {
  let active = false
  forEachAbility(attackerSlots, NEVER_SUPPRESSED, (impl) => {
    if (!impl.onMoldBreaker) return
    if (impl.onMoldBreaker({ battlerId: 'attacker', moveId, moveSplit, moveType, hypotheticalTypeEffectiveness, isForcedCrit })) {
      active = true
      return 'break'
    }
  })
  return active
}

/** HasFortKnox, referenced by CalculateAbilityMultipliers (:6968) -- true if the
 * defender holds an (unsuppressed) ability with the fortKnox flag. No ability with
 * `fortKnox` is ever also `breakable` in the current data (verified against
 * abilityHooks.json), so Mold Breaker never actually changes this result -- this
 * function has no mold-breaker parameter for that reason, not by oversight. */
export function hasFortKnox(defenderSlots: AbilitySlots): boolean {
  let found = false
  forEachAbility(defenderSlots, NEVER_SUPPRESSED, (impl) => {
    if (impl.flags?.fortKnox) {
      found = true
      return 'break'
    }
  })
  return found
}

/**
 * GetParentalBondType, src/battle_script_commands.c:990-1003: the first attacker
 * ability (in slot order) whose onParentalBond hook returns non-null wins. Gated
 * per-ability by `!hasFortKnox(defenderSlots) || resistsFortKnox` -- unlike the
 * onOffensiveMultiplier loop (hasFortKnox blocks ALL abilities uniformly, verified
 * against CalculateAbilityMultipliers, no per-ability override exists there), this
 * IS a per-ability override, which is why `resistsFortKnox` exists as a flag at all.
 * Not suppressible by Mold Breaker -- SetMoldBreaker's HITMARKER never gates this
 * call site in the C.
 */
export function computeParentalBondTrigger(attackerSlots: AbilitySlots, defenderSlots: AbilitySlots, inputs: OnParentalBondInputs): ParentalBondTrigger | null {
  const defenderHasFortKnox = hasFortKnox(defenderSlots)
  // GetParentalBondType's `battler` is the ATTACKER (:990-1004), so DoesMoveMatchFlag
  // scans the attacker's own slots, exactly as computeSwapSplit's closure does.
  const ctx: OnParentalBondContext = {
    ...inputs,
    matchesMoveFlag: (flag, moveType) => doesMoveMatchFlag(attackerSlots, flag, moveType, inputs.moveFlags, inputs.moveSplit, inputs.declaredMoveType, inputs.moveType),
  }
  let trigger: ParentalBondTrigger | null = null
  forEachAbility(attackerSlots, NEVER_SUPPRESSED, (impl) => {
    if (!impl.onParentalBond) return
    if (defenderHasFortKnox && !impl.flags?.resistsFortKnox) return
    const result = impl.onParentalBond(ctx)
    if (result) {
      trigger = result
      return 'break'
    }
  })
  return trigger
}

/**
 * GetParentalBondMultiplier, src/battle_util.c:7483-7513 -- the bonus hit's own
 * multiplier for a given trigger and hit turn (1-indexed: turn 1 is the FIRST bonus
 * hit past the initial one). `REQUIRE(turn)` in the C just means "any nonzero turn
 * gets the flat rate"; only THREE_HEADED varies its rate by turn number.
 * ICE_COLD_HUNTER and TWO_TO_FIVE have no case here (see ParentalBondTrigger's own
 * doc) and correctly fall through to the neutral 1.0x default.
 */
export function getParentalBondMultiplier(trigger: ParentalBondTrigger | null, turn: number): number {
  switch (trigger) {
    case 'HYPER_AGGRESSIVE':
      if (turn) return uq(0.25)
      break
    case 'THREE_HEADED':
      if (turn === 1) return uq(0.2)
      if (turn === 2) return uq(0.15)
      break
    case 'MINION_CONTROL':
      if (turn) return uq(0.1)
      break
    case 'PRIMAL_MAW':
      if (turn) return uq(0.4)
      break
    case 'DUAL_WIELD':
      return uq(0.7)
  }
  return uq(1.0)
}

/**
 * TestAbsorbingAbilities, src/battle_util.c:8961-8969 -- returns the ability id if any of the
 * defender's (unsuppressed) abilities redirects this move away from dealing damage, or null.
 * checkMoldBreaker=TRUE in the C, so this uses the same suppressedByMoldBreaker
 * predicate as the defensive-multiplier loop and onCrit's defender run.
 */
export function computeAbsorbingAbility(defenderSlots: AbilitySlots, ctx: OnAbsorbContext, attackerHasMoldBreaker: boolean): string | null {
  let absorbingAbility: string | null = null
  forEachAbility(defenderSlots, suppressedByMoldBreaker(attackerHasMoldBreaker), (impl, id) => {
    if (impl.onAbsorb?.(ctx)) {
      absorbingAbility = id
      return 'break'
    }
  })
  return absorbingAbility
}

export function computeIsAbsorbed(defenderSlots: AbilitySlots, ctx: OnAbsorbContext, attackerHasMoldBreaker: boolean): boolean {
  return computeAbsorbingAbility(defenderSlots, ctx, attackerHasMoldBreaker) !== null
}

/** The other battlers on the field whose immunity abilities must be consulted:
 * the target's living partner, and every living battler on the other side than
 * the target except the attacker (`targetFoes`). `null`/absent means no such
 * battler. A battler already supplied in another position (the target-as-
 * attacker's-partner case) is the caller's job to leave out -- see
 * TestImmunityAbilities' own filter below. */
export interface ImmunityOthers {
  targetAlly?: AbilitySlots | null
  /** Every living battler on the opposite side from the TARGET, except the
   * attacker (which computeIsImmune scans separately). With an ordinary target
   * this is just the attacker's partner; when the target is the attacker's own
   * partner it is both foes. IsApplyOnFlagAppropriate
   * (src/abilities.cc:190-198) lets an opposite-side holder count only for
   * APPLY_ON_ANY, and Radiance is the only immunity ability with that value. */
  targetFoes?: readonly AbilitySlots[]
}

/**
 * TestImmunityAbilities, src/battle_util.c:8953-8977 -- true if any relevant
 * battler's (unsuppressed) abilities blocks this move outright. checkMoldBreaker=
 * TRUE in the C, same predicate as computeIsAbsorbed.
 *
 * The C loops over EVERY battler, keeping `testBattler == attacker ||
 * testBattler == battler || IsBattlerAlive(testBattler)` (:8956-8957), and for
 * each ability with `onImmune` requires
 * `IsApplyOnFlagAppropriate(battler, testBattler, onImmuneFor)` (:8959-8964),
 * where `battler` is the TARGET and `testBattler` the HOLDER. IsApplyOnFlagAppropriate
 * (src/abilities.cc:190-198) therefore means:
 *   - the target itself (holder == target): every onImmune ability;
 *   - an ALLY of the target: onImmuneFor ALLY (APPLY_ON_ALLY) or ANY;
 *   - the attacker (opposite side from the target): ANY (the C would also accept
 *     FOE, but no immunity ability uses it);
 *   - an ally of the attacker: ANY.
 * The hook always receives the TARGET as its `battler`, not the holder.
 *
 * `attackerSlots` serves two purposes. Soundproof's C hook reads IsSoundMove on
 * the ATTACKER (:1052-1058), i.e. the move's own user, so the grant scan runs
 * over the attacker's slots. And the attacker itself is one of the loop's
 * battlers: Radiance is APPLY_ON_ANY, so a Radiance holder's own damaging Dark
 * moves fail even in singles (:5544-5553). Its own ability is NEVER suppressed
 * by its own Mold Breaker -- IsSuppressed skips `battler == gBattlerAttacker`
 * (battle_util.c:9253-9261) -- hence NEVER_SUPPRESSED for that position.
 *
 * `others` lets a caller supply the living partners and the target's foes.
 * Existing callers without it still get the attacker's own Radiance (the singles
 * fix); every damage-path caller that has a double's partner slots passes them.
 *
 * The attacker is one of the loop's own battlers (:8956). IsApplyOnFlagAppropriate
 * resolves it against the TARGET: when the two are on the same side (a move aimed
 * at the user's own partner) the attacker is an ALLY, so ALLY- and ANY-scoped
 * abilities apply -- e.g. a Noise Cancel holder blasting its partner with a sound
 * move is blocked by its own ability; on the opposite side the attacker is a FOE,
 * and no immunity ability uses APPLY_ON_FOE, leaving ANY only. Its own ability is
 * never suppressed by its own Mold Breaker -- IsSuppressed skips
 * `battler == gBattlerAttacker` (battle_util.c:9253-9261) -- hence NEVER_SUPPRESSED
 * for that position regardless of the scope.
 */
export function computeIsImmune(
  defenderSlots: AbilitySlots,
  attackerSlots: AbilitySlots,
  inputs: Omit<OnImmuneContext, 'matchesMoveFlag'>,
  attackerHasMoldBreaker: boolean,
  others?: ImmunityOthers,
): boolean {
  const ctx: OnImmuneContext = {
    ...inputs,
    matchesMoveFlag: (flag, moveType) => doesMoveMatchFlag(attackerSlots, flag, moveType, inputs.moveFlags, inputs.moveSplit, inputs.declaredMoveType, inputs.moveType),
  }
  const moldBreakerSuppressed = suppressedByMoldBreaker(attackerHasMoldBreaker)
  // `scope` is the holder's relationship to the TARGET: SELF runs every onImmune,
  // ALLY runs ALLY/ANY, ANY (a foe-position holder) runs ANY only.
  const scan = (
    slots: AbilitySlots | null | undefined,
    isSuppressed: (id: string, entry: AbilityEntry) => boolean,
    scope: 'SELF' | 'ALLY' | 'ANY',
  ): boolean => {
    if (!slots) return false
    let blocked = false
    forEachAbility(slots, isSuppressed, (impl) => {
      if (!impl.onImmune) return
      if (scope === 'ALLY' && impl.onImmuneFor !== 'ALLY' && impl.onImmuneFor !== 'ANY') return
      if (scope === 'ANY' && impl.onImmuneFor !== 'ANY') return
      if (impl.onImmune(ctx)) {
        blocked = true
        return 'break'
      }
    })
    return blocked
  }
  // The attacker's position: ALLY-scoped abilities apply only when it shares the
  // target's side (it is hitting its own partner); opposite sides leave ANY only
  // (see this function's own doc). Its ability is never Mold-Breaker-suppressed.
  const attackerScope: 'ALLY' | 'ANY' = inputs.attackerOnTargetSide ? 'ALLY' : 'ANY'
  if (
    scan(defenderSlots, moldBreakerSuppressed, 'SELF') ||
    scan(others?.targetAlly, moldBreakerSuppressed, 'ALLY') ||
    scan(attackerSlots, NEVER_SUPPRESSED, attackerScope)
  ) {
    return true
  }
  // The target's foes (the attacker's partner for an ordinary target; both foes
  // when the target is the attacker's own partner). An opposite-side holder only
  // counts for APPLY_ON_ANY (abilities.cc:190-198).
  for (const foeSlots of others?.targetFoes ?? []) {
    if (scan(foeSlots, moldBreakerSuppressed, 'ANY')) return true
  }
  return false
}

/**
 * DoesMoveMatchFlag, src/abilities.cc:358-386 -- the move's own static flag bit
 * wins outright; only when it is unset does the function fall back to asking every
 * ability on the move's OWN USER (never the other battler, never mold-breaker
 * suppressed -- this is the attacker checking its own move) whether its
 * `onModifyMoveFlags` grants the flag anyway. Break on the first grant.
 *
 * The `moveType` argument is the CALLER's, not the move's: Keen Edge passes the real
 * type (:3676), while Striker/Iron Fist/Mega Launcher/sound pass the literal
 * TYPE_NORMAL dummy from their IsXBoosted wrapper (src/battle_util.c:9374-9379).
 * Chestnut Axe is the only grant that reads it (:11711). Mixed Martial Arts and
 * Reverbate instead read `declaredMoveType` (gBattleMoves[move].type, :9901/:10657)
 * and Brawling Wyvern reads `resolvedMoveType` (IS_MOVE_TYPE, :7607), so both must
 * be the move's real types regardless of which dummy the caller passes.
 */
export function doesMoveMatchFlag(
  slots: AbilitySlots,
  flag: OnModifyMoveFlagsContext['flag'],
  moveType: string,
  moveFlags: Record<string, true>,
  moveSplit: OnModifyMoveFlagsContext['moveSplit'],
  declaredMoveType: string,
  resolvedMoveType: string,
): boolean {
  if (moveFlags[flag]) return true
  let granted = false
  forEachAbility(slots, NEVER_SUPPRESSED, (impl) => {
    if (impl.onModifyMoveFlags?.({ flag, moveType, declaredMoveType, resolvedMoveType, moveFlags, moveSplit })) {
      granted = true
      return 'break'
    }
  })
  return granted
}

/**
 * IsIronFistBoosted, src/battle_util.c:9409 -- `DoesMoveMatchFlag(battler, move,
 * TYPE_NORMAL, MOVE_FLAG_PUNCH)`, i.e. the shared helper with the C's own literal
 * TYPE_NORMAL dummy. Owner-side only (the move's own user, never the other battler),
 * so it uses NEVER_SUPPRESSED like every other self-check. `declaredMoveType`/
 * `resolvedMoveType` are the move's REAL types (gBattleMoves[move].type and the
 * post-onMoveType value), which the dummy argument does not carry -- Mixed Martial
 * Arts/Reverbate/Brawling Wyvern read those fields, not the dummy.
 */
export function isIronFistBoosted(
  attackerSlots: AbilitySlots,
  moveFlags: Record<string, true>,
  moveSplit: 'PHYSICAL' | 'SPECIAL' | 'STATUS',
  declaredMoveType: string,
  resolvedMoveType: string,
): boolean {
  return doesMoveMatchFlag(attackerSlots, 'punchBased', 'NORMAL', moveFlags, moveSplit, declaredMoveType, resolvedMoveType)
}

/** SetSwapDamageCategory's default-splitFlag branch (src/battle_util.c:7341-7348):
 * `ON_ABILITY(battler, FALSE, ...)` where `battler` is always `battlerAtk` at the
 * one call site (:7798) -- attacker-only, no target scope exists for this hook at
 * all (unlike onTypeEffectiveness's applyOn), and breaks on the first ability that
 * returns true, same short-circuit as the C's `if (gSwapDamageCategory) break`.
 * Only invoked for the "default" splitFlag case in resolveSplit -- USE_HIGHEST_OFFENSE/
 * USE_HIGHEST_DAMAGE are separate branches in the C that never reach ON_ABILITY at
 * all, matching resolveSplit's existing structure.
 *
 * `matchesMoveFlag` is built here (not handed in) because DoesMoveMatchFlag scans the
 * ATTACKER's own ability slots, which only this level has; Mystic Blades' hook then
 * sees the same PRE-swap moveSplit and moveFlags it already reads. */
export function computeSwapSplit(attackerSlots: AbilitySlots, ctx: Omit<OnSwapSplitContext, 'matchesMoveFlag'>): boolean {
  const matchesMoveFlag = (flag: OnModifyMoveFlagsContext['flag'], moveType: string): boolean =>
    doesMoveMatchFlag(attackerSlots, flag, moveType, ctx.moveFlags, ctx.moveSplit, ctx.declaredMoveType, ctx.moveType)
  let swap = false
  forEachAbility(attackerSlots, NEVER_SUPPRESSED, (impl) => {
    if (impl.onSwapSplit?.({ ...ctx, matchesMoveFlag })) {
      swap = true
      return 'break'
    }
  })
  return swap
}

/**
 * Infiltrates, src/battle_script_commands.c:12271-12275 -- true if any of the
 * ATTACKER's abilities bypasses screens for this hit. checkMoldBreaker=FALSE (an
 * attacker's own trait, never suppressed by its own Mold Breaker), so this uses
 * NEVER_SUPPRESSED like the offensive-multiplier loop's self-checks.
 *
 * `matchesMoveFlag` is built here for the same reason as computeSwapSplit's: the
 * grant scan is over the ATTACKER's own slots (Pinnacle Blade's DoesMoveMatchFlag). */
export function computeInfiltratesScreens(attackerSlots: AbilitySlots, ctx: Omit<OnInfiltrateContext, 'matchesMoveFlag'>): boolean {
  const matchesMoveFlag = (flag: OnModifyMoveFlagsContext['flag'], moveType: string): boolean =>
    doesMoveMatchFlag(attackerSlots, flag, moveType, ctx.moveFlags, ctx.moveSplit, ctx.declaredMoveType, ctx.moveType)
  let infiltrates = false
  forEachAbility(attackerSlots, NEVER_SUPPRESSED, (impl) => {
    if (impl.onInfiltrate?.({ ...ctx, matchesMoveFlag })) {
      infiltrates = true
      return 'break'
    }
  })
  return infiltrates
}

/**
 * MulByTypeEffectiveness's per-defending-type resolution (src/abilities.cc/
 * battle_util.c:7861-7913), called once per component of the up-to-3-type fold.
 * The attacker's onTypeEffectiveness abilities get first say (checkMoldBreaker
 * FALSE and no target/self scope at all in the C -- an attacker's own trait,
 * dispatched unconditionally against its own slots); only if NONE of them
 * changed the value does Ring Target's per-component immunity-neutralization
 * apply. `abilityModified` is inferred from whether ctx.modifier actually
 * changed across the call -- this port's OnTypeEffectiveness hooks return void,
 * not the C's own boolean, but every ported body only writes ctx.modifier
 * exactly when it means to signal a change, so this is equivalent in practice.
 */
function resolveTypeEffectivenessComponent(
  attackerSlots: AbilitySlots,
  attackerId: string,
  defenderId: string,
  moveId: string,
  moveType: string,
  defType: string,
  baseModifier: number,
  ringTargetHeld: boolean,
  defenderForcedGrounded: boolean,
  superEffectiveVsType: string | null,
  ignoreTypeImmunity: boolean,
  strongWindsActive: boolean,
): number {
  let modifier = baseModifier
  let abilityModified = false
  forEachAbility(attackerSlots, NEVER_SUPPRESSED, (impl) => {
    if (!impl.onTypeEffectiveness) return
    const ctx: OnTypeEffectivenessContext = { attackerId, defenderId, moveId, moveType, modifier, defType }
    impl.onTypeEffectiveness(ctx)
    if (ctx.modifier !== modifier) {
      modifier = ctx.modifier
      abilityModified = true
      return 'break'
    }
  })
  if (!abilityModified && modifier === 0 && ringTargetHeld) modifier = uq(1.0)
  // battle_util.c:7902 -- corrects an earlier (wrong) claim in this codebase's
  // own comments that Gravity/Iron Ball never affect a naturally Flying-typed
  // defender's own chart-based Ground immunity. They DO, but only via this
  // exact per-component check (IsBattlerGrounded, the TYPE-INCLUSIVE grounding
  // check -- distinct from IsBattlerGroundedIgnoreType, which the WHOLE-modifier
  // override elsewhere in this pipeline uses and which really doesn't consider
  // type at all): if the defender is forcibly grounded (Iron Ball/Gravity/etc,
  // NOT ability/item airborne suppression) AND this specific component is the
  // Flying-vs-Ground immunity, restore just that component to neutral, leaving
  // any OTHER type component (e.g. a Ground/Flying dual-type's Ground half)
  // untouched by this specific check.
  if (moveType === 'GROUND' && defType === 'FLYING' && modifier === 0 && defenderForcedGrounded) modifier = uq(1.0)
  // UpdateTypeModifier, battle_util.c:7904 -- codegen'd from moveBehaviors.json's
  // own attack.superEffectiveVs/attack.ignoreTypeImmunity fields (declared on
  // MoveBehaviorAttack but never actually read anywhere until this fix; found
  // auditing MulByTypeEffectiveness line by line). superEffectiveVs is an
  // UNCONDITIONAL override (Freeze-Dry/Sheer Cold force exactly 2.0x against
  // Water regardless of what the real chart says, even a resistance) -- checked
  // first, since the C's own switch returns immediately on a matching case.
  // ignoreTypeImmunity (Dragon Rage, bypassing Fairy's chart immunity to
  // Dragon) only fires when this component is otherwise flatly 0.
  if (superEffectiveVsType !== null && defType === superEffectiveVsType) modifier = uq(2.0)
  else if (ignoreTypeImmunity && modifier === 0) modifier = uq(1.0)
  // battle_util.c:7881-7884 (MulByTypeEffectiveness): under WEATHER_STRONG_WINDS a
  // Flying defending type's component >= 2.0 becomes 1.0, per type, before the per-type product.
  // WEATHER_HAS_EFFECT is passed in by the caller through FieldBattleState.weatherHasEffect
  // (the web calculator leaves it undefined, so it counts as true).
  if (strongWindsActive && defType === 'FLYING' && modifier >= uq(2.0)) modifier = uq(1.0)
  return modifier
}

export interface TypeEffectivenessFoldResult {
  modifier: number
  /** modifier1/2/3 from the C's own three-type fold, read-only past this point --
   * Bone Zone's own onAfterTypeEffectiveness reads these. 0 (not uq(1.0)) for a
   * defender with fewer than 3 distinct types, matching Bone Zone's own `if (m)`
   * skip-when-falsy check on an unset slot. */
  perTypeModifiers: [number, number, number]
}

/**
 * CalcTypeEffectivenessMultiplierInternal's three-type fold (battle_util.c:
 * 7947-7957), WITH the attacker's onTypeEffectiveness abilities and Ring Target
 * folded in per-component -- calcTypeEffectiveness (typeEffectiveness.ts) is the
 * ability-free version of this same fold, used where no ability registry is
 * available (plain unit tests) or abilities are already known not to apply.
 */
export function computeTypeEffectivenessWithAbilities(
  attackerSlots: AbilitySlots,
  attackingType: string,
  defenderTypes: string[],
  chart: TypeChart,
  attackerId: string,
  defenderId: string,
  moveId: string,
  ringTargetHeld: boolean,
  defenderForcedGrounded: boolean = false,
  superEffectiveVsType: string | null = null,
  ignoreTypeImmunity: boolean = false,
  // Inverse Room / Miracle Eye / B_FLAG_INVERSE_BATTLE (GetTypeModifier,
  // battle_util.c:8021-8038) -- MulByTypeEffectiveness calls GetTypeModifier (not a
  // plain chart lookup) per defending type, BEFORE any onTypeEffectiveness ability
  // hook runs, which is exactly this seed value's role in the fold below. Defaults
  // to "no inversion, chart itself unused" so every existing call site (tests, the
  // Pokedex's ability-free matchup grid) keeps working unchanged.
  inverseChart: TypeChart = chart,
  typeModifierInputs: TypeModifierInputs = { isInverseRoomActive: false, isInverseBattleFlagSet: false, attackerHasMiracleEye: false, defenderHasMiracleEye: false },
  strongWindsActive: boolean = false,
): TypeEffectivenessFoldResult {
  const components = defenderTypes.map((defType) =>
    resolveTypeEffectivenessComponent(
      attackerSlots,
      attackerId,
      defenderId,
      moveId,
      attackingType,
      defType,
      getTypeModifier(attackingType, defType, chart, inverseChart, typeModifierInputs),
      ringTargetHeld,
      defenderForcedGrounded,
      superEffectiveVsType,
      ignoreTypeImmunity,
      strongWindsActive,
    ),
  )
  let modifier = uq(1.0)
  for (const component of components) modifier = mulModifier(modifier, component)
  return { modifier, perTypeModifiers: [components[0] ?? 0, components[1] ?? 0, components[2] ?? 0] }
}

/**
 * The post-fold onAfterTypeEffectiveness loop (battle_util.c:7984-7992) --
 * checkMoldBreaker=TRUE, scanning BOTH battlers (defender first, then attacker,
 * matching the C's own `(battlerDef + i) % gBattlersCount` iteration order in a
 * 2-battler singles field) with each ability's own onAfterTypeEffectivenessFor
 * scope (defaulting to an unscoped self-check, which -- per
 * IsTargettedApplyOnFlagAppropriate's fallthrough to IsApplyOnFlagAppropriate's
 * own self-check semantics -- only ever fires for the ATTACKER, since
 * `contextBattler` is always battlerAtk; see OnChooseDefensiveStatContext's own
 * doc for the same reasoning applied elsewhere).
 */
export function computeAfterTypeEffectiveness(
  attackerSlots: AbilitySlots,
  defenderSlots: AbilitySlots,
  attackerHasMoldBreaker: boolean,
  inputs: OnAfterTypeEffectivenessContext,
): number {
  let modifier = inputs.modifier
  const passes: [AbilitySlots, boolean, boolean, (id: string, entry: AbilityEntry) => boolean][] = [
    [defenderSlots, false, true, suppressedByMoldBreaker(attackerHasMoldBreaker)],
    [attackerSlots, true, false, NEVER_SUPPRESSED],
  ]
  for (const [slots, sourceIsAttacker, sourceIsTarget, suppressed] of passes) {
    forEachAbility(slots, suppressed, (impl) => {
      if (!impl.onAfterTypeEffectiveness) return
      if (!isTargettedApplyOnFlagAppropriate(sourceIsAttacker, sourceIsTarget, sourceIsAttacker, false, impl.applyOn?.onAfterTypeEffectivenessFor)) return
      const ctx: OnAfterTypeEffectivenessContext = { ...inputs, modifier }
      impl.onAfterTypeEffectiveness(ctx)
      modifier = ctx.modifier
    })
  }
  return modifier
}

/** Whether ANY of a battler's (unsuppressed) abilities has the given boolean flag --
 * Adaptability, Unaware, Levitate, etc. are all "does this battler have the flag
 * anywhere in its 4 slots" checks in the C (RETURN_ABILITY_IF_FLAG). `moldBroken`
 * defaults to false (matching every pre-existing call site, which all check a
 * battler's own flags against itself); pass `true` only when checking a battler
 * OTHER than the one holding an active mold breaker. It only matters for a flag
 * carried by a `breakable` ability, and only at a C call site that passes
 * checkMoldBreaker=TRUE; e.g. TakesNoBurnDamage passes FALSE, so `noBurnDamage`
 * is never mold-broken even though Heatproof is breakable. */
export function hasFlag(
  slots: AbilitySlots,
  flag: 'adaptability' | 'unaware' | 'magicGuard' | 'magicBounce' | 'noRecoil' | 'halfRecoil' | 'skillLink' | 'levitate' | 'auraBreak' | 'noBurnDamage' | 'negatesBurnAtkDrop',
  moldBroken = false,
): boolean {
  let found = false
  forEachAbility(slots, moldBroken ? suppressedByMoldBreaker(true) : NEVER_SUPPRESSED, (impl) => {
    if (impl.flags?.[flag]) {
      found = true
      return 'break'
    }
  })
  return found
}

type OffensiveCtxInputs = Omit<OffensiveMultiplierContext, 'modifier' | 'resistance' | 'matchesMoveFlag'>
type DefensiveCtxInputs = Omit<DefensiveMultiplierContext, 'modifier' | 'resistance' | 'matchesMoveFlag'>

/**
 * CalculateAbilityMultipliers, src/battle_util.c:6964-6993 -- ONE shared modifier
 * accumulator threaded through both the offensive loop (every battler on the field;
 * here, attacker and defender, the only two that exist in singles, each gated by
 * IsApplyOnFlagAppropriate relative to the MOVE'S USER -- see
 * OffensiveMultiplierContext's doc comment -- and skipped entirely if the defender
 * HasFortKnox) and the defensive hook (the defender's own abilities only, no
 * apply-on-flag check at all). Kept as one function rather than two, because
 * MulModifier re-quantizes at every call: computing the offensive and defensive
 * results independently and then combining them would NOT equal accumulating both
 * into the same running modifier, which is what the C actually does.
 *
 * Mold Breaker (`attackerHasMoldBreaker`, see computeAttackerHasMoldBreaker) ONLY
 * suppresses the DEFENSIVE hook loop below -- verified against the C's own
 * `checkMoldBreaker` argument at each ON_ABILITY call site: the offensive loop
 * (both branches above) passes FALSE, the defensive loop passes TRUE.
 */
export function computeAbilityMultiplier(
  attackerSlots: AbilitySlots,
  defenderSlots: AbilitySlots,
  offensive: OffensiveCtxInputs,
  defensive: DefensiveCtxInputs,
  attackerHasMoldBreaker = false,
): number {
  // ONE plain mutable object, structurally satisfying both context interfaces (each
  // hook only ever reads its own declared fields, and both write the same shared
  // `modifier`/`resistance`) -- this is what makes the accumulator genuinely shared
  // across the offensive and defensive phases, rather than two independent objects
  // that happen to start from the same uq(1.0).
  //
  // `matchesMoveFlag` is built here (not handed in) because DoesMoveMatchFlag scans
  // the ATTACKER's own ability slots, which only this level has; a consumer like
  // Keen Edge/Striker sees a plain closure over the same moveFlags/moveSplit it
  // already reads.
  const matchesMoveFlag = (flag: OnModifyMoveFlagsContext['flag'], moveType: string): boolean =>
    doesMoveMatchFlag(attackerSlots, flag, moveType, offensive.moveFlags, offensive.moveSplit, offensive.declaredMoveType, offensive.moveType)
  const shared = { ...offensive, ...defensive, modifier: uq(1.0), resistance: uq(1.0), matchesMoveFlag }

  if (!hasFortKnox(defenderSlots)) {
    forEachAbility(attackerSlots, NEVER_SUPPRESSED, (impl) => {
      if (!impl.onOffensiveMultiplier) return
      if (!isApplyOnFlagAppropriate(true, false, impl.applyOn?.onOffensiveMultiplierFor)) return
      impl.onOffensiveMultiplier(shared)
    })
    forEachAbility(defenderSlots, NEVER_SUPPRESSED, (impl) => {
      if (!impl.onOffensiveMultiplier) return
      if (!isApplyOnFlagAppropriate(false, false, impl.applyOn?.onOffensiveMultiplierFor)) return
      impl.onOffensiveMultiplier(shared)
    })
  }

  forEachAbility(defenderSlots, suppressedByMoldBreaker(attackerHasMoldBreaker), (impl) => {
    impl.onDefensiveMultiplier?.(shared)
  })

  return shared.modifier
}

type OnStatInputs = Omit<OnStatContext, 'stat' | 'flags' | 'statOwnerHasEternalFlower'>

/**
 * CalculateStat's onStat loop (:7195-7202): both battlers' abilities can modify
 * either battler's stat, gated by onStatFor relative to the STAT OWNER (not the
 * ability holder). Returns a `preModify`-shaped function ready to compose with
 * battleStat.ts's other pre-modifiers.
 *
 * The C's ON_ABILITY call here passes `checkMoldBreaker = TRUE` (a real gap: Lead
 * Coat/Chrome Coat's speed-reducing onStat, both `breakable`, would be suppressed
 * by an attacker's Mold Breaker in the real game). NOT modelled here -- unlike
 * computeAbilityMultiplier's defensive loop, `statOwnerSlots`/`otherSlots` don't
 * carry which battler is the actual move user, so correctly suppressing only the
 * non-attacker side needs identity this function doesn't have; deferred rather
 * than guessed.
 */
export function computeOnStatModifier(statOwnerSlots: AbilitySlots, otherSlots: AbilitySlots, inputs: OnStatInputs) {
  return (stat: number): number => {
    const ctx: OnStatContext = {
      ...inputs,
      stat,
      flags: { nonStackingRuin: false, nonStackingEternalFlower: false },
      statOwnerHasEternalFlower: battlerHasAbility(statOwnerSlots, 'ABILITY_ETERNAL_FLOWER', NEVER_SUPPRESSED),
    }
    forEachAbility(statOwnerSlots, NEVER_SUPPRESSED, (impl) => {
      if (!impl.onStat) return
      if (!isApplyOnFlagAppropriate(true, false, impl.applyOn?.onStatFor)) return
      impl.onStat(ctx)
    })
    forEachAbility(otherSlots, NEVER_SUPPRESSED, (impl) => {
      if (!impl.onStat) return
      // The other battler's ability, relative to the stat owner: never self, never
      // an ally (no ally battler exists in singles) -- always the "foe" branch.
      if (!isApplyOnFlagAppropriate(false, false, impl.applyOn?.onStatFor)) return
      impl.onStat(ctx)
    })
    return ctx.stat
  }
}

/**
 * StabMultiplierInHalves' onStab loop (:7473-7476) -- first ability (reverse slot
 * order) that returns true grants pseudo-STAB, matching the C's break-on-first-hit.
 * Adaptability itself is a separate flag check, not an onStab hook -- see hasFlag.
 */
/**
 * GetMoveTypeInternal's onMoveType loop (src/battle_main.c:5210-5211). Verified
 * against the actual ON_ABILITY call site there: the loop itself has NO "original
 * type must be Normal" gate -- that check only lives INSIDE the ATE_ABILITY macro
 * (src/abilities.cc:295-301) and each hand-written onMoveType lambda's own CHECK
 * (e.g. Cosmic Wings requires Flying, not Normal). So this dispatcher must call
 * every onMoveType hook regardless of the move's original type and let each hook's
 * own condition decide -- an earlier version of this function incorrectly
 * shortcut-returned whenever moveType wasn't 'NORMAL', which silently made
 * Cosmic Wings (and any future non-Normal-original onMoveType ability) permanently
 * inert; fixed here. Per ON_ABILITY's reverse-slot iteration plus the C's bare
 * `return` on the first hit, the first ability (innate3 -> ... -> ability) that
 * actually changes the type wins -- ties can't occur in practice since real
 * movesets never carry two type-changing abilities on the same mon, but the
 * semantics are ported exactly regardless. Ability holder is always the ATTACKER
 * (`checkMoldBreaker = FALSE` ON_ABILITY call, no cross-battler loop, unlike
 * onOffensiveMultiplier/onCrit).
 */
export function resolveEffectiveMoveType(
  attackerSlots: AbilitySlots,
  moveId: string,
  moveType: string,
  moveFlags: Record<string, true> = {},
): { moveType: string; ateBoost: boolean } {
  let resolved = moveType
  let ateBoost = false
  forEachAbility(attackerSlots, NEVER_SUPPRESSED, (impl) => {
    if (!impl.onMoveType) return
    const ctx: OnMoveTypeContext = { battlerId: 'attacker', moveId, moveType, ateBoost: false, moveFlags }
    impl.onMoveType(ctx)
    if (ctx.moveType !== moveType) {
      resolved = ctx.moveType
      ateBoost = ctx.ateBoost
      return 'break'
    }
  })
  return { moveType: resolved, ateBoost }
}

export function hasStabOverride(attackerSlots: AbilitySlots, moveType: string): boolean {
  let granted = false
  forEachAbility(attackerSlots, NEVER_SUPPRESSED, (impl) => {
    if (!impl.onStab) return
    if (impl.onStab({ battlerId: 'attacker', moveType })) {
      granted = true
      return 'break'
    }
  })
  return granted
}

type OnCritInputs = Omit<OnCritContext, 'battlerId' | 'abilityOn' | 'speciesId' | 'matchesMoveFlag'> & {
  /** Supplied by the caller: DoesMoveMatchFlag is built per battler run inside this
   * module, but the move split it forwards to the grant scan comes from the caller. */
  moveSplit: 'PHYSICAL' | 'SPECIAL' | 'STATUS'
}

/**
 * CalcCritChanceStage's onCrit loop (src/battle_script_commands.c:1529-1536) -- runs
 * across both battlers, filtered by IsTargettedApplyOnFlagAppropriate relative to the
 * ATTACKER (the C's fixed `contextBattler` is always battlerAtk here, regardless of
 * which battler's ability is being checked -- unlike onOffensiveMultiplier, `battler`
 * in the hook body IS the real ability holder, so the two facts are independent).
 * Accumulates a stage bonus; any hook returning NEVER_CRIT short-circuits the whole
 * calculation immediately, matching the C's early return. This loop's ON_ABILITY
 * call passes `checkMoldBreaker = TRUE` -- unlike computeAbilityMultiplier's
 * offensive loop -- so an attacker's Mold Breaker DOES bypass a `breakable`
 * defender ability's crit denial (Battle Armor/Shell Armor's NEVER_CRIT, both
 * `breakable`); `attackerHasMoldBreaker` only ever suppresses the defender's run,
 * matching IsSuppressed's own self-exemption.
 */
export function computeAbilityCritBonus(
  attackerSlots: AbilitySlots,
  defenderSlots: AbilitySlots,
  inputs: OnCritInputs,
  attackerHasMoldBreaker = false,
  attackerAbilityOn = false,
  defenderAbilityOn = false,
  attackerSpeciesId = '',
  defenderSpeciesId = '',
): number {
  let bonus = 0
  let blocked = false
  const run = (
    slots: AbilitySlots,
    battlerId: string,
    sourceIsAttacker: boolean,
    sourceIsTarget: boolean,
    abilityOn: boolean,
    speciesId: string,
    suppressed: (id: string, entry: AbilityEntry) => boolean,
  ) => {
    // DoesMoveMatchFlag's owner is the ability HOLDER (the loop's `battler`), so the
    // closure is rebuilt per run from that run's own slots -- an attacker grant cannot
    // reach the defender's hook and vice versa.
    const { moveSplit, ...hookInputs } = inputs
    const matchesMoveFlag = (flag: OnModifyMoveFlagsContext['flag'], moveType: string): boolean =>
      doesMoveMatchFlag(slots, flag, moveType, inputs.moveFlags, moveSplit, inputs.declaredMoveType, inputs.resolvedMoveType)
    forEachAbility(slots, suppressed, (impl) => {
      if (blocked || !impl.onCrit) return
      if (!isTargettedApplyOnFlagAppropriate(sourceIsAttacker, sourceIsTarget, sourceIsAttacker, false, impl.applyOn?.onCritFor)) return
      const result = impl.onCrit({ battlerId, abilityOn, speciesId, matchesMoveFlag, ...hookInputs })
      if (result === NEVER_CRIT) {
        blocked = true
        return 'break'
      }
      bonus += result
    })
  }
  run(attackerSlots, 'attacker', true, false, attackerAbilityOn, attackerSpeciesId, NEVER_SUPPRESSED)
  if (!blocked) run(defenderSlots, 'defender', false, true, defenderAbilityOn, defenderSpeciesId, suppressedByMoldBreaker(attackerHasMoldBreaker))
  return blocked ? NEVER_CRIT : bonus
}

type OnChooseOffensiveStatInputs = Omit<OnChooseOffensiveStatContext, 'statToUse' | 'secondaryStat' | 'matchesMoveFlag'>

/** CalculateStat's cross-stat blend result: the primary stat to use, plus a
 * percentage-of-another-stat bonus keyed by which OTHER stat contributes (e.g.
 * Juggernaut's `{ def: 20 }` on a contact move) -- see calculate.ts's
 * applySecondaryStatBlend for how these percentages get folded into the final
 * value (CalculateStat, :7196-7207). */
export interface ChosenStat {
  statToUse: BattleStatKey
  secondaryStat: Partial<Record<BattleStatKey, number>>
}

/**
 * CalcAttackStat's onChooseOffensiveStat loop (:7263-7269) -- unlike every other
 * hook here, the C checks ONLY `gAbilities[ability].onChooseOffensiveStat` truthy,
 * with NO IsApplyOnFlagAppropriate call at all: it's always the ATTACKER's own 4
 * ability slots, unconditionally.
 */
export function computeChooseOffensiveStat(attackerSlots: AbilitySlots, defaultStat: BattleStatKey, inputs: OnChooseOffensiveStatInputs): ChosenStat {
  // The C passes `battlerAtk` as DoesMoveMatchFlag's owner (:7243-7244), so the grant
  // scan always runs over the attacker's slots.
  const ctx: OnChooseOffensiveStatContext = {
    ...inputs,
    statToUse: defaultStat,
    secondaryStat: {},
    matchesMoveFlag: (flag, moveType) => doesMoveMatchFlag(attackerSlots, flag, moveType, inputs.moveFlags, inputs.moveSplit, inputs.declaredMoveType, inputs.resolvedMoveType),
  }
  forEachAbility(attackerSlots, NEVER_SUPPRESSED, (impl) => {
    impl.onChooseOffensiveStat?.(ctx)
  })
  return { statToUse: ctx.statToUse, secondaryStat: ctx.secondaryStat }
}

type OnChooseDefensiveStatInputs = Omit<OnChooseDefensiveStatContext, 'statToUse' | 'secondaryStat' | 'matchesMoveFlag'>

/**
 * CalcDefenseStat's onChooseDefensiveStat loop (:7410-7419) -- iterates battlers
 * starting at the ATTACKER, stopping at the first one whose OWN 4 ability slots
 * (accumulated, last-wins, matching onOffensiveMultiplier's pattern) produce a
 * non-default statToUse; gated by IsTargettedApplyOnFlagAppropriate, where the
 * context battler is always the ATTACKER (so an unscoped hook only fires when its
 * own battler IS the attacker -- matching onCrit's documented default-scope
 * semantics) and an explicit `onChooseDefensiveStatFor: APPLY_ON_TARGET` scope is
 * what lets a defender-held ability like Blur/Elude/Sleek Scales fire at all.
 *
 * The C's loop condition is `for (...) && !defStatToUse` -- it keeps scanning
 * battlers (accumulating into the SAME shared secondaryDefStats array) until one
 * sets the primary stat, at which point it stops. Sleek Scales only ever writes
 * secondaryDefStats (never touches defStatToUse), so it must not be discarded just
 * because "nothing changed" for the primary stat -- the `??` below preserves the
 * C's stop-at-first-primary-override behavior (the defender's run, and whatever it
 * contributes to secondaryStat, is skipped entirely if the attacker's own run
 * already set a stat) while still merging in the running secondaryStat.
 */
export function computeChooseDefensiveStat(attackerSlots: AbilitySlots, defenderSlots: AbilitySlots, defaultStat: BattleStatKey, inputs: OnChooseDefensiveStatInputs): ChosenStat {
  const secondaryStat: Partial<Record<BattleStatKey, number>> = {}
  const run = (slots: AbilitySlots, sourceIsAttacker: boolean, sourceIsTarget: boolean): BattleStatKey | null => {
    const ctx: OnChooseDefensiveStatContext = {
      ...inputs,
      statToUse: defaultStat,
      secondaryStat: {},
      // The C passes `battlerAtk` as DoesMoveMatchFlag's owner for BOTH runs
      // (:7392-7394), so this closure is the same over the attacker's slots even when
      // `slots` is the defender's.
      matchesMoveFlag: (flag, moveType) => doesMoveMatchFlag(attackerSlots, flag, moveType, inputs.moveFlags, inputs.moveSplit, inputs.declaredMoveType, inputs.resolvedMoveType),
    }
    forEachAbility(slots, NEVER_SUPPRESSED, (impl) => {
      if (!impl.onChooseDefensiveStat) return
      if (!isTargettedApplyOnFlagAppropriate(sourceIsAttacker, sourceIsTarget, sourceIsAttacker, false, impl.applyOn?.onChooseDefensiveStatFor)) return
      impl.onChooseDefensiveStat(ctx)
    })
    Object.assign(secondaryStat, ctx.secondaryStat)
    return ctx.statToUse !== defaultStat ? ctx.statToUse : null
  }
  const statToUse = run(attackerSlots, true, false) ?? run(defenderSlots, false, true) ?? defaultStat
  return { statToUse, secondaryStat }
}

/** Whether a slot's registered entry (if any) is a real port, used by callers that
 * want to know if "no ability selected" vs "ability selected but unmodelled". */
export function abilityCoverageNote(id: string | null): string | null {
  if (!id) return null
  const entry = lookupAbility(id)
  if (!entry) return `${id}: not in the ability manifest at all (may be non-damage-relevant)`
  if (isUnmodelled(entry)) return `${id}: ${entry.unmodelled}`
  return null
}
