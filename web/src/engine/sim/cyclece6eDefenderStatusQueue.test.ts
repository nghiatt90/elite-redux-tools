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
import { STATUS1_BLEED, STATUS1_BURN, STATUS1_PARALYSIS } from './constants'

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


describe('AbilityStatusEffect / Safe onDefender queue, Static/Flame Body and friends', () => {
  // PoisonPoint's family, Static and FlameBody are ON_EITHER hooks, so the defender half is the one
  // reached here. The C writes only gBattleScripting.moveEffect through AbilityStatusEffect /
  // AbilityStatusEffectSafe (abilities.cc:263-284); the script runs after ABILITYEFFECT_MOVE_END's loop
  // (battle_util.c:4485-4489, battle_scripts_1.s:10588-10598), and HandleDefenderAbility runs slots
  // high-to-low (:9050-9084), so only the last firing slot's effect lands on the move's attacker.
  it('Flame Body then Static: only the last writer (paralysis) lands', () => {
    // Slots high-to-low: innates[1] (FLAME_BODY) -> innates[0] (STATIC). Both contact rolls pass.
    // RNG order: [accuracy (0 < 100), Flame Body (% 100 < 30 -> 0), Static (% 100 < 30 -> 0)]
    const rng = scriptedRng([0, 0, 0])
    const state = battle(
      [
        { spe: 200, moves: slot('MOVE_TACKLE'), pp: pps },
        { spe: 10, abilities: { ability: null, innates: ['ABILITY_STATIC', 'ABILITY_FLAME_BODY', null] } },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(state.battlers[0]!.mon.status1).toBe(STATUS1_PARALYSIS)
    expect(state.battlers[0]!.mon.status1 & STATUS1_BURN).toBe(0)
  })

  it('Static then Flame Body: only burn lands', () => {
    // Slots high-to-low: innates[1] (STATIC) -> innates[0] (FLAME_BODY).
    // RNG order: [accuracy (0 < 100), Static (% 100 < 30 -> 0), Flame Body (% 100 < 30 -> 0)]
    const rng = scriptedRng([0, 0, 0])
    const state = battle(
      [
        { spe: 200, moves: slot('MOVE_TACKLE'), pp: pps },
        { spe: 10, abilities: { ability: null, innates: ['ABILITY_FLAME_BODY', 'ABILITY_STATIC', null] } },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(state.battlers[0]!.mon.status1).toBe(STATUS1_BURN)
    expect(state.battlers[0]!.mon.status1 & STATUS1_PARALYSIS).toBe(0)
  })

  // Mixed Safe (Static, non-contact 10%) then plain (Voodoo Power, AFFECTS_USER | BLEED, 30%) on a
  // special move. Only the last writer (Voodoo Power) lands. Old immediate behaviour would have
  // paralysed the attacker first, making Voodoo Power's CanBleed check fail.
  it('Safe Static then plain Voodoo Power: only the bleed lands', () => {
    // Slots high-to-low: innates[1] (STATIC) -> innates[0] (VOODOO_POWER).
    // RNG order: [accuracy (0 < 100), Static non-contact (% 100 < 10 -> 0), Voodoo Power (% 100 < 30 -> 0)]
    const rng = scriptedRng([0, 0, 0])
    const state = battle(
      [
        { spe: 200, moves: slot('MOVE_AEROBLAST'), pp: pps },
        { spe: 10, abilities: { ability: null, innates: ['ABILITY_VOODOO_POWER', 'ABILITY_STATIC', null] } },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_AEROBLAST')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(state.battlers[0]!.mon.status1).toBe(STATUS1_BLEED)
    expect(state.battlers[0]!.mon.status1 & STATUS1_PARALYSIS).toBe(0)
  })

  // The queue only remembers writers that passed every CHECK, so a failing last slot leaves the
  // earlier slot's queued effect in place.
  it('last slot roll fails: the earlier writer burn still lands', () => {
    // Slots high-to-low: innates[1] (FLAME_BODY) -> innates[0] (STATIC).
    // RNG order: [accuracy (0 < 100), Flame Body (% 100 < 30 -> 0), Static (% 100 < 30 -> 30 fails)]
    const rng = scriptedRng([0, 0, 30])
    const state = battle(
      [
        { spe: 200, moves: slot('MOVE_TACKLE'), pp: pps },
        { spe: 10, abilities: { ability: null, innates: ['ABILITY_STATIC', 'ABILITY_FLAME_BODY', null] } },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(state.battlers[0]!.mon.status1).toBe(STATUS1_BURN)
    expect(state.battlers[0]!.mon.status1 & STATUS1_PARALYSIS).toBe(0)
  })

  // A single defender hook still applies through the post-loop flush (not a no-op).
  it('Static alone: paralyses on roll 29, not on roll 30', () => {
    // RNG order: [accuracy (0 < 100), Static contact (% 100 < 30 -> 29)]
    const passing = scriptedRng([0, 29])
    const passingState = battle(
      [
        { spe: 200, moves: slot('MOVE_TACKLE'), pp: pps },
        { spe: 10, abilities: { ability: null, innates: ['ABILITY_STATIC', null, null] } },
      ],
      passing,
    )
    executeTurn(passingState, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))
    expect(passing.calls).toBe(2)
    expect(passingState.battlers[0]!.mon.status1).toBe(STATUS1_PARALYSIS)

    // RNG order: [accuracy (0 < 100), Static contact (% 100 < 30 -> 30 fails)]
    const failing = scriptedRng([0, 30])
    const failingState = battle(
      [
        { spe: 200, moves: slot('MOVE_TACKLE'), pp: pps },
        { spe: 10, abilities: { ability: null, innates: ['ABILITY_STATIC', null, null] } },
      ],
      failing,
    )
    executeTurn(failingState, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))
    expect(failing.calls).toBe(2)
    expect(failingState.battlers[0]!.mon.status1).toBe(0)
  })

  // Arc Flash's defender hook is the plain AbilityStatusEffect(MOVE_EFFECT_BURN |
  // MOVE_EFFECT_AFFECTS_USER) (abilities.cc:8091-8098), so SetMoveEffect's Sheer Force gate is asked
  // about the move's attacker. Queuing the burn moves that gate to the post-loop flush, which still
  // drops it: the attacker is not burned.
  it('Sheer Force on the attacker blocks the queued Arc Flash burn at flush', () => {
    // RNG order: [accuracy (0 < 100), Bite effectChance (0), Arc Flash (% 2 !== 0 -> 1)]
    const rng = scriptedRng([0, 0, 1])
    const state = battle(
      [
        { spe: 200, abilities: { ability: 'ABILITY_SHEER_FORCE', innates: [null, null, null] }, moves: slot('MOVE_BITE'), pp: pps },
        { spe: 10, abilities: { ability: null, innates: ['ABILITY_ARC_FLASH', null, null] } },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_BITE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(state.battlers[0]!.mon.status1).toBe(0)
  })
})
