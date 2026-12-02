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
import { STATUS1_BURN, STATUS1_POISON, STATUS2_FLINCHED, STATUS2_SUBSTITUTE } from './constants'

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

describe('AbilityStatusEffect onAttacker queue (abilities.cc:263-268, battle_util.c:9011-9042)', () => {
  // HandleAttackerAbility (battle_util.c:9018) indexes `numPossibleAbilities - abilityNumber`,
  // visiting slots high-to-low: innates[2] -> innates[1] -> innates[0] -> ability.
  // Both Envenom (abilities.cc:10269-10276: Random() % 100 < 30 -> AbilityStatusEffect(MOVE_EFFECT_POISON))
  // and Flaming Jaws (abilities.cc:6668-6676: bite move, Random() % 2 -> AbilityStatusEffect(MOVE_EFFECT_BURN))
  // write the single gBattleScripting.moveEffect, so only the last-run slot lands.
  // MOVE_IRON_FANGS is biteBased with accuracy 100 and effectChance 0 (no move-side RNG).
  it('both Envenom and Flaming Jaws fire -> only last slot (Flaming Jaws) burn lands, 3 RNG draws', () => {
    // RNG order: [accuracy (0 < 100), Envenom (% 100 < 30 -> 0), Flaming Jaws (% 2 !== 0 -> 1)]
    const rng = scriptedRng([0, 0, 1])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_FLAMING_JAWS', 'ABILITY_ENVENOM', null] },
          moves: slot('MOVE_IRON_FANGS'),
          pp: pps,
        },
        {},
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_IRON_FANGS')), null], testDeps(fixedDamage(20)))

    // 1 accuracy + 1 Envenom + 1 Flaming Jaws = 3 (each hook still draws)
    expect(rng.calls).toBe(3)
    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_BURN)
    expect(state.battlers[1]!.mon.status1 & STATUS1_POISON).toBe(0)
  })

  it('reversed slot order (Envenom runs last) -> only Envenom poison lands, 3 RNG draws', () => {
    // Slots high-to-low: innates[1] (FLAMING_JAWS) -> innates[0] (ENVENOM).
    // RNG order: [accuracy (0 < 100), Flaming Jaws (% 2 !== 0 -> 1), Envenom (% 100 < 30 -> 0)]
    const rng = scriptedRng([0, 1, 0])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_ENVENOM', 'ABILITY_FLAMING_JAWS', null] },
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

  it('single AbilityStatusEffect innate (Envenom alone) still applies poison normally', () => {
    // RNG order: [accuracy (0 < 100), Envenom (% 100 < 30 -> 0)]
    const rng = scriptedRng([0, 0])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_ENVENOM', null, null] },
          moves: slot('MOVE_IRON_FANGS'),
          pp: pps,
        },
        {},
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_IRON_FANGS')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(2)
    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_POISON)
  })

  // Stench (abilities.cc:484-491) uses AbilityStatusEffectDirect(MOVE_EFFECT_FLINCH) (abilities.cc:270-275),
  // which calls SetMoveEffect(FALSE, FALSE) immediately instead of writing gBattleScripting.moveEffect for the post-loop script.
  // Because endTurn clears STATUS2_FLINCHED (endTurn.ts:2205-2207, battle_main.c ENDTURN_FLINCH), we observe Stench's flinch
  // via battler 1's cancelled action (CANCELLER_FLINCH, attackCanceller.ts:480), while queued Flaming Jaws burn still lands.
  it('Direct hook (Stench) applies flinch immediately and coexists with queued Flaming Jaws burn', () => {
    // Slots high-to-low: innates[1] (FLAMING_JAWS) -> innates[0] (STENCH).
    // RNG order: [accuracy (0 < 100), Flaming Jaws (% 2 !== 0 -> 1), Stench (% 100 < 10 -> 0)]
    const rng = scriptedRng([0, 1, 0])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_STENCH', 'ABILITY_FLAMING_JAWS', null] },
          moves: slot('MOVE_IRON_FANGS'),
          pp: pps,
        },
        { moves: slot('MOVE_TACKLE'), pp: pps },
      ],
      rng,
    )

    const turnResult = executeTurn(state, [useMove(1, move('MOVE_IRON_FANGS')), useMove(0, move('MOVE_TACKLE'))], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(turnResult.actions.find((a) => a.battlerId === 1)?.cancelledBy).toBe('FLINCH')
    expect(state.battlers[0]!.mon.hp).toBe(100)
    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_BURN)
  })

  // applyAbilityOnHitStatus gates (Sheer Force, testSheerForceFlag at moveEnd.ts:3581) run at the flush (moveEnd.ts:6171).
  // MOVE_BITE has sheerForceBoost: true and biteBased: true. Its 30% flinch chance still rolls in applySecondaryMoveEffects
  // before Sheer Force suppresses it, then Envenom and Flaming Jaws roll, and the flush blocks the queued moveEffect.
  it('Sheer Force blocks the deferred AbilityStatusEffect at flush', () => {
    // RNG order: [accuracy (0 < 100), Bite effectChance (0), Envenom (% 100 < 30 -> 0), Flaming Jaws (% 2 !== 0 -> 1)]
    const rng = scriptedRng([0, 0, 0, 1])
    const state = battle(
      [
        {
          abilities: { ability: 'ABILITY_SHEER_FORCE', innates: ['ABILITY_FLAMING_JAWS', 'ABILITY_ENVENOM', null] },
          moves: slot('MOVE_BITE'),
          pp: pps,
        },
        {},
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_BITE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(4)
    expect(state.battlers[1]!.mon.status1).toBe(0)
    expect(state.battlers[1]!.mon.status2 & STATUS2_FLINCHED).toBe(0)
  })

  // ShouldApplyOnHitEffect (battle_util.c:4058-4062) only checks WasMoveSuccessful && TARGET_TURN_DAMAGED && IsBattlerAlive,
  // so both hooks still roll (3 RNG calls: accuracy + Envenom + Flaming Jaws), and Substitute blocks the queued status at the
  // flush (applyAbilityOnHitStatus -> doesSubstituteBlockMove, moveEnd.ts:3582, :6171).
  it('Substitute on target blocks the deferred AbilityStatusEffect', () => {
    // RNG order: [accuracy (0 < 100), Envenom (% 100 < 30 -> 0), Flaming Jaws (% 2 !== 0 -> 1)]
    const rng = scriptedRng([0, 0, 1])
    const state = battle(
      [
        {
          abilities: { ability: null, innates: ['ABILITY_FLAMING_JAWS', 'ABILITY_ENVENOM', null] },
          moves: slot('MOVE_IRON_FANGS'),
          pp: pps,
        },
        { status2: STATUS2_SUBSTITUTE, substituteHp: 50 },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_IRON_FANGS')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(state.battlers[1]!.mon.status1).toBe(0)
    expect(state.battlers[1]!.mon.status2).toBe(STATUS2_SUBSTITUTE)
  })
})
