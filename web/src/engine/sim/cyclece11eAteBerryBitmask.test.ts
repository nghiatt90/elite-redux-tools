/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createBattleState, createBattlerState } from './create'
import { createRandomSource } from './rng'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'
import type { BattleState, RandomSource, SimBattleMon, SimPartyMon } from './state'
import type { GroundingContext } from './grounding'
import type { SimDataContext, SimItemData, SimMoveData, SimSpeciesData } from './dataContext'
import type { MoveData } from '../calculate'
import type { MoveBehaviors } from '../basePower'
import type { BridgeDeps } from './bridge'
import { type AiDamageDeps } from './ai/aiCalcDamage'
import { computeMoveLimitations } from './ai/aiMoveLimitations'
import type { DamageResolver, TurnLoopDeps } from './turn'
import { switchIn } from './switchIn'
import { consumeBerryWithOverride, setCudChew, tryCheekPouch } from './moveEffects'
import { CUD_CHEW_SET_THIS_TURN } from './endTurn'

// Cycle ce11e: gBattleStruct->ateBerry[side] is a per-side party bitmask
// (battle.h:698; written at battle_util.c:6300; read at battle_util.c:1409,
// battle_script_commands.c:6018 and :6030). The C never clears it mid-battle,
// so it must survive a switch -- which rebuilds the battler through
// createBattlerState. Every test below goes through switchIn rather than
// resetting battlers[0] directly, so a version that keeps the bit on the
// battler fails.

const DATA_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'data', 'v2.65beta')
const read = <T>(name: string) => JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8')) as T

const moveById = new Map(read<Array<Record<string, unknown>>>('moves.json').map((m) => [m.id as string, m]))
const speciesById = new Map(read<Array<Record<string, unknown>>>('species.json').map((s) => [s.id as string, s]))
const itemsById = new Map(read<Array<SimItemData>>('items.json').map((i) => [i.id, i]))
const natures = read<{ statStageRatios: [number, number][]; [k: string]: unknown }>('natures.json')
const holdEffectIds = read<Record<string, number>>('holdEffectIds.json')
const moveBehaviors = read<{ behaviors: MoveBehaviors }>('moveBehaviors.json').behaviors
const chart = read<Record<string, Record<string, number>>>('types.json')
const inverseChart = read<Record<string, Record<string, number>>>('typesInverse.json')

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

if (moveById.get('MOVE_BELCH')!.effect !== 'EFFECT_BELCH') throw new Error('MOVE_BELCH effect changed')
const SITRUS = itemsById.get('ITEM_SITRUS_BERRY')
if (!SITRUS || SITRUS.grouping !== 'POCKET_BERRIES') throw new Error('ITEM_SITRUS_BERRY is no longer POCKET_BERRIES')

const dataContext: SimDataContext = {
  species: (id) => speciesById.get(id) as SimSpeciesData | undefined,
  item: (id) => itemsById.get(id),
  move: (id) => (moveById.has(id) ? requireMove(id) : undefined),
}

const GROUNDING: GroundingContext = {
  holdEffectOf: () => null,
  monotypeChampType: null,
  isCluelessOnField: false,
  attackerHasMoldBreaker: false,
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

function makeSinglesWithParty(
  b0: Partial<SimBattleMon>,
  playerParty: SimPartyMon[],
  b1: Partial<SimBattleMon> = {},
  rng: RandomSource = createRandomSource(1),
): BattleState {
  return createBattleState({
    battlers: [
      createBattlerState(0, makeMon(b0), 0),
      createBattlerState(1, makeMon(b1), 0),
    ],
    playerParty,
    rng,
  })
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

const hasAbility = (ability: string): SimBattleMon['abilities'] => ({ ability, innates: [null, null, null] })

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

const countingRng = () => scriptedRng([])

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

function testDeps(damage: DamageResolver = fixedDamage(20)): TurnLoopDeps {
  const { isBattlerGrounded: _dropped, ...rest } = NEUTRAL_TURN_ORDER_CONTEXT
  return { turnOrder: rest, grounding: GROUNDING, damage, statStageRatios: natures.statStageRatios, dataContext }
}

const switchDeps = () => ({ dataContext, grounding: GROUNDING })

describe('cyclece11e: ateBerry is a per-side party bitmask (battle.h:698)', () => {
  it('Belch stays usable after a switch: the side bit survives the battler rebuild', () => {
    // battler 0 (party slot 0) eats a Sitrus berry -> battle_util.c:6300 sets bit 0 of
    // sides[0].ateBerry. switchIn rebuilds the battler (createBattlerState); the bit must
    // still be there when it returns with no item.
    const party: SimPartyMon[] = [
      makePartyMon({
        speciesId: 'SPECIES_MUDKIP',
        moves: ['MOVE_BELCH', null, null, null],
        pp: [10, 0, 0, 0],
        itemId: 'ITEM_SITRUS_BERRY',
        hp: 100,
        maxHp: 100,
      }),
      makePartyMon({ speciesId: 'SPECIES_BULBASAUR', moves: ['MOVE_TACKLE', null, null, null] }),
    ]
    const s = makeSinglesWithParty(
      { moves: ['MOVE_BELCH', null, null, null], pp: [10, 0, 0, 0], itemId: 'ITEM_SITRUS_BERRY', hp: 50, maxHp: 100 },
      party,
      {},
      countingRng(),
    )
    const notes: string[] = []
    consumeBerryWithOverride(s, 0, 0, 'MOVE_STUFF_CHEEKS', testDeps(), notes, [], false)
    expect(s.sides[0].ateBerry & 1).toBe(1) // battle_util.c:6300

    // The sim does not sync a consumed item back to the reserve copy; clear it so the
    // returning battler really has no item (Belch then rests on the ateBerry bit alone).
    s.sides[0].party[0]!.itemId = null

    switchIn(s, 0, 1, switchDeps(), []) // rebuild via createBattlerState
    switchIn(s, 0, 0, switchDeps(), [])
    expect(s.battlers[0]!.partyIndex).toBe(0)
    expect(s.battlers[0]!.mon.itemId).toBeNull()

    const res = computeMoveLimitations(s, 0, makeAiDeps())
    // :1409 returns FALSE before the pocket test, so the Belch bit stays clear.
    expect(res.mask & 1).toBe(0)
    expect(res.unmodelled).toEqual([])
  })

  it('Belch is restricted for a party slot that never ate a berry on the same side', () => {
    // Same setup, but the mon that returns is party slot 1: bite 0 is set, bit 1 is not.
    const party: SimPartyMon[] = [
      makePartyMon({
        speciesId: 'SPECIES_BULBASAUR',
        moves: ['MOVE_TACKLE', null, null, null],
        itemId: 'ITEM_SITRUS_BERRY',
        hp: 50,
        maxHp: 100,
      }),
      makePartyMon({
        speciesId: 'SPECIES_MUDKIP',
        moves: ['MOVE_BELCH', null, null, null],
        pp: [10, 0, 0, 0],
        itemId: null,
        hp: 100,
        maxHp: 100,
      }),
    ]
    const s = makeSinglesWithParty(
      { moves: ['MOVE_TACKLE', null, null, null], itemId: 'ITEM_SITRUS_BERRY', hp: 50, maxHp: 100 },
      party,
      {},
      countingRng(),
    )
    consumeBerryWithOverride(s, 0, 0, 'MOVE_STUFF_CHEEKS', testDeps(), [], [], false)
    expect(s.sides[0].ateBerry & 1).toBe(1)

    switchIn(s, 0, 1, switchDeps(), [])
    expect(s.battlers[0]!.partyIndex).toBe(1)
    expect(s.battlers[0]!.mon.itemId).toBeNull()

    const res = computeMoveLimitations(s, 0, makeAiDeps())
    // Bit 1 unset and ItemId_GetPocket(ITEM_NONE) != POCKET_BERRIES -> unusable.
    expect(res.mask & 1).toBe(1)
    expect(res.unmodelled).toEqual([])
  })

  it('a berry on the other side does not un-restrict this side (index is battler & 1)', () => {
    const s = makeSingles(
      { moves: ['MOVE_BELCH', null, null, null], pp: [10, 0, 0, 0], itemId: null },
      {},
      countingRng(),
    )
    s.sides[1].ateBerry |= 1 // side 1, party slot 0
    const res = computeMoveLimitations(s, 0, makeAiDeps())
    expect(res.mask & 1).toBe(1)
    expect(res.unmodelled).toEqual([])
  })

  it('Cheek Pouch (:6018) heals after a switch when the bit survived; not without it', () => {
    // TryCheekPouch reads the side bit (battle_script_commands.c:6018). If it lived on
    // the battler, the switchIn rebuild would have erased it and the positive case would
    // not heal. maxHp 90 -> heal = 90 / 3 = 30.
    const build = (ateEarlier: boolean): BattleState => {
      const party: SimPartyMon[] = [
        makePartyMon({
          speciesId: 'SPECIES_MUDKIP',
          moves: ['MOVE_CELEBRATE', null, null, null],
          hp: 30,
          maxHp: 90,
          itemId: 'ITEM_SITRUS_BERRY',
          abilities: hasAbility('ABILITY_GLUTTONY'),
        }),
        makePartyMon({ speciesId: 'SPECIES_BULBASAUR', moves: ['MOVE_TACKLE', null, null, null] }),
      ]
      const s = makeSinglesWithParty(
        {
          moves: ['MOVE_CELEBRATE', null, null, null],
          hp: 30,
          maxHp: 90,
          itemId: 'ITEM_SITRUS_BERRY',
          abilities: hasAbility('ABILITY_GLUTTONY'),
        },
        party,
        {},
        countingRng(),
      )
      if (ateEarlier) s.sides[0].ateBerry |= 1
      switchIn(s, 0, 1, switchDeps(), [])
      switchIn(s, 0, 0, switchDeps(), [])
      return s
    }

    const withBit = build(true)
    expect(withBit.sides[0].ateBerry & 1).toBe(1) // survived the switch
    const hpBefore = withBit.battlers[0]!.mon.hp
    tryCheekPouch(withBit, 0, 'ITEM_SITRUS_BERRY', testDeps(), [])
    expect(withBit.battlers[0]!.mon.hp).toBe(hpBefore + 30)

    const withoutBit = build(false)
    expect(withoutBit.sides[0].ateBerry & 1).toBe(0)
    const hpBefore2 = withoutBit.battlers[0]!.mon.hp
    tryCheekPouch(withoutBit, 0, 'ITEM_SITRUS_BERRY', testDeps(), [])
    expect(withoutBit.battlers[0]!.mon.hp).toBe(hpBefore2)
  })

  it('Cud Chew (:6030) arms after a switch when the bit survived; not without it', () => {
    const build = (ateEarlier: boolean): BattleState => {
      const party: SimPartyMon[] = [
        makePartyMon({
          speciesId: 'SPECIES_MUDKIP',
          moves: ['MOVE_TACKLE', null, null, null],
          abilities: hasAbility('ABILITY_CUD_CHEW'),
        }),
        makePartyMon({ speciesId: 'SPECIES_BULBASAUR', moves: ['MOVE_TACKLE', null, null, null] }),
      ]
      const s = makeSinglesWithParty(
        { moves: ['MOVE_TACKLE', null, null, null], abilities: hasAbility('ABILITY_CUD_CHEW') },
        party,
        {},
        countingRng(),
      )
      if (ateEarlier) s.sides[0].ateBerry |= 1
      switchIn(s, 0, 1, switchDeps(), [])
      switchIn(s, 0, 0, switchDeps(), [])
      return s
    }

    const withBit = build(true)
    expect(withBit.sides[0].ateBerry & 1).toBe(1)
    setCudChew(withBit, 0, 'ITEM_SITRUS_BERRY', 0, testDeps())
    expect(withBit.battlers[0]!.cudChewItem).toBe('ITEM_SITRUS_BERRY')
    expect(withBit.battlers[0]!.volatiles.abilityState[0]).toBe(CUD_CHEW_SET_THIS_TURN)

    const withoutBit = build(false)
    setCudChew(withoutBit, 0, 'ITEM_SITRUS_BERRY', 0, testDeps())
    expect(withoutBit.battlers[0]!.cudChewItem ?? null).toBeNull()
    expect(withoutBit.battlers[0]!.volatiles.abilityState[0]).toBe(0)
  })
})
