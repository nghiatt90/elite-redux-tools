/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 582 (gsa): the AI's damage estimate must drop every ability that Gastro
// Acid or Neutralizing Gas suppresses -- on the ATTACKER as well as the defender.
//
// AI_CalcDamage (battle_ai_util.c:650-668) calls the same CalculateMoveDamage as
// real damage, so every ability read goes through IsSuppressed
// (battle_util.c:9254-9261):
//
//   if ((checkMoldBreaker && ... ) ||
//       ((gFieldTimers.neutralizingGas || gStatuses3[battler] & STATUS3_GASTRO_ACID)
//        && !IsUnsuppressableAbility(ability)))
//       return !DoesBattlerHaveAbilityShield(battler);
//
// That clause has no attacker-only guard: it applies to the attacker exactly as
// it does to the defender. STATUS3_GASTRO_ACID is include/constants/battle.h:225.
//
// Articuno-EX-Mega's Antarctic Bird (innate slot 2) is a 1.3x offensive
// multiplier for Ice/Flying moves (abilities.cc via impl/01-offensive-multiplier-a),
// so Gastro Acid on it must lower Blizzard. Lickilicky's Thick Fat (innate slot 1)
// halves Ice damage (impl/02-defensive-multiplier-a), so Gastro Acid on the
// defender must raise it. Neither ability is in IsUnsuppressableAbility's set.
//
// Every expectation is checked against the REAL damage path
// (createBridgeDamageResolver -> calculateMoveDamage + the crit/roll draws);
// the AI and real paths must agree exactly, roll for roll.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createBattleState, createBattlerState } from './create'
import type { MoveBehaviors } from '../basePower'
import type { MoveData } from '../calculate'
import type { TypeChart } from '../typeEffectiveness'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'
import type { TurnOrderMoveView } from './turnOrder'
import type { ChosenAction } from './turnOrder'
import type { GroundingContext } from './grounding'
import type { SimDataContext, SimItemData, SimMoveData, SimSpeciesData } from './dataContext'
import type { AiDamageDeps } from './ai/aiCalcDamage'
import { aiCalcDamage, aiDamageRolls } from './ai/aiCalcDamage'
import { STATUS3_EMBARGO, STATUS3_GASTRO_ACID } from './constants'
import { createBridgeDamageResolver } from './damageResolver'
import type { BridgeDamageResolverDeps } from './damageResolver'
import type { DamageResolveContext, DamageResolution, DamageResolver } from './turn'

// ---------------------------------------------------------------------------
// Snapshot-backed fixtures (the shape cycle160bMinionControlAi.test.ts uses).
// ---------------------------------------------------------------------------

const DATA_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'data', 'v2.65beta')
const snapshot = <T,>(name: string) => JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8')) as T
const rawMoves = snapshot<Array<Record<string, unknown>>>('moves.json')
const movesById = new Map(rawMoves.map((m) => [m.id as string, m]))
const rawItems = snapshot<Array<Record<string, unknown>>>('items.json')
const itemsById = new Map(rawItems.map((item) => [item.id as string, item]))
const rawSpecies = snapshot<Array<Record<string, unknown>>>('species.json')
const speciesById = new Map(rawSpecies.map((s) => [s.id as string, s]))
const typeChart = snapshot<TypeChart>('types.json')
const inverseTypeChart = snapshot<TypeChart>('typesInverse.json')
const moveBehaviors = snapshot<{ behaviors: MoveBehaviors }>('moveBehaviors.json').behaviors
/** natures.json is BattleConstants (natureStatTable, statStageRatios, criticalHitChance, ...). */
const battleConstants = snapshot<Record<string, unknown>>('natures.json') as never
const holdEffectIds = snapshot<Record<string, number>>('holdEffectIds.json')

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

/** The damage engine's own MoveData shape (calculate.ts), as damageResolver.test.ts builds it. */
function toMoveData(id: string): MoveData {
  const m = movesById.get(id)
  if (!m) throw new Error(`moves.json has no ${id}`)
  const arg = m.argument as Record<string, unknown> | undefined
  return {
    id,
    power: m.power as number,
    type: String(m.type).replace('TYPE_', ''),
    type2: m.type2 ? String(m.type2).replace('TYPE_', '') : null,
    split: m.split as MoveData['split'],
    effectChance: m.effectChance as number,
    splitFlag: m.splitFlag as string | undefined,
    effect: m.effect as string | null,
    customBehavior: m.customBehavior,
    crit: m.crit as MoveData['crit'],
    flags: (m.flags as Record<string, true>) ?? {},
    priority: m.priority as number,
    changeTypeHoldEffect: arg?.kind === 'holdEffect' ? (arg.value as string) : null,
    miscEffect: arg?.kind === 'misc' ? (arg.value as string) : null,
    multiHitArgument: arg?.kind === 'int' ? (arg.value as number) : null,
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

const RNG: RandomSource = { random16: () => 0 }

// Articuno-EX-Mega's real ability slots (species.json), so Antarctic Bird is live
// in an innate slot and the suppression path has to reach innates too.
const ARTICUNO_ABILITIES: SimBattleMon['abilities'] = {
  ability: 'ABILITY_AURORAS_GALE',
  innates: ['ABILITY_ICE_PLUMES', 'ABILITY_WINTER_THRONE', 'ABILITY_ANTARCTIC_BIRD'],
}
// Lickilicky's real slots: Thick Fat (innate 1) halves incoming Ice damage.
const LICKILICKY_ABILITIES: SimBattleMon['abilities'] = {
  ability: 'ABILITY_UNAWARE',
  innates: ['ABILITY_REGENERATOR', 'ABILITY_THICK_FAT', 'ABILITY_CLOUD_NINE'],
}

function arti(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return {
    speciesId: 'SPECIES_ARTICUNO_EX_MEGA',
    rawStats: { atk: 100, def: 130, spatk: 200, spdef: 150, spe: 120 },
    moves: ['MOVE_AEROBLAST', 'MOVE_FREEZE_DRY', 'MOVE_GUST', 'MOVE_BLIZZARD'],
    pp: [10, 10, 10, 10],
    hp: 300,
    maxHp: 300,
    itemId: null,
    statStages: [],
    types: ['ICE', 'FLYING', 'MYSTERY'],
    level: 50,
    nature: 'NATURE_HARDY',
    hiddenPowerType: null,
    speedDown: false,
    abilities: ARTICUNO_ABILITIES,
    gender: 'MALE',
    status1: 0,
    status2: 0,
    ...overrides,
  }
}

function licki(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return {
    speciesId: 'SPECIES_LICKILICKY',
    rawStats: { atk: 95, def: 75, spatk: 95, spdef: 70, spe: 50 },
    moves: ['MOVE_WRING_OUT', null, null, null],
    pp: [10, 0, 0, 0],
    hp: 400,
    maxHp: 400,
    itemId: null,
    statStages: [],
    types: ['NORMAL', 'MYSTERY', 'MYSTERY'],
    level: 50,
    nature: 'NATURE_HARDY',
    hiddenPowerType: null,
    speedDown: false,
    abilities: LICKILICKY_ABILITIES,
    gender: 'MALE',
    status1: 0,
    status2: 0,
    ...overrides,
  }
}

/** Battler 1 (opponent side, AI-controlled) holds Articuno; battler 0 the target
 * Lickilicky -- the TRAINER_GLACIA orientation the task came from. */
function battle(attacker: SimBattleMon = arti(), defender: SimBattleMon = licki()): BattleState {
  return createBattleState({
    battlers: [createBattlerState(0, defender, 0), createBattlerState(1, attacker, 0)],
    rng: RNG,
  })
}

function scriptedRng(values: number[]): RandomSource & { calls: number } {
  let idx = 0
  const r = {
    calls: 0,
    random16: () => {
      r.calls++
      return values[idx++] ?? 0
    },
  }
  return r
}

const aiDeps: AiDamageDeps = {
  grounding: GROUNDING,
  turnOrder: NEUTRAL_TURN_ORDER_CONTEXT,
  statStageRatios: RATIOS,
  dataContext: DATA_CONTEXT,
  inverseBattle: false,
  moveData: (id) => (movesById.has(id) ? toMoveData(id) : undefined),
  typeChart,
  inverseTypeChart,
  moveBehaviors,
  battleConstants,
  holdEffectIds,
}

const move = (id: string): SimMoveData => requireMove(id)
const BLIZZARD = move('MOVE_BLIZZARD')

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

/**
 * The REAL damage path's 16 non-crit rolls, ascending 85%..100%.
 *
 * Cmd_critcalc runs before Cmd_damagecalc (battle_script_commands.c:1568-1585),
 * then CalcFinalDmg's `r = Random() % 16` indexes the ascending table as 15-r
 * (battle_util.c:7790-7795). Passing `critRoll: 1` suppresses the crit draw
 * (SetCritFlag's `!(critRoll % critChance)` is false for an ordinary 1/24 move),
 * so each resolve consumes exactly one draw: `r = 15 - i` selects table entry i.
 */
function realRolls(state: BattleState): number[] {
  const rng = scriptedRng(Array.from({ length: 16 }, (_, i) => 15 - i))
  const deps: BridgeDamageResolverDeps = {
    grounding: GROUNDING,
    turnOrder: NEUTRAL_TURN_ORDER_CONTEXT,
    statStageRatios: RATIOS,
    dataContext: DATA_CONTEXT,
    inverseBattle: false,
    moveData: (id) => (movesById.has(id) ? toMoveData(id) : undefined),
    typeChart,
    inverseTypeChart,
    moveBehaviors,
    battleConstants,
    random: rng,
  }
  const resolver: DamageResolver = createBridgeDamageResolver(deps)
  const out: number[] = []
  for (let i = 0; i < 16; i++) {
    const context: DamageResolveContext = { targetHasActedThisTurn: false, critRoll: 1 }
    const result: DamageResolution = resolver.resolve(state, 1, 0, useMove(0, BLIZZARD), context)
    expect(result.targetDamage).not.toBeNull()
    out.push(result.targetDamage as number)
  }
  expect(rng.calls).toBe(16)
  return out
}

function aiRolls(state: BattleState): number[] {
  const rolls = aiDamageRolls(state, BLIZZARD.id, 1, 0, aiDeps)
  expect(rolls).not.toBeNull()
  return rolls!.rolls
}

const aiEstimate = (state: BattleState): number => aiCalcDamage(state, BLIZZARD.id, 1, 0, aiDeps).dmg

// ---------------------------------------------------------------------------
// Hand derivation of every number below, from the C's formula at level 50.
//
// CalcFinalDmg (battle_util.c:7707-7748): the level term is
// floor(2*level/5 + 2) = 22, and with a neutral type chart
//
//   base = floor( floor(22 * power * SpA / SpD) / 50 ) + 2
//
// Blizzard is 110 BP Ice special (moves.json). Aurora's Gale is Majestic Bird's
// alias (10-aliases.ts), a 1.5x SpA stat multiplier, so SpA 200 reads as 300;
// Antarctic Bird is a 1.3x Ice/Flying offensive multiplier; Thick Fat is a 0.5x
// Ice defensive multiplier (all UQ_4_12 applyModifier, fixed.ts):
//
//   unsuppressed: floor(floor(22*110*300/70)/50)+2 = 209; STAB 1.5x -> 314
//                 (313.5 rounds half up); Antarctic Bird 1.3x -> 408;
//                 Thick Fat 0.5x -> 204. Ascending 85%..100% table:
//                 floor(204*pct/100) = 173..204.
//   attacker GA:  SpA back to 200 -> base 140; STAB -> 210; Thick Fat -> 105;
//                 table 89..105.
//   defender GA:  Thick Fat gone -> 408; table 346..408.
//   NG both:      attacker AND defender suppressed -> base 140; STAB -> 210;
//                 no Thick Fat -> 210; table 178..210.
// ---------------------------------------------------------------------------
const BASE = [173, 175, 177, 179, 181, 183, 185, 187, 189, 191, 193, 195, 197, 199, 201, 204]
const ATTACKER_SUPPRESSED = [89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 105]
const DEFENDER_SUPPRESSED = [346, 350, 354, 359, 363, 367, 371, 375, 379, 383, 387, 391, 395, 399, 403, 408]
const BOTH_SUPPRESSED = [178, 180, 182, 184, 186, 189, 191, 193, 195, 197, 199, 201, 203, 205, 207, 210]

describe('cycle 582 gsa - AI damage estimate honours Gastro Acid / Neutralizing Gas', () => {
  it('(a) baseline: no suppression, AI rolls equal the real resolver', () => {
    const state = battle()
    const ai = aiRolls(state)
    expect(ai).toEqual(BASE)
    expect(ai).toEqual(realRolls(state))
    expect(aiEstimate(state)).toBeGreaterThan(0)
  })

  it('(b) Gastro Acid on the ATTACKER lowers the AI rolls to the real ones', () => {
    const state = battle()
    const baseEstimate = aiEstimate(state)

    state.battlers[1]!.statuses3 |= STATUS3_GASTRO_ACID
    const suppressedAi = aiRolls(state)

    // Aurora's Gale (SpA) and Antarctic Bird (1.3x Ice) both go away.
    for (let i = 0; i < 16; i++) expect(suppressedAi[i]).toBeLessThan(BASE[i] as number)
    expect(suppressedAi).toEqual(ATTACKER_SUPPRESSED)
    expect(suppressedAi).toEqual(realRolls(state))
    expect(aiEstimate(state)).toBeLessThan(baseEstimate)
  })

  it('(c) a field Neutralizing Gas timer lowers the AI rolls when only the attacker is exposed', () => {
    // The defender holds an Ability Shield, so DoesBattlerHaveAbilityShield
    // (battle_util.c:6539-6545) keeps its Thick Fat while Neutralizing Gas
    // suppresses the attacker -- the exact analogue of (b).
    //
    // These are aiDamageRolls (masked = FALSE, the real loadout), which is the
    // "AI rolls" this cycle is about. aiCalcDamage's own scalar estimate masks an
    // unobserved player item to ITEM_NONE (SetBattlerData, battle_ai_util.c:539),
    // so its view of the shield is a separate question from suppression; test
    // (c2) covers that path with no defender item.
    const state = battle(arti(), licki({ itemId: 'ITEM_ABILITY_SHIELD' }))
    expect(aiRolls(state)).toEqual(BASE)

    state.field.timers.neutralizingGas = true
    const suppressedAi = aiRolls(state)

    for (let i = 0; i < 16; i++) expect(suppressedAi[i]).toBeLessThan(BASE[i] as number)
    expect(suppressedAi).toEqual(ATTACKER_SUPPRESSED)
    expect(suppressedAi).toEqual(realRolls(state))
  })

  it('(c2) an unshielded Neutralizing Gas suppresses both sides and still equals real damage', () => {
    // Neutralizing Gas has no attacker exemption, so the defender loses Thick Fat
    // (0.5x Ice) in the same breath as the attacker loses its boosts. The net is
    // 1.538x (1/1.3 / 0.5), i.e. HIGHER than baseline -- the point is that it is
    // both sides, and that the AI agrees with the real resolver.
    const state = battle()
    state.field.timers.neutralizingGas = true
    const suppressedAi = aiRolls(state)
    for (let i = 0; i < 16; i++) expect(suppressedAi[i]).toBeGreaterThan(BASE[i] as number)
    expect(suppressedAi).toEqual(BOTH_SUPPRESSED)
    expect(suppressedAi).toEqual(realRolls(state))
    expect(aiEstimate(state)).toBeGreaterThan(aiEstimate(battle()))
  })

  it('(d) Gastro Acid on the DEFENDER raises the AI rolls to the real ones', () => {
    const state = battle()
    const baseEstimate = aiEstimate(state)

    // Lickilicky's Thick Fat halves Ice damage; suppressing it raises every roll,
    // and the AI must agree with the real path.
    state.battlers[0]!.statuses3 |= STATUS3_GASTRO_ACID
    const suppressedAi = aiRolls(state)

    for (let i = 0; i < 16; i++) expect(suppressedAi[i]).toBeGreaterThan(BASE[i] as number)
    expect(suppressedAi).toEqual(DEFENDER_SUPPRESSED)
    expect(suppressedAi).toEqual(realRolls(state))
    expect(aiEstimate(state)).toBeGreaterThan(baseEstimate)
  })

  it('negative: an Ability Shield attacker keeps its boosts under Gastro Acid', () => {
    // DoesBattlerHaveAbilityShield (battle_util.c:6539-6545) makes IsSuppressed
    // return FALSE, so the shielded holder keeps its abilities and the rolls stay
    // at the unsuppressed baseline.
    const state = battle(arti({ itemId: 'ITEM_ABILITY_SHIELD' }))
    state.battlers[1]!.statuses3 |= STATUS3_GASTRO_ACID
    expect(aiRolls(state)).toEqual(BASE)
    expect(aiRolls(state)).toEqual(realRolls(state))
  })

  it('negative: without Gastro Acid a statuses3 bit that is not GA changes nothing', () => {
    // A no-op control for the mutation itself: STATUS3_EMBARGO is unrelated to
    // IsSuppressed (it only disables the shield's exemption).
    const state = battle()
    const baseAi = aiRolls(state)
    state.battlers[1]!.statuses3 |= STATUS3_EMBARGO
    expect(aiRolls(state)).toEqual(baseAi)
  })
})
