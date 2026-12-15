/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle sw1: WEATHER_STRONG_WINDS weakens super-effective hits on Flying in the
// calculator's type fold (battle_util.c:7881-7884, MulByTypeEffectiveness). ER
// redefines UQ_4_12_PRECISION to 10 (include/global.h:113), so uq(1.0) is 1024.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { computeTypeEffectivenessWithAbilities, type TypeEffectivenessFoldResult } from '../abilities/dispatchCalc'
import { calculateMoveDamage, type DamageCalcScenario, type MoveData } from '../calculate'
import type { BattleConstants, BattlerBattleState, ConditionBattlerContext, FieldBattleState } from '../types'
import type { TypeChart } from '../typeEffectiveness'
import type { MoveBehaviors } from '../basePower'
import type { AbilitySlots } from '../abilities/dispatch'
import { calcStat } from '../stats'
import { uq } from '../fixed'
import { buildFieldBattleState } from './bridge'
import { WEATHER_STRONG_WINDS } from './constants'
import { createBattlerState } from './create'
import { toBattleMon } from './driver/battleFormat'
import { loadSimData } from './driver/loadSimData'
import { buildFightSetup, type PolicyComparisonFight } from './driver/policyComparison'
import { aiDamageDepsFor, createSession, groundingFor } from './driver/session'
import { weatherHasEffect } from './fieldEndTurn'
import { megaEvolveBattler } from './formChange'
import { createRandomSource } from './rng'

const DATA_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'data', 'v2.65beta')
const read = <T,>(name: string) => JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8')) as T
const species = read<Array<Record<string, any>>>('species.json')
const movesData = read<Array<Record<string, any>>>('moves.json')
const typeChart = read<TypeChart>('types.json')
const inverseTypeChart = read<TypeChart>('typesInverse.json')
const moveBehaviors = read<{ behaviors: MoveBehaviors }>('moveBehaviors.json').behaviors
const battleConstants = read<BattleConstants>('natures.json')
const speciesById: Record<string, any> = Object.fromEntries(species.map((s) => [s.id, s]))
const moveById: Record<string, any> = Object.fromEntries(movesData.map((m) => [m.id, m]))

// Verify every fixture id/type/fact at module load (never guess an id or a chart cell).
function requireTypes(id: string, expected: string[]): void {
  const mon = speciesById[id]
  if (!mon) throw new Error(`species.json is missing ${id}`)
  const types = (mon.types as string[]).map((t) => t.replace('TYPE_', ''))
  if (types.join(',') !== expected.join(',')) throw new Error(`${id} is no longer ${expected.join('/')}, got ${types.join('/')}`)
}
requireTypes('SPECIES_RAYQUAZA_MEGA', ['DRAGON', 'FLYING'])
requireTypes('SPECIES_SKARMORY', ['STEEL', 'FLYING'])
requireTypes('SPECIES_GARCHOMP', ['DRAGON', 'GROUND'])
const MOVE_TYPES: Record<string, string> = { MOVE_ROCK_THROW: 'ROCK', MOVE_ICE_SHARD: 'ICE', MOVE_TACKLE: 'NORMAL', MOVE_EARTHQUAKE: 'GROUND' }
for (const [id, type] of Object.entries(MOVE_TYPES)) {
  if (!moveById[id]) throw new Error(`moves.json is missing ${id}`)
  if (moveById[id].type !== `TYPE_${type}`) throw new Error(`${id} is no longer ${type}-type`)
}
const CHART_FACTS: Array<[string, string, number]> = [
  ['ROCK', 'DRAGON', 1],
  ['ROCK', 'FLYING', 2],
  ['ROCK', 'STEEL', 0.5],
  ['ICE', 'DRAGON', 2],
  ['ICE', 'FLYING', 2],
  ['ICE', 'GROUND', 2],
  ['ELECTRIC', 'DRAGON', 0.5],
  ['ELECTRIC', 'FLYING', 2],
  ['NORMAL', 'FLYING', 1],
  ['GROUND', 'FLYING', 0],
]
for (const [atk, def, value] of CHART_FACTS) {
  if (typeChart[atk]?.[def] !== value) throw new Error(`types.json: ${atk} vs ${def} is no longer ${value}`)
}

function slots(ability: string | null, innates: (string | null)[] = [null, null, null]): AbilitySlots {
  return { ability, innates: innates as [string | null, string | null, string | null] }
}

const NO_INPUTS = { isInverseRoomActive: false, isInverseBattleFlagSet: false, attackerHasMiracleEye: false, defenderHasMiracleEye: false }

function fold(moveId: string, moveType: string, defenderTypes: string[], strongWindsActive: boolean): TypeEffectivenessFoldResult {
  return computeTypeEffectivenessWithAbilities(
    slots(null),
    moveType,
    defenderTypes,
    typeChart,
    'attacker',
    'defender',
    moveId,
    false,
    false,
    null,
    false,
    typeChart,
    NO_INPUTS,
    strongWindsActive,
  )
}

describe('computeTypeEffectivenessWithAbilities -- WEATHER_STRONG_WINDS (battle_util.c:7881-7884)', () => {
  it('Rock vs Dragon/Flying: the Flying 2x drops to 1x, so Rayquaza-Mega takes 1x not 2x', () => {
    expect(fold('MOVE_ROCK_THROW', 'ROCK', ['DRAGON', 'FLYING'], true).modifier).toBe(uq(1.0))
    expect(fold('MOVE_ROCK_THROW', 'ROCK', ['DRAGON', 'FLYING'], false).modifier).toBe(uq(2.0))
  })

  it('Ice vs Dragon/Flying: Dragon keeps its 2x, only Flying drops to 1x', () => {
    const winds = fold('MOVE_ICE_SHARD', 'ICE', ['DRAGON', 'FLYING'], true)
    expect(winds.modifier).toBe(uq(2.0))
    expect(winds.perTypeModifiers[0]).toBe(uq(2.0))
    expect(winds.perTypeModifiers[1]).toBe(uq(1.0))
    expect(fold('MOVE_ICE_SHARD', 'ICE', ['DRAGON', 'FLYING'], false).modifier).toBe(uq(4.0))
  })

  it('Electric vs Dragon/Flying: only the Flying component is touched (0.5x, not 1.0x)', () => {
    expect(fold('MOVE_TACKLE', 'ELECTRIC', ['DRAGON', 'FLYING'], true).modifier).toBe(uq(0.5))
    expect(fold('MOVE_TACKLE', 'ELECTRIC', ['DRAGON', 'FLYING'], false).modifier).toBe(uq(1.0))
  })

  it('a non-Flying defender is untouched; Rock vs Steel/Flying keeps Steel 0.5x', () => {
    expect(fold('MOVE_ICE_SHARD', 'ICE', ['DRAGON', 'GROUND'], true).modifier).toBe(uq(4.0))
    expect(fold('MOVE_ICE_SHARD', 'ICE', ['DRAGON', 'GROUND'], false).modifier).toBe(uq(4.0))
    expect(fold('MOVE_ROCK_THROW', 'ROCK', ['STEEL', 'FLYING'], true).modifier).toBe(uq(0.5))
    expect(fold('MOVE_ROCK_THROW', 'ROCK', ['STEEL', 'FLYING'], false).modifier).toBe(uq(1.0))
  })

  it('a Flying component that is not super effective stays put; an immunity stays 0', () => {
    expect(fold('MOVE_TACKLE', 'NORMAL', ['FLYING'], true).modifier).toBe(uq(1.0))
    expect(fold('MOVE_TACKLE', 'NORMAL', ['FLYING'], false).modifier).toBe(uq(1.0))
    expect(fold('MOVE_EARTHQUAKE', 'GROUND', ['FLYING'], true).modifier).toBe(0)
    expect(fold('MOVE_EARTHQUAKE', 'GROUND', ['FLYING'], false).modifier).toBe(0)
  })

  it('omitting the parameter behaves exactly like false (existing call sites)', () => {
    const omitted = computeTypeEffectivenessWithAbilities(
      slots(null),
      'ROCK',
      ['DRAGON', 'FLYING'],
      typeChart,
      'attacker',
      'defender',
      'MOVE_ROCK_THROW',
      false,
      false,
      null,
      false,
      typeChart,
      NO_INPUTS,
    )
    expect(omitted.modifier).toBe(uq(2.0))
  })
})

function bareTypes(types: string[]): string[] {
  return types.map((t) => t.replace('TYPE_', ''))
}

function condition(overrides: Partial<ConditionBattlerContext> = {}): ConditionBattlerContext {
  return {
    speciesId: 'SPECIES_PIKACHU',
    baseSpeciesId: 'SPECIES_PIKACHU',
    heads: 1,
    isMegaEvolved: false,
    itemId: null,
    resolvedHoldEffect: null,
    itemNegated: false,
    status1: new Set(),
    hasComatose: false,
    hasBloodStainEffect: false,
    isInfatuated: false,
    isConfused: false,
    isEnraged: false,
    wasDamagedThisTurnBy: 'none',
    recentlyFainted: false,
    hp: 100,
    maxHp: 100,
    weight: 60,
    speed: 100,
    positiveStatStageCount: 0,
    negativeStatStageCount: 0,
    usedMovePpRemaining: null,
    helpingHand: false,
    ghastlyEcho: false,
    chargedUp: false,
    meFirst: false,
    fear: false,
    safePassage: false,
    itemResolvedHoldEffectStrength: null,
    lastMoveFailed: false,
    ...overrides,
  }
}

function battler(speciesId: string, overrides: Partial<BattlerBattleState> = {}): BattlerBattleState {
  const s = speciesById[speciesId]
  const level = 100
  const nature = 'NATURE_HARDY'
  const rawStats = {
    atk: calcStat(s.baseStats.atk, 31, 0, level, nature, 'atk', battleConstants.natureStatTable),
    def: calcStat(s.baseStats.def, 31, 0, level, nature, 'def', battleConstants.natureStatTable),
    spatk: calcStat(s.baseStats.spatk, 31, 0, level, nature, 'spatk', battleConstants.natureStatTable),
    spdef: calcStat(s.baseStats.spdef, 31, 0, level, nature, 'spdef', battleConstants.natureStatTable),
    spe: calcStat(s.baseStats.spe, 31, 0, level, nature, 'spe', battleConstants.natureStatTable),
  }
  return {
    condition: condition({ speciesId, baseSpeciesId: speciesId, hp: 999, maxHp: 999 }),
    types: bareTypes(s.types),
    isGrounded: true,
    semiInvulnerable: 'NONE',
    abilityOn: false,
    gender: 'MALE',
    boostedStat: null,
    alliesFainted: 0,
    slowStartTimer: 5,
    level,
    nature,
    rawStats,
    statStages: { atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
    extraStatLevel: { atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
    holdEffectStrength: null,
    holdEffectType: null,
    naturalGift: null,
    hiddenPowerType: null,
    isTransformed: false,
    canEvolveStrict: false,
    isInfatuatedWithOpponent: false,
    moveSlotPp: {},
    abilitySlots: { ability: null, innates: [null, null, null] },
    hasMiracleEye: false,
    ...overrides,
  }
}

function fieldState(overrides: Partial<FieldBattleState> = {}): FieldBattleState {
  return {
    gravityActive: false,
    terrain: null,
    weather: 'NONE',
    sides: {
      attacker: { reflect: false, lightScreen: false, auroraVeil: false, luckyChant: false },
      defender: { reflect: false, lightScreen: false, auroraVeil: false, luckyChant: false },
    },
    isDoubleBattle: false,
    isInverseRoomActive: false,
    isInverseBattleFlagSet: false,
    isWonderRoomActive: false,
    ...overrides,
  }
}

function moveData(id: string): MoveData {
  const m = moveById[id]
  return {
    id: m.id,
    power: m.power,
    type: m.type ? m.type.replace('TYPE_', '') : null,
    type2: m.type2 ? m.type2.replace('TYPE_', '') : null,
    split: m.split,
    effectChance: m.effectChance,
    splitFlag: m.splitFlag,
    effect: m.effect,
    customBehavior: m.customBehavior,
    crit: m.crit,
    hitsAir: m.hitsAir,
    flags: m.flags ?? {},
    changeTypeHoldEffect: m.effect === 'EFFECT_CHANGE_TYPE_ON_ITEM' && m.argument?.kind === 'other' ? m.argument.value : null,
    miscEffect: m.effect === 'EFFECT_MISC_HIT' && m.argument?.kind === 'misc' ? m.argument.misc : null,
    multiHitArgument: m.effect === 'EFFECT_DOUBLE_HIT' && m.argument?.kind === 'int' ? m.argument.value : null,
  }
}

function scenario(overrides: Partial<DamageCalcScenario> = {}): DamageCalcScenario {
  return {
    move: moveData('MOVE_TACKLE'),
    attacker: battler('SPECIES_GARCHOMP'),
    defender: battler('SPECIES_SKARMORY'),
    field: fieldState(),
    typeChart,
    inverseTypeChart,
    moveBehaviors,
    battleConstants,
    attackerActsFirst: true,
    sameMoveTurnsInARow: 0,
    hitCount: 3,
    defenderIsSwitching: false,
    magnitudeTier: null,
    attackerRolloutCounter: 0,
    attackerHasDefenseCurl: false,
    attackerWasHitThisTurn: false,
    beatUpBaseAttack: 80,
    beatUpHitCount: 5,
    defenderUsedGlaiveRush: false,
    ...overrides,
  }
}

describe('calculateMoveDamage -- WEATHER_STRONG_WINDS in the type fold', () => {
  const rockThrow = moveData('MOVE_ROCK_THROW')
  const iceShard = moveData('MOVE_ICE_SHARD')

  it('Rock Throw vs Rayquaza-Mega: 1x under strong winds, 2x without; rolls drop too', () => {
    const winds = calculateMoveDamage(scenario({ move: rockThrow, defender: battler('SPECIES_RAYQUAZA_MEGA'), field: fieldState({ weather: 'STRONG_WINDS' }) }))
    const clear = calculateMoveDamage(scenario({ move: rockThrow, defender: battler('SPECIES_RAYQUAZA_MEGA'), field: fieldState({ weather: 'NONE' }) }))
    expect(winds.typeEffectiveness).toBe(uq(1.0))
    expect(clear.typeEffectiveness).toBe(uq(2.0))
    expect(winds.rolls[15]).toBeLessThan(clear.rolls[15])
  })

  it('Ice Shard vs Rayquaza-Mega: only the Flying half is flattened (2x, not 4x)', () => {
    const winds = calculateMoveDamage(scenario({ move: iceShard, defender: battler('SPECIES_RAYQUAZA_MEGA'), field: fieldState({ weather: 'STRONG_WINDS' }) }))
    const clear = calculateMoveDamage(scenario({ move: iceShard, defender: battler('SPECIES_RAYQUAZA_MEGA'), field: fieldState({ weather: 'NONE' }) }))
    expect(winds.typeEffectiveness).toBe(uq(2.0))
    expect(clear.typeEffectiveness).toBe(uq(4.0))
  })

  it('other weather leaves the Rock result at 2x', () => {
    for (const weather of ['RAIN_PERMANENT', 'HAIL'] as const) {
      const result = calculateMoveDamage(scenario({ move: rockThrow, defender: battler('SPECIES_RAYQUAZA_MEGA'), field: fieldState({ weather }) }))
      expect(result.typeEffectiveness).toBe(uq(2.0))
    }
  })

  it('a non-Flying defender is unaffected: Garchomp takes Ice at 4x either way', () => {
    const winds = calculateMoveDamage(scenario({ move: iceShard, defender: battler('SPECIES_GARCHOMP'), field: fieldState({ weather: 'STRONG_WINDS' }) }))
    const clear = calculateMoveDamage(scenario({ move: iceShard, defender: battler('SPECIES_GARCHOMP'), field: fieldState({ weather: 'NONE' }) }))
    expect(winds.typeEffectiveness).toBe(uq(4.0))
    expect(clear.typeEffectiveness).toBe(uq(4.0))
  })

  it('strong winds does not weaken super-effective hits on Flying when weatherHasEffect is false', () => {
    const suppressed = calculateMoveDamage(
      scenario({
        move: rockThrow,
        defender: battler('SPECIES_RAYQUAZA_MEGA'),
        field: fieldState({ weather: 'STRONG_WINDS', weatherHasEffect: false }),
      }),
    )
    const clear = calculateMoveDamage(
      scenario({
        move: rockThrow,
        defender: battler('SPECIES_RAYQUAZA_MEGA'),
        field: fieldState({ weather: 'NONE' }),
      }),
    )
    expect(suppressed.typeEffectiveness).toBe(clear.typeEffectiveness)
    expect(suppressed.typeEffectiveness).toBe(uq(2.0))
  })

  it("Mega Rayquaza's own strong winds still has effect after it Mega Evolves out of Air Lock", () => {
    const simData = loadSimData()
    const drakeFight: PolicyComparisonFight = {
      trainer: 'TRAINER_DRAKE',
      kind: 'attack',
      lead: 0,
      team: [
        {
          species: 'SPECIES_GARCHOMP',
          ability: 'ABILITY_ROUGH_SKIN',
          item: 'ITEM_CHOICE_BAND',
          nature: 'NATURE_ADAMANT',
          evs: { atk: 252, spe: 252, hp: 4 },
          moves: ['MOVE_ROCK_THROW', 'MOVE_ICE_SHARD', 'MOVE_TACKLE', 'MOVE_EARTHQUAKE'],
          role: 'attacker',
        },
      ],
    }
    const setup = buildFightSetup(simData, drakeFight)
    const s = createSession({
      data: simData,
      playerParty: setup.party,
      opponentTrainer: setup.trainer,
      tier: setup.tier,
      rng: createRandomSource(1),
      leadIndex: 0,
      format: setup.fightSpec.format,
      inverseBattle: setup.fightSpec.inverseBattle,
      battleEvents: setup.fightSpec.battleEvents,
      startFieldEffects: setup.fightSpec.startFieldEffects,
    })
    s.state.battlers[1] = createBattlerState(1, toBattleMon(s.state.sides[1].party[5]!), 5)
    expect(s.state.battlers[1]!.mon.speciesId).toBe('SPECIES_RAYQUAZA')
    const megaDeps = {
      dataContext: simData.dataContext,
      grounding: groundingFor(simData, s.state),
      hazardTypes: { typeChart: simData.typeChart, inverseTypeChart: simData.inverseTypeChart, inverseBattle: false },
      statStageRatios: simData.statStageRatios,
    }
    megaEvolveBattler(s.state, 1, megaDeps, [])
    expect(s.state.battlers[1]!.mon.speciesId).toBe('SPECIES_RAYQUAZA_MEGA')

    if ((s.state.field.weather & WEATHER_STRONG_WINDS) === 0) {
      s.state.field.weather = WEATHER_STRONG_WINDS
    }

    const grounding = groundingFor(simData, s.state)
    expect(weatherHasEffect(s.state, grounding)).toBe(true)

    const bridgeDeps = aiDamageDepsFor(simData, s.state, s.inverseBattle)
    const built = buildFieldBattleState(s.state, { attackerId: 0, defenderId: 1 }, bridgeDeps)
    expect(built.field.weather).toBe('STRONG_WINDS')
    expect(built.field.weatherHasEffect).toBe(true)
  })
})
