// GetMovePriority's ability contribution, src/battle_main.c:4264:
//
//   ON_ABILITY(battlerId, FALSE, gAbilities[ability].onPriority,
//              priority += gAbilities[ability].onPriority(battlerId, target, move))
//
// Two details of that macro matter and are easy to lose:
//
//   - It ACCUMULATES. Unlike the "first slot wins" hooks (onStab, onSwapSplit),
//     every qualifying slot's delta is added, so a mon holding two priority
//     abilities gets both. forEachAbility's callback returning nothing rather
//     than 'break' is what preserves that.
//   - checkMoldBreaker is FALSE, which turns off ONLY the Mold Breaker branch of
//     IsSuppressed (src/battle_util.c:9254-9258). The Gastro Acid / Neutralizing
//     Gas branch is not gated on that argument at all, so a suppressed holder's
//     priority abilities must not fire. The caller supplies that predicate
//     (`isSuppressed` below); the default is the neutral one for callers whose
//     holder is known unsuppressed.
//
// This lives outside dispatchCalc.ts because it is not part of the damage path:
// nothing here reaches a damage number, and dispatchCalc's module doc scopes it
// to calculate.ts's fold.

import type { AbilitySlots } from './dispatch'
import { forEachAbility } from './dispatch'
import { isIronFistBoosted } from './dispatchCalc'
// Populates the registry. dispatchCalc does NOT do this -- its consumers are
// React routes (DamageCalculator.tsx, TrainerMatchup.tsx), which import it
// themselves. The sim has no route, so without this a headless caller gets an
// empty registry, every onPriority hook silently contributes 0, and the turn
// order is wrong with nothing to notice it through. That is the same failure
// shape as a seam defaulting to the wrong answer, so the dependency is made
// local to the module whose correctness needs it rather than left to callers.
import './impl/index'
import type { OnPriorityContext } from './types'

/** IsSuppressed(battler, ability, checkMoldBreaker=FALSE): FALSE disables the
 * Mold Breaker half, but Gastro Acid / Neutralizing Gas still suppress. Callers
 * that know nothing suppresses the holder pass this neutral predicate. */
const NEVER_SUPPRESSED = (): boolean => false

/** Everything getMovePriority knows about the move and the two battlers, minus
 * the precomputed fields this module derives itself. */
export interface PriorityDispatchInputs {
  battlerId: string
  holderSlots: AbilitySlots
  moveId: string
  /** `gBattleMoves[move].effect`, bare `EFFECT_*`, read by Triage. */
  moveEffect: string | null
  /** GetTypeBeforeUsingMove's result -- the RESOLVED type, not the declared one. */
  moveType: string
  /** `gBattleMoves[move].type` -- the move's DECLARED base type, forwarded to
   * DoesMoveMatchFlag for Mixed Martial Arts/Reverbate (:9901/:10657). */
  declaredMoveType: string
  movePower: number
  movePriority: number
  moveSplit: 'PHYSICAL' | 'SPECIAL' | 'STATUS'
  moveFlags: Record<string, true>
  holderHp: number
  holderMaxHp: number
  targetHp: number | null
  targetMaxHp: number | null
  /** IsSuppressed(holder, ability, checkMoldBreaker=FALSE) for the holder's own
   * slots. Optional so pure callers can omit it; the sim supplies the real
   * predicate (Gastro Acid / Neutralizing Gas / Ability Shield). */
  isSuppressed?: (abilityId: string) => boolean
}

/** Sums every ability slot's onPriority delta. Returns 0 when the holder has no
 * priority abilities, which is the overwhelmingly common case. */
export function computeAbilityPriorityBonus(inputs: PriorityDispatchInputs): number {
  const ctx: OnPriorityContext = {
    battlerId: inputs.battlerId,
    moveType: inputs.moveType,
    moveId: inputs.moveId,
    moveEffect: inputs.moveEffect,
    movePower: inputs.movePower,
    movePriority: inputs.movePriority,
    isStatus: inputs.moveSplit === 'STATUS',
    moveFlags: inputs.moveFlags,
    moveSplit: inputs.moveSplit,
    // BATTLER_MAX_HP, include/battle.h:749.
    holderAtMaxHp: inputs.holderHp === inputs.holderMaxHp,
    isIronFistBoosted: isIronFistBoosted(inputs.holderSlots, inputs.moveFlags, inputs.moveSplit, inputs.declaredMoveType, inputs.moveType),
    targetHp: inputs.targetHp,
    targetMaxHp: inputs.targetMaxHp,
  }

  let total = 0
  forEachAbility(inputs.holderSlots, inputs.isSuppressed ?? NEVER_SUPPRESSED, (impl) => {
    if (!impl.onPriority) return
    total += impl.onPriority(ctx)
  })
  return total
}

/** Fast check for whether any of the holder's ability slots defines an
 * `onPriority` hook (used by `aiMovePriority` to skip building a damage
 * scenario when the move's resolved type cannot affect priority). */
export function hasOnPriorityAbility(slots: AbilitySlots): boolean {
  let found = false
  forEachAbility(slots, NEVER_SUPPRESSED, (impl) => {
    if (impl.onPriority) {
      found = true
      return 'break'
    }
  })
  return found
}
