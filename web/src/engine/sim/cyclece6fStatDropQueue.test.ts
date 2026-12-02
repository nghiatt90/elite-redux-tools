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
import { STATUS1_PARALYSIS, STATUS2_CURSED, STAT_ATK, STAT_DEF, STAT_SPDEF, DEFAULT_STAT_STAGE } from './constants'
import { dispatchMoveEndAttackerAbilities, dispatchMoveEndDefenderAbilities } from './moveEnd'
import { getOncePerTurnAbilityCounter } from './switchInAbility'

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

const stage = (state: BattleState, id: number, stat: number): number =>
  state.battlers[id]!.mon.statStages[stat] ?? DEFAULT_STAT_STAGE

describe('Cycle ce6f - move-end stat changes share the single moveEffect slot', () => {
  // In C only gBattleScripting.moveEffect is written (AbilityStatusEffect / Safe, abilities.cc:263-284);
  // ABILITYEFFECT_MOVE_END's loop finishes first (battle_util.c:4485-4495) and SetMoveEffect runs after
  // it (data/battle_scripts_1.s:10588-10598), so the last firing slot's writer -- status or stat change --
  // decides. Slots run innates[2] -> innates[1] -> innates[0] -> ability (getBattlerAbilitySlotsReverse).

  // ---- Defender side: Petal Shield (abilities.cc:12438-12446), AbilityStatusEffectSafe ----

  it('1. Petal Shield then Static: Static (last) paralyses and the queued Def drop is overwritten', () => {
    // RNG order: accuracy (0 < 100), Static contact roll (% 100 < 30 -> 0). Petal Shield draws none.
    const rng = scriptedRng([0, 0])
    const state = battle(
      [
        { spe: 200, moves: slot('MOVE_TACKLE'), pp: pps },
        { spe: 10, abilities: { ability: null, innates: ['ABILITY_STATIC', 'ABILITY_PETAL_SHIELD', null] } },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(2)
    expect(state.battlers[0]!.mon.status1).toBe(STATUS1_PARALYSIS)
    expect(stage(state, 1, STAT_DEF)).toBe(DEFAULT_STAT_STAGE)
    // executeTurn's end-of-turn TurnValuesCleanUp zeroes gRoundStructs (battle_main.c:3492), so the
    // hook-time write (abilities.cc:12443) is observed through the dispatcher directly.
    const probe = battle(
      [
        { spe: 200, moves: slot('MOVE_TACKLE'), pp: pps },
        { spe: 10, abilities: { ability: null, innates: ['ABILITY_STATIC', 'ABILITY_PETAL_SHIELD', null] } },
      ],
      scriptedRng([0]),
    )
    dispatchMoveEndDefenderAbilities({
      state: probe,
      attackerId: 0,
      targetId: 1,
      moveId: 'MOVE_TACKLE',
      moveData: move('MOVE_TACKLE'),
      targetDamage: 20,
      hpDealt: 20,
      deps: testDeps(fixedDamage(20)),
      unmodelled: [],
      fainted: [],
    })
    expect(probe.battlers[1]!.round.disableEjectPack).toBe(true)
  })

  it('2. Reverse order: Petal Shield (last) still drops the holder Def and no paralysis lands', () => {
    // RNG order: accuracy (0), Static contact roll (0) -- Static still draws even though it is overwritten.
    const rng = scriptedRng([0, 0])
    const state = battle(
      [
        { spe: 200, moves: slot('MOVE_TACKLE'), pp: pps },
        { spe: 10, abilities: { ability: null, innates: ['ABILITY_PETAL_SHIELD', 'ABILITY_STATIC', null] } },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(2)
    expect(stage(state, 1, STAT_DEF)).toBe(DEFAULT_STAT_STAGE - 1)
    expect(state.battlers[0]!.mon.status1).toBe(0)
  })

  it('3. Static roll fails with Static last: the earlier Petal Shield drop still lands', () => {
    // RNG order: accuracy (0), Static contact roll (% 100 < 30 -> 30 fails).
    const rng = scriptedRng([0, 30])
    const state = battle(
      [
        { spe: 200, moves: slot('MOVE_TACKLE'), pp: pps },
        { spe: 10, abilities: { ability: null, innates: ['ABILITY_STATIC', 'ABILITY_PETAL_SHIELD', null] } },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(2)
    expect(stage(state, 1, STAT_DEF)).toBe(DEFAULT_STAT_STAGE - 1)
    expect(state.battlers[0]!.mon.status1).toBe(0)
  })

  it('4. Sheer Force on the Petal Shield holder blocks the queued drop at flush', () => {
    // Bite is contact + sheerForceBoost. RNG order: accuracy (0), Bite effectChance (0).
    // The Safe script makes the holder gBattlerAttacker, so SetMoveEffect's TestSheerForceFlag
    // (battle_script_commands.c:2361) asks about the holder and resets the queued effect.
    const rng = scriptedRng([0, 0])
    const state = battle(
      [
        { spe: 200, moves: slot('MOVE_BITE'), pp: pps },
        { spe: 10, abilities: { ability: 'ABILITY_SHEER_FORCE', innates: ['ABILITY_PETAL_SHIELD', null, null] } },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_BITE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(2)
    expect(stage(state, 1, STAT_DEF)).toBe(DEFAULT_STAT_STAGE)
    // The flag is a hook-time write; read it through the dispatcher before TurnValuesCleanUp clears it.
    const probe = battle(
      [
        { spe: 200, moves: slot('MOVE_BITE'), pp: pps },
        { spe: 10, abilities: { ability: 'ABILITY_SHEER_FORCE', innates: ['ABILITY_PETAL_SHIELD', null, null] } },
      ],
      scriptedRng([0]),
    )
    dispatchMoveEndDefenderAbilities({
      state: probe,
      attackerId: 0,
      targetId: 1,
      moveId: 'MOVE_BITE',
      moveData: move('MOVE_BITE'),
      targetDamage: 20,
      hpDealt: 20,
      deps: testDeps(fixedDamage(20)),
      unmodelled: [],
      fainted: [],
    })
    expect(stage(probe, 1, STAT_DEF)).toBe(DEFAULT_STAT_STAGE)
    expect(probe.battlers[1]!.round.disableEjectPack).toBe(true)
  })

  // ---- Defender side: Drakelp Head (abilities.cc:12058-12067), AbilityStatusEffectSafe ----

  it('5. Drakelp Head then Static: paralysis overwrites the Atk drop and the counter stays spent', () => {
    // RNG order: accuracy (0), Static contact roll (0). Drakelp Head draws none.
    const rng = scriptedRng([0, 0])
    const state = battle(
      [
        { spe: 200, moves: slot('MOVE_TACKLE'), pp: pps },
        { spe: 10, abilities: { ability: null, innates: ['ABILITY_STATIC', 'ABILITY_DRAKELP_HEAD', null] } },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(2)
    expect(state.battlers[0]!.mon.status1).toBe(STATUS1_PARALYSIS)
    expect(stage(state, 0, STAT_ATK)).toBe(DEFAULT_STAT_STAGE)

    // Second hit: Drakelp Head's single-use counter was written at hook time (:12060-12062), so it queues
    // nothing now. The attacker is already paralysed, so Static's CanBeParalyzed fails and draws no roll.
    const second = dispatchMoveEndDefenderAbilities({
      state,
      attackerId: 0,
      targetId: 1,
      moveId: 'MOVE_TACKLE',
      moveData: move('MOVE_TACKLE'),
      targetDamage: 10,
      hpDealt: 10,
      deps: testDeps(fixedDamage(10)),
      unmodelled: [],
      fainted: [],
    })
    expect(second.statChanges).toEqual([])
    expect(rng.calls).toBe(2)
    expect(stage(state, 0, STAT_ATK)).toBe(DEFAULT_STAT_STAGE)
  })

  it('5b. Reverse order: Drakelp Head last drops the attacker Attack and no paralysis lands', () => {
    // RNG order: accuracy (0), Static contact roll (0) -- drawn before Drakelp Head's last write.
    const rng = scriptedRng([0, 0])
    const state = battle(
      [
        { spe: 200, moves: slot('MOVE_TACKLE'), pp: pps },
        { spe: 10, abilities: { ability: null, innates: ['ABILITY_DRAKELP_HEAD', 'ABILITY_STATIC', null] } },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(2)
    expect(stage(state, 0, STAT_ATK)).toBe(DEFAULT_STAT_STAGE - 1)
    expect(state.battlers[0]!.mon.status1).toBe(0)
  })

  // ---- Attacker side: Whiplash (abilities.cc:8942-8952), AbilityStatusEffect ----

  it('6. Whiplash then Dead Power: the curse wins, the Def drop is overwritten, the once-per-turn bit stays set', () => {
    // Slots high-to-low: innates[1] (WHIPLASH) -> ability (DEAD_POWER).
    // RNG order: accuracy (0), Dead Power contact roll (% 100 < 20 -> 0). Whiplash draws none.
    const rng = scriptedRng([0, 0])
    const state = battle(
      [
        {
          spe: 200,
          moves: slot('MOVE_TACKLE'),
          pp: pps,
          abilities: { ability: 'ABILITY_DEAD_POWER', innates: [null, 'ABILITY_WHIPLASH', null] },
        },
        { spe: 10 },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(2)
    expect(state.battlers[1]!.mon.status2 & STATUS2_CURSED).toBe(STATUS2_CURSED)
    expect(stage(state, 1, STAT_DEF)).toBe(DEFAULT_STAT_STAGE)
    // SetOncePerTurnAbilityCounter runs at hook time, before the queued effect is overwritten. The turn
    // struct is zeroed by TurnStructsClear (battle_main.c:4511) at end of turn, so read it through the
    // dispatcher directly.
    const probe = battle(
      [
        {
          spe: 200,
          moves: slot('MOVE_TACKLE'),
          pp: pps,
          abilities: { ability: 'ABILITY_DEAD_POWER', innates: [null, 'ABILITY_WHIPLASH', null] },
        },
        { spe: 10 },
      ],
      scriptedRng([0]),
    )
    const probeRes = dispatchMoveEndAttackerAbilities({
      state: probe,
      attackerId: 0,
      targetId: 1,
      moveId: 'MOVE_TACKLE',
      moveData: move('MOVE_TACKLE'),
      targetDamage: 20,
      hpDealt: 20,
      deps: testDeps(fixedDamage(20)),
      unmodelled: [],
      fainted: [],
    })
    expect(probeRes.statChanges).toEqual([]) // Dead Power's curse overwrote the drop
    expect(probe.battlers[1]!.mon.status2 & STATUS2_CURSED).toBe(STATUS2_CURSED)
    expect(getOncePerTurnAbilityCounter(probe, 0, 'ABILITY_WHIPLASH', DATA_CONTEXT) & (1 << 1)).toBe(1 << 1)
  })

  it('6b. Reverse order: Whiplash last drops Def and no curse lands', () => {
    // Slots high-to-low: innates[1] (DEAD_POWER) -> ability (WHIPLASH).
    // RNG order: accuracy (0), Dead Power contact roll (0).
    const rng = scriptedRng([0, 0])
    const state = battle(
      [
        {
          spe: 200,
          moves: slot('MOVE_TACKLE'),
          pp: pps,
          abilities: { ability: 'ABILITY_WHIPLASH', innates: [null, 'ABILITY_DEAD_POWER', null] },
        },
        { spe: 10 },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(2)
    expect(stage(state, 1, STAT_DEF)).toBe(DEFAULT_STAT_STAGE - 1)
    expect(state.battlers[1]!.mon.status2 & STATUS2_CURSED).toBe(0)
  })

  // ---- Attacker side: the remaining AbilityStatusEffect drops vs Static (last) ----

  it('7a. Crushing Jaw drop is overwritten by a later Static', () => {
    // Psychic Fangs: biteBased, contact, no secondary roll. Slots: innates[1] (CRUSHING_JAW) -> ability (STATIC).
    // RNG order: accuracy (0), Crushing Jaw (% 2 !== 0 -> 1), Static contact roll (0).
    const rng = scriptedRng([0, 1, 0])
    const state = battle(
      [
        {
          spe: 200,
          moves: slot('MOVE_PSYCHIC_FANGS'),
          pp: pps,
          abilities: { ability: 'ABILITY_STATIC', innates: [null, 'ABILITY_CRUSHING_JAW', null] },
        },
        { spe: 10 },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_PSYCHIC_FANGS')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(3)
    expect(stage(state, 1, STAT_DEF)).toBe(DEFAULT_STAT_STAGE)
    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_PARALYSIS)
  })

  it('7b. Chainsaw drop is overwritten by a later Static', () => {
    // Behemoth Blade: Keen Edge, contact, no secondary. Slots: innates[1] (CHAINSAW) -> ability (STATIC).
    // RNG order: accuracy (0), Static contact roll (0).
    const rng = scriptedRng([0, 0])
    const state = battle(
      [
        {
          spe: 200,
          moves: slot('MOVE_BEHEMOTH_BLADE'),
          pp: pps,
          abilities: { ability: 'ABILITY_STATIC', innates: [null, 'ABILITY_CHAINSAW', null] },
        },
        { spe: 10 },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_BEHEMOTH_BLADE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(2)
    expect(stage(state, 1, STAT_DEF)).toBe(DEFAULT_STAT_STAGE)
    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_PARALYSIS)
  })

  it('7c. Denting Blows drop is overwritten by a later Static', () => {
    // Ice Hammer: hammerBased, contact, no secondary. Slots: innates[1] (DENTING_BLOWS) -> ability (STATIC).
    // RNG order: accuracy (0), Static contact roll (0).
    const rng = scriptedRng([0, 0])
    const state = battle(
      [
        {
          spe: 200,
          moves: slot('MOVE_ICE_HAMMER'),
          pp: pps,
          abilities: { ability: 'ABILITY_STATIC', innates: [null, 'ABILITY_DENTING_BLOWS', null] },
        },
        { spe: 10 },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_ICE_HAMMER')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(2)
    expect(stage(state, 1, STAT_DEF)).toBe(DEFAULT_STAT_STAGE)
    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_PARALYSIS)
  })

  it('7d. Sinister Claws drop is overwritten by a later Static', () => {
    // Behemoth Blade: Keen Edge, contact, no secondary. Slots: innates[1] (SINISTER_CLAWS) -> ability (STATIC).
    // RNG order: accuracy (0), Static contact roll (0).
    const rng = scriptedRng([0, 0])
    const state = battle(
      [
        {
          spe: 200,
          moves: slot('MOVE_BEHEMOTH_BLADE'),
          pp: pps,
          abilities: { ability: 'ABILITY_STATIC', innates: [null, 'ABILITY_SINISTER_CLAWS', null] },
        },
        { spe: 10 },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_BEHEMOTH_BLADE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(2)
    expect(stage(state, 1, STAT_SPDEF)).toBe(DEFAULT_STAT_STAGE)
    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_PARALYSIS)
  })

  // ---- Attacker side: Daredevil raise (abilities.cc:12382-12388), AFFECTS_USER ----

  it('8. Daredevil raise is overwritten by a later Static: Attack unchanged, target paralysed', () => {
    // Double-Edge is reckless + contact, no secondary effect roll.
    // Slots: innates[1] (DAREDEVIL) -> ability (STATIC). RNG order: accuracy (0), Static contact roll (0).
    const rng = scriptedRng([0, 0])
    const state = battle(
      [
        {
          spe: 200,
          moves: slot('MOVE_DOUBLE_EDGE'),
          pp: pps,
          abilities: { ability: 'ABILITY_STATIC', innates: [null, 'ABILITY_DAREDEVIL', null] },
        },
        { spe: 10, hp: 200, maxHp: 200 },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_DOUBLE_EDGE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(2)
    expect(stage(state, 0, STAT_ATK)).toBe(DEFAULT_STAT_STAGE)
    expect(state.battlers[1]!.mon.status1).toBe(STATUS1_PARALYSIS)
  })

  it('8b. Daredevil alone still raises Attack through the post-loop flush', () => {
    // RNG order: accuracy (0) only.
    const rng = scriptedRng([0])
    const state = battle(
      [
        {
          spe: 200,
          moves: slot('MOVE_DOUBLE_EDGE'),
          pp: pps,
          abilities: { ability: 'ABILITY_DAREDEVIL', innates: [null, null, null] },
        },
        { spe: 10, hp: 200, maxHp: 200 },
      ],
      rng,
    )

    executeTurn(state, [useMove(1, move('MOVE_DOUBLE_EDGE')), null], testDeps(fixedDamage(20)))

    expect(rng.calls).toBe(1)
    expect(stage(state, 0, STAT_ATK)).toBe(DEFAULT_STAT_STAGE + 1)
  })

  // ---- Lost-push guard: a lone drop hook must still surface in the turn's reported stat changes ----

  it('9. A lone attacker drop reaches the turn stat changes (Whiplash)', () => {
    const rng = scriptedRng([0])
    const state = battle(
      [
        { spe: 200, moves: slot('MOVE_TACKLE'), pp: pps, abilities: { ability: 'ABILITY_WHIPLASH', innates: [null, null, null] } },
        { spe: 10 },
      ],
      rng,
    )

    const out = executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))

    const act = out.actions.find((a) => a.battlerId === 0)!
    expect(act.statChanges).toContainEqual({ battlerId: 1, stat: STAT_DEF, change: -1 })
    expect(stage(state, 1, STAT_DEF)).toBe(DEFAULT_STAT_STAGE - 1)
    expect(rng.calls).toBe(1)
  })

  it('9b. A lone defender drop reaches the turn stat changes (Petal Shield)', () => {
    const rng = scriptedRng([0])
    const state = battle(
      [
        { spe: 200, moves: slot('MOVE_TACKLE'), pp: pps },
        { spe: 10, abilities: { ability: null, innates: ['ABILITY_PETAL_SHIELD', null, null] } },
      ],
      rng,
    )

    const out = executeTurn(state, [useMove(1, move('MOVE_TACKLE')), null], testDeps(fixedDamage(20)))

    const act = out.actions.find((a) => a.battlerId === 0)!
    expect(act.statChanges).toContainEqual({ battlerId: 1, stat: STAT_DEF, change: -1 })
    expect(stage(state, 1, STAT_DEF)).toBe(DEFAULT_STAT_STAGE - 1)
    expect(rng.calls).toBe(1)
  })
})
