/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 43b: MOVEEND_SUM_DAMAGE re-adds a stale gHpDealt for a spread pass that deals nothing.
//
//   C: battle_script_commands.c:4334-4335 `gTurnStructs[gBattlerAttacker].savedDmg += gHpDealt;`
//   runs on EVERY move-end pass (one per target of a spread move). gHpDealt is reset only at
//   action start (ClearMiscTurnFlags, battle_util.c:733) and in the multi-hit loop (:4884), and
//   Cmd_datahpupdate (:1864-1933) writes it on every HP loss (including damage the attacker
//   takes). A missed, protected, immune or absorbed pass therefore re-adds the previous pass's
//   last gHpDealt -- a game bug the sim reproduces.
//
// Numbers reuse cycle43's hand-derived fixtures (level 100, IV 31, EV 0, neutral nature, no
// abilities/weather):
//   Hyper Voice (Normal 95 special BOTH): 63 -> applyModifier(768, 63) = 47 per target.
//   Shell Bell heals floor(savedDmg / 4), min 1 (battle_util.c:6070-6081).
//   Accuracy stage 0 = 1/3 (accuracy.ts:86): 100 -> 33, so a scripted 99 misses and 0 hits.
//   Sparkling Aria (Water 100 special FOES_AND_ALLY): core 3215 -> 64 -> 66; applyModifier(768, 66) = 50.
//
// C lines checked:
//   MOVEEND_SUM_DAMAGE        battle_script_commands.c:4334-4342
//   Cmd_datahpupdate          battle_script_commands.c:1864-1933
//   ClearMiscTurnFlags        battle_util.c:733
//   MOVEEND_MULTIHIT_MOVE     battle_script_commands.c:4884
//   Shell Bell                battle_util.c:6066-6086

import { describe, expect, it } from 'vitest'

import { createBattleState, createBattlerState } from './create'
import { createBridgeDamageResolver } from './damageResolver'
import { loadSimData } from './driver/loadSimData'
import { groundingFor } from './driver/session'
import { executeTurn, type TurnLoopDeps } from './turn'
import type { ChosenAction, TurnOrderMoveView } from './turnOrder'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import { BATTLE_TYPE_DOUBLE, STAT_ACC } from './constants'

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
/** A Snorlax that does nothing. Distinct `spe` values keep the turn-order sort tie-free. */
const idle = (spe: number, extra: Partial<Spec> = {}): Spec => ({
  speciesId: 'SPECIES_SNORLAX',
  stats: { ...SNORLAX_STATS, spe },
  types: ['NORMAL', 'MYSTERY', 'MYSTERY'],
  moves: ['MOVE_CELEBRATE', null, null, null],
  pp: [10, 0, 0, 0],
  ...extra,
})

/** Runs one turn with only battler 0 acting. */
function runMove(state: BattleState, moveId: string): ReturnType<typeof executeTurn> {
  return executeTurn(state, [useMove(1, moveId), null, null, null], depsFor(state))
}

const shellBellAttacker = (extra: Partial<Spec> = {}): Spec =>
  attacker0('MOVE_HYPER_VOICE', { itemId: 'ITEM_SHELL_BELL', hp: 500, maxHp: 999, ...extra })

function runWithFixedDamage(state: BattleState, moveId: string, damage: number): ReturnType<typeof executeTurn> {
  const deps = depsFor(state)
  deps.damage = { ...deps.damage, resolve: () => ({ targetDamage: damage, attackerDamage: null, unmodelled: [] }) }
  return executeTurn(state, [useMove(1, moveId), null, null, null], deps)
}

// ---------------------------------------------------------------------------
// 1. Hits foe A, misses foe B: the missed pass re-adds the stale gHpDealt.
// ---------------------------------------------------------------------------
describe('(1) hit foe A then miss foe B', () => {
  it('Shell Bell heals floor(2X / 4): savedDmg 47 + stale 47 = 94 -> 23', () => {
    // Pass 1: acc(0), crit(1), roll(0) -> 47 to battler 1. Pass 2: acc(99) >= 33 (accuracy
    // stage 0) -> miss; the miss reaches move-end in C, where MOVEEND_SUM_DAMAGE re-adds the
    // stale gHpDealt = 47 (:4334-4335). savedDmg = 94; Shell Bell heals floor(94 / 4) = 23
    // (battle_util.c:6070-6081).
    const rng = scriptedRng([0, 1, 0, 99])
    const state = battle([shellBellAttacker(), idle(96), idle(95), idle(94)], rng)
    state.battlers[0]!.mon.statStages[STAT_ACC] = 0
    const action = runMove(state, 'MOVE_HYPER_VOICE').actions.find((a) => a.battlerId === 0)!

    expect(action.targets!.map((t) => t.missed)).toEqual([false, true])
    expect(action.targets!.map((t) => t.targetDamage)).toEqual([47, null])
    expect(state.battlers[1]!.mon.hp).toBe(999 - 47)
    expect(state.battlers[3]!.mon.hp).toBe(999)
    expect(state.battlers[0]!.mon.hp).toBe(500 + 23)
  })
})

// ---------------------------------------------------------------------------
// 2. Misses foe A, hits foe B: the stale value is still 0 at action start.
// ---------------------------------------------------------------------------
describe('(2) miss foe A then hit foe B', () => {
  it('Shell Bell heals floor(Y / 4): savedDmg 0 + 47 = 47 -> 11', () => {
    // Pass 1: acc(99) misses; gHpDealt was zeroed at action start (battle_util.c:733), so no
    // stale value is added. Pass 2: acc(0), crit(1), roll(0) -> 47. savedDmg = 47 -> floor(47 / 4) = 11.
    const rng = scriptedRng([99, 0, 1, 0])
    const state = battle([shellBellAttacker(), idle(96), idle(95), idle(94)], rng)
    state.battlers[0]!.mon.statStages[STAT_ACC] = 0
    const action = runMove(state, 'MOVE_HYPER_VOICE').actions.find((a) => a.battlerId === 0)!

    expect(action.targets!.map((t) => t.missed)).toEqual([true, false])
    expect(action.targets!.map((t) => t.targetDamage)).toEqual([null, 47])
    expect(state.battlers[1]!.mon.hp).toBe(999)
    expect(state.battlers[3]!.mon.hp).toBe(999 - 47)
    expect(state.battlers[0]!.mon.hp).toBe(500 + 11)
  })
})

// ---------------------------------------------------------------------------
// 3. Hits both: the normal sum, once each.
// ---------------------------------------------------------------------------
describe('(3) hits both foes', () => {
  it('Shell Bell heals floor((X + Y) / 4): savedDmg 47 + 47 = 94 -> 23', () => {
    // Two damaging passes: [acc(0), crit(1), roll(0)] each -> 47 + 47 = 94 -> 23.
    const rng = scriptedRng([0, 1, 0, 0, 1, 0])
    const state = battle([shellBellAttacker(), idle(96), idle(95), idle(94)], rng)
    state.battlers[0]!.mon.statStages[STAT_ACC] = 0
    const action = runMove(state, 'MOVE_HYPER_VOICE').actions.find((a) => a.battlerId === 0)!

    expect(action.targets!.map((t) => t.missed)).toEqual([false, false])
    expect(action.targets!.map((t) => t.targetDamage)).toEqual([47, 47])
    expect(state.battlers[1]!.mon.hp).toBe(999 - 47)
    expect(state.battlers[3]!.mon.hp).toBe(999 - 47)
    expect(state.battlers[0]!.mon.hp).toBe(500 + 23)
  })
})

// ---------------------------------------------------------------------------
// 4. A protected pass also re-adds the stale gHpDealt.
// ---------------------------------------------------------------------------
describe('(4) hit foe A then blocked by Protect', () => {
  it('Shell Bell heals floor(2X / 4): the protected pass adds stale 47 -> 23', () => {
    // Protect returns before the accuracy draw (no roll; rng.calls stays 3) and before the
    // damage step, so gHpDealt keeps pass 1's 47, which case 1 re-adds (:4334-4335).
    const rng = scriptedRng([0, 1, 0])
    const state = battle([shellBellAttacker(), idle(96), idle(95), idle(94)], rng)
    state.battlers[0]!.mon.statStages[STAT_ACC] = 0
    state.battlers[3]!.round.protectMove = 'MOVE_DETECT'
    const action = runMove(state, 'MOVE_HYPER_VOICE').actions.find((a) => a.battlerId === 0)!

    expect(action.targets!.map((t) => t.missed)).toEqual([false, true])
    expect(action.targets!.map((t) => t.targetDamage)).toEqual([47, null])
    expect(state.battlers[3]!.mon.hp).toBe(999)
    expect(state.battlers[0]!.mon.hp).toBe(500 + 23)
    expect(rng.calls).toBe(3)
  })
})

// ---------------------------------------------------------------------------
// 5. An immune pass (Soundproof) re-adds the stale gHpDealt.
// ---------------------------------------------------------------------------
describe('(5) hit foe A then immune foe B', () => {
  it('Shell Bell heals floor(2X / 4): the immune pass adds stale 47 -> 23', () => {
    // Pass 2 draws only its accuracy roll (the resolver stops at isImmune before crit/roll)
    // and Cmd_datahpupdate is never reached, so gHpDealt stays 47 and is summed again.
    const rng = scriptedRng([0, 1, 0, 0])
    const state = battle(
      [
        shellBellAttacker(),
        idle(96),
        idle(95),
        idle(94, { abilities: { ability: 'ABILITY_SOUNDPROOF', innates: [null, null, null] } }),
      ],
      rng,
    )
    state.battlers[0]!.mon.statStages[STAT_ACC] = 0
    const action = runMove(state, 'MOVE_HYPER_VOICE').actions.find((a) => a.battlerId === 0)!

    expect(action.targets!.map((t) => t.targetDamage)).toEqual([47, 0])
    expect(state.battlers[3]!.mon.hp).toBe(999)
    expect(state.battlers[0]!.mon.hp).toBe(500 + 23)
  })
})

// ---------------------------------------------------------------------------
// 6. An absorbed pass (Water Absorb) re-adds the stale gHpDealt.
// ---------------------------------------------------------------------------
describe('(6) absorbed middle pass in a FOES_AND_ALLY move', () => {
  it('Sparkling Aria: 50 + stale 50 + 50 = 150, Shell Bell heals 37', () => {
    // Sparkling Aria hits battlers 1, 2, 3. Pass 1: acc(0), crit(1), roll(0) -> 50 to battler 1.
    // Pass 2 (battler 2, Water Absorb): acc(0), absorbed (no crit/roll draw, no gHpDealt write)
    // -> JumpIfMoveFailed to MoveEnd re-adds stale 50. Pass 3: acc(0), crit(1), roll(0) -> 50.
    // savedDmg = 150; Shell Bell heals floor(150 / 4) = 37.
    const rng = scriptedRng([0, 1, 0, 0, 0, 1, 0])
    const state = battle(
      [
        attacker0('MOVE_SPARKLING_ARIA', { itemId: 'ITEM_SHELL_BELL', hp: 500, maxHp: 999 }),
        idle(96),
        idle(95, { abilities: { ability: 'ABILITY_WATER_ABSORB', innates: [null, null, null] } }),
        idle(94),
      ],
      rng,
    )
    const action = runMove(state, 'MOVE_SPARKLING_ARIA').actions.find((a) => a.battlerId === 0)!

    expect(action.targets!.map((t) => t.targetId)).toEqual([1, 2, 3])
    expect(action.targets!.map((t) => t.targetDamage)).toEqual([50, 0, 50])
    expect(state.battlers[1]!.mon.hp).toBe(999 - 50)
    expect(state.battlers[2]!.mon.hp).toBe(999)
    expect(state.battlers[3]!.mon.hp).toBe(999 - 50)
    expect(state.battlers[0]!.mon.hp).toBe(500 + 37)
  })
})

// ---------------------------------------------------------------------------
// 7. Attacker HP loss in the same pass becomes the new stale gHpDealt.
// ---------------------------------------------------------------------------
describe('(7) Rocky Helmet in the same pass replaces the stale value', () => {
  it('100 dealt then 999/6 = 166 helmet: savedDmg 100 + stale 166 = 266, Shell Bell heals 66', () => {
    // Double Lariat (contact BOTH, fixed 100 here). Pass 1: SUM_DAMAGE adds 100, then case 13
    // Rocky Helmet hits the attacker for max(1, floor(999 / 6)) = 166 through datahpupdate,
    // rewriting gHpDealt (:1927). Pass 2 misses (acc stage 0, roll 99), re-adding 166.
    // savedDmg = 266 -> Shell Bell heals floor(266 / 4) = 66.
    const rng = scriptedRng([0, 99])
    const state = battle(
      [
        attacker0('MOVE_DOUBLE_LARIAT', { itemId: 'ITEM_SHELL_BELL', hp: 500, maxHp: 999 }),
        idle(96, { itemId: 'ITEM_ROCKY_HELMET' }),
        idle(95),
        idle(94),
      ],
      rng,
    )
    state.battlers[0]!.mon.statStages[STAT_ACC] = 0
    const action = runWithFixedDamage(state, 'MOVE_DOUBLE_LARIAT', 100).actions.find((a) => a.battlerId === 0)!

    expect(action.targets!.map((t) => t.missed)).toEqual([false, true])
    expect(action.targets!.map((t) => t.targetDamage)).toEqual([100, null])
    expect(state.battlers[1]!.mon.hp).toBe(999 - 100)
    expect(state.battlers[0]!.mon.hp).toBe(500 - 166 + 66)
    expect(rng.calls).toBe(2)
  })
})
