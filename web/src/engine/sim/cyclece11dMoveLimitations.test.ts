/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createBattleState, createBattlerState } from './create'
import { createRandomSource } from './rng'
import { NEUTRAL_TURN_ORDER_CONTEXT, type ChosenAction, type TurnOrderMoveView } from './turnOrder'
import {
  BATTLE_TYPE_DOUBLE,
  PARTY_SIZE,
  STATUS1_SLEEP,
  setCounter,
} from './constants'
import type {
  BattleState,
  RandomSource,
  SimBattleMon,
  SimPartyMon,
} from './state'
import type { GroundingContext } from './grounding'
import type {
  SimDataContext,
  SimItemData,
  SimMoveData,
  SimSpeciesData,
} from './dataContext'
import type { MoveData } from '../calculate'
import type { MoveBehaviors } from '../basePower'
import type { BridgeDeps } from './bridge'
import { type AiDamageDeps } from './ai/aiCalcDamage'
import { computeMoveLimitations } from './ai/aiMoveLimitations'
import { executeTurn, type DamageResolver, type TurnLoopDeps } from './turn'
import { switchIn } from './switchIn'

const DATA_DIR = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '..',
  'data',
  'v2.65beta',
)
const read = <T,>(name: string) =>
  JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8')) as T
const rawMoves = read<Array<Record<string, unknown>>>('moves.json')
const moveById = new Map(rawMoves.map((m) => [m.id as string, m]))
const rawSpecies = read<Array<Record<string, unknown>>>('species.json')
const speciesById = new Map(rawSpecies.map((s) => [s.id as string, s]))
const rawItems = read<Array<Record<string, unknown>>>('items.json')
const itemsById = new Map(rawItems.map((i) => [i.id as string, i]))
const natures = read<{
  statStageRatios: [number, number][]
  [k: string]: unknown
}>('natures.json')
const holdEffectIds = read<Record<string, number>>('holdEffectIds.json')
const moveBehaviors = read<{ behaviors: MoveBehaviors }>(
  'moveBehaviors.json',
).behaviors
const chart = read<Record<string, Record<string, number>>>('types.json')
const inverseChart = read<Record<string, Record<string, number>>>(
  'typesInverse.json',
)

function toMoveData(id: string): MoveData {
  const move = moveById.get(id)
  if (!move) throw new Error(`moves.json is missing ${id}`)
  const arg = move.argument as Record<string, unknown> | undefined
  return {
    id,
    power: move.power as number,
    type: String(move.type).replace('TYPE_', ''),
    type2: move.type2 ? String(move.type2).replace('TYPE_', '') : null,
    split: move.split as MoveData['split'],
    effectChance: move.effectChance as number,
    splitFlag: move.splitFlag as MoveData['splitFlag'],
    effect: move.effect as MoveData['effect'],
    customBehavior: move.customBehavior as MoveData['customBehavior'],
    crit: move.crit as MoveData['crit'],
    flags: (move.flags as MoveData['flags']) ?? {},
    priority: move.priority as number,
    changeTypeHoldEffect: arg?.kind === 'holdEffect' ? arg.value : null,
    miscEffect: arg?.kind === 'misc' ? arg.value : null,
    multiHitArgument: arg?.kind === 'int' ? arg.value : null,
  } as MoveData
}

function requireMove(id: string): SimMoveData {
  const m = moveById.get(id)
  if (!m) throw new Error(`moves.json has no ${id}`)
  const arg = m.argument as Record<string, unknown> | undefined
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
    argumentInt: arg?.kind === 'int' ? (arg.value as number) : null,
    effectChance: m.effectChance as number | undefined,
    priority: m.priority as number | undefined,
    sheerForceBoost: m.sheerForceBoost as true | undefined,
    pp: m.pp as number,
    customBehavior: (m.customBehavior ?? null) as SimMoveData['customBehavior'],
  }
}

// Verify snapshot ids used below.
for (const id of [
  'MOVE_BELCH',
  'MOVE_STUFF_CHEEKS',
  'MOVE_GIGATON_HAMMER',
  'MOVE_SPORE',
  'MOVE_YAWN',
  'MOVE_TACKLE',
  'MOVE_CELEBRATE',
]) {
  if (!moveById.has(id)) throw new Error(`moves.json is missing ${id}`)
}
if (moveById.get('MOVE_BELCH')!.effect !== 'EFFECT_BELCH')
  throw new Error('MOVE_BELCH effect changed')
if (!(moveById.get('MOVE_GIGATON_HAMMER')!.flags as Record<string, boolean>)?.everyOtherTurn)
  throw new Error('MOVE_GIGATON_HAMMER is no longer everyOtherTurn')
if (moveById.get('MOVE_SPORE')!.effect !== 'EFFECT_SLEEP')
  throw new Error('MOVE_SPORE effect changed')
if (moveById.get('MOVE_YAWN')!.effect !== 'EFFECT_YAWN')
  throw new Error('MOVE_YAWN effect changed')
if (itemsById.get('ITEM_ORAN_BERRY')?.grouping !== 'POCKET_BERRIES')
  throw new Error('ITEM_ORAN_BERRY is no longer POCKET_BERRIES')
if (itemsById.get('ITEM_LEFTOVERS')?.grouping === 'POCKET_BERRIES')
  throw new Error('ITEM_LEFTOVERS is unexpectedly POCKET_BERRIES')

const dataContext: SimDataContext = {
  species: (id) => speciesById.get(id) as SimSpeciesData | undefined,
  item: (id) => itemsById.get(id) as SimItemData | undefined,
  move: (id) => (moveById.has(id) ? requireMove(id) : undefined),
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

function makeAiDeps(monotypeChampType: string | null = null): AiDamageDeps {
  const grounding: GroundingContext = {
    holdEffectOf: () => null,
    monotypeChampType,
    isCluelessOnField: false,
    attackerHasMoldBreaker: false,
  }
  const bridge: BridgeDeps = {
    grounding,
    turnOrder: NEUTRAL_TURN_ORDER_CONTEXT,
    statStageRatios: natures.statStageRatios,
    dataContext,
    inverseBattle: false,
  }
  return {
    ...bridge,
    moveData: (id) => (moveById.has(id) ? toMoveData(id) : undefined),
    typeChart: chart,
    inverseTypeChart: inverseChart,
    moveBehaviors,
    battleConstants: natures as unknown as AiDamageDeps['battleConstants'],
    holdEffectIds,
  }
}

function makeMon(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return {
    speciesId: 'SPECIES_BULBASAUR',
    rawStats: { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 100 },
    moves: ['MOVE_TACKLE', null, null, null],
    pp: [35, 10, 10, 10],
    hp: 100,
    maxHp: 100,
    itemId: null,
    statStages: [],
    types: ['GRASS', 'POISON', 'MYSTERY'],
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

function makePartyMon(overrides: Partial<SimPartyMon> = {}): SimPartyMon {
  return {
    speciesId: 'SPECIES_BULBASAUR',
    hp: 100,
    maxHp: 100,
    level: 50,
    moves: ['MOVE_TACKLE', null, null, null],
    pp: [35, 0, 0, 0],
    itemId: null,
    abilities: { ability: null, innates: [null, null, null] },
    rawStats: { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 100 },
    nature: 'NATURE_HARDY',
    hiddenPowerType: null,
    speedDown: false,
    gender: 'MALE',
    status1: 0,
    types: ['GRASS', 'POISON', 'MYSTERY'],
    ...overrides,
  }
}

function makeSingles(
  b0: Partial<SimBattleMon> = {},
  b1: Partial<SimBattleMon> = {},
  rng: RandomSource = createRandomSource(1),
): BattleState {
  return createBattleState({
    battlers: [
      createBattlerState(0, makeMon(b0), 0),
      createBattlerState(1, makeMon(b1), 0),
    ],
    rng,
  })
}

function makeDoubles(
  mons: [
    Partial<SimBattleMon>,
    Partial<SimBattleMon>,
    Partial<SimBattleMon>,
    Partial<SimBattleMon>,
  ],
  rng: RandomSource = createRandomSource(1),
): BattleState {
  return createBattleState({
    battleTypeFlags: BATTLE_TYPE_DOUBLE,
    battlers: mons.map((m, i) => createBattlerState(i, makeMon(m), i >> 1)),
    rng,
  })
}

describe('cyclece11d: CheckMoveLimitations four branches', () => {
  describe('1. Belch (battle_util.c:1651, IsBelchPreventingMove :1406-1412)', () => {
    const deps = makeAiDeps()

    it('berry-pocket held item and no Unnerve => bit clear and no note', () => {
      const s = makeSingles({
        moves: ['MOVE_BELCH', null, null, null],
        pp: [10, 0, 0, 0],
        itemId: 'ITEM_ORAN_BERRY',
      })
      const res = computeMoveLimitations(s, 0, deps)
      expect(res.mask & 1).toBe(0)
      expect(res.unmodelled).toEqual([])
    })

    it('no held item (and ateBerry false) => bit set and no note', () => {
      const s = makeSingles({
        moves: ['MOVE_BELCH', null, null, null],
        pp: [10, 0, 0, 0],
        itemId: null,
      })
      const res = computeMoveLimitations(s, 0, deps)
      expect(res.mask & 1).toBe(1)
      expect(res.unmodelled).toEqual([])
    })

    it('berry held + opposing Unnerve => bit set', () => {
      const s = makeSingles(
        {
          moves: ['MOVE_BELCH', null, null, null],
          pp: [10, 0, 0, 0],
          itemId: 'ITEM_ORAN_BERRY',
        },
        { abilities: { ability: 'ABILITY_UNNERVE', innates: [null, null, null] } },
      )
      const res = computeMoveLimitations(s, 0, deps)
      expect(res.mask & 1).toBe(1)
      expect(res.unmodelled).toEqual([])
    })

    it('ateBerry = true with no item => bit clear (:1409 returns FALSE first)', () => {
      const s = makeSingles(
        {
          moves: ['MOVE_BELCH', null, null, null],
          pp: [10, 0, 0, 0],
          itemId: null,
        },
        { abilities: { ability: 'ABILITY_UNNERVE', innates: [null, null, null] } },
      )
      s.sides[0].ateBerry |= 1 << s.battlers[0]!.partyIndex
      const res = computeMoveLimitations(s, 0, deps)
      expect(res.mask & 1).toBe(0)
      expect(res.unmodelled).toEqual([])
    })
  })

  describe('2. Stuff Cheeks (battle_util.c:1653)', () => {
    const deps = makeAiDeps()

    it('non-berry item => bit set and no note', () => {
      const s = makeSingles({
        moves: ['MOVE_STUFF_CHEEKS', null, null, null],
        pp: [10, 0, 0, 0],
        itemId: 'ITEM_LEFTOVERS',
      })
      const res = computeMoveLimitations(s, 0, deps)
      expect(res.mask & 1).toBe(1)
      expect(res.unmodelled).toEqual([])
    })

    it('berry item => bit clear and no note', () => {
      const s = makeSingles({
        moves: ['MOVE_STUFF_CHEEKS', null, null, null],
        pp: [10, 0, 0, 0],
        itemId: 'ITEM_ORAN_BERRY',
      })
      const res = computeMoveLimitations(s, 0, deps)
      expect(res.mask & 1).toBe(0)
      expect(res.unmodelled).toEqual([])
    })

    it('reads gBattleMons[gActiveBattler].item rather than battlerId (C bug)', () => {
      const s = makeSingles(
        {
          moves: ['MOVE_STUFF_CHEEKS', null, null, null],
          pp: [10, 0, 0, 0],
          itemId: 'ITEM_ORAN_BERRY',
        },
        { itemId: null },
      )
      // activeBattlerId=1 has no item, so battler 0's Stuff Cheeks is locked
      const locked = computeMoveLimitations(s, 0, deps, 1)
      expect(locked.mask & 1).toBe(1)

      // Conversely: battler 0 has no item, activeBattlerId=1 holds a berry => clear
      s.battlers[0]!.mon.itemId = null
      s.battlers[1]!.mon.itemId = 'ITEM_ORAN_BERRY'
      const unlocked = computeMoveLimitations(s, 0, deps, 1)
      expect(unlocked.mask & 1).toBe(0)
    })
  })

  describe('3. every-other-turn (battle_util.c:1656-1658)', () => {
    const deps = makeAiDeps()

    it('lastChosenMove === everyOtherTurn move => bit set; different move => clear', () => {
      const s = makeSingles({
        moves: ['MOVE_GIGATON_HAMMER', 'MOVE_TACKLE', null, null],
        pp: [5, 35, 0, 0],
      })
      s.battlers[0]!.lastChosenMove = 'MOVE_GIGATON_HAMMER'
      const locked = computeMoveLimitations(s, 0, deps)
      expect(locked.mask & 0b0011).toBe(0b0001)
      expect(locked.unmodelled).toEqual([])

      s.battlers[0]!.lastChosenMove = 'MOVE_TACKLE'
      const unlocked = computeMoveLimitations(s, 0, deps)
      expect(unlocked.mask & 0b0011).toBe(0)
    })

    it.each([
      'ABILITY_RAMPAGE',
      'ABILITY_MASTER_HAND',
      'ABILITY_RAGING_GODDESS',
      'ABILITY_BERSERKER_RAGE',
    ])('%s with nonzero abilityState exempts everyOtherTurn', (abilityId) => {
      const s = makeSingles({
        moves: ['MOVE_GIGATON_HAMMER', null, null, null],
        pp: [5, 0, 0, 0],
        abilities: { ability: abilityId, innates: [null, null, null] },
      })
      s.battlers[0]!.lastChosenMove = 'MOVE_GIGATON_HAMMER'
      // abilityState 0 => still locked
      expect(computeMoveLimitations(s, 0, deps).mask & 1).toBe(1)
      // abilityState nonzero => exempt
      s.battlers[0]!.volatiles.abilityState[0] = 1
      expect(computeMoveLimitations(s, 0, deps).mask & 1).toBe(0)
    })

    it('writes lastChosenMove at ENDTURN_BATTLER_COUNT via executeTurn and clears on switch-in', () => {
      const s = makeSingles(
        {
          moves: ['MOVE_GIGATON_HAMMER', 'MOVE_TACKLE', null, null],
          pp: [5, 35, 0, 0],
          rawStats: { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 120 },
        },
        {
          moves: ['MOVE_CELEBRATE', null, null, null],
          pp: [40, 0, 0, 0],
          rawStats: { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 80 },
          hp: 500,
          maxHp: 500,
        },
      )
      s.sides[0].party = [makePartyMon({ moves: ['MOVE_GIGATON_HAMMER', 'MOVE_TACKLE', null, null] }), makePartyMon()]
      s.sides[1].party = [makePartyMon({ hp: 500, maxHp: 500 })]

      const fixedDamage: DamageResolver = {
        resolve: () => ({
          targetDamage: 10,
          attackerDamage: null,
          unmodelled: [],
          isCriticalHit: false,
          berryReduced: false,
          isSuperEffective: false,
        }),
      }
      const turnDeps: TurnLoopDeps = {
        dataContext,
        grounding: deps.grounding,
        statStageRatios: natures.statStageRatios,
        turnOrder: NEUTRAL_TURN_ORDER_CONTEXT,
        damage: fixedDamage,
      }
      executeTurn(
        s,
        [useMove(0, requireMove('MOVE_GIGATON_HAMMER')), useMove(0, requireMove('MOVE_CELEBRATE'))],
        turnDeps,
      )
      expect(s.battlers[0]!.lastChosenMove).toBe('MOVE_GIGATON_HAMMER')
      expect(s.battlers[1]!.lastChosenMove).toBe('MOVE_CELEBRATE')
      expect(computeMoveLimitations(s, 0, deps).mask & 1).toBe(1)

      // Switching clears lastChosenMove (SwitchInClearSetData battle_main.c:2906)
      switchIn(s, 0, 1, { dataContext, grounding: deps.grounding }, [])
      expect(s.battlers[0]!.lastChosenMove).toBeNull()
      // Reserve party index also stays clean; unused slot sentinel check
      expect(s.battlers[0]!.partyIndex).toBe(1)
      expect(PARTY_SIZE).toBe(6)
    })
  })

  describe('4. Sleep clause (battle_util.c:1659, IsSleepClauseDisablingMove :4977-5018)', () => {
    const deps = makeAiDeps()

    it('foe active mon asleep => Spore/Yawn bit set, Tackle clear, no note', () => {
      const s = makeSingles(
        { moves: ['MOVE_SPORE', 'MOVE_YAWN', 'MOVE_TACKLE', null], pp: [15, 10, 35, 0] },
        { status1: setCounter(0, STATUS1_SLEEP, 2) },
      )
      s.sides[1].party = [makePartyMon({ status1: setCounter(0, STATUS1_SLEEP, 2) })]
      const res = computeMoveLimitations(s, 0, deps)
      expect(res.mask & 0b0111).toBe(0b0011)
      expect(res.unmodelled).toEqual([])
    })

    it('foe reserve party mon asleep (active awake) => Spore/Yawn bit set', () => {
      const s = makeSingles(
        { moves: ['MOVE_SPORE', 'MOVE_TACKLE', null, null], pp: [15, 35, 0, 0] },
        { status1: 0 },
      )
      s.sides[1].party = [
        makePartyMon({ status1: 0 }),
        makePartyMon({ status1: setCounter(0, STATUS1_SLEEP, 3) }),
      ]
      const res = computeMoveLimitations(s, 0, deps)
      expect(res.mask & 0b0011).toBe(0b0001)
      expect(res.unmodelled).toEqual([])
    })

    it('none asleep on target side => clear', () => {
      const s = makeSingles(
        { moves: ['MOVE_SPORE', 'MOVE_YAWN', null, null], pp: [15, 10, 0, 0] },
        { status1: 0 },
      )
      s.sides[1].party = [makePartyMon({ status1: 0 }), makePartyMon({ status1: 0 })]
      const res = computeMoveLimitations(s, 0, deps)
      expect(res.mask & 0b0011).toBe(0)
      expect(res.unmodelled).toEqual([])
    })

    it('monotype champion DARK exempts when target is player side (AI user)', () => {
      const darkDeps = { ...makeAiDeps('DARK'), grounding: { holdEffectOf: () => null, monotypeChampType: 'DARK', isCluelessOnField: false, attackerHasMoldBreaker: false } }
      // battlerId=1 (AI) targets battler 0 (player side, B_SIDE_PLAYER)
      const s = makeSingles(
        { status1: setCounter(0, STATUS1_SLEEP, 2) },
        { moves: ['MOVE_SPORE', 'MOVE_TACKLE', null, null], pp: [15, 35, 0, 0] },
      )
      s.sides[0].party = [makePartyMon({ status1: setCounter(0, STATUS1_SLEEP, 2) })]
      const aiRes = computeMoveLimitations(s, 1, darkDeps)
      expect(aiRes.mask & 0b0011).toBe(0)

      // Player (battlerId=0) targeting AI side (B_SIDE_OPPONENT) is NOT exempted
      s.battlers[0]!.mon.moves = ['MOVE_SPORE', null, null, null]
      s.battlers[0]!.mon.pp = [15, 0, 0, 0]
      s.battlers[1]!.mon.status1 = setCounter(0, STATUS1_SLEEP, 2)
      s.sides[1].party = [makePartyMon({ status1: setCounter(0, STATUS1_SLEEP, 2) })]
      const playerRes = computeMoveLimitations(s, 0, darkDeps)
      expect(playerRes.mask & 1).toBe(1)
    })

    it('doubles: partner chose a sleep move => set; partner dead => clear', () => {
      const s = makeDoubles([
        { moves: ['MOVE_SPORE', 'MOVE_TACKLE', null, null], pp: [15, 35, 0, 0] },
        {},
        { hp: 100 },
        {},
      ])
      const chosen = [null, null, 'MOVE_YAWN', null]
      expect(computeMoveLimitations(s, 0, deps, 0, chosen).mask & 0b0011).toBe(0b0001)

      // Partner dead => partnerchosenmove becomes MOVE_NONE => clear
      s.battlers[2]!.mon.hp = 0
      expect(computeMoveLimitations(s, 0, deps, 0, chosen).mask & 0b0011).toBe(0)
    })
  })
})
