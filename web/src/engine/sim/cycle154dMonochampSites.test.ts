/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createBattleState, createBattlerState } from './create'
import { STATUS_FIELD_TRICK_ROOM } from './constants'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import { NEUTRAL_TURN_ORDER_CONTEXT, type ChosenAction, type TurnOrderMoveView } from './turnOrder'
import { buildTurnOrderContext, executeTurn, type DamageResolver, type TurnLoopDeps } from './turn'
import type { GroundingContext } from './grounding'
import type { SimDataContext, SimMoveData } from './dataContext'

// The FLYING Monotype Champion clause of IsTrickRoomActive:
// battle_util.c:8671-8678 -- `if (IsAbilityOnField(ABILITY_CLUELESS) ||
// getMonotypeChampType() == TYPE_FLYING) return FALSE;` runs BEFORE the
// `gFieldStatuses & STATUS_FIELD_TRICK_ROOM` test, so a set Trick Room is
// inert against a Flying champion. web/src/engine/sim/turn.ts:673-676 is the
// sim port (buildTurnOrderContext's isTrickRoomActive getter), and
// turnOrder.ts:543 applies the `~speed & 0xffff` inversion when it is true.

const DATA_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'data', 'v2.65beta')
const snapshot = <T,>(name: string) => JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8')) as T
const rawMoves = snapshot<Array<Record<string, unknown>>>('moves.json')
const movesById = new Map(rawMoves.map((move) => [move.id as string, move]))

function requireMove(id: string): SimMoveData {
  const move = movesById.get(id)
  if (!move) throw new Error(`moves.json has no ${id}`)
  return {
    id,
    power: move.power as number,
    type: move.type as string | null,
    split: move.split as SimMoveData['split'],
    effect: move.effect as string | null,
    target: move.target as string | undefined,
    priority: move.priority as number | undefined,
    flags: (move.flags as Record<string, true>) ?? {},
    accuracy: move.accuracy as number,
    hitsAir: move.hitsAir as SimMoveData['hitsAir'],
  }
}

const MOVE_TACKLE = requireMove('MOVE_TACKLE')

const RATIOS: [number, number][] = [
  [2, 8], [2, 7], [2, 6], [2, 5], [2, 4], [2, 3], [1, 1], [3, 2], [4, 2], [5, 2], [6, 2], [7, 2], [8, 2],
]

const GROUNDING: GroundingContext = {
  holdEffectOf: () => null,
  monotypeChampType: null,
  isCluelessOnField: false,
  attackerHasMoldBreaker: false,
}

/** The positive setup: a Flying champion in the driver's grounding feed. */
const FLYING_GROUNDING: GroundingContext = { ...GROUNDING, monotypeChampType: 'FLYING' }
/** The negative setup: no champion, so the field flag alone decides. */
const NULL_GROUNDING: GroundingContext = { ...GROUNDING, monotypeChampType: null }

const DATA_CONTEXT: SimDataContext = {
  species: () => undefined,
  item: () => undefined,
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

function battle(specs: { spe: number }[], rng: RandomSource): BattleState {
  return createBattleState({
    battlers: specs.map((spec, i) =>
      createBattlerState(
        i,
        mon({ rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: spec.spe } }),
        0,
      ),
    ),
    rng,
  })
}

function scriptedRng(): RandomSource {
  return { random16: () => 0 }
}

function useMove(target: number, move: SimMoveData): ChosenAction {
  const view: TurnOrderMoveView = {
    id: move.id,
    priority: move.priority ?? 0,
    effect: move.effect,
    isStatus: move.split === 'STATUS',
    resolvedType: move.type ?? 'NORMAL',
    power: move.power,
    flags: move.flags,
    split: move.split ?? 'STATUS',
    hasStrongJawBoostFlag: false,
    isKeenEdge: false,
    naturalGiftPriority: 0,
    isGrassyTerrainAffected: false,
    myceliumMightAffected: false,
  }
  return { action: 'USE_MOVE', moveToBeUsed: view, chosenMove: view, target }
}

/** A resolver dealing a fixed amount to the target, so HP records who was hit. */
function fixedDamage(amount: number): DamageResolver {
  return { resolve: () => ({ targetDamage: amount, attackerDamage: null, unmodelled: [] }) }
}

function testDeps(grounding: GroundingContext, damage: DamageResolver): TurnLoopDeps {
  const { isBattlerGrounded: _dropped, ...rest } = NEUTRAL_TURN_ORDER_CONTEXT
  return {
    turnOrder: rest,
    grounding,
    damage,
    statStageRatios: RATIOS,
    dataContext: DATA_CONTEXT,
  }
}

describe('cycle 154d FLYING champion suppresses Trick Room (battle_util.c:8672)', () => {
  it('a FLYING champion makes a set Trick Room inert, so the faster battler 1 moves first', () => {
    // battle_util.c:8671-8673 -- the FLYING check returns FALSE before the
    // STATUS_FIELD_TRICK_ROOM bit is read.
    const state = battle([{ spe: 50 }, { spe: 100 }], scriptedRng())
    state.field.statuses = STATUS_FIELD_TRICK_ROOM
    const deps = testDeps(FLYING_GROUNDING, fixedDamage(10))
    expect(buildTurnOrderContext(state, deps).isTrickRoomActive).toBe(false)

    const out = executeTurn(state, [useMove(1, MOVE_TACKLE), useMove(0, MOVE_TACKLE)], deps)
    // Battler 1 is faster (100 vs 50) and stays first: no inversion ran.
    expect(out.order.battlerByTurnOrder).toEqual([1, 0])
    expect(out.actions.map((action) => action.battlerId)).toEqual([1, 0])
    expect(out.actions[0]!.targetId).toBe(0)
    expect(out.actions[0]!.targetDamage).toBe(10)
    expect(state.battlers[0]!.mon.hp).toBe(90)
    expect(state.battlers[1]!.mon.hp).toBe(90)
  })

  it('without a champion Trick Room inverts Speed, so the slower battler 0 moves first', () => {
    // battle_util.c:8674 -- the STATUS_FIELD_TRICK_ROOM arm returns TRUE, and
    // turnOrder.ts:543 inverts the u16 speed (`~speed & 0xffff`).
    const state = battle([{ spe: 50 }, { spe: 100 }], scriptedRng())
    state.field.statuses = STATUS_FIELD_TRICK_ROOM
    const deps = testDeps(NULL_GROUNDING, fixedDamage(10))
    expect(buildTurnOrderContext(state, deps).isTrickRoomActive).toBe(true)

    const out = executeTurn(state, [useMove(1, MOVE_TACKLE), useMove(0, MOVE_TACKLE)], deps)
    expect(out.order.battlerByTurnOrder).toEqual([0, 1])
    expect(out.actions.map((action) => action.battlerId)).toEqual([0, 1])
    expect(out.actions[0]!.targetId).toBe(1)
    expect(out.actions[0]!.targetDamage).toBe(10)
    expect(state.battlers[0]!.mon.hp).toBe(90)
    expect(state.battlers[1]!.mon.hp).toBe(90)
  })
})
