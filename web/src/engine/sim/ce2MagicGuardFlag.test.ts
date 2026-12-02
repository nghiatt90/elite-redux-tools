/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// ce2: the sim's Magic Guard self-damage checks must test the `magicGuard` ability
// flag, not the literal ability id ABILITY_MAGIC_GUARD.
//
// C sources:
// - Steel Beam hit, data/battle_scripts_1.s:90-92: `jumpifabilityflag BS_ATTACKER,
//   ABILITY_ROCK_HEAD, ...` then `jumpifmagicguard BS_ATTACKER, ...` guard
//   `call BattleScript_SteelBeamSelfDamage` (dmg_1_2_attackerhp).
// - Steel Beam miss, data/battle_scripts_1.s:103-104: the same pair; Magic Guard
//   jumps to BattleScript_MoveEnd.
// - Mind Blown, data/battle_scripts_1.s:3543-3544: the same pair guards
//   `dmg_1_2_attackerhp`.
// - EFFECT_RECOIL_IF_MISS miss, data/battle_scripts_1.s:4148-4149:
//   `jumpifmagicguard BS_ATTACKER, BattleScript_PrintMoveMissed` (no Rock Head
//   check on this path).
// - `jumpifmagicguard` is BATTLER_HAS_MAGIC_GUARD = IsMagicGuardProtected,
//   battle_util.c:2384, who is `RETURN_ABILITY_IF_FLAG(battler, FALSE,
//   magicGuard)` then Magic Room, battle_util.c:8923-8928.
//
// ABILITY_IMPENETRABLE carries `flags: { magicGuard: true }`
// (web/src/engine/abilities/impl/00-flags.ts:37; src/abilities.cc:4188), so the
// C protects it exactly like ABILITY_MAGIC_GUARD.
import { describe, expect, it } from 'vitest'

import { STAT_ACC } from './constants'
import { createBattleState, createBattlerState } from './create'
import { loadSimData } from './driver/loadSimData'
import { executeTurn } from './turn'
import type { DamageResolver, TurnLoopDeps } from './turn'
import type { ChosenAction, TurnOrderMoveView } from './turnOrder'
import type { BattleState, RandomSource, SimBattleMon } from './state'

const simData = loadSimData()
const DATA_CONTEXT = simData.dataContext
const GROUNDING = simData.grounding
const RATIOS = simData.statStageRatios

const noAbility: SimBattleMon['abilities'] = { ability: null, innates: [null, null, null] }
const only = (ability: string): SimBattleMon['abilities'] => ({ ability, innates: [null, null, null] })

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

/** maxHP 100 throughout, and the resolver always lands exactly 30 on the target,
 * so the only HP change left to explain is the self-damage under test. */
const FIXED_DAMAGE: DamageResolver = {
  resolve: () => ({ targetDamage: 30, attackerDamage: null, unmodelled: [] }),
}

const LOOP_DEPS: TurnLoopDeps = {
  turnOrder: simData.turnOrder,
  grounding: GROUNDING,
  damage: FIXED_DAMAGE,
  statStageRatios: RATIOS,
  dataContext: DATA_CONTEXT,
  moveBehaviors: simData.moveBehaviors,
  hazardTypes: { typeChart: simData.typeChart, inverseTypeChart: simData.inverseTypeChart, inverseBattle: false },
}

function scriptedRng(values: number[]): RandomSource & { calls: number } {
  let idx = 0
  const r = {
    calls: 0,
    random16: () => {
      r.calls++
      const val = values[idx] ?? 0
      idx++
      return val
    },
  }
  return r
}

function battle(mon: Partial<SimBattleMon> = {}, rng: RandomSource = { random16: () => 0 }): BattleState {
  return createBattleState({
    battlers: [
      createBattlerState(0, monFor('SPECIES_MUDKIP', mon), 0),
      createBattlerState(1, monFor('SPECIES_MUDKIP'), 0),
    ],
    rng,
  })
}

function viewOf(moveId: string): TurnOrderMoveView {
  const m = DATA_CONTEXT.move(moveId)
  if (!m) throw new Error(`moves.json has no ${moveId}`)
  return {
    id: moveId,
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
}

function useMove(target: number, moveId: string): ChosenAction {
  const view = viewOf(moveId)
  return { action: 'USE_MOVE', moveToBeUsed: view, chosenMove: view, target }
}

const STEEL_BEAM_MOVES: SimBattleMon['moves'] = ['MOVE_STEEL_BEAM', null, null, null]
const STEEL_BEAM_PP: SimBattleMon['pp'] = [5, 0, 0, 0]
const MIND_BLOWN_MOVES: SimBattleMon['moves'] = ['MOVE_MIND_BLOWN', null, null, null]
const MIND_BLOWN_PP: SimBattleMon['pp'] = [5, 0, 0, 0]
const HIGH_JUMP_KICK_MOVES: SimBattleMon['moves'] = ['MOVE_HIGH_JUMP_KICK', null, null, null]
const HIGH_JUMP_KICK_PP: SimBattleMon['pp'] = [10, 0, 0, 0]

// Cmd_accuracycheck, battle_script_commands.c:1433: `Random() % 100 >= accuracy`
// is a MISS. Stage 0 (internal index, STAT_ACC) is -6, which scales a 90/100
// accuracy move to ~30, so a 99 roll misses; a 0 roll always hits.
const MISS_RNG = () => scriptedRng(Array<number>(64).fill(99))

describe('ce2 - Steel Beam self-damage uses the magicGuard flag', () => {
  it('Impenetrable (magicGuard flag) takes no self-damage on a hit', () => {
    const state = battle(
      { moves: STEEL_BEAM_MOVES, pp: STEEL_BEAM_PP, abilities: only('ABILITY_IMPENETRABLE') },
    )
    executeTurn(state, [useMove(1, 'MOVE_STEEL_BEAM'), null], LOOP_DEPS)
    expect(state.battlers[1]!.mon.hp).toBe(70) // hit landed
    expect(state.battlers[0]!.mon.hp).toBe(100) // C :90-92 jumpifmagicguard
  })

  it('Impenetrable takes no self-damage on a miss', () => {
    const state = battle(
      { moves: STEEL_BEAM_MOVES, pp: STEEL_BEAM_PP, abilities: only('ABILITY_IMPENETRABLE') },
      MISS_RNG(),
    )
    state.battlers[0]!.mon.statStages[STAT_ACC] = 0
    executeTurn(state, [useMove(1, 'MOVE_STEEL_BEAM'), null], LOOP_DEPS)
    expect(state.battlers[1]!.mon.hp).toBe(100) // missed
    expect(state.battlers[0]!.mon.hp).toBe(100) // C :103-104 jumpifmagicguard
  })

  it('ABILITY_MAGIC_GUARD still takes no self-damage (regression)', () => {
    const state = battle(
      { moves: STEEL_BEAM_MOVES, pp: STEEL_BEAM_PP, abilities: only('ABILITY_MAGIC_GUARD') },
    )
    executeTurn(state, [useMove(1, 'MOVE_STEEL_BEAM'), null], LOOP_DEPS)
    expect(state.battlers[1]!.mon.hp).toBe(70)
    expect(state.battlers[0]!.mon.hp).toBe(100)
  })

  it('no ability loses floor(maxHP / 2) on a hit', () => {
    const state = battle({ moves: STEEL_BEAM_MOVES, pp: STEEL_BEAM_PP })
    executeTurn(state, [useMove(1, 'MOVE_STEEL_BEAM'), null], LOOP_DEPS)
    expect(state.battlers[1]!.mon.hp).toBe(70)
    expect(state.battlers[0]!.mon.hp).toBe(50)
  })

  it('ABILITY_ROCK_HEAD still takes no self-damage (noRecoil half intact)', () => {
    const state = battle(
      { moves: STEEL_BEAM_MOVES, pp: STEEL_BEAM_PP, abilities: only('ABILITY_ROCK_HEAD') },
    )
    executeTurn(state, [useMove(1, 'MOVE_STEEL_BEAM'), null], LOOP_DEPS)
    expect(state.battlers[1]!.mon.hp).toBe(70)
    expect(state.battlers[0]!.mon.hp).toBe(100)
  })
})

describe('ce2 - Mind Blown self-damage uses the magicGuard flag', () => {
  it('Impenetrable takes none', () => {
    const state = battle(
      { moves: MIND_BLOWN_MOVES, pp: MIND_BLOWN_PP, abilities: only('ABILITY_IMPENETRABLE') },
    )
    executeTurn(state, [useMove(1, 'MOVE_MIND_BLOWN'), null], LOOP_DEPS)
    expect(state.battlers[0]!.mon.hp).toBe(100) // C :3543-3544 jumpifmagicguard
  })

  it('no ability loses floor(maxHP / 2)', () => {
    const state = battle({ moves: MIND_BLOWN_MOVES, pp: MIND_BLOWN_PP })
    executeTurn(state, [useMove(1, 'MOVE_MIND_BLOWN'), null], LOOP_DEPS)
    expect(state.battlers[0]!.mon.hp).toBe(50)
  })
})

describe('ce2 - EFFECT_RECOIL_IF_MISS crash damage uses the magicGuard flag', () => {
  it('High Jump Kick with Impenetrable takes no crash damage on a miss', () => {
    const state = battle(
      { moves: HIGH_JUMP_KICK_MOVES, pp: HIGH_JUMP_KICK_PP, abilities: only('ABILITY_IMPENETRABLE') },
      MISS_RNG(),
    )
    state.battlers[0]!.mon.statStages[STAT_ACC] = 0
    executeTurn(state, [useMove(1, 'MOVE_HIGH_JUMP_KICK'), null], LOOP_DEPS)
    expect(state.battlers[1]!.mon.hp).toBe(100) // missed
    expect(state.battlers[0]!.mon.hp).toBe(100) // C :4148-4149 jumpifmagicguard
  })

  it('High Jump Kick with no ability loses floor(maxHP / 2) on a miss', () => {
    const state = battle({ moves: HIGH_JUMP_KICK_MOVES, pp: HIGH_JUMP_KICK_PP }, MISS_RNG())
    state.battlers[0]!.mon.statStages[STAT_ACC] = 0
    executeTurn(state, [useMove(1, 'MOVE_HIGH_JUMP_KICK'), null], LOOP_DEPS)
    expect(state.battlers[1]!.mon.hp).toBe(100)
    expect(state.battlers[0]!.mon.hp).toBe(50)
  })
})
