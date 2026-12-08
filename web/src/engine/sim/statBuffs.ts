// Port of ChangeStatBuffs, ChangeStatBuffsImplicit, and Cmd_statbuffchange
// (src/battle_script_commands.c:9709-9955 at the pinned SHA).
//
// Handles stat stage modifications (clamping to 0..12, Contrary, Simple, Subdue,
// drop-block abilities, Mist, Clear Amulet, Mirror Armor, Eject Pack, Defiant/Competitive).

import type { BattleState, BattlerState } from './state'
import {
  DEFAULT_STAT_STAGE,
  MAX_STAT_STAGE,
  MIN_STAT_STAGE,
  NUM_BATTLE_STATS,
  STAT_ACC,
  STAT_ATK,
  STAT_DEF,
  STAT_SPEED,
  STAT_SPATK,
  STAT_SPDEF,
  STAT_STAGE_CHECK_IN_PROGRESS,
  STAT_STAGE_CHECK_NEEDED,
  STAT_STAGE_CHECK_NOT_NEEDED,
  STATUS1_BLEED,
  STATUS1_POISON_ANY,
  STATUS2_FLINCHED,
  STATUS2_SUBSTITUTE,
  STATUS3_EMBARGO,
  STATUS3_GASTRO_ACID,
  WEATHER_RAIN_ANY,
  WEATHER_SANDSTORM_ANY,
  WEATHER_SUN_ANY,
  hasFlag,
  setFlag,
  MOVE_EFFECT_ATK_PLUS_1,
  MOVE_EFFECT_DEF_PLUS_1,
  MOVE_EFFECT_SPD_PLUS_1,
  MOVE_EFFECT_SP_ATK_PLUS_1,
  MOVE_EFFECT_SP_DEF_PLUS_1,
  MOVE_EFFECT_ACC_PLUS_1,
  MOVE_EFFECT_EVS_PLUS_1,
  MOVE_EFFECT_ATK_MINUS_1,
  MOVE_EFFECT_DEF_MINUS_1,
  MOVE_EFFECT_SPD_MINUS_1,
  MOVE_EFFECT_SP_ATK_MINUS_1,
  MOVE_EFFECT_SP_DEF_MINUS_1,
  MOVE_EFFECT_ACC_MINUS_1,
  MOVE_EFFECT_EVS_MINUS_1,
  MOVE_EFFECT_ATK_PLUS_2,
  MOVE_EFFECT_DEF_PLUS_2,
  MOVE_EFFECT_SPD_PLUS_2,
  MOVE_EFFECT_SP_ATK_PLUS_2,
  MOVE_EFFECT_SP_DEF_PLUS_2,
  MOVE_EFFECT_ACC_PLUS_2,
  MOVE_EFFECT_EVS_PLUS_2,
  MOVE_EFFECT_ATK_MINUS_2,
  MOVE_EFFECT_DEF_MINUS_2,
  MOVE_EFFECT_SPD_MINUS_2,
  MOVE_EFFECT_SP_ATK_MINUS_2,
  MOVE_EFFECT_SP_DEF_MINUS_2,
  MOVE_EFFECT_ACC_MINUS_2,
  MOVE_EFFECT_EVS_MINUS_2,
} from './constants'
import { battlerHasAbility } from '../abilities/dispatch'
import { hasFlag as abilitySlotsHaveFlag } from '../abilities/dispatchCalc'
import {
  MOVE_EFFECT_CONFUSION,
  MOVE_EFFECT_PARALYSIS,
  applyAttractEffect,
  applyFearEffect,
  applyPrimaryStatusEffect,
  canInfatuate,
  doesSubstituteBlockMove,
  findAbilitySlot,
} from './statusEffects'
import type { StatusDeps } from './statusEffects'
import { getSlotsInReverse } from './accuracy'
import type { SimDataContext } from './dataContext'
import { MOLD_BREAKABLE_ABILITIES, UNSUPPRESSABLE_ABILITIES } from './ai/aiAbilityHelpers'
import { weatherHasEffect } from './fieldEndTurn'
import type { GroundingContext } from './grounding'
// statBuffs -> {switchInAbility, moveEffects} closes two module cycles. Both edges are function
// declarations called only from inside changeStatBuffs, so the bindings are initialized by the time
// any call runs; the pre-existing moveEffects <-> switchInAbility cycle is the same shape.
import { getSingleUseAbilityCounter } from './switchInAbility'
import { tryScheduleSwitch } from './moveEffects'

const MOLD_BREAKABLE_SET = new Set(MOLD_BREAKABLE_ABILITIES)
const UNSUPPRESSABLE_SET = new Set(UNSUPPRESSABLE_ABILITIES)

// Bit flags for statbuffchange and ChangeStatBuffs
// include/constants/battle_script_commands.h:313-316
export const STAT_BUFF_ALLOW_PTR = 1 << 0
export const STAT_BUFF_NOT_PROTECT_AFFECTED = 1 << 5
export const STAT_BUFF_UPDATE_MOVE_EFFECT = 1 << 6
export const STAT_BUFF_DONT_SET_BUFFERS = 1 << 7

// tools/codegen/src/er/defines/MoveEffectGenerator.kt:20-22
export const MOVE_EFFECT_IGNORE_TYPE_IMMUNITIES = 1 << 13 // 0x2000
export const MOVE_EFFECT_AFFECTS_USER = 1 << 14 // 0x4000
export const MOVE_EFFECT_CERTAIN = 1 << 15 // 0x8000

// include/constants/battle_string_ids.h:1086-1098
export const B_MSG_ATTACKER_STAT_ROSE = 0
export const B_MSG_DEFENDER_STAT_ROSE = 1
export const B_MSG_STAT_WONT_INCREASE = 2

export const B_MSG_ATTACKER_STAT_FELL = 0
export const B_MSG_DEFENDER_STAT_FELL = 1
export const B_MSG_STAT_WONT_DECREASE = 2

/** IsBattlerAlive check, src/battle_util.c:6685-6694. Kept local to avoid circular import. */
function isAlive(state: BattleState, battlerId: number): boolean {
  if (battlerId >= state.battlersCount) return false
  const battler = state.battlers[battlerId]
  if (!battler) return false
  if (battler.mon.hp === 0) return false
  return !(state.absentBattlerFlags & (1 << battlerId))
}

/** Check if any alive battler on `side` holds `abilityId`. */
function isAbilityAliveOnSide(state: BattleState, side: number, abilityId: string): boolean {
  for (let id = 0; id < state.battlersCount; id++) {
    if ((id & 1) !== side) continue
    if (!isAlive(state, id)) continue
    const battler = state.battlers[id]
    if (battler && battlerHasAbility(battler.mon.abilities, abilityId, () => false)) return true
  }
  return false
}

/** BenefitsFromStatBuffs, src/battle_util.c:8988-8993. */
export function benefitsFromStatBuffs(state: BattleState, battlerId: number): boolean {
  const battler = state.battlers[battlerId]
  if (!battler) return true
  if (hasFlag(battler.mon.status1, STATUS1_BLEED)) return false
  // IsBloodStainAffected, src/battle_util.c:9000-9004.
  if (
    !battler.mon.types.includes('GHOST') &&
    !battler.mon.types.includes('ROCK') &&
    battlerHasAbility(battler.mon.abilities, 'ABILITY_BLOOD_STAIN', () => false)
  ) {
    return false
  }
  if (hasFlag(battler.mon.status1, STATUS1_POISON_ANY) && isAbilityAliveOnSide(state, (battlerId & 1) ^ 1, 'ABILITY_HEMOLYSIS')) return false
  return true
}

/** Check if ability is suppressed under Neutralizing Gas / Gastro Acid or Mold Breaker. */
export function isSimAbilitySuppressed(
  state: BattleState,
  battler: BattlerState,
  abilityId: string,
  checkMoldBreaker: boolean,
  attackerId: number,
  attackerHasMoldBreaker: boolean,
  dataContext: SimDataContext,
): boolean {
  if (
    (checkMoldBreaker && battler.id !== attackerId && attackerHasMoldBreaker && MOLD_BREAKABLE_SET.has(abilityId)) ||
    ((state.field.timers.neutralizingGas || hasFlag(battler.statuses3, STATUS3_GASTRO_ACID)) && !UNSUPPRESSABLE_SET.has(abilityId))
  ) {
    const item = battler.mon.itemId ? dataContext.item(battler.mon.itemId) : undefined
    const hasShield = item?.resolvedHoldEffect === 'HOLD_EFFECT_ABILITY_SHIELD' && !hasFlag(battler.statuses3, STATUS3_EMBARGO)
    return !hasShield
  }
  return false
}

/** DoesBattlerHaveAbilityShield's item clause, src/battle_util.c:6539-6545: the
 * holder carries an Ability Shield and is not under Embargo. The C reads the raw
 * hold effect (GetBattlerHoldEffect(..., FALSE)), so Klutz does not matter; only
 * Embargo switches it off. IsSuppressed (:9253-9261) returns
 * `!DoesBattlerHaveAbilityShield(battler)` for both of its branches, so a shielded
 * ability survives Mold Breaker as well as Gastro Acid / Neutralizing Gas. */
export function hasAbilityShieldItem(battler: BattlerState, dataContext: SimDataContext): boolean {
  const item = battler.mon.itemId ? dataContext.item(battler.mon.itemId) : undefined
  return item?.resolvedHoldEffect === 'HOLD_EFFECT_ABILITY_SHIELD' && !hasFlag(battler.statuses3, STATUS3_EMBARGO)
}

/** Sim-side BattlerHasAbility with full suppression check. */
export function battlerHasSimAbility(
  state: BattleState,
  battler: BattlerState,
  abilityId: string,
  checkMoldBreaker: boolean,
  attackerId: number,
  attackerHasMoldBreaker: boolean,
  dataContext: SimDataContext,
): boolean {
  return battlerHasAbility(battler.mon.abilities, abilityId, (id) =>
    isSimAbilitySuppressed(state, battler, id, checkMoldBreaker, attackerId, attackerHasMoldBreaker, dataContext),
  )
}

/**
 * Does this battler have an unsuppressed ability carrying the `magicBounce`
 * bitfield? Cmd_attackcanceler runs `ON_ABILITY(gBattlerTarget, TRUE,
 * gAbilities[ability].magicBounce, ...)` (src/battle_script_commands.c:1168-1172),
 * and ON_ABILITY walks every slot skipping `IsSuppressed(..., checkMoldBreaker=TRUE)`
 * ones (include/battle_util.h:269-275) -- so the flag, not the literal
 * `ABILITY_MAGIC_BOUNCE` id, decides. Conjourer of Deceit is the only other
 * carrier (src/abilities.cc:9362-9367).
 */
export function battlerHasMagicBounce(
  state: BattleState,
  battler: BattlerState,
  attackerId: number,
  attackerHasMoldBreaker: boolean,
  dataContext: SimDataContext,
): boolean {
  const live = (id: string | null): string | null =>
    id && !isSimAbilitySuppressed(state, battler, id, true, attackerId, attackerHasMoldBreaker, dataContext) ? id : null
  return abilitySlotsHaveFlag(
    {
      ability: live(battler.mon.abilities.ability),
      innates: [
        live(battler.mon.abilities.innates[0]),
        live(battler.mon.abilities.innates[1]),
        live(battler.mon.abilities.innates[2]),
      ],
    },
    'magicBounce',
  )
}

/** Check if attacker has Mold Breaker active. */
export function attackerHasMoldBreakerActive(
  attacker: BattlerState,
  deps: { grounding?: { attackerHasMoldBreaker: boolean } },
): boolean {
  if (deps.grounding?.attackerHasMoldBreaker) return true
  return (
    battlerHasAbility(attacker.mon.abilities, 'ABILITY_MOLD_BREAKER', () => false) ||
    battlerHasAbility(attacker.mon.abilities, 'ABILITY_TERAVOLT', () => false) ||
    battlerHasAbility(attacker.mon.abilities, 'ABILITY_TURBOBLAZE', () => false)
  )
}

/**
 * IsBattlerWeatherAffected, src/battle_util.c:8644-8653.
 * Checks weather flag, weatherHasEffect, and HOLD_EFFECT_UTILITY_UMBRELLA for sun/rain.
 * GetBattlerHoldEffect(battler, TRUE) returns HOLD_EFFECT_NONE when IsItemNegated
 * (:6520-6524) -- STATUS3_EMBARGO or ABILITY_KLUTZ -- so a negated item cannot block weather.
 */
export function isBattlerWeatherAffected(
  state: BattleState,
  battlerId: number,
  weatherFlags: number,
  deps: { dataContext: SimDataContext; grounding?: GroundingContext },
): boolean {
  if (
    hasFlag(state.field.weather, weatherFlags) &&
    (deps.grounding ? weatherHasEffect(state, deps.grounding) : true)
  ) {
    if (hasFlag(state.field.weather, WEATHER_SUN_ANY | WEATHER_RAIN_ANY)) {
      const battler = state.battlers[battlerId]
      if (
        battler &&
        !hasFlag(battler.statuses3, STATUS3_EMBARGO) &&
        !battlerHasSimAbility(state, battler, 'ABILITY_KLUTZ', false, battlerId, false, deps.dataContext) &&
        battler.mon.itemId
      ) {
        const item = deps.dataContext.item(battler.mon.itemId)
        if (item?.resolvedHoldEffect === 'HOLD_EFFECT_UTILITY_UMBRELLA') {
          return false
        }
      }
    }
    return true
  }
  return false
}

/** The 11 abilities with hooks.onBlockStatDrops in data/v2.65beta/abilityHooks.json. */
export const STAT_DROP_BLOCK_ABILITIES = [
  'ABILITY_CLEAR_BODY',
  'ABILITY_FULL_METAL_BODY',
  'ABILITY_LIMBER',
  'ABILITY_LUCKY_HALO',
  'ABILITY_HYPER_CUTTER',
  'ABILITY_KEEN_EYE',
  'ABILITY_MINDS_EYE',
  'ABILITY_DESERT_CLOAK',
  'ABILITY_DUNE_VEIL',
  'ABILITY_FLOWER_VEIL',
  'ABILITY_JUNGLES_GUARD',
] as const

/** StatDropBlockType, include/abilities.hh -- the hook's return value, not a
 * boolean: accuracy's check (battle_script_commands.c:1336) only acts on
 * SPECIFIC, while a real stat drop blocks on ANY nonzero value (:9757-9800). */
export type StatDropBlockType = 'NONE' | 'ALL' | 'SPECIFIC'

const STAT_DROP_BLOCK_SET = new Set<string>(STAT_DROP_BLOCK_ABILITIES)

/** Partner-scan abilities whose `onBlockStatDropsFor` is APPLY_ON_ALLY
 * (abilityHooks.json `applyOn`): Desert Cloak, Dune Veil, Flower Veil,
 * Jungle's Guard. Every other stat-drop blocker's default APPLY_ON_SELF can
 * never match a partner (IsApplyOnFlagAppropriate, abilities.cc:190-197). */
const PARTNER_STAT_DROP_BLOCK_ABILITIES = [
  'ABILITY_DESERT_CLOAK',
  'ABILITY_DUNE_VEIL',
  'ABILITY_FLOWER_VEIL',
  'ABILITY_JUNGLES_GUARD',
] as const
const PARTNER_STAT_DROP_BLOCK_SET = new Set<string>(PARTNER_STAT_DROP_BLOCK_ABILITIES)

/**
 * One ability's onBlockStatDrops hook body. `target` is always the battler the
 * drop lands on -- abilities.cc:445-458 passes `*battler` to the hook even when
 * the ability belongs to the PARTNER, so Desert Cloak's sandstorm check and
 * Flower Veil's Grass check are evaluated for the target, not the holder.
 */
function statDropBlockForAbility(
  abilityId: string,
  state: BattleState,
  target: BattlerState,
  statId: number,
  affectsUser: boolean,
  deps: { dataContext: SimDataContext; grounding?: GroundingContext },
): StatDropBlockType {
  switch (abilityId) {
    // Clear Body (:851-855) and Full Metal Body (alias, :860-861): block always.
    case 'ABILITY_CLEAR_BODY':
    case 'ABILITY_FULL_METAL_BODY':
      return 'ALL'
    // Limber (:583-590) and Lucky Halo (:12312-12317): CHECK(selfStatDrop) only.
    case 'ABILITY_LIMBER':
    case 'ABILITY_LUCKY_HALO':
      return affectsUser ? 'ALL' : 'NONE'
    // Keen Eye (:1141-1150) and Mind's Eye (:6770-6774): CHECK_NOT(selfStatDrop), stat == STAT_ACC.
    case 'ABILITY_KEEN_EYE':
    case 'ABILITY_MINDS_EYE':
      return !affectsUser && statId === STAT_ACC ? 'SPECIFIC' : 'NONE'
    // Hyper Cutter (:1156-1163): CHECK_NOT(selfStatDrop), stat == STAT_ATK || STAT_SPATK.
    case 'ABILITY_HYPER_CUTTER':
      return !affectsUser && (statId === STAT_ATK || statId === STAT_SPATK) ? 'SPECIFIC' : 'NONE'
    // Desert Cloak (:5253-5263) / Dune Veil alias: sandstorm must affect the target.
    case 'ABILITY_DESERT_CLOAK':
    case 'ABILITY_DUNE_VEIL':
      return !affectsUser && isBattlerWeatherAffected(state, target.id, WEATHER_SANDSTORM_ANY, deps) ? 'ALL' : 'NONE'
    // Flower Veil (:2308-2316) / Jungle's Guard alias: target must be Grass.
    case 'ABILITY_FLOWER_VEIL':
    case 'ABILITY_JUNGLES_GUARD':
      return !affectsUser && target.mon.types.includes('GRASS') ? 'ALL' : 'NONE'
    default:
      return 'NONE'
  }
}

/**
 * GetStatDropBlock, src/abilities.cc:437-461.
 * Returns the TYPE the first matching onBlockStatDrops hook produces. Both own
 * and partner scans follow ON_ABILITY's reverse slot order (battle_util.h:269-275),
 * since the C's BattlerHasAbility stops at the first nonzero hook result.
 */
function getStatDropBlock(
  state: BattleState,
  battler: BattlerState,
  statId: number,
  affectsUser: boolean,
  attackerId: number,
  attackerHasMoldBreaker: boolean,
  deps: { dataContext: SimDataContext; grounding?: GroundingContext },
  _unmodelled: string[],
): StatDropBlockType {
  for (const abilityId of getSlotsInReverse(battler.mon.abilities)) {
    if (!STAT_DROP_BLOCK_SET.has(abilityId)) continue
    if (isSimAbilitySuppressed(state, battler, abilityId, true, attackerId, attackerHasMoldBreaker, deps.dataContext)) continue
    const type = statDropBlockForAbility(abilityId, state, battler, statId, affectsUser, deps)
    if (type !== 'NONE') return type
  }

  // Partner scan, abilities.cc:447-458: only partners alive, only the
  // APPLY_ON_ALLY hooks, and the hook is still called with the target battler.
  const partnerId = battler.id ^ 2
  if (partnerId < state.battlersCount && isAlive(state, partnerId)) {
    const partner = state.battlers[partnerId]
    if (partner) {
      for (const abilityId of getSlotsInReverse(partner.mon.abilities)) {
        if (!PARTNER_STAT_DROP_BLOCK_SET.has(abilityId)) continue
        if (isSimAbilitySuppressed(state, partner, abilityId, true, attackerId, attackerHasMoldBreaker, deps.dataContext)) continue
        const type = statDropBlockForAbility(abilityId, state, battler, statId, affectsUser, deps)
        if (type !== 'NONE') return type
      }
    }
  }

  return 'NONE'
}

export function hasClearAmulet(battler: BattlerState, dataContext: SimDataContext): boolean {
  if (hasFlag(battler.statuses3, STATUS3_EMBARGO)) return false
  if (!battler.mon.itemId) return false
  return dataContext.item(battler.mon.itemId)?.resolvedHoldEffect === 'HOLD_EFFECT_CLEAR_AMULET'
}

/**
 * IsStatDropBlocked, src/abilities.cc:432-435.
 * Checks whether a stat drop on battler is blocked by its own or partner's abilities.
 */
export function isStatDropBlocked(
  state: BattleState,
  battler: BattlerState,
  statId: number,
  selfStatDrop: boolean,
  deps: { dataContext: SimDataContext; grounding?: GroundingContext },
  unmodelled: string[],
): boolean {
  return getStatDropBlock(state, battler, statId, selfStatDrop, battler.id, false, deps, unmodelled) !== 'NONE'
}

/**
 * GetStatDropBlock's TYPE, for GetTotalAccuracy's
 * `IsStatDropBlocked(battlerAtk, STAT_ACC, FALSE) == STAT_DROP_BLOCK_SPECIFIC`
 * check (battle_script_commands.c:1336-1337). Called with the attacker as the
 * ability holder, so the suppression args are the same defaults
 * IsStatDropBlocked uses.
 */
export function getStatDropBlockType(
  state: BattleState,
  battlerId: number,
  statId: number,
  selfStatDrop: boolean,
  deps: { dataContext: SimDataContext; grounding?: GroundingContext },
  unmodelled: string[],
): StatDropBlockType {
  const battler = state.battlers[battlerId]
  if (!battler) return 'NONE'
  return getStatDropBlock(state, battler, statId, selfStatDrop, battlerId, false, deps, unmodelled)
}

export function hasMirrorArmor(
  state: BattleState,
  battler: BattlerState,
  attackerId: number,
  attackerHasMoldBreaker: boolean,
  dataContext: SimDataContext,
): boolean {
  return (
    battlerHasSimAbility(state, battler, 'ABILITY_MIRROR_ARMOR', true, attackerId, attackerHasMoldBreaker, dataContext) ||
    battlerHasSimAbility(state, battler, 'ABILITY_CRYSTALLINE_ARMOR', true, attackerId, attackerHasMoldBreaker, dataContext)
  )
}

function isMistActive(state: BattleState, battlerId: number): boolean {
  const side = battlerId & 1
  return (state.sides[side]?.timers.mistTimer ?? 0) > 0
}

function attackerInfiltrates(
  state: BattleState,
  attacker: BattlerState,
  attackerId: number,
  dataContext: SimDataContext,
): boolean {
  return battlerHasSimAbility(state, attacker, 'ABILITY_INFILTRATOR', false, attackerId, false, dataContext)
}

/** GetHighestAttackingStatId, src/battle_util.c:8748-8767. */
export function getHighestAttackingStatId(
  state: BattleState,
  battlerId: number,
  statStageRatios: [number, number][],
): number {
  const battler = state.battlers[battlerId]
  if (!battler) return STAT_ATK

  const benefits = benefitsFromStatBuffs(state, battlerId)

  let atkStage = battler.mon.statStages[STAT_ATK] ?? DEFAULT_STAT_STAGE
  if (!benefits) atkStage = Math.min(atkStage, DEFAULT_STAT_STAGE)
  const atkRatio = statStageRatios[atkStage] ?? [1, 1]
  const atkStat = Math.floor((battler.mon.rawStats.atk * atkRatio[0]) / atkRatio[1])

  let spAtkStage = battler.mon.statStages[STAT_SPATK] ?? DEFAULT_STAT_STAGE
  if (!benefits) spAtkStage = Math.min(spAtkStage, DEFAULT_STAT_STAGE)
  const spAtkRatio = statStageRatios[spAtkStage] ?? [1, 1]
  const spAtkStat = Math.floor((battler.mon.rawStats.spatk * spAtkRatio[0]) / spAtkRatio[1])

  // In C: for (i = STAT_ATK; i <= STAT_SPATK; i += STAT_SPATK - STAT_ATK)
  // Ties prefer STAT_ATK because check is strictly greater (`>`).
  if (spAtkStat > atkStat) return STAT_SPATK
  return STAT_ATK
}

/**
 * GetHighestDefendingStatId, src/battle_util.c:8769-8788.
 * Evaluates Defense vs Special Defense with stat stages (if includeStatStages is true).
 * In C: for (i = STAT_DEF; i <= STAT_SPDEF; i += STAT_SPDEF - STAT_DEF)
 * Ties prefer STAT_DEF because check is strictly greater (`>`).
 */
export function getHighestDefendingStatId(
  state: BattleState,
  battlerId: number,
  statStageRatios: [number, number][],
): number {
  const battler = state.battlers[battlerId]
  if (!battler) return STAT_DEF

  const benefits = benefitsFromStatBuffs(state, battlerId)

  let defStage = battler.mon.statStages[STAT_DEF] ?? DEFAULT_STAT_STAGE
  if (!benefits) defStage = Math.min(defStage, DEFAULT_STAT_STAGE)
  const defRatio = statStageRatios[defStage] ?? [1, 1]
  const defStat = Math.floor((battler.mon.rawStats.def * defRatio[0]) / defRatio[1])

  let spDefStage = battler.mon.statStages[STAT_SPDEF] ?? DEFAULT_STAT_STAGE
  if (!benefits) spDefStage = Math.min(spDefStage, DEFAULT_STAT_STAGE)
  const spDefRatio = statStageRatios[spDefStage] ?? [1, 1]
  const spDefStat = Math.floor((battler.mon.rawStats.spdef * spDefRatio[0]) / spDefRatio[1])

  if (spDefStat > defStat) return STAT_SPDEF
  return STAT_DEF
}

/**
 * GetHighestStatId, src/battle_util.c:8746, 8724-8744.
 * Walks in C struct order: STAT_ATK, STAT_DEF, STAT_SPEED, STAT_SPATK, STAT_SPDEF.
 * Ties prefer earlier stat because check is strictly greater (`>`).
 */
export function getHighestStatId(
  state: BattleState,
  battlerId: number,
  statStageRatios: [number, number][],
): number {
  const battler = state.battlers[battlerId]
  if (!battler) return STAT_ATK

  const benefits = benefitsFromStatBuffs(state, battlerId)

  const stats: Array<[number, keyof BattlerState['mon']['rawStats']]> = [
    [STAT_ATK, 'atk'],
    [STAT_DEF, 'def'],
    [STAT_SPEED, 'spe'],
    [STAT_SPATK, 'spatk'],
    [STAT_SPDEF, 'spdef'],
  ]

  let highestId = STAT_ATK
  let highestStat = 0

  for (const [id, key] of stats) {
    let stage = battler.mon.statStages[id] ?? DEFAULT_STAT_STAGE
    if (!benefits) stage = Math.min(stage, DEFAULT_STAT_STAGE)
    const ratio = statStageRatios[stage] ?? [1, 1]
    const val = Math.floor((battler.mon.rawStats[key] * ratio[0]) / ratio[1])

    if (val > highestStat) {
      highestStat = val
      highestId = id
    }
  }

  return highestId
}

/**
 * GetHighestStatIdExcept with includeStatStages = FALSE, src/battle_util.c:8724-8744. The only caller,
 * MOVE_EFFECT_HIGHEST_STAT_EXCEPT_SPEED_PLUS_1 (battle_script_commands.c:3013), passes FALSE.
 */
export function getHighestStatIdExcept(battler: BattlerState, excludeStat: number): number {
  const stats: Array<[number, keyof BattlerState['mon']['rawStats']]> = [
    [STAT_ATK, 'atk'],
    [STAT_DEF, 'def'],
    [STAT_SPEED, 'spe'],
    [STAT_SPATK, 'spatk'],
    [STAT_SPDEF, 'spdef'],
  ]

  let highestId = STAT_ATK
  let highestStat = 0

  for (const [id, key] of stats) {
    if (id === excludeStat) continue
    const val = battler.mon.rawStats[key]
    if (val > highestStat) {
      highestStat = val
      highestId = id
    }
  }

  return highestId
}

// src/battle_script_commands.h:50-52
export const RESET_ALL_STATS = 0
export const RESET_STAT_BUFFS = 1
export const RESET_STAT_DROPS = -1

/**
 * TryResetBattlerStatChanges, src/battle_script_commands.c:9957-9986.
 */
export function tryResetBattlerStatChanges(
  state: BattleState,
  battlerId: number,
  comparison: number,
): boolean {
  const battler = state.battlers[battlerId]
  if (!battler) return false

  battler.volatiles.stockpileDef = 0
  battler.volatiles.stockpileSpDef = 0

  let ret = false
  for (let j = 0; j < NUM_BATTLE_STATS; j++) {
    const current = battler.mon.statStages[j] ?? DEFAULT_STAT_STAGE
    if (comparison === RESET_ALL_STATS && current === DEFAULT_STAT_STAGE) continue
    if (comparison === RESET_STAT_BUFFS && current <= DEFAULT_STAT_STAGE) continue
    if (comparison === RESET_STAT_DROPS && current >= DEFAULT_STAT_STAGE) continue

    ret = true
    battler.mon.statStages[j] = DEFAULT_STAT_STAGE
  }

  if (
    (comparison === RESET_ALL_STATS || comparison === RESET_STAT_BUFFS) &&
    battler.volatiles.critBoost
  ) {
    ret = true
    battler.volatiles.critBoost = 0
  }

  return ret
}

/**
 * JumpIfMoveAffectedByProtect(0), src/battle_script_commands.c:1240-1249 and battle_util.c:6571-6645.
 */
function jumpIfMoveAffectedByProtect(state: BattleState, targetId: number, unmodelled: string[]): boolean {
  const target = state.battlers[targetId]
  if (!target) return false
  const pm = target.round.protectMove
  // IsBattlerProtected(gBattlerTarget, MOVE_NONE): MOVE_NONE is PHYSICAL and carries ignoresProtect,
  // so evadesProtect is TRUE and the main protectMove switch never runs; Ice Burn / Freeze Shock give
  // PROTECT_TOUCH_BUT_DAMAGED (no PROTECT_BLOCK bit). Only Detect / Merculight can block, through
  // GetTotalAccuracy(attacker, target, MOVE_NONE) < 101, which this sim does not evaluate for MOVE_NONE.
  if (pm === 'MOVE_DETECT' || pm === 'MOVE_MERCULIGHT') {
    unmodelled.push('ChangeStatBuffs :9789 JumpIfMoveAffectedByProtect(0) against Detect/Merculight needs GetTotalAccuracy(.., MOVE_NONE) (battle_util.c:6579-6585); treated as not blocked')
  }
  return false
}

export interface ChangeStatBuffsResult {
  delta: number
  multistringChooser: number
  missed?: boolean
  /** ChangeStatBuffs's Mirror-Armor branch (battle_script_commands.c:9811-9826)
   * returns 0 without touching the holder's stage, then
   * BattleScript_MirrorArmorReflect (data/battle_scripts_1.s:3689-3706) recurses
   * with MOVE_EFFECT_AFFECTS_USER so the ATTACKER eats the same statValue. The
   * recursed drop is reported here; `delta` stays 0 for the holder, exactly as
   * ChangeStatBuffs returns 0. `delta` is the recursed call's own signed change
   * (post-Contrary/Simple/clamping), so a Contrary attacker rises instead. */
  reflected?: { battlerId: number; delta: number }
}

/**
 * Port of ChangeStatBuffs, src/battle_script_commands.c:9713-9946.
 */
export function changeStatBuffs(
  state: BattleState,
  battlerId: number,
  attackerId: number,
  targetId: number,
  initialStatValue: number,
  statId: number,
  flags: number,
  hasBsPtr: boolean,
  deps: { dataContext: SimDataContext; grounding?: GroundingContext },
  unmodelled: string[],
  currentMoveId?: string,
): ChangeStatBuffsResult {
  const battler = state.battlers[battlerId]
  if (!battler) return { delta: 0, multistringChooser: B_MSG_STAT_WONT_INCREASE, missed: false }

  const certain = (flags & MOVE_EFFECT_CERTAIN) !== 0
  const affectsUser = (flags & MOVE_EFFECT_AFFECTS_USER) !== 0
  const notProtectAffected = (flags & STAT_BUFF_NOT_PROTECT_AFFECTED) !== 0
  const dontSetBuffers = (flags & STAT_BUFF_DONT_SET_BUFFERS) !== 0
  // :9784 -- updateMoveEffect is captured BEFORE STAT_BUFF_UPDATE_MOVE_EFFECT is
  // stripped, and survives `if (dontSetBuffers) flags = 0` because it is a local.
  const updateMoveEffect = (flags & STAT_BUFF_UPDATE_MOVE_EFFECT) !== 0
  let statValue = initialStatValue
  let activeFlags = flags
  if (!hasBsPtr) activeFlags &= ~STAT_BUFF_ALLOW_PTR

  // :9736 -- gTurnStructs[battler].changedStatsBattlerId = gBattlerAttacker
  battler.turn.changedStatsBattlerId = attackerId

  const attacker = state.battlers[attackerId]
  const attackerHasMoldBreaker = attacker ? attackerHasMoldBreakerActive(attacker, deps) : false

  // :9749 -- BATTLER_HAS_ABILITY(battler, ABILITY_CONTRARY)
  if (battlerHasSimAbility(state, battler, 'ABILITY_CONTRARY', true, attackerId, attackerHasMoldBreaker, deps.dataContext)) {
    statValue *= -1
  }

  // :9756
  if (dontSetBuffers) activeFlags = 0

  // :9758 -- BattlerHasAbility(battler, ABILITY_SIMPLE, FALSE)
  if (battlerHasSimAbility(state, battler, 'ABILITY_SIMPLE', false, attackerId, attackerHasMoldBreaker, deps.dataContext)) {
    statValue *= 2
  }

  // :9760 -- if (!affectsUser && BattlerHasAbility(gBattlerAttacker, ABILITY_SUBDUE, FALSE) && statValue <= -1)
  if (!affectsUser && attacker && battlerHasSimAbility(state, attacker, 'ABILITY_SUBDUE', false, attackerId, attackerHasMoldBreaker, deps.dataContext) && statValue <= -1) {
    statValue *= 2
  }

  let multistringChooser = 0

  // :9765-9784 -- the C's `flags` local after the AFFECTS_USER / CERTAIN /
  // NOT_PROTECT_AFFECTED / UPDATE_MOVE_EFFECT strips (and after
  // `if (dontSetBuffers) flags = 0`). Only the decrease branch's
  // `flags == STAT_BUFF_ALLOW_PTR` comparisons read it.
  const reflectedFlags =
    activeFlags & ~(MOVE_EFFECT_AFFECTS_USER | MOVE_EFFECT_CERTAIN | STAT_BUFF_NOT_PROTECT_AFFECTED | STAT_BUFF_UPDATE_MOVE_EFFECT)

  // :9762 -- stat decrease
  if (statValue <= -1) {
    const dropBlocked = getStatDropBlock(state, battler, statId, affectsUser, attackerId, attackerHasMoldBreaker, deps, unmodelled)
    const mistActive = isMistActive(state, battlerId)
    const infiltrates = attacker ? attackerInfiltrates(state, attacker, attackerId, deps.dataContext) : false

    if (mistActive && !certain && currentMoveId !== 'MOVE_CURSE' && !(!affectsUser && infiltrates)) {
      return { delta: 0, multistringChooser: B_MSG_STAT_WONT_DECREASE, missed: false }
    } else if (currentMoveId !== 'MOVE_CURSE' && !notProtectAffected && jumpIfMoveAffectedByProtect(state, targetId, unmodelled)) {
      // :9787-9791 -- JumpIfMoveAffectedByProtect(0) sets MOVE_RESULT_MISSED and returns 0
      return { delta: 0, multistringChooser: B_MSG_STAT_WONT_DECREASE, missed: true }
    } else if (dropBlocked !== 'NONE') {
      // :9757-9800 -- `statBlockAbility` is set by ANY nonzero GetStatDropBlock
      // result, so ALL and SPECIFIC both block here (unlike accuracy's
      // SPECIFIC-only check at :1336).
      return { delta: 0, multistringChooser: B_MSG_STAT_WONT_DECREASE, missed: false }
    } else if (hasMirrorArmor(state, battler, attackerId, attackerHasMoldBreaker, deps.dataContext) && !affectsUser && attackerId !== targetId && battlerId === targetId) {
      // :9811-9826 -- Mirror Armor reflection, in TWO call shapes. By this
      // point the C has stripped AFFECTS_USER / CERTAIN / NOT_PROTECT_AFFECTED /
      // UPDATE_MOVE_EFFECT from its `flags` local (:9765-9784), so
      // `flags == STAT_BUFF_ALLOW_PTR` really means "ALLOW_PTR is the only bit
      // left" -- reflectedFlags reproduces that stripped value.
      const pointerShape = reflectedFlags === STAT_BUFF_ALLOW_PTR
      if (pointerShape || (updateMoveEffect && !battler.turn.statLowered)) {
        // Unlike the Mist / stat-block / Clear Amulet branches above it, this
        // branch never writes statLowered (:9811-9826 sets no such flag), so
        // nothing here does either: the pointer shape reflects unconditionally,
        // and the updateMoveEffect shape skips only when one of those OTHER
        // branches already set the flag this turn.
        // BattleScript_MirrorArmorReflect:3689-3692 -- `jumpifsubstituteblocks`
        // runs before the reflection, so a Substitute absorbs it entirely (no
        // stat loss for the holder OR the attacker).
        const statusDeps: StatusDeps = {
          dataContext: deps.dataContext,
          grounding: deps.grounding ?? {
            holdEffectOf: () => null,
            monotypeChampType: null,
            isCluelessOnField: false,
            attackerHasMoldBreaker: false,
          },
        }
        if (doesSubstituteBlockMove(state, attackerId, targetId, currentMoveId, statusDeps, unmodelled)) {
          return { delta: 0, multistringChooser: B_MSG_STAT_WONT_DECREASE, missed: false }
        }
        // :3694 -- `statbuffchange MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_NOT_PROTECT_AFFECTED |
        // STAT_BUFF_ALLOW_PTR`. AFFECTS_USER makes battler gBattlerAttacker, so
        // the attacker's own Contrary/Simple/stat-block path runs; the
        // affectsUser it implies also keeps Mist, the protect jump, Clear Amulet
        // and Mirror Armor itself out of the recursed call. `statValue` is the
        // value SET_STATCHANGER_WITH_SIGN stored (:9815/:9824), i.e. after the
        // holder's Contrary/Simple/Subdue changes.
        const reflected = changeStatBuffsImplicit(
          state,
          attackerId,
          targetId,
          statValue,
          statId,
          MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_NOT_PROTECT_AFFECTED | STAT_BUFF_ALLOW_PTR,
          true,
          deps,
          unmodelled,
          currentMoveId,
        )
        return {
          delta: 0,
          multistringChooser: reflected.multistringChooser,
          missed: false,
          reflected: { battlerId: attackerId, delta: reflected.delta },
        }
      }
      // Neither shape fired (no ALLOW_PTR pointer, and the updateMoveEffect
      // shape is suppressed because an earlier blocker set statLowered this
      // turn): the drop is swallowed with no reflection.
      return { delta: 0, multistringChooser: B_MSG_STAT_WONT_DECREASE, missed: false }
    } else if (!certain && !affectsUser && hasClearAmulet(battler, deps.dataContext)) {
      return { delta: 0, multistringChooser: B_MSG_STAT_WONT_DECREASE, missed: false }
    } else {
      const currentStage = battler.mon.statStages[statId] ?? DEFAULT_STAT_STAGE
      statValue = Math.max(statValue, -currentStage)

      if (!dontSetBuffers) {
        if (currentStage === MIN_STAT_STAGE) {
          multistringChooser = B_MSG_STAT_WONT_DECREASE
        } else {
          battler.round.statFell = true
          multistringChooser = !affectsUser ? B_MSG_DEFENDER_STAT_FELL : B_MSG_ATTACKER_STAT_FELL

          if (!battler.round.disableEjectPack) {
            const hasEjectPackAbility = battlerHasSimAbility(state, battler, 'ABILITY_EJECT_PACK_ABILITY', false, attackerId, false, deps.dataContext)
            // :9877-9884 -- the ability branch is an `if`, the item branch its `else if`, so an
            // Eject Pack holder whose ability fired never reaches the item test. TryScheduleSwitch
            // only records the entry; drainQueuedSwitches re-checks BattlerHasAbility, CanBattlerSwitch
            // and picks the replacement. `.setSingleUseCounter = TRUE` in the C is never read (nothing
            // grep-matches the field outside its declaration), so no counter is set here.
            if (hasEjectPackAbility && !getSingleUseAbilityCounter(state, battlerId, 'ABILITY_EJECT_PACK_ABILITY', deps.dataContext)) {
              tryScheduleSwitch(state, {
                ability: 'ABILITY_EJECT_PACK_ABILITY',
                setAbilityState: false,
                switchingBattler: battlerId,
                sourceBattler: battlerId,
                script: 'EMERGENCY_EXIT',
              })
            } else {
              const holderItemId = battler.mon.itemId
              const item = holderItemId ? deps.dataContext.item(holderItemId) : undefined
              // GetBattlerHoldEffect(battler, TRUE) returns HOLD_EFFECT_NONE when IsItemNegated
              // (battle_util.c:6526-6527; IsItemNegated at :6520-6524 = STATUS3_EMBARGO or ABILITY_KLUTZ).
              const itemNegated =
                hasFlag(battler.statuses3, STATUS3_EMBARGO) ||
                battlerHasSimAbility(state, battler, 'ABILITY_KLUTZ', false, battlerId, false, deps.dataContext)
              const hasEjectPackItem =
                item?.resolvedHoldEffect === 'HOLD_EFFECT_EJECT_PACK' &&
                !itemNegated &&
                !isUnnerveAbilityOnOpposingSide(state, battlerId, deps.dataContext)
              if (hasEjectPackItem) {
                // :9885-9892 -- SWITCH_ITEM / BattleScript_EjectButtonActivates. The drain re-checks the
                // item, IsItemNegated and Unnerve (battle_util.c:795-799), then CanBattlerSwitch (:812)
                // before the script's own removeitem runs; Eject Pack's item is consumed there, not here.
                tryScheduleSwitch(state, {
                  ability: '',
                  cause: 'ITEM',
                  item: holderItemId!,
                  setAbilityState: false,
                  switchingBattler: battlerId,
                  sourceBattler: battlerId,
                  script: 'EJECT_BUTTON',
                })
              }
            }
          }
        }
      }
    }
  } else {
    // :9898 -- stat increase
    const currentStage = battler.mon.statStages[statId] ?? DEFAULT_STAT_STAGE
    statValue = Math.min(statValue, MAX_STAT_STAGE - currentStage)

    if (!dontSetBuffers) {
      if (currentStage === MAX_STAT_STAGE) {
        multistringChooser = B_MSG_STAT_WONT_INCREASE
      } else {
        multistringChooser = targetId === battlerId ? B_MSG_DEFENDER_STAT_ROSE : B_MSG_ATTACKER_STAT_ROSE
        battler.round.statRaised = true
      }
    }
  }

  // :9933-9935
  const currentStage = battler.mon.statStages[statId] ?? DEFAULT_STAT_STAGE
  let newStage = currentStage + statValue
  if (newStage < MIN_STAT_STAGE) newStage = MIN_STAT_STAGE
  if (newStage > MAX_STAT_STAGE) newStage = MAX_STAT_STAGE
  battler.mon.statStages[statId] = newStage

  // src/battle_script_commands.c:9937-9940 -- record stat changes for reactive triggers
  if (
    statValue !== 0 &&
    (state.statStageCheckState ?? STAT_STAGE_CHECK_NOT_NEEDED) !== STAT_STAGE_CHECK_IN_PROGRESS &&
    statId < NUM_BATTLE_STATS
  ) {
    state.statStageCheckState = STAT_STAGE_CHECK_NEEDED
    if (!state.statChangesToCheck) {
      state.statChangesToCheck = Array.from({ length: state.battlersCount }, () =>
        new Array<number>(NUM_BATTLE_STATS - 1).fill(0),
      )
    }
    if (!state.statChangesToCheck[battlerId]) {
      state.statChangesToCheck[battlerId] = new Array<number>(NUM_BATTLE_STATS - 1).fill(0)
    }
    state.statChangesToCheck[battlerId][statId - 1] =
      (state.statChangesToCheck[battlerId][statId - 1] ?? 0) + statValue
  }

  // :9942 -- if (WONT_INCREASE && flags & STAT_BUFF_ALLOW_PTR) gMoveResultFlags |= MOVE_RESULT_MISSED;
  let missed = false
  if (multistringChooser === B_MSG_STAT_WONT_INCREASE && (activeFlags & STAT_BUFF_ALLOW_PTR)) {
    missed = true
  }

  // :9944
  if (multistringChooser === B_MSG_STAT_WONT_INCREASE && !(activeFlags & STAT_BUFF_ALLOW_PTR)) {
    return { delta: 0, multistringChooser, missed }
  }

  return { delta: statValue, multistringChooser, missed }
}

/**
 * Port of ChangeStatBuffsImplicit, src/battle_script_commands.c:9709-9711.
 */
export function changeStatBuffsImplicit(
  state: BattleState,
  attackerId: number,
  targetId: number,
  statValue: number,
  statId: number,
  flags: number,
  hasBsPtr: boolean,
  deps: { dataContext: SimDataContext; grounding?: GroundingContext },
  unmodelled: string[],
  currentMoveId?: string,
): ChangeStatBuffsResult {
  const battlerId = (flags & MOVE_EFFECT_AFFECTS_USER) ? attackerId : targetId
  return changeStatBuffs(
    state,
    battlerId,
    attackerId,
    targetId,
    statValue,
    statId,
    flags,
    hasBsPtr,
    deps,
    unmodelled,
    currentMoveId,
  )
}

/**
 * Port of ReverseStatChangeMoveEffect, src/battle_script_commands.c:9641-9705.
 * Reverses a stat change move effect (+1 <-> -1, +2 <-> -2) under Contrary.
 */
export function reverseStatChangeMoveEffect(moveEffect: number): number {
  switch (moveEffect) {
    // +1 -> -1
    case MOVE_EFFECT_ATK_PLUS_1: return MOVE_EFFECT_ATK_MINUS_1
    case MOVE_EFFECT_DEF_PLUS_1: return MOVE_EFFECT_DEF_MINUS_1
    case MOVE_EFFECT_SPD_PLUS_1: return MOVE_EFFECT_SPD_MINUS_1
    case MOVE_EFFECT_SP_ATK_PLUS_1: return MOVE_EFFECT_SP_ATK_MINUS_1
    case MOVE_EFFECT_SP_DEF_PLUS_1: return MOVE_EFFECT_SP_DEF_MINUS_1
    case MOVE_EFFECT_ACC_PLUS_1: return MOVE_EFFECT_ACC_MINUS_1
    case MOVE_EFFECT_EVS_PLUS_1: return MOVE_EFFECT_EVS_MINUS_1

    // -1 -> +1
    case MOVE_EFFECT_ATK_MINUS_1: return MOVE_EFFECT_ATK_PLUS_1
    case MOVE_EFFECT_DEF_MINUS_1: return MOVE_EFFECT_DEF_PLUS_1
    case MOVE_EFFECT_SPD_MINUS_1: return MOVE_EFFECT_SPD_PLUS_1
    case MOVE_EFFECT_SP_ATK_MINUS_1: return MOVE_EFFECT_SP_ATK_PLUS_1
    case MOVE_EFFECT_SP_DEF_MINUS_1: return MOVE_EFFECT_SP_DEF_PLUS_1
    case MOVE_EFFECT_ACC_MINUS_1: return MOVE_EFFECT_ACC_PLUS_1
    case MOVE_EFFECT_EVS_MINUS_1: return MOVE_EFFECT_EVS_PLUS_1

    // +2 -> -2
    case MOVE_EFFECT_ATK_PLUS_2: return MOVE_EFFECT_ATK_MINUS_2
    case MOVE_EFFECT_DEF_PLUS_2: return MOVE_EFFECT_DEF_MINUS_2
    case MOVE_EFFECT_SPD_PLUS_2: return MOVE_EFFECT_SPD_MINUS_2
    case MOVE_EFFECT_SP_ATK_PLUS_2: return MOVE_EFFECT_SP_ATK_MINUS_2
    case MOVE_EFFECT_SP_DEF_PLUS_2: return MOVE_EFFECT_SP_DEF_MINUS_2
    case MOVE_EFFECT_ACC_PLUS_2: return MOVE_EFFECT_ACC_MINUS_2
    case MOVE_EFFECT_EVS_PLUS_2: return MOVE_EFFECT_EVS_MINUS_2

    // -2 -> +2
    case MOVE_EFFECT_ATK_MINUS_2: return MOVE_EFFECT_ATK_PLUS_2
    case MOVE_EFFECT_DEF_MINUS_2: return MOVE_EFFECT_DEF_PLUS_2
    case MOVE_EFFECT_SPD_MINUS_2: return MOVE_EFFECT_SPD_PLUS_2
    case MOVE_EFFECT_SP_ATK_MINUS_2: return MOVE_EFFECT_SP_ATK_PLUS_2
    case MOVE_EFFECT_SP_DEF_MINUS_2: return MOVE_EFFECT_SP_DEF_PLUS_2
    case MOVE_EFFECT_ACC_MINUS_2: return MOVE_EFFECT_ACC_PLUS_2
    case MOVE_EFFECT_EVS_MINUS_2: return MOVE_EFFECT_EVS_PLUS_2

    default: return moveEffect
  }
}

/**
 * CanRaiseStat, src/battle_util.c:9364 -> CompareStat (:8545-8561), which flips under Contrary.
 */
export function canRaiseStat(
  state: BattleState,
  battlerId: number,
  statId: number,
  dataContext: SimDataContext,
): boolean {
  const battler = state.battlers[battlerId]
  if (!battler) return false
  const stage = battler.mon.statStages[statId] ?? DEFAULT_STAT_STAGE
  const contrary = battlerHasSimAbility(state, battler, 'ABILITY_CONTRARY', true, battlerId, false, dataContext)
  return contrary ? stage > MIN_STAT_STAGE : stage < MAX_STAT_STAGE
}

/**
 * CanLowerStat, src/battle_util.c:9363 -> CompareStat (:8545-8561), which flips under Contrary.
 */
export function canLowerStat(
  state: BattleState,
  battlerId: number,
  statId: number,
  dataContext: SimDataContext,
): boolean {
  const battler = state.battlers[battlerId]
  if (!battler) return false
  const stage = battler.mon.statStages[statId] ?? DEFAULT_STAT_STAGE
  const contrary = battlerHasSimAbility(state, battler, 'ABILITY_CONTRARY', true, battlerId, false, dataContext)
  return contrary ? stage < MAX_STAT_STAGE : stage > MIN_STAT_STAGE
}

/** StatLowerableOrMirrorArmor, src/battle_util.c:8538-8542 (HasMirrorArmor :9335-9338). */
export function canLowerStatOrMirrorArmor(
  state: BattleState,
  battlerId: number,
  statId: number,
  dataContext: SimDataContext,
): boolean {
  const battler = state.battlers[battlerId]
  if (!battler) return false
  return canLowerStat(state, battlerId, statId, dataContext) || hasMirrorArmor(state, battler, battlerId, false, dataContext)
}

const UNNERVE_ABILITIES = [
  'ABILITY_UNNERVE',
  'ABILITY_AS_ONE_ICE_RIDER',
  'ABILITY_AS_ONE_SHADOW_RIDER',
  'ABILITY_CROWNED_KING',
] as const

/**
 * IsUnnerveAbilityOnOpposingSide, src/battle_util.c:8387-8397. Both branches scan
 * BATTLE_OPPOSITE(battlerId) for the `unnerve` flag (the four abilities above); the
 * second only changes which battler must be alive. The opposite's partner is never scanned.
 */
export function isUnnerveAbilityOnOpposingSide(
  state: BattleState,
  battlerId: number,
  dataContext: SimDataContext,
): boolean {
  const opposite = battlerId ^ 1
  const partner = opposite ^ 2
  const gate = isAlive(state, opposite) || (partner < state.battlersCount && isAlive(state, partner))
  const opp = state.battlers[opposite]
  if (!gate || !opp) return false
  return UNNERVE_ABILITIES.some((ability) => battlerHasSimAbility(state, opp, ability, false, battlerId, false, dataContext))
}

function getAbilitySlotsReverse(slots: BattlerState['mon']['abilities']): { abilityId: string; slotIndex: number }[] {
  const result: { abilityId: string; slotIndex: number }[] = []
  if (slots.innates[2]) result.push({ abilityId: slots.innates[2], slotIndex: 3 })
  if (slots.innates[1]) result.push({ abilityId: slots.innates[1], slotIndex: 2 })
  if (slots.innates[0]) result.push({ abilityId: slots.innates[0], slotIndex: 1 })
  if (slots.ability) result.push({ abilityId: slots.ability, slotIndex: 0 })
  return result
}

type AbilityOnStatLoweredHandler = (
  state: BattleState,
  battlerId: number,
  deps: { dataContext: SimDataContext; grounding?: GroundingContext },
  unmodelled: string[],
  statChanges?: { battlerId: number; stat: number; change: number }[],
) => boolean

interface OnStatLoweredEntry {
  applyOn: 'APPLY_ON_SELF' | 'APPLY_ON_ALLY'
  handler: AbilityOnStatLoweredHandler
}

function raiseStatByHook(
  state: BattleState,
  battlerId: number,
  statId: number,
  stages: number,
  deps: { dataContext: SimDataContext; grounding?: GroundingContext },
  unmodelled: string[],
  statChanges?: { battlerId: number; stat: number; change: number }[],
): boolean {
  if (!canRaiseStat(state, battlerId, statId, deps.dataContext)) {
    return false
  }
  const res = changeStatBuffs(
    state,
    battlerId,
    battlerId,
    battlerId,
    stages,
    statId,
    // BattleScript_StackBattlerStatUp (data/battle_scripts_1.s:9028-9037)
    MOVE_EFFECT_AFFECTS_USER,
    true,
    deps,
    unmodelled,
  )
  if (res.delta !== 0 && statChanges) {
    statChanges.push({ battlerId, stat: statId, change: res.delta })
  }
  return true
}

export const ON_STAT_LOWERED_HOOKS: Record<string, OnStatLoweredEntry> = {
  // src/abilities.cc:11764-11769
  ABILITY_DEFIANT: {
    applyOn: 'APPLY_ON_SELF',
    handler: (state, battlerId, deps, unmodelled, statChanges) => {
      return raiseStatByHook(state, battlerId, STAT_ATK, 2, deps, unmodelled, statChanges)
    },
  },
  // src/abilities.cc:11774-11779
  ABILITY_COMPETITIVE: {
    applyOn: 'APPLY_ON_SELF',
    handler: (state, battlerId, deps, unmodelled, statChanges) => {
      return raiseStatByHook(state, battlerId, STAT_SPATK, 2, deps, unmodelled, statChanges)
    },
  },
  // src/abilities.cc:11784 (alias ABILITY_DEFIANT)
  ABILITY_CONTEMPT: {
    applyOn: 'APPLY_ON_SELF',
    handler: (state, battlerId, deps, unmodelled, statChanges) => {
      return raiseStatByHook(state, battlerId, STAT_ATK, 2, deps, unmodelled, statChanges)
    },
  },
  // src/abilities.cc:11790-11795
  ABILITY_RUN_AWAY: {
    applyOn: 'APPLY_ON_SELF',
    handler: (state, battlerId, deps, unmodelled, statChanges) => {
      return raiseStatByHook(state, battlerId, STAT_SPEED, 2, deps, unmodelled, statChanges)
    },
  },
  // src/abilities.cc:11800-11815
  ABILITY_KINGS_WRATH: {
    applyOn: 'APPLY_ON_ALLY',
    handler: (state, battlerId, deps, unmodelled, statChanges) => {
      let any = false
      if (raiseStatByHook(state, battlerId, STAT_DEF, 1, deps, unmodelled, statChanges)) any = true
      if (raiseStatByHook(state, battlerId, STAT_ATK, 1, deps, unmodelled, statChanges)) any = true
      return any
    },
  },
  // src/abilities.cc:11819-11834
  ABILITY_QUEENS_MOURNING: {
    applyOn: 'APPLY_ON_ALLY',
    handler: (state, battlerId, deps, unmodelled, statChanges) => {
      let any = false
      if (raiseStatByHook(state, battlerId, STAT_SPDEF, 1, deps, unmodelled, statChanges)) any = true
      if (raiseStatByHook(state, battlerId, STAT_SPATK, 1, deps, unmodelled, statChanges)) any = true
      return any
    },
  },
  // src/abilities.cc:11838-11863
  ABILITY_EMPERORS_WRATH: {
    applyOn: 'APPLY_ON_ALLY',
    handler: (state, battlerId, deps, unmodelled, statChanges) => {
      let any = false
      if (raiseStatByHook(state, battlerId, STAT_SPDEF, 1, deps, unmodelled, statChanges)) any = true
      if (raiseStatByHook(state, battlerId, STAT_DEF, 1, deps, unmodelled, statChanges)) any = true
      if (raiseStatByHook(state, battlerId, STAT_SPATK, 1, deps, unmodelled, statChanges)) any = true
      if (raiseStatByHook(state, battlerId, STAT_ATK, 1, deps, unmodelled, statChanges)) any = true
      return any
    },
  },
  // src/abilities.cc:11868-11870 (alias ABILITY_DEFIANT, with onStatLoweredFor = APPLY_ON_ALLY)
  ABILITY_LUCHA_LIBRE: {
    applyOn: 'APPLY_ON_ALLY',
    handler: (state, battlerId, deps, unmodelled, statChanges) => {
      return raiseStatByHook(state, battlerId, STAT_ATK, 2, deps, unmodelled, statChanges)
    },
  },
  // src/abilities.cc:11877-11878 (alias ABILITY_KINGS_WRATH, onStatLoweredFor = APPLY_ON_ALLY)
  ABILITY_FIRE_RULER: {
    applyOn: 'APPLY_ON_ALLY',
    handler: (state, battlerId, deps, unmodelled, statChanges) => {
      let any = false
      if (raiseStatByHook(state, battlerId, STAT_DEF, 1, deps, unmodelled, statChanges)) any = true
      if (raiseStatByHook(state, battlerId, STAT_ATK, 1, deps, unmodelled, statChanges)) any = true
      return any
    },
  },
  // src/abilities.cc:11884-11899
  ABILITY_NARCISSIST: {
    applyOn: 'APPLY_ON_ALLY',
    handler: (state, battlerId, deps, unmodelled, statChanges) => {
      let any = false
      if (raiseStatByHook(state, battlerId, STAT_SPATK, 2, deps, unmodelled, statChanges)) any = true
      if (raiseStatByHook(state, battlerId, STAT_ATK, 2, deps, unmodelled, statChanges)) any = true
      return any
    },
  },
  // src/abilities.cc:12554 (alias ABILITY_COMPETITIVE)
  ABILITY_DUALITY: {
    applyOn: 'APPLY_ON_SELF',
    handler: (state, battlerId, deps, unmodelled, statChanges) => {
      return raiseStatByHook(state, battlerId, STAT_SPATK, 2, deps, unmodelled, statChanges)
    },
  },
}

/**
 * Dispatcher for onStatLowered reactions (Defiant / Competitive family).
 * Port of battle_util.c:1222-1255 (PrepareStringBattle on STRINGID_DEFENDERSSTATFELL):
 * When a defender's stat is lowered by a cross-side battler, executes onStatLowered
 * for gBattlerTarget (if alive) and then for its partner (if alive), each gated by
 * IsApplyOnFlagAppropriate(gBattlerTarget, <battler>, onStatLoweredFor).
 */
export function dispatchOnStatLowered(
  state: BattleState,
  targetId: number,
  attackerId: number,
  deps: { dataContext: SimDataContext; grounding?: GroundingContext },
  unmodelled: string[],
  statChanges?: { battlerId: number; stat: number; change: number }[],
): boolean {
  if (targetId >= state.battlersCount || attackerId >= state.battlersCount) {
    return false
  }

  // Cross-side check: GetBattlerSide(changedStatsBattlerId) != GetBattlerSide(gBattlerTarget)
  if ((targetId & 1) === (attackerId & 1)) {
    return false
  }

  let anyTriggered = false

  // In C order: gBattlerTarget, then BATTLE_PARTNER(gBattlerTarget)
  const targets: { battlerId: number; isTarget: boolean }[] = []
  if (isAlive(state, targetId)) {
    targets.push({ battlerId: targetId, isTarget: true })
  }
  const partnerId = targetId ^ 2
  if (partnerId < state.battlersCount && isAlive(state, partnerId)) {
    targets.push({ battlerId: partnerId, isTarget: false })
  }

  for (const { battlerId, isTarget } of targets) {
    const battler = state.battlers[battlerId]
    if (!battler) continue

    const slots = getAbilitySlotsReverse(battler.mon.abilities)
    for (const { abilityId } of slots) {
      if (isSimAbilitySuppressed(state, battler, abilityId, false, attackerId, false, deps.dataContext)) {
        continue
      }

      const hook = ON_STAT_LOWERED_HOOKS[abilityId]
      if (!hook) continue

      // IsApplyOnFlagAppropriate(gBattlerTarget, battler, hook.applyOn):
      // When battler is targetId (contextBattler == sourceBattler):
      //   APPLY_ON_SELF or APPLY_ON_ALLY both pass (neither has APPLY_IGNORE_SELF).
      // When battler is partnerId (contextBattler != sourceBattler, same side):
      //   Only APPLY_ON_ALLY passes.
      if (!isTarget && hook.applyOn !== 'APPLY_ON_ALLY') {
        continue
      }

      const triggered = hook.handler(state, battlerId, deps, unmodelled, statChanges)
      if (triggered) {
        anyTriggered = true
      }
    }
  }

  return anyTriggered
}

/**
 * BattleScript_AttackerAteItem / Cmd_removeitem (data/battle_scripts_1.s:10795-10802,
 * src/battle_script_commands.c:6040-6053).
 */
export function consumeHeldItem(state: BattleState, battler: BattlerState, unmodelled: string[]): void {
  const itemId = battler.mon.itemId
  if (itemId) {
    battler.usedHeldItem = itemId
    // Cmd_removeitem -> UpdateBattlerItem(battler, ITEM_NONE)
    // (battle_script_commands.c:6040-6053, :2214): losing the item drops a Choice lock.
    battler.choicedMove = null
  }
  const slotU = findAbilitySlot(battler.mon.abilities, 'ABILITY_UNBURDEN')
  if (slotU !== -1) battler.volatiles.abilityState[slotU] = 1
  const slotS = findAbilitySlot(battler.mon.abilities, 'ABILITY_SUGAR_RUSH')
  if (slotS !== -1) battler.volatiles.abilityState[slotS] = 1

  const hasAbility = (b: BattlerState, id: string) => battlerHasAbility(b.mon.abilities, id, () => false)
  if (hasAbility(battler, 'ABILITY_GREEDY')) {
    unmodelled.push("UpdateBattlerItem's Greedy ability state (battle_script_commands.c:2209-2212; ABILITY_GREEDY) is not modelled")
  }
  if (itemId !== 'ITEM_BIG_NUGGET' && state.battlers.some((b) => b && hasAbility(b, 'ABILITY_POWER_OF_ALCHEMY'))) {
    unmodelled.push("UpdateBattlerItem's Power of Alchemy item memory (battle_script_commands.c:2206-2207; ABILITY_POWER_OF_ALCHEMY) is not modelled")
  }
  battler.mon.itemId = null
}

/**
 * Port of AbilityBattleEffects(ABILITYEFFECT_REACTIVE, ...) (src/battle_util.c:4733-4774)
 * and BattleScript_PerformCopyStatEffects / VARIOUS_DO_COPY_STAT_CHANGE
 * (src/battle_script_commands.c:8202-8309).
 *
 * Runs reactive triggers when stats change:
 * 1. Mirror Herb scan (battle_util.c:4737-4751)
 * 2. onReactive for every alive battler (battle_util.c:4765-4768):
 *    - ABILITY_RETRIBUTION_BLOW (abilities.cc:5145-5160): out-of-turn attack (gapped)
 *    - ABILITY_EGOIST (abilities.cc:7074-7092): copies opponent stat raises
 *    - ABILITY_SHARING_IS_CARING (abilities.cc:7368-7386): copies all stat changes
 *    - ABILITY_ACID_REFLUX (abilities.cc:12260-12276): queues MOVE_ACID at power 20 when the
 *      holder was damaged this turn and neither the ability state nor the once-per-turn
 *      counter is set
 * 3. Copy execution passes:
 *    - Egoist pass (battle_script_commands.c:8206-8241)
 *    - Sharing is Caring pass (battle_script_commands.c:8243-8279)
 *    - Mirror Herb pass (battle_script_commands.c:8280-8305): copies opponent stat raises,
 *      eats item on first stat raised.
 * 4. Cleans up statChangesToCheck and resets statStageCheckState to STAT_STAGE_CHECK_NOT_NEEDED.
 */
export function runReactiveAbilityEffects(
  state: BattleState,
  deps: { dataContext: SimDataContext; grounding?: GroundingContext },
  unmodelled: string[],
  statChanges?: { battlerId: number; stat: number; change: number }[],
  battlerOrder?: readonly number[],
): boolean {
  // The Mirror Herb scan and the copy passes are gated on STAT_STAGE_CHECK_NEEDED, but the onReactive
  // loop below is NOT: AbilityBattleEffects(ABILITYEFFECT_REACTIVE, ...) walks every alive battler at
  // every call site (battle_util.c:4765-4768; move-end :4330, end-of-turn :2401, switch-in
  // battle_main.c:3356) whether or not a stat change is pending. PoisonPuppeteerClone depends on this
  // -- it consumes a bit armed by a wrap/status that never touches statChangesToCheck.
  const checkNeeded = (state.statStageCheckState ?? STAT_STAGE_CHECK_NOT_NEEDED) === STAT_STAGE_CHECK_NEEDED

  // 1. Mirror Herb scan (battle_util.c:4737-4751)
  let mirrorHerbFound = false
  if (checkNeeded) {
    for (let i = 0; i < state.battlersCount; i++) {
      if (!isAlive(state, i)) continue
      const battler = state.battlers[i]
      if (!battler) continue
      const item = battler.mon.itemId ? deps.dataContext.item(battler.mon.itemId) : undefined
      if (
        item?.resolvedHoldEffect === 'HOLD_EFFECT_MIRROR_HERB' &&
        !hasFlag(battler.statuses3, STATUS3_EMBARGO) &&
        !isUnnerveAbilityOnOpposingSide(state, i, deps.dataContext)
      ) {
        for (let statId = STAT_ATK; statId < NUM_BATTLE_STATS; statId++) {
          for (let j = 0; j < state.battlersCount; j++) {
            if ((i & 1) === (j & 1)) continue // opponents only
            if ((state.statChangesToCheck?.[j]?.[statId - 1] ?? 0) > 0) {
              mirrorHerbFound = true
              break
            }
          }
          if (mirrorHerbFound) break
        }
      }
      if (mirrorHerbFound) break
    }
  }

  if (mirrorHerbFound) {
    state.statStageCheckState = STAT_STAGE_CHECK_IN_PROGRESS
  }

  // 2. onReactive for every alive battler (battle_util.c:4765-4768)
  const egoistActive: boolean[] = new Array(state.battlersCount).fill(false)
  let sharingIsCaringActive = false
  let cloneFired = false
  let acidRefluxActivated = false

  for (let i = 0; i < state.battlersCount; i++) {
    if (!isAlive(state, i)) continue
    const battler = state.battlers[i]
    if (!battler) continue

    const slots = getAbilitySlotsReverse(battler.mon.abilities)
    for (const { abilityId, slotIndex } of slots) {
      if (isSimAbilitySuppressed(state, battler, abilityId, false, i, false, deps.dataContext)) {
        continue
      }

      if (POISON_PUPPETEER_CLONE_ABILITIES.has(abilityId)) {
        // src/abilities.cc:286-312 via the onReactive hook of each setStateOnEffect ability.
        if (runPoisonPuppeteerClone(state, i, abilityId, deps, unmodelled)) cloneFired = true
        continue
      }

      if (abilityId === 'ABILITY_EGOIST') {
        // abilities.cc:7075-7091
        if (state.statStageCheckState !== STAT_STAGE_CHECK_NOT_NEEDED) {
          let opponentHasPositive = false
          for (let opp = (i & 1) ^ 1; opp < state.battlersCount; opp += 2) {
            // `stat < ARRAY_COUNT(gBattleStruct->statChangesToCheck[opponent])` (abilities.cc:7080) is
            // NUM_BATTLE_STATS - 1 = 7 (include/battle.h:727), so detection scans stat 1..6 and never
            // sees the Evasion slot at index 6. The copy pass below still includes it (:8209).
            for (let stat = STAT_ATK; stat < NUM_BATTLE_STATS - 1; stat++) {
              if ((state.statChangesToCheck?.[opp]?.[stat - 1] ?? 0) > 0) {
                opponentHasPositive = true
                break
              }
            }
            if (opponentHasPositive) break
          }
          if (opponentHasPositive) {
            state.statStageCheckState = STAT_STAGE_CHECK_IN_PROGRESS
            egoistActive[i] = true
          }
        }
      } else if (abilityId === 'ABILITY_SHARING_IS_CARING') {
        // abilities.cc:7368-7385
        if (state.statStageCheckState === STAT_STAGE_CHECK_NEEDED || state.statStageCheckState === STAT_STAGE_CHECK_IN_PROGRESS) {
          state.statStageCheckState = STAT_STAGE_CHECK_IN_PROGRESS
          sharingIsCaringActive = true
        }
      } else if (abilityId === 'ABILITY_RETRIBUTION_BLOW') {
        // abilities.cc:5145-5160: Retribution Blow
        if (state.statStageCheckState !== STAT_STAGE_CHECK_NOT_NEEDED) {
          for (let opp = 0; opp < state.battlersCount; opp++) {
            if ((opp & 1) === (i & 1)) continue
            for (let stat = STAT_ATK; stat < NUM_BATTLE_STATS; stat++) {
              if ((state.statChangesToCheck?.[opp]?.[stat - 1] ?? 0) > 0) {
                unmodelled.push("Retribution Blow out-of-turn attack (abilities.cc:5145-5160) is not modelled (ABILITY_RETRIBUTION_BLOW)")
                break
              }
            }
          }
        }
      } else if (abilityId === 'ABILITY_ACID_REFLUX') {
        // src/abilities.cc:12260-12276 (onReactive): CHECK(gRoundStructs[battler].damaged),
        // CHECK_NOT(GetAbilityState(battler, ability)) and CHECK_NOT(GetOncePerTurnAbilityCounter)
        // (battle_util.c:1701-1707 -> gTurnStructs[battler].turnAbilityTriggers[index]). On a pass:
        // SetAbilityState(battler, ability, TRUE) and queue `{ MOVE_ACID, movePower 20, attacker =
        // battler, target = BATTLE_OPPOSITE(battler) }`. BATTLE_OPPOSITE is
        // include/constants/battle.h:36 `((id) ^ 1)` -- NOT `(id & 1) ^ 1`, so battler 2 targets 3
        // and battler 3 targets 2. The once-per-turn counter is
        // what keeps a hit later in the SAME end-turn phase (after the onEndTurn hook has moved the
        // state into the counter, endTurn.ts) from queuing a second Acid.
        if (battler.round.damaged && !battler.volatiles.abilityState[slotIndex] && !battler.turn.turnAbilityTriggers[slotIndex]) {
          battler.volatiles.abilityState[slotIndex] = 1
          state.queuedExtraAttacks.push({
            ability: abilityId,
            move: 'MOVE_ACID',
            movePower: 20,
            attacker: i,
            target: i ^ 1,
          })
          acidRefluxActivated = true
        }
      }
    }
  }

  // If no stat-copy effect triggered, reset to NOT_NEEDED and zero (battle_util.c:4770-4773). A
  // PoisonPuppeteerClone can still have run (e.g. Neurotoxin lowers a stat, which re-arms the NEEDED
  // flag through ChangeStatBuffs's recording at battle_script_commands.c:9937-9940); the C's `effect`
  // counter keeps that hook's return value because the reset block does not touch it, so report it.
  if (state.statStageCheckState === STAT_STAGE_CHECK_NEEDED) {
    state.statStageCheckState = STAT_STAGE_CHECK_NOT_NEEDED
    if (state.statChangesToCheck) {
      for (let b = 0; b < state.battlersCount; b++) {
        state.statChangesToCheck[b]?.fill(0)
      }
    }
    return cloneFired || acidRefluxActivated
  }

  // 3. Perform copy effects (battle_script_commands.c:8202-8309)
  let anyCopied = false

  // Pass 1: Egoist (battle_script_commands.c:8206-8241)
  const order = battlerOrder ?? Array.from({ length: state.battlersCount }, (_, idx) => idx)
  for (const battlerId of order) {
    if (!isAlive(state, battlerId) || !egoistActive[battlerId]) continue
    const battler = state.battlers[battlerId]
    if (!battler) continue

    // `s8 change = 0` is declared outside the stat loop (:8209) and only reset by the `return`
    // after a successful copy, so a copy that ChangeStatBuffs refuses carries into the next stat.
    let change = 0
    for (let stat = STAT_ATK; stat < NUM_BATTLE_STATS; stat++) {
      for (let other = 0; other < state.battlersCount; other++) {
        if ((other & 1) === (battlerId & 1)) continue // opponents only
        const val = state.statChangesToCheck?.[other]?.[stat - 1] ?? 0
        if (val > 0) change += val
      }
      if (change !== 0) {
        const res = changeStatBuffs(
          state,
          battlerId,
          battlerId,
          battlerId,
          change,
          stat,
          MOVE_EFFECT_AFFECTS_USER,
          true,
          deps,
          unmodelled,
        )
        if (res.delta !== 0) {
          anyCopied = true
          if (statChanges) {
            statChanges.push({ battlerId, stat, change: res.delta })
          }
          change = 0
        }
      }
    }
  }

  // Pass 2: Sharing is Caring (battle_script_commands.c:8243-8279)
  if (sharingIsCaringActive) {
    for (let b = 0; b < state.battlersCount; b++) {
      if (!isAlive(state, b)) continue
      for (let stat = STAT_ATK; stat < NUM_BATTLE_STATS; stat++) {
        let change = 0
        for (let other = 0; other < state.battlersCount; other++) {
          if (other === b) continue
          change += state.statChangesToCheck?.[other]?.[stat - 1] ?? 0
        }
        if (change !== 0) {
          const res = changeStatBuffs(
            state,
            b,
            b,
            b,
            change,
            stat,
            MOVE_EFFECT_AFFECTS_USER,
            true,
            deps,
            unmodelled,
          )
          if (res.delta !== 0) {
            anyCopied = true
            if (statChanges) {
              statChanges.push({ battlerId: b, stat, change: res.delta })
            }
          }
        }
      }
    }
  }

  // Pass 3: Mirror Herb (battle_script_commands.c:8280-8305)
  for (let effectBattler = 0; effectBattler < state.battlersCount; effectBattler++) {
    if (!isAlive(state, effectBattler)) continue
    const battler = state.battlers[effectBattler]
    if (!battler) continue
    const item = battler.mon.itemId ? deps.dataContext.item(battler.mon.itemId) : undefined
    if (
      item?.resolvedHoldEffect !== 'HOLD_EFFECT_MIRROR_HERB' ||
      hasFlag(battler.statuses3, STATUS3_EMBARGO) ||
      isUnnerveAbilityOnOpposingSide(state, effectBattler, deps.dataContext)
    ) {
      continue
    }

    let ateItem = false
    for (let stat = STAT_ATK; stat < NUM_BATTLE_STATS; stat++) {
      let change = 0
      for (let i = 0; i < state.battlersCount; i++) {
        if ((i & 1) === (effectBattler & 1)) continue // opponents only
        const val = state.statChangesToCheck?.[i]?.[stat - 1] ?? 0
        if (val > 0) change += val
      }
      if (change > 0) {
        const res = changeStatBuffs(
          state,
          effectBattler,
          effectBattler,
          effectBattler,
          change,
          stat,
          MOVE_EFFECT_AFFECTS_USER,
          true,
          deps,
          unmodelled,
        )
        if (res.delta !== 0) {
          anyCopied = true
          if (!ateItem) {
            consumeHeldItem(state, battler, unmodelled)
            ateItem = true
          }
          if (statChanges) {
            statChanges.push({ battlerId: effectBattler, stat, change: res.delta })
          }
        }
      }
    }
  }

  // 4. Reset state and zero statChangesToCheck (battle_script_commands.c:8306-8307)
  if (state.statChangesToCheck) {
    for (let b = 0; b < state.battlersCount; b++) {
      state.statChangesToCheck[b]?.fill(0)
    }
  }
  state.statStageCheckState = STAT_STAGE_CHECK_NOT_NEEDED

  return anyCopied || mirrorHerbFound || egoistActive.some(Boolean) || sharingIsCaringActive || cloneFired || acidRefluxActivated
}

// The nine abilities whose `.setStateOnEffect` field (src/abilities.cc, data/v2.65beta/abilityHooks.json
// bitfields.setStateOnEffect) arms a PoisonPuppeteerClone bit; see SET_STATE_ON_EFFECT_ABILITIES in
// statusEffects.ts for the same list (kept local so this module does not read a const from
// statusEffects at init time -- statusEffects imports this module, so the cycle would hit a TDZ).
export const POISON_PUPPETEER_CLONE_ABILITIES = new Set([
  'ABILITY_BLOOD_BATH',
  'ABILITY_CHOKEHOLD',
  'ABILITY_CRYOSTASIS',
  'ABILITY_ENTRANCE',
  'ABILITY_FROSTBIND',
  'ABILITY_HEMOTOXIN',
  'ABILITY_NEUROTOXIN',
  'ABILITY_POISON_PUPPETEER',
  'ABILITY_SET_ABLAZE',
])

/**
 * PoisonPuppeteerClone, src/abilities.cc:286-312.
 *
 * `int flag = GetAbilityState(battler, ability); if (!flag) return FALSE;` then the byte is CLEARED
 * before the target loop, so every call consumes it even when every predicate fails. Targets are
 * scanned in index order (0..gBattlersCount-1), skipping `battler == target`, targets without the bit
 * and dead targets, then the predicate runs and the ability's script is called.
 *
 * Script bodies (data/battle_scripts_1.s:10514-10543, 6842-6866):
 * - CHOKEHOLD     BattleScript_Chokehold   -> setmoveeffect MOVE_EFFECT_PARALYSIS; seteffectsecondary
 * - ENTRANCE      BattleScript_Entrance    -> setmoveeffect MOVE_EFFECT_ATTRACT; seteffectsecondary
 * - NEUROTOXIN    BattleScript_Neurotoxin  -> setstatchanger STAT_ATK/STAT_SPATK/STAT_SPEED, 1, TRUE;
 *                                             statbuffchange 0, ... (ChangeStatBuffs, flags 0)
 * - POISON_PUPPETEER BattleScript_PoisonPuppeteer -> MOVE_EFFECT_CONFUSION; seteffectsecondary
 * - BLOOD_BATH / SET_ABLAZE BattleScript_Bloodlust -> MOVE_EFFECT_FEAR; seteffectsecondary
 * - CRYOSTASIS    predicate only: status2 |= STATUS2_FLINCHED and returns FALSE (callback nullptr)
 * FROSTBIND (BattleScript_Frostbind -> MOVE_EFFECT_DISABLE) and HEMOTOXIN (its predicate sets
 * STATUS3_GASTRO_ACID; the script is a message) are not modelled here: they keep one note.
 *
 * Substitute only blocks the five SetMoveEffect abilities; Cryostasis flinches from its predicate and
 * Neurotoxin's stat drops go through ChangeStatBuffs, which never reads STATUS2_SUBSTITUTE.
 */
function runPoisonPuppeteerClone(
  state: BattleState,
  holderId: number,
  abilityId: string,
  deps: { dataContext: SimDataContext; grounding?: GroundingContext },
  unmodelled: string[],
): boolean {
  const holder = state.battlers[holderId]
  if (!holder) return false
  // GetAbilityState/SetAbilityState resolve through GetAbilityIndex, i.e. the first forward slot.
  const slot = findAbilitySlot(holder.mon.abilities, abilityId)
  if (slot < 0) return false
  const flag = holder.volatiles.abilityState[slot] ?? 0
  if (!flag) return false
  holder.volatiles.abilityState[slot] = 0

  if (abilityId === 'ABILITY_FROSTBIND' || abilityId === 'ABILITY_HEMOTOXIN') {
    const script = abilityId === 'ABILITY_FROSTBIND' ? 'MOVE_EFFECT_DISABLE' : 'STATUS3_GASTRO_ACID'
    const msg = `PoisonPuppeteerClone: ${abilityId} applies ${script} (src/abilities.cc:10000, 10083); that effect is not modelled`
    if (!unmodelled.includes(msg)) unmodelled.push(msg)
    return false
  }

  const statusDeps: StatusDeps = {
    dataContext: deps.dataContext,
    grounding: deps.grounding ?? {
      holdEffectOf: () => null,
      monotypeChampType: null,
      isCluelessOnField: false,
      attackerHasMoldBreaker: false,
    },
  }

  let any = false
  for (let target = 0; target < state.battlersCount; target++) {
    if (target === holderId) continue
    if (!(flag & (1 << target))) continue
    if (!isAlive(state, target)) continue
    const targetBattler = state.battlers[target]
    if (!targetBattler) continue

    // The scripts that go through SetMoveEffect(FALSE, 0) (:10543) -- Chokehold, Entrance, Poison
    // Puppeteer, Blood Bath / Set Ablaze -- reach DoesSubstituteBlockMove (:12252-12260). It does not
    // read HITMARKER_IGNORE_SUBSTITUTE, so it still blocks a non-sound move. The move that armed the bit
    // is not threaded here, so those abilities skip a Substitute target with a note.
    //
    // Cryostasis and Neurotoxin never reach SetMoveEffect, so the skip does not apply:
    // - Cryostasis's predicate itself sets STATUS2_FLINCHED and returns FALSE (abilities.cc:11612-11620);
    //   there is no callback and no Substitute check, so a Substitute target is still flinched.
    // - BattleScript_Neurotoxin (data/battle_scripts_1.s:6842-6866) uses setstatchanger /
    //   `statbuffchange 0`, i.e. Cmd_statbuffchange -> ChangeStatBuffs (:9713-9946), which has no
    //   STATUS2_SUBSTITUTE read at all. changeStatBuffs below decides.
    const substituteBlocked =
      abilityId !== 'ABILITY_CRYOSTASIS' && abilityId !== 'ABILITY_NEUROTOXIN'
    if (substituteBlocked && hasFlag(targetBattler.mon.status2, STATUS2_SUBSTITUTE)) {
      const msg = `PoisonPuppeteerClone: ${abilityId} is blocked by a Substitute in the C unless the arming move is sound or FLAG_HIT_IN_SUBSTITUTE; the move id is not threaded here`
      if (!unmodelled.includes(msg)) unmodelled.push(msg)
      continue
    }

    switch (abilityId) {
      case 'ABILITY_CHOKEHOLD': {
        // BattleScript_Chokehold -> SetMoveEffect(FALSE, 0) with MOVE_EFFECT_PARALYSIS and
        // HITMARKER_IGNORE_SAFEGUARD (battle_script_commands.c:2474-2517). The predicate has already
        // run CanBeParalyzed; the primary=false path still breaks on a blocking ability (:2489-2490).
        const res = applyPrimaryStatusEffect(state, holderId, target, MOVE_EFFECT_PARALYSIS, null, statusDeps, unmodelled, false, false, true)
        if (res.applied) any = true
        break
      }
      case 'ABILITY_ENTRANCE': {
        // BattleScript_Entrance -> SetMoveEffect(MOVE_EFFECT_ATTRACT): :2727-2732, CanInfatuate.
        if (!canInfatuate(state, holderId, target, statusDeps)) continue
        if (applyAttractEffect(state, holderId, target, statusDeps)) any = true
        break
      }
      case 'ABILITY_NEUROTOXIN': {
        // BattleScript_Neurotoxin (:6842-6866): STAT_ATK, STAT_SPATK, STAT_SPEED in that order, each
        // ChangeStatBuffsImplicit(-1, stat, flags = 0, jumpPtr != NULL) == ChangeStatBuffs(target, ...).
        if (!canLowerStat(state, target, STAT_ATK, deps.dataContext) &&
            !canLowerStat(state, target, STAT_SPATK, deps.dataContext) &&
            !canLowerStat(state, target, STAT_SPEED, deps.dataContext)) {
          continue
        }
        for (const statId of [STAT_ATK, STAT_SPATK, STAT_SPEED]) {
          const res = changeStatBuffs(
            state,
            target,
            holderId,
            target,
            -1,
            statId,
            0,
            true,
            { dataContext: deps.dataContext, grounding: statusDeps.grounding },
            unmodelled,
          )
          if (res.delta !== 0) any = true
        }
        break
      }
      case 'ABILITY_POISON_PUPPETEER': {
        // BattleScript_PoisonPuppeteer -> MOVE_EFFECT_CONFUSION (predicate CanBeConfused already ran).
        const res = applyPrimaryStatusEffect(state, holderId, target, MOVE_EFFECT_CONFUSION, null, statusDeps, unmodelled, false, false, true)
        if (res.applied) any = true
        break
      }
      case 'ABILITY_BLOOD_BATH':
      case 'ABILITY_SET_ABLAZE': {
        // BattleScript_Bloodlust -> MOVE_EFFECT_FEAR (predicate: target is not already feared).
        if (applyFearEffect(state, target)) any = true
        break
      }
      case 'ABILITY_CRYOSTASIS': {
        // The predicate itself flinches and returns FALSE, so there is no script call and no popup.
        targetBattler.mon.status2 = setFlag(targetBattler.mon.status2, STATUS2_FLINCHED)
        break
      }
      default:
        break
    }
  }
  return any
}

// Defined in constants.ts (a leaf module) so moveEffects.ts can build SECONDARY_MOVE_EFFECT_MAP without an import cycle
// leaving them undefined; re-exported here for the existing importers.
export {
  MOVE_EFFECT_ATK_PLUS_1,
  MOVE_EFFECT_DEF_PLUS_1,
  MOVE_EFFECT_SPD_PLUS_1,
  MOVE_EFFECT_SP_ATK_PLUS_1,
  MOVE_EFFECT_SP_DEF_PLUS_1,
  MOVE_EFFECT_ACC_PLUS_1,
  MOVE_EFFECT_EVS_PLUS_1,
  MOVE_EFFECT_ATK_MINUS_1,
  MOVE_EFFECT_DEF_MINUS_1,
  MOVE_EFFECT_SPD_MINUS_1,
  MOVE_EFFECT_SP_ATK_MINUS_1,
  MOVE_EFFECT_SP_DEF_MINUS_1,
  MOVE_EFFECT_ACC_MINUS_1,
  MOVE_EFFECT_EVS_MINUS_1,
  MOVE_EFFECT_ALL_STATS_UP,
  MOVE_EFFECT_ATK_PLUS_2,
  MOVE_EFFECT_DEF_PLUS_2,
  MOVE_EFFECT_SPD_PLUS_2,
  MOVE_EFFECT_SP_ATK_PLUS_2,
  MOVE_EFFECT_SP_DEF_PLUS_2,
  MOVE_EFFECT_ACC_PLUS_2,
  MOVE_EFFECT_EVS_PLUS_2,
  MOVE_EFFECT_ATK_MINUS_2,
  MOVE_EFFECT_DEF_MINUS_2,
  MOVE_EFFECT_SPD_MINUS_2,
  MOVE_EFFECT_SP_ATK_MINUS_2,
  MOVE_EFFECT_SP_DEF_MINUS_2,
  MOVE_EFFECT_ACC_MINUS_2,
  MOVE_EFFECT_EVS_MINUS_2,
  MOVE_EFFECT_ATK_DEF_DOWN,
  MOVE_EFFECT_DEF_SPDEF_DOWN,
  MOVE_EFFECT_HIGHEST_STAT_EXCEPT_SPEED_PLUS_1,
  MOVE_EFFECT_RECHARGE,
} from './constants'
