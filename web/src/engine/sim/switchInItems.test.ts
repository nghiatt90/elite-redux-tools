/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Switch-in held-berry effects: ItemBattleEffects `case ITEMEFFECT_ON_SWITCH_IN`
// (battle_util.c:5418-5604), inside `if (!gTurnStructs[battlerId].switchInItemDone)`.
// B_BERRIES_INSTANT is GEN_7 (include/constants/battle_config.h:100), so every
// `>= GEN_4` guard holds. The eight effects shared with end-of-turn reuse
// endTurnItems.ts's applyEndTurnBerry; switchIn.ts runs hazards, abilities and the
// Lum case before this item pass. Driven through switchIn (the public entry).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createBattleState, createBattlerState } from './create'
import type { BattleState, BattlerState, SimBattleMon, SimPartyMon } from './state'
import type { GroundingContext } from './grounding'
import type { SimDataContext, SimItemData } from './dataContext'
import type { HazardDeps } from './hazards'
import { TYPE_ROCK_ID } from './hazards'
import type { TypeChart } from '../typeEffectiveness'
import { switchIn } from './switchIn'
import {
  DEFAULT_STAT_STAGE,
  SIDE_STATUS_STEALTH_ROCK,
  STAT_DEF,
  STATUS1_PARALYSIS,
  STATUS2_CONFUSION,
} from './constants'

const DATA_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'data', 'v2.65beta')
const snapshot = <T,>(name: string) => JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8')) as T
const abilityIds = new Set(snapshot<Array<{ id: string }>>('abilities.json').map((a) => a.id))
const rawItems = snapshot<Array<SimItemData>>('items.json')
const itemsById = new Map(rawItems.map((item) => [item.id, item]))
const typeChart = snapshot<TypeChart>('types.json')
const inverseTypeChart = snapshot<TypeChart>('typesInverse.json')

function requireAbility(id: string): string {
  if (!abilityIds.has(id)) throw new Error(`abilities.json has no ${id}`)
  return id
}

const UNNERVE = requireAbility('ABILITY_UNNERVE')

// Fail loudly if the snapshot's item values these hand-derived numbers depend on drift.
if (itemsById.get('ITEM_SITRUS_BERRY')?.resolvedHoldEffect !== 'HOLD_EFFECT_RESTORE_PCT_HP') throw new Error('ITEM_SITRUS_BERRY changed')
if (itemsById.get('ITEM_SITRUS_BERRY')?.holdEffectStrength !== 25) throw new Error('ITEM_SITRUS_BERRY strength changed')
if (itemsById.get('ITEM_ORAN_BERRY')?.resolvedHoldEffect !== 'HOLD_EFFECT_RESTORE_HP') throw new Error('ITEM_ORAN_BERRY changed')
if (itemsById.get('ITEM_ORAN_BERRY')?.holdEffectStrength !== 10) throw new Error('ITEM_ORAN_BERRY strength changed')
if (itemsById.get('ITEM_CHERI_BERRY')?.resolvedHoldEffect !== 'HOLD_EFFECT_CURE_PAR') throw new Error('ITEM_CHERI_BERRY changed')
if (itemsById.get('ITEM_PERSIM_BERRY')?.resolvedHoldEffect !== 'HOLD_EFFECT_CURE_CONFUSION') throw new Error('ITEM_PERSIM_BERRY changed')
if (itemsById.get('ITEM_WHITE_HERB')?.resolvedHoldEffect !== 'HOLD_EFFECT_RESTORE_STATS') throw new Error('ITEM_WHITE_HERB changed')

const DATA_CONTEXT: SimDataContext = {
  species: () => undefined,
  item: (id) => itemsById.get(id),
  move: () => undefined,
}

function mon(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return {
    speciesId: 'SPECIES_MUDKIP',
    rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 },
    moves: ['MOVE_TACKLE', null, null, null],
    pp: [35, 0, 0, 0],
    hp: 100,
    maxHp: 100,
    itemId: null,
    statStages: [],
    types: ['WATER', 'MYSTERY', 'MYSTERY'],
    level: 50,
    nature: 'NATURE_HARDY',
    hiddenPowerType: null,
    speedDown: false,
    abilities: { ability: null, innates: [null, null, null] },
    gender: 'MALE',
    status1: 0,
    status2: 0,
    ...overrides,
  }
}

function partyMon(overrides: Partial<SimPartyMon> = {}): SimPartyMon {
  return {
    speciesId: 'SPECIES_MUDKIP',
    hp: 100,
    maxHp: 100,
    level: 50,
    moves: ['MOVE_TACKLE', null, null, null],
    pp: [35, 0, 0, 0],
    itemId: null,
    abilities: { ability: null, innates: [null, null, null] },
    rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 },
    nature: 'NATURE_HARDY',
    hiddenPowerType: null,
    speedDown: false,
    gender: 'MALE',
    status1: 0,
    types: ['WATER', 'MYSTERY', 'MYSTERY'],
    ...overrides,
  }
}

function battle(reserve: SimPartyMon, opponentAbility: string | null = null): BattleState {
  const state = createBattleState({
    battlers: [
      createBattlerState(0, mon(), 0),
      createBattlerState(1, mon({ abilities: { ability: opponentAbility, innates: [null, null, null] } }), 0),
    ],
    rng: { random16: () => 0 },
  })
  state.sides[0].party = [partyMon({ hp: 100 }), reserve]
  state.sides[1].party = [partyMon({ hp: 100 })]
  return state
}

function hazardDeps(state: BattleState): HazardDeps {
  const grounding: GroundingContext = {
    holdEffectOf: (battlerId) => {
      const itemId = state.battlers[battlerId]?.mon.itemId
      return itemId ? (DATA_CONTEXT.item(itemId)?.resolvedHoldEffect ?? null) : null
    },
    monotypeChampType: null,
    isCluelessOnField: false,
    attackerHasMoldBreaker: false,
  }
  return {
    dataContext: DATA_CONTEXT,
    grounding,
    hazardTypes: { typeChart, inverseTypeChart, inverseBattle: false },
  }
}

/** Switches the reserve at party slot 1 into battler 0 through the public entry. */
function enterReserve(state: BattleState, beforeEffects?: (newBattler: BattlerState) => void): string[] {
  const unmodelled: string[] = []
  switchIn(state, 0, 1, hazardDeps(state), unmodelled, beforeEffects)
  return unmodelled
}

const noItemGap = (unmodelled: string[]) => unmodelled.some((m) => m.includes('ITEMEFFECT_ON_SWITCH_IN'))

// ---------------------------------------------------------------------------
// 1. Sitrus Berry (HOLD_EFFECT_RESTORE_PCT_HP, battle_util.c:5570-5571)
// ---------------------------------------------------------------------------
describe('switch-in Sitrus Berry (HOLD_EFFECT_RESTORE_PCT_HP)', () => {
  it('at 40/100 HP heals floor(100*25/100) = 25, removes the item and emits no gap', () => {
    const state = battle(partyMon({ hp: 40, maxHp: 100, itemId: 'ITEM_SITRUS_BERRY' }))
    const unmodelled = enterReserve(state)
    // ItemHealHp (battle_util.c:5311-5320): 40 + 25 = 65.
    expect(state.battlers[0]!.mon.hp).toBe(65)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
    expect(state.sides[0].party[1]!.hp).toBe(65)
    expect(noItemGap(unmodelled)).toBe(false)
  })

  it('negative: at 60/100 HP no heal and the item is kept', () => {
    const state = battle(partyMon({ hp: 60, maxHp: 100, itemId: 'ITEM_SITRUS_BERRY' }))
    const unmodelled = enterReserve(state)
    expect(state.battlers[0]!.mon.hp).toBe(60)
    expect(state.battlers[0]!.mon.itemId).toBe('ITEM_SITRUS_BERRY')
    expect(noItemGap(unmodelled)).toBe(false)
  })

  it('negative: opposing Unnerve blocks the heal and keeps the item', () => {
    const state = battle(partyMon({ hp: 40, maxHp: 100, itemId: 'ITEM_SITRUS_BERRY' }), UNNERVE)
    const unmodelled = enterReserve(state)
    expect(state.battlers[0]!.mon.hp).toBe(40)
    expect(state.battlers[0]!.mon.itemId).toBe('ITEM_SITRUS_BERRY')
    expect(noItemGap(unmodelled)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// 2. Status-cure berries (battle_util.c:5484-5519)
// ---------------------------------------------------------------------------
describe('switch-in status cures', () => {
  it('Cheri Berry cures paralysis, removes the item and clears the party slot status1', () => {
    const state = battle(partyMon({ hp: 100, maxHp: 100, itemId: 'ITEM_CHERI_BERRY', status1: STATUS1_PARALYSIS }))
    const unmodelled = enterReserve(state)
    expect(state.battlers[0]!.mon.status1).toBe(0)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
    expect(state.sides[0].party[1]!.status1).toBe(0)
    expect(noItemGap(unmodelled)).toBe(false)
  })

  it('negative: a confused Persim holder is not cured on switch-in (no CURE_CONFUSION case)', () => {
    const state = battle(partyMon({ hp: 100, maxHp: 100, itemId: 'ITEM_PERSIM_BERRY' }))
    const unmodelled = enterReserve(state, (newBattler) => {
      // SwitchInClearSetData zeroes status2 outside Baton Pass (battle_main.c:2838-2840);
      // Baton Pass keeps STATUS2_CONFUSION (battle_main.c:2820-2821). Restore it here so
      // the item pass sees a confused incoming mon, as the C does after Baton Pass.
      newBattler.mon.status2 |= STATUS2_CONFUSION
    })
    expect(state.battlers[0]!.mon.status2 & STATUS2_CONFUSION).toBe(STATUS2_CONFUSION)
    expect(state.battlers[0]!.mon.itemId).toBe('ITEM_PERSIM_BERRY')
    expect(noItemGap(unmodelled)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// 3. Oran Berry and White Herb (battle_util.c:5427-5444, 5564-5569)
// ---------------------------------------------------------------------------
describe('switch-in Oran Berry and White Herb', () => {
  it('Oran Berry (HOLD_EFFECT_RESTORE_HP) at 40/100 heals its flat 10', () => {
    const state = battle(partyMon({ hp: 40, maxHp: 100, itemId: 'ITEM_ORAN_BERRY' }))
    const unmodelled = enterReserve(state)
    expect(state.battlers[0]!.mon.hp).toBe(50)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
    expect(noItemGap(unmodelled)).toBe(false)
  })

  it('White Herb (HOLD_EFFECT_RESTORE_STATS) resets a lowered stage and removes the item', () => {
    const state = battle(partyMon({ hp: 100, maxHp: 100, itemId: 'ITEM_WHITE_HERB' }))
    const unmodelled = enterReserve(state, (newBattler) => {
      // Baton Pass skips the statStages reset (battle_main.c:2808-2809); model the
      // lowered stage the item pass sees.
      newBattler.mon.statStages[STAT_DEF] = DEFAULT_STAT_STAGE - 1
    })
    expect(state.battlers[0]!.mon.statStages[STAT_DEF]).toBe(DEFAULT_STAT_STAGE)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
    expect(noItemGap(unmodelled)).toBe(false)
  })

  it('negative: White Herb with no lowered stage keeps the item', () => {
    const state = battle(partyMon({ hp: 100, maxHp: 100, itemId: 'ITEM_WHITE_HERB' }))
    const unmodelled = enterReserve(state)
    expect(state.battlers[0]!.mon.itemId).toBe('ITEM_WHITE_HERB')
    expect(noItemGap(unmodelled)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// 4. Hazards run before the item pass (Cmd_switchineffects, battle_script_commands.c:5495-5541)
// ---------------------------------------------------------------------------
describe('switch-in item pass runs after hazards', () => {
  it('a 60/100 HP Sitrus holder takes Stealth Rock to 48, then heals to 73', () => {
    const state = battle(partyMon({ hp: 60, maxHp: 100, itemId: 'ITEM_SITRUS_BERRY', types: ['WATER', 'MYSTERY', 'MYSTERY'] }))
    state.sides[0].statuses |= SIDE_STATUS_STEALTH_ROCK
    state.sides[0].timers.stealthRockType = TYPE_ROCK_ID
    const unmodelled = enterReserve(state)
    // Stealth Rock neutral vs Water: maxHP / 8 = 12 -> 48 <= 50 (HasEnoughHpToEatBerry).
    // Sitrus heals floor(100*25/100) = 25 -> 73.
    expect(state.battlers[0]!.mon.hp).toBe(73)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
    expect(state.sides[0].party[1]!.hp).toBe(73)
    expect(noItemGap(unmodelled)).toBe(false)
  })
})
