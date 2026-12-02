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
import { STATUS1_BLEED, STATUS2_INFATUATION, STATUS2_SUBSTITUTE } from './constants'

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

// Sopranice slot layout from data/v2.65beta/species.json:
// abilities: [SNOW_SONG, REVERBATE, PSYCHIC_SURGE]
// innates: [RESONANCE, BEAUTIFUL_MUSIC, AMPLIFIER]
// getBattlerAbilitySlotsReverse visits: AMPLIFIER (3) -> BEAUTIFUL_MUSIC (2) -> RESONANCE (1) -> SNOW_SONG (0).
const SOPRANICE_ABILITIES: SimBattleMon['abilities'] = {
  ability: 'ABILITY_SNOW_SONG',
  innates: ['ABILITY_RESONANCE', 'ABILITY_BEAUTIFUL_MUSIC', 'ABILITY_AMPLIFIER'],
}

describe('Resonance + Beautiful Music one-status-per-hit (abilities.cc:263-268, :7838-7880)', () => {
  it('both hooks pass in Sopranice slot order -> only Resonance (last-run) bleed lands', () => {
    // RNG order: [accuracy (0 < 100), Beautiful Music (% 2 !== 0 -> 1), Resonance (% 100 < 50 -> 0)]
    const rng = scriptedRng([0, 1, 0])
    const state = battle(
      [
        { speciesId: 'SPECIES_SOPRANICE', abilities: SOPRANICE_ABILITIES, moves: slot('MOVE_HYPER_VOICE'), pp: pps, gender: 'FEMALE' },
        { gender: 'MALE' },
      ],
      rng,
    )
    expect(state.battlers[1]!.mon.status1).toBe(0)
    expect(state.battlers[1]!.mon.status2).toBe(0)

    executeTurn(state, [useMove(1, move('MOVE_HYPER_VOICE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_BLEED)
    expect(state.battlers[1]!.mon.status2 & STATUS2_INFATUATION).toBe(0)
  })

  it('reversed slot order (Beautiful Music runs last) -> only infatuation lands', () => {
    // Reverse loop visits: slot 2 (RESONANCE) then slot 1 (BEAUTIFUL_MUSIC).
    // RNG order: [accuracy (0), Resonance (% 100 < 50 -> 0), Beautiful Music (% 2 !== 0 -> 1)]
    const rng = scriptedRng([0, 0, 1])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_BEAUTIFUL_MUSIC', 'ABILITY_RESONANCE', null] },
          moves: slot('MOVE_HYPER_VOICE'),
          pp: pps,
          gender: 'FEMALE',
        },
        { gender: 'MALE' },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_HYPER_VOICE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(state.battlers[1]!.mon.status1).toBe(0)
    expect(state.battlers[1]!.mon.status2 & STATUS2_INFATUATION).not.toBe(0)
  })

  it('only Beautiful Music passes (Resonance draw fails >= 50) -> infatuation only', () => {
    const rng = scriptedRng([0, 1, 50])
    const state = battle(
      [
        { speciesId: 'SPECIES_SOPRANICE', abilities: SOPRANICE_ABILITIES, moves: slot('MOVE_HYPER_VOICE'), pp: pps, gender: 'FEMALE' },
        { gender: 'MALE' },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_HYPER_VOICE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(state.battlers[1]!.mon.status1).toBe(0)
    expect(state.battlers[1]!.mon.status2 & STATUS2_INFATUATION).not.toBe(0)
  })

  it('only Resonance passes (Beautiful Music draw fails % 2 === 0) -> bleed only', () => {
    const rng = scriptedRng([0, 0, 0])
    const state = battle(
      [
        { speciesId: 'SPECIES_SOPRANICE', abilities: SOPRANICE_ABILITIES, moves: slot('MOVE_HYPER_VOICE'), pp: pps, gender: 'FEMALE' },
        { gender: 'MALE' },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_HYPER_VOICE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_BLEED)
    expect(state.battlers[1]!.mon.status2 & STATUS2_INFATUATION).toBe(0)
  })

  it('non-sound move: Beautiful Music still draws % 2 before sound check, Resonance skips draw, no status', () => {
    const rng = scriptedRng([0, 1, 0])
    const state = battle(
      [
        { speciesId: 'SPECIES_SOPRANICE', abilities: SOPRANICE_ABILITIES, moves: slot('MOVE_TACKLE'), pp: pps, gender: 'FEMALE' },
        { gender: 'MALE' },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))

    // 1 for accuracy + 1 for Beautiful Music (% 2 before IsSoundMove); Resonance checks IsSoundMove before % 100.
    expect(rng.calls).toBe(2)
    expect(state.battlers[1]!.mon.status1).toBe(0)
    expect(state.battlers[1]!.mon.status2 & STATUS2_INFATUATION).toBe(0)
  })

  it('target immune to bleed (Rock type) with both passing -> Beautiful Music infatuation stands', () => {
    const rng = scriptedRng([0, 1, 0])
    const state = battle(
      [
        { speciesId: 'SPECIES_SOPRANICE', abilities: SOPRANICE_ABILITIES, moves: slot('MOVE_HYPER_VOICE'), pp: pps, gender: 'FEMALE' },
        { types: ['ROCK', 'MYSTERY', 'MYSTERY'], gender: 'MALE' },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_HYPER_VOICE')), null], testDeps(fixedDamage(20)))

    // Resonance fails canBleed before drawing % 100, so only accuracy + Beautiful Music draw.
    expect(rng.calls).toBe(2)
    expect(state.battlers[1]!.mon.status1).toBe(0)
    expect(state.battlers[1]!.mon.status2 & STATUS2_INFATUATION).not.toBe(0)
  })

  it('Substitute target with non-sound move gives no status and leaves Substitute intact when hit is blocked', () => {
    const rng = scriptedRng([0, 1, 0])
    const state = battle(
      [
        { speciesId: 'SPECIES_SOPRANICE', abilities: SOPRANICE_ABILITIES, moves: slot('MOVE_TACKLE'), pp: pps, gender: 'FEMALE' },
        { gender: 'MALE', status2: STATUS2_SUBSTITUTE, substituteHp: 50 },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))

    expect(state.battlers[1]!.mon.status1).toBe(0)
    expect(state.battlers[1]!.mon.status2).toBe(STATUS2_SUBSTITUTE)
  })

  it('Boomburst in singles bleeds when target survives (f3_t1 0/100 was due to target KO, not Boomburst)', () => {
    const rng = scriptedRng([0, 1, 0])
    const state = battle(
      [
        { speciesId: 'SPECIES_SOPRANICE', abilities: SOPRANICE_ABILITIES, moves: slot('MOVE_BOOMBURST'), pp: pps, gender: 'FEMALE', hp: 200, maxHp: 200 },
        { gender: 'MALE', hp: 200, maxHp: 200 },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_BOOMBURST')), null], testDeps(fixedDamage(20)))

    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_BLEED)
    expect(state.battlers[1]!.mon.status2 & STATUS2_INFATUATION).toBe(0)
  })
})
