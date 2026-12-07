/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 3d3nb: three on-hit ability groups still gated on the bare `hpDealt > 0`, which only describes the
// LAST hit of a multi-hit move. The C gates them on ShouldApplyOnHitEffect(target) = DidMoveHit() &&
// IsBattlerAlive(target), where DidMoveHit() = WasMoveSuccessful() && TARGET_TURN_DAMAGED.
//
// C lines checked:
//   src/battle_util.c:4056-4062
//       WasMoveSuccessful = !(MOVE_RESULT_NO_EFFECT) && attacker != target;
//       DidMoveHit = WasMoveSuccessful && TARGET_TURN_DAMAGED;
//       ShouldApplyOnHitEffect(applyTo) = DidMoveHit && IsBattlerAlive(applyTo).
//   include/battle.h:750
//       TARGET_TURN_DAMAGED = gTurnStructs[gBattlerTarget].physicalDmg != 0 || ...specialDmg != 0.
//   src/abilities.cc
//       1. "-ate" abilities, e.g. Spectralize :4866-4880 -- Ghost battler, Ghost move,
//          ShouldApplyOnHitEffect(target), CHECK_NOT(fear), `Random() % 10 == 0`, Fear.
//       2. Spectral Shroud :4883-4894 -- non-status moves take CHECK(ShouldApplyOnHitEffect(target)),
//          then CanBePoisoned, then `Random() % 100 < 30`, Toxic.
//       3. Gulp Missile :3262-3267 -- not transformed, holder is SPECIES_CRAMORANT, then
//          `(Surf / Triple Dive && TARGET_TURN_DAMAGED) || UNDERWATER || ...`, form change, no roll.
//
// Behind a Substitute, hpDealt is 0 and physicalDmg/specialDmg are 0, so targetTurnDamaged is false. When an
// earlier hit of the same turn already removed HP, physicalDmg is nonzero and the effect still applies.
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
  STATUS1_TOXIC_POISON,
  STATUS2_SUBSTITUTE,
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
  })
  return { state, rng }
}

/** Substitute control at the moveEnd boundary: target absorbed the hit, hpDealt = 0. Attacker has the ability. */
function runAttackerSubstitute(
  moveId: string,
  ability: string,
  rolls: number[] = [0],
  targetDamage = 20,
  extra?: HelperExtra,
): { state: BattleState; rng: RandomSource & { calls: number } } {
  const rng = scriptedRng(rolls)
  const state = battle([
    { moves: [moveId, null, null, null], abilities: hasAbility(ability), ...(extra?.attackerSpec ?? {}) },
    { ...(extra?.targetSpec ?? {}) },
  ], rng)
  state.battlers[1]!.mon.status2 |= STATUS2_SUBSTITUTE
  state.battlers[1]!.volatiles.substituteHp = 75
  runMoveEnd({
    state,
    attackerId: 0,
    targetId: 1,
    moveId,
    targetDamage,
    hpDealt: 0,
    isCriticalHit: false,
    deps: testDeps(fixedDamage(targetDamage)),
    unmodelled: [],
    fainted: [],
  })
  return { state, rng }
}

/**
 * Earlier-hit control: this hit dealt 0, but an earlier hit of the same turn recorded 20 in the target's
 * turn struct (battle.h:750), so TARGET_TURN_DAMAGED is true. No Substitute -- the effect must really apply.
 */
function runAttackerEarlierHitDamaged(
  moveId: string,
  ability: string,
  rolls: number[] = [0],
  targetDamage = 20,
  extra?: HelperExtra,
): { state: BattleState; rng: RandomSource & { calls: number } } {
  const rng = scriptedRng(rolls)
  const state = battle([
    { moves: [moveId, null, null, null], abilities: hasAbility(ability), ...(extra?.attackerSpec ?? {}) },
    { ...(extra?.targetSpec ?? {}) },
  ], rng)
  state.battlers[1]!.turn.physicalDmg = 20
  runMoveEnd({
    state,
    attackerId: 0,
    targetId: 1,
    moveId,
    targetDamage,
    hpDealt: 0,
    isCriticalHit: false,
    deps: testDeps(fixedDamage(targetDamage)),
    unmodelled: [],
    fainted: [],
  })
  return { state, rng }
}

const GHOST_TYPES: [string, string, string] = ['GHOST', 'MYSTERY', 'MYSTERY']

// ---------------------------------------------------------------------------
// 1. "-ate" abilities, Spectralize (src/abilities.cc:4866-4880). ShouldApplyOnHitEffect(target), then
// CHECK_NOT(fear), then `Random() % 10 == 0` (roll 0 applies). Ghost battler, Ghost move.
// ---------------------------------------------------------------------------
describe('cycle3d3nb 1: Spectralize requires TARGET_TURN_DAMAGED (abilities.cc:4866-4880)', () => {
  const SPECTRALIZE = 'ABILITY_SPECTRALIZE'
  const ghostAttacker = (): HelperExtra => ({ attackerSpec: { types: GHOST_TYPES } })
  const feared = (state: BattleState) =>
    state.battlers[1]!.volatiles.fear || hasFlag(state.battlers[1]!.statuses4, STATUS4_FEAR)

  it('hpDealt > 0: the 10% roll inflicts Fear, one draw', () => {
    const { state, rng } = runAttackerHit('MOVE_SHADOW_BALL', SPECTRALIZE, 20, [0], ghostAttacker())
    expect(state.battlers[1]!.volatiles.fear).toBe(true)
    expect(hasFlag(state.battlers[1]!.statuses4, STATUS4_FEAR)).toBe(true)
    expect(rng.calls).toBe(1)
  })

  it('behind a Substitute: no Fear and no roll drawn', () => {
    const { state, rng } = runAttackerSubstitute('MOVE_SHADOW_BALL', SPECTRALIZE, [0], 20, ghostAttacker())
    expect(feared(state)).toBe(false)
    expect(rng.calls).toBe(0)
  })

  it('earlier hit damaged the target: hpDealt 0 still inflicts Fear on the same one draw', () => {
    const { state, rng } = runAttackerEarlierHitDamaged('MOVE_SHADOW_BALL', SPECTRALIZE, [0], 20, ghostAttacker())
    expect(state.battlers[1]!.volatiles.fear).toBe(true)
    expect(rng.calls).toBe(1)
  })

  it('roll 1 misses the 10% chance: no Fear, one draw', () => {
    const { state, rng } = runAttackerHit('MOVE_SHADOW_BALL', SPECTRALIZE, 20, [1], ghostAttacker())
    expect(feared(state)).toBe(false)
    expect(rng.calls).toBe(1)
  })

  it('a non-Ghost battler short-circuits before the roll', () => {
    const { state, rng } = runAttackerHit('MOVE_SHADOW_BALL', SPECTRALIZE, 20, [0])
    expect(feared(state)).toBe(false)
    expect(rng.calls).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// 2. Spectral Shroud, non-status branch (src/abilities.cc:4883-4894). ShouldApplyOnHitEffect(target),
// CanBePoisoned, `Random() % 100 < 30`, Toxic. The attacker is Normal so the Spectralize half (which
// needs a Ghost-type holder) never draws; that half is cycle 106b's test.
// ---------------------------------------------------------------------------
describe('cycle3d3nb 2: Spectral Shroud (damaging branch) requires TARGET_TURN_DAMAGED (abilities.cc:4883-4894)', () => {
  const SHROUD = 'ABILITY_SPECTRAL_SHROUD'
  const poisoned = (state: BattleState) => hasFlag(state.battlers[1]!.mon.status1, STATUS1_TOXIC_POISON)

  it('hpDealt > 0: roll 0 lands Toxic, one draw', () => {
    const { state, rng } = runAttackerHit('MOVE_TACKLE', SHROUD, 20, [0])
    expect(poisoned(state)).toBe(true)
    expect(rng.calls).toBe(1)
  })

  it('behind a Substitute: no Toxic and no roll drawn', () => {
    const { state, rng } = runAttackerSubstitute('MOVE_TACKLE', SHROUD, [0])
    expect(poisoned(state)).toBe(false)
    expect(rng.calls).toBe(0)
  })

  it('earlier hit damaged the target: hpDealt 0 still poisons on the same one draw', () => {
    const { state, rng } = runAttackerEarlierHitDamaged('MOVE_TACKLE', SHROUD, [0])
    expect(poisoned(state)).toBe(true)
    expect(rng.calls).toBe(1)
  })

  it('roll 30 misses the 30% chance, one draw', () => {
    const { state, rng } = runAttackerHit('MOVE_TACKLE', SHROUD, 20, [30])
    expect(poisoned(state)).toBe(false)
    expect(rng.calls).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// 3. Gulp Missile, onAttacker (src/abilities.cc:3262-3267). Not transformed, holder is SPECIES_CRAMORANT,
// and `(Surf / Triple Dive && TARGET_TURN_DAMAGED) || UNDERWATER || ...`. No roll; the form change picks
// GORGING at hp <= maxHP / 2, GULPING above it. The attacker is at full HP here, so GULPING.
// ---------------------------------------------------------------------------
describe('cycle3d3nb 3: Gulp Missile requires TARGET_TURN_DAMAGED (abilities.cc:3262-3267)', () => {
  const GULP = 'ABILITY_GULP_MISSILE'
  const cramorant = (): HelperExtra => ({
    attackerSpec: { speciesId: 'SPECIES_CRAMORANT', abilities: hasAbility(GULP), moves: ['MOVE_TRIPLE_DIVE', null, null, null] },
  })
  const form = (state: BattleState) => state.battlers[0]!.mon.speciesId

  it('hpDealt > 0: Triple Dive changes Cramorant to Gulping, no roll', () => {
    const { state, rng } = runAttackerHit('MOVE_TRIPLE_DIVE', GULP, 20, [], cramorant())
    expect(form(state)).toBe('SPECIES_CRAMORANT_GULPING')
    expect(rng.calls).toBe(0)
  })

  it('behind a Substitute: no form change and no roll drawn', () => {
    const { state, rng } = runAttackerSubstitute('MOVE_TRIPLE_DIVE', GULP, [], 20, cramorant())
    expect(form(state)).toBe('SPECIES_CRAMORANT')
    expect(rng.calls).toBe(0)
  })

  it('earlier hit damaged the target: hpDealt 0 still changes form', () => {
    const { state, rng } = runAttackerEarlierHitDamaged('MOVE_TRIPLE_DIVE', GULP, [], 20, cramorant())
    expect(form(state)).toBe('SPECIES_CRAMORANT_GULPING')
    expect(rng.calls).toBe(0)
  })

  it('a different move with hpDealt > 0 does not change form', () => {
    const { state, rng } = runAttackerHit('MOVE_TACKLE', GULP, 20, [], cramorant())
    expect(form(state)).toBe('SPECIES_CRAMORANT')
    expect(rng.calls).toBe(0)
  })
})
