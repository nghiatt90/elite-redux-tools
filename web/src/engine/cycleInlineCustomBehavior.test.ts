/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle gsc: the damage calculator must apply a move's inline
// `customBehavior.attack` fields. moves.json leaves `effect: null` on these
// moves, but the C codegen assigns `.effect = EFFECT_<MOVE>`
// (GeneratorUtils.kt CUSTOM_BEHAVIORS, BattleMovesGenerator.kt:44) and
// registers the behavior under that id (GeneratorUtils.kt MOVE_BEHAVIORS
// :84-88), so UpdateTypeModifier still reads it (battle_util.c:7877, generated
// by MoveTypeModifierGenerator.kt:11-16). Excalibur is the reported case: its
// superEffectiveVs TYPE_DRAGON replaces the Dragon component's chart
// multiplier with 2.0, doubling the damage against a Dragon target.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { calculateMoveDamage, type DamageCalcScenario, type MoveData } from './calculate'
import type { AbilitySlots } from './abilities/dispatch'
import type { MoveBehaviors } from './basePower'
import { uq } from './fixed'
import { calcHp, calcStat } from './stats'
import type { BattleConstants, BattlerBattleState, ConditionBattlerContext, FieldBattleState } from './types'
import type { TypeChart } from './typeEffectiveness'

const DATA_DIR = new URL('../../../data/v2.65beta/', import.meta.url)
const species = JSON.parse(readFileSync(fileURLToPath(new URL('species.json', DATA_DIR)), 'utf-8'))
const movesData = JSON.parse(readFileSync(fileURLToPath(new URL('moves.json', DATA_DIR)), 'utf-8'))
const typeChart: TypeChart = JSON.parse(readFileSync(fileURLToPath(new URL('types.json', DATA_DIR)), 'utf-8'))
const inverseTypeChart: TypeChart = JSON.parse(readFileSync(fileURLToPath(new URL('typesInverse.json', DATA_DIR)), 'utf-8'))
const moveBehaviors: MoveBehaviors = JSON.parse(readFileSync(fileURLToPath(new URL('moveBehaviors.json', DATA_DIR)), 'utf-8')).behaviors
const battleConstants: BattleConstants = JSON.parse(readFileSync(fileURLToPath(new URL('natures.json', DATA_DIR)), 'utf-8'))

const speciesById: Record<string, any> = Object.fromEntries(species.map((s: any) => [s.id, s]))
const moveById: Record<string, any> = Object.fromEntries(movesData.map((m: any) => [m.id, m]))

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

interface SetSpec {
  level?: number
  nature?: string
  evs?: Partial<Record<'hp' | 'atk' | 'def' | 'spatk' | 'spdef' | 'spe', number>>
  abilitySlots?: AbilitySlots
  types?: string[]
  hp?: number
}

/** A battler from a real species plus a trainer/role-policy set (level 100
 * unless the set names the fight's level cap). */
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
    condition: condition({ speciesId, baseSpeciesId: speciesId, hp: spec.hp ?? maxHp, maxHp }),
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

function fieldState(): FieldBattleState {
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
    attacker: battler('SPECIES_KARTANA_FALLEN'),
    defender: battler('SPECIES_KINGDRA_MEGA'),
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

/** Steven's elite-set Kartana-Fallen (trainers.json TRAINER_STEVEN.parties.elite[4]):
 * Adamant, 4 HP / 252 Atk / 252 Spe, Pinnacle Blade + Blademaster (Keen Edge).
 * Level 80 is the Steven fight's level cap (fights.ts's requiredBefore [1..8] ->
 * levelCapsStrict[8], innateGate.ts:16), which buildPlayerParty/buildOpponentParty
 * both use. */
function kartanaFallen(): BattlerBattleState {
  return battler('SPECIES_KARTANA_FALLEN', {
    level: 80,
    nature: 'NATURE_ADAMANT',
    evs: { hp: 4, atk: 252, spe: 252 },
    abilitySlots: {
      ability: 'ABILITY_PINNACLE_BLADE',
      innates: ['ABILITY_BEAST_BOOST', 'ABILITY_SWEEPING_EDGE_PLUS', 'ABILITY_AERODYNAMICS'],
    },
  })
}

/** The role-policy fixture's Kingdra-Mega (Modest, 4 HP / 252 SpAtk / 252 Spe),
 * whose innate third slot is Multiscale (species.json). Full HP by default. */
function kingdraMega(spec: Partial<SetSpec> = {}): BattlerBattleState {
  return battler('SPECIES_KINGDRA_MEGA', {
    level: 80,
    nature: 'NATURE_MODEST',
    evs: { hp: 4, spatk: 252, spe: 252 },
    abilitySlots: {
      ability: 'ABILITY_SWIFT_SWIM',
      innates: ['ABILITY_RAGING_STORM', 'ABILITY_MEGA_LAUNCHER', 'ABILITY_MULTISCALE'],
    },
    ...spec,
  })
}

describe('cycle gsc -- inline customBehavior attack fields', () => {
  it('(a) Excalibur from Kartana-Fallen on full-HP Kingdra-Mega: 2x vs Dragon, C-measured 146-172', () => {
    const result = calculateMoveDamage(
      scenario({ move: moveData('MOVE_EXCALIBUR'), attacker: kartanaFallen(), defender: kingdraMega() }),
    )
    // Steel vs Water is 0.5 and Steel vs Dragon is a neutral 1.0, so the chart
    // fold is 0.5; the inline superEffectiveVs TYPE_DRAGON replaces the Dragon
    // component with 2.0 (UpdateTypeModifier, battle_util.c:7877), making the
    // fold 0.5 * 2.0 = 1.0.
    expect(result.typeEffectiveness).toBe(uq(1.0))
    // C-measured non-crit range for this exact set at the Steven fight's level 80.
    expect(result.rolls).toEqual([146, 147, 149, 151, 153, 154, 156, 158, 159, 161, 163, 165, 166, 168, 170, 172])

    // Negative case: the same move with the inline behavior stripped (effect stays
    // null, as moves.json has it) keeps the old 0.5 fold and half the damage.
    const withoutInline = calculateMoveDamage(
      scenario({
        move: { ...moveData('MOVE_EXCALIBUR'), customBehavior: undefined },
        attacker: kartanaFallen(),
        defender: kingdraMega(),
      }),
    )
    expect(withoutInline.typeEffectiveness).toBe(uq(0.5))
    expect(withoutInline.rolls[15]).toBe(86)
    expect(result.rolls[15]).toBe(withoutInline.rolls[15]! * 2)
    expect(result.rolls[0]).toBe(146)
    expect(withoutInline.rolls[0]).toBe(73)
  })

  it('(b) Excalibur on a non-Dragon target is unchanged by the inline behavior', () => {
    // Same Kingdra-Mega stats/ability, Water-only typing: superEffectiveVs
    // TYPE_DRAGON matches nothing, so Steel vs Water stays its chart 0.5.
    const waterOnly = kingdraMega({ types: ['WATER'] })
    const withInline = calculateMoveDamage(
      scenario({ move: moveData('MOVE_EXCALIBUR'), attacker: kartanaFallen(), defender: waterOnly }),
    )
    const withoutInline = calculateMoveDamage(
      scenario({
        move: { ...moveData('MOVE_EXCALIBUR'), customBehavior: undefined },
        attacker: kartanaFallen(),
        defender: waterOnly,
      }),
    )
    expect(withInline.typeEffectiveness).toBe(uq(0.5))
    expect(withInline.rolls).toEqual(withoutInline.rolls)
  })

  it('(c) another inline superEffectiveVs move gets its 2x: Sludge vs Water', () => {
    // MOVE_SLUDGE (Poison) has customBehavior.attack.superEffectiveVs TYPE_WATER:
    // Poison vs Water is chart-neutral (1.0), so the override forces 2.0.
    const waterOnly = kingdraMega({ types: ['WATER'] })
    const withInline = calculateMoveDamage(
      scenario({ move: moveData('MOVE_SLUDGE'), attacker: kartanaFallen(), defender: waterOnly }),
    )
    expect(withInline.typeEffectiveness).toBe(uq(2.0))
    const withoutInline = calculateMoveDamage(
      scenario({
        move: { ...moveData('MOVE_SLUDGE'), customBehavior: undefined },
        attacker: kartanaFallen(),
        defender: waterOnly,
      }),
    )
    expect(withoutInline.typeEffectiveness).toBe(uq(1.0))
    expect(withInline.rolls[15]).toBe(withoutInline.rolls[15]! * 2)
  })
})
