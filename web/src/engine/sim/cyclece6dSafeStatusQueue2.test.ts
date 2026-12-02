/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createBattleState, createBattlerState } from './create'
import type { MoveBehaviors } from '../basePower'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import type { ChosenAction, TurnOrderMoveView } from './turnOrder'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'
import type { DamageResolver, TurnLoopDeps } from './turn'
import { executeTurn } from './turn'
import type { GroundingContext } from './grounding'
import type { SimDataContext, SimItemData, SimMoveData, SimSpeciesData } from './dataContext'
import { STATUS1_BURN, STATUS1_PARALYSIS, STATUS1_POISON } from './constants'

const DATA_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'data', 'v2.65beta')
const snapshot = <T,>(name: string) => JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8')) as T
const rawMoves = snapshot<Array<Record<string, unknown>>>('moves.json')
const movesById = new Map(rawMoves.map((m) => [m.id as string, m]))
const rawItems = snapshot<Array<Record<string, unknown>>>('items.json')
const itemsById = new Map(rawItems.map((item) => [item.id as string, item]))
const rawSpecies = snapshot<Array<Record<string, unknown>>>('species.json')
const speciesById = new Map(rawSpecies.map((s) => [s.id as string, s]))
const typeChart = snapshot<Record<string, unknown>>('types.json')
const inverseTypeChart = snapshot<Record<string, unknown>>('typesInverse.json')
const moveBehaviors = snapshot<{ behaviors: MoveBehaviors }>('moveBehaviors.json').behaviors

function requireMove(id: string): SimMoveData {
  const m = movesById.get(id)
  if (!m) throw new Error(`moves.json has no ${id}`)
  return {
    id,
    power: m.power as number,
    type: m.type as string | null,
    split: m.split as SimMoveData['split'],
    effect: m.effect as string | null,
    flags: (m.flags as Record<string, true>) ?? {},
    accuracy: m.accuracy as number,
    hitsAir: m.hitsAir as SimMoveData['hitsAir'],
    type2: m.type2 as string | null,
    target: m.target as string,
    argument: (m.argument ?? null) as SimMoveData['argument'],
    argumentInt: (m.argumentInt ?? null) as number | null,
    effectChance: m.effectChance as number | undefined,
    priority: m.priority as number | undefined,
    sheerForceBoost: m.sheerForceBoost as true | undefined,
    pp: m.pp as number,
    customBehavior: (m.customBehavior ?? null) as SimMoveData['customBehavior'],
  }
}

function requireItem(id: string): SimItemData {
  const it = itemsById.get(id)
  if (!it) throw new Error(`items.json has no ${id}`)
  return {
    id,
    resolvedHoldEffect: (it.resolvedHoldEffect as string | null) ?? null,
    holdEffectStrength: (it.holdEffectStrength as number | null) ?? null,
    holdEffectType: (it.holdEffectType as string | null) ?? null,
    naturalGift: (it.naturalGift as SimItemData['naturalGift']) ?? null,
    grouping: (it.grouping as string | null) ?? null,
  }
}

function requireSpecies(id: string): SimSpeciesData {
  const s = speciesById.get(id)
  if (!s) throw new Error(`species.json has no ${id}`)
  return {
    id,
    baseStats: s.baseStats as SimSpeciesData['baseStats'],
    types: ((s.types as string[] | undefined) ?? []).map((t) => t.replace(/^TYPE_/, '')),
    abilities: ((s.abilities as (string | null)[] | undefined) ?? []).slice(),
    innates: ((s.innates as (string | null)[] | undefined) ?? []).slice(),
    weight: (s.weight as number | undefined) ?? 0,
    formOf: (s.formOf as string | null | undefined) ?? null,
  }
}

const RATIOS: [number, number][] = [
  [2, 8], [2, 7], [2, 6], [2, 5], [2, 4], [2, 3], [1, 1], [3, 2], [4, 2], [5, 2], [6, 2], [7, 2], [8, 2],
]

const GROUNDING: GroundingContext = {
  holdEffectOf: () => null,
  monotypeChampType: null,
  isCluelessOnField: false,
  attackerHasMoldBreaker: false,
}

const DATA_CONTEXT: SimDataContext = {
  species: (id) => (speciesById.has(id) ? requireSpecies(id) : undefined),
  item: (id) => (itemsById.has(id) ? requireItem(id) : undefined),
  move: (id) => (movesById.has(id) ? requireMove(id) : undefined),
}

function mon(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return {
    speciesId: 'SPECIES_MUDKIP',
    rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 },
    moves: ['MOVE_TACKLE', null, null, null],
    pp: [35, 0, 0, 0],
    hp: 100,
    maxHp: 100,
    itemId: null,
    statStages: [],
    types: ['NORMAL', 'MYSTERY', 'MYSTERY'],
    level: 50,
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

type BattlerSpec = {
  spe?: number
  hp?: number
  maxHp?: number
  speciesId?: string
  abilities?: SimBattleMon['abilities']
  moves?: SimBattleMon['moves']
  pp?: SimBattleMon['pp']
  types?: [string, string, string]
  gender?: SimBattleMon['gender']
  status2?: number
  substituteHp?: number
}

function battle(specs: BattlerSpec[], rng: RandomSource): BattleState {
  const state = createBattleState({
    battlers: specs.map((s, i) =>
      createBattlerState(
        i,
        mon({
          speciesId: s.speciesId ?? 'SPECIES_MUDKIP',
          rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: s.spe ?? (i === 0 ? 100 : 50) },
          hp: s.hp ?? 100,
          maxHp: s.maxHp ?? 100,
          abilities: s.abilities ?? { ability: null, innates: [null, null, null] },
          moves: s.moves ?? ['MOVE_TACKLE', null, null, null],
          pp: s.pp ? ([...s.pp] as SimBattleMon['pp']) : [35, 0, 0, 0],
          types: s.types ?? ['NORMAL', 'MYSTERY', 'MYSTERY'],
          gender: s.gender ?? (i === 0 ? 'FEMALE' : 'MALE'),
          status2: s.status2 ?? 0,
        }),
        0,
      ),
    ),
    rng,
  })
  specs.forEach((s, i) => {
    if (s.substituteHp !== undefined) {
      state.battlers[i]!.volatiles.substituteHp = s.substituteHp
    }
  })
  return state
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

function useMove(target: number, moveData: SimMoveData): ChosenAction {
  const view: TurnOrderMoveView = {
    id: moveData.id,
    priority: moveData.priority ?? 0,
    effect: moveData.effect,
    isStatus: moveData.split === 'STATUS',
    resolvedType: moveData.type ?? 'NORMAL',
    power: moveData.power,
    flags: moveData.flags,
    split: moveData.split ?? 'STATUS',
    hasStrongJawBoostFlag: false,
    isKeenEdge: false,
    naturalGiftPriority: 0,
    isGrassyTerrainAffected: false,
    myceliumMightAffected: false,
  }
  return { action: 'USE_MOVE', moveToBeUsed: view, chosenMove: view, target }
}

function fixedDamage(amount: number, isCriticalHit = false): DamageResolver {
  return {
    resolve: () => ({
      targetDamage: amount,
      attackerDamage: null,
      unmodelled: [],
      isCriticalHit,
      berryReduced: false,
      isSuperEffective: false,
    }),
  }
}

function testDeps(damage: DamageResolver = fixedDamage(20), grounding: GroundingContext = GROUNDING): TurnLoopDeps {
  const { isBattlerGrounded: _dropped, ...rest } = NEUTRAL_TURN_ORDER_CONTEXT
  return {
    turnOrder: rest,
    grounding,
    damage,
    statStageRatios: RATIOS,
    dataContext: DATA_CONTEXT,
    moveBehaviors,
    hazardTypes: { typeChart: typeChart as never, inverseTypeChart: inverseTypeChart as never, inverseBattle: false },
  }
}

const move = (id: string): SimMoveData => requireMove(id)
const slot = (...ids: string[]): SimBattleMon['moves'] => [ids[0] ?? null, ids[1] ?? null, ids[2] ?? null, ids[3] ?? null]
const pps: SimBattleMon['pp'] = [20, 20, 0, 0]

describe('AbilityStatusEffectSafe onAttacker queue, Static/Flame Body family (abilities.cc:277-284, 610-618, 1126-1134)', () => {
  // Static (ON_EITHER, abilities.cc:610-618) is AbilityStatusEffectSafe(MOVE_EFFECT_PARALYSIS): contact 30% else 10%,
  // gated by CanBeParalyzed. The Safe script only writes gBattleScripting.moveEffect and runs after the onAttacker
  // loop (battle_scripts_1.s:10588-10598); HandleAttackerAbility runs slots high-to-low (battle_util.c:9018), so the
  // last firing hook wins. Flaming Jaws (plain AbilityStatusEffect, abilities.cc:6669-6676) burns a FLAG_STRONG_JAW_BOOST
  // move on Random() % 2. MOVE_IRON_FANGS is contact + biteBased, accuracy 100, effectChance 0 (no move-side roll).
  it('Safe Static then plain Flaming Jaws -> only the last writer (burn) lands', () => {
    // Slots high-to-low: innates[1] (STATIC) -> innates[0] (FLAMING_JAWS).
    // RNG order: [accuracy (0 < 100), Static (% 100 < 30 -> 0), Flaming Jaws (% 2 !== 0 -> 1)]
    const rng = scriptedRng([0, 0, 1])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_FLAMING_JAWS', 'ABILITY_STATIC', null] },
          moves: slot('MOVE_IRON_FANGS'),
          pp: pps,
        },
        {},
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_IRON_FANGS')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_BURN)
    expect(state.battlers[1]!.mon.status1 & STATUS1_PARALYSIS).toBe(0)
  })

  // Reversed slot order: Static fires last, so its queued paralysis overwrites the earlier burn.
  it('plain Flaming Jaws then Safe Static -> only paralysis lands', () => {
    // Slots high-to-low: innates[1] (FLAMING_JAWS) -> innates[0] (STATIC).
    // RNG order: [accuracy (0 < 100), Flaming Jaws (% 2 !== 0 -> 1), Static (% 100 < 30 -> 0)]
    const rng = scriptedRng([0, 1, 0])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_STATIC', 'ABILITY_FLAMING_JAWS', null] },
          moves: slot('MOVE_IRON_FANGS'),
          pp: pps,
        },
        {},
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_IRON_FANGS')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_PARALYSIS)
    expect(state.battlers[1]!.mon.status1 & STATUS1_BURN).toBe(0)
  })

  // White Noise (abilities.cc:8180-8184) reuses Static's onAttacker hook verbatim: same contact 30% paralysis.
  // MOVE_TACKLE is contact, accuracy 100, effectChance 0.
  it('White Noise alone (contact) paralyzes on a passing roll, not on a failing roll', () => {
    // RNG order: [accuracy (0 < 100), Static hook (% 100 < 30 -> 0)]
    const passing = scriptedRng([0, 0])
    const passingState = battle(
      [{ abilities: { ability: null, innates: ['ABILITY_WHITE_NOISE', null, null] }, moves: slot('MOVE_TACKLE'), pp: pps }, {}],
      passing,
    )
    executeTurn(passingState, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))
    expect(passing.calls).toBe(2)
    expect(passingState.battlers[1]!.mon.status1).toBe(STATUS1_PARALYSIS)

    // RNG order: [accuracy (0 < 100), Static hook (% 100 < 30 -> 30 fails)]
    const failing = scriptedRng([0, 30])
    const failingState = battle(
      [{ abilities: { ability: null, innates: ['ABILITY_WHITE_NOISE', null, null] }, moves: slot('MOVE_TACKLE'), pp: pps }, {}],
      failing,
    )
    executeTurn(failingState, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))
    expect(failing.calls).toBe(2)
    expect(failingState.battlers[1]!.mon.status1).toBe(0)
  })

  // Flame Body (ON_EITHER, abilities.cc:1126-1134) is AbilityStatusEffectSafe(MOVE_EFFECT_BURN), contact 30% else 20%,
  // gated by CanBeBurned. Envenom (plain AbilityStatusEffect, abilities.cc:10269-10276) poisons on Random() % 100 < 30.
  it('Safe Flame Body then plain Envenom -> only Envenom poison lands', () => {
    // Slots high-to-low: innates[1] (FLAME_BODY) -> innates[0] (ENVENOM).
    // RNG order: [accuracy (0 < 100), Flame Body (% 100 < 30 -> 0), Envenom (% 100 < 30 -> 0)]
    const rng = scriptedRng([0, 0, 0])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_ENVENOM', 'ABILITY_FLAME_BODY', null] },
          moves: slot('MOVE_TACKLE'),
          pp: pps,
        },
        {},
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_POISON)
    expect(state.battlers[1]!.mon.status1 & STATUS1_BURN).toBe(0)
  })

  // Flame Body alone on a non-contact move: chance is 20 (abilities.cc:1129). MOVE_AEROBLAST is special, non-contact,
  // accuracy 100, effect None with effectChance 0, so only the ability roll follows accuracy (MOVE_WATER_GUN was not
  // usable: effectChance 10 plus sheerForceBoost, which would add a secondary roll).
  it('Flame Body alone, non-contact: burn on 19, no burn on 20', () => {
    // RNG order: [accuracy (0 < 100), Flame Body (% 100 < 20 -> 19)]
    const passing = scriptedRng([0, 19])
    const passingState = battle(
      [{ abilities: { ability: null, innates: ['ABILITY_FLAME_BODY', null, null] }, moves: slot('MOVE_AEROBLAST'), pp: pps }, {}],
      passing,
    )
    executeTurn(passingState, [useMove(1, move('MOVE_AEROBLAST')), null], testDeps(fixedDamage(20)))
    expect(passing.calls).toBe(2)
    expect(passingState.battlers[1]!.mon.status1).toBe(STATUS1_BURN)

    // RNG order: [accuracy (0 < 100), Flame Body (% 100 < 20 -> 20 fails)]
    const failing = scriptedRng([0, 20])
    const failingState = battle(
      [{ abilities: { ability: null, innates: ['ABILITY_FLAME_BODY', null, null] }, moves: slot('MOVE_AEROBLAST'), pp: pps }, {}],
      failing,
    )
    executeTurn(failingState, [useMove(1, move('MOVE_AEROBLAST')), null], testDeps(fixedDamage(20)))
    expect(failing.calls).toBe(2)
    expect(failingState.battlers[1]!.mon.status1).toBe(0)
  })

  // Smoldering Wood (abilities.cc:4361-4367) and Super Hot Goo (:6102-6108) both delegate onAttacker to
  // Impl<ABILITY_FLAME_BODY>.onAttacker, so each burns on the same contact 30% roll.
  it('Smoldering Wood and Super Hot Goo alone burn with MOVE_TACKLE', () => {
    for (const id of ['ABILITY_SMOLDERING_WOOD', 'ABILITY_SUPER_HOT_GOO']) {
      // RNG order: [accuracy (0 < 100), Flame Body hook (% 100 < 30 -> 0)]
      const rng = scriptedRng([0, 0])
      const state = battle(
        [{ abilities: { ability: null, innates: [id, null, null] }, moves: slot('MOVE_TACKLE'), pp: pps }, {}],
        rng,
      )
      executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))
      expect(rng.calls).toBe(2)
      expect(state.battlers[1]!.mon.status1).toBe(STATUS1_BURN)
    }
  })

  // The Static status is now queued, so it is applied at the post-loop flush through applyAbilityOnHitStatus, whose
  // Sheer Force gate (testSheerForceFlag) drops it. MOVE_BITE is contact/biteBased with sheerForceBoost: true and a
  // 30% flinch secondary that still rolls before the ability hook (ce6b's fourth test).
  it('Sheer Force blocks the queued Static effect at flush', () => {
    // RNG order: [accuracy (0 < 100), Bite effectChance (0), Static (% 100 < 30 -> 0)]
    const rng = scriptedRng([0, 0, 0])
    const state = battle(
      [
        {
          abilities: { ability: 'ABILITY_SHEER_FORCE', innates: ['ABILITY_STATIC', null, null] },
          moves: slot('MOVE_BITE'),
          pp: pps,
        },
        {},
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_BITE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(state.battlers[1]!.mon.status1).toBe(0)
  })
})
