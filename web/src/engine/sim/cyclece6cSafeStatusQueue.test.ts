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
import { STATUS1_BURN, STATUS1_FROSTBITE, STATUS1_POISON, STATUS2_FLINCHED, STATUS2_INFATUATION, STATUS2_SUBSTITUTE, hasFlag, statusInfatuatedWith } from './constants'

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

describe('AbilityStatusEffectSafe onAttacker queue (abilities.cc:277-284, battle_scripts_1.s:10588-10598)', () => {
  // AbilityStatusEffectSafe (abilities.cc:277-284) writes the one global gBattleScripting.moveEffect and lets
  // BattleScript_AbilityStatusEffectSafe (data/battle_scripts_1.s:10588-10598) run it after the onAttacker loop,
  // so it races with plain AbilityStatusEffect hooks exactly like ce6b: last writer wins.
  // HandleAttackerAbility (battle_util.c:9018) runs slots high-to-low: innates[2] -> innates[1] -> innates[0] -> ability.
  // Poison Point (Safe; abilities.cc:987-995) needs contact and Random() % 100 < 30; Flaming Jaws
  // (plain; abilities.cc:6668-6676) needs FLAG_STRONG_JAW_BOOST and Random() % 2. MOVE_IRON_FANGS is contact
  // + biteBased with accuracy 100 and effectChance 0, so no move-side secondary roll.
  it('Safe Poison Point then plain Flaming Jaws -> only the last writer (burn) lands', () => {
    // Slots high-to-low: innates[1] (POISON_POINT) -> innates[0] (FLAMING_JAWS).
    // RNG order: [accuracy (0 < 100), Poison Point (% 100 < 30 -> 0), Flaming Jaws (% 2 !== 0 -> 1)]
    const rng = scriptedRng([0, 0, 1])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_FLAMING_JAWS', 'ABILITY_POISON_POINT', null] },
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
    expect(state.battlers[1]!.mon.status1 & STATUS1_POISON).toBe(0)
  })

  // Reversed slot order: the Safe hook runs last, so only its poison lands.
  it('plain Flaming Jaws then Safe Poison Point -> only poison lands', () => {
    // Slots high-to-low: innates[1] (FLAMING_JAWS) -> innates[0] (POISON_POINT).
    // RNG order: [accuracy (0 < 100), Flaming Jaws (% 2 !== 0 -> 1), Poison Point (% 100 < 30 -> 0)]
    const rng = scriptedRng([0, 1, 0])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_POISON_POINT', 'ABILITY_FLAMING_JAWS', null] },
          moves: slot('MOVE_IRON_FANGS'),
          pp: pps,
        },
        {},
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_IRON_FANGS')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_POISON)
    expect(state.battlers[1]!.mon.status1 & STATUS1_BURN).toBe(0)
  })

  // Fire Aspect (abilities.cc:10500-10514) is a no-roll Safe hook: a Fire contact move burns.
  // MOVE_FLAME_WHEEL is contact, accuracy 100, effectChance 0.
  it('Safe hook alone (Fire Aspect, no roll) still applies burn', () => {
    // RNG order: [accuracy (0 < 100)]
    const rng = scriptedRng([0])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_FIRE_ASPECT', null, null] },
          moves: slot('MOVE_FLAME_WHEEL'),
          pp: pps,
        },
        {},
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_FLAME_WHEEL')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(1)
    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_BURN)
  })

  // Molten Coat (abilities.cc:10313-10322) is a roll-based Safe hook on a Rock move: CHECK(Random() % 2).
  // MOVE_ROCK_SLIDE is Rock, accuracy 100, effectChance 20 (an EFFECT_FLINCH_HIT secondary roll that is
  // drawn before the ability hook and, at 99, fails).
  it('Safe hook alone with a roll (Molten Coat, Rock move) still applies burn', () => {
    // RNG order: [accuracy (0 < 100), Rock Slide flinch roll (99 >= 20 -> miss), Molten Coat (% 2 !== 0 -> 1)]
    const rng = scriptedRng([0, 99, 1])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_MOLTEN_COAT', null, null] },
          moves: slot('MOVE_ROCK_SLIDE'),
          pp: pps,
        },
        {},
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_ROCK_SLIDE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_BURN)
  })

  // Cute Charm (ON_EITHER, abilities.cc:1207-1215) queues MOVE_EFFECT_ATTRACT through the Safe script; the 50%
  // roll stays in the hook. MOVE_TACKLE is contact, accuracy 100, effectChance 0.
  it('Safe Cute Charm then plain Envenom -> only Envenom poison lands', () => {
    // Slots high-to-low: innates[1] (CUTE_CHARM) -> innates[0] (ENVENOM).
    // RNG order: [accuracy (0 < 100), Cute Charm (% 100 < 50 -> 0), Envenom (% 100 < 30 -> 0)]
    const rng = scriptedRng([0, 0, 0])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_ENVENOM', 'ABILITY_CUTE_CHARM', null] },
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
    expect(state.battlers[1]!.mon.status2 & STATUS2_INFATUATION).toBe(0)
  })

  // applyAttractEffect (statusEffects.ts:1739-1746) re-checks CanInfatuate with the holder as the source,
  // matching statusInfatuatedWith(attackerId)'s contract.
  it('Safe Cute Charm alone still infatuates the target', () => {
    // RNG order: [accuracy (0 < 100), Cute Charm (% 100 < 50 -> 0)]
    const rng = scriptedRng([0, 0])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_CUTE_CHARM', null, null] },
          moves: slot('MOVE_TACKLE'),
          pp: pps,
        },
        {},
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(2)
    expect(hasFlag(state.battlers[1]!.mon.status2, STATUS2_INFATUATION)).toBe(true)
    expect(state.battlers[1]!.mon.status2 & STATUS2_INFATUATION).toBe(statusInfatuatedWith(0))
  })

  // The flush runs applyAbilityOnHitStatus, whose Sheer Force gate (testSheerForceFlag, statusEffects.ts:1213)
  // suppresses the queued Safe effect. MOVE_BITE is biteBased/contact with sheerForceBoost: true and a 30%
  // flinch secondary that still rolls before Sheer Force drops it (ce6b's fourth test).
  it('Sheer Force blocks the queued Safe effect at flush', () => {
    // RNG order: [accuracy (0 < 100), Bite effectChance (0), Freezing Point (% 100 < 20 -> 0)]
    const rng = scriptedRng([0, 0, 0])
    const state = battle(
      [
        {
          abilities: { ability: 'ABILITY_SHEER_FORCE', innates: ['ABILITY_FREEZING_POINT', null, null] },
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
    expect(state.battlers[1]!.mon.status2 & STATUS2_FLINCHED).toBe(0)
  })

  // The flush's doesSubstituteBlockMove gate (applyAbilityOnHitStatus) blocks the queued Safe effect.
  it('Substitute on target blocks the queued Safe effect', () => {
    // RNG order: [accuracy (0 < 100)]
    const rng = scriptedRng([0])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_FIRE_ASPECT', null, null] },
          moves: slot('MOVE_FLAME_WHEEL'),
          pp: pps,
        },
        { status2: STATUS2_SUBSTITUTE, substituteHp: 50 },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_FLAME_WHEEL')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(1)
    expect(state.battlers[1]!.mon.status1 & STATUS1_FROSTBITE).toBe(0)
    expect(state.battlers[1]!.mon.status1).toBe(0)
    expect(state.battlers[1]!.mon.status2).toBe(STATUS2_SUBSTITUTE)
  })

  // Only a firing hook writes gBattleScripting.moveEffect, so a failed Safe roll must not clobber an
  // earlier writer's queued effect. Freezing Point (Safe) runs after Flaming Jaws (plain) and misses.
  it('a Safe hook whose roll fails leaves the earlier writer intact', () => {
    // Slots high-to-low: innates[1] (FLAMING_JAWS) -> innates[0] (FREEZING_POINT).
    // RNG order: [accuracy (0 < 100), Flaming Jaws (% 2 !== 0 -> 1), Freezing Point (% 100 < 20 -> 99)]
    const rng = scriptedRng([0, 1, 99])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_FREEZING_POINT', 'ABILITY_FLAMING_JAWS', null] },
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
    expect(state.battlers[1]!.mon.status1 & STATUS1_FROSTBITE).toBe(0)
  })
})
