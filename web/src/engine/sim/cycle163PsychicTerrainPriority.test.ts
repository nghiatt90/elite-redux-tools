/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 163: CANCELLER_PSYCHIC_TERRAIN (src/battle_util.c:3542-3551).
// Cancels an opposing-side priority move (> 0) aimed at a target affected by
// Psychic Terrain (IsBattlerTerrainAffected, battle_util.c:4901-4929).
// BattleScript_MoveUsedPsychicTerrainPrevents (data/battle_scripts_1.s:10143-10146)
// has no attackstring and no ppreduce, so no PP is spent and no accuracy roll occurs.
import { describe, expect, it } from 'vitest'

import { createBattleState, createBattlerState } from './create'
import { STATUS_FIELD_PSYCHIC_TERRAIN } from './constants'
import { loadSimData } from './driver/loadSimData'
import { groundingFor } from './driver/session'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import type { ChosenAction, TurnOrderMoveView } from './turnOrder'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'
import type { DamageResolver, TurnLoopDeps, TurnOutcome } from './turn'
import { executeTurn } from './turn'

const simData = loadSimData()
const DATA_CONTEXT = simData.dataContext
const RATIOS = simData.statStageRatios
const TURN_ORDER = NEUTRAL_TURN_ORDER_CONTEXT

const noAbility: SimBattleMon['abilities'] = { ability: null, innates: [null, null, null] }

function monFor(speciesId: string, overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  const s = simData.speciesById.get(speciesId) as { types: string[] } | undefined
  if (!s) throw new Error(`species.json has no ${speciesId}`)
  const types = s.types.map((t) => t.replace(/^TYPE_/, ''))
  return {
    speciesId,
    rawStats: { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 100 },
    moves: ['MOVE_TACKLE', null, null, null],
    pp: [20, 0, 0, 0],
    hp: 100,
    maxHp: 100,
    itemId: null,
    statStages: [],
    types: [types[0] ?? 'MYSTERY', types[1] ?? 'MYSTERY', types[2] ?? 'MYSTERY'],
    level: 50,
    nature: 'NATURE_HARDY',
    hiddenPowerType: null,
    speedDown: false,
    abilities: noAbility,
    gender: 'MALE',
    status1: 0,
    status2: 0,
    ...overrides,
  }
}

/** Every draw is 0 (accuracy always hits); `calls` counts draws. */
function countRng(): RandomSource & { calls: number } {
  const rng = {
    calls: 0,
    random16: () => {
      rng.calls++
      return 0
    },
  }
  return rng
}

function battle(a: SimBattleMon, b: SimBattleMon, rng: RandomSource): BattleState {
  return createBattleState({
    battlers: [createBattlerState(0, a, 0), createBattlerState(1, b, 0)],
    rng,
  })
}

function useMove(target: number, moveId: string): ChosenAction {
  const m = DATA_CONTEXT.move(moveId)
  if (!m) throw new Error(`moves.json has no ${moveId}`)
  const view: TurnOrderMoveView = {
    id: m.id,
    priority: m.priority ?? 0,
    effect: m.effect,
    isStatus: m.split === 'STATUS',
    resolvedType: m.type ?? 'NORMAL',
    power: m.power,
    flags: m.flags,
    split: m.split ?? 'PHYSICAL',
    hasStrongJawBoostFlag: false,
    isKeenEdge: false,
    naturalGiftPriority: 0,
    isGrassyTerrainAffected: false,
    myceliumMightAffected: false,
  }
  return { action: 'USE_MOVE', moveToBeUsed: view, chosenMove: view, target }
}

function loopDeps(state: BattleState, damage: DamageResolver): TurnLoopDeps {
  return {
    turnOrder: TURN_ORDER,
    grounding: groundingFor(simData, state),
    damage,
    statStageRatios: RATIOS,
    dataContext: DATA_CONTEXT,
    hazardTypes: { typeChart: simData.typeChart, inverseTypeChart: simData.inverseTypeChart, inverseBattle: false },
  }
}

const fixedDamage = (dmg: number): DamageResolver => ({
  resolve: () => ({
    targetDamage: dmg,
    attackerDamage: null,
    unmodelled: [],
    isCriticalHit: false,
    berryReduced: false,
    isSuperEffective: false,
  }),
})

const actionOf = (out: TurnOutcome, battlerId: number) => out.actions.find((a) => a.battlerId === battlerId)
const ppOf = (state: BattleState, battlerId = 0) => state.battlers[battlerId]!.mon.pp[0]

describe('cycle 163 - CANCELLER_PSYCHIC_TERRAIN (battle_util.c:3542-3551)', () => {
  it('cancels opposing priority move against a grounded target with no PP spent and no RNG draws', () => {
    const rng = countRng()
    const attacker = monFor('SPECIES_MUDKIP', {
      rawStats: { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 200 },
      moves: ['MOVE_QUICK_ATTACK', null, null, null],
      pp: [20, 0, 0, 0],
    })
    const defender = monFor('SPECIES_MUDKIP')
    const state = battle(attacker, defender, rng)
    state.field.statuses |= STATUS_FIELD_PSYCHIC_TERRAIN

    const out = executeTurn(state, [useMove(1, 'MOVE_QUICK_ATTACK'), null], loopDeps(state, fixedDamage(40)))
    const action = actionOf(out, 0)!
    expect(action.cancelledBy).toBe('PSYCHIC_TERRAIN')
    expect(action.targetDamage).toBeNull()
    expect(action.missed).toBe(false) // BattleScript_MoveUsedPsychicTerrainPrevents (:10143-10146)
    expect(state.battlers[1]!.mon.hp).toBe(100) // no damage
    expect(ppOf(state, 0)).toBe(20) // no ppreduce in BattleScript_MoveUsedPsychicTerrainPrevents
    expect(rng.calls).toBe(0) // canceller runs before accuracy roll
  })

  it('does not cancel a priority-0 move (MOVE_TACKLE)', () => {
    const rng = countRng()
    const attacker = monFor('SPECIES_MUDKIP', {
      moves: ['MOVE_TACKLE', null, null, null],
      pp: [20, 0, 0, 0],
    })
    const defender = monFor('SPECIES_MUDKIP')
    const state = battle(attacker, defender, rng)
    state.field.statuses |= STATUS_FIELD_PSYCHIC_TERRAIN

    const out = executeTurn(state, [useMove(1, 'MOVE_TACKLE'), null], loopDeps(state, fixedDamage(40)))
    const action = actionOf(out, 0)!
    expect(action.cancelledBy).toBeNull()
    expect(action.targetDamage).toBe(40)
    expect(state.battlers[1]!.mon.hp).toBe(60)
    expect(ppOf(state, 0)).toBe(19)
  })

  it('does not cancel a priority move when the target is airborne (SPECIES_PIDGEY)', () => {
    const rng = countRng()
    const attacker = monFor('SPECIES_MUDKIP', {
      rawStats: { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 200 },
      moves: ['MOVE_QUICK_ATTACK', null, null, null],
      pp: [20, 0, 0, 0],
    })
    const defender = monFor('SPECIES_PIDGEY') // TYPE_NORMAL / TYPE_FLYING -> not grounded
    const state = battle(attacker, defender, rng)
    state.field.statuses |= STATUS_FIELD_PSYCHIC_TERRAIN

    const out = executeTurn(state, [useMove(1, 'MOVE_QUICK_ATTACK'), null], loopDeps(state, fixedDamage(40)))
    const action = actionOf(out, 0)!
    expect(action.cancelledBy).toBeNull()
    expect(action.targetDamage).toBe(40)
    expect(state.battlers[1]!.mon.hp).toBe(60)
    expect(ppOf(state, 0)).toBe(19)
  })

  it('does not cancel a priority move when Psychic Terrain is not active', () => {
    const rng = countRng()
    const attacker = monFor('SPECIES_MUDKIP', {
      rawStats: { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 200 },
      moves: ['MOVE_QUICK_ATTACK', null, null, null],
      pp: [20, 0, 0, 0],
    })
    const defender = monFor('SPECIES_MUDKIP')
    const state = battle(attacker, defender, rng)

    const out = executeTurn(state, [useMove(1, 'MOVE_QUICK_ATTACK'), null], loopDeps(state, fixedDamage(40)))
    const action = actionOf(out, 0)!
    expect(action.cancelledBy).toBeNull()
    expect(action.targetDamage).toBe(40)
    expect(state.battlers[1]!.mon.hp).toBe(60)
    expect(ppOf(state, 0)).toBe(19)
  })
})
