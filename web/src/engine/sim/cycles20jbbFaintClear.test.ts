/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle s20jbb: FaintClearSetData's cross-battler loops at every sim faint site.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/battle_main.c):
//   :2957-2962  FaintClearSetData's wrap loop -- a wrapped battler whose wrapper is
//               the battler that just fainted loses STATUS2_WRAPPED (only the bit;
//               wrapTurns/wrapAbility stay).
//   :3009-3017  FaintClearSetData's Sky Drop loop -- a battler the fainting battler
//               lifted is freed (skyDropped/shouldClearSkyDrop/STATUS3_ON_AIR).
// FaintClearSetData runs for EVERY faint via cleareffectsonfaint, whatever dealt
// the damage. The sim used to run these loops only in applyDamage (both) and
// applyEndTurnHp (Sky Drop only). This file pins the newly wired non-applyDamage
// sites: fieldEndTurn.ts's sandstorm tick, its Toxic Terrain tick, and
// moveEffects.ts's Flame Burst splash.
import { describe, expect, it } from 'vitest'

import {
  STATUS2_WRAPPED,
  STATUS3_ON_AIR,
  STATUS_FIELD_TERRAIN_PERMANENT,
  STATUS_FIELD_TOXIC_TERRAIN,
  WEATHER_SANDSTORM_PERMANENT,
  hasFlag,
} from './constants'
import { createBattleState, createBattlerState } from './create'
import { loadSimData } from './driver/loadSimData'
import { groundingFor } from './driver/session'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import type { DamageResolution, DamageResolver, TurnLoopDeps } from './turn'
import { applyDamage, executeTurn } from './turn'
import type { ChosenAction, TurnOrderMoveView } from './turnOrder'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'

const data = loadSimData()
const SIM = data
const DATA_CONTEXT = SIM.dataContext
const RATIOS = SIM.statStageRatios
const TURN_ORDER = NEUTRAL_TURN_ORDER_CONTEXT

const freshAbilities = (): SimBattleMon['abilities'] => ({ ability: null, innates: [null, null, null] })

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

/** Every draw is 0: the accuracy roll hits; a fixed-damage resolver ignores the rest. */
function alwaysHit(): RandomSource {
  return { random16: () => 0 }
}

function fixedDamage(amount: number): DamageResolver {
  return {
    resolve: (): DamageResolution => ({
      targetDamage: amount,
      attackerDamage: null,
      unmodelled: [],
      isCriticalHit: false,
      berryReduced: false,
      isSuperEffective: false,
    }),
  }
}

/** A doubles state with no roster: four battlers, so there is no reserve on
 * either side and no end-of-turn replacement can mask a leaked cross-link. */
function doubles(a: SimBattleMon, b: SimBattleMon, c: SimBattleMon, d: SimBattleMon, rng: RandomSource): BattleState {
  return createBattleState({
    battlers: [
      createBattlerState(0, a, 0),
      createBattlerState(1, b, 0),
      createBattlerState(2, c, 0),
      createBattlerState(3, d, 0),
    ],
    rng,
  })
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

/** Links `targetId` to `dropperId` exactly as Sky Drop's release state looks. */
function linkSkyDrop(state: BattleState, targetId: number, dropperId: number): void {
  state.battlers[targetId]!.volatiles.skyDropped = true
  state.battlers[targetId]!.volatiles.skyDroppedBy = dropperId
  state.battlers[targetId]!.statuses3 |= STATUS3_ON_AIR
}

/** Links `wrappedId` to `wrapperId` exactly as ENDTURN_WRAP's state looks: the
 * bit plus wrappedBy, with wrapTurns left high enough that the end-turn ladder
 * does not clear the bit for its own reasons. */
function linkWrap(state: BattleState, wrappedId: number, wrapperId: number): void {
  state.battlers[wrappedId]!.mon.status2 |= STATUS2_WRAPPED
  state.wrappedBy[wrappedId] = wrapperId
  state.battlers[wrappedId]!.volatiles.wrapTurns = 5
}

describe('Cycle s20jbb: FaintClearSetData cross-battler loops at every faint site', () => {
  it('1. sandstorm: a dropper that faints to the weather tick frees its Sky Drop target', () => {
    // Pidgeot (Normal/Flying) is not Rock/Ground/Steel, so sandstorm hits it.
    // maxHp 100 -> tick is max(1, trunc(100/16)) = 6, so hp 6 faints.
    const dropper = monFor('SPECIES_PIDGEOT', { hp: 6, maxHp: 100 })
    const target = monFor('SPECIES_GEODUDE') // Rock/Ground: immune to the weather tick
    const state = doubles(dropper, target, monFor('SPECIES_GEODUDE'), monFor('SPECIES_GEODUDE'), alwaysHit())
    state.field.weather = WEATHER_SANDSTORM_PERMANENT
    linkSkyDrop(state, 1, 0)

    executeTurn(state, [null, null, null, null], loopDeps(state, fixedDamage(0)))

    expect(state.battlers[0]!.mon.hp).toBe(0)
    // FaintClearSetData, battle_main.c:3009-3017.
    expect(state.battlers[1]!.volatiles.skyDropped).toBe(false)
    expect(state.battlers[1]!.volatiles.shouldClearSkyDrop).toBe(false)
    expect(state.battlers[1]!.statuses3 & STATUS3_ON_AIR).toBe(0)
  })

  it('1b. sandstorm negative: a dropper that survives leaves the target skyDropped', () => {
    const dropper = monFor('SPECIES_PIDGEOT', { hp: 100, maxHp: 100 })
    const target = monFor('SPECIES_GEODUDE')
    const state = doubles(dropper, target, monFor('SPECIES_GEODUDE'), monFor('SPECIES_GEODUDE'), alwaysHit())
    state.field.weather = WEATHER_SANDSTORM_PERMANENT
    linkSkyDrop(state, 1, 0)

    executeTurn(state, [null, null, null, null], loopDeps(state, fixedDamage(0)))

    expect(state.battlers[0]!.mon.hp).toBeGreaterThan(0)
    expect(state.battlers[1]!.volatiles.skyDropped).toBe(true)
    expect(state.battlers[1]!.volatiles.skyDroppedBy).toBe(0)
    expect(state.battlers[1]!.statuses3 & STATUS3_ON_AIR).toBeTruthy()
  })

  it('2. toxic terrain: a wrapper that faints to the terrain tick clears the wrapped bit', () => {
    // Mudkip (Water, grounded, not Poison/Steel) takes trunc(maxHp/16) = 6 at
    // maxHp 100, so hp 6 faints.
    const wrapper = monFor('SPECIES_MUDKIP', { hp: 6, maxHp: 100 })
    const wrapped = monFor('SPECIES_PIDGEOT') // Flying: the terrain chip skips it
    const state = doubles(wrapper, wrapped, monFor('SPECIES_GEODUDE'), monFor('SPECIES_PIDGEOT'), alwaysHit())
    state.field.statuses = STATUS_FIELD_TOXIC_TERRAIN | STATUS_FIELD_TERRAIN_PERMANENT
    linkWrap(state, 1, 0)

    executeTurn(state, [null, null, null, null], loopDeps(state, fixedDamage(0)))

    expect(state.battlers[0]!.mon.hp).toBe(0)
    // FaintClearSetData, battle_main.c:2957-2962.
    expect(hasFlag(state.battlers[1]!.mon.status2, STATUS2_WRAPPED)).toBe(false)
  })

  it('2b. toxic terrain negative: a wrapper that survives leaves the wrapped bit set', () => {
    const wrapper = monFor('SPECIES_MUDKIP', { hp: 100, maxHp: 100 })
    const wrapped = monFor('SPECIES_PIDGEOT')
    const state = doubles(wrapper, wrapped, monFor('SPECIES_GEODUDE'), monFor('SPECIES_PIDGEOT'), alwaysHit())
    state.field.statuses = STATUS_FIELD_TOXIC_TERRAIN | STATUS_FIELD_TERRAIN_PERMANENT
    linkWrap(state, 1, 0)

    executeTurn(state, [null, null, null, null], loopDeps(state, fixedDamage(0)))

    expect(state.battlers[0]!.mon.hp).toBeGreaterThan(0)
    expect(hasFlag(state.battlers[1]!.mon.status2, STATUS2_WRAPPED)).toBe(true)
  })

  it('2c. toxic terrain negative: a wrapped battler tied to a different battler keeps the bit', () => {
    const wrapper = monFor('SPECIES_MUDKIP', { hp: 6, maxHp: 100 })
    const wrapped = monFor('SPECIES_PIDGEOT')
    const state = doubles(wrapper, wrapped, monFor('SPECIES_GEODUDE'), monFor('SPECIES_PIDGEOT'), alwaysHit())
    state.field.statuses = STATUS_FIELD_TOXIC_TERRAIN | STATUS_FIELD_TERRAIN_PERMANENT
    // Battler 2 is the real wrapper; battler 0 fainting must not release battler 1.
    linkWrap(state, 1, 2)

    executeTurn(state, [null, null, null, null], loopDeps(state, fixedDamage(0)))

    expect(state.battlers[0]!.mon.hp).toBe(0)
    expect(state.battlers[2]!.mon.hp).toBeGreaterThan(0)
    expect(hasFlag(state.battlers[1]!.mon.status2, STATUS2_WRAPPED)).toBe(true)
  })

  it('3. Flame Burst splash: a partner KO\'d by the splash frees its own Sky Drop target', () => {
    // moveEffects.ts:13170 splash = Math.max(1, Math.floor(partner.mon.hp / 4)).
    // At hp 1 that is max(1, 0) = 1, so the partner faints.
    const attacker = monFor('SPECIES_PIDGEOT', { moves: ['MOVE_FLAME_BURST', null, null, null], pp: [10, 0, 0, 0] })
    const target = monFor('SPECIES_MUDKIP', { hp: 200, maxHp: 200 })
    const heldTarget = monFor('SPECIES_GEODUDE')
    const dropperPartner = monFor('SPECIES_PIDGEOT', { hp: 1, maxHp: 100 })
    const state = doubles(attacker, target, heldTarget, dropperPartner, alwaysHit())
    // Battler 3 is battler 1's partner (targetId ^ 2), and it is the dropper.
    linkSkyDrop(state, 2, 3)

    executeTurn(state, [useMove(1, 'MOVE_FLAME_BURST'), null, null, null], loopDeps(state, fixedDamage(20)))

    expect(state.battlers[1]!.mon.hp).toBe(180) // 200 - 20 direct damage
    expect(state.battlers[3]!.mon.hp).toBe(0) // the splash's 1 damage KO'd it
    // FaintClearSetData, battle_main.c:3009-3017.
    expect(state.battlers[2]!.volatiles.skyDropped).toBe(false)
    expect(state.battlers[2]!.volatiles.shouldClearSkyDrop).toBe(false)
    expect(state.battlers[2]!.statuses3 & STATUS3_ON_AIR).toBe(0)
  })

  it('4. applyDamage still runs both loops for a faint it records itself', () => {
    const fainting = monFor('SPECIES_PIDGEOT')
    const wrapped = monFor('SPECIES_MUDKIP')
    const held = monFor('SPECIES_GEODUDE')
    const state = doubles(fainting, wrapped, held, monFor('SPECIES_MUDKIP'), alwaysHit())
    linkWrap(state, 1, 0)
    linkSkyDrop(state, 2, 0)

    const fainted: number[] = []
    applyDamage(state, 0, 999, fainted)

    expect(fainted).toEqual([0])
    expect(hasFlag(state.battlers[1]!.mon.status2, STATUS2_WRAPPED)).toBe(false)
    expect(state.battlers[2]!.volatiles.skyDropped).toBe(false)
    expect(state.battlers[2]!.volatiles.shouldClearSkyDrop).toBe(false)
    expect(state.battlers[2]!.statuses3 & STATUS3_ON_AIR).toBe(0)
  })
})
