/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga6d: a spread move passes ABILITYEFFECT_MOVES_BLOCK for each target before that target's
// accuracy roll (Cmd_attackcanceler, src/battle_script_commands.c:1093-1097), and
// MOVEEND_NEXT_TARGET (:4782-4814) still advances to the next target after a blocked pass.
// Soundproof on the first target therefore takes 0 damage with no accuracy draw for that pass,
// while the second target is still hit; the deferred tail (Life Orb, :4823-4827) runs once.
//
// Numbers reuse cycle43's hand-derived fixtures (Garchomp vs Snorlax, level 100, IV 31, EV 0,
// neutral nature, no weather):
//   Hyper Voice (Normal 95 special BOTH): 63 -> applyModifier(768, 63) = 47.
//   Life Orb boosts the move by x1.3 (battle_util.c:7651-7653): 47 -> 61; recoil floor(999 / 10) = 99.

import { describe, expect, it } from 'vitest'

import { createBattleState, createBattlerState } from './create'
import { createBridgeDamageResolver } from './damageResolver'
import { loadSimData } from './driver/loadSimData'
import { groundingFor } from './driver/session'
import { executeTurn, type TurnLoopDeps } from './turn'
import type { ChosenAction, TurnOrderMoveView } from './turnOrder'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import { BATTLE_TYPE_DOUBLE } from './constants'

const data = loadSimData()

const GARCHOMP_STATS = { atk: 296, def: 226, spatk: 196, spdef: 206, spe: 240 }
const SNORLAX_STATS = { atk: 256, def: 166, spatk: 166, spdef: 256, spe: 96 }

function mon(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return {
    speciesId: 'SPECIES_SNORLAX',
    rawStats: { ...SNORLAX_STATS },
    moves: [null, null, null, null],
    pp: [0, 0, 0, 0],
    hp: 999,
    maxHp: 999,
    itemId: null,
    statStages: [],
    types: ['NORMAL', 'MYSTERY', 'MYSTERY'],
    level: 100,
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

interface Spec {
  speciesId?: string
  stats?: SimBattleMon['rawStats']
  types?: SimBattleMon['types']
  moves: SimBattleMon['moves']
  pp: SimBattleMon['pp']
  hp?: number
  maxHp?: number
  itemId?: string
  status1?: number
  abilities?: SimBattleMon['abilities']
}

/** The three idle defenders get distinct Speed values (96/95/94) so the turn-order sort has no
 * speed ties: a tie would draw a Random() and shift every scripted value. */
function battle(specs: Spec[], rng: RandomSource, flags: number = BATTLE_TYPE_DOUBLE): BattleState {
  return createBattleState({
    battlers: specs.map((s, i) =>
      createBattlerState(
        i,
        mon({
          speciesId: s.speciesId ?? (i === 0 ? 'SPECIES_GARCHOMP' : 'SPECIES_SNORLAX'),
          rawStats: { ...(s.stats ?? (i === 0 ? GARCHOMP_STATS : { ...SNORLAX_STATS, spe: 97 - i })) },
          moves: s.moves,
          pp: s.pp,
          hp: s.hp ?? 999,
          maxHp: s.maxHp ?? s.hp ?? 999,
          itemId: s.itemId ?? null,
          types: s.types ?? (i === 0 ? ['DRAGON', 'GROUND', 'MYSTERY'] : ['NORMAL', 'MYSTERY', 'MYSTERY']),
          status1: s.status1 ?? 0,
          abilities: s.abilities ?? { ability: null, innates: [null, null, null] },
        }),
        0,
      ),
    ),
    rng,
    battleTypeFlags: flags,
  })
}

function depsFor(state: BattleState): TurnLoopDeps {
  const grounding = groundingFor(data, state)
  return {
    turnOrder: data.turnOrder,
    grounding,
    damage: createBridgeDamageResolver({
      dataContext: data.dataContext,
      grounding,
      turnOrder: data.turnOrder,
      statStageRatios: data.statStageRatios,
      inverseBattle: false,
      moveData: data.moveData,
      typeChart: data.typeChart,
      inverseTypeChart: data.inverseTypeChart,
      moveBehaviors: data.moveBehaviors,
      battleConstants: data.battleConstants,
      random: { random16: () => state.rng.random16() },
    }),
    statStageRatios: data.statStageRatios,
    dataContext: data.dataContext,
    moveBehaviors: data.moveBehaviors,
    hazardTypes: { typeChart: data.typeChart, inverseTypeChart: data.inverseTypeChart, inverseBattle: false },
  }
}

function useMove(target: number, moveId: string): ChosenAction {
  const m = data.dataContext.move(moveId)!
  const view: TurnOrderMoveView = {
    id: moveId,
    priority: m.priority ?? 0,
    effect: m.effect,
    isStatus: m.split === 'STATUS',
    resolvedType: m.type ?? 'NORMAL',
    power: m.power,
    flags: m.flags ?? {},
    split: m.split ?? 'STATUS',
    hasStrongJawBoostFlag: false,
    isKeenEdge: false,
    naturalGiftPriority: 0,
    isGrassyTerrainAffected: false,
    myceliumMightAffected: false,
  }
  return { action: 'USE_MOVE', moveToBeUsed: view, chosenMove: view, target }
}

/** Every random16() answer is consumed in order, then 0. */
function scriptedRng(values: number[] = []): RandomSource & { calls: number } {
  let index = 0
  const rng = {
    calls: 0,
    random16: () => {
      rng.calls++
      return values[index++] ?? 0
    },
  }
  return rng
}

const attacker0 = (moveId: string, extra: Partial<Spec> = {}): Spec => ({
  moves: [moveId, null, null, null],
  pp: [10, 0, 0, 0],
  ...extra,
})
const idle = (spe: number, extra: Partial<Spec> = {}): Spec => ({
  speciesId: 'SPECIES_SNORLAX',
  stats: { ...SNORLAX_STATS, spe },
  types: ['NORMAL', 'MYSTERY', 'MYSTERY'],
  moves: ['MOVE_CELEBRATE', null, null, null],
  pp: [10, 0, 0, 0],
  ...extra,
})
const soundproof: SimBattleMon['abilities'] = { ability: 'ABILITY_SOUNDPROOF', innates: [null, null, null] }

/** Runs one turn with only battler 0 acting. */
function runMove(state: BattleState, moveId: string): ReturnType<typeof executeTurn> {
  return executeTurn(state, [useMove(1, moveId), null, null, null], depsFor(state))
}

// ---------------------------------------------------------------------------
// 1. First target Soundproof: block before accuracy, second target still hit.
// ---------------------------------------------------------------------------
describe('(1) Soundproof on the first BOTH target', () => {
  it('hyper voice: first target takes 0, second takes 47, no accuracy draw for the blocked pass, PP spent once', () => {
    // Pass 1 (battler 1, Soundproof) is blocked at attackcanceler :1093, before accuracycheck, so it
    // draws no RNG and closes as MOVE_RESULT_DOESNT_AFFECT_FOE. Pass 2 (battler 3) draws acc(0),
    // crit(1), roll(0) -> 47. BOTH's NO_PPDEDUCT/NO_ATTACKSTRING keeps PP to one deduction.
    const rng = scriptedRng([0, 1, 0])
    const state = battle([attacker0('MOVE_HYPER_VOICE'), idle(96, { abilities: soundproof }), idle(95), idle(94)], rng)
    const action = runMove(state, 'MOVE_HYPER_VOICE').actions.find((a) => a.battlerId === 0)!

    expect(action.targets!.map((t) => t.targetId)).toEqual([1, 3])
    expect(action.targets!.map((t) => t.targetDamage)).toEqual([0, 47])
    expect(action.targets!.map((t) => t.missed)).toEqual([false, false])
    expect(state.battlers[1]!.mon.hp).toBe(999)
    expect(state.battlers[3]!.mon.hp).toBe(999 - 47)
    expect(state.battlers[0]!.mon.pp[0]).toBe(9)
    expect(rng.calls).toBe(3)
  })

  it('negative: without Soundproof both targets are hit and the blocked pass would draw an accuracy roll', () => {
    // Baseline: two full passes draw 6 (acc, crit, roll each). The Soundproof case's 3 shows the
    // blocked pass drew none; a post-accuracy block would have added its own accuracy draw (4).
    const rng = scriptedRng([0, 1, 0, 0, 1, 0])
    const state = battle([attacker0('MOVE_HYPER_VOICE'), idle(96), idle(95), idle(94)], rng)
    const action = runMove(state, 'MOVE_HYPER_VOICE').actions.find((a) => a.battlerId === 0)!

    expect(action.targets!.map((t) => t.targetDamage)).toEqual([47, 47])
    expect(state.battlers[1]!.mon.hp).toBe(999 - 47)
    expect(state.battlers[3]!.mon.hp).toBe(999 - 47)
    expect(state.battlers[0]!.mon.pp[0]).toBe(9)
    expect(rng.calls).toBe(6)
  })
})

// ---------------------------------------------------------------------------
// 2. Second target Soundproof with a Life Orb attacker: tail runs once.
// ---------------------------------------------------------------------------
describe('(2) Soundproof on the second BOTH target with Life Orb', () => {
  it('first target takes 61, Life Orb recoil happens exactly once (99)', () => {
    // Pass 1 (battler 1) draws acc(0), crit(1), roll(0) -> 47 x1.3 = 61. Pass 2 (battler 3,
    // Soundproof) is blocked before accuracy, no draws. The deferred tail's case 26 runs once and
    // reads the preserved running targetDamage 61: one floor(999 / 10) = 99 Life Orb loss.
    const rng = scriptedRng([0, 1, 0])
    const state = battle(
      [attacker0('MOVE_HYPER_VOICE', { itemId: 'ITEM_LIFE_ORB' }), idle(96), idle(95), idle(94, { abilities: soundproof })],
      rng,
    )
    const action = runMove(state, 'MOVE_HYPER_VOICE').actions.find((a) => a.battlerId === 0)!

    expect(action.targets!.map((t) => t.targetId)).toEqual([1, 3])
    expect(action.targets!.map((t) => t.targetDamage)).toEqual([61, 0])
    expect(state.battlers[1]!.mon.hp).toBe(999 - 61)
    expect(state.battlers[3]!.mon.hp).toBe(999)
    expect(state.battlers[0]!.mon.pp[0]).toBe(9)
    expect(state.battlers[0]!.mon.hp).toBe(900)
    expect(action.attackerDamage).toBe(99)
    expect(rng.calls).toBe(3)
  })

  it('negative: without Soundproof both take 61 and Life Orb still fires once', () => {
    const rng = scriptedRng([0, 1, 0, 0, 1, 0])
    const state = battle(
      [attacker0('MOVE_HYPER_VOICE', { itemId: 'ITEM_LIFE_ORB' }), idle(96), idle(95), idle(94)],
      rng,
    )
    const action = runMove(state, 'MOVE_HYPER_VOICE').actions.find((a) => a.battlerId === 0)!

    expect(action.targets!.map((t) => t.targetDamage)).toEqual([61, 61])
    expect(state.battlers[1]!.mon.hp).toBe(999 - 61)
    expect(state.battlers[3]!.mon.hp).toBe(999 - 61)
    expect(state.battlers[0]!.mon.pp[0]).toBe(9)
    expect(state.battlers[0]!.mon.hp).toBe(900)
    expect(action.attackerDamage).toBe(99)
    expect(rng.calls).toBe(6)
  })
})
