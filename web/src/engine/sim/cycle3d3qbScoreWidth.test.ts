/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 3d3qb: an AI move score above 127 must wrap to negative, as in the game.
//
// The game stores every move's AI score in `s8 score[MAX_MON_MOVES]`
// (include/battle.h:370), but each scorer is an `s16`-returning function
// (`s16 AI_CheckViability(...)`, battle_ai_main.c:2515, dispatched at
// :442-474). AIState_Processing assigns that s16 result straight into the s8
// array slot (:459-460), so 128 becomes -128. On the very next scoring pass
// the C's `score[...] > 0` guard (:456) is false for the negative value and
// the slot is set to 0 (:463) -- the AI never picks its nominal "best" move in
// this case.
//
// This test reproduces a real scenario: Quiver Dance (EFFECT_QUIVER_DANCE) on
// a mon that also knows Stored Power, against a sleeping target. The shared
// IncreaseStatUpScore tail (battle_ai_util.c:2592-2655) adds 5 (asleep) + 5
// (Stored Power) for each of Speed/Sp.Atk/Sp.Def on top of the base 100, so
// the pre-wrap score is above 127.
//
// Scaffolding is copied locally from ai/chooseAiAction.test.ts (its data
// loaders, `deps`, `mon` and `state`); tests never import from another test
// file.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createBattleState, createBattlerState } from './create'
import { createRandomSource } from './rng'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'
import type { BattleState, SimBattleMon } from './state'
import type { GroundingContext } from './grounding'
import type { SimDataContext, SimItemData, SimSpeciesData } from './dataContext'
import type { MoveData } from '../calculate'
import type { BridgeDeps } from './bridge'
import { STATUS1_SLEEP } from './constants'
import { type AiDamageDeps } from './ai/aiCalcDamage'
import { AI_FLAG_CHECK_VIABILITY, AI_FLAG_HP_AWARE } from './ai/aiFlags'
import { computeBattleAiScores } from './ai/aiPipeline'

const DATA_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'data', 'v2.65beta')
const read = <T,>(name: string) => JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8')) as T
const rawMoves = read<Array<Record<string, any>>>('moves.json')
const moveById = new Map(rawMoves.map((m) => [m.id as string, m]))
const rawSpecies = read<Array<Record<string, any>>>('species.json')
const speciesById = new Map(rawSpecies.map((s) => [s.id as string, s]))
const rawItems = read<Array<Record<string, any>>>('items.json')
const itemsById = new Map(rawItems.map((i) => [i.id as string, i]))
const natures = read<any>('natures.json')
const holdEffectIds = read<Record<string, number>>('holdEffectIds.json')
const moveBehaviors = read<any>('moveBehaviors.json').behaviors
const chart = read<Record<string, Record<string, number>>>('types.json')
const inverseChart = read<Record<string, Record<string, number>>>('typesInverse.json')

function toMoveData(id: string): MoveData {
  const move = moveById.get(id)
  if (!move) throw new Error(`snapshot is missing ${id}`)
  const arg = move.argument as Record<string, unknown> | undefined
  return {
    id, power: move.power, type: String(move.type).replace('TYPE_', ''), type2: move.type2 ? String(move.type2).replace('TYPE_', '') : null,
    split: move.split, effectChance: move.effectChance, splitFlag: move.splitFlag, effect: move.effect, customBehavior: move.customBehavior,
    crit: move.crit, flags: move.flags ?? {}, priority: move.priority, changeTypeHoldEffect: arg?.kind === 'holdEffect' ? arg.value : null,
    miscEffect: arg?.kind === 'misc' ? arg.value : null, multiHitArgument: arg?.kind === 'int' ? arg.value : null,
  } as MoveData
}

// Fail loudly if a fixture id or effect drifts out of the snapshot.
for (const [id, effect] of [
  ['MOVE_QUIVER_DANCE', 'EFFECT_QUIVER_DANCE'],
  ['MOVE_STORED_POWER', 'EFFECT_STORED_POWER'],
] as const) {
  const m = moveById.get(id)
  if (!m) throw new Error(`moves.json is missing ${id}`)
  if (m.effect !== effect) throw new Error(`${id} is no longer ${effect} (now ${m.effect})`)
}

const grounding: GroundingContext = { holdEffectOf: () => null, monotypeChampType: null, isCluelessOnField: false, attackerHasMoldBreaker: false }
const dataContext: SimDataContext = {
  species: (id) => speciesById.get(id) as SimSpeciesData | undefined,
  item: (id) => itemsById.get(id) as SimItemData | undefined,
  move: (id) => {
    const m = moveById.get(id)
    if (!m) return undefined
    const arg = m.argument as Record<string, unknown> | undefined
    return { id, power: m.power, type: m.type, split: m.split, effect: m.effect, priority: m.priority, flags: m.flags ?? {}, accuracy: m.accuracy, argumentInt: arg?.kind === 'int' ? (arg.value as number) : null }
  },
}
const bridge: BridgeDeps = { grounding, turnOrder: NEUTRAL_TURN_ORDER_CONTEXT, statStageRatios: natures.statStageRatios, dataContext, inverseBattle: false }
const deps: AiDamageDeps = { ...bridge, moveData: (id) => (moveById.has(id) ? toMoveData(id) : undefined), typeChart: chart, inverseTypeChart: inverseChart, moveBehaviors, battleConstants: natures, holdEffectIds }

function mon(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return {
    speciesId: 'SPECIES_MUDKIP', rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 }, moves: ['MOVE_TACKLE', 'MOVE_EMBER', null, null],
    pp: [35, 15, 0, 0], hp: 100, maxHp: 100, itemId: null, statStages: [], types: ['WATER', 'MYSTERY', 'MYSTERY'], level: 50, nature: 'NATURE_HARDY',
    hiddenPowerType: null, speedDown: false, abilities: { ability: null, innates: [null, null, null] }, gender: 'MALE', status1: 0, status2: 0, ...overrides,
  }
}
function state(a: Partial<SimBattleMon> = {}, d: Partial<SimBattleMon> = {}, aiFlags = 0): BattleState {
  return createBattleState({
    battlers: [createBattlerState(0, mon(a), 0), createBattlerState(1, mon(d), 0)],
    rng: createRandomSource(1),
    aiFlags,
  })
}

/** Full-HP attacker, all stages neutral (createBattlerState overwrites
 * statStages with the neutral set), slower than the target so the Speed stat
 * contribution also has its +2. It knows Quiver Dance (slot 0, the score under
 * test) and Stored Power (slot 1); Stored Power is what makes
 * HasMoveEffect(EFFECT_STORED_POWER) true and also a SPLIT_SPECIAL move for
 * the Sp.Atk contribution. */
const ATTACKER: Partial<SimBattleMon> = {
  moves: ['MOVE_QUIVER_DANCE', 'MOVE_STORED_POWER', null, null],
  pp: [20, 10, 0, 0],
  hp: 100,
  maxHp: 100,
  rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 50 },
}
/** No moves at all, so CanTargetFaintAi can never find one -- the target
 * cannot KO the attacker. */
const NO_MOVES = { moves: [null, null, null, null] as SimBattleMon['moves'], pp: [0, 0, 0, 0] as SimBattleMon['pp'], hp: 100, maxHp: 100 }
const SLEEPING = { ...NO_MOVES, status1: STATUS1_SLEEP }
const AWAKE = { ...NO_MOVES, status1: 0 }

const BOTH_FLAGS = AI_FLAG_CHECK_VIABILITY | AI_FLAG_HP_AWARE

describe('AI move score width (cycle 3d3qb)', () => {
  it('Quiver Dance against a sleeping target wraps past 127, so the next pass zeroes it', () => {
    // Base 100 + IncreaseStatUpScore per stat: asleep 5 + Stored Power 5 for
    // each of Speed, Sp.Atk and Sp.Def (>=30), plus the context bonuses
    // (Sp.Atk +2 from the SPLIT_SPECIAL Stored Power, Speed +2 because the
    // attacker is slower) -> the pre-wrap score is above 127. Stored in `s8`,
    // that is negative; AI_FLAG_HP_AWARE's own pass then sees score <= 0 and
    // zeroes the slot, exactly like the C's `score[...] > 0` guard.
    const s = state(ATTACKER, SLEEPING, BOTH_FLAGS)
    const { scores } = computeBattleAiScores(s, 0, 1, deps)
    expect(scores[0]).toBe(0)
  })

  it('the same Quiver Dance against an awake target stays positive and below 128 (no wrap)', () => {
    // Awake removes the +5-per-stat asleep term, leaving only the Stored Power
    // +5 per stat plus the context bonuses -- below 128, so the plain number
    // survives (the truncation is a wrap, not a clamp to 127).
    const s = state(ATTACKER, AWAKE, BOTH_FLAGS)
    const { scores } = computeBattleAiScores(s, 0, 1, deps)
    expect(scores[0]).toBeGreaterThan(0)
    expect(scores[0]).toBeLessThan(128)
  })

  it('with only AI_FLAG_CHECK_VIABILITY the wrapped score is negative, proving truncation rather than clamping', () => {
    // No later flag-bit pass exists to zero the slot, so the s8 value survives
    // into the returned scores. A clamp would have stopped at 127; the wrap
    // keeps the same pre-wrap score (>=128) below zero.
    const s = state(ATTACKER, SLEEPING, AI_FLAG_CHECK_VIABILITY)
    const { scores } = computeBattleAiScores(s, 0, 1, deps)
    expect(scores[0]).toBeLessThan(0)
    expect(scores[0]).toBeGreaterThanOrEqual(-128)
  })
})
