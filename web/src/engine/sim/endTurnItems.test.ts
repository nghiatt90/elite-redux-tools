/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// End-of-turn held-berry effects: ItemBattleEffects `case 1:` (battle_util.c:5622-5802,
// moveTurn FALSE at ENDTURN_ITEMS1 :2460), ported in endTurnItems.ts and driven through
// runEndTurnEffects (endTurn.ts). Scaffolding mirrors turnEndTurn.test.ts.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createBattleState, createBattlerState } from './create'
import type { BattleState, RandomSource, SimBattleMon, SimPartyMon } from './state'
import { runEndTurnEffects } from './endTurn'
import type { GroundingContext } from './grounding'
import type { SimDataContext, SimItemData } from './dataContext'
import {
  DEFAULT_STAT_STAGE,
  STAT_DEF,
  STATUS1_BURN,
  STATUS1_FROSTBITE,
  STATUS1_PARALYSIS,
  STATUS1_POISON,
  STATUS1_SLEEP,
  STATUS1_TOXIC_COUNTER,
  STATUS1_TOXIC_POISON,
  STATUS2_CONFUSION,
  STATUS2_NIGHTMARE,
  STATUS3_HEAL_BLOCK,
  getCounter,
  setCounter,
} from './constants'

const DATA_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'data', 'v2.65beta')
const snapshot = <T,>(name: string) => JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8')) as T
const rawItems = snapshot<Array<Record<string, unknown>>>('items.json')
const itemsById = new Map(rawItems.map((i) => [i.id as string, i]))

function requireItem(id: string): SimItemData {
  const it = itemsById.get(id)
  if (!it) throw new Error(`items.json has no ${id}`)
  return {
    id,
    resolvedHoldEffect: (it.resolvedHoldEffect as string | null) ?? null,
    holdEffectStrength: (it.holdEffectStrength as number | null) ?? null,
    holdEffectType: (it.holdEffectType as string | null) ?? null,
    naturalGift: (it.naturalGift as SimItemData['naturalGift']) ?? null,
    grouping: (it.grouping as string | null) ?? null,
  }
}

// Fail loudly if the snapshot's item values these hand-derived numbers depend on drift.
const SITRUS = requireItem('ITEM_SITRUS_BERRY')
if (SITRUS.resolvedHoldEffect !== 'HOLD_EFFECT_RESTORE_PCT_HP' || SITRUS.holdEffectStrength !== 25 || SITRUS.grouping !== 'POCKET_BERRIES') {
  throw new Error('ITEM_SITRUS_BERRY no longer resolves to RESTORE_PCT_HP / 25 / POCKET_BERRIES')
}
const ORAN = requireItem('ITEM_ORAN_BERRY')
if (ORAN.resolvedHoldEffect !== 'HOLD_EFFECT_RESTORE_HP' || ORAN.holdEffectStrength !== 10 || ORAN.grouping !== 'POCKET_BERRIES') {
  throw new Error('ITEM_ORAN_BERRY no longer resolves to RESTORE_HP / 10 / POCKET_BERRIES')
}
if (requireItem('ITEM_CHERI_BERRY').resolvedHoldEffect !== 'HOLD_EFFECT_CURE_PAR') throw new Error('ITEM_CHERI_BERRY changed')
if (requireItem('ITEM_WHITE_HERB').resolvedHoldEffect !== 'HOLD_EFFECT_RESTORE_STATS') throw new Error('ITEM_WHITE_HERB changed')

const DATA_CONTEXT: SimDataContext = {
  species: () => undefined,
  item: (id) => (itemsById.has(id) ? requireItem(id) : undefined),
  move: () => undefined,
}
const RATIOS: [number, number][] = [
  [2, 8], [2, 7], [2, 6], [2, 5], [2, 4], [2, 3], [1, 1], [3, 2], [4, 2], [5, 2], [6, 2], [7, 2], [8, 2],
]

function groundingFor(state: BattleState): GroundingContext {
  return {
    holdEffectOf: (id: number) => {
      const itemId = state.battlers[id]?.mon.itemId
      return itemId ? (DATA_CONTEXT.item(itemId)?.resolvedHoldEffect ?? null) : null
    },
    monotypeChampType: null,
    isCluelessOnField: false,
    attackerHasMoldBreaker: false,
  }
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

interface Spec {
  hp?: number
  maxHp?: number
  itemId?: string | null
  status1?: number
  status2?: number
  ability?: string | null
}

function battle(specs: [Spec, Spec], playerParty?: SimPartyMon[], opponentParty?: SimPartyMon[]): BattleState {
  const rng: RandomSource = { random16: () => 0 }
  return createBattleState({
    battlers: specs.map((s, i) =>
      createBattlerState(
        i,
        mon({
          hp: s.hp ?? 100,
          maxHp: s.maxHp ?? 100,
          itemId: s.itemId ?? null,
          status1: s.status1 ?? 0,
          status2: s.status2 ?? 0,
          abilities: { ability: s.ability ?? null, innates: [null, null, null] },
        }),
        0,
      ),
    ),
    rng,
    playerParty,
    opponentParty,
  })
}

function endTurn(state: BattleState) {
  return runEndTurnEffects(state, [0, 1], DATA_CONTEXT, { grounding: groundingFor(state), statStageRatios: RATIOS })
}

const noItemsGap = (unmodelled: string[]) => unmodelled.some((m) => m.includes('ENDTURN_ITEMS'))

// ---------------------------------------------------------------------------
// 1. Sitrus Berry (HOLD_EFFECT_RESTORE_PCT_HP, battle_util.c:5636-5638)
// ---------------------------------------------------------------------------
describe('End-turn Sitrus Berry (HOLD_EFFECT_RESTORE_PCT_HP)', () => {
  it('at 40/100 HP heals floor(100*25/100) = 25, removes the item, syncs party HP and emits no gap', () => {
    const state = battle([{ hp: 40, maxHp: 100, itemId: 'ITEM_SITRUS_BERRY' }, {}], [partyMon({ hp: 40, maxHp: 100 })], [partyMon()])
    const out = endTurn(state)
    // ItemHealHp (:5311-5320): (maxHP * 25 / 100) = 25; 40 + 25 = 65.
    expect(state.battlers[0]!.mon.hp).toBe(65)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
    expect(state.sides[0].party[0]!.hp).toBe(65)
    expect(noItemsGap(out.unmodelled)).toBe(false)
  })

  it('at exactly maxHP/2 (50/100) still eats the berry (hp <= maxHP / 2, :5154)', () => {
    const state = battle([{ hp: 50, maxHp: 100, itemId: 'ITEM_SITRUS_BERRY' }, {}])
    endTurn(state)
    expect(state.battlers[0]!.mon.hp).toBe(75)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
  })

  it('negative: 51/100 HP is above the threshold and keeps the item', () => {
    const state = battle([{ hp: 51, maxHp: 100, itemId: 'ITEM_SITRUS_BERRY' }, {}])
    const out = endTurn(state)
    expect(state.battlers[0]!.mon.hp).toBe(51)
    expect(state.battlers[0]!.mon.itemId).toBe('ITEM_SITRUS_BERRY')
    expect(noItemsGap(out.unmodelled)).toBe(false)
  })

  it('caps the heal at maxHP: Oran at 5/10 heals 10 but stops at 10', () => {
    const state = battle([{ hp: 5, maxHp: 10, itemId: 'ITEM_ORAN_BERRY' }, {}])
    endTurn(state)
    expect(state.battlers[0]!.mon.hp).toBe(10)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 2. Ripen doubles the heal (ItemHealHp, :5318-5319)
// ---------------------------------------------------------------------------
describe('End-turn Sitrus Berry with Ripen', () => {
  it('heals 2x: 40/100 -> 40 + 50 = 90 and consumes the berry', () => {
    const state = battle([{ hp: 40, maxHp: 100, itemId: 'ITEM_SITRUS_BERRY', ability: 'ABILITY_RIPEN' }, {}])
    endTurn(state)
    expect(state.battlers[0]!.mon.hp).toBe(90)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
  })

  it('negative: Ripen only doubles berries -- Berry Juice (POCKET_MEDICINE) heals its plain 20', () => {
    // Berry Juice: HOLD_EFFECT_RESTORE_HP, holdEffectStrength 20, grouping POCKET_MEDICINE.
    const state = battle([{ hp: 40, maxHp: 100, itemId: 'ITEM_BERRY_JUICE', ability: 'ABILITY_RIPEN' }, {}])
    endTurn(state)
    expect(state.battlers[0]!.mon.hp).toBe(60)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 3. Threshold timing: ITEMS1 runs before BURN/POISON chip
// ---------------------------------------------------------------------------
describe('End-turn Sitrus threshold and ordering', () => {
  it('at 60% HP no heal and the item is kept; burn chip (6) runs after ITEMS', () => {
    const state = battle([{ hp: 60, maxHp: 100, itemId: 'ITEM_SITRUS_BERRY', status1: STATUS1_BURN }, {}])
    const out = endTurn(state)
    // 60 > floor(100/2) so ITEMS1 leaves the berry; ENDTURN_BURN (:2573) then does 100/16 = 6.
    expect(state.battlers[0]!.mon.hp).toBe(54)
    expect(state.battlers[0]!.mon.itemId).toBe('ITEM_SITRUS_BERRY')
    expect(noItemsGap(out.unmodelled)).toBe(false)
  })

  it('burn chip taking the holder to exactly half does not eat the berry this turn -- it waits for next turn', () => {
    // maxHp 10, hp 6 (60%): burn minimum-1 chip (10/16 = 0 -> 1) leaves 5 = maxHp/2.
    const state = battle([{ hp: 6, maxHp: 10, itemId: 'ITEM_SITRUS_BERRY', status1: STATUS1_BURN }, {}])
    endTurn(state)
    expect(state.battlers[0]!.mon.hp).toBe(5)
    expect(state.battlers[0]!.mon.itemId).toBe('ITEM_SITRUS_BERRY')

    // Next turn ITEMS1 sees 5 <= 5: heals floor(10*25/100) = 2 -> 7, then burn 1 -> 6.
    endTurn(state)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
    expect(state.battlers[0]!.mon.hp).toBe(6)
  })
})

// ---------------------------------------------------------------------------
// 4. Unnerve blocks berry consumption (HasEnoughHpToEatBerry, :5151-5152)
// ---------------------------------------------------------------------------
describe('End-turn berries vs Unnerve', () => {
  it('opposing Unnerve blocks the Sitrus heal and keeps the item', () => {
    const state = battle([{ hp: 40, maxHp: 100, itemId: 'ITEM_SITRUS_BERRY' }, { ability: 'ABILITY_UNNERVE' }])
    const out = endTurn(state)
    expect(state.battlers[0]!.mon.hp).toBe(40)
    expect(state.battlers[0]!.mon.itemId).toBe('ITEM_SITRUS_BERRY')
    expect(noItemsGap(out.unmodelled)).toBe(false)
  })

  it('opposing Unnerve blocks a status cure (Cheri Berry) too', () => {
    const state = battle(
      [{ itemId: 'ITEM_CHERI_BERRY', status1: STATUS1_PARALYSIS }, { ability: 'ABILITY_UNNERVE' }],
      [partyMon({ status1: STATUS1_PARALYSIS })],
      [partyMon()],
    )
    endTurn(state)
    expect(state.battlers[0]!.mon.status1).toBe(STATUS1_PARALYSIS)
    expect(state.battlers[0]!.mon.itemId).toBe('ITEM_CHERI_BERRY')
    expect(state.sides[0].party[0]!.status1).toBe(STATUS1_PARALYSIS)
  })
})

// ---------------------------------------------------------------------------
// 5. Status-cure berries (battle_util.c:5759-5802)
// ---------------------------------------------------------------------------
describe('End-turn status-cure berries', () => {
  it('Cheri Berry cures paralysis, removes the item and clears the party slot status1', () => {
    const state = battle(
      [{ itemId: 'ITEM_CHERI_BERRY', status1: STATUS1_PARALYSIS }, {}],
      [partyMon({ status1: STATUS1_PARALYSIS })],
      [partyMon()],
    )
    const out = endTurn(state)
    expect(state.battlers[0]!.mon.status1).toBe(0)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
    expect(state.sides[0].party[0]!.status1).toBe(0)
    expect(noItemsGap(out.unmodelled)).toBe(false)
  })

  it('negative: Cheri Berry with no paralysis stays in the bag', () => {
    const state = battle([{ itemId: 'ITEM_CHERI_BERRY' }, {}])
    endTurn(state)
    expect(state.battlers[0]!.mon.itemId).toBe('ITEM_CHERI_BERRY')
  })

  it('Pecha Berry cures poison and clears the toxic counter (:5766-5772)', () => {
    const status1 = setCounter(STATUS1_TOXIC_POISON, STATUS1_TOXIC_COUNTER, 3)
    const state = battle([{ itemId: 'ITEM_PECHA_BERRY', status1 }, {}], [partyMon({ status1 })], [partyMon()])
    endTurn(state)
    // ENDTURN_BAD_POISON runs later and finds no poison bits left to damage.
    expect(state.battlers[0]!.mon.status1).toBe(0)
    expect(getCounter(state.battlers[0]!.mon.status1, STATUS1_TOXIC_COUNTER)).toBe(0)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
    expect(state.sides[0].party[0]!.status1).toBe(0)
  })

  it('Rawst Berry cures burn before ENDTURN_BURN would damage', () => {
    const state = battle(
      [{ itemId: 'ITEM_RAWST_BERRY', status1: STATUS1_BURN }, {}],
      [partyMon({ status1: STATUS1_BURN })],
      [partyMon()],
    )
    endTurn(state)
    expect(state.battlers[0]!.mon.status1).toBe(0)
    expect(state.battlers[0]!.mon.hp).toBe(100)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
    expect(state.sides[0].party[0]!.status1).toBe(0)
  })

  it('Aspear Berry cures frostbite (:5780-5786)', () => {
    const state = battle(
      [{ itemId: 'ITEM_ASPEAR_BERRY', status1: STATUS1_FROSTBITE }, {}],
      [partyMon({ status1: STATUS1_FROSTBITE })],
      [partyMon()],
    )
    endTurn(state)
    expect(state.battlers[0]!.mon.status1).toBe(0)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
    expect(state.sides[0].party[0]!.status1).toBe(0)
  })

  it('Chesto Berry cures sleep and clears Nightmare (:5787-5794)', () => {
    const state = battle(
      [{ itemId: 'ITEM_CHESTO_BERRY', status1: STATUS1_SLEEP, status2: STATUS2_NIGHTMARE }, {}],
      [partyMon({ status1: STATUS1_SLEEP })],
      [partyMon()],
    )
    endTurn(state)
    expect(state.battlers[0]!.mon.status1 & STATUS1_SLEEP).toBe(0)
    expect(state.battlers[0]!.mon.status2 & STATUS2_NIGHTMARE).toBe(0)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
    expect(state.sides[0].party[0]!.status1).toBe(0)
  })

  it('Persim Berry cures confusion (:5795-5802) without touching status1', () => {
    const state = battle([{ itemId: 'ITEM_PERSIM_BERRY', status2: STATUS2_CONFUSION }, {}])
    endTurn(state)
    expect(state.battlers[0]!.mon.status2 & STATUS2_CONFUSION).toBe(0)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
  })

  it('negative: Rawst Berry does not cure paralysis', () => {
    const state = battle([{ itemId: 'ITEM_RAWST_BERRY', status1: STATUS1_PARALYSIS }, {}])
    endTurn(state)
    expect(state.battlers[0]!.mon.status1).toBe(STATUS1_PARALYSIS)
    expect(state.battlers[0]!.mon.itemId).toBe('ITEM_RAWST_BERRY')
  })

  it('negative: poison cure leaves an unrelated status bit alone', () => {
    // C clears only STATUS1_POISON_ANY | STATUS1_TOXIC_COUNTER (:5768).
    const state = battle([{ itemId: 'ITEM_PECHA_BERRY', status1: STATUS1_POISON | STATUS1_BURN }, {}])
    endTurn(state)
    expect(state.battlers[0]!.mon.status1).toBe(STATUS1_BURN)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 6. White Herb (HOLD_EFFECT_RESTORE_STATS, battle_util.c:5679-5693)
// ---------------------------------------------------------------------------
describe('End-turn White Herb', () => {
  it('restores a lowered Def stage to 6 and removes the item', () => {
    const state = battle([{ itemId: 'ITEM_WHITE_HERB' }, {}])
    state.battlers[0]!.mon.statStages[STAT_DEF] = DEFAULT_STAT_STAGE - 1
    const out = endTurn(state)
    expect(state.battlers[0]!.mon.statStages[STAT_DEF]).toBe(DEFAULT_STAT_STAGE)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
    expect(noItemsGap(out.unmodelled)).toBe(false)
  })

  it('negative: no lowered stage -- White Herb is not consumed', () => {
    const state = battle([{ itemId: 'ITEM_WHITE_HERB' }, {}])
    endTurn(state)
    expect(state.battlers[0]!.mon.itemId).toBe('ITEM_WHITE_HERB')
  })

  it('negative: Unnerve blocks the stat restore and keeps the item', () => {
    const state = battle([{ itemId: 'ITEM_WHITE_HERB' }, { ability: 'ABILITY_UNNERVE' }])
    state.battlers[0]!.mon.statStages[STAT_DEF] = DEFAULT_STAT_STAGE - 1
    endTurn(state)
    expect(state.battlers[0]!.mon.statStages[STAT_DEF]).toBe(DEFAULT_STAT_STAGE - 1)
    expect(state.battlers[0]!.mon.itemId).toBe('ITEM_WHITE_HERB')
  })
})

// ---------------------------------------------------------------------------
// 7. Oran Berry (HOLD_EFFECT_RESTORE_HP, flat 10) and unported effects still gap
// ---------------------------------------------------------------------------
describe('End-turn Oran Berry and the remaining gapped hold effects', () => {
  it('Oran Berry at 40/100 heals 10 and is consumed', () => {
    const state = battle([{ hp: 40, maxHp: 100, itemId: 'ITEM_ORAN_BERRY' }, {}])
    const out = endTurn(state)
    expect(state.battlers[0]!.mon.hp).toBe(50)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
    expect(noItemsGap(out.unmodelled)).toBe(false)
  })

  it('Oran Berry with Ripen heals 20', () => {
    const state = battle([{ hp: 40, maxHp: 100, itemId: 'ITEM_ORAN_BERRY', ability: 'ABILITY_RIPEN' }, {}])
    endTurn(state)
    expect(state.battlers[0]!.mon.hp).toBe(60)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
  })

  it('negative: Heal Block stops the berry heal and keeps the item (CanBattlerHeal, :5312)', () => {
    const state = battle([{ hp: 40, maxHp: 100, itemId: 'ITEM_SITRUS_BERRY' }, {}])
    state.battlers[0]!.statuses3 |= STATUS3_HEAL_BLOCK
    endTurn(state)
    expect(state.battlers[0]!.mon.hp).toBe(40)
    expect(state.battlers[0]!.mon.itemId).toBe('ITEM_SITRUS_BERRY')
  })

  it('negative: an unported case-1 hold effect (Salac) still emits the ENDTURN_ITEMS gap', () => {
    const state = battle([{ hp: 40, maxHp: 100, itemId: 'ITEM_SALAC_BERRY' }, {}])
    const out = endTurn(state)
    expect(noItemsGap(out.unmodelled)).toBe(true)
    expect(state.battlers[0]!.mon.itemId).toBe('ITEM_SALAC_BERRY')
  })
})
