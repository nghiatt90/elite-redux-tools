/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 49b: confusion self-hit, Powder and crash/Steel Beam self-damage record
// the battler the C stores in gTakenDmgByBattler.
//
// C lines checked:
//   src/battle_script_commands.c:1914-1923  Cmd_datahpupdate: damage to BS_ATTACKER stores
//                                           gTakenDmgByBattler[gActiveBattler] = gBattlerTarget
//   src/battle_util.c:3376-3388             CANCELLER_CONFUSED self-hit sets
//                                           gBattlerTarget = gBattlerAttacker before the script
//   src/battle_util.c:3473-3474             CANCELLER_POWDER_STATUS: maxHP / 4, or 0 with Magic Guard
//   data/battle_scripts_1.s:8780-8783       BattleScript_MoveUsedPowder datahpupdate (BS_ATTACKER)
//   data/battle_scripts_1.s:4148-4165       BattleScript_MoveMissedDoDamage / _RecoilIfMissCrashed
//                                           (EFFECT_RECOIL_IF_MISS) maxHP / 2, Magic Guard skips
//   data/battle_scripts_1.s:99-106          BattleScript_SteelBeamMiss dmg_1_2_attackerhp, maxHP / 2
//   src/battle_util.c:3422-3429             the only reader of gTakenDmgByBattler: Bide's release
//   src/battle_util.c:1164-1179             CancelMultiTurnMoves, called on confusion/Powder self-damage
import { describe, expect, it } from 'vitest'

import {
  BATTLE_TYPE_DOUBLE,
  MIN_STAT_STAGE,
  STAT_ACC,
  STATUS2_CONFUSION,
  STATUS2_POWDER,
  setCounter,
} from './constants'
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
  status2?: number
  abilities?: SimBattleMon['abilities']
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
          status2: s.status2 ?? 0,
          abilities: s.abilities ?? { ability: null, innates: [null, null, null] },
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

function zeroRng(): RandomSource {
  return { random16: () => 0 }
}

/** Every draw is 99: a 90%-accuracy move rolls 99 >= 90 and misses (game check
 * `(Random() % 100) >= accuracy`, battle_script_commands.c:1433), as does a
 * 100%-accuracy move at -6 accuracy stages (33% effective). */
function missRng(): RandomSource {
  return { random16: () => 99 }
}

function depsFor(state: BattleState, targetDamage = 10): TurnLoopDeps {
  const grounding = groundingFor(data, state)
  return {
    turnOrder: data.turnOrder,
    grounding,
    damage: {
      resolve: () => ({ targetDamage, attackerDamage: null, unmodelled: [] }),
      // The self-hit's damage formula (CalculateMoveDamage MOVE_NONE,
      // battle_util.c:3376-3378) is owned by the damage engine and tested in
      // damageResolver.test.ts; this stub fixes the figure so the test can
      // assert who the damage is attributed to.
      confusionSelfHit: () => ({ damage: 25, unmodelled: [] }),
    },
    statStageRatios: data.statStageRatios,
    dataContext: data.dataContext,
    moveBehaviors: data.moveBehaviors,
    hazardTypes: { typeChart: data.typeChart, inverseTypeChart: data.inverseTypeChart, inverseBattle: false },
  }
}

describe('cycle49b: self-damage records the C takenDmgByBattler', () => {
  it('confusion self-hit: confused battler 2 records takenDmgBy 2, not the old opposing-left fallback 3', () => {
    // battle_util.c:3385 sets gBattlerTarget = gBattlerAttacker before the self-hit
    // script, so Cmd_datahpupdate (:1921-1923, BS_ATTACKER branch) stores
    // gTakenDmgByBattler[2] = 2. Counter 2 -> 1 stays confused (:3370-3372);
    // Random() % 3 == 0 fires with the zero RNG (:3375).
    const state = battle(
      [
        {},
        {},
        { status2: setCounter(0, STATUS2_CONFUSION, 2), moves: ['MOVE_TACKLE', null, null, null], pp: [35, 0, 0, 0] },
        {},
      ],
      zeroRng(),
      true,
    )
    const out = executeTurn(state, [null, null, useMove(1, 'MOVE_TACKLE'), null], depsFor(state))

    expect(out.actions.find((a) => a.battlerId === 2)?.cancelledBy).toBe('CONFUSION')
    expect(state.battlers[2]!.mon.hp).toBe(75)
    expect(state.battlers[2]!.takenDmg).toBe(25)
    expect(state.battlers[2]!.takenDmgBy).toBe(2)
  })

  it('negative: confusion roll 1 acts through, so no self-damage and takenDmgBy stays 0', () => {
    // Random() % 3 == 1 does not hit (battle_util.c:3375), so the move goes ahead;
    // the resolver deals its 10 damage to battler 1 and battler 2 takes nothing.
    const state = battle(
      [
        {},
        {},
        { status2: setCounter(0, STATUS2_CONFUSION, 2), moves: ['MOVE_TACKLE', null, null, null], pp: [35, 0, 0, 0] },
        {},
      ],
      { random16: () => 1 },
      true,
    )
    executeTurn(state, [null, null, useMove(1, 'MOVE_TACKLE'), null], depsFor(state))

    expect(state.battlers[1]!.mon.hp).toBe(90)
    expect(state.battlers[2]!.mon.hp).toBe(100)
    expect(state.battlers[2]!.takenDmg).toBe(0)
    expect(state.battlers[2]!.takenDmgBy).toBe(0)
  })

  it('High Jump Kick miss aimed at battler 3 records takenDmgBy 3 on the attacker', () => {
    // EFFECT_RECOIL_IF_MISS (data/battle_scripts_1.s:4148-4165): floor(maxHP / 2) =
    // floor(100 / 2) = 50. High Jump Kick accuracy is 90; at -6 accuracy stages it
    // is 30 and the 99 roll misses. gBattlerTarget is the selected target, battler 3.
    const state = battle(
      [{ moves: ['MOVE_HIGH_JUMP_KICK', null, null, null], pp: [10, 0, 0, 0] }, {}, {}, {}],
      missRng(),
      true,
    )
    state.battlers[0]!.mon.statStages[STAT_ACC] = MIN_STAT_STAGE
    const out = executeTurn(state, [useMove(3, 'MOVE_HIGH_JUMP_KICK'), null, null, null], depsFor(state))

    expect(out.actions[0]?.missed).toBe(true)
    expect(state.battlers[3]!.mon.hp).toBe(100)
    expect(state.battlers[0]!.mon.hp).toBe(50)
    expect(state.battlers[0]!.takenDmg).toBe(50)
    expect(state.battlers[0]!.takenDmgBy).toBe(3)
  })

  it('negative: High Jump Kick hits battler 3, so no crash damage and takenDmgBy stays 0', () => {
    const state = battle(
      [{ moves: ['MOVE_HIGH_JUMP_KICK', null, null, null], pp: [10, 0, 0, 0] }, {}, {}, {}],
      zeroRng(),
      true,
    )
    state.battlers[0]!.mon.statStages[STAT_ACC] = MIN_STAT_STAGE
    executeTurn(state, [useMove(3, 'MOVE_HIGH_JUMP_KICK'), null, null, null], depsFor(state))

    expect(state.battlers[3]!.mon.hp).toBe(90)
    expect(state.battlers[0]!.mon.hp).toBe(100)
    expect(state.battlers[0]!.takenDmg).toBe(0)
    expect(state.battlers[0]!.takenDmgBy).toBe(0)
  })

  it('Steel Beam miss aimed at battler 3 records takenDmgBy 3 on the attacker', () => {
    // BattleScript_SteelBeamMiss (data/battle_scripts_1.s:99-106): floor(maxHP / 2) = 50.
    // Steel Beam accuracy is 100; at -6 accuracy stages it is 33 and a 99 roll misses.
    const state = battle(
      [{ moves: ['MOVE_STEEL_BEAM', null, null, null], pp: [5, 0, 0, 0] }, {}, {}, {}],
      missRng(),
      true,
    )
    state.battlers[0]!.mon.statStages[STAT_ACC] = MIN_STAT_STAGE
    executeTurn(state, [useMove(3, 'MOVE_STEEL_BEAM'), null, null, null], depsFor(state))

    expect(state.battlers[3]!.mon.hp).toBe(100)
    expect(state.battlers[0]!.mon.hp).toBe(50)
    expect(state.battlers[0]!.takenDmg).toBe(50)
    expect(state.battlers[0]!.takenDmgBy).toBe(3)
  })

  it('negative: Magic Guard skips Steel Beam miss self-damage, leaving takenDmgBy 0', () => {
    const state = battle(
      [
        {
          abilities: { ability: 'ABILITY_MAGIC_GUARD', innates: [null, null, null] },
          moves: ['MOVE_STEEL_BEAM', null, null, null],
          pp: [5, 0, 0, 0],
        },
        {},
        {},
        {},
      ],
      missRng(),
      true,
    )
    state.battlers[0]!.mon.statStages[STAT_ACC] = MIN_STAT_STAGE
    executeTurn(state, [useMove(3, 'MOVE_STEEL_BEAM'), null, null, null], depsFor(state))

    expect(state.battlers[0]!.mon.hp).toBe(100)
    expect(state.battlers[0]!.takenDmg).toBe(0)
    expect(state.battlers[0]!.takenDmgBy).toBe(0)
  })

  it('Powder self-damage from battler 2 using Fire move on battler 1 records takenDmgBy 1', () => {
    // CANCELLER_POWDER_STATUS, battle_util.c:3473-3474: maxHP / 4 = floor(100 / 4) =
    // 25, stored by BattleScript_MoveUsedPowder's datahpupdate (:8780-8783). The
    // move's target is battler 1, so gTakenDmgByBattler[2] = 1 (not the fallback 3).
    const state = battle(
      [
        {},
        {},
        { status2: STATUS2_POWDER, moves: ['MOVE_EMBER', null, null, null], pp: [20, 0, 0, 0] },
        {},
      ],
      zeroRng(),
      true,
    )
    const out = executeTurn(state, [null, null, useMove(1, 'MOVE_EMBER'), null], depsFor(state))

    expect(out.actions.find((a) => a.battlerId === 2)?.cancelledBy).toBe('POWDER_STATUS')
    expect(state.battlers[2]!.mon.hp).toBe(75)
    expect(state.battlers[2]!.takenDmg).toBe(25)
    expect(state.battlers[2]!.takenDmgBy).toBe(1)
  })

  it('negative: Magic Guard blocks Powder self-damage, leaving takenDmgBy 0', () => {
    const state = battle(
      [
        {},
        {},
        {
          status2: STATUS2_POWDER,
          abilities: { ability: 'ABILITY_MAGIC_GUARD', innates: [null, null, null] },
          moves: ['MOVE_EMBER', null, null, null],
          pp: [20, 0, 0, 0],
        },
        {},
      ],
      zeroRng(),
      true,
    )
    executeTurn(state, [null, null, useMove(1, 'MOVE_EMBER'), null], depsFor(state))

    expect(state.battlers[2]!.mon.hp).toBe(100)
    expect(state.battlers[2]!.takenDmg).toBe(0)
    expect(state.battlers[2]!.takenDmgBy).toBe(0)
  })
})
