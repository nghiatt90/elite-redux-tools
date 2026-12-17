// ItemBattleEffects's `case 1:` (ENDTURN_ITEMS1/ENDTURN_ITEMS2, battle_util.c:5622-5802),
// the nine simple hold effects at end-of-turn timing (moveTurn FALSE). The rest of the
// case-1 switch stays gapped in endTurn.ts's ITEMS_1_2_HOLD_EFFECTS set.
//
// The C's case body is wrapped in `if (gBattleMons[battlerId].hp)` (:5623): a fainted
// holder runs nothing and no item is consumed. The C order is ABILITIES (:2452),
// ITEMS1 (:2460), ITEMS2 (:2464), ORBS (:2468), LEECH_SEED (:2472), POISON (:2492),
// BURN (:2573) -- endTurn.ts keeps that order, so chip damage from this turn's burn or
// poison runs AFTER this file and the berry waits for next turn's ITEMS1.
import type { BattleState, BattlerState } from './state'
import type { SimDataContext } from './dataContext'
import { canBattlerHeal } from './endTurn'
import { hasRipenEffect } from './moveEnd'
import { syncPartyHp } from './outcome'
import { isUnnerveAbilityOnOpposingSide } from './statBuffs'
import {
  DEFAULT_STAT_STAGE,
  NUM_BATTLE_STATS,
  STATUS1_BURN,
  STATUS1_FROSTBITE,
  STATUS1_PARALYSIS,
  STATUS1_POISON_ANY,
  STATUS1_SLEEP,
  STATUS1_TOXIC_COUNTER,
  STATUS2_CONFUSION,
  STATUS2_NIGHTMARE,
  clearFlag,
  hasFlag,
} from './constants'

/** The nine HOLD_EFFECT_* values this file ports out of ItemBattleEffects `case 1:`. */
const END_TURN_BERRY_HOLD_EFFECTS = new Set([
  'HOLD_EFFECT_RESTORE_HP',
  'HOLD_EFFECT_RESTORE_PCT_HP',
  'HOLD_EFFECT_RESTORE_STATS',
  'HOLD_EFFECT_CURE_PAR',
  'HOLD_EFFECT_CURE_PSN',
  'HOLD_EFFECT_CURE_BRN',
  'HOLD_EFFECT_CURE_FRZ',
  'HOLD_EFFECT_CURE_SLP',
  'HOLD_EFFECT_CURE_CONFUSION',
])

/** Syncs the battler's status1 word to its party slot the way the C's
 * `BtlController_EmitSetMonData(..., MON_DATA_STATUS, ..., &gBattleMons[battlerId].status1)`
 * (:5861) does after an ITEM_STATUS_CHANGE. */
function syncPartyStatus1(state: BattleState, battlerId: number, battler: BattlerState): void {
  const partySlot = state.sides[battlerId & 1].party[battler.partyIndex]
  if (partySlot) partySlot.status1 = battler.mon.status1
}

/**
 * Applies the end-of-turn `case 1:` item effects (moveTurn FALSE) for one held
 * hold-effect. Returns true when `holdEffect` is one of the nine handled effects
 * (whether or not it fired), so the caller skips the unmodelled gap note; false
 * for every other hold effect (including null).
 */
export function applyEndTurnBerry(
  state: BattleState,
  battlerId: number,
  holdEffect: string | null,
  dataContext: SimDataContext,
  unmodelled: string[],
): boolean {
  if (holdEffect === null || !END_TURN_BERRY_HOLD_EFFECTS.has(holdEffect)) return false
  const battler = state.battlers[battlerId]
  if (!battler) return true
  // battle_util.c:5623 -- the whole case body sits inside `if (gBattleMons[battlerId].hp)`.
  if (battler.mon.hp === 0) return true
  const itemData = battler.mon.itemId ? dataContext.item(battler.mon.itemId) : null

  // HOLD_EFFECT_RESTORE_STATS (White Herb), battle_util.c:5679-5693:
  // REQUIRE_NOT(IsUnnerveAbilityOnOpposingSide(battlerId)); every stat stage below
  // DEFAULT_STAT_STAGE is reset to it, and BattleScript_WhiteHerbEnd2 removes the item
  // only when at least one stage was restored (`if (effect)` -> ITEM_STATS_CHANGE).
  if (holdEffect === 'HOLD_EFFECT_RESTORE_STATS') {
    if (!isUnnerveAbilityOnOpposingSide(state, battlerId, dataContext)) {
      let restored = false
      for (let i = 0; i < NUM_BATTLE_STATS; i++) {
        if (battler.mon.statStages[i] < DEFAULT_STAT_STAGE) {
          battler.mon.statStages[i] = DEFAULT_STAT_STAGE
          restored = true
        }
      }
      if (restored) battler.mon.itemId = null
    }
    return true
  }

  // HOLD_EFFECT_CURE_PAR, battle_util.c:5759-5765.
  if (holdEffect === 'HOLD_EFFECT_CURE_PAR') {
    if (hasFlag(battler.mon.status1, STATUS1_PARALYSIS) && !isUnnerveAbilityOnOpposingSide(state, battlerId, dataContext)) {
      battler.mon.status1 = clearFlag(battler.mon.status1, STATUS1_PARALYSIS)
      battler.mon.itemId = null
      syncPartyStatus1(state, battlerId, battler)
    }
    return true
  }

  // HOLD_EFFECT_CURE_PSN, battle_util.c:5766-5772. Clears POISON_ANY and the toxic counter.
  if (holdEffect === 'HOLD_EFFECT_CURE_PSN') {
    if (hasFlag(battler.mon.status1, STATUS1_POISON_ANY) && !isUnnerveAbilityOnOpposingSide(state, battlerId, dataContext)) {
      battler.mon.status1 = clearFlag(battler.mon.status1, STATUS1_POISON_ANY | STATUS1_TOXIC_COUNTER)
      battler.mon.itemId = null
      syncPartyStatus1(state, battlerId, battler)
    }
    return true
  }

  // HOLD_EFFECT_CURE_BRN, battle_util.c:5773-5779.
  if (holdEffect === 'HOLD_EFFECT_CURE_BRN') {
    if (hasFlag(battler.mon.status1, STATUS1_BURN) && !isUnnerveAbilityOnOpposingSide(state, battlerId, dataContext)) {
      battler.mon.status1 = clearFlag(battler.mon.status1, STATUS1_BURN)
      battler.mon.itemId = null
      syncPartyStatus1(state, battlerId, battler)
    }
    return true
  }

  // HOLD_EFFECT_CURE_FRZ, battle_util.c:5780-5786: ER tests STATUS1_FROSTBITE only.
  if (holdEffect === 'HOLD_EFFECT_CURE_FRZ') {
    if (hasFlag(battler.mon.status1, STATUS1_FROSTBITE) && !isUnnerveAbilityOnOpposingSide(state, battlerId, dataContext)) {
      battler.mon.status1 = clearFlag(battler.mon.status1, STATUS1_FROSTBITE)
      battler.mon.itemId = null
      syncPartyStatus1(state, battlerId, battler)
    }
    return true
  }

  // HOLD_EFFECT_CURE_SLP, battle_util.c:5787-5794: clears SLEEP and STATUS2_NIGHTMARE.
  if (holdEffect === 'HOLD_EFFECT_CURE_SLP') {
    if (hasFlag(battler.mon.status1, STATUS1_SLEEP) && !isUnnerveAbilityOnOpposingSide(state, battlerId, dataContext)) {
      battler.mon.status1 = clearFlag(battler.mon.status1, STATUS1_SLEEP)
      battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_NIGHTMARE)
      battler.mon.itemId = null
      syncPartyStatus1(state, battlerId, battler)
    }
    return true
  }

  // HOLD_EFFECT_CURE_CONFUSION, battle_util.c:5795-5802. ITEM_EFFECT_OTHER, so no
  // party status1 write (confusion is not in the party mon's status1).
  if (holdEffect === 'HOLD_EFFECT_CURE_CONFUSION') {
    if (hasFlag(battler.mon.status2, STATUS2_CONFUSION) && !isUnnerveAbilityOnOpposingSide(state, battlerId, dataContext)) {
      battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_CONFUSION)
      battler.mon.itemId = null
    }
    return true
  }

  // HOLD_EFFECT_RESTORE_PCT_HP / HOLD_EFFECT_RESTORE_HP (Sitrus, Oran, Berry Juice),
  // battle_util.c:5625-5627, 5636-5638 -> ItemHealHp (:5311-5334) ->
  // HasEnoughHpToEatBerry(battlerId, 2, itemId) (:5146-5163).
  const percentHeal = holdEffect === 'HOLD_EFFECT_RESTORE_PCT_HP'
  const isBerry = itemData?.grouping === 'POCKET_BERRIES'
  if (
    canBattlerHeal(state, battlerId, battler, unmodelled, dataContext) &&
    !(isBerry && isUnnerveAbilityOnOpposingSide(state, battlerId, dataContext)) &&
    battler.mon.hp <= Math.floor(battler.mon.maxHp / 2)
  ) {
    const param = itemData?.holdEffectStrength ?? (percentHeal ? 25 : 10)
    let heal = percentHeal ? Math.floor((battler.mon.maxHp * param) / 100) : param
    if (isBerry && hasRipenEffect(state, battlerId, { dataContext })) heal *= 2
    battler.mon.hp = Math.min(battler.mon.maxHp, battler.mon.hp + heal)
    syncPartyHp(state, battlerId)
    battler.mon.itemId = null
  }
  return true
}
