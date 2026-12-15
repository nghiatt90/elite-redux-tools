import { hasFlag } from './abilities/dispatchCalc'
import type { AbilitySlots } from './abilities/dispatch'

/**
 * `CalculateStat`'s burn arm checks `!IgnoresBurnAtkDrop(battler)`
 * (src/battle_util.c:7135), which is any
 * `RETURN_ABILITY_IF_FLAG(battler, FALSE, negatesBurnAtkDrop)` ability
 * (:7095-7098) -- e.g. Guts (src/abilities.cc:1293). `EFFECT_FACADE` also skips
 * the burn Attack drop.
 */
export function isBurnedForAttack(hasBurn: boolean, moveEffect: string | null, abilitySlots: AbilitySlots): boolean {
  return hasBurn && moveEffect !== 'EFFECT_FACADE' && !hasFlag(abilitySlots, 'negatesBurnAtkDrop')
}
