import type { BattleState, BattlerState } from './state'
import type { SimDataContext } from './dataContext'
import { battlerHasSimAbility } from './statBuffs'
import { isMagicGuardProtected } from './endTurn'
import { HALF_RECOIL_ABILITIES, NO_RECOIL_ABILITIES } from './moveEnd'

/** The `jumpifabilityflag ... ABILITY_ROCK_HEAD` / `jumpifmagicguard` pair guarding Steel Beam's and Mind Blown's dmg_1_2_attackerhp
 * (data/battle_scripts_1.s:80-82, 3540-3542): the noRecoil ability flag, or Magic Guard. */
export function attackerIsRecoilImmune(state: BattleState, attacker: BattlerState, battlerId: number, deps: { dataContext: SimDataContext }): boolean {
  return (
    isMagicGuardProtected(state, attacker, deps.dataContext) ||
    [...NO_RECOIL_ABILITIES].some((ab) => battlerHasSimAbility(state, attacker, ab, false, battlerId, false, deps.dataContext))
  )
}

/** ON_ABILITY(gBattlerAttacker, FALSE, halfRecoil, ...) in Cmd_manipulatedamage, battle_script_commands.c:9358-9362. */
export function hasHalfRecoilAbility(state: BattleState, attacker: BattlerState, battlerId: number, deps: { dataContext: SimDataContext }): boolean {
  return [...HALF_RECOIL_ABILITIES].some((ab) => battlerHasSimAbility(state, attacker, ab, false, battlerId, false, deps.dataContext))
}
