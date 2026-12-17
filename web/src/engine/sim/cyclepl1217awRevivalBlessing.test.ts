/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// pl1217aw: Revival Blessing searches the user's half of a split party
// (GetFirstFaintedPartyIndex, src/battle_script_commands.c:9133-9159) and sends
// a revived on-field partner back out (VARIOUS_TRY_REVIVAL_BLESSING,
// src/battle_script_commands.c:8434-8461; BattleScript_EffectRevivalBlessing,
// data/battle_scripts_1.s:11835-11856).
import { describe, expect, it } from 'vitest'

import { createBattleState, createBattlerState } from './create'
import {
  BATTLE_TYPE_DOUBLE,
  BATTLE_TYPE_INGAME_PARTNER,
  BATTLE_TYPE_TWO_OPPONENTS,
  SIDE_STATUS_SPIKES,
  WEATHER_RAIN_TEMPORARY,
  hasFlag,
  setFlag,
} from './constants'
import { loadSimData } from './driver/loadSimData'
import { groundingFor } from './driver/session'
import type { BattleState, RandomSource, SimBattleMon, SimPartyMon } from './state'
import type { ChosenAction, TurnOrderMoveView } from './turnOrder'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'
import type { DamageResolver, TurnLoopDeps } from './turn'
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

function partyMon(speciesId: string, overrides: Partial<SimPartyMon> = {}): SimPartyMon {
  return {
    speciesId,
    hp: 100,
    maxHp: 100,
    level: 50,
    moves: ['MOVE_TACKLE', null, null, null],
    pp: [20, 0, 0, 0],
    itemId: null,
    abilities: noAbility,
    rawStats: { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 100 },
    nature: 'NATURE_HARDY',
    hiddenPowerType: null,
    speedDown: false,
    gender: 'MALE',
    status1: 0,
    types: ['NORMAL', 'MYSTERY', 'MYSTERY'],
    ...overrides,
  }
}

/** Every draw is 0 (accuracy always hits, no crit). */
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

const fixedDamage: DamageResolver = {
  resolve: () => ({ targetDamage: 0, attackerDamage: null, unmodelled: [] }),
}

function liveMon(moveId: string | null = null, overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return monFor('SPECIES_MUDKIP', {
    rawStats: { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 150 },
    moves: [moveId ?? 'MOVE_TACKLE', null, null, null],
    pp: [10, 0, 0, 0],
    ...overrides,
  })
}

/** Six-slot party; each entry is `hp` (maxHp 100) or `[hp, maxHp]`. */
function party(...slots: Array<number | [number, number]>): SimPartyMon[] {
  return slots.map((s) => {
    const [hp, maxHp] = Array.isArray(s) ? s : [s, 100]
    return partyMon('SPECIES_MUDKIP', { hp, maxHp })
  })
}

const allAlive = () => party(100, 100, 100, 100, 100, 100)

describe('pl1217aw - Revival Blessing split party search and revived partner send-out', () => {
  it('1a. INGAME_PARTNER: battler 2 (right half) revives party slot 4, not slot 0', () => {
    const state = createBattleState({
      battlers: [
        createBattlerState(0, liveMon(), 1),
        createBattlerState(1, liveMon(), 0),
        createBattlerState(2, liveMon('MOVE_REVIVAL_BLESSING'), 3),
        createBattlerState(3, liveMon(), 3),
      ],
      playerParty: party([0, 100], 100, 100, 100, [0, 101], 100),
      opponentParty: allAlive(),
      battleTypeFlags: BATTLE_TYPE_DOUBLE | BATTLE_TYPE_INGAME_PARTNER,
      rng: countRng(),
    })

    executeTurn(state, [null, null, useMove(2, 'MOVE_REVIVAL_BLESSING'), null], loopDeps(state, fixedDamage))

    expect(state.sides[0].party[4]!.hp).toBe(50) // trunc(101 / 2) (:8445)
    expect(state.sides[0].party[0]!.hp).toBe(0) // slot 0 is in battler 0's half
  })

  it('1b. INGAME_PARTNER: battler 0 (left half) revives party slot 0, not slot 4', () => {
    const state = createBattleState({
      battlers: [
        createBattlerState(0, liveMon('MOVE_REVIVAL_BLESSING'), 1),
        createBattlerState(1, liveMon(), 0),
        createBattlerState(2, liveMon(), 3),
        createBattlerState(3, liveMon(), 3),
      ],
      playerParty: party([0, 100], 100, 100, 100, [0, 101], 100),
      opponentParty: allAlive(),
      battleTypeFlags: BATTLE_TYPE_DOUBLE | BATTLE_TYPE_INGAME_PARTNER,
      rng: countRng(),
    })

    executeTurn(state, [useMove(0, 'MOVE_REVIVAL_BLESSING'), null, null, null], loopDeps(state, fixedDamage))

    expect(state.sides[0].party[0]!.hp).toBe(50)
    expect(state.sides[0].party[4]!.hp).toBe(0)
  })

  it('2a. TWO_OPPONENTS: opponent battler 3 (right half) revives slot 4, not slot 1', () => {
    const state = createBattleState({
      battlers: [
        createBattlerState(0, liveMon(), 0),
        createBattlerState(1, liveMon(), 0),
        createBattlerState(2, liveMon(), 1),
        createBattlerState(3, liveMon('MOVE_REVIVAL_BLESSING'), 3),
      ],
      playerParty: allAlive(),
      opponentParty: party(100, [0, 100], 100, 100, [0, 121], 100),
      battleTypeFlags: BATTLE_TYPE_DOUBLE | BATTLE_TYPE_TWO_OPPONENTS,
      rng: countRng(),
    })

    executeTurn(state, [null, null, null, useMove(3, 'MOVE_REVIVAL_BLESSING')], loopDeps(state, fixedDamage))

    expect(state.sides[1].party[4]!.hp).toBe(60) // trunc(121 / 2)
    expect(state.sides[1].party[1]!.hp).toBe(0) // slot 1 is battler 1's half
  })

  it('2b. TWO_OPPONENTS: opponent battler 1 (left half) revives slot 1, not slot 4', () => {
    const state = createBattleState({
      battlers: [
        createBattlerState(0, liveMon(), 0),
        createBattlerState(1, liveMon('MOVE_REVIVAL_BLESSING'), 0),
        createBattlerState(2, liveMon(), 1),
        createBattlerState(3, liveMon(), 3),
      ],
      playerParty: allAlive(),
      opponentParty: party(100, [0, 100], 100, 100, [0, 121], 100),
      battleTypeFlags: BATTLE_TYPE_DOUBLE | BATTLE_TYPE_TWO_OPPONENTS,
      rng: countRng(),
    })

    executeTurn(state, [null, useMove(1, 'MOVE_REVIVAL_BLESSING'), null, null], loopDeps(state, fixedDamage))

    expect(state.sides[1].party[1]!.hp).toBe(50)
    expect(state.sides[1].party[4]!.hp).toBe(0)
  })

  it('3. INGAME_PARTNER without TWO_OPPONENTS: opponent battler 3 searches all six slots', () => {
    const state = createBattleState({
      battlers: [
        createBattlerState(0, liveMon(), 0),
        createBattlerState(1, liveMon(), 0),
        createBattlerState(2, liveMon(), 3),
        createBattlerState(3, liveMon('MOVE_REVIVAL_BLESSING'), 3),
      ],
      playerParty: allAlive(),
      opponentParty: party(100, [0, 100], 100, 100, [0, 121], 100),
      battleTypeFlags: BATTLE_TYPE_DOUBLE | BATTLE_TYPE_INGAME_PARTNER,
      rng: countRng(),
    })

    executeTurn(state, [null, null, null, useMove(3, 'MOVE_REVIVAL_BLESSING')], loopDeps(state, fixedDamage))

    // :9136-9145 splits the opponent side only under BATTLE_TYPE_TWO_OPPONENTS,
    // so INGAME_PARTNER alone leaves battler 3 scanning 0..5: slot 1 wins.
    expect(state.sides[1].party[1]!.hp).toBe(50)
    expect(state.sides[1].party[4]!.hp).toBe(0)
  })

  it('4. plain double: a revived absent partner is sent back out at half max HP', () => {
    const state = createBattleState({
      battlers: [
        createBattlerState(0, liveMon('MOVE_REVIVAL_BLESSING'), 0),
        createBattlerState(1, liveMon(), 0),
        createBattlerState(2, liveMon(null, { hp: 0, maxHp: 121 }), 2),
        createBattlerState(3, liveMon(), 1),
      ],
      playerParty: party(100, 100, [0, 121], 100, 100, 100),
      opponentParty: allAlive(),
      battleTypeFlags: BATTLE_TYPE_DOUBLE,
      rng: countRng(),
    })
    state.absentBattlerFlags = setFlag(0, 1 << 2)

    executeTurn(state, [useMove(0, 'MOVE_REVIVAL_BLESSING'), null, null, null], loopDeps(state, fixedDamage))

    expect(state.absentBattlerFlags & (1 << 2)).toBe(0) // switchinanim clears the bit (:5051)
    expect(state.battlers[2]!.partyIndex).toBe(2)
    expect(state.battlers[2]!.mon.hp).toBe(60) // floor(121 / 2) (:8445)
    expect(state.sides[0].party[2]!.hp).toBe(60)
  })

  it('5. single battle: unchanged, revives the lowest fainted slot and nobody is sent out', () => {
    const state = createBattleState({
      battlers: [
        createBattlerState(0, liveMon('MOVE_REVIVAL_BLESSING'), 0),
        createBattlerState(1, liveMon(), 0),
      ],
      playerParty: party(100, [0, 121], [0, 100], 100, 100, 100),
      opponentParty: party(100),
      rng: countRng(),
    })

    executeTurn(state, [useMove(0, 'MOVE_REVIVAL_BLESSING'), null], loopDeps(state, fixedDamage))

    expect(state.sides[0].party[1]!.hp).toBe(60)
    expect(state.sides[0].party[2]!.hp).toBe(0)
    expect(state.battlers[0]!.partyIndex).toBe(0)
    expect(state.battlers[0]!.mon.hp).toBe(100) // user untouched
    expect(state.battlers[2]).toBeNull()
    expect(state.absentBattlerFlags).toBe(0)
  })

  it('6. send-out runs entry hazards and switch-in abilities on the revived partner', () => {
    const revivedSlot = partyMon('SPECIES_MUDKIP', {
      hp: 0,
      maxHp: 121,
      abilities: { ability: 'ABILITY_DRIZZLE', innates: [null, null, null] },
    })
    const playerParty = party(100, 100, 100, 100, 100, 100)
    playerParty[2] = revivedSlot
    const state = createBattleState({
      battlers: [
        createBattlerState(0, liveMon('MOVE_REVIVAL_BLESSING'), 0),
        createBattlerState(1, liveMon(), 0),
        createBattlerState(2, liveMon(null, { hp: 0, maxHp: 121 }), 2),
        createBattlerState(3, liveMon(), 1),
      ],
      playerParty,
      opponentParty: allAlive(),
      battleTypeFlags: BATTLE_TYPE_DOUBLE,
      rng: countRng(),
    })
    state.sides[0].statuses = setFlag(state.sides[0].statuses, SIDE_STATUS_SPIKES)
    state.sides[0].timers.spikesAmount = 1

    executeTurn(state, [useMove(0, 'MOVE_REVIVAL_BLESSING'), null, null, null], loopDeps(state, fixedDamage))

    // Spikes 1 layer: (5 - 1) * 2 = 8 -> trunc(121 / 8) = 15; 60 - 15 = 45
    // (hazards.ts HAZARD_MODE_SPIKES, battle_script_commands.c:8730-8742).
    expect(state.battlers[2]!.mon.hp).toBe(45)
    // Drizzle on entry sets rain (switchInAbility.ts WEATHER_SETTER_MAP).
    expect(hasFlag(state.field.weather, WEATHER_RAIN_TEMPORARY)).toBe(true)
  })
})
