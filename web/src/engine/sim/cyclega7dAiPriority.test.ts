/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga7d: AI priority readers (`aiCheckBadMove`, `aiCheckViability`,
// `aiTryToFaint`, `isAiFaster`) and `EFFECT_UPPER_HAND` read the effective
// priority (`GetMovePriority`), and `isAiFaster` masks unused player moves
// (`SetBattlerData`).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { MoveData } from '../calculate'
import type { MoveBehaviors } from '../basePower'
import type { TypeChart } from '../typeEffectiveness'
import type { AiDamageDeps } from './ai/aiCalcDamage'
import { aiCheckBadMove } from './ai/aiCheckBadMove'
import { aiCheckViability } from './ai/aiCheckViability'
import { aiTryToFaint, isAiFaster } from './ai/aiScorers'
import {
  STATUS2_FLINCHED,
  STATUS4_CUTTHROAT,
  STATUS_FIELD_PSYCHIC_TERRAIN,
  hasFlag,
} from './constants'
import { createBattleState, createBattlerState } from './create'
import type { SimDataContext, SimItemData, SimMoveData } from './dataContext'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { aiDamageDepsFor, beginTurn, createSession } from './driver/session'
import type { BattleSession } from './driver/session'
import type { GroundingContext } from './grounding'
import { createRandomSource } from './rng'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import { executeTurn } from './turn'
import type { DamageResolver, TurnLoopDeps } from './turn'
import type { ChosenAction, TurnOrderMoveView } from './turnOrder'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'

const data = loadSimData()

const mon = (species: string, moves: string[], ability = 'ABILITY_LIMBER'): TrainerMonData => ({
  species,
  item: 'ITEM_NONE',
  nature: 'NATURE_HARDY',
  ability,
  evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
  moves,
  ironPill: false,
  hiddenPowerType: 'TYPE_NORMAL',
})

const parties = (mons: TrainerMonData[]) => ({ ace: mons, elite: mons, hell: mons })

const opponent = (mons: TrainerMonData[], overrides: Partial<TrainerData> = {}): TrainerData => ({
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: parties(mons),
  ...overrides,
})

function session(playerMons: PlayerMonSpec[], foeMons: TrainerMonData[]): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons),
    rng: createRandomSource(1),
  })
}

const SNORLAX_PLAYER: PlayerMonSpec = {
  species: 'SPECIES_SNORLAX',
  level: 50,
  moves: ['MOVE_TACKLE', 'MOVE_QUICK_ATTACK', 'MOVE_DRAGON_TAIL'],
}

function readyAiSnorlax(
  aiMoves: string[],
  aiAbility: string,
  playerMoves: string[] = ['MOVE_TACKLE', 'MOVE_QUICK_ATTACK', 'MOVE_DRAGON_TAIL'],
): BattleSession {
  const s = session(
    [{ ...SNORLAX_PLAYER, moves: playerMoves }],
    [mon('SPECIES_SNORLAX', aiMoves, aiAbility)],
  )
  beginTurn(s)
  s.state.battlers[1]!.statuses4 &= ~STATUS4_CUTTHROAT
  return s
}

// ---------------------------------------------------------------------------
// Sections 1-3: AI priority readers & isAiFaster masking
// ---------------------------------------------------------------------------

describe('cycle ga7d - AI effective priority and isAiFaster masking', () => {
  it('aiCheckBadMove Psychic Terrain uses effective priority as u8 (!== 0)', () => {
    const aiMoves = ['MOVE_TACKLE', 'MOVE_QUICK_ATTACK', 'MOVE_FURY_SWIPES', 'MOVE_DRAGON_TAIL']

    const withPerf = readyAiSnorlax(aiMoves, 'ABILITY_PERFECTIONIST')
    withPerf.state.field.statuses |= STATUS_FIELD_PSYCHIC_TERRAIN
    const perfDeps = aiDamageDepsFor(withPerf.data, withPerf.state, withPerf.inverseBattle)

    expect(aiCheckBadMove(withPerf.state, 1, 0, 'MOVE_TACKLE', 100, perfDeps).score).toBe(100)
    expect(aiCheckBadMove(withPerf.state, 1, 0, 'MOVE_QUICK_ATTACK', 100, perfDeps).score).toBe(80)
    expect(aiCheckBadMove(withPerf.state, 1, 0, 'MOVE_FURY_SWIPES', 100, perfDeps).score).toBe(80)
    // Dragon Tail has priority -6; C's u8 atkPriority wraps to 250 > 0, so -20 applies.
    expect(aiCheckBadMove(withPerf.state, 1, 0, 'MOVE_DRAGON_TAIL', 100, perfDeps).score).toBe(80)

    const withLimber = readyAiSnorlax(aiMoves, 'ABILITY_LIMBER')
    withLimber.state.field.statuses |= STATUS_FIELD_PSYCHIC_TERRAIN
    const limberDeps = aiDamageDepsFor(withLimber.data, withLimber.state, withLimber.inverseBattle)

    expect(aiCheckBadMove(withLimber.state, 1, 0, 'MOVE_FURY_SWIPES', 100, limberDeps).score).toBe(100)
  })

  it('aiTryToFaint sees Perfectionist priority (+1) when AI is slower and KOs 1-HP target', () => {
    const setup = (aiAbility: string) => {
      const s = readyAiSnorlax(['MOVE_FURY_SWIPES'], aiAbility, ['MOVE_TACKLE'])
      s.state.battlers[0]!.mon.hp = 1
      s.state.battlers[0]!.mon.rawStats.spe = 200
      s.state.battlers[1]!.mon.rawStats.spe = 10
      // No player move used yet (usedMoves[0] stays all 0).
      return s
    }

    const limber = setup('ABILITY_LIMBER')
    expect(aiTryToFaint(limber.state, 1, 0, 'MOVE_FURY_SWIPES', 0, 100, aiDamageDepsFor(limber.data, limber.state, limber.inverseBattle)).score).toBe(102)

    const perf = setup('ABILITY_PERFECTIONIST')
    expect(aiTryToFaint(perf.state, 1, 0, 'MOVE_FURY_SWIPES', 0, 100, aiDamageDepsFor(perf.data, perf.state, perf.inverseBattle)).score).toBe(104)
  })

  it('aiCheckViability atkPriority gives +1 with Perfectionist vs -1 with Limber when target can KO and is faster', () => {
    const setup = (aiAbility: string) => {
      const s = readyAiSnorlax(['MOVE_FURY_SWIPES', 'MOVE_POUND'], aiAbility, ['MOVE_TACKLE'])
      s.state.battlers[0]!.mon.hp = 1
      s.state.battlers[0]!.mon.rawStats.spe = 200
      s.state.battlers[1]!.mon.rawStats.spe = 10
      return s
    }

    const limber = setup('ABILITY_LIMBER')
    const limberScore = aiCheckViability(limber.state, 1, 0, 'MOVE_FURY_SWIPES', 100, aiDamageDepsFor(limber.data, limber.state, limber.inverseBattle), 0).score

    const perf = setup('ABILITY_PERFECTIONIST')
    const perfScore = aiCheckViability(perf.state, 1, 0, 'MOVE_FURY_SWIPES', 100, aiDamageDepsFor(perf.data, perf.state, perf.inverseBattle), 0).score

    expect(perfScore - limberScore).toBe(2)
  })

  it('isAiFaster ignores player moves not yet recorded in battleHistory.usedMoves', () => {
    const s = readyAiSnorlax(['MOVE_TACKLE'], 'ABILITY_LIMBER', ['MOVE_QUICK_ATTACK'])
    s.state.battlers[1]!.mon.rawStats.spe = 200
    s.state.battlers[0]!.mon.rawStats.spe = 10
    const deps = aiDamageDepsFor(s.data, s.state, s.inverseBattle)

    expect(s.state.battleHistory.usedMoves[0]![0]).toBeNull()
    expect(isAiFaster(s.state, 1, 0, 'MOVE_TACKLE', deps)).toBe(true)

    s.state.battleHistory.usedMoves[0]![0] = 'MOVE_QUICK_ATTACK'
    expect(isAiFaster(s.state, 1, 0, 'MOVE_TACKLE', deps)).toBe(false)
  })

  it('EFFECT_VITAL_THROW penalises -1 below 40% HP when AI is faster against used player moves', () => {
    const setup = (playerMove: string) => {
      const s = readyAiSnorlax(['MOVE_TACKLE'], 'ABILITY_LIMBER', [playerMove])
      s.state.battlers[1]!.mon.hp = 30
      s.state.battlers[1]!.mon.maxHp = 100
      s.state.battlers[1]!.mon.rawStats.spe = 100
      s.state.battlers[0]!.mon.rawStats.spe = 100
      s.state.battleHistory.usedMoves[0]![0] = playerMove

      const baseDeps = aiDamageDepsFor(s.data, s.state, s.inverseBattle)
      const baseTackle = baseDeps.moveData('MOVE_TACKLE')!
      const synthetic: MoveData = { ...baseTackle, id: 'MOVE_SYNTHETIC_VITAL_THROW', effect: 'EFFECT_VITAL_THROW' }
      const deps: AiDamageDeps = {
        ...baseDeps,
        moveData: (id) => (id === 'MOVE_SYNTHETIC_VITAL_THROW' ? synthetic : baseDeps.moveData(id)),
      }
      return { s, deps }
    }

    const vsDragonTail = setup('MOVE_DRAGON_TAIL')
    const scoreDragonTail = aiCheckBadMove(
      vsDragonTail.s.state,
      1,
      0,
      'MOVE_SYNTHETIC_VITAL_THROW',
      100,
      vsDragonTail.deps,
    ).score

    const vsQuickAttack = setup('MOVE_QUICK_ATTACK')
    const scoreQuickAttack = aiCheckBadMove(
      vsQuickAttack.s.state,
      1,
      0,
      'MOVE_SYNTHETIC_VITAL_THROW',
      100,
      vsQuickAttack.deps,
    ).score

    expect(scoreDragonTail).toBe(99)
    expect(scoreQuickAttack).toBe(100)
  })
})

// ---------------------------------------------------------------------------
// Section 4: Upper Hand (scaffolding copied from cycle84Effects.test.ts)
// ---------------------------------------------------------------------------

const DATA_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'data', 'v2.65beta')
const snapshot = <T,>(name: string) => JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8')) as T
const rawMoves = snapshot<Array<Record<string, unknown>>>('moves.json')
const movesById = new Map(rawMoves.map((m) => [m.id as string, m]))
const rawItems = snapshot<Array<SimItemData>>('items.json')
const itemsById = new Map(rawItems.map((item) => [item.id, item]))
const typeChart = snapshot<TypeChart>('types.json')
const inverseTypeChart = snapshot<TypeChart>('typesInverse.json')
const rawBehaviors = snapshot<{ behaviors: MoveBehaviors }>('moveBehaviors.json')
const moveBehaviors = rawBehaviors.behaviors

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
    pp: m.pp as number,
    customBehavior: (m.customBehavior ?? null) as SimMoveData['customBehavior'],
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
  species: () => undefined,
  item: (id) => itemsById.get(id),
  move: (id) => (movesById.has(id) ? requireMove(id) : undefined),
}

function simMon(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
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

function battle(
  specs: {
    spe?: number
    abilities?: SimBattleMon['abilities']
    moves?: SimBattleMon['moves']
    pp?: SimBattleMon['pp']
  }[],
  rng: RandomSource,
): BattleState {
  return createBattleState({
    battlers: specs.map((s, i) =>
      createBattlerState(
        i,
        simMon({
          rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: s.spe ?? (i === 0 ? 100 : 50) },
          abilities: s.abilities ?? { ability: null, innates: [null, null, null] },
          moves: s.moves ?? ['MOVE_TACKLE', null, null, null],
          pp: s.pp ? ([...s.pp] as SimBattleMon['pp']) : [35, 0, 0, 0],
        }),
        0,
      ),
    ),
    rng,
  })
}

function countingRng(): RandomSource & { calls: number } {
  const r = {
    calls: 0,
    random16: () => {
      r.calls++
      return 0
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

function fixedDamage(amount: number): DamageResolver {
  return {
    resolve: () => ({
      targetDamage: amount,
      attackerDamage: null,
      unmodelled: [],
      isCriticalHit: false,
      berryReduced: false,
      isSuperEffective: false,
    }),
  }
}

function testDeps(): TurnLoopDeps {
  const { isBattlerGrounded: _dropped, ...rest } = NEUTRAL_TURN_ORDER_CONTEXT
  return {
    turnOrder: rest,
    grounding: GROUNDING,
    damage: fixedDamage(20),
    statStageRatios: RATIOS,
    dataContext: DATA_CONTEXT,
    hazardTypes: { typeChart, inverseTypeChart, inverseBattle: false },
    moveBehaviors,
  }
}

const move = (id: string): SimMoveData => requireMove(id)
const slot = (...ids: string[]): SimBattleMon['moves'] => [ids[0] ?? null, ids[1] ?? null, ids[2] ?? null, ids[3] ?? null]
const pps: SimBattleMon['pp'] = [20, 20, 0, 0]

describe('cycle ga7d - EFFECT_UPPER_HAND with effective priority', () => {
  it('works and flinches when target has ABILITY_PRANKSTER and chose Swords Dance', () => {
    const state = battle(
      [
        { moves: slot('MOVE_UPPER_HAND'), pp: pps },
        { moves: slot('MOVE_SWORDS_DANCE'), pp: pps, abilities: { ability: 'ABILITY_PRANKSTER', innates: [null, null, null] } },
      ],
      countingRng(),
    )
    const res = executeTurn(
      state,
      [useMove(1, move('MOVE_UPPER_HAND')), useMove(1, move('MOVE_SWORDS_DANCE'))],
      testDeps(),
    )
    expect(res.actions[0]?.missed).toBe(false)
    expect(res.actions[1]?.cancelledBy).toBe('FLINCH')
  })

  it('fails without ABILITY_PRANKSTER when target chose Swords Dance', () => {
    const state = battle(
      [
        { moves: slot('MOVE_UPPER_HAND'), pp: [15, 0, 0, 0] },
        { moves: slot('MOVE_SWORDS_DANCE'), pp: pps },
      ],
      countingRng(),
    )
    const res = executeTurn(
      state,
      [useMove(1, move('MOVE_UPPER_HAND')), useMove(1, move('MOVE_SWORDS_DANCE'))],
      testDeps(),
    )
    expect(res.actions[0]?.missed).toBe(true)
    expect(state.battlers[0]!.mon.pp[0]).toBe(14)
    expect(hasFlag(state.battlers[1]!.mon.status2, STATUS2_FLINCHED)).toBe(false)
  })
})
