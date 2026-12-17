/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Focus Band, Survivor Bias and Lucky Halo hang-on (Cmd_adjustdamage,
// src/battle_script_commands.c:1635-1686).
//
// C order:
//   if (holdEffect == HOLD_EFFECT_FOCUS_BAND && (Random() % 100) < param) focusBanded
//   else if (holdEffect == HOLD_EFFECT_FOCUS_SASH && !unnerve && maxHP) focusSashed
//   else {
//     sturdy (maxHP) / immovable (maxHP) / survivor bias (NVE only) / lucky halo (!counter)
//   }
// The clip is hp - 1 (:1673); Focus Band is not consumed (:1677-1679 reads the item only,
// BattleScript_HangedOnMsg removes only Focus Sash: data/battle_scripts_1.s:10962-10963).
// Survivor Bias is breakable (src/abilities.cc:12307-12310); Lucky Halo is not (:12312-12318).
// Lucky Halo sets its single-use counter when its message prints (:1725, :2069).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createBattleState, createBattlerState } from './create'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'
import type { DamageResolver, TurnLoopDeps } from './turn'
import { executeTurn } from './turn'
import type { GroundingContext } from './grounding'
import type { SimDataContext, SimItemData, SimMoveData } from './dataContext'
import type { TypeChart } from '../typeEffectiveness'
import type { ChosenAction, TurnOrderMoveView } from './turnOrder'

const DATA_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'data', 'v2.65beta')
const snapshot = <T,>(name: string) => JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8')) as T
const rawMoves = snapshot<Array<Record<string, unknown>>>('moves.json')
const movesById = new Map(rawMoves.map((m) => [m.id as string, m]))
const abilityIds = new Set(snapshot<Array<{ id: string }>>('abilities.json').map((a) => a.id))
const rawItems = snapshot<SimItemData[]>('items.json')
const itemsById = new Map(rawItems.map((item) => [item.id, item]))
const typeChart = snapshot<TypeChart>('types.json')
const inverseTypeChart = snapshot<TypeChart>('typesInverse.json')

function requireMove(id: string): SimMoveData {
  const m = movesById.get(id)
  if (!m) throw new Error(`moves.json has no ${id}`)
  return {
    id,
    power: m.power as number,
    type: m.type as string | null,
    split: m.split as SimMoveData['split'],
    effect: m.effect as string | null,
    flags: (m.flags as Record<string, true>) ?? {},
    accuracy: m.accuracy as number,
    hitsAir: m.hitsAir as SimMoveData['hitsAir'],
    type2: m.type2 as string | null,
    target: m.target as string,
    argument: (m.argument ?? null) as SimMoveData['argument'],
    pp: m.pp as number,
  }
}

function requireAbility(id: string): string {
  if (!abilityIds.has(id)) throw new Error(`abilities.json has no ${id}`)
  return id
}

function requireItem(id: string): SimItemData {
  const item = itemsById.get(id)
  if (!item) throw new Error(`items.json has no ${id}`)
  return item
}

const MOVE_TACKLE = requireMove('MOVE_TACKLE')

const ABILITY_SURVIVOR_BIAS = requireAbility('ABILITY_SURVIVOR_BIAS')
const ABILITY_LUCKY_HALO = requireAbility('ABILITY_LUCKY_HALO')
const ABILITY_MOLD_BREAKER = requireAbility('ABILITY_MOLD_BREAKER')

const ITEM_FOCUS_BAND = requireItem('ITEM_FOCUS_BAND')

const RATIOS: [number, number][] = [
  [2, 8], [2, 7], [2, 6], [2, 5], [2, 4], [2, 3], [1, 1], [3, 2], [4, 2], [5, 2], [6, 2], [7, 2], [8, 2],
]

const DATA_CONTEXT: SimDataContext = {
  species: () => undefined,
  item: (id) => itemsById.get(id),
  move: (id) => (movesById.has(id) ? requireMove(id) : undefined),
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
    types: ['NORMAL', 'MYSTERY', 'MYSTERY'],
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

function battle(
  specs: {
    spe?: number
    hp?: number
    maxHp?: number
    abilities?: SimBattleMon['abilities']
    itemId?: string | null
  }[],
  rng: RandomSource,
): BattleState {
  return createBattleState({
    battlers: specs.map((s, i) =>
      createBattlerState(
        i,
        mon({
          rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: s.spe ?? (i === 0 ? 100 : 50) },
          hp: s.hp ?? 100,
          maxHp: s.maxHp ?? 100,
          abilities: s.abilities ?? { ability: null, innates: [null, null, null] },
          itemId: s.itemId ?? null,
        }),
        0,
      ),
    ),
    rng,
  })
}

/** Deterministic RNG returning one fixed random16 value for every draw. */
function fixedRng(value: number): RandomSource & { calls: number } {
  const r = {
    calls: 0,
    random16: () => {
      r.calls++
      return value
    },
  }
  return r
}

function useMove(target: number, move: SimMoveData): ChosenAction {
  const view: TurnOrderMoveView = {
    id: move.id,
    priority: 0,
    effect: move.effect,
    isStatus: move.split === 'STATUS',
    resolvedType: move.type ?? 'NORMAL',
    power: move.power,
    flags: move.flags,
    split: move.split ?? 'PHYSICAL',
    hasStrongJawBoostFlag: false,
    isKeenEdge: false,
    naturalGiftPriority: 0,
    isGrassyTerrainAffected: false,
    myceliumMightAffected: false,
  }
  return { action: 'USE_MOVE', moveToBeUsed: view, chosenMove: view, target }
}

function testGrounding(state: BattleState): GroundingContext {
  return {
    holdEffectOf: (battlerId) => {
      const b = state.battlers[battlerId]
      if (!b || !b.mon.itemId) return null
      return itemsById.get(b.mon.itemId)?.resolvedHoldEffect ?? null
    },
    monotypeChampType: null,
    isCluelessOnField: false,
    attackerHasMoldBreaker: false,
  }
}

function testDeps(state: BattleState, damage: DamageResolver): TurnLoopDeps {
  const { isBattlerGrounded: _dropped, ...rest } = NEUTRAL_TURN_ORDER_CONTEXT
  return {
    turnOrder: rest,
    grounding: testGrounding(state),
    damage,
    statStageRatios: RATIOS,
    dataContext: DATA_CONTEXT,
    hazardTypes: { typeChart, inverseTypeChart, inverseBattle: false },
  }
}

function lethalHit(isNotVeryEffective = false): DamageResolver {
  return {
    resolve: () => ({ targetDamage: 150, attackerDamage: null, unmodelled: [], isNotVeryEffective }),
  }
}

describe('Survivor Bias hang-on', () => {
  it('a 50% HP Survivor Bias target survives a resisted KO-sized hit at 1 HP', () => {
    const state = battle(
      [{ spe: 100 }, { spe: 50, hp: 50, maxHp: 100, abilities: { ability: ABILITY_SURVIVOR_BIAS, innates: [null, null, null] } }],
      fixedRng(0),
    )
    const out = executeTurn(state, [useMove(1, MOVE_TACKLE), null], testDeps(state, lethalHit(true)))
    const defender = state.battlers[1]!
    expect(defender.mon.hp).toBe(1)
    expect(out.actions[0]!.targetDamage).toBe(49)
  })

  it('a neutral KO-sized hit KOs the Survivor Bias target at 50% HP', () => {
    const state = battle(
      [{ spe: 100 }, { spe: 50, hp: 50, maxHp: 100, abilities: { ability: ABILITY_SURVIVOR_BIAS, innates: [null, null, null] } }],
      fixedRng(0),
    )
    const out = executeTurn(state, [useMove(1, MOVE_TACKLE), null], testDeps(state, lethalHit(false)))
    const defender = state.battlers[1]!
    expect(defender.mon.hp).toBe(0)
    expect(out.actions[0]!.targetDamage).toBe(150)
  })

  it('a Mold Breaker attacker KOs the Survivor Bias target through a resisted hit', () => {
    const state = battle(
      [
        { spe: 100, abilities: { ability: ABILITY_MOLD_BREAKER, innates: [null, null, null] } },
        { spe: 50, hp: 50, maxHp: 100, abilities: { ability: ABILITY_SURVIVOR_BIAS, innates: [null, null, null] } },
      ],
      fixedRng(0),
    )
    const out = executeTurn(state, [useMove(1, MOVE_TACKLE), null], testDeps(state, lethalHit(true)))
    const defender = state.battlers[1]!
    expect(defender.mon.hp).toBe(0)
    expect(out.actions[0]!.targetDamage).toBe(150)
  })
})

describe('Lucky Halo hang-on', () => {
  it('survives the first KO-sized hit at 1 HP and the next KO-sized hit KOs it', () => {
    const state = battle(
      [{ spe: 100 }, { spe: 50, hp: 100, maxHp: 100, abilities: { ability: ABILITY_LUCKY_HALO, innates: [null, null, null] } }],
      fixedRng(0),
    )
    const deps = testDeps(state, lethalHit())
    const first = executeTurn(state, [useMove(1, MOVE_TACKLE), null], deps)
    const defender = state.battlers[1]!
    expect(defender.mon.hp).toBe(1)
    expect(first.actions[0]!.targetDamage).toBe(99)

    const second = executeTurn(state, [useMove(1, MOVE_TACKLE), null], deps)
    expect(defender.mon.hp).toBe(0)
    expect(second.actions[0]!.targetDamage).toBe(150)
  })

  it('a Mold Breaker attacker does NOT stop Lucky Halo (no breakable flag)', () => {
    const state = battle(
      [
        { spe: 100, abilities: { ability: ABILITY_MOLD_BREAKER, innates: [null, null, null] } },
        { spe: 50, hp: 100, maxHp: 100, abilities: { ability: ABILITY_LUCKY_HALO, innates: [null, null, null] } },
      ],
      fixedRng(0),
    )
    const out = executeTurn(state, [useMove(1, MOVE_TACKLE), null], testDeps(state, lethalHit()))
    const defender = state.battlers[1]!
    expect(defender.mon.hp).toBe(1)
    expect(out.actions[0]!.targetDamage).toBe(99)
  })
})

describe('Focus Band hang-on', () => {
  it('survives at 1 HP and keeps the item when the roll is under the item param', () => {
    // ITEM_FOCUS_BAND's holdEffectStrength is 10; Random() % 100 = 9 < 10 succeeds.
    expect(ITEM_FOCUS_BAND.holdEffectStrength).toBe(10)
    const state = battle(
      [{ spe: 100 }, { spe: 50, hp: 100, maxHp: 100, itemId: 'ITEM_FOCUS_BAND' }],
      fixedRng(9),
    )
    const out = executeTurn(state, [useMove(1, MOVE_TACKLE), null], testDeps(state, lethalHit()))
    const defender = state.battlers[1]!
    expect(defender.mon.hp).toBe(1)
    expect(defender.mon.itemId).toBe('ITEM_FOCUS_BAND')
    expect(out.actions[0]!.targetDamage).toBe(99)
  })

  it('faints when the roll is at or above the item param', () => {
    // 10 >= 10 fails.
    const state = battle(
      [{ spe: 100 }, { spe: 50, hp: 100, maxHp: 100, itemId: 'ITEM_FOCUS_BAND' }],
      fixedRng(10),
    )
    const out = executeTurn(state, [useMove(1, MOVE_TACKLE), null], testDeps(state, lethalHit()))
    const defender = state.battlers[1]!
    expect(defender.mon.hp).toBe(0)
    expect(defender.mon.itemId).toBe('ITEM_FOCUS_BAND')
    expect(out.actions[0]!.targetDamage).toBe(150)
  })
})
