/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 150ibcj: a `type2` move's two candidates resolve their types independently of
// each other.
//
// DoMoveDamageCalc (battle_util.c:7763-7785):
//
//   *typeEffectivenessModifier = CalcTypeEffectivenessMultiplier(move, *moveType, ...);
//   dmg = DoMoveDamageCalcInternal(move, ..., *moveType, ...);
//   if (gBattleMoves[move].type2 && gBattleMoves[move].type2 != *moveType && ... != TYPE_MYSTERY) {
//       u8 type2 = gBattleMoves[move].type2;                 // the RAW declared type
//       ... CalcTypeEffectivenessMultiplier(move, type2, ...);
//       s32 dmg2 = DoMoveDamageCalcInternal(move, ..., type2, ...);
//       if (dmg2 > dmg) { ... *moveType = type2; ... }
//   }
//
// The first candidate uses the RESOLVED *moveType (SetTypeBeforeUsingMove's answer, so an
// -ate ability or Electrify applies), while the second always uses the raw type2 with no
// resolution pass at all. `gBattleStruct->ateBoost` is per battler (battle_main.c:5211-5212),
// so the second candidate reads the value the first one's SetTypeBeforeUsingMove stored.
//
// Cmd_attackcanceler (battle_script_commands.c:1046-1056) refines the type only when
// `!gBattleStruct->dynamicMoveType`, i.e. when GetMoveTypeInternal fell through to its last
// lines (battle_main.c:5200-5203, SetTypeBeforeUsingMove :5231-5243). A retyped move keeps
// the retyped type there; the second candidate's damage can still win at Cmd_damagecalc.
//
// Hand-derived type chart numbers (data/v2.65beta/types.json):
//   FIGHTING vs GHOST 0x, FLYING vs GHOST 1x, NORMAL vs GHOST 0x;
//   FIGHTING vs DRAGON 1x, FLYING vs DRAGON 1x, FAIRY vs DRAGON 2x;
//   ELECTRIC vs FIRE 1x, GROUND vs FIRE 2x, FIRE vs FIRE 0.5x,
//   FIRE vs WATER 0.5x, ELECTRIC vs WATER 2x.
import { describe, expect, it } from 'vitest'

import { STATUS4_ELECTRIFIED } from './constants'
import { uq } from '../fixed'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { createSession, type BattleSession } from './driver/session'
import { buildBattlerBattleState, buildFieldBattleState, type BridgeDeps } from './bridge'
import { calculateMoveDamage, type DamageCalcScenario, type DamageCalcResult } from '../calculate'
import type { RandomSource } from './state'

const data = loadSimData()

function fixedRng(value = 1): RandomSource {
  return { random16: () => value }
}

function foeMon(species: string, ability = 'ABILITY_NONE', moves = ['MOVE_TACKLE']): TrainerMonData {
  return {
    species,
    item: 'ITEM_NONE',
    nature: 'NATURE_HARDY',
    ability,
    evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
    moves,
    ironPill: false,
    hiddenPowerType: 'TYPE_NORMAL',
  }
}

function trainer(mons: TrainerMonData[]): TrainerData {
  return {
    ...data.trainersById.get('TRAINER_SAWYER_1')!,
    noSwitching: true,
    parties: { ace: mons, elite: mons, hell: mons },
  }
}

interface PlayerSpec {
  species: string
  ability: string | null
  moves: string[]
}

/** Level-50 player vs a same-level foe (the driver derives the opponent's level from
 * the player's highest level). Player innates are cleared so no unrelated entry ability
 * perturbs the ability scans; the foe's own species innates stay. */
function session(player: PlayerSpec, foe: TrainerMonData): BattleSession {
  const party = buildPlayerParty([{ species: player.species, level: 50, moves: player.moves }], 50, data)
  party[0]!.abilities = { ability: player.ability, innates: [null, null, null] }
  return createSession({ data, playerParty: party, opponentTrainer: trainer([foe]), rng: fixedRng(1) })
}

/** Builds the calculator's scenario from a real session's battle state, the same bridge
 * the simulator uses (bridge.ts), so every number is tied to real species data. */
function calcScenario(s: BattleSession, moveId: string): DamageCalcScenario {
  const roles = { attackerId: 0, defenderId: 1 }
  const bridgeDeps: BridgeDeps = {
    grounding: s.turnDeps.grounding,
    turnOrder: s.data.turnOrder,
    statStageRatios: s.data.statStageRatios,
    dataContext: s.data.dataContext,
    inverseBattle: false,
  }
  const move = s.data.moveData(moveId)
  if (!move) throw new Error(`data has no ${moveId}`)
  const attacker = buildBattlerBattleState(s.state, 0, roles, bridgeDeps).battler
  const defender = buildBattlerBattleState(s.state, 1, roles, bridgeDeps).battler
  const field = buildFieldBattleState(s.state, roles, bridgeDeps).field
  return {
    move,
    attacker,
    defender,
    field,
    typeChart: s.data.typeChart,
    inverseTypeChart: s.data.inverseTypeChart,
    moveBehaviors: s.data.moveBehaviors,
    battleConstants: s.data.battleConstants,
    attackerActsFirst: true,
    sameMoveTurnsInARow: 0,
    hitCount: 0,
    defenderIsSwitching: false,
    magnitudeTier: null,
    attackerRolloutCounter: 0,
    attackerHasDefenseCurl: false,
    attackerWasHitThisTurn: false,
    beatUpBaseAttack: attacker.rawStats.atk,
    beatUpHitCount: 1,
    defenderUsedGlaiveRush: false,
  }
}

/** calculateMoveDamage through the real bridge scenario, with the Electrify flag the
 * simulator would read off gStatuses4 (damageResolver.ts maps it onto
 * DamageCalcScenario.attackerElectrified). The hand-built scenario above has no field
 * for it, so it is set the same way the simulator sets it. */
function calcFor(s: BattleSession, moveId: string, electrified = false): DamageCalcResult {
  const scenario = calcScenario(s, moveId)
  if (electrified) scenario.attackerElectrified = true
  return calculateMoveDamage(scenario)
}

function electrify(s: BattleSession): void {
  s.state.battlers[0]!.statuses4 |= STATUS4_ELECTRIFIED
}

const GHOST = 'SPECIES_SINISTEA_ANTIQUE' // pure Ghost, every ability slot ABILITY_NONE
const DRAGON = 'SPECIES_DRAGONAIR' // pure Dragon
const FIRE = 'SPECIES_PONYTA' // pure Fire, no Fire-absorbing or -boosting slot

// ---------------------------------------------------------------------------
// Normalize (abilities.cc:1585-1595) retypes EVERY move to NORMAL. Its onMoveType
// answers before GetMoveTypeInternal's last lines, so the primary candidate is NORMAL
// and the type2 pick is skipped. The RAW Flying second type of Flying Press still gets
// its own DoMoveDamageCalcInternal call (battle_util.c:7775-7778) and, against a pure
// Ghost, that is the only candidate that deals damage: NORMAL 0x, FLYING 1x.
// ---------------------------------------------------------------------------

describe('cycle 150ibcj (1) - Normalize leaves the raw second type of Flying Press alone', () => {
  it('Normalize + Flying Press into a pure Ghost: NORMAL skips the chart and ties FLYING, keeping the primary', () => {
    const s = session({ species: 'SPECIES_MUDKIP', ability: 'ABILITY_NORMALIZE', moves: ['MOVE_FLYING_PRESS'] }, foeMon(GHOST))
    const result = calcFor(s, 'MOVE_FLYING_PRESS')
    // CalcTypeEffectivenessMultiplier skips the chart for TYPE_NORMAL == 0 (battle_util.c:7989):
    // primary NORMAL vs Ghost is 1.0, the raw FLYING candidate is also 1.0, and the tie keeps NORMAL.
    expect(result.isImmune).toBe(false)
    expect(result.rolls[15]).toBeGreaterThan(0)
    expect(result.effectiveMoveType).toBe('NORMAL')
    expect(result.typeEffectiveness).toBe(uq(1.0))
    // Cmd_attackcanceler's GET_MOVE_TYPE: dynamicMoveType is set (Normalize answered
    // before :5202), so the type2 pick never runs and the retyped NORMAL survives.
    expect(result.cancellerMoveType).toBe('NORMAL')

    // "As much as the Flying type gives": without Normalize the primary FIGHTING is
    // also 0x vs Ghost, so the same FLYING candidate supplies the same damage.
    const plain = session({ species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_FLYING_PRESS'] }, foeMon(GHOST))
    expect(calcFor(plain, 'MOVE_FLYING_PRESS').rolls).toEqual(result.rolls)
  })

  it('negative: Normalize + Tackle (no second type) into the same Ghost is neutral, not immune', () => {
    const s = session({ species: 'SPECIES_MUDKIP', ability: 'ABILITY_NORMALIZE', moves: ['MOVE_TACKLE'] }, foeMon(GHOST))
    const result = calcFor(s, 'MOVE_TACKLE')
    // TYPE_NORMAL skips the entire type-chart fold (battle_util.c:7989), so even the
    // 0x Ghost immunity never applies and Tackle deals neutral damage.
    expect(result.isImmune).toBe(false)
    expect(result.rolls.every((d) => d > 0)).toBe(true)
    expect(result.typeEffectiveness).toBe(uq(1.0))
    expect(result.cancellerMoveType).toBe('NORMAL')
  })
})

// ---------------------------------------------------------------------------
// Cosmic Wings (abilities.cc:11421-11427) retypes FLYING moves to FAIRY. Flying Press's
// primary type is FIGHTING, so the hook cannot fire for it -- only the raw FLYING second
// type would ever reach it, and the C never resolves that one. Against a pure Dragon
// target: FIGHTING 1x, FLYING 1x (tie keeps the primary), FAIRY 2x.
// ---------------------------------------------------------------------------

describe('cycle 150ibcj (2) - Cosmic Wings does not retype the second type', () => {
  it('Cosmic Wings + Flying Press into a pure Dragon: no FAIRY 2x; the result matches no ability', () => {
    const s = session({ species: 'SPECIES_MUDKIP', ability: 'ABILITY_COSMIC_WINGS', moves: ['MOVE_FLYING_PRESS'] }, foeMon(DRAGON))
    const result = calcFor(s, 'MOVE_FLYING_PRESS')
    // No candidate is super effective: the FIGHTING primary and the raw FLYING second
    // type are both neutral, so `dmg2 > dmg` is false and the primary stays.
    expect(result.typeEffectiveness).toBe(uq(1.0))
    expect(result.effectiveMoveType).toBe('FIGHTING')
    expect(result.cancellerMoveType).toBe('FIGHTING')

    // A FAIRY second type (the buggy retype) would have been 2x and won the pick.
    const plain = session({ species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_FLYING_PRESS'] }, foeMon(DRAGON))
    const plainResult = calcFor(plain, 'MOVE_FLYING_PRESS')
    expect(result.rolls).toEqual(plainResult.rolls)
    expect(result.typeEffectiveness).toBe(plainResult.typeEffectiveness)
  })

  it('control: Cosmic Wings DOES retype a plain FLYING move (Aerial Ace) -> FAIRY 2x', () => {
    const s = session({ species: 'SPECIES_MUDKIP', ability: 'ABILITY_COSMIC_WINGS', moves: ['MOVE_AERIAL_ACE'] }, foeMon(DRAGON))
    const result = calcFor(s, 'MOVE_AERIAL_ACE')
    expect(result.typeEffectiveness).toBe(uq(2.0))
    expect(result.effectiveMoveType).toBe('FAIRY')
    // A retyped single-type move keeps its resolved type at the canceller too.
    expect(result.cancellerMoveType).toBe('FAIRY')
  })
})

// ---------------------------------------------------------------------------
// Electrify (GetMoveTypeInternal, battle_main.c:5196) retypes EVERY move to ELECTRIC.
// Saber Slashes is FIRE/ELECTRIC, so the raw type2 equals the retyped primary and
// DoMoveDamageCalc's second candidate is skipped entirely (:7775). Scorched Earth is
// FIRE/GROUND: the raw GROUND candidate still runs, and against a Fire target it deals
// 2x while the retyped primary ELECTRIC is 1x -- but Cmd_attackcanceler never picked
// (dynamicMoveType was already set), so the canceller keeps ELECTRIC.
// ---------------------------------------------------------------------------

describe('cycle 150ibcj (3) - Electrify retypes the primary only', () => {
  it('Saber Slashes: second type ELECTRIC equals the retyped primary -> no pick at all', () => {
    const s = session({ species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_SABER_SLASHES'] }, foeMon(FIRE))
    electrify(s)
    const result = calcFor(s, 'MOVE_SABER_SLASHES', true)
    expect(result.effectiveMoveType).toBe('ELECTRIC')
    expect(result.cancellerMoveType).toBe('ELECTRIC')
    // The real resolver (what the protect check / Camouflage / accuracy call read).
    const pick = s.turnDeps.damage.typeEffectiveness!(s.state, 0, 1, 'MOVE_SABER_SLASHES')
    expect(pick.effectiveMoveType).toBe('ELECTRIC')
    expect(pick.effectiveness).toBe(uq(1.0))
  })

  it('Scorched Earth into a pure Fire target: GROUND deals 2x, but the canceller stays ELECTRIC', () => {
    const s = session({ species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_SCORCHED_EARTH'] }, foeMon(FIRE))
    electrify(s)
    const result = calcFor(s, 'MOVE_SCORCHED_EARTH', true)
    // The damage step still ran the raw GROUND candidate and it won (2x vs Fire).
    expect(result.effectiveMoveType).toBe('GROUND')
    expect(result.typeEffectiveness).toBe(uq(2.0))
    // Cmd_attackcanceler's pick is gated on `!gBattleStruct->dynamicMoveType`, which the
    // Electrify override already set, so the retyped ELECTRIC is what the canceller sees.
    expect(result.cancellerMoveType).toBe('ELECTRIC')
    const pick = s.turnDeps.damage.typeEffectiveness!(s.state, 0, 1, 'MOVE_SCORCHED_EARTH')
    expect(pick.effectiveMoveType).toBe('ELECTRIC')
  })

  it('negative: without Electrify the same Scorched Earth lets the pick through -> GROUND', () => {
    const s = session({ species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_SCORCHED_EARTH'] }, foeMon(FIRE))
    const result = calcFor(s, 'MOVE_SCORCHED_EARTH')
    // Primary FIRE is 0.5x on Fire, the raw GROUND second type 2x, so the pick runs
    // (dynamicMoveType is 0 here) and stores GROUND.
    expect(result.effectiveMoveType).toBe('GROUND')
    expect(result.cancellerMoveType).toBe('GROUND')
    const pick = s.turnDeps.damage.typeEffectiveness!(s.state, 0, 1, 'MOVE_SCORCHED_EARTH')
    expect(pick.effectiveMoveType).toBe('GROUND')
  })

  it('negative: plain Saber Slashes into Water keeps the damage-based pick -> ELECTRIC', () => {
    const water = 'SPECIES_TOTODILE' // pure Water
    const s = session({ species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_SABER_SLASHES'] }, foeMon(water))
    const result = calcFor(s, 'MOVE_SABER_SLASHES')
    // FIRE 0.5x on Water, ELECTRIC 2x -> the second candidate wins and is stored.
    expect(result.effectiveMoveType).toBe('ELECTRIC')
    expect(result.cancellerMoveType).toBe('ELECTRIC')
  })
})
