/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga7: priority-blocking immunities must see the attacker's ability priority.
//
// Queenly Majesty and its delegates block a move only when
// GetMovePriority(attacker, move, battler) > 0 (abilities.cc:2981-2991,
// battle_main.c:4257-4292), and GetMovePriority folds in the attacker's onPriority
// bonuses. calculateMoveDamage used to receive only `move.priority ?? 0`, so a
// Perfectionist-boosted Fury Swipes (declared 0, power 25) got through. The
// simulator now passes `scenario.immunityMovePriority` (calculate.ts) built by
// sim/priority.ts's effectiveMovePriority.
import { describe, expect, it } from 'vitest'

import { calculateMoveDamage } from '../calculate'
import type { DamageCalcScenario } from '../calculate'
import { buildBattlerBattleState, buildFieldBattleState } from './bridge'
import { STATUS3_GASTRO_ACID, STATUS4_CUTTHROAT, WEATHER_SANDSTORM_TEMPORARY } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { ourDamageRange } from './driver/policyInputs'
import { accuracyWeightedDamage, evaluateMoves } from './driver/rolePolicy'
import { aiCheckBadMove } from './ai/aiCheckBadMove'
import { aiCalcDamage } from './ai/aiCalcDamage'
import { aiDamageDepsFor, beginTurn, createSession, stepTurn } from './driver/session'
import type { BattleSession } from './driver/session'
import { createRandomSource } from './rng'
import { getMovePriority } from './turnOrder'

const data = loadSimData()

const mon = (species: string, moves: string[], ability = 'ABILITY_GUTS'): TrainerMonData => ({
  species,
  item: 'ITEM_NONE',
  nature: 'NATURE_HARDY',
  ability,
  evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
  moves,
  ironPill: false,
  hiddenPowerType: 'TYPE_NORMAL',
})

const parties = (mons: TrainerMonData[]) => ({ ace: mons, elite: mons, hell: mons })

const opponent = (mons: TrainerMonData[], overrides: Partial<TrainerData> = {}): TrainerData => ({
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: parties(mons),
  ...overrides,
})

function session(playerMons: PlayerMonSpec[], foeMons: TrainerMonData[]): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons),
    rng: createRandomSource(1),
  })
}

/** Mega Scyther's innates are Perfectionist/Edgelord/Technician. Edgelord's switch-in
 * sets STATUS4_CUTTHROAT, a second +1 for keen-edge moves (Fury Swipes is sliceBased).
 * Clearing it isolates the Perfectionist +1 this cycle names, so the precondition is
 * the declared 0 + one ability point. */
const SCYTHER: PlayerMonSpec = {
  species: 'SPECIES_SCYTHER_MEGA',
  level: 50,
  moves: ['MOVE_FURY_SWIPES', 'MOVE_TACKLE', 'MOVE_QUICK_ATTACK'],
}

function ready(foeAbility: string): BattleSession {
  const s = session([SCYTHER], [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'], foeAbility)])
  beginTurn(s)
  s.state.battlers[0]!.statuses4 &= ~STATUS4_CUTTHROAT
  return s
}

const infoOf = (s: BattleSession, moveId: string) => evaluateMoves(s, null).find((info) => info.moveId === moveId)!

function turnDamage(s: BattleSession, moveId: string): number {
  const action = infoOf(s, moveId).choice.action
  const before = s.state.battlers[1]!.mon.hp
  stepTurn(s, action)
  return before - s.state.battlers[1]!.mon.hp
}

describe('cycle ga7 - priority immunities see ability priority', () => {
  it('blocks Perfectionist-boosted Fury Swipes the declared priority does not predict', () => {
    const blocked = ready('ABILITY_QUEENLY_MAJESTY')
    expect(blocked.data.dataContext.move('MOVE_FURY_SWIPES')?.priority).toBe(0)
    expect(infoOf(blocked, 'MOVE_FURY_SWIPES').priority).toBe(0)
    expect(getMovePriority(blocked.state, 0, infoOf(blocked, 'MOVE_FURY_SWIPES').choice.action.chosenMove!, 1)).toBe(1)
    expect(turnDamage(blocked, 'MOVE_FURY_SWIPES')).toBe(0)

    const control = ready('ABILITY_LIMBER')
    expect(getMovePriority(control.state, 0, infoOf(control, 'MOVE_FURY_SWIPES').choice.action.chosenMove!, 1)).toBe(1)
    expect(turnDamage(control, 'MOVE_FURY_SWIPES')).toBeGreaterThan(0)
  })

  it('does not block once Queenly Majesty is suppressed by Gastro Acid', () => {
    const suppressed = ready('ABILITY_QUEENLY_MAJESTY')
    suppressed.state.battlers[1]!.statuses3 |= STATUS3_GASTRO_ACID
    expect(turnDamage(suppressed, 'MOVE_FURY_SWIPES')).toBeGreaterThan(0)

    const control = ready('ABILITY_QUEENLY_MAJESTY')
    expect(turnDamage(control, 'MOVE_FURY_SWIPES')).toBe(0)
  })

  it('does not block a move whose effective priority is 0', () => {
    const s = ready('ABILITY_QUEENLY_MAJESTY')
    expect(s.data.dataContext.move('MOVE_TACKLE')?.priority).toBe(0)
    expect(getMovePriority(s.state, 0, infoOf(s, 'MOVE_TACKLE').choice.action.chosenMove!, 1)).toBe(0)
    expect(turnDamage(s, 'MOVE_TACKLE')).toBeGreaterThan(0)
  })

  it('still blocks a declared-priority move', () => {
    const blocked = ready('ABILITY_QUEENLY_MAJESTY')
    expect(blocked.data.dataContext.move('MOVE_QUICK_ATTACK')?.priority).toBe(2)
    expect(getMovePriority(blocked.state, 0, infoOf(blocked, 'MOVE_QUICK_ATTACK').choice.action.chosenMove!, 1)).toBe(2)
    expect(turnDamage(blocked, 'MOVE_QUICK_ATTACK')).toBe(0)

    const control = ready('ABILITY_LIMBER')
    expect(turnDamage(control, 'MOVE_QUICK_ATTACK')).toBeGreaterThan(0)
  })

  it('AI view, damage range, policy and bad-move score agree with the real hit', () => {
    const blocked = ready('ABILITY_QUEENLY_MAJESTY')
    const blockedDeps = aiDamageDepsFor(blocked.data, blocked.state, blocked.inverseBattle)
    // AI_CalcDamage never calls TestImmunityAbilities (battle_ai_util.c:650-765), so
    // the estimate is positive; the real hit and ourDamageRange still block.
    expect(aiCalcDamage(blocked.state, 'MOVE_FURY_SWIPES', 0, 1, blockedDeps).dmg).toBeGreaterThan(0)
    expect(ourDamageRange(blocked, 'MOVE_FURY_SWIPES', 0, 1)!.isImmune).toBe(true)
    expect(infoOf(blocked, 'MOVE_FURY_SWIPES').range!.isImmune).toBe(true)
    expect(accuracyWeightedDamage(infoOf(blocked, 'MOVE_FURY_SWIPES'))).toBe(0)
    expect(aiCheckBadMove(blocked.state, 0, 1, 'MOVE_FURY_SWIPES', 100, blockedDeps).score).toBe(80)

    const control = ready('ABILITY_LIMBER')
    const controlDeps = aiDamageDepsFor(control.data, control.state, control.inverseBattle)
    expect(aiCalcDamage(control.state, 'MOVE_FURY_SWIPES', 0, 1, controlDeps).dmg).toBeGreaterThan(0)
    expect(ourDamageRange(control, 'MOVE_FURY_SWIPES', 0, 1)!.isImmune).toBe(false)
    expect(accuracyWeightedDamage(infoOf(control, 'MOVE_FURY_SWIPES'))).toBeGreaterThan(0)
    expect(aiCheckBadMove(control.state, 0, 1, 'MOVE_FURY_SWIPES', 100, controlDeps).score).toBe(100)
  })

  it('does not block while processing an extra attack', () => {
    const s = ready('ABILITY_QUEENLY_MAJESTY')
    const action = infoOf(s, 'MOVE_FURY_SWIPES').choice.action
    s.state.processingExtraAttacks = true
    expect(s.turnDeps.damage.resolve(s.state, 0, 1, action).targetDamage ?? 0).toBeGreaterThan(0)
    s.state.processingExtraAttacks = false
    expect(s.turnDeps.damage.resolve(s.state, 0, 1, action).targetDamage ?? 0).toBe(0)
  })

  it('Sand Guard, a Queenly Majesty delegate, blocks only in sandstorm', () => {
    const s = ready('ABILITY_SAND_GUARD')
    expect(ourDamageRange(s, 'MOVE_FURY_SWIPES', 0, 1)!.isImmune).toBe(false)
    s.state.field.weather = WEATHER_SANDSTORM_TEMPORARY
    expect(ourDamageRange(s, 'MOVE_FURY_SWIPES', 0, 1)!.isImmune).toBe(true)
  })

  it('a standalone scenario without the new field still uses the declared priority', () => {
    const s = ready('ABILITY_QUEENLY_MAJESTY')
    const deps = aiDamageDepsFor(s.data, s.state, s.inverseBattle)
    const roles = { attackerId: 0, defenderId: 1 }
    const scenario: DamageCalcScenario = {
      move: s.data.moveData('MOVE_FURY_SWIPES')!,
      attacker: buildBattlerBattleState(s.state, 0, roles, deps).battler,
      defender: buildBattlerBattleState(s.state, 1, roles, deps).battler,
      field: buildFieldBattleState(s.state, roles, deps).field,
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
      beatUpBaseAttack: 0,
      beatUpHitCount: 1,
      defenderUsedGlaiveRush: false,
    }
    // No immunityMovePriority: declared 0, so the block does not fire.
    expect(calculateMoveDamage(scenario).isImmune).toBe(false)
    // The same scenario with the ability-adjusted priority does block.
    expect(calculateMoveDamage({ ...scenario, immunityMovePriority: 1 }).isImmune).toBe(true)
  })
})
