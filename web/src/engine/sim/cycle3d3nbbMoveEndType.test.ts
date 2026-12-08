/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 3d3nbb: on-hit abilities were re-deriving the move's type from the DECLARED type with
// resolveEffectiveMoveType (the onMoveType "-ate" slice only). The C passes the hook a `moveType`
// argument that HandleAttackerAbility filled with GET_MOVE_TYPE (battle_util.c:9020), i.e. the
// value stored in gBattleStruct->dynamicMoveType by GetMoveTypeInternal's full switch
// (src/battle_main.c:5093-5204): Weather Ball, Terrain Pulse, Hidden Power, Judgment/plates,
// Natural Gift, Raging Bull, Revelation Dance, Electrify/Ion Deluge/Plasma Fists and two-type
// moves all apply before the -ate abilities. These tests pin the stored type (resolvedMoveType)
// as the source, with the -ate-only resolver left as the no-damage-step fallback.
//
// C lines checked:
//   src/battle_util.c:9011-9034
//       GET_MOVE_TYPE(move, moveType) at :9020; onAttacker(ability, battler, target, move, moveType)
//       at :9034.
//   src/battle_main.c:5093-5204 -- GetMoveTypeInternal, the source of dynamicMoveType.
//   src/abilities.cc
//       ATE_ABILITY :322-328 -- converts only a move whose type is still TYPE_NORMAL.
//       Vital Spirit :1351-1356 -- CHECK(moveType == TYPE_FIGHTING).
//       Fertilize :6506-6519 -- CHECK(moveType == TYPE_GRASS).
//       Molten Coat :10313-10323 -- CHECK(moveType == TYPE_ROCK), ATE_ABILITY(TYPE_ROCK).
//       Spectralize :4866-4880 -- CHECK(moveType == TYPE_GHOST), then Random() % 10 == 0.
//       Archmage :5851-5988 -- switch (moveType) after the 30% roll.
//       Fire Aspect :10500-10514 -- CHECK(moveType == TYPE_FIRE), no roll.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createBattleState, createBattlerState } from './create'
import type { MoveBehaviors } from '../basePower'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'
import type { DamageResolver, TurnLoopDeps } from './turn'
import { runMoveEnd } from './moveEnd'
import type { GroundingContext } from './grounding'
import type { SimDataContext, SimItemData, SimMoveData, SimSpeciesData } from './dataContext'
import {
  STATUS1_BURN,
  STATUS1_TOXIC_POISON,
  STATUS4_FEAR,
  hasFlag,
} from './constants'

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
    id, power: m.power as number, type: m.type as string | null, split: m.split as SimMoveData['split'],
    effect: m.effect as string | null, flags: (m.flags as Record<string, true>) ?? {}, accuracy: m.accuracy as number,
    hitsAir: m.hitsAir as SimMoveData['hitsAir'], type2: m.type2 as string | null, target: m.target as string,
    argument: (m.argument ?? null) as SimMoveData['argument'], argumentInt: (m.argumentInt ?? null) as number | null,
    effectChance: m.effectChance as number | undefined, priority: m.priority as number | undefined,
    sheerForceBoost: m.sheerForceBoost as true | undefined, pp: m.pp as number,
    customBehavior: (m.customBehavior ?? null) as SimMoveData['customBehavior'],
  }
}
function requireItem(id: string): SimItemData {
  const it = itemsById.get(id)
  if (!it) throw new Error(`items.json has no ${id}`)
  return {
    id, resolvedHoldEffect: (it.resolvedHoldEffect as string | null) ?? null,
    holdEffectStrength: (it.holdEffectStrength as number | null) ?? null,
    holdEffectType: (it.holdEffectType as string | null) ?? null,
    naturalGift: (it.naturalGift as SimItemData['naturalGift']) ?? null, grouping: (it.grouping as string | null) ?? null,
  }
}
function requireSpecies(id: string): SimSpeciesData {
  const s = speciesById.get(id)
  if (!s) throw new Error(`species.json has no ${id}`)
  return {
    id, baseStats: s.baseStats as SimSpeciesData['baseStats'],
    types: ((s.types as string[] | undefined) ?? []).map((t) => t.replace(/^TYPE_/, '')),
    abilities: ((s.abilities as (string | null)[] | undefined) ?? []).slice(),
    innates: ((s.innates as (string | null)[] | undefined) ?? []).slice(),
    weight: (s.weight as number | undefined) ?? 0, formOf: (s.formOf as string | null | undefined) ?? null,
  }
}
const RATIOS: [number, number][] = [[2, 8], [2, 7], [2, 6], [2, 5], [2, 4], [2, 3], [1, 1], [3, 2], [4, 2], [5, 2], [6, 2], [7, 2], [8, 2]]
const GROUNDING: GroundingContext = { holdEffectOf: () => null, monotypeChampType: null, isCluelessOnField: false, attackerHasMoldBreaker: false }
const DATA_CONTEXT: SimDataContext = {
  species: (id) => (speciesById.has(id) ? requireSpecies(id) : undefined),
  item: (id) => (itemsById.has(id) ? requireItem(id) : undefined),
  move: (id) => (movesById.has(id) ? requireMove(id) : undefined),
}

function mon(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return {
    speciesId: 'SPECIES_MUDKIP', rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 },
    moves: ['MOVE_TACKLE', null, null, null], pp: [35, 0, 0, 0], hp: 100, maxHp: 100, itemId: null,
    statStages: [], types: ['NORMAL', 'MYSTERY', 'MYSTERY'], level: 50, nature: 'NATURE_HARDY',
    hiddenPowerType: null, speedDown: false, abilities: { ability: null, innates: [null, null, null] },
    gender: 'MALE', status1: 0, status2: 0, ...overrides,
  }
}

type BattlerSpec = {
  spe?: number; atk?: number; def?: number; spatk?: number; spdef?: number; hp?: number; maxHp?: number
  speciesId?: string; abilities?: SimBattleMon['abilities']; moves?: SimBattleMon['moves']; pp?: SimBattleMon['pp']
  types?: [string, string, string]; itemId?: string | null; status1?: number; status2?: number
}
function battle(specs: BattlerSpec[], rng: RandomSource = scriptedRng([0])): BattleState {
  return createBattleState({
    battlers: specs.map((s, i) => createBattlerState(i, mon({
      speciesId: s.speciesId ?? 'SPECIES_MUDKIP',
      rawStats: {
        atk: s.atk ?? 100, def: s.def ?? 90, spatk: s.spatk ?? 80, spdef: s.spdef ?? 85,
        spe: s.spe ?? (i === 0 ? 100 : 50),
      },
      hp: s.hp ?? 300, maxHp: s.maxHp ?? 300,
      abilities: s.abilities ?? { ability: null, innates: [null, null, null] },
      moves: s.moves ?? ['MOVE_TACKLE', null, null, null], pp: s.pp ? ([...s.pp] as SimBattleMon['pp']) : [35, 0, 0, 0],
      types: s.types ?? ['NORMAL', 'MYSTERY', 'MYSTERY'], itemId: s.itemId ?? null,
      status1: s.status1 ?? 0, status2: s.status2 ?? 0,
    }), 0)),
    rng,
  })
}
function scriptedRng(values: number[] = [0]): RandomSource & { calls: number } {
  let idx = 0
  const r = { calls: 0, random16: () => { r.calls++; const val = values[idx] ?? 0; idx++; return val } }
  return r
}
function fixedDamage(amount: number, isCriticalHit = false): DamageResolver {
  // No `moveType` method: the fallback path inside resolveMoveEndEffectiveType is the -ate-only
  // resolver, which is exactly what proves the stored resolvedMoveType is now read.
  return { resolve: () => ({ targetDamage: amount, attackerDamage: null, unmodelled: [], isCriticalHit, berryReduced: false, isSuperEffective: false }) }
}
function testDeps(damage: DamageResolver = fixedDamage(20), grounding: GroundingContext = GROUNDING): TurnLoopDeps {
  const { isBattlerGrounded: _dropped, ...rest } = NEUTRAL_TURN_ORDER_CONTEXT
  return {
    turnOrder: rest, grounding, damage, statStageRatios: RATIOS, dataContext: DATA_CONTEXT, moveBehaviors,
    hazardTypes: { typeChart: typeChart as never, inverseTypeChart: inverseTypeChart as never, inverseBattle: false },
  }
}
const hasAbility = (ability: string | null, innates: [string | null, string | null, string | null] = [null, null, null]): SimBattleMon['abilities'] => ({ ability, innates })

type HelperExtra = {
  attackerSpec?: BattlerSpec
  targetSpec?: BattlerSpec
  resolvedMoveType?: string
}

/** Positive control at the moveEnd boundary: hpDealt equal to targetDamage (DidMoveHit is true). Attacker has the ability. */
function runAttackerHit(
  moveId: string,
  ability: string,
  damage = 20,
  rolls: number[] = [0],
  extra?: HelperExtra,
): { state: BattleState; rng: RandomSource & { calls: number } } {
  const rng = scriptedRng(rolls)
  const state = battle([
    { moves: [moveId, null, null, null], abilities: hasAbility(ability), ...(extra?.attackerSpec ?? {}) },
    { ...(extra?.targetSpec ?? {}) },
  ], rng)
  runMoveEnd({
    state,
    attackerId: 0,
    targetId: 1,
    moveId,
    targetDamage: damage,
    hpDealt: damage,
    isCriticalHit: false,
    deps: testDeps(fixedDamage(damage)),
    unmodelled: [],
    fainted: [],
    resolvedMoveType: extra?.resolvedMoveType,
  })
  return { state, rng }
}

const feared = (state: BattleState) =>
  Boolean(state.battlers[1]!.volatiles.fear) || hasFlag(state.battlers[1]!.statuses4, STATUS4_FEAR)
const targetBurned = (state: BattleState) => hasFlag(state.battlers[1]!.mon.status1, STATUS1_BURN)
const GHOST_TYPES: [string, string, string] = ['GHOST', 'MYSTERY', 'MYSTERY']
const GRASS_TYPES: [string, string, string] = ['GRASS', 'MYSTERY', 'MYSTERY']

// ---------------------------------------------------------------------------
// 1-3. "-ate" abilities, Spectralize (src/abilities.cc:4866-4880):
//   CHECK(IS_BATTLER_OF_TYPE(battler, TYPE_GHOST)); CHECK(moveType == TYPE_GHOST);
//   CHECK(ShouldApplyOnHitEffect(target)); CHECK_NOT(fear); CHECK(Random() % 10 == 0).
// Weather Ball in sun is FIRE in the stored type, so the Ghost -ate must not fire.
// ---------------------------------------------------------------------------
describe('cycle3d3nbb 1: Spectralize reads the stored move type (abilities.cc:4866-4880)', () => {
  const SPECTRALIZE = 'ABILITY_SPECTRALIZE'

  it('Weather Ball (stored FIRE): no Fear and no draw -- the CHECK fails before Random() % 10', () => {
    const { state, rng } = runAttackerHit('MOVE_WEATHER_BALL', SPECTRALIZE, 20, [0], {
      attackerSpec: { types: GHOST_TYPES },
      resolvedMoveType: 'FIRE',
    })
    expect(feared(state)).toBe(false)
    expect(rng.calls).toBe(0)
  })

  it('Weather Ball (stored GHOST, fog): Fear on one draw', () => {
    const { state, rng } = runAttackerHit('MOVE_WEATHER_BALL', SPECTRALIZE, 20, [0], {
      attackerSpec: { types: GHOST_TYPES },
      resolvedMoveType: 'GHOST',
    })
    expect(feared(state)).toBe(true)
    expect(rng.calls).toBe(1)
  })

  it('no stored type: the -ate fallback still converts a NORMAL Tackle to GHOST', () => {
    const { state, rng } = runAttackerHit('MOVE_TACKLE', SPECTRALIZE, 20, [0], {
      attackerSpec: { types: GHOST_TYPES },
    })
    expect(feared(state)).toBe(true)
    expect(rng.calls).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// 4-5. Molten Coat (src/abilities.cc:10313-10323): ShouldApplyOnHitEffect(target),
//   CHECK(moveType == TYPE_ROCK), CanBeBurned, CHECK(Random() % 2). It also carries
//   ATE_ABILITY(TYPE_ROCK) (:10323), so the no-damage-step fallback gives ROCK for a NORMAL move.
// ---------------------------------------------------------------------------
describe('cycle3d3nbb 2: Molten Coat reads the stored move type (abilities.cc:10313-10323)', () => {
  const MOLTEN_COAT = 'ABILITY_MOLTEN_COAT'

  it('Weather Ball (stored ROCK, sandstorm): burns with roll 1', () => {
    const { state } = runAttackerHit('MOVE_WEATHER_BALL', MOLTEN_COAT, 20, [1], { resolvedMoveType: 'ROCK' })
    expect(targetBurned(state)).toBe(true)
  })

  it('no stored type: the ROCK -ate fallback burns a NORMAL move with roll 1', () => {
    const { state } = runAttackerHit('MOVE_TACKLE', MOLTEN_COAT, 20, [1])
    expect(targetBurned(state)).toBe(true)
  })

  it('Weather Ball (stored FIRE): no burn and no draw despite the ROCK -ate', () => {
    const { state, rng } = runAttackerHit('MOVE_WEATHER_BALL', MOLTEN_COAT, 20, [1], { resolvedMoveType: 'FIRE' })
    expect(targetBurned(state)).toBe(false)
    expect(rng.calls).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// 6. Vital Spirit (src/abilities.cc:1351-1356): CHECK(moveType == TYPE_FIGHTING),
//   then AbilityHealMonStatus. No ShouldApplyOnHitEffect gate.
// ---------------------------------------------------------------------------
describe('cycle3d3nbb 3: Vital Spirit reads the stored move type (abilities.cc:1351-1356)', () => {
  const VITAL_SPIRIT = 'ABILITY_VITAL_SPIRIT'

  it('Raging Bull (stored FIGHTING): clears the user status1', () => {
    const { state } = runAttackerHit('MOVE_RAGING_BULL', VITAL_SPIRIT, 20, [0], {
      attackerSpec: { status1: STATUS1_BURN },
      resolvedMoveType: 'FIGHTING',
    })
    expect(state.battlers[0]!.mon.status1).toBe(0)
  })

  it('Karate Chop (stored ELECTRIC via Electrify): the burn remains', () => {
    const { state } = runAttackerHit('MOVE_KARATE_CHOP', VITAL_SPIRIT, 20, [0], {
      attackerSpec: { status1: STATUS1_BURN },
      resolvedMoveType: 'ELECTRIC',
    })
    expect(hasFlag(state.battlers[0]!.mon.status1, STATUS1_BURN)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 7. Fertilize (src/abilities.cc:6506-6519): IS_BATTLER_OF_TYPE(battler, TYPE_GRASS),
//   CHECK(moveType == TYPE_GRASS), then the 1/10 heal. Carries ATE_ABILITY(TYPE_GRASS).
// ---------------------------------------------------------------------------
describe('cycle3d3nbb 4: Fertilize reads the stored move type (abilities.cc:6506-6519)', () => {
  const FERTILIZE = 'ABILITY_FERTILIZE'

  it('Weather Ball (stored FIRE): a Grass attacker does not heal, despite the GRASS -ate', () => {
    const { state } = runAttackerHit('MOVE_WEATHER_BALL', FERTILIZE, 20, [0], {
      attackerSpec: { types: GRASS_TYPES, hp: 150 },
      resolvedMoveType: 'FIRE',
    })
    expect(state.battlers[0]!.mon.hp).toBe(150)
  })
})

// ---------------------------------------------------------------------------
// 8. Archmage (src/abilities.cc:5851-5988): DidMoveHit, not status, 30% roll, then switch (moveType).
//   The POISON case (Toxic Terrain Terrain Pulse) toxic-poisons the target.
// ---------------------------------------------------------------------------
describe('cycle3d3nbb 5: Archmage switches on the stored move type (abilities.cc:5851-5988)', () => {
  const ARCHMAGE = 'ABILITY_ARCHMAGE'

  it('Terrain Pulse (stored POISON, Toxic Terrain): Toxic poison on roll 0', () => {
    const { state } = runAttackerHit('MOVE_TERRAIN_PULSE', ARCHMAGE, 20, [0], { resolvedMoveType: 'POISON' })
    expect(hasFlag(state.battlers[1]!.mon.status1, STATUS1_TOXIC_POISON)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 9. Fire Aspect (src/abilities.cc:10500-10514): ShouldApplyOnHitEffect(target),
//   CHECK(moveType == TYPE_FIRE), CanBeBurned, then a burn with no roll. Uses moveTypeName().
// ---------------------------------------------------------------------------
describe('cycle3d3nbb 6: Fire Aspect (moveTypeName consumer) reads the stored move type (abilities.cc:10500-10514)', () => {
  const FIRE_ASPECT = 'ABILITY_FIRE_ASPECT'

  it('Weather Ball (stored FIRE): burns the target', () => {
    const { state } = runAttackerHit('MOVE_WEATHER_BALL', FIRE_ASPECT, 20, [0], { resolvedMoveType: 'FIRE' })
    expect(targetBurned(state)).toBe(true)
  })

  it('no stored type: Tackle (NORMAL, no -ate) does not burn', () => {
    const { state } = runAttackerHit('MOVE_TACKLE', FIRE_ASPECT, 20, [0])
    expect(targetBurned(state)).toBe(false)
  })
})
