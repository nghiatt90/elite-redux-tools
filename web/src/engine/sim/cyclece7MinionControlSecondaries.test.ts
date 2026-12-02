/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ce7: Minion Control rolls its secondary effect on every hit.
// In battle_script_commands.c:3110-3112, Cmd_seteffectwithchance compares
// `gTurnStructs[gBattlerAttacker].parentalBondTrigger == ABILITY_MINION_CONTROL`.
// `parentalBondTrigger` holds a MultihitType (`PARENTAL_BOND_MINION_CONTROL = 13`,
// abilities.hh:51) while `ABILITY_MINION_CONTROL` is AbilityEnum 592, so 13 != 592
// and the branch is dead code; every hit falls through to :3113 (`Random() % 100`).
//
// Every expected number is hand-derived from the C in a comment next to it.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createBattleState, createBattlerState } from './create'
import type { BattleState, RandomSource, SimBattleMon, SimPartyMon } from './state'
import type { ChosenAction, TurnOrderMoveView } from './turnOrder'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'
import type { DamageResolver, DamageResolution, DamageResolveContext, TurnLoopDeps } from './turn'
import { executeTurn } from './turn'
import type { GroundingContext } from './grounding'
import type { SimDataContext, SimItemData, SimMoveData, SimSpeciesData } from './dataContext'
import type { TypeChart } from '../typeEffectiveness'
import type { MoveBehaviors } from '../basePower'
import { createBridgeDamageResolver, type BridgeDamageResolverDeps } from './damageResolver'
import type { BridgeDeps } from './bridge'
import { DEFAULT_STAT_STAGE, STAT_DEF, STAT_SPDEF, STATUS1_BURN, hasFlag } from './constants'

const DATA_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'data', 'v2.65beta')
const snapshot = <T,>(name: string) => JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8')) as T
const rawMoves = snapshot<Array<Record<string, any>>>('moves.json')
const movesById = new Map(rawMoves.map((m) => [m.id as string, m]))
const rawItems = snapshot<Array<SimItemData>>('items.json')
const itemsById = new Map(rawItems.map((item) => [item.id, item]))
const speciesById = new Map(snapshot<Array<SimSpeciesData>>('species.json').map((s) => [s.id, s]))
const typeChart = snapshot<TypeChart>('types.json')
const inverseTypeChart = snapshot<TypeChart>('typesInverse.json')
const natures = snapshot<any>('natures.json')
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
    argumentInt: m.argument?.kind === 'int' ? (m.argument.value as number) : null,
    effectChance: m.effectChance as number | undefined,
    priority: m.priority as number | undefined,
    pp: m.pp as number,
    customBehavior: (m.customBehavior ?? null) as SimMoveData['customBehavior'],
  }
}

function engineMove(id: string): any {
  const move = movesById.get(id)
  if (!move) throw new Error(`snapshot is missing ${id}`)
  const arg = move.argument as Record<string, unknown> | undefined
  return {
    id,
    power: move.power,
    type: String(move.type).replace('TYPE_', ''),
    type2: move.type2 ? String(move.type2).replace('TYPE_', '') : null,
    split: move.split,
    effectChance: move.effectChance,
    splitFlag: move.splitFlag,
    effect: move.effect,
    customBehavior: move.customBehavior,
    crit: move.crit,
    flags: move.flags ?? {},
    priority: move.priority,
    changeTypeHoldEffect: arg?.kind === 'holdEffect' ? arg.value : null,
    miscEffect: move.effect === 'EFFECT_MISC_HIT' && arg?.kind === 'misc' ? arg.misc : null,
    multiHitArgument: arg?.kind === 'int' ? arg.value : null,
    argumentStatus: move.effect === 'EFFECT_DMG_IF_STATUS1' && arg?.kind === 'status' ? arg.status : null,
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
  species: (id) => speciesById.get(id),
  item: (id) => itemsById.get(id),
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

interface BattlerSpec {
  speciesId?: string
  spe?: number
  atk?: number
  def?: number
  spatk?: number
  spdef?: number
  hp?: number
  maxHp?: number
  level?: number
  abilities?: SimBattleMon['abilities']
  moves?: SimBattleMon['moves']
  pp?: SimBattleMon['pp']
  types?: [string, string, string]
  itemId?: string | null
  status1?: number
  status2?: number
}

function battle(specs: BattlerSpec[], rng: RandomSource, playerParty?: SimPartyMon[], opponentParty?: SimPartyMon[]): BattleState {
  return createBattleState({
    battlers: specs.map((s, i) =>
      createBattlerState(
        i,
        mon({
          speciesId: s.speciesId ?? 'SPECIES_MUDKIP',
          rawStats: { atk: s.atk ?? 100, def: s.def ?? 90, spatk: s.spatk ?? 80, spdef: s.spdef ?? 85, spe: s.spe ?? (i === 0 ? 100 : 50) },
          hp: s.hp ?? 100,
          maxHp: s.maxHp ?? 100,
          level: s.level ?? 50,
          abilities: s.abilities ?? { ability: null, innates: [null, null, null] },
          moves: s.moves ?? ['MOVE_TACKLE', null, null, null],
          pp: s.pp ? ([...s.pp] as SimBattleMon['pp']) : [35, 0, 0, 0],
          types: s.types ?? ['NORMAL', 'MYSTERY', 'MYSTERY'],
          itemId: s.itemId ?? null,
          status1: s.status1 ?? 0,
          status2: s.status2 ?? 0,
        }),
        0,
      ),
    ),
    rng,
    playerParty,
    opponentParty,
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

function bridgeDamage(random: RandomSource): DamageResolver {
  const bridge: BridgeDeps = {
    grounding: GROUNDING,
    turnOrder: NEUTRAL_TURN_ORDER_CONTEXT,
    statStageRatios: natures.statStageRatios,
    dataContext: DATA_CONTEXT,
    inverseBattle: false,
  }
  const deps: BridgeDamageResolverDeps = {
    ...bridge,
    moveData: (id) => (movesById.has(id) ? engineMove(id) : undefined),
    typeChart,
    inverseTypeChart,
    moveBehaviors,
    battleConstants: natures,
    random,
  }
  return createBridgeDamageResolver(deps)
}

function recordingResolver(inner: DamageResolver): DamageResolver & { hits: Array<{ hitIndex: number | undefined; damage: number | null }> } {
  const hits: Array<{ hitIndex: number | undefined; damage: number | null }> = []
  return {
    hits,
    resolve(state: BattleState, attackerId: number, targetId: number, action: ChosenAction, context?: DamageResolveContext): DamageResolution {
      const result = inner.resolve(state, attackerId, targetId, action, context)
      hits.push({ hitIndex: context?.hitIndex, damage: result.targetDamage })
      return result
    },
    confusionSelfHit: inner.confusionSelfHit?.bind(inner),
  }
}

function testDeps(damage: DamageResolver): TurnLoopDeps {
  const { isBattlerGrounded: _dropped, ...rest } = NEUTRAL_TURN_ORDER_CONTEXT
  return {
    turnOrder: rest,
    grounding: GROUNDING,
    damage,
    statStageRatios: RATIOS,
    dataContext: DATA_CONTEXT,
    hazardTypes: { typeChart, inverseTypeChart, inverseBattle: false },
    moveBehaviors,
  }
}

function partyMon(speciesId: string | null, hp: number, status1 = 0): SimPartyMon {
  return {
    speciesId,
    hp,
    maxHp: 100,
    level: 50,
    moves: [null, null, null, null],
    pp: [0, 0, 0, 0],
    itemId: null,
    abilities: { ability: null, innates: [null, null, null] },
    rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 },
    nature: 'NATURE_HARDY',
    hiddenPowerType: null,
    speedDown: false,
    gender: 'MALE',
    status1,
    types: ['NORMAL', 'MYSTERY', 'MYSTERY'],
  }
}

const move = (id: string): SimMoveData => requireMove(id)
const slot = (...ids: string[]): SimBattleMon['moves'] => [ids[0] ?? null, ids[1] ?? null, ids[2] ?? null, ids[3] ?? null]
const pps: SimBattleMon['pp'] = [20, 20, 0, 0]
const hasAbility = (ability: string): SimBattleMon['abilities'] => ({ ability, innates: [null, null, null] })
const MINION_CONTROL = hasAbility('ABILITY_MINION_CONTROL')
const WATER: [string, string, string] = ['WATER', 'MYSTERY', 'MYSTERY']

describe('Minion Control secondary effect rolls (battle_script_commands.c:3110-3113)', () => {
  it('rolls the 10% burn chance on bonus hits, so the last bonus hit can burn when hit 0 fails', () => {
    // Flamethrower (EFFECT_BURN_HIT, 10% burn), 3 hits (active + 2 healthy party members).
    // Draws: accuracy (0), hit-0 crit (5), hit-0 roll (0), hit-0 secondary (99 -> fail),
    // gCritRoll (5), hit-1 roll (0), hit-1 secondary (99 -> fail),
    // gCritRoll (5), hit-2 roll (0), hit-2 secondary (5 -> 5 < 10 -> burn!),
    // gCritRoll (5) = 11 draws.
    const party = [partyMon('SPECIES_MUDKIP', 100), partyMon('SPECIES_MUDKIP', 100), partyMon('SPECIES_MUDKIP', 100)]
    const rng = scriptedRng([0, 5, 0, 99, 5, 0, 99, 5, 0, 5, 5])
    const state = battle(
      [{ abilities: MINION_CONTROL, types: WATER, spatk: 100, moves: slot('MOVE_FLAMETHROWER'), pp: pps, hp: 300, maxHp: 300 }, { types: WATER, hp: 500, maxHp: 500 }],
      rng,
      party,
    )
    const damage = recordingResolver(bridgeDamage(rng))
    executeTurn(state, [useMove(1, move('MOVE_FLAMETHROWER')), null], testDeps(damage))
    expect(damage.hits.length).toBe(3)
    expect(rng.calls).toBe(11)
    expect(hasFlag(state.battlers[1]!.mon.status1, STATUS1_BURN)).toBe(true)
  })

  it('draws 3 secondary checks when all 3 hits miss the 10% burn threshold', () => {
    // Same 3-hit Flamethrower scenario with all 3 secondary rolls at 99 -> no burn, 11 draws.
    const party = [partyMon('SPECIES_MUDKIP', 100), partyMon('SPECIES_MUDKIP', 100), partyMon('SPECIES_MUDKIP', 100)]
    const rng = scriptedRng([0, 5, 0, 99, 5, 0, 99, 5, 0, 99, 5])
    const state = battle(
      [{ abilities: MINION_CONTROL, types: WATER, spatk: 100, moves: slot('MOVE_FLAMETHROWER'), pp: pps, hp: 300, maxHp: 300 }, { types: WATER, hp: 500, maxHp: 500 }],
      rng,
      party,
    )
    const damage = recordingResolver(bridgeDamage(rng))
    executeTurn(state, [useMove(1, move('MOVE_FLAMETHROWER')), null], testDeps(damage))
    expect(damage.hits.length).toBe(3)
    expect(rng.calls).toBe(11)
    expect(state.battlers[1]!.mon.status1).toBe(0)
  })

  it('negative: a plain single-hit move without Minion Control draws the secondary roll once', () => {
    // Flamethrower without Minion Control: accuracy (0), crit (5), roll (0), secondary (99) = 4 draws.
    const rng = scriptedRng([0, 5, 0, 99])
    const state = battle(
      [{ types: WATER, spatk: 100, moves: slot('MOVE_FLAMETHROWER'), pp: pps, hp: 300, maxHp: 300 }, { types: WATER, hp: 500, maxHp: 500 }],
      rng,
    )
    const damage = recordingResolver(bridgeDamage(rng))
    executeTurn(state, [useMove(1, move('MOVE_FLAMETHROWER')), null], testDeps(damage))
    expect(damage.hits.length).toBe(1)
    expect(rng.calls).toBe(4)
    expect(state.battlers[1]!.mon.status1).toBe(0)
  })

  it('negative: MOVE_EFFECT_CERTAIN still applies on every Minion Control hit without a secondary RNG draw (c:3107-3109)', () => {
    // Close Combat (EFFECT_CLOSE_COMBAT -> MOVE_EFFECT_DEF_SPDEF_DOWN | AFFECTS_USER | CERTAIN), 3 hits.
    // Draws: accuracy (0), hit-0 crit (5), hit-0 roll (0), gCritRoll (5),
    // hit-1 roll (0), gCritRoll (5), hit-2 roll (0), gCritRoll (5) = 8 draws (no secondary draws).
    const party = [partyMon('SPECIES_MUDKIP', 100), partyMon('SPECIES_MUDKIP', 100), partyMon('SPECIES_MUDKIP', 100)]
    const rng = scriptedRng([0, 5, 0, 5, 0, 5, 0, 5])
    const state = battle(
      [{ abilities: MINION_CONTROL, types: WATER, atk: 100, moves: slot('MOVE_CLOSE_COMBAT'), pp: pps, hp: 300, maxHp: 300 }, { types: WATER, hp: 500, maxHp: 500 }],
      rng,
      party,
    )
    const damage = recordingResolver(bridgeDamage(rng))
    executeTurn(state, [useMove(1, move('MOVE_CLOSE_COMBAT')), null], testDeps(damage))
    expect(damage.hits.length).toBe(3)
    expect(rng.calls).toBe(8)
    expect(state.battlers[0]!.mon.statStages[STAT_DEF]).toBe(DEFAULT_STAT_STAGE - 3)
    expect(state.battlers[0]!.mon.statStages[STAT_SPDEF]).toBe(DEFAULT_STAT_STAGE - 3)
  })
})
