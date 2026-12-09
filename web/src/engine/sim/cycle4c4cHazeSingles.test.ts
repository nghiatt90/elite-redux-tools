/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// cycle4c4c: in single battles, AI_CheckBadMove for EFFECT_HAZE (battle_ai_main.c:1071-1086)
// and EFFECT_PSYCH_UP (battle_ai_main.c:1692-1702) reads gBattleMons[BATTLE_PARTNER(battlerDef)].statStages[i]
// without an isDoubleBattle guard. In a freshly started game, gBattleMons is zero-initialized
// (battle_main.c:186) and case 4: only sets statStages[i] = 6 for 0..gBattlersCount-1 (battle_main.c:3054-3074),
// so the empty partner slot has statStages[i] == 0 (< DEFAULT_STAT_STAGE 6) for all 7 stats (-70).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createBattleState, createBattlerState } from './create'
import { createRandomSource } from './rng'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'
import { BATTLE_TYPE_DOUBLE, STAT_ATK } from './constants'
import type { BattleState, SimBattleMon } from './state'
import type { GroundingContext } from './grounding'
import type { SimDataContext, SimItemData, SimSpeciesData } from './dataContext'
import type { MoveData } from '../calculate'
import type { BridgeDeps } from './bridge'
import type { AiDamageDeps } from './ai/aiCalcDamage'
import { aiCheckBadMove } from './ai/aiCheckBadMove'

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
    id,
    power: move.power,
    type: move.type ? String(move.type).replace('TYPE_', '') : null,
    type2: move.type2 ? String(move.type2).replace('TYPE_', '') : null,
    split: move.split,
    effectChance: move.effectChance,
    splitFlag: move.splitFlag,
    effect: move.effect,
    customBehavior: move.customBehavior,
    crit: move.crit,
    hitsAir: move.hitsAir === 'DOESNT_HIT_AIR' ? undefined : move.hitsAir,
    flags: move.flags ?? {},
    priority: move.priority,
    changeTypeHoldEffect: arg?.kind === 'holdEffect' ? (arg.value as string) : null,
    miscEffect: arg?.kind === 'misc' ? (arg.value as string) : null,
    multiHitArgument: arg?.kind === 'int' ? (arg.value as number) : null,
    target: move.target,
  } as MoveData
}

const grounding: GroundingContext = {
  holdEffectOf: () => null,
  monotypeChampType: null,
  isCluelessOnField: false,
  attackerHasMoldBreaker: false,
}
const dataContext: SimDataContext = {
  species: (id) => speciesById.get(id) as SimSpeciesData | undefined,
  item: (id) => itemsById.get(id) as SimItemData | undefined,
  move: (id) => {
    const m = moveById.get(id)
    if (!m) return undefined
    const arg = m.argument as Record<string, unknown> | undefined
    return {
      id,
      power: m.power,
      type: m.type,
      split: m.split,
      effect: m.effect,
      priority: m.priority,
      flags: m.flags ?? {},
      accuracy: m.accuracy,
      argumentInt: arg?.kind === 'int' ? (arg.value as number) : null,
    }
  },
}
const bridge: BridgeDeps = {
  grounding,
  turnOrder: NEUTRAL_TURN_ORDER_CONTEXT,
  statStageRatios: natures.statStageRatios,
  dataContext,
  inverseBattle: false,
}
const deps: AiDamageDeps = {
  ...bridge,
  moveData: (id) => (moveById.has(id) ? toMoveData(id) : undefined),
  typeChart: chart,
  inverseTypeChart: inverseChart,
  moveBehaviors,
  battleConstants: natures,
  holdEffectIds,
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

function singlesState(): BattleState {
  return createBattleState({
    battlers: [createBattlerState(0, mon(), 0), createBattlerState(1, mon(), 0)],
    rng: createRandomSource(1),
  })
}

function doublesState(): BattleState {
  return createBattleState({
    battlers: [
      createBattlerState(0, mon(), 0),
      createBattlerState(1, mon(), 0),
      createBattlerState(2, mon(), 1),
      createBattlerState(3, mon(), 1),
    ],
    battleTypeFlags: BATTLE_TYPE_DOUBLE,
    rng: createRandomSource(1),
  })
}

describe('cycle4c4c: Haze and Psych Up in singles read empty partner slot (0 < 6)', () => {
  it('singles, all stages neutral: Haze 100 becomes 30; Psych Up 100 becomes 30', () => {
    const s = singlesState()
    expect(aiCheckBadMove(s, 0, 1, 'MOVE_HAZE', 100, deps).score).toBe(30)
    expect(aiCheckBadMove(s, 0, 1, 'MOVE_PSYCH_UP', 100, deps).score).toBe(30)
  })

  it('singles, attacker +1 Attack: Haze and Psych Up score 20', () => {
    const s = singlesState()
    s.battlers[0]!.mon.statStages[STAT_ATK] = 7 // +1 Attack (6 + 1)
    expect(aiCheckBadMove(s, 0, 1, 'MOVE_HAZE', 100, deps).score).toBe(20)
    expect(aiCheckBadMove(s, 0, 1, 'MOVE_PSYCH_UP', 100, deps).score).toBe(20)
  })

  it('doubles, all stages neutral: Haze and Psych Up stay 100 (partner slots are initialized to 6)', () => {
    const s = doublesState()
    expect(aiCheckBadMove(s, 0, 1, 'MOVE_HAZE', 100, deps).score).toBe(100)
    expect(aiCheckBadMove(s, 0, 1, 'MOVE_PSYCH_UP', 100, deps).score).toBe(100)
  })

  it('doubles, attacker partner +1 Attack and defender partner -1 Attack: Haze and Psych Up score 80', () => {
    const s = doublesState()
    s.battlers[2]!.mon.statStages[STAT_ATK] = 7 // attacker partner +1 Attack
    s.battlers[3]!.mon.statStages[STAT_ATK] = 5 // defender partner -1 Attack
    expect(aiCheckBadMove(s, 0, 1, 'MOVE_HAZE', 100, deps).score).toBe(80)
    expect(aiCheckBadMove(s, 0, 1, 'MOVE_PSYCH_UP', 100, deps).score).toBe(80)
  })
})
