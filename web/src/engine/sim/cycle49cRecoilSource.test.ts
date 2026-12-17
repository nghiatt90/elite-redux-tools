/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 49c: attacker self-damage in move end records the move's target in takenDmgBy.
//
// C lines checked:
//   src/battle_script_commands.c:1914-1923  Cmd_datahpupdate: damage to BS_ATTACKER stores
//                                           gTakenDmgByBattler[attacker] = gBattlerTarget
//   data/battle_scripts_1.s:10479-10487     BattleScript_HurtAttacker (Rough Skin, Rocky Helmet)
//   data/battle_scripts_1.s:10918-10925     BattleScript_ItemHurtRet (Life Orb)
//   data/battle_scripts_1.s:9005-9010       BattleScript_MoveEffectRecoil (recoil)
//   data/battle_scripts_1.s:8585-8592       BattleScript_AftermathDmg (Innards Out)
//   data/battle_scripts_1.s:7799-7810,      BattleScript_GulpMissileGorging / Gulping: datahpupdate
//     7837-7848                            BS_ATTACKER runs BEFORE the later swapbattlerandtargetvia34
//   data/battle_scripts_1.s:11467-11472     BattleScript_AttackerSoulLinker
//   src/battle_util.c:4487-4493             move-end ability hooks leave gBattlerTarget as the move target
//   src/battle_util.c:4457-4517             MOVEEND_RECOIL (Double-Edge fraction 3, floor(savedDmg/3))
//   src/battle_util.c:6095-6099             Life Orb damage: maxHP / 10, floor, min 1
import { describe, expect, it } from 'vitest'

import { BATTLE_TYPE_DOUBLE } from './constants'
import { createBattleState, createBattlerState } from './create'
import { loadSimData } from './driver/loadSimData'
import { groundingFor } from './driver/session'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import { executeTurn, type TurnLoopDeps } from './turn'
import type { ChosenAction, TurnOrderMoveView } from './turnOrder'

const data = loadSimData()

const STATS = { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 100 }

function mon(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return {
    speciesId: 'SPECIES_MUDKIP',
    rawStats: { ...STATS },
    moves: [null, null, null, null],
    pp: [0, 0, 0, 0],
    hp: 100,
    maxHp: 100,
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
  spe?: number
  hp?: number
  maxHp?: number
  itemId?: string
  moves?: SimBattleMon['moves']
  pp?: SimBattleMon['pp']
}

function battle(specs: Spec[], rng: RandomSource, double: boolean): BattleState {
  return createBattleState({
    battlers: specs.map((s, i) =>
      createBattlerState(
        i,
        mon({
          rawStats: { ...STATS, spe: s.spe ?? 200 - i * 20 },
          hp: s.hp ?? 100,
          maxHp: s.maxHp ?? 100,
          itemId: s.itemId ?? null,
          moves: s.moves ?? [null, null, null, null],
          pp: s.pp ? ([...s.pp] as SimBattleMon['pp']) : [0, 0, 0, 0],
        }),
        0,
      ),
    ),
    rng,
    battleTypeFlags: double ? BATTLE_TYPE_DOUBLE : 0,
  })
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

/** Always returns 0: accuracy succeeds and no crit/secondary draws matter with the fake resolver. */
function zeroRng(): RandomSource {
  return { random16: () => 0 }
}

function depsFor(state: BattleState, damage: number): TurnLoopDeps {
  const grounding = groundingFor(data, state)
  return {
    turnOrder: data.turnOrder,
    grounding,
    damage: {
      resolve: () => ({ targetDamage: damage, attackerDamage: null, unmodelled: [] }),
    },
    statStageRatios: data.statStageRatios,
    dataContext: data.dataContext,
    moveBehaviors: data.moveBehaviors,
    hazardTypes: { typeChart: data.typeChart, inverseTypeChart: data.inverseTypeChart, inverseBattle: false },
  }
}

const recoilAttacker = (extra: Partial<Spec> = {}): Spec => ({
  moves: ['MOVE_DOUBLE_EDGE', null, null, null],
  pp: [10, 0, 0, 0],
  hp: 200,
  maxHp: 200,
  ...extra,
})

const tackleAttacker = (extra: Partial<Spec> = {}): Spec => ({
  moves: ['MOVE_TACKLE', null, null, null],
  pp: [35, 0, 0, 0],
  ...extra,
})

describe('cycle49c: attacker self-damage records the move target in takenDmgBy', () => {
  it('doubles: batter 0 uses Double-Edge into battler 3, recoil records target 3', () => {
    // 10 damage dealt -> floor(10 / 3) = 3 recoil (battle_util.c:4474-4475); the old call
    // passed undefined, so applyDamage's (0 & 1) ^ 1 fallback recorded battler 1 instead.
    const state = battle([recoilAttacker(), {}, {}, {}], zeroRng(), true)
    executeTurn(state, [useMove(3, 'MOVE_DOUBLE_EDGE'), null, null, null], depsFor(state, 10))

    expect(state.battlers[3]!.mon.hp).toBe(90)
    expect(state.battlers[0]!.mon.hp).toBe(197)
    expect(state.battlers[0]!.takenDmg).toBe(3)
    expect(state.battlers[0]!.takenDmgBy).toBe(3)
  })

  it('doubles: Life Orb on a non-recoil move into battler 3 records target 3', () => {
    // Life Orb: floor(maxHp / 10) = floor(200 / 10) = 20 (battle_util.c:6095-6099).
    const state = battle([tackleAttacker({ itemId: 'ITEM_LIFE_ORB', hp: 200, maxHp: 200 }), {}, {}, {}], zeroRng(), true)
    executeTurn(state, [useMove(3, 'MOVE_TACKLE'), null, null, null], depsFor(state, 10))

    expect(state.battlers[3]!.mon.hp).toBe(90)
    expect(state.battlers[0]!.mon.hp).toBe(180)
    expect(state.battlers[0]!.takenDmg).toBe(20)
    expect(state.battlers[0]!.takenDmgBy).toBe(3)
  })

  it('singles regression: recoil into battler 1 still records 1', () => {
    const state = battle([recoilAttacker(), {}], zeroRng(), false)
    executeTurn(state, [useMove(1, 'MOVE_DOUBLE_EDGE'), null], depsFor(state, 10))

    expect(state.battlers[1]!.mon.hp).toBe(90)
    expect(state.battlers[0]!.mon.hp).toBe(197)
    expect(state.battlers[0]!.takenDmg).toBe(3)
    expect(state.battlers[0]!.takenDmgBy).toBe(1)
  })

  it('negative: zero damage deals no recoil and records no target', () => {
    const state = battle([recoilAttacker(), {}, {}, {}], zeroRng(), true)
    executeTurn(state, [useMove(3, 'MOVE_DOUBLE_EDGE'), null, null, null], depsFor(state, 0))

    expect(state.battlers[3]!.mon.hp).toBe(100)
    expect(state.battlers[0]!.mon.hp).toBe(200)
    expect(state.battlers[0]!.takenDmg).toBe(0)
    expect(state.battlers[0]!.takenDmgBy).toBe(0)
  })
})
