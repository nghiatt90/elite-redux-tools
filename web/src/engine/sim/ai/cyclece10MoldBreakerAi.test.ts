/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createBattleState, createBattlerState } from '../create'
import { createRandomSource } from '../rng'
import { NEUTRAL_TURN_ORDER_CONTEXT } from '../turnOrder'
import type { BattleState, SimBattleMon } from '../state'
import type { GroundingContext } from '../grounding'
import { buildBattlerBattleState, buildFieldBattleState, type BridgeDeps } from '../bridge'
import type { SimDataContext, SimItemData, SimSpeciesData } from '../dataContext'
import { calculateMoveDamage, type DamageCalcScenario, type MoveData } from '../../calculate'
import { idiv } from '../../fixed'
import { aiCalcDamage, type AiDamageDeps } from './aiCalcDamage'
import type { TrainerAiRow } from './aiFlags'
import { chooseAiAction, type ChooseAiActionDeps } from './chooseAiAction'

const DATA_DIR = join(import.meta.dirname, '..', '..', '..', '..', '..', 'data', 'v2.65beta')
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

for (const id of ['MOVE_MOONGEIST_BEAM', 'MOVE_PRISMATIC_LASER']) {
  if (!moveById.has(id)) throw new Error(`moves.json is missing ${id}`)
}
if (!moveById.get('MOVE_MOONGEIST_BEAM')!.flags?.ignoresAbility) {
  throw new Error('MOVE_MOONGEIST_BEAM no longer has FLAG_TARGET_ABILITY_IGNORED (ignoresAbility)')
}
if (moveById.get('MOVE_PRISMATIC_LASER')!.flags?.ignoresAbility) {
  throw new Error('MOVE_PRISMATIC_LASER unexpectedly has ignoresAbility')
}
for (const id of ['SPECIES_NECROZMA_DAWN_WINGS', 'SPECIES_KAIOSEA']) {
  if (!speciesById.has(id)) throw new Error(`species.json is missing ${id}`)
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
const aiDeps: AiDamageDeps = { ...bridge, moveData: (id) => (moveById.has(id) ? toMoveData(id) : undefined), typeChart: chart, inverseTypeChart: inverseChart, moveBehaviors, battleConstants: natures, holdEffectIds }
const ORDINARY_TRAINER: TrainerAiRow = { risky: false, preferStall: false, preferStatus: false, noSwitching: false, forcedDouble: false }
const chooseDeps: ChooseAiActionDeps = { ...aiDeps, trainer: ORDINARY_TRAINER }

function necrozma(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return {
    speciesId: 'SPECIES_NECROZMA_DAWN_WINGS',
    rawStats: { atk: 120, def: 120, spatk: 200, spdef: 120, spe: 100 },
    moves: ['MOVE_MOONGEIST_BEAM', 'MOVE_PRISMATIC_LASER', null, null],
    pp: [10, 10, 0, 0],
    hp: 300,
    maxHp: 300,
    itemId: null,
    statStages: [],
    types: ['PSYCHIC', 'GHOST', 'MYSTERY'],
    level: 50,
    nature: 'NATURE_HARDY',
    hiddenPowerType: null,
    speedDown: false,
    abilities: { ability: null, innates: [null, null, null] },
    gender: 'GENDERLESS',
    status1: 0,
    status2: 0,
    ...overrides,
  }
}

function kaiosea(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return {
    speciesId: 'SPECIES_KAIOSEA',
    rawStats: { atk: 100, def: 120, spatk: 120, spdef: 120, spe: 90 },
    moves: ['MOVE_TACKLE', null, null, null],
    pp: [35, 0, 0, 0],
    hp: 400,
    maxHp: 400,
    itemId: null,
    statStages: [],
    types: ['WATER', 'FLYING', 'MYSTERY'],
    level: 50,
    nature: 'NATURE_HARDY',
    hiddenPowerType: null,
    speedDown: false,
    abilities: { ability: 'ABILITY_MULTISCALE', innates: [null, null, null] },
    gender: 'MALE',
    status1: 0,
    status2: 0,
    ...overrides,
  }
}

function buildState(player: SimBattleMon, foe: SimBattleMon): BattleState {
  return createBattleState({
    battlers: [createBattlerState(0, player, 0), createBattlerState(1, foe, 0)],
    rng: createRandomSource(1),
  })
}

function buildScenario(s: BattleState, moveId: string, attackerId: number, defenderId: number, aiMoldBreakerClear?: boolean): DamageCalcScenario {
  const roles = { attackerId, defenderId }
  const attacker = buildBattlerBattleState(s, attackerId, roles, bridge)
  const defender = buildBattlerBattleState(s, defenderId, roles, bridge)
  const field = buildFieldBattleState(s, roles, bridge)
  return {
    move: toMoveData(moveId),
    attacker: attacker.battler,
    defender: defender.battler,
    field: field.field,
    typeChart: chart,
    inverseTypeChart: inverseChart,
    moveBehaviors,
    battleConstants: natures,
    attackerActsFirst: true,
    sameMoveTurnsInARow: 0,
    hitCount: 0,
    defenderIsSwitching: false,
    magnitudeTier: null,
    attackerRolloutCounter: 0,
    attackerHasDefenseCurl: false,
    attackerWasHitThisTurn: false,
    beatUpBaseAttack: attacker.battler.rawStats.atk,
    beatUpHitCount: 1,
    defenderUsedGlaiveRush: false,
    ...(aiMoldBreakerClear !== undefined ? { aiMoldBreakerClear } : {}),
  }
}

function blendMaxRoll(result: ReturnType<typeof calculateMoveDamage>): number {
  const normalDmg = result.rolls[15]
  const critDmg = result.critRolls ? result.critRolls[15] : normalDmg
  const chance = result.critChanceDenominator
  return chance === null ? normalDmg : idiv(critDmg + normalDmg * (chance - 1), chance)
}

describe('cyclece10: AI damage estimate runs with HITMARKER_MOLD_BREAKER clear (battle_ai_main.c:260)', () => {
  it('1. aiCalcDamage does not bypass Multiscale with Moongeist Beam (FLAG_TARGET_ABILITY_IGNORED)', () => {
    const withMultiscale = buildState(kaiosea(), necrozma())
    const withoutMultiscale = buildState(kaiosea({ abilities: { ability: null, innates: [null, null, null] } }), necrozma())

    const aiMoongeistWithMs = aiCalcDamage(withMultiscale, 'MOVE_MOONGEIST_BEAM', 1, 0, aiDeps).dmg
    const aiMoongeistNoMs = aiCalcDamage(withoutMultiscale, 'MOVE_MOONGEIST_BEAM', 1, 0, aiDeps).dmg
    const aiPrismaticWithMs = aiCalcDamage(withMultiscale, 'MOVE_PRISMATIC_LASER', 1, 0, aiDeps).dmg

    // Derivation: with HITMARKER_MOLD_BREAKER clear (battle_ai_main.c:260 -> battle_ai_util.c:667-668),
    // IsSuppressed (battle_util.c:9254-9256) does not suppress Multiscale, so CalcFinalDmg applies
    // Multiscale's x0.5 (UQ_4_12(0.5)) to both normal and crit max rolls, matching calculateMoveDamage
    // with aiMoldBreakerClear: true and halving the non-Multiscale estimate (~136 -> 69).
    const msClearedResult = calculateMoveDamage(buildScenario(withMultiscale, 'MOVE_MOONGEIST_BEAM', 1, 0, true))
    expect(aiMoongeistWithMs).toBe(blendMaxRoll(msClearedResult))
    expect(aiMoongeistWithMs).toBeLessThan(aiMoongeistNoMs)
    expect(Math.abs(aiMoongeistWithMs - Math.floor(aiMoongeistNoMs / 2))).toBeLessThanOrEqual(1)
    // With Multiscale active for both, Prismatic Laser (140 BP) > Moongeist Beam (120 BP).
    expect(aiPrismaticWithMs).toBeGreaterThan(aiMoongeistWithMs)
  })

  it('2. chooseAiAction picks Prismatic Laser over Moongeist Beam when Prismatic Laser KOs through Multiscale and Moongeist Beam does not', () => {
    const withMultiscale = buildState(kaiosea(), necrozma())
    const aiMoongeist = aiCalcDamage(withMultiscale, 'MOVE_MOONGEIST_BEAM', 1, 0, aiDeps).dmg
    const aiPrismatic = aiCalcDamage(withMultiscale, 'MOVE_PRISMATIC_LASER', 1, 0, aiDeps).dmg
    expect(aiPrismatic).toBeGreaterThan(aiMoongeist)

    // Set defender HP to full (so Multiscale is active) at a value strictly between
    // Moongeist Beam's halved estimate and Prismatic Laser's halved estimate.
    const midHp = Math.floor((aiMoongeist + aiPrismatic) / 2)
    const koState = buildState(kaiosea({ hp: midHp, maxHp: midHp }), necrozma())
    const decision = chooseAiAction(koState, 1, chooseDeps)
    expect(decision.action.action).toBe('USE_MOVE')
    if (decision.action.action === 'USE_MOVE') {
      expect(decision.action.chosenMove?.id).toBe('MOVE_PRISMATIC_LASER')
    }
  })

  it('3. negative: ability-based Mold Breaker (ABILITY_MOLD_BREAKER) also does not bypass Multiscale in aiCalcDamage', () => {
    const attackerWithMoldBreaker = necrozma({
      moves: ['MOVE_PRISMATIC_LASER', null, null, null],
      pp: [10, 0, 0, 0],
      abilities: { ability: 'ABILITY_MOLD_BREAKER', innates: [null, null, null] },
    })
    const withMultiscale = buildState(kaiosea(), attackerWithMoldBreaker)
    const withoutMultiscale = buildState(kaiosea({ abilities: { ability: null, innates: [null, null, null] } }), attackerWithMoldBreaker)

    const aiWithMs = aiCalcDamage(withMultiscale, 'MOVE_PRISMATIC_LASER', 1, 0, aiDeps).dmg
    const aiNoMs = aiCalcDamage(withoutMultiscale, 'MOVE_PRISMATIC_LASER', 1, 0, aiDeps).dmg

    expect(aiWithMs).toBeLessThan(aiNoMs)
    // Real path with aiMoldBreakerClear: false DOES bypass Multiscale for ABILITY_MOLD_BREAKER.
    const realBlend = blendMaxRoll(calculateMoveDamage(buildScenario(withMultiscale, 'MOVE_PRISMATIC_LASER', 1, 0)))
    expect(realBlend).toBe(aiNoMs)
  })

  it('4. negative / real-path guard: calculateMoveDamage without aiMoldBreakerClear still bypasses Multiscale for Moongeist Beam', () => {
    const withMultiscale = buildState(kaiosea(), necrozma())
    const withoutMultiscale = buildState(kaiosea({ abilities: { ability: null, innates: [null, null, null] } }), necrozma())

    const realWithMs = calculateMoveDamage(buildScenario(withMultiscale, 'MOVE_MOONGEIST_BEAM', 1, 0))
    const realNoMs = calculateMoveDamage(buildScenario(withoutMultiscale, 'MOVE_MOONGEIST_BEAM', 1, 0))
    const aiWithMs = aiCalcDamage(withMultiscale, 'MOVE_MOONGEIST_BEAM', 1, 0, aiDeps).dmg

    expect(realWithMs.rolls).toEqual(realNoMs.rolls)
    expect(blendMaxRoll(realWithMs)).toBeGreaterThan(aiWithMs)
  })

  it('5. negative: defender with no breakable ability gives identical damage with and without aiMoldBreakerClear', () => {
    const noAbilityDefender = kaiosea({ abilities: { ability: null, innates: [null, null, null] } })
    const s = buildState(noAbilityDefender, necrozma())

    const withClear = calculateMoveDamage(buildScenario(s, 'MOVE_MOONGEIST_BEAM', 1, 0, true))
    const withoutClear = calculateMoveDamage(buildScenario(s, 'MOVE_MOONGEIST_BEAM', 1, 0, false))

    expect(withClear.rolls).toEqual(withoutClear.rolls)
    expect(withClear.critRolls).toEqual(withoutClear.critRolls)
    expect(withClear.critChanceDenominator).toBe(withoutClear.critChanceDenominator)
  })
})
