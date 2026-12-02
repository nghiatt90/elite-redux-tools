/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// cyclece2b: isMagicGuardProtected must respect ability suppression (Gastro Acid
// and Neutralizing Gas, with Ability Shield exemption), while Magic Room still
// protects even when the ability is suppressed, and innate Magic Guard behaves
// identically to main-slot Magic Guard.
//
// C sources:
// - IsMagicGuardProtected (battle_util.c:8923-8928):
//   RETURN_ABILITY_IF_FLAG(battler, FALSE, magicGuard); if (isMagicRoomActive()) return TRUE; return FALSE;
// - ON_ABILITY / RETURN_ABILITY_IF_FLAG (include/battle_util.h:269-277):
//   walks all slots (ability + innates) and skips any slot where IsSuppressed(battler, ability, FALSE) is true.
// - IsSuppressed (battle_util.c:9254-9261):
//   when Neutralizing Gas or STATUS3_GASTRO_ACID is active (unless unsuppressable),
//   returns !DoesBattlerHaveAbilityShield(battler).
// - Steel Beam self-damage (data/battle_scripts_1.s:90-92): dmg_1_2_attackerhp -> floor(maxHP / 2).
// - EFFECT_RECOIL_IF_MISS crash damage (data/battle_scripts_1.s:4148-4165): floor(maxHP / 2).
// - ENDTURN_POISON (battle_util.c:2507-2512): max(1, floor(maxHP / 8)).
import { describe, expect, it } from 'vitest'

import {
  STAT_ACC,
  STATUS1_POISON,
  STATUS3_GASTRO_ACID,
  STATUS_FIELD_MAGIC_ROOM,
} from './constants'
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
const innateOnly = (ability: string): SimBattleMon['abilities'] => ({ ability: null, innates: [ability, null, null] })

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

function battle(mon: Partial<SimBattleMon> = {}, rng: RandomSource = scriptedRng([0, 0, 0, 0])): BattleState {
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
const HIGH_JUMP_KICK_MOVES: SimBattleMon['moves'] = ['MOVE_HIGH_JUMP_KICK', null, null, null]
const HIGH_JUMP_KICK_PP: SimBattleMon['pp'] = [10, 0, 0, 0]

// Cmd_accuracycheck: Random() % 100 >= accuracy is a miss. With STAT_ACC at 0 (-6 stages),
// a 90/100 accuracy move scales to ~30, so a 99 roll misses; a 0 roll always hits.
const MISS_RNG = () => scriptedRng(Array<number>(8).fill(99))

describe('cyclece2b - Magic Guard suppression via Gastro Acid', () => {
  it('Steel Beam: unsuppressed Magic Guard takes 0 self-damage; Gastro Acid causes floor(maxHP / 2) = 50 self-damage', () => {
    const control = battle({ moves: STEEL_BEAM_MOVES, pp: STEEL_BEAM_PP, abilities: only('ABILITY_MAGIC_GUARD') })
    executeTurn(control, [useMove(1, 'MOVE_STEEL_BEAM'), null], LOOP_DEPS)
    expect(control.battlers[1]!.mon.hp).toBe(70)
    expect(control.battlers[0]!.mon.hp).toBe(100)

    const suppressed = battle({ moves: STEEL_BEAM_MOVES, pp: STEEL_BEAM_PP, abilities: only('ABILITY_MAGIC_GUARD') })
    suppressed.battlers[0]!.statuses3 |= STATUS3_GASTRO_ACID
    executeTurn(suppressed, [useMove(1, 'MOVE_STEEL_BEAM'), null], LOOP_DEPS)
    expect(suppressed.battlers[1]!.mon.hp).toBe(70)
    expect(suppressed.battlers[0]!.mon.hp).toBe(50)
  })

  it('EFFECT_RECOIL_IF_MISS: unsuppressed Magic Guard takes 0 crash damage; Gastro Acid causes floor(maxHP / 2) = 50 crash damage', () => {
    const control = battle(
      { moves: HIGH_JUMP_KICK_MOVES, pp: HIGH_JUMP_KICK_PP, abilities: only('ABILITY_MAGIC_GUARD') },
      MISS_RNG(),
    )
    control.battlers[0]!.mon.statStages[STAT_ACC] = 0
    executeTurn(control, [useMove(1, 'MOVE_HIGH_JUMP_KICK'), null], LOOP_DEPS)
    expect(control.battlers[1]!.mon.hp).toBe(100)
    expect(control.battlers[0]!.mon.hp).toBe(100)

    const suppressed = battle(
      { moves: HIGH_JUMP_KICK_MOVES, pp: HIGH_JUMP_KICK_PP, abilities: only('ABILITY_MAGIC_GUARD') },
      MISS_RNG(),
    )
    suppressed.battlers[0]!.mon.statStages[STAT_ACC] = 0
    suppressed.battlers[0]!.statuses3 |= STATUS3_GASTRO_ACID
    executeTurn(suppressed, [useMove(1, 'MOVE_HIGH_JUMP_KICK'), null], LOOP_DEPS)
    expect(suppressed.battlers[1]!.mon.hp).toBe(100)
    expect(suppressed.battlers[0]!.mon.hp).toBe(50)
  })

  it('End-turn poison: unsuppressed Magic Guard takes 0; Gastro Acid causes max(1, floor(maxHP / 8)) = 12 damage', () => {
    const control = battle({ status1: STATUS1_POISON, abilities: only('ABILITY_MAGIC_GUARD') })
    executeTurn(control, [null, null], LOOP_DEPS)
    expect(control.battlers[0]!.mon.hp).toBe(100)

    const suppressed = battle({ status1: STATUS1_POISON, abilities: only('ABILITY_MAGIC_GUARD') })
    suppressed.battlers[0]!.statuses3 |= STATUS3_GASTRO_ACID
    executeTurn(suppressed, [null, null], LOOP_DEPS)
    expect(suppressed.battlers[0]!.mon.hp).toBe(88)
  })
})

describe('cyclece2b - Neutralizing Gas and Ability Shield', () => {
  it('Neutralizing Gas removes Magic Guard protection (100 -> 88 poison damage), while Ability Shield preserves it (100)', () => {
    const gassed = battle({ status1: STATUS1_POISON, abilities: only('ABILITY_MAGIC_GUARD') })
    gassed.field.timers.neutralizingGas = true
    executeTurn(gassed, [null, null], LOOP_DEPS)
    expect(gassed.battlers[0]!.mon.hp).toBe(88)

    const shielded = battle({
      status1: STATUS1_POISON,
      abilities: only('ABILITY_MAGIC_GUARD'),
      itemId: 'ITEM_ABILITY_SHIELD',
    })
    shielded.field.timers.neutralizingGas = true
    executeTurn(shielded, [null, null], LOOP_DEPS)
    expect(shielded.battlers[0]!.mon.hp).toBe(100)
  })
})

describe('cyclece2b - Magic Room fallback when ability is suppressed', () => {
  it('Magic Room protects even when Magic Guard is suppressed by Gastro Acid and Neutralizing Gas', () => {
    const state = battle({ status1: STATUS1_POISON, abilities: only('ABILITY_MAGIC_GUARD') })
    state.battlers[0]!.statuses3 |= STATUS3_GASTRO_ACID
    state.field.timers.neutralizingGas = true
    state.field.statuses |= STATUS_FIELD_MAGIC_ROOM
    executeTurn(state, [null, null], LOOP_DEPS)
    expect(state.battlers[0]!.mon.hp).toBe(100)
  })
})

describe('cyclece2b - Magic Guard as an innate', () => {
  it('Innate Magic Guard protects unsuppressed (100) and is suppressed under Gastro Acid (88)', () => {
    const control = battle({ status1: STATUS1_POISON, abilities: innateOnly('ABILITY_MAGIC_GUARD') })
    executeTurn(control, [null, null], LOOP_DEPS)
    expect(control.battlers[0]!.mon.hp).toBe(100)

    const suppressed = battle({ status1: STATUS1_POISON, abilities: innateOnly('ABILITY_MAGIC_GUARD') })
    suppressed.battlers[0]!.statuses3 |= STATUS3_GASTRO_ACID
    executeTurn(suppressed, [null, null], LOOP_DEPS)
    expect(suppressed.battlers[0]!.mon.hp).toBe(88)
  })
})
