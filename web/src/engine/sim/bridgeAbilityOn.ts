import type { BattleState } from './state'
import type { SimDataContext } from './dataContext'
import { findAbilitySlot } from './statusEffects'
// Full GetSingleUseAbilityCounter (battle_util.c:3948-3954): resolves the ability
// slot through GetAbilityIndex, so a suppressed ability reads -1/absent rather
// than a stale stored counter. Imported rather than re-derived to keep the
// bridge's value identical to the simulator's own consumers.
import { getIllusionMonPtr, getSingleUseAbilityCounter } from './switchInAbility'
import { retaliateTimerActive } from './unpack'

/**
 * Resolves `BattlerBattleState.abilityOn` from live sim state for one battler.
 *
 * Covers Flash Fire, Slow Start / Lethargy, Ambush, Unburden, Sugar Rush,
 * Power Outage, Drakelp Head, Soothsayer, Stakeout / Overwatch, Illusion,
 * and Avenger.
 */
export function resolveBattlerAbilityOn(
  state: BattleState,
  battlerId: number,
  opponentId: number,
  dataContext: SimDataContext,
): boolean {
  const battler = state.battlers[battlerId]
  if (!battler) throw new Error(`no battler at id ${battlerId}`)
  const mon = battler.mon
  const abilityIds = [mon.abilities.ability, ...mon.abilities.innates]
  // ABILITY_ILLUSION's onOffensiveMultiplier (abilities.cc:2152-2156) reads
  // gBattleStruct->illusion[battler].on && !gBattleStruct->illusion[battler].broken.
  // GetIllusionMonPtr (battle_util.c:8281-8292) is the lazy SetIllusionMon: the C's display
  // code arms the flag at switch-in, and this call stands in for that first read.
  getIllusionMonPtr(state, battlerId)
  const hasIllusion = battler.illusion.on && !battler.illusion.broken
  const hasSlowStart = (abilityIds.includes('ABILITY_SLOW_START') || abilityIds.includes('ABILITY_LETHARGY')) && battler.volatiles.slowStartTimer > 0
  const hasAmbush = abilityIds.includes('ABILITY_AMBUSH') && battler.volatiles.isFirstTurn > 0
  const unburdenSlot = findAbilitySlot(mon.abilities, 'ABILITY_UNBURDEN')
  const hasUnburden = unburdenSlot !== -1 && Boolean(battler.volatiles.abilityState[unburdenSlot])
  const sugarRushSlot = findAbilitySlot(mon.abilities, 'ABILITY_SUGAR_RUSH')
  const hasSugarRush = sugarRushSlot !== -1 && Boolean(battler.volatiles.abilityState[sugarRushSlot])
  const powerOutageSlot = findAbilitySlot(mon.abilities, 'ABILITY_POWER_OUTAGE')
  const hasPowerOutage = powerOutageSlot !== -1 && Boolean(battler.volatiles.abilityState[powerOutageSlot])
  // GetSingleUseAbilityCounter returns -1 for "no such (or suppressed)
  // ability slot"; that is C's own "not triggered" value (the modifier tests
  // `!counter`), so only a positive stored counter means discharged.
  const hasDrakelpHead = getSingleUseAbilityCounter(state, battlerId, 'ABILITY_DRAKELP_HEAD', dataContext) > 0
  // ABILITY_SOOTHSAYER: its onAfterTypeEffectiveness (abilities.cc:9449-9453) tests
  // `GetAbilityState(target, ability)` directly -- 4 on switch-in (:9440), ticked down by
  // endTurn.ts's onEndTurn case. The engine half (16-type-effectiveness.ts:134) reads it as
  // ctx.defenderAbilityOn; the generic toggle carries the raw non-zero test.
  const soothsayerSlot = findAbilitySlot(mon.abilities, 'ABILITY_SOOTHSAYER')
  const hasSoothsayer = soothsayerSlot !== -1 && Boolean(battler.volatiles.abilityState[soothsayerSlot])
  const hasStakeout =
    (abilityIds.includes('ABILITY_STAKEOUT') || abilityIds.includes('ABILITY_OVERWATCH')) &&
    Boolean(state.battlers[opponentId]?.volatiles.isFirstTurn === 2)
  // ABILITY_AVENGER, src/abilities.cc:3878-3882:
  //     if (gSideTimers[GET_BATTLER_SIDE(battler)].retaliateTimer) MUL(1.5);
  // Nonzero, not ==1 -- the side timer is set to 2 on the faint and decremented
  // at end of turn (battle_script_commands.c:3238/:3242, battle_util.c:2182-2183),
  // so the boost covers the faint turn and the turn after it, then expires.
  const hasAvenger = abilityIds.includes('ABILITY_AVENGER') && retaliateTimerActive(state.sides[battlerId & 1].timers)
  return (
    Boolean(battler.volatiles.flashFire) ||
    hasSlowStart ||
    hasAmbush ||
    hasUnburden ||
    hasSugarRush ||
    hasStakeout ||
    hasPowerOutage ||
    hasDrakelpHead ||
    hasSoothsayer ||
    hasIllusion ||
    hasAvenger
  )
}
