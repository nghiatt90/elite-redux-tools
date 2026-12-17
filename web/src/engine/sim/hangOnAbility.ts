// Cmd_adjustdamage's hang-on sources: Focus Band / Focus Sash / Sturdy / Immovable Object /
// Survivor Bias / Lucky Halo / Endure / False Swipe (src/battle_script_commands.c:1635-1686).
//
//   if (gBattleMons[gBattlerTarget].hp > gBattleMoveDamage) goto END;
//   holdEffect = GetBattlerHoldEffect(gBattlerTarget, TRUE);
//   param = GetBattlerHoldEffectParam(gBattlerTarget);
//   if (holdEffect == HOLD_EFFECT_FOCUS_BAND && (Random() % 100) < param) { focusBanded = TRUE; }
//   else if (holdEffect == HOLD_EFFECT_FOCUS_SASH && !IsUnnerveAbilityOnOpposingSide(...) && BATTLER_MAX_HP) { focusSashed = TRUE; }
//   else {
//       if (BATTLER_HAS_ABILITY(target, ABILITY_STURDY) && BATTLER_MAX_HP(target)) sturdyAbility = ABILITY_STURDY;
//       else if (BATTLER_HAS_ABILITY(target, ABILITY_IMMOVABLE_OBJECT) && BATTLER_MAX_HP(target)) sturdyAbility = ABILITY_IMMOVABLE_OBJECT;
//       else if (BATTLER_HAS_ABILITY(target, ABILITY_SURVIVOR_BIAS) && gMoveResultFlags & MOVE_RESULT_NOT_VERY_EFFECTIVE) sturdyAbility = ABILITY_SURVIVOR_BIAS;
//       else if (BATTLER_HAS_ABILITY(target, ABILITY_LUCKY_HALO) && !GetSingleUseAbilityCounter(target, ABILITY_LUCKY_HALO)) sturdyAbility = ABILITY_LUCKY_HALO;
//       if (sturdyAbility == ABILITY_LUCKY_HALO) haloed = TRUE; else if (sturdyAbility) sturdied = TRUE;
//   }
//   if (!falseSwipe && !endured && !focusBanded && !focusSashed && !sturdied && !haloed) goto END;
//   gBattleMoveDamage = gBattleMons[gBattlerTarget].hp - 1;
//   if (endured) FOE_ENDURED; else if (focusBanded || focusSashed) FOE_HUNG_ON;
//   else if (sturdied) STURDIED; else if (haloed) STURDIED;
//
// Focus Band's Random() is drawn only when the holder would be KO'd (it sits after the
// `hp > damage` early exit) and only when the hold effect is Focus Band (`&&` short-circuits).
// Focus Band is not consumed (:1677-1679 only sets gLastUsedItem to the held item, and
// BattleScript_HangedOnMsg data/battle_scripts_1.s:10962-10963 removes it only for Focus Sash).
// BATTLER_HAS_ABILITY(b, a) is BattlerHasAbility(b, a, TRUE) (include/battle_util.h:73), so
// Mold Breaker is checked; BATTLER_MAX_HP is hp == maxHP (include/battle.h:749).
// src/abilities.cc:12307-12309 marks ABILITY_SURVIVOR_BIAS .breakable = TRUE (Mold-Breaker-
// ignorable); :12312-12318 gives ABILITY_LUCKY_HALO no breakable flag.
// Lucky Halo records its use with SetSingleUseAbilityCounter(target, ABILITY_LUCKY_HALO, TRUE)
// when its message prints (:1725 multi-hit path, :2069 single-hit path).
import type { SimDataContext } from './dataContext'
import type { BattleState } from './state'
import { battlerHasSimAbility, isUnnerveAbilityOnOpposingSide } from './statBuffs'
import { getSingleUseAbilityCounter, setSingleUseAbilityCounter } from './switchInAbility'

export type HangOnSource = 'endured' | 'focusBand' | 'focusSash' | 'sturdy' | 'halo' | 'falseSwipe' | null

export interface HangOnResult {
  source: HangOnSource
  consumeFocusSash: boolean
}

export interface HangOnOptions {
  holdEffect?: string | null
  isNotVeryEffective?: boolean
  isFalseSwipe?: boolean
}

export function resolveHangOn(
  state: BattleState,
  targetId: number,
  attackerId: number,
  attackerHasMoldBreaker: boolean,
  dataContext: SimDataContext,
  options: HangOnOptions = {},
): HangOnResult {
  const none: HangOnResult = { source: null, consumeFocusSash: false }
  const target = state.battlers[targetId]
  if (!target || target.mon.hp <= 0) return none

  const holdEffect = options.holdEffect ?? null
  const maxHp = target.mon.hp === target.mon.maxHp
  // GetBattlerHoldEffectParam -- gItems[item].holdEffectParam, items.json's holdEffectStrength.
  const focusBandRoll =
    holdEffect === 'HOLD_EFFECT_FOCUS_BAND'
      ? state.rng.random16() % 100 < (target.mon.itemId ? (dataContext.item(target.mon.itemId)?.holdEffectStrength ?? 0) : 0)
      : false

  let focusBanded = false
  let focusSashed = false
  let sturdyAbility: string | null = null
  if (focusBandRoll) {
    focusBanded = true
  } else if (holdEffect === 'HOLD_EFFECT_FOCUS_SASH' && !isUnnerveAbilityOnOpposingSide(state, targetId, dataContext) && maxHp) {
    focusSashed = true
  } else {
    if (maxHp && battlerHasSimAbility(state, target, 'ABILITY_STURDY', true, attackerId, attackerHasMoldBreaker, dataContext)) {
      sturdyAbility = 'ABILITY_STURDY'
    } else if (maxHp && battlerHasSimAbility(state, target, 'ABILITY_IMMOVABLE_OBJECT', true, attackerId, attackerHasMoldBreaker, dataContext)) {
      sturdyAbility = 'ABILITY_IMMOVABLE_OBJECT'
    } else if (options.isNotVeryEffective && battlerHasSimAbility(state, target, 'ABILITY_SURVIVOR_BIAS', true, attackerId, attackerHasMoldBreaker, dataContext)) {
      sturdyAbility = 'ABILITY_SURVIVOR_BIAS'
    } else if (
      battlerHasSimAbility(state, target, 'ABILITY_LUCKY_HALO', true, attackerId, attackerHasMoldBreaker, dataContext) &&
      !getSingleUseAbilityCounter(state, targetId, 'ABILITY_LUCKY_HALO', dataContext)
    ) {
      sturdyAbility = 'ABILITY_LUCKY_HALO'
    }
  }
  const sturdied = sturdyAbility !== null && sturdyAbility !== 'ABILITY_LUCKY_HALO'
  const haloed = sturdyAbility === 'ABILITY_LUCKY_HALO'

  let source: HangOnSource = null
  if (target.round.endured) source = 'endured'
  else if (focusBanded) source = 'focusBand'
  else if (focusSashed) source = 'focusSash'
  else if (sturdied) source = 'sturdy'
  else if (haloed) source = 'halo'
  else if (options.isFalseSwipe) source = 'falseSwipe'
  if (source === null) return none

  // :1725 / :2069: the counter is written when the Sturdied message prints, i.e. when halo
  // is what the move-result flags report (an endured hit reports FOE_ENDURED instead).
  if (haloed && source === 'halo') {
    setSingleUseAbilityCounter(state, targetId, 'ABILITY_LUCKY_HALO', 1, dataContext)
  }
  return { source, consumeFocusSash: focusSashed && !target.round.endured }
}
