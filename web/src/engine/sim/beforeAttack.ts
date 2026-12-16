// Cmd_attackcanceler's onBeforeAttack loop, src/battle_script_commands.c:1104-1131:
//
//   ON_ABILITY(gBattlerAttacker, FALSE,
//       gAbilities[ability].onBeforeAttack && IsTargettedApplyOnFlagAppropriate(...),
//       if (gAbilities[ability].onBeforeAttack(...)) { ... return; })
//   ON_ABILITY(gBattlerTarget, FALSE, ...)
//
// The attacker-side iteration runs after AtkCanceller_UnableToUseMove (:1081),
// the ability MOVES_BLOCK check (:1093) and the PP check (:1099), and before
// HITMARKER_OBEYS (:1146), Magic Coat (:1153) and the accuracy check -- so its
// SET_BATTLER_TYPE is already visible to StabMultiplierInHalves
// (src/battle_util.c:7450-7461) and CalcTypeEffectivenessMultiplier.
//
// Only the Protean lambda is ported here (src/abilities.cc:2331-2342):
//
//   .onBeforeAttack = +[](ON_BEFORE_ATTACK) -> int {
//       CHECK(CheckAndSetOncePerTurnAbility(battler, ability))
//       CHECK_NOT(IS_BATTLER_OF_TYPE(battler, moveType))
//       CHECK(move != MOVE_STRUGGLE)
//       SET_BATTLER_TYPE(gBattlerAttacker, moveType);
//       ...
//       return TRUE;
//   }
//
// Its three aliases share the same lambda with no other change:
//   ABILITY_LIBERO         src/abilities.cc:3236-3239
//   ABILITY_RKS_SYSTEM     src/abilities.cc:3135-3141
//   ABILITY_PATTERN_CHANGE src/abilities.cc:8300-8304
//
// SET_BATTLER_TYPE (include/battle.h:755-760) writes type1 = type2 = type and
// type3 = TYPE_MYSTERY; IS_BATTLER_OF_TYPE (:753-754) tests all three slots.
// The target-side ON_ABILITY loop only fires for hooks whose onBeforeAttackFor is
// APPLY_ON_TARGET / APPLY_ON_ATTACKER_OR_TARGET (Color Change, Prismatic Fur); the
// Protean family keeps the default APPLY_ON_SELF, so only the attacker's own slots
// are scanned for it.

import type { DamageCalcScenario } from '../calculate'
import type { BattleState } from './state'
import type { SimDataContext } from './dataContext'
import { isSimAbilitySuppressed } from './statBuffs'

export type BeforeAttackTypes = [string, string, string]

/** The abilities whose onBeforeAttack is Impl<ABILITY_PROTEAN>.onBeforeAttack.
 * Case labels are read by abilityHookInventory's extractBeforeAttackAbilities. */
export function isProteanFamilyAbility(abilityId: string): boolean {
  switch (abilityId) {
    case 'ABILITY_PROTEAN':
    case 'ABILITY_LIBERO':
    case 'ABILITY_RKS_SYSTEM':
    case 'ABILITY_PATTERN_CHANGE':
      return true
    default:
      return false
  }
}

/**
 * The attacker-side onBeforeAttack result for one move: the retyped
 * [type1, type2, type3] when a Protean-family ability changes the attacker's type,
 * else null.
 *
 * `consume` is the difference between the real battle and a side-effect-free
 * damage preview: with consume=true the ability's CheckAndSetOncePerTurnAbility
 * counter (battle_util.c:1717-1728) is written; with consume=false it is only
 * read, so a later real use still sees the trigger.
 */
export function resolveBeforeAttackTypeChange(
  state: BattleState,
  attackerId: number,
  types: BeforeAttackTypes,
  moveId: string,
  moveType: string,
  dataContext: SimDataContext,
  consume: boolean,
): BeforeAttackTypes | null {
  const battler = state.battlers[attackerId]
  if (!battler) return null
  const slots = battler.mon.abilities
  const ids = [slots.ability, slots.innates[0], slots.innates[1], slots.innates[2]]
  // ON_ABILITY scans slots in reverse (include/battle_util.h:269-275).
  for (let idx = ids.length - 1; idx >= 0; idx--) {
    const abilityId = ids[idx]
    if (!abilityId || !isProteanFamilyAbility(abilityId)) continue
    // ON_ABILITY's checkMoldBreaker is FALSE here (:1107).
    if (isSimAbilitySuppressed(state, battler, abilityId, false, attackerId, false, dataContext)) continue
    // CheckAndSetOncePerTurnAbility uses GetAbilityIndex(battler, ability, TRUE)
    // (battle_util.c:9299-9313): the FIRST slot holding the id, 0=ability, 1-3=innates.
    const triggerSlot = ids.indexOf(abilityId)
    const counter = battler.turn.turnAbilityTriggers[triggerSlot] ?? 0
    if (counter !== 0) continue
    // CHECK(CheckAndSetOncePerTurnAbility) runs before the type test, so an
    // already-matching type still consumes the once-per-turn trigger.
    if (consume) battler.turn.turnAbilityTriggers[triggerSlot] = counter + 1
    if (types.includes(moveType)) return null
    if (moveId === 'MOVE_STRUGGLE') return null
    // SET_BATTLER_TYPE(gBattlerAttacker, moveType), include/battle.h:755-760.
    return [moveType, moveType, 'MYSTERY']
  }
  return null
}

/** Cmd_attackcanceler's onBeforeAttack loop, src/battle_script_commands.c:1104-1131.
 * Runs after the :1093 MOVES_BLOCK checks and before HITMARKER_OBEYS (:1146),
 * magic coat (:1153) and the accuracy check. Protean's SET_BATTLER_TYPE here is
 * what makes StabMultiplierInHalves (battle_util.c:7450-7461) see the move's type. */
export function applyBeforeAttackTypeChange(
  state: BattleState,
  battlerId: number,
  moveId: string,
  moveType: string,
  dataContext: SimDataContext,
): void {
  const battler = state.battlers[battlerId]
  if (!battler) return
  const beforeAttackTypes = resolveBeforeAttackTypeChange(
    state,
    battlerId,
    battler.mon.types,
    moveId,
    moveType.replace(/^TYPE_/, ''),
    dataContext,
    true,
  )
  if (beforeAttackTypes) battler.mon.types = beforeAttackTypes
}

/** Cmd_attackcanceler's onBeforeAttack loop (battle_script_commands.c:1104-1131)
 * runs before the accuracy check and damage calc, retyping the attacker
 * (Protean, src/abilities.cc:2331-2342) so StabMultiplierInHalves sees the
 * move's type. Preview the same retype on the scenario copy without touching
 * state or the once-per-turn counter (consume=false). */
export function applyBeforeAttackTypePreview(
  scenario: DamageCalcScenario,
  state: BattleState,
  attackerId: number,
  moveId: string,
  moveType: string,
  dataContext: SimDataContext,
): void {
  const attackerTypesNow = state.battlers[attackerId]?.mon.types ?? scenario.attacker.types
  const beforeAttackTypes = resolveBeforeAttackTypeChange(
    state,
    attackerId,
    [attackerTypesNow[0] ?? 'MYSTERY', attackerTypesNow[1] ?? 'MYSTERY', attackerTypesNow[2] ?? 'MYSTERY'],
    moveId,
    moveType,
    dataContext,
    false,
  )
  if (beforeAttackTypes) {
    scenario.attacker = {
      ...scenario.attacker,
      types: beforeAttackTypes,
      isGrounded: !beforeAttackTypes.includes('FLYING'),
    }
  }
}
