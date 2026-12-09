/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle SkyDropHazards: BattleScript_EffectSkyDrop's second turn applies the
// released target's own entry hazards.
//
// C at the pinned SHA (pipeline/.upstream/eliteredux-source):
// - data/battle_scripts_1.s:5844-5845, the tail of BattleScript_EffectSkyDrop:
//     tryfaintmon BS_TARGET, FALSE, NULL
//     dohazarddamage BS_TARGET
// - src/battle_script_commands.c:8711-8836, VARIOUS_DO_HAZARD_DAMAGE. Every case
//   opens with `if (!IsBattlerAlive(gActiveBattler)) break;` (:8713), so a target
//   that fainted to the hit gets no hazard step. `dohazarddamage` with no second
//   argument starts at HAZARD_MODE_SPIKES (include/constants/battle_script_commands.h:288),
//   and each case BattleScriptCalls the next (data/battle_scripts_1.s:7690-7712).
// - src/battle_util.c:6679-6683, IsBattlerGrounded: a Flying-type target is never
//   grounded (unless Gravity/Ingrain/Smack Down/Iron Ball, none set here).
//
// Damage derivation, level 50, Atk == Def == 100:
//   Seismic Toss is EFFECT_SKY_DROP (fixed damage = user's level, :2612-2614 in
//   turn.ts) -> exactly 50 damage on turn two.
//   Spikes, 1 layer: maxHp / ((5 - 1) * 2) = 100 / 8 = 12 (:8736-8738).
//   Poison end-of-turn chip: maxHp / 8 = 12 (endTurn.ts runPoison).
//   Toxic poison end-of-turn chip: first counter increment to 1, 100 * 1 / 16 = 6.
//
// Draw order: turn one's accuracy roll, then (turn two, fixed damage) the harmless
// crit/damage draws the resolver still makes; scriptedRng's tail is 0, which hits
// (0 % 100 = 0 < accuracy) and is the max roll.
import { describe, expect, it } from 'vitest'

import type { BridgeDeps } from './bridge'
import {
  hasFlag,
  SIDE_STATUS_SPIKES,
  SIDE_STATUS_TOXIC_SPIKES,
  STATUS1_POISON,
  STATUS1_TOXIC_POISON,
} from './constants'
import { createBattleState, createBattlerState } from './create'
import type { BridgeDamageResolverDeps } from './damageResolver'
import { createBridgeDamageResolver } from './damageResolver'
import { loadSimData } from './driver/loadSimData'
import { groundingFor } from './driver/session'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import type { DamageResolver, TurnLoopDeps } from './turn'
import { executeTurn } from './turn'
import type { ChosenAction, TurnOrderMoveView } from './turnOrder'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'

const SIM = loadSimData()
const DATA_CONTEXT = SIM.dataContext
const RATIOS = SIM.statStageRatios
const TURN_ORDER = NEUTRAL_TURN_ORDER_CONTEXT

const freshAbilities = (): SimBattleMon['abilities'] => ({ ability: null, innates: [null, null, null] })

const FAST_STATS = { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 200 }
const SLOW_STATS = { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 100 }

function monFor(speciesId: string, overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  const s = SIM.speciesById.get(speciesId) as { types: string[] } | undefined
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
    abilities: freshAbilities(),
    gender: 'MALE',
    status1: 0,
    status2: 0,
    ...overrides,
  }
}

function scriptedRng(values: number[]): RandomSource & { calls: number } {
  let idx = 0
  const rng = {
    calls: 0,
    random16: () => {
      rng.calls++
      const value = values[idx] ?? 0
      idx++
      return value
    },
  }
  return rng
}

function battle(a: SimBattleMon, b: SimBattleMon, rng: RandomSource): BattleState {
  return createBattleState({ battlers: [createBattlerState(0, a, 0), createBattlerState(1, b, 0)], rng })
}

function viewOf(moveId: string): TurnOrderMoveView {
  const m = DATA_CONTEXT.move(moveId)
  if (!m) throw new Error(`moves.json has no ${moveId}`)
  return {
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
}

function useMove(target: number, moveId: string): ChosenAction {
  const view = viewOf(moveId)
  return { action: 'USE_MOVE', moveToBeUsed: view, chosenMove: view, target }
}

function bridgeDamage(state: BattleState, random: RandomSource): DamageResolver {
  const bridge: BridgeDeps = {
    grounding: groundingFor(SIM, state),
    turnOrder: TURN_ORDER,
    statStageRatios: RATIOS,
    dataContext: DATA_CONTEXT,
    inverseBattle: false,
  }
  const deps: BridgeDamageResolverDeps = {
    ...bridge,
    moveData: SIM.moveData,
    typeChart: SIM.typeChart,
    inverseTypeChart: SIM.inverseTypeChart,
    moveBehaviors: SIM.moveBehaviors,
    battleConstants: SIM.battleConstants,
    random,
  }
  return createBridgeDamageResolver(deps)
}

function loopDeps(state: BattleState, damage: DamageResolver): TurnLoopDeps {
  return {
    turnOrder: TURN_ORDER,
    grounding: groundingFor(SIM, state),
    damage,
    statStageRatios: RATIOS,
    dataContext: DATA_CONTEXT,
    hazardTypes: { typeChart: SIM.typeChart, inverseTypeChart: SIM.inverseTypeChart, inverseBattle: false },
  }
}

/** The Seismic Toss user. It is faster, so it owns turn-order slot 0 in executeTurn. */
function attackerMon(): SimBattleMon {
  return monFor('SPECIES_PIDGEOT', {
    rawStats: { ...FAST_STATS },
    moves: ['MOVE_SEISMIC_TOSS', null, null, null],
    pp: [10, 0, 0, 0],
    level: 50,
  })
}

/** Puts the target (battler 1) on the air: `executeTurn` with the attacker's charge turn. */
function chargeTarget(state: BattleState, deps: TurnLoopDeps): void {
  const out = executeTurn(state, [useMove(1, 'MOVE_SEISMIC_TOSS'), null], deps)
  expect(out.actions[0].targetDamage).toBeNull()
  expect(state.battlers[1]!.volatiles.skyDropped).toBe(true)
}

function toxicSpikes(state: BattleState, amount: number): void {
  state.sides[1].statuses |= SIDE_STATUS_TOXIC_SPIKES
  state.sides[1].timers.toxicSpikesAmount = amount
}

describe('Cycle SkyDropHazards: Sky Drop release applies the target-side hazards', () => {
  it('(a) 1 layer of Toxic Spikes poisons the released, grounded, non-Poison target', () => {
    // turn.ts:5088-5124 clears skyDropped/ON_AIR, then the hit loop deals 50 (Seismic
    // Toss = user level); dohazarddamage BS_TARGET then poisons (battle_script_commands.c:8769-8770).
    const foe = monFor('SPECIES_MUDKIP', { rawStats: { ...SLOW_STATS }, hp: 100, maxHp: 100 })
    const state = battle(attackerMon(), foe, scriptedRng([0]))
    const deps = loopDeps(state, bridgeDamage(state, state.rng))
    chargeTarget(state, deps)
    toxicSpikes(state, 1)

    const out = executeTurn(state, [useMove(1, 'MOVE_SEISMIC_TOSS'), null], deps)

    expect(out.actions[0].targetDamage).toBe(50) // the Seismic Toss hit landed
    expect(hasFlag(state.battlers[1]!.mon.status1, STATUS1_POISON)).toBe(true)
    expect(hasFlag(state.battlers[1]!.mon.status1, STATUS1_TOXIC_POISON)).toBe(false)
    // 100 - 50 (hit) - 12 (poison chip = maxHp / 8) = 38.
    expect(state.battlers[1]!.mon.hp).toBe(38)
  })

  it('(b) 2 layers of Toxic Spikes inflict toxic poison', () => {
    const foe = monFor('SPECIES_MUDKIP', { rawStats: { ...SLOW_STATS }, hp: 100, maxHp: 100 })
    const state = battle(attackerMon(), foe, scriptedRng([0]))
    const deps = loopDeps(state, bridgeDamage(state, state.rng))
    chargeTarget(state, deps)
    toxicSpikes(state, 2)

    const out = executeTurn(state, [useMove(1, 'MOVE_SEISMIC_TOSS'), null], deps)

    expect(out.actions[0].targetDamage).toBe(50)
    expect(hasFlag(state.battlers[1]!.mon.status1, STATUS1_TOXIC_POISON)).toBe(true)
    expect(hasFlag(state.battlers[1]!.mon.status1, STATUS1_POISON)).toBe(false)
    // 100 - 50 - 6 (toxic counter 1: 100 * 1 / 16) = 44.
    expect(state.battlers[1]!.mon.hp).toBe(44)
  })

  it('(c) Spikes on the target side also damage the released target', () => {
    const foe = monFor('SPECIES_MUDKIP', { rawStats: { ...SLOW_STATS }, hp: 100, maxHp: 100 })
    const state = battle(attackerMon(), foe, scriptedRng([0]))
    const deps = loopDeps(state, bridgeDamage(state, state.rng))
    chargeTarget(state, deps)
    state.sides[1].statuses |= SIDE_STATUS_SPIKES
    state.sides[1].timers.spikesAmount = 1

    const out = executeTurn(state, [useMove(1, 'MOVE_SEISMIC_TOSS'), null], deps)

    expect(out.actions[0].targetDamage).toBe(50)
    // 100 - 50 - 12 (Spikes: maxHp / ((5 - 1) * 2)) = 38.
    expect(state.battlers[1]!.mon.hp).toBe(38)
    expect(state.battlers[1]!.mon.status1).toBe(0)
  })

  it('(d) negative: a Flying-type target is not grounded, so Toxic Spikes do nothing', () => {
    // IsBattlerGrounded (:6679-6683) returns false for a Flying type before
    // CheckLevitatingEffects, and HAZARD_MODE_POISON_SPIKES REQUIRES it (:8761).
    const foe = monFor('SPECIES_PIDGEOT', { rawStats: { ...SLOW_STATS }, hp: 100, maxHp: 100 })
    const state = battle(attackerMon(), foe, scriptedRng([0]))
    const deps = loopDeps(state, bridgeDamage(state, state.rng))
    chargeTarget(state, deps)
    toxicSpikes(state, 2)

    const out = executeTurn(state, [useMove(1, 'MOVE_SEISMIC_TOSS'), null], deps)

    expect(out.actions[0].targetDamage).toBe(50)
    expect(state.battlers[1]!.mon.status1).toBe(0)
    expect(state.battlers[1]!.mon.hp).toBe(50) // only the hit
  })

  it('(e) negative: a target that faints to the hit gets no hazard step', () => {
    // VARIOUS_DO_HAZARD_DAMAGE opens with IsBattlerAlive (:8713); the target is at 0.
    const foe = monFor('SPECIES_MUDKIP', { rawStats: { ...SLOW_STATS }, hp: 40, maxHp: 100 })
    const state = battle(attackerMon(), foe, scriptedRng([0]))
    const deps = loopDeps(state, bridgeDamage(state, state.rng))
    chargeTarget(state, deps)
    toxicSpikes(state, 1)

    const out = executeTurn(state, [useMove(1, 'MOVE_SEISMIC_TOSS'), null], deps)

    expect(out.actions[0].targetDamage).toBe(50)
    expect(out.actions[0].fainted).toContain(1)
    expect(state.battlers[1]!.mon.hp).toBe(0)
    expect(state.battlers[1]!.mon.status1).toBe(0)
  })

  it('negative: the clearskydrop fail branch jumps to MoveEnd and runs no hazards', () => {
    // turn.ts:5090-5121 (clearskydrop BS_TARGET, BattleScript_MoveEnd at
    // battle_script_commands.c:8669) returns before the damage path, so the
    // `dohazarddamage BS_TARGET` after tryfaintmon is never reached.
    const foe = monFor('SPECIES_MUDKIP', { rawStats: { ...SLOW_STATS }, hp: 100, maxHp: 100 })
    const state = battle(attackerMon(), foe, scriptedRng([0]))
    const deps = loopDeps(state, bridgeDamage(state, state.rng))
    chargeTarget(state, deps)
    state.battlers[1]!.volatiles.skyDropped = false
    toxicSpikes(state, 1)

    const out = executeTurn(state, [useMove(1, 'MOVE_SEISMIC_TOSS'), null], deps)

    expect(out.actions[0].targetDamage).toBeNull()
    expect(state.battlers[1]!.mon.hp).toBe(100)
    expect(state.battlers[1]!.mon.status1).toBe(0)
  })
})
