/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle s20mc: Rat King (ABILITY_RAT_KING) on the DAMAGE path.
//
// src/abilities.cc:10825-10835:
//     .onStat = +[](ON_STAT) {
//         const BaseStats* baseStats = &gBaseStats[gBattleMons[battler].species];
//         int bst = baseHP + baseAttack + baseDefense + baseSpAttack + baseSpDefense + baseSpeed;
//         if (bst >= 400) return;
//         *stat *= 1.5;
//     },
//     .onStatFor = APPLY_ON_ALLY,
//
// `battler` is the STAT OWNER, and every stat is multiplied (no statId check).
// Before this cycle only speedAbilities.ts set OnStatContext.baseStatTotal, so
// calculate.ts's onStat loop always saw `undefined` and returned early -- Rat
// King was a silent no-op on Atk/Def/SpAtk/SpDef. The scenario below is built
// through the same bridge the simulator uses (buildBattlerBattleState +
// buildFieldBattleState + calculateMoveDamage), never a hand-built OnStatContext.
//
// Fixed stats make the C formula hand-checkable (battle_util.c:7722-7845):
//   dmg = trunc(level*2 / 5) + 2                       // 22 at level 50
//   dmg = dmg * power * Atk / Def                      // trunc at the division
//   dmg = trunc(dmg / 50) + 2
//   roll r: dmg = trunc(dmg * (100 - r) / 100), r = 0..15
// No STAB, no type advantage, no items, no stages: raw Atk == Def == 100.
// `rolls` is pressed into ASCENDING order (calculate.ts:1777-1790 iterates
// roll 15 -> 0), so rolls[0] is the 85% roll and rolls[15] is the 100% one.
import { describe, expect, it } from 'vitest'

import { calculateMoveDamage, type DamageCalcScenario } from '../calculate'
import type { BridgeDeps } from './bridge'
import { buildBattlerBattleState, buildFieldBattleState } from './bridge'
import { createBattleState, createBattlerState } from './create'
import { loadSimData } from './driver/loadSimData'
import { groundingFor } from './driver/session'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'
// Side-effect registration (the same import speedAbilities.ts carries): populate
// the ability registry so ABILITY_RAT_KING's real hook is looked up.
import '../abilities/impl/index'

const SIM = loadSimData()
const ROLES = { attackerId: 0, defenderId: 1 }

/** Level 50, 100 in every battle stat, neutral nature, no item, and exactly the
 * abilities passed in -- so the only difference between two scenarios is the
 * ability slot (and the species, which supplies Rat King's BST gate). */
function monFor(speciesId: string, ability: string | null, moveId = 'MOVE_TACKLE'): SimBattleMon {
  const raw = SIM.speciesById.get(speciesId) as { types?: string[] } | undefined
  if (!raw) throw new Error(`species.json has no ${speciesId}`)
  const types = (raw.types ?? []).map((t) => t.replace(/^TYPE_/, ''))
  return {
    speciesId,
    rawStats: { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 100 },
    moves: [moveId, null, null, null],
    pp: [20, 0, 0, 0],
    hp: 200,
    maxHp: 200,
    itemId: null,
    statStages: [],
    level: 50,
    nature: 'NATURE_HARDY',
    hiddenPowerType: null,
    speedDown: false,
    abilities: { ability, innates: [null, null, null] },
    gender: 'MALE',
    status1: 0,
    status2: 0,
    types: [types[0] ?? 'MYSTERY', types[1] ?? 'MYSTERY', types[2] ?? 'MYSTERY'],
  }
}

const rng = (): RandomSource => ({ random16: () => 0 })

function battle(attacker: SimBattleMon, defender: SimBattleMon): BattleState {
  return createBattleState({
    battlers: [createBattlerState(0, attacker, 0), createBattlerState(1, defender, 0)],
    rng: rng(),
  })
}

/** buildScenarioFor's shape (damageResolver.ts:105-263), minus the fields this
 * test's own fixed state never feeds. The battler contexts come from the bridge,
 * so `condition.baseStatTotal` is the real species BST. */
function scenarioFor(state: BattleState, moveId: string): DamageCalcScenario {
  const move = SIM.moveData(moveId)
  if (!move) throw new Error(`moves.json has no ${moveId}`)
  const bridge: BridgeDeps = {
    grounding: groundingFor(SIM, state),
    turnOrder: NEUTRAL_TURN_ORDER_CONTEXT,
    statStageRatios: SIM.statStageRatios,
    dataContext: SIM.dataContext,
    inverseBattle: false,
  }
  const attacker = buildBattlerBattleState(state, 0, ROLES, bridge)
  const defender = buildBattlerBattleState(state, 1, ROLES, bridge)
  const field = buildFieldBattleState(state, ROLES, bridge)
  return {
    move,
    attacker: attacker.battler,
    defender: defender.battler,
    field: field.field,
    typeChart: SIM.typeChart,
    inverseTypeChart: SIM.inverseTypeChart,
    moveBehaviors: SIM.moveBehaviors,
    battleConstants: SIM.battleConstants,
    attackerActsFirst: true,
    sameMoveTurnsInARow: 0,
    hitCount: 0,
    defenderIsSwitching: false,
    magnitudeTier: null,
    attackerRolloutCounter: 0,
    attackerHasDefenseCurl: false,
    attackerWasHitThisTurn: false,
    beatUpBaseAttack: 100,
    beatUpHitCount: 1,
    defenderUsedGlaiveRush: false,
  }
}

/** The 16 rolls transcribed from the C formula, for both stats pinned to `off`
 * and `def`. Used to prove WHICH attacking/defending stat the engine used. */
function expectedRolls(level: number, power: number, off: number, def: number): number[] {
  let dmg = Math.trunc((level * 2) / 5) + 2
  dmg = dmg * power * off
  dmg = Math.trunc(dmg / def)
  dmg = Math.trunc(dmg / 50) + 2
  // Ascending, matching calculate.ts's own output order (roll 15 first).
  return Array.from({ length: 16 }, (_, i) => {
    const rolled = Math.trunc((dmg * (100 - (15 - i))) / 100)
    return rolled === 0 ? 1 : rolled
  })
}

const rollsOf = (state: BattleState, moveId: string): number[] => calculateMoveDamage(scenarioFor(state, moveId)).rolls

describe('s20mc - Rat King on the damage path (abilities.cc:10825)', () => {
  it('BST 320 holder: Attack x1.5, so physical damage is the 150-Atk roll array', () => {
    // Attacker MUDKIP (BST 320) with Rat King; defender ERATICATE's Def stays raw
    // (100). 22 * 40 * 150 / 100 / 50 + 2 = 28 is the unrolled damage.
    const withKing = battle(monFor('SPECIES_MUDKIP', 'ABILITY_RAT_KING'), monFor('SPECIES_ERATICATE', null))
    // The same attacker with no ability: 22 * 40 * 100 / 100 / 50 + 2 = 19.
    const withoutKing = battle(monFor('SPECIES_MUDKIP', null), monFor('SPECIES_ERATICATE', null))

    // 150 = trunc(100 * 1.5); matching this array is what proves the engine used
    // the boosted stat, which calculateMoveDamage never exposes directly.
    expect(expectedRolls(50, 40, Math.trunc(100 * 1.5), 100)).toEqual([23, 24, 24, 24, 24, 25, 25, 25, 26, 26, 26, 26, 27, 27, 27, 28])
    expect(rollsOf(withKing, 'MOVE_TACKLE')).toEqual(expectedRolls(50, 40, 150, 100))
    expect(rollsOf(withoutKing, 'MOVE_TACKLE')).toEqual(expectedRolls(50, 40, 100, 100))
    expect(calculateMoveDamage(scenarioFor(withKing, 'MOVE_TACKLE')).rolls[15]).toBeGreaterThan(
      calculateMoveDamage(scenarioFor(withoutKing, 'MOVE_TACKLE')).rolls[15],
    )
  })

  it('BST >= 400 holder: no boost, damage identical to no Rat King', () => {
    // ERATICATE BST 508 -> the C returns before multiplying. Same species on both
    // sides isolates the ability: only the slot differs.
    const withKing = battle(monFor('SPECIES_ERATICATE', 'ABILITY_RAT_KING'), monFor('SPECIES_MUDKIP', null))
    const withoutKing = battle(monFor('SPECIES_ERATICATE', null), monFor('SPECIES_MUDKIP', null))
    expect(rollsOf(withKing, 'MOVE_TACKLE')).toEqual(expectedRolls(50, 40, 100, 100))
    expect(rollsOf(withKing, 'MOVE_TACKLE')).toEqual(rollsOf(withoutKing, 'MOVE_TACKLE'))
  })

  it('special move: SpAtk x1.5 too -- the C never checks statId', () => {
    // Swift: Normal, 65 power, special; MUDKIP (Water) has no STAB on it and the
    // Water defender takes it neutrally. 22 * 65 * 150 / 100 / 50 + 2 = 44.
    const withKing = battle(monFor('SPECIES_MUDKIP', 'ABILITY_RAT_KING', 'MOVE_SWIFT'), monFor('SPECIES_MUDKIP', null, 'MOVE_SWIFT'))
    const withoutKing = battle(monFor('SPECIES_MUDKIP', null, 'MOVE_SWIFT'), monFor('SPECIES_MUDKIP', null, 'MOVE_SWIFT'))
    expect(rollsOf(withKing, 'MOVE_SWIFT')).toEqual(expectedRolls(50, 65, 150, 100))
    expect(rollsOf(withoutKing, 'MOVE_SWIFT')).toEqual(expectedRolls(50, 65, 100, 100))
    expect(rollsOf(withKing, 'MOVE_SWIFT')).not.toEqual(rollsOf(withoutKing, 'MOVE_SWIFT'))
  })

  it('defender side: BST 320 Rat King holder takes less physical damage (Def x1.5)', () => {
    // Attacker MUDKIP has no ability, so its Atk is raw 100; the defender's own
    // Rat King raises Def to 150. 22 * 40 * 100 / 150 = 586 -> /50 + 2 = 13.
    const ratKingDefender = battle(monFor('SPECIES_MUDKIP', null), monFor('SPECIES_MUDKIP', 'ABILITY_RAT_KING'))
    const plainDefender = battle(monFor('SPECIES_MUDKIP', null), monFor('SPECIES_MUDKIP', null))
    expect(rollsOf(ratKingDefender, 'MOVE_TACKLE')).toEqual(expectedRolls(50, 40, 100, 150))
    expect(rollsOf(plainDefender, 'MOVE_TACKLE')).toEqual(expectedRolls(50, 40, 100, 100))
    expect(calculateMoveDamage(scenarioFor(ratKingDefender, 'MOVE_TACKLE')).rolls[15]).toBeLessThan(
      calculateMoveDamage(scenarioFor(plainDefender, 'MOVE_TACKLE')).rolls[15],
    )
  })

  it('defender side: BST >= 400 Rat King holder is unchanged (ERATICATE 508)', () => {
    const ratKingDefender = battle(monFor('SPECIES_MUDKIP', null), monFor('SPECIES_ERATICATE', 'ABILITY_RAT_KING'))
    const plainDefender = battle(monFor('SPECIES_MUDKIP', null), monFor('SPECIES_ERATICATE', null))
    expect(rollsOf(ratKingDefender, 'MOVE_TACKLE')).toEqual(expectedRolls(50, 40, 100, 100))
    expect(rollsOf(ratKingDefender, 'MOVE_TACKLE')).toEqual(rollsOf(plainDefender, 'MOVE_TACKLE'))
  })

  it('APPLY_ON_ALLY is not APPLY_ON_FOE: a foe\'s Rat King does not boost the attacker', () => {
    // Attacker MUDKIP (BST 320) with NO Rat King faces a defender whose Rat King
    // is on ERATICATE (BST 508, so the defender's own Def is untouched). The
    // attacker's Atk must stay 100; a stray cross-boost would give the 150-Atk
    // array instead. abilities.cc:190-198: APPLY_ON_ALLY lacks the APPLY_ON_FOE
    // bit, so the other-battler loop's isApplyOnFlagAppropriate(false, false, 1)
    // is false.
    const foeHoldsRatKing = battle(monFor('SPECIES_MUDKIP', null), monFor('SPECIES_ERATICATE', 'ABILITY_RAT_KING'))
    const nobodyHoldsIt = battle(monFor('SPECIES_MUDKIP', null), monFor('SPECIES_ERATICATE', null))
    expect(rollsOf(foeHoldsRatKing, 'MOVE_TACKLE')).toEqual(expectedRolls(50, 40, 100, 100))
    expect(rollsOf(foeHoldsRatKing, 'MOVE_TACKLE')).not.toEqual(expectedRolls(50, 40, 150, 100))
    expect(rollsOf(foeHoldsRatKing, 'MOVE_TACKLE')).toEqual(rollsOf(nobodyHoldsIt, 'MOVE_TACKLE'))
  })
})
