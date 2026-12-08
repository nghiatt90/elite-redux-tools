// ON_ABILITY's iteration order, ported from include/battle_util.h:275-281.
// Apply-on-flag filtering lives in applyOn.ts.

import type { AbilityEntry, AbilityImpl } from './types'
import { isUnmodelled } from './types'
import { lookupAbility } from './registry'

/** A battler's four ability slots in the C's own storage order: slot 0 is the
 * chosen ability (`GetAbilityBySpecies`), slots 1-3 are the species' three innates
 * (`GetInnateInSlot`) -- src/battle_util.c:9315-9331 (RepopulateAbilities). A slot
 * holding `null` means "no ability here" (an innate not yet unlocked at this
 * level/difficulty, or fewer than 3 innates on this species). */
export interface AbilitySlots {
  ability: string | null
  innates: [string | null, string | null, string | null]
  /** DoesBattlerHaveAbilityShield's item clause, src/battle_util.c:6539-6545: the
   * holder carries an Ability Shield and is not under Embargo. IsSuppressed
   * (:9253-9261) returns `!DoesBattlerHaveAbilityShield(battler)` for BOTH its
   * Mold Breaker and its Neutralizing Gas / Gastro Acid branches, so a shielded
   * ability can never be suppressed by either. Callers that build slots for the
   * damage/immunity paths set this from the holder's own item; a slot without it
   * reads as unshielded. */
  abilityShield?: boolean
}

function slotIds(slots: AbilitySlots): (string | null)[] {
  return [slots.ability, ...slots.innates]
}

/**
 * ON_ABILITY, include/battle_util.h:275-281 -- iterates slots in REVERSE (innate3 ->
 * innate2 -> innate1 -> ability), running `fn` for every non-suppressed, non-null
 * slot. Accumulating hooks (onOffensiveMultiplier, onStat, ...) never return
 * 'break' and so every qualifying slot runs, each mutation re-quantizing in turn;
 * "first-wins" hooks (onStab, onSwapSplit, adaptability's flag check) return
 * 'break' from the first slot that qualifies, matching the highest-index innate
 * winning ties in the C.
 */
export function forEachAbility(
  slots: AbilitySlots,
  isSuppressed: (id: string, impl: AbilityEntry) => boolean,
  fn: (impl: AbilityImpl, id: string, slotIndex: number) => 'break' | void,
): void {
  const ids = slotIds(slots)
  for (let i = ids.length - 1; i >= 0; i--) {
    const id = ids[i]
    if (!id) continue
    const entry = lookupAbility(id)
    if (!entry || isUnmodelled(entry)) continue
    // IsSuppressed returns FALSE outright for an Ability Shield holder
    // (src/battle_util.c:9253-9261), so no suppression rule applies to this
    // battler's abilities.
    if (!slots.abilityShield && isSuppressed(id, entry)) continue
    if (fn(entry, id, i) === 'break') return
  }
}

/** BattlerHasAbility, src/battle_util.c:9305-9313 -- does ANY of the battler's four
 * slots hold this exact ability (and is it not suppressed)? `checkMoldBreaker` picks
 * which suppression rule set applies -- most callers pass `true` (BATTLER_HAS_ABILITY);
 * a few explicitly ignore Mold Breaker by passing `false` (e.g. Grip Pincer's wrap
 * check in CalcDefenseStat). */
export function battlerHasAbility(slots: AbilitySlots, abilityId: string, isSuppressed: (id: string) => boolean): boolean {
  // BattlerHasAbility gates every slot on IsSuppressed (src/battle_util.c:9305-9313),
  // which returns FALSE for an Ability Shield holder (:9253-9261) -- so the holder
  // keeps the ability against Mold Breaker exactly as forEachAbility above.
  return slotIds(slots).some((id) => id === abilityId && (Boolean(slots.abilityShield) || !isSuppressed(id)))
}
