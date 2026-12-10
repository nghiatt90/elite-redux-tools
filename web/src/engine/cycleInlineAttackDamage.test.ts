/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle tfd: the damage calculator must apply an inline `customBehavior`'s
// `attack.damage` block. moves.json leaves `effect: null` on these moves, so the
// old `applyMoveBehaviorDamage(move.power, move.effect, ...)` returned before it
// ever looked at `attack.damage`. The C passes the generated effect for EVERY
// damaging move (battle_util.c:6888), and that effect is EFFECT_<MOVE> even for an
// inline behavior: BattleMovesGenerator.kt:44 assigns
// `CUSTOM_BEHAVIORS[move.customBehavior]`, and GeneratorUtils.kt:78-88 merges those
// custom entries into MOVE_BEHAVIORS. So UpdateBaseDamage reaches the same arm.
//
// Three inline `attack.damage` blocks exist in the snapshot, each verified against
// er-config's MoveList.textproto:
//   - MOVE_TERROR_CHARGE : STATUS1_BLEED on the target -> x2.0  (:16250-16289)
//   - MOVE_TERROR_LOCKS  : STATUS1_BLEED on the target -> x1.5  (:16291-16325)
//   - MOVE_OMINOUS_WIND  : WEATHER_FOG_ANY on the attacker -> x2.0 (:7758-7795)
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { calculateMoveDamage, type DamageCalcScenario, type MoveData } from './calculate'
import type { AbilitySlots } from './abilities/dispatch'
import type { MoveBehaviors } from './basePower'
import { idiv, uq } from './fixed'
import { calcHp, calcStat } from './stats'
import type { BattleConstants, BattlerBattleState, ConditionBattlerContext, FieldBattleState } from './types'
import type { TypeChart } from './typeEffectiveness'
import { createBattleState, createBattlerState } from './sim/create'
import { createRandomSource } from './sim/rng'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './sim/turnOrder'
import type { BattleState, SimBattleMon } from './sim/state'
import type { GroundingContext } from './sim/grounding'
import { buildBattlerBattleState, buildFieldBattleState, type BridgeDeps } from './sim/bridge'
import type { SimDataContext, SimItemData, SimSpeciesData } from './sim/dataContext'
import { STATUS1_BLEED } from './sim/constants'
import { aiCalcDamage, type AiDamageDeps } from './sim/ai/aiCalcDamage'

const DATA_DIR = new URL('../../../data/v2.65beta/', import.meta.url)
const readJson = <T,>(name: string): T => JSON.parse(readFileSync(fileURLToPath(new URL(name, DATA_DIR)), 'utf-8')) as T
const species = readJson<any[]>('species.json')
const movesData = readJson<any[]>('moves.json')
const itemsData = readJson<any[]>('items.json')
const typeChart = readJson<TypeChart>('types.json')
const inverseTypeChart = readJson<TypeChart>('typesInverse.json')
const moveBehaviors = readJson<{ behaviors: MoveBehaviors }>('moveBehaviors.json').behaviors
const battleConstants = readJson<BattleConstants>('natures.json')
const holdEffectIds = readJson<Record<string, number>>('holdEffectIds.json')

const speciesById: Record<string, any> = Object.fromEntries(species.map((s) => [s.id, s]))
const moveById: Record<string, any> = Object.fromEntries(movesData.map((m) => [m.id, m]))
const itemById: Record<string, any> = Object.fromEntries(itemsData.map((i) => [i.id, i]))

// Fail loudly if the three inline blocks this file proves ever change shape.
for (const id of ['MOVE_TERROR_CHARGE', 'MOVE_TERROR_LOCKS', 'MOVE_OMINOUS_WIND']) {
  const move = moveById[id]
  if (!move) throw new Error(`moves.json is missing ${id}`)
  if (move.effect !== null) throw new Error(`${id} is no longer an inline customBehavior (effect is ${move.effect})`)
  if (!move.customBehavior?.attack?.damage) throw new Error(`${id} lost customBehavior.attack.damage`)
}

function bareTypes(types: string[]): string[] {
  return types.map((t) => t.replace('TYPE_', ''))
}

function condition(overrides: Partial<ConditionBattlerContext> = {}): ConditionBattlerContext {
  return {
    speciesId: 'SPECIES_MAGIKARP',
    baseSpeciesId: 'SPECIES_MAGIKARP',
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

interface SetSpec {
  level?: number
  nature?: string
  evs?: Partial<Record<'hp' | 'atk' | 'def' | 'spatk' | 'spdef' | 'spe', number>>
  abilitySlots?: AbilitySlots
  types?: string[]
  hp?: number
  status1?: string[]
}

/** A battler from a real species plus a trainer/role-policy set (level 100
 * unless the set names the fight's level cap). Stats use the engine's own
 * calcStat/calcHp, so the hand-derived damage below starts from the same raw
 * numbers the calculator does. */
function battler(speciesId: string, spec: SetSpec = {}): BattlerBattleState {
  const s = speciesById[speciesId]
  const level = spec.level ?? 100
  const nature = spec.nature ?? 'NATURE_HARDY'
  const evs = spec.evs ?? {}
  const ev = (k: 'hp' | 'atk' | 'def' | 'spatk' | 'spdef' | 'spe') => evs[k] ?? 0
  const rawStats = {
    atk: calcStat(s.baseStats.atk, 31, ev('atk'), level, nature, 'atk', battleConstants.natureStatTable),
    def: calcStat(s.baseStats.def, 31, ev('def'), level, nature, 'def', battleConstants.natureStatTable),
    spatk: calcStat(s.baseStats.spatk, 31, ev('spatk'), level, nature, 'spatk', battleConstants.natureStatTable),
    spdef: calcStat(s.baseStats.spdef, 31, ev('spdef'), level, nature, 'spdef', battleConstants.natureStatTable),
    spe: calcStat(s.baseStats.spe, 31, ev('spe'), level, nature, 'spe', battleConstants.natureStatTable),
  }
  const maxHp = calcHp(s.baseStats.hp, 31, ev('hp'), level, false)
  return {
    condition: condition({ speciesId, baseSpeciesId: speciesId, hp: spec.hp ?? maxHp, maxHp, status1: new Set(spec.status1 ?? []) }),
    types: spec.types ?? bareTypes(s.types),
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
    abilitySlots: spec.abilitySlots ?? { ability: null, innates: [null, null, null] },
    hasMiracleEye: false,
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
    // Snorlax is Normal (no STAB on any of the three moves) and Magikarp is pure
    // Water (neutral to Dark/Ghost); both sets run no abilities or items, so the
    // only thing separating the two arms below is the inline attack.damage block.
    attacker: battler('SPECIES_SNORLAX'),
    defender: battler('SPECIES_MAGIKARP'),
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

// Hand derivation for every expected number below, level 100, 0 EVs / 31 IVs:
//   Snorlax atk = idiv((2*110+31)*100,100)+5 = 256
//   Snorlax spatk = 2*65+36 = 166
//   Magikarp def = idiv((2*55+31)*100,100)+5 = 146
//   Magikarp spdef = 2*20+36 = 76
//   core = idiv(100*2,5)+2 = 42; then core*power*statatk/statdef/50+2, as in
//   calculate.ts's CalcMoveBasePower -> CalcFinalDmg chain.
// The C's multiply is `baseDamage * <double>` truncated back to u32
// (MoveDamageGenerator.kt MODIFIER multiply), so Terror Locks' 85*1.5 is 127,
// not 128.
const TERROR_CHARGE_NO_BLEED = 97 // 42*65*256/146/50+2
const TERROR_CHARGE_BLEED = 193 // 42*130*256/146/50+2
const TERROR_LOCKS_NO_BLEED = 127 // 42*85*256/146/50+2
const TERROR_LOCKS_BLEED = 189 // 42*127*256/146/50+2 (85*1.5 truncated to 127)
const OMINOUS_WIND_CLEAR = 102 // 42*55*166/76/50+2
const OMINOUS_WIND_FOG = 203 // 42*110*166/76/50+2

function rollsOf(core: number): number[] {
  const rolls: number[] = []
  for (let roll = 15; roll >= 0; roll--) rolls.push(idiv(core * (100 - roll), 100))
  return rolls
}

describe('cycle tfd -- inline customBehavior attack.damage', () => {
  it('(a) Terror Charge: x2 vs a bleeding target (MoveList.textproto:16250-16289)', () => {
    const noBleed = calculateMoveDamage(scenario({ move: moveData('MOVE_TERROR_CHARGE') }))
    const bleeding = calculateMoveDamage(scenario({ move: moveData('MOVE_TERROR_CHARGE'), defender: battler('SPECIES_MAGIKARP', { status1: ['STATUS1_BLEED'] }) }))

    expect(noBleed.typeEffectiveness).toBe(uq(1.0))
    expect(bleeding.typeEffectiveness).toBe(uq(1.0))
    expect(noBleed.rolls).toEqual(rollsOf(TERROR_CHARGE_NO_BLEED))
    expect(bleeding.rolls).toEqual(rollsOf(TERROR_CHARGE_BLEED))
    expect(bleeding.rolls[15]).toBe(193)
    expect(noBleed.rolls[15]).toBe(97)

    // Negative: with the inline behaviour stripped (effect stays null, as
    // moves.json has it) even a bleeding target takes the undoubled damage.
    const stripped = calculateMoveDamage(
      scenario({
        move: { ...moveData('MOVE_TERROR_CHARGE'), customBehavior: undefined },
        defender: battler('SPECIES_MAGIKARP', { status1: ['STATUS1_BLEED'] }),
      }),
    )
    expect(stripped.rolls).toEqual(noBleed.rolls)
  })

  it('(b) Terror Locks: x1.5 vs a bleeding target (MoveList.textproto:16291-16325)', () => {
    const noBleed = calculateMoveDamage(scenario({ move: moveData('MOVE_TERROR_LOCKS') }))
    const bleeding = calculateMoveDamage(scenario({ move: moveData('MOVE_TERROR_LOCKS'), defender: battler('SPECIES_MAGIKARP', { status1: ['STATUS1_BLEED'] }) }))

    expect(noBleed.rolls).toEqual(rollsOf(TERROR_LOCKS_NO_BLEED))
    expect(bleeding.rolls).toEqual(rollsOf(TERROR_LOCKS_BLEED))
    expect(bleeding.rolls[15]).toBe(189)
    expect(noBleed.rolls[15]).toBe(127)

    const stripped = calculateMoveDamage(
      scenario({
        move: { ...moveData('MOVE_TERROR_LOCKS'), customBehavior: undefined },
        defender: battler('SPECIES_MAGIKARP', { status1: ['STATUS1_BLEED'] }),
      }),
    )
    expect(stripped.rolls).toEqual(noBleed.rolls)
  })

  it('(c) Ominous Wind: x2 in fog, on the attacker side (MoveList.textproto:7758-7795)', () => {
    const clear = calculateMoveDamage(scenario({ move: moveData('MOVE_OMINOUS_WIND') }))
    const fog = calculateMoveDamage(scenario({ move: moveData('MOVE_OMINOUS_WIND'), field: fieldState({ weather: 'FOG' }) }))

    expect(clear.rolls).toEqual(rollsOf(OMINOUS_WIND_CLEAR))
    expect(fog.rolls).toEqual(rollsOf(OMINOUS_WIND_FOG))
    expect(fog.rolls[15]).toBe(203)
    expect(clear.rolls[15]).toBe(102)

    const stripped = calculateMoveDamage(
      scenario({ move: { ...moveData('MOVE_OMINOUS_WIND'), customBehavior: undefined }, field: fieldState({ weather: 'FOG' }) }),
    )
    expect(stripped.rolls).toEqual(clear.rolls)
  })

  it('leaves a named (non-inline) behaviour unchanged', () => {
    // EFFECT_ACROBATICS's 1.5x block is reached through moveBehaviors[effect]
    // (MOVE_ACROBATICS has a real effect, customBehavior null). Snorlax holds no
    // item, so the custom condition is true: 75 -> trunc(75*1.5) = 112.
    //   42*112*256/146/50+2 = 166 (rolls[15] is the 100% roll).
    const named = calculateMoveDamage(scenario({ move: moveData('MOVE_ACROBATICS') }))
    expect(named.rolls[15]).toBe(166)
    // Negative: the same move with no resolvable effect/behaviour loses the
    // multiplier (75 power -> 112 core damage).
    const stripped = calculateMoveDamage(scenario({ move: { ...moveData('MOVE_ACROBATICS'), effect: 'EFFECT_NONE' } }))
    expect(stripped.rolls[15]).toBe(112)
  })
})

// ---------------------------------------------------------------------------
// AI_CalcDamage's estimate (battle_ai_util.c:650-765) reuses calculateMoveDamage,
// so the same inline block must move its number too. Battler 1 is the AI side
// (B_SIDE_OPPONENT) and attacks battler 0, matching GetBestMonDmg's call shape.
// ---------------------------------------------------------------------------

const grounding: GroundingContext = { holdEffectOf: () => null, monotypeChampType: null, isCluelessOnField: false, attackerHasMoldBreaker: false }
const dataContext: SimDataContext = {
  species: (id) => speciesById[id] as SimSpeciesData | undefined,
  item: (id) => itemById[id] as SimItemData | undefined,
  move: (id) => {
    const m = moveById[id]
    if (!m) return undefined
    const arg = m.argument as Record<string, unknown> | undefined
    return { id, power: m.power, type: m.type, split: m.split, effect: m.effect, priority: m.priority, flags: m.flags ?? {}, accuracy: m.accuracy, argumentInt: arg?.kind === 'int' ? (arg.value as number) : null }
  },
}
const bridge: BridgeDeps = { grounding, turnOrder: NEUTRAL_TURN_ORDER_CONTEXT, statStageRatios: battleConstants.statStageRatios, dataContext, inverseBattle: false }
const aiDeps: AiDamageDeps = { ...bridge, moveData: (id) => (moveById[id] ? moveData(id) : undefined), typeChart, inverseTypeChart, moveBehaviors, battleConstants, holdEffectIds }

function aiMon(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return {
    speciesId: 'SPECIES_MUDKIP',
    rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 },
    moves: ['MOVE_TERROR_CHARGE', null, null, null],
    pp: [15, 0, 0, 0],
    hp: 100,
    maxHp: 100,
    itemId: null,
    statStages: [],
    types: ['WATER', 'MYSTERY', 'MYSTERY'],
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

/** Battler 0 is the player/defender, battler 1 the AI/attacker. */
function aiState(attacker: Partial<SimBattleMon> = {}, defender: Partial<SimBattleMon> = {}): BattleState {
  return createBattleState({ battlers: [createBattlerState(0, aiMon(defender), 0), createBattlerState(1, aiMon(attacker), 0)], rng: createRandomSource(1) })
}

/** Rebuild the same scenario buildAiScenario assembles, so the hand-applied
 * crit blend can be checked against the engine's own roll. */
function groundTruthDamage(moveId: string, s: BattleState, attackerId: number, defenderId: number) {
  const roles = { attackerId, defenderId }
  const attacker = buildBattlerBattleState(s, attackerId, roles, bridge)
  const defender = buildBattlerBattleState(s, defenderId, roles, bridge)
  const field = buildFieldBattleState(s, roles, bridge)
  return calculateMoveDamage({
    move: moveData(moveId),
    attacker: attacker.battler,
    defender: defender.battler,
    field: field.field,
    typeChart,
    inverseTypeChart,
    moveBehaviors,
    battleConstants,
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
  })
}

function blend(result: ReturnType<typeof groundTruthDamage>): number {
  const normalDmg = result.rolls[15]
  const critDmg = result.critRolls ? result.critRolls[15] : normalDmg
  const chance = result.critChanceDenominator
  return chance === null ? normalDmg : idiv(critDmg + normalDmg * (chance - 1), chance)
}

describe('cycle tfd -- AI damage estimate applies inline attack.damage', () => {
  it('Terror Charge estimate doubles against a bleeding target', () => {
    // Level 50, rawStats atk 100 / def 90:
    //   core = idiv(50*2,5)+2 = 22
    //   no bleed: 22*65*100/90/50+2 = 33 (rolls[15], the 100% roll)
    //   bleed:    22*130*100/90/50+2 = 65
    // The AI blends one crit draw in 24: the crit cores are 49 and 97, so
    //   no bleed: idiv(49 + 33*23, 24) = 33
    //   bleed:    idiv(97 + 65*23, 24) = 66
    const noBleedState = aiState({ moves: ['MOVE_TERROR_CHARGE', null, null, null] })
    const bleedState = aiState({ moves: ['MOVE_TERROR_CHARGE', null, null, null] }, { status1: STATUS1_BLEED })

    // Ground truth is the SAME calculateMoveDamage call the port makes; the
    // hand-applied blend above must match it.
    const noBleedTruth = groundTruthDamage('MOVE_TERROR_CHARGE', noBleedState, 1, 0)
    const bleedTruth = groundTruthDamage('MOVE_TERROR_CHARGE', bleedState, 1, 0)
    expect(blend(noBleedTruth)).toBe(33)
    expect(blend(bleedTruth)).toBe(66)

    const noBleed = aiCalcDamage(noBleedState, 'MOVE_TERROR_CHARGE', 1, 0, aiDeps)
    const bleed = aiCalcDamage(bleedState, 'MOVE_TERROR_CHARGE', 1, 0, aiDeps)
    expect(noBleed.dmg).toBe(33)
    expect(bleed.dmg).toBe(66)
    expect(bleed.dmg).toBe(noBleed.dmg * 2)

    // Negative: stripping the inline behaviour takes the AI back to 33 even
    // while the target is still bleeding.
    const strippedState = aiState({ moves: ['MOVE_TERROR_CHARGE', null, null, null] }, { status1: STATUS1_BLEED })
    const stripped = aiCalcDamage(strippedState, 'MOVE_TERROR_CHARGE', 1, 0, {
      ...aiDeps,
      moveData: (id) => (id === 'MOVE_TERROR_CHARGE' ? { ...moveData(id), customBehavior: undefined } : moveData(id)),
    })
    expect(stripped.dmg).toBe(33)
  })
})
