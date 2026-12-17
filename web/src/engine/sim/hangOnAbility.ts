// Cmd_adjustdamage's Sturdy / Immovable Object hang-on (src/battle_script_commands.c:1645-1676).
//
//   if (BATTLER_HAS_ABILITY(gBattlerTarget, ABILITY_STURDY) && BATTLER_MAX_HP(gBattlerTarget))
//       sturdyAbility = ABILITY_STURDY;
//   else if (BATTLER_HAS_ABILITY(gBattlerTarget, ABILITY_IMMOVABLE_OBJECT) && BATTLER_MAX_HP(gBattlerTarget))
//       sturdyAbility = ABILITY_IMMOVABLE_OBJECT;
//   ...
//   if (sturdyAbility) gTurnStructs[gBattlerTarget].sturdied = TRUE;
//
// BATTLER_HAS_ABILITY(b, a) is BattlerHasAbility(b, a, TRUE) (include/battle_util.h:73), so
// Mold Breaker is checked; BATTLER_MAX_HP is hp == maxHP (include/battle.h:749).
// src/abilities.cc:560-562 marks ABILITY_STURDY as Mold-Breaker-ignorable; :9645-9647
// leaves ABILITY_IMMOVABLE_OBJECT immune to Mold Breaker.
import type { SimDataContext } from './dataContext'
import type { BattleState } from './state'
import { battlerHasSimAbility } from './statBuffs'

export function sturdyHangOn(
  state: BattleState,
  targetId: number,
  attackerId: number,
  attackerHasMoldBreaker: boolean,
  dataContext: SimDataContext,
): boolean {
  const target = state.battlers[targetId]
  if (!target || target.mon.hp <= 0 || target.mon.hp !== target.mon.maxHp) return false
  return (
    battlerHasSimAbility(state, target, 'ABILITY_STURDY', true, attackerId, attackerHasMoldBreaker, dataContext) ||
    battlerHasSimAbility(state, target, 'ABILITY_IMMOVABLE_OBJECT', true, attackerId, attackerHasMoldBreaker, dataContext)
  )
}
