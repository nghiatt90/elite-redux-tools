/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Sturdy / Immovable Object hang-on at full HP (Cmd_adjustdamage, src/battle_script_commands.c:1645-1676).
//
// The C only reaches the hang-on block when the target's HP is <= the incoming damage (:1637),
// then:
//   else if (holdEffect == HOLD_EFFECT_FOCUS_SASH && ... && BATTLER_MAX_HP(target)) { focusSashed }
//   else {
//       if (BATTLER_HAS_ABILITY(target, ABILITY_STURDY) && BATTLER_MAX_HP(target)) ...
//       else if (BATTLER_HAS_ABILITY(target, ABILITY_IMMOVABLE_OBJECT) && BATTLER_MAX_HP(target)) ...
//   }
// BATTLER_MAX_HP is hp == maxHP (include/battle.h:749); BATTLER_HAS_ABILITY passes
// checkMoldBreaker = TRUE (include/battle_util.h:73). src/abilities.cc:560-562 marks
// ABILITY_STURDY breakable; :9645-9647 leaves ABILITY_IMMOVABLE_OBJECT non-breakable.
// The surviving damage is clipped to hp - 1 (:1678).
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
const MOVE_DOUBLE_KICK = requireMove('MOVE_DOUBLE_KICK')

const ABILITY_STURDY = requireAbility('ABILITY_STURDY')
const ABILITY_IMMOVABLE_OBJECT = requireAbility('ABILITY_IMMOVABLE_OBJECT')
const ABILITY_MOLD_BREAKER = requireAbility('ABILITY_MOLD_BREAKER')

requireItem('ITEM_FOCUS_SASH')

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
    moves?: SimBattleMon['moves']
    pp?: SimBattleMon['pp']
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
          moves: s.moves ?? ['MOVE_TACKLE', null, null, null],
          pp: s.pp ?? [35, 0, 0, 0],
          itemId: s.itemId ?? null,
        }),
        0,
      ),
    ),
    rng,
  })
}

function countingRng(): RandomSource & { calls: number } {
  const r = {
    calls: 0,
    random16: () => {
      r.calls++
      return 0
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

const lethalHit: DamageResolver = {
  resolve: () => ({ targetDamage: 150, attackerDamage: null, unmodelled: [], hpDealt: 150 }),
}

describe('Sturdy / Immovable Object hang-on', () => {
  it('full-HP target with ABILITY_STURDY hit for >= its HP ends at 1 HP', () => {
    const state = battle(
      [{ spe: 100 }, { spe: 50, hp: 100, maxHp: 100, abilities: { ability: ABILITY_STURDY, innates: [null, null, null] } }],
      countingRng(),
    )

    const out = executeTurn(state, [useMove(1, MOVE_TACKLE), null], testDeps(state, lethalHit))
    const defender = state.battlers[1]!
    // C :1678 clips gBattleMoveDamage to gBattleMons[target].hp - 1 = 99.
    expect(defender.mon.hp).toBe(1)
    expect(out.actions[0]!.targetDamage).toBe(99)
  })

  it('the same target at hp = maxHp - 1 faints (BATTLER_MAX_HP is false)', () => {
    const state = battle(
      [{ spe: 100 }, { spe: 50, hp: 99, maxHp: 100, abilities: { ability: ABILITY_STURDY, innates: [null, null, null] } }],
      countingRng(),
    )

    const out = executeTurn(state, [useMove(1, MOVE_TACKLE), null], testDeps(state, lethalHit))
    const defender = state.battlers[1]!
    expect(defender.mon.hp).toBe(0)
    expect(out.actions[0]!.targetDamage).toBe(150)
  })

  it('an ABILITY_MOLD_BREAKER attacker KOs the full-HP Sturdy target (Sturdy is breakable)', () => {
    const state = battle(
      [
        { spe: 100, abilities: { ability: ABILITY_MOLD_BREAKER, innates: [null, null, null] } },
        { spe: 50, hp: 100, maxHp: 100, abilities: { ability: ABILITY_STURDY, innates: [null, null, null] } },
      ],
      countingRng(),
    )

    const out = executeTurn(state, [useMove(1, MOVE_TACKLE), null], testDeps(state, lethalHit))
    const defender = state.battlers[1]!
    expect(defender.mon.hp).toBe(0)
    expect(out.actions[0]!.targetDamage).toBe(150)
  })

  it('full-HP ABILITY_IMMOVABLE_OBJECT target survives at 1 HP even vs a Mold Breaker attacker', () => {
    const state = battle(
      [
        { spe: 100, abilities: { ability: ABILITY_MOLD_BREAKER, innates: [null, null, null] } },
        { spe: 50, hp: 100, maxHp: 100, abilities: { ability: ABILITY_IMMOVABLE_OBJECT, innates: [null, null, null] } },
      ],
      countingRng(),
    )

    const out = executeTurn(state, [useMove(1, MOVE_TACKLE), null], testDeps(state, lethalHit))
    const defender = state.battlers[1]!
    expect(defender.mon.hp).toBe(1)
    expect(out.actions[0]!.targetDamage).toBe(99)
  })

  it('a 2-hit move KOs a full-HP Sturdy target (hit 1 is clipped, hit 2 sees hp < maxHp)', () => {
    const state = battle(
      [
        { spe: 100, moves: ['MOVE_DOUBLE_KICK', null, null, null], pp: [20, 0, 0, 0] },
        { spe: 50, hp: 100, maxHp: 100, abilities: { ability: ABILITY_STURDY, innates: [null, null, null] } },
      ],
      countingRng(),
    )

    executeTurn(state, [useMove(1, MOVE_DOUBLE_KICK), null], testDeps(state, lethalHit))
    const defender = state.battlers[1]!
    expect(defender.mon.hp).toBe(0)
  })

  it('Sturdy target holding a Focus Sash: Sash takes precedence and is consumed, HP 1', () => {
    const state = battle(
      [
        { spe: 100 },
        {
          spe: 50,
          hp: 100,
          maxHp: 100,
          itemId: 'ITEM_FOCUS_SASH',
          abilities: { ability: ABILITY_STURDY, innates: [null, null, null] },
        },
      ],
      countingRng(),
    )

    const out = executeTurn(state, [useMove(1, MOVE_TACKLE), null], testDeps(state, lethalHit))
    const defender = state.battlers[1]!
    expect(defender.mon.hp).toBe(1)
    expect(defender.mon.itemId).toBeNull()
    expect(out.actions[0]!.targetDamage).toBe(99)
  })
})
