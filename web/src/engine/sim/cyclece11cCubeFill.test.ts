/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// cyclece11c: GetAiLogicData (battle_ai_main.c:239-267) fills AI_DATA->simulatedDmg
// and AI_DATA->effectiveness cubes by calling AI_CalcDamage for every living
// AI-controlled attacker and every battlerDef != battlerAtk (including fainted
// battlerDef), and AI_CalcDamage's effectiveness out-parameter
// (battle_ai_util.c:756,762) runs CalcTypeEffectivenessMultiplier +
// AI_GetEffectiveness for status moves too (unlike AI_GetMoveEffectiveness's
// SPLIT_STATUS -> AI_EFFECTIVENESS_x1 early return at :879).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createBattleState, createBattlerState } from './create'
import { createRandomSource } from './rng'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import type { GroundingContext } from './grounding'
import type { SimDataContext, SimItemData, SimSpeciesData } from './dataContext'
import type { MoveData } from '../calculate'
import type { BridgeDeps } from './bridge'
import { aiCalcDamage, type AiDamageDeps } from './ai/aiCalcDamage'
import { canTargetFaintAi } from './ai/aiScorers'
import { moveEnumId } from './moveEnumIds'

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

for (const id of ['MOVE_COMET_PUNCH', 'MOVE_GUST', 'MOVE_BIND', 'MOVE_PECK', 'MOVE_SUBMISSION', 'MOVE_THUNDERBOLT', 'MOVE_THUNDER_WAVE', 'MOVE_TOXIC', 'MOVE_EXPLOSION']) {
  if (!moveById.has(id)) throw new Error(`moves.json is missing ${id}`)
}
if (!speciesById.has('SPECIES_MUDKIP')) throw new Error('species.json is missing SPECIES_MUDKIP')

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
    speciesId: 'SPECIES_MUDKIP', rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 }, moves: ['MOVE_TACKLE', null, null, null],
    pp: [35, 0, 0, 0], hp: 100, maxHp: 100, itemId: null, statStages: [], types: ['WATER', 'MYSTERY', 'MYSTERY'], level: 50, nature: 'NATURE_HARDY',
    hiddenPowerType: null, speedDown: false, abilities: { ability: null, innates: [null, null, null] }, gender: 'MALE', status1: 0, status2: 0, ...overrides,
  }
}
function state(a: Partial<SimBattleMon> = {}, d: Partial<SimBattleMon> = {}, rng: RandomSource = createRandomSource(1)): BattleState {
  return createBattleState({ battlers: [createBattlerState(0, mon(a), 0), createBattlerState(1, mon(d), 0)], rng })
}
function call(s: BattleState, po: number, pt: number): boolean {
  return canTargetFaintAi(s, po, pt, deps).canFaint
}

describe('cyclece11c GetAiLogicData cube fills', () => {
  it('0. ids used below match the pinned MoveEnum the address arithmetic assumes', () => {
    expect(moveEnumId('MOVE_COMET_PUNCH')).toBe(4)
    expect(moveEnumId('MOVE_GUST')).toBe(16)
    expect(moveEnumId('MOVE_BIND')).toBe(20)
    expect(moveEnumId('MOVE_PECK')).toBe(64)
    expect(moveEnumId('MOVE_SUBMISSION')).toBe(66)
  })

  describe('1. status move into an immunity writes byte 0 in effectiveness cube', () => {
    // Call (0, 1) with MOVE_PECK (64): off = 44 + 4*(0*16 + 1*4 + 64) = 316, k0 = 16.
    // Reads LE s32 of effectiveness[d=1][a=0][m=0..3]; m=3 is the upper byte (<< 24).
    // Before the fix, aiGetMoveEffectiveness returned 4 (x1) for STATUS moves,
    // making the word 4 << 24 = 67108864 instead of 0.
    it('Thunder Wave vs Ground target yields 0 in the upper byte lane', () => {
      const s = state(
        { moves: ['MOVE_PECK', null, null, null], pp: [35, 0, 0, 0], types: ['GROUND', 'MYSTERY', 'MYSTERY'] },
        { moves: [null, null, null, 'MOVE_THUNDER_WAVE'], pp: [0, 0, 0, 20], hp: 1, maxHp: 100 },
      )
      expect(call(s, 0, 1)).toBe(false)
    })

    it('Toxic vs Steel target yields 0 in the upper byte lane', () => {
      const s = state(
        { moves: ['MOVE_PECK', null, null, null], pp: [35, 0, 0, 0], types: ['STEEL', 'MYSTERY', 'MYSTERY'] },
        { moves: [null, null, null, 'MOVE_TOXIC'], pp: [0, 0, 0, 10], hp: 1, maxHp: 100 },
      )
      expect(call(s, 0, 1)).toBe(false)
    })
  })

  describe('2. negative: non-immune status move gives 4 (x1); super-effective damaging move gives 5 (x2)', () => {
    it('Thunder Wave vs Water target writes 4 (<< 24 = 67108864)', () => {
      const s = state(
        { moves: ['MOVE_PECK', null, null, null], pp: [35, 0, 0, 0], types: ['WATER', 'MYSTERY', 'MYSTERY'] },
        { moves: [null, null, null, 'MOVE_THUNDER_WAVE'], pp: [0, 0, 0, 20], hp: 67108864, maxHp: 67108864 },
      )
      expect(call(s, 0, 1)).toBe(true)
      s.battlers[1]!.mon.hp = 67108865
      s.battlers[1]!.mon.maxHp = 67108865
      expect(call(s, 0, 1)).toBe(false)
    })

    it('Toxic vs Water target writes 4 (<< 24 = 67108864)', () => {
      const s = state(
        { moves: ['MOVE_PECK', null, null, null], pp: [35, 0, 0, 0], types: ['WATER', 'MYSTERY', 'MYSTERY'] },
        { moves: [null, null, null, 'MOVE_TOXIC'], pp: [0, 0, 0, 10], hp: 67108864, maxHp: 67108864 },
      )
      expect(call(s, 0, 1)).toBe(true)
      s.battlers[1]!.mon.hp = 67108865
      s.battlers[1]!.mon.maxHp = 67108865
      expect(call(s, 0, 1)).toBe(false)
    })

    it('Thunderbolt vs Water target writes 5 (<< 24 = 83886080)', () => {
      const s = state(
        { moves: ['MOVE_PECK', null, null, null], pp: [35, 0, 0, 0], types: ['WATER', 'MYSTERY', 'MYSTERY'] },
        { moves: [null, null, null, 'MOVE_THUNDERBOLT'], pp: [0, 0, 0, 15], hp: 83886080, maxHp: 83886080 },
      )
      expect(call(s, 0, 1)).toBe(true)
      s.battlers[1]!.mon.hp = 83886081
      s.battlers[1]!.mon.maxHp = 83886081
      expect(call(s, 0, 1)).toBe(false)
    })
  })

  describe('3. doubles state with a fainted foe slot (hp 0) still fills simulatedDmg and effectiveness', () => {
    it('simulatedDmg[d=1][a=2][m=0] holds computed damage when battler 2 has hp 0', () => {
      // Call (0, 1) with MOVE_BIND (20): idx = 0*16 + 1*4 + 20 = 24 = 1*16 + 2*4 + 0.
      const s = createBattleState({
        battlers: [
          createBattlerState(0, mon({ moves: ['MOVE_BIND', null, null, null], pp: [20, 0, 0, 0] }), 0),
          createBattlerState(1, mon({ moves: ['MOVE_EXPLOSION', null, null, null], pp: [5, 0, 0, 0], hp: 1, maxHp: 100 }), 0),
          createBattlerState(2, mon({ hp: 0, maxHp: 100 }), 1),
          createBattlerState(3, mon({}), 1),
        ],
        rng: createRandomSource(1),
      })
      const dmg = aiCalcDamage(s, 'MOVE_EXPLOSION', 1, 2, deps).dmg
      expect(dmg).toBeGreaterThan(0)
      s.battlers[1]!.mon.hp = dmg
      s.battlers[1]!.mon.maxHp = dmg
      expect(call(s, 0, 1)).toBe(true)
      s.battlers[1]!.mon.hp = dmg + 1
      s.battlers[1]!.mon.maxHp = dmg + 1
      expect(call(s, 0, 1)).toBe(false)
    })

    it('effectiveness[d=1][a=2][m=3] holds computed enum (5 = x2) when battler 2 has hp 0', () => {
      // Call (0, 1) with MOVE_SUBMISSION (66): off = 44 + 4*(4 + 66) = 324, k0 = 24 = 1*16 + 2*4 + 0.
      const s = createBattleState({
        battlers: [
          createBattlerState(0, mon({ moves: ['MOVE_SUBMISSION', null, null, null], pp: [20, 0, 0, 0] }), 0),
          createBattlerState(1, mon({ moves: [null, null, null, 'MOVE_THUNDERBOLT'], pp: [0, 0, 0, 15], hp: 83886080, maxHp: 83886080 }), 0),
          createBattlerState(2, mon({ hp: 0, maxHp: 100, types: ['WATER', 'MYSTERY', 'MYSTERY'] }), 1),
          createBattlerState(3, mon({}), 1),
        ],
        rng: createRandomSource(1),
      })
      expect(call(s, 0, 1)).toBe(true)
      s.battlers[1]!.mon.hp = 83886081
      s.battlers[1]!.mon.maxHp = 83886081
      expect(call(s, 0, 1)).toBe(false)
    })
  })

  describe('4. negatives: fainted owner, non-AI owner, and a === d still read 0', () => {
    it('fainted attacker (owner d=1, hp 0) reads 0', () => {
      // Call (0, 0) with MOVE_GUST (16): idx = 0*16 + 0*4 + 16 = 16 = 1*16 + 0*4 + 0.
      const s = state(
        { moves: ['MOVE_GUST', null, null, null], pp: [35, 0, 0, 0], hp: 1, maxHp: 100 },
        { moves: ['MOVE_EXPLOSION', null, null, null], pp: [5, 0, 0, 0], hp: 0, maxHp: 100 },
      )
      expect(call(s, 0, 0)).toBe(false)
    })

    it('non-AI-controlled owner (d=0) reads 0', () => {
      // Call (0, 0) with MOVE_COMET_PUNCH (4): idx = 0*16 + 0*4 + 4 = 4 = 0*16 + 1*4 + 0.
      const s = state(
        { moves: ['MOVE_COMET_PUNCH', null, null, null], pp: [15, 0, 0, 0], hp: 1, maxHp: 100 },
        { hp: 100, maxHp: 100 },
      )
      expect(call(s, 0, 0)).toBe(false)
    })

    it('a === d (d=1, a=1) reads 0', () => {
      // Call (0, 1) with MOVE_GUST (16): idx = 0*16 + 1*4 + 16 = 20 = 1*16 + 1*4 + 0.
      const s = state(
        { moves: ['MOVE_GUST', null, null, null], pp: [35, 0, 0, 0], hp: 100, maxHp: 100 },
        { moves: ['MOVE_EXPLOSION', null, null, null], pp: [5, 0, 0, 0], hp: 1, maxHp: 100 },
      )
      expect(call(s, 0, 1)).toBe(false)
    })
  })
})
