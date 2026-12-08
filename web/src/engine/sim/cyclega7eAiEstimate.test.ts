/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga7e: AI_CalcDamage/AI_GetTypeEffectiveness must not count absorbing or
// immunity abilities -- those two functions never call TestAbsorbingAbilities or
// TestImmunityAbilities, which run only in the real move and in AI_CheckBadMove --
// and an AI mon with Mold Breaker must not be penalised for the abilities it
// ignores.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/):
//   battle_ai_util.c:650-765  AI_CalcDamage: SetBattlerData, CalculateMoveDamage,
//                             CalcTypeEffectivenessMultiplier -- no ability-block test.
//   battle_ai_util.c:858-883  AI_GetTypeEffectiveness: same, type multiplier only.
//   battle_ai_util.c:1046-1052 DoesBattlerIgnoreAbilityChecks ->
//                             SetMoldBreaker(battler, move), plus the Ability Shield
//                             early return.
//   battle_script_commands.c:975-989 SetMoldBreaker: FLAG_TARGET_ABILITY_IGNORED,
//                             then any unsuppressed onMoldBreaker ability.
//   battle_util.c:7695-7819   DoMoveDamageCalc / CalculateMoveDamage.
//   battle_util.c:7915-7996   CalcTypeEffectivenessMultiplier / GetTypeModifier.
//   battle_main.c:600-613     AI_CheckBadMove's own TestAbsorbingAbilitiesOnly /
//                             TestImmunityAbilitiesOnly (-20 each).
//
// No test here scripts random draws: every assertion is a 0-vs-positive damage
// split, a UQ_4_12 effectiveness, or an AI score, all determined before the roll.

import { describe, expect, it } from 'vitest'

import { STATUS3_GASTRO_ACID } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { aiDamageDepsFor, buildMoveAction, createSession, stepTurn } from './driver/session'
import type { BattleSession } from './driver/session'
import { ourDamageRange } from './driver/policyInputs'
import { aiCalcDamage, aiDamageRolls, aiGetTypeEffectiveness } from './ai/aiCalcDamage'
import { aiCheckBadMove } from './ai/aiCheckBadMove'
import { createRandomSource } from './rng'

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

function normalise(s: BattleSession): void {
  for (const battler of s.state.battlers) {
    if (!battler) continue
    battler.mon.hp = battler.mon.maxHp = 3000
    battler.mon.status1 = 0
    battler.statuses3 = 0
    battler.statuses4 = 0
    battler.mon.abilities = { ability: 'ABILITY_GUTS', innates: [null, null, null] }
  }
}

/** Singles session: battler 0 is the player, battler 1 the AI opponent. Both are
 * level-50 Snorlax (the task's own mirror match), so every move below is neutral
 * on the type chart except the deliberately immune Shadow Ball. Both sides'
 * natural innates are blanked so the species cannot decide a case. */
function singleSession(playerMoves: string[] = ['MOVE_BITE', 'MOVE_QUICK_ATTACK']): BattleSession {
  const s = createSession({
    data,
    playerParty: buildPlayerParty([{ species: 'SPECIES_SNORLAX', level: 50, moves: playerMoves }], 50, data),
    opponentTrainer: opponent([mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])], { forcedDouble: false }),
    rng: createRandomSource(1),
  })
  normalise(s)
  return s
}

const damageDeps = (s: BattleSession) => aiDamageDepsFor(s.data, s.state, s.inverseBattle)

/** The target (battler 0) holds all four blocking abilities. Water Absorb is the
 * ability proper, the other three are innates. */
function allBlocksTarget(): BattleSession {
  const s = singleSession()
  s.state.battlers[0]!.mon.abilities = {
    ability: 'ABILITY_WATER_ABSORB',
    innates: ['ABILITY_SOUNDPROOF', 'ABILITY_QUEENLY_MAJESTY', 'ABILITY_RADIANCE'],
  }
  return s
}

/** `aiDamageRolls` reads the player's REAL move set, so the user is battler 0 and
 * the defender battler 1; the user's Mold Breaker is an innate when asked. */
function rollsSession(defenderAbility: string, userInnates: [string | null, string | null, string | null] = [null, null, null]): BattleSession {
  const s = singleSession(['MOVE_BUG_BUZZ', 'MOVE_BODY_SLAM'])
  s.state.battlers[0]!.mon.abilities = { ability: 'ABILITY_GUTS', innates: userInnates }
  s.state.battlers[1]!.mon.abilities = { ability: defenderAbility, innates: [null, null, null] }
  return s
}

describe('cycle ga7e - the AI damage estimate ignores absorbing and immunity abilities', () => {
  it('aiCalcDamage and aiGetTypeEffectiveness are positive/neutral through all four blocks', () => {
    const s = allBlocksTarget()
    const deps = damageDeps(s)
    // Water Absorb (Surf), Soundproof (Bug Buzz), Queenly Majesty (Quick Attack),
    // Radiance (Bite). AI_CalcDamage never tests any of them (battle_ai_util.c:650-765).
    expect(aiCalcDamage(s.state, 'MOVE_SURF', 1, 0, deps).dmg).toBeGreaterThan(0)
    expect(aiCalcDamage(s.state, 'MOVE_BUG_BUZZ', 1, 0, deps).dmg).toBeGreaterThan(0)
    expect(aiCalcDamage(s.state, 'MOVE_QUICK_ATTACK', 1, 0, deps).dmg).toBeGreaterThan(0)
    expect(aiCalcDamage(s.state, 'MOVE_BITE', 1, 0, deps).dmg).toBeGreaterThan(0)
    // Each move is neutral on the type chart; effectiveness must read UQ_4_12(1.0).
    for (const move of ['MOVE_SURF', 'MOVE_BUG_BUZZ', 'MOVE_QUICK_ATTACK', 'MOVE_BITE']) {
      expect(aiGetTypeEffectiveness(s.state, move, 1, 0, deps).effectiveness).toBe(1024)
    }
    // AI_CheckBadMove still applies its own -20 (battle_main.c:600-613).
    expect(aiCheckBadMove(s.state, 1, 0, 'MOVE_BUG_BUZZ', 100, deps).score).toBe(80)
    expect(aiCheckBadMove(s.state, 1, 0, 'MOVE_SURF', 100, deps).score).toBe(80)
    expect(aiCheckBadMove(s.state, 1, 0, 'MOVE_QUICK_ATTACK', 100, deps).score).toBe(80)
    expect(aiCheckBadMove(s.state, 1, 0, 'MOVE_BITE', 100, deps).score).toBe(80)
  })

  it('an AI mon with Mold Breaker is not penalised for the abilities it ignores', () => {
    const s = allBlocksTarget()
    s.state.battlers[1]!.mon.abilities = { ability: 'ABILITY_GUTS', innates: ['ABILITY_MOLD_BREAKER', null, null] }
    const deps = damageDeps(s)
    // SetMoldBreaker(battler, move) ignores every breakable ability, so none of the
    // four checks reaches its -20 (DoesBattlerIgnoreAbilityChecks, :1046-1052).
    expect(aiCheckBadMove(s.state, 1, 0, 'MOVE_BUG_BUZZ', 100, deps).score).toBe(100)
    expect(aiCheckBadMove(s.state, 1, 0, 'MOVE_SURF', 100, deps).score).toBe(100)
    expect(aiCheckBadMove(s.state, 1, 0, 'MOVE_QUICK_ATTACK', 100, deps).score).toBe(100)
    expect(aiCheckBadMove(s.state, 1, 0, 'MOVE_BITE', 100, deps).score).toBe(100)

    // Gastro Acid suppresses Mold Breaker (IsSuppressed, battle_util.c:9285-9291),
    // so the -20 comes back.
    s.state.battlers[1]!.statuses3 |= STATUS3_GASTRO_ACID
    expect(aiCheckBadMove(s.state, 1, 0, 'MOVE_BUG_BUZZ', 100, deps).score).toBe(80)
    expect(aiCheckBadMove(s.state, 1, 0, 'MOVE_QUICK_ATTACK', 100, deps).score).toBe(80)
  })

  it('the early per-type ability checks still penalise Volt Absorb / Earth Eater under Mold Breaker', () => {
    // Those checks read `atkMoldBreaker` (deps.grounding.attackerHasMoldBreaker),
    // which stays false; only DoesBattlerIgnoreAbilityChecks gained the real
    // SetMoldBreaker (battle_ai_main.c:547-551 run before the :610 block).
    const volt = singleSession()
    volt.state.battlers[0]!.mon.abilities = { ability: 'ABILITY_VOLT_ABSORB', innates: [null, null, null] }
    volt.state.battlers[1]!.mon.abilities = { ability: 'ABILITY_GUTS', innates: ['ABILITY_MOLD_BREAKER', null, null] }
    expect(aiCheckBadMove(volt.state, 1, 0, 'MOVE_THUNDERBOLT', 100, damageDeps(volt)).score).toBe(80)

    const earth = singleSession()
    earth.state.battlers[0]!.mon.abilities = { ability: 'ABILITY_EARTH_EATER', innates: [null, null, null] }
    earth.state.battlers[1]!.mon.abilities = { ability: 'ABILITY_GUTS', innates: ['ABILITY_MOLD_BREAKER', null, null] }
    expect(aiCheckBadMove(earth.state, 1, 0, 'MOVE_EARTHQUAKE', 100, damageDeps(earth)).score).toBe(80)
  })

  it('negative: type immunity still zeroes both the estimate and the effectiveness', () => {
    const s = allBlocksTarget()
    const deps = damageDeps(s)
    // Shadow Ball (Ghost) into Snorlax (Normal). The type chart, not an ability.
    expect(aiCalcDamage(s.state, 'MOVE_SHADOW_BALL', 1, 0, deps).dmg).toBe(0)
    expect(aiGetTypeEffectiveness(s.state, 'MOVE_SHADOW_BALL', 1, 0, deps).effectiveness).toBe(0)
  })

  it('aiDamageRolls (the real hit) still counts the defender ability; Mold Breaker bypasses it', () => {
    // Bug Buzz into Soundproof: immune to the real hit without Mold Breaker.
    const withoutMb = rollsSession('ABILITY_SOUNDPROOF')
    const immune = aiDamageRolls(withoutMb.state, 'MOVE_BUG_BUZZ', 0, 1, damageDeps(withoutMb))!
    expect(immune.isImmune).toBe(true)
    expect(immune.rolls.every((r) => r === 0)).toBe(true)
    expect(ourDamageRange(withoutMb, 'MOVE_BUG_BUZZ', 0, 1)!.isImmune).toBe(true)

    // The same move with the user's Mold Breaker breaks Soundproof (breakable).
    const withMb = rollsSession('ABILITY_SOUNDPROOF', ['ABILITY_MOLD_BREAKER', null, null])
    const broken = aiDamageRolls(withMb.state, 'MOVE_BUG_BUZZ', 0, 1, damageDeps(withMb))!
    expect(broken.isImmune).toBe(false)
    expect(broken.rolls[15]).toBeGreaterThan(0)
    expect(ourDamageRange(withMb, 'MOVE_BUG_BUZZ', 0, 1)!.isImmune).toBe(false)
  })

  it('aiDamageRolls counts the user\'s Mold Breaker against Multiscale at full HP', () => {
    const withoutMb = rollsSession('ABILITY_MULTISCALE')
    const halved = aiDamageRolls(withoutMb.state, 'MOVE_BODY_SLAM', 0, 1, damageDeps(withoutMb))!
    const withMb = rollsSession('ABILITY_MULTISCALE', ['ABILITY_MOLD_BREAKER', null, null])
    const full = aiDamageRolls(withMb.state, 'MOVE_BODY_SLAM', 0, 1, damageDeps(withMb))!
    // Multiscale halves the damage at full HP (abilities.cc:1973-1979); Mold Breaker
    // drops that 0.5, so the rolls roughly double.
    const ratio = full.rolls[15] / halved.rolls[15]
    expect(ratio).toBeGreaterThan(1.8)
    expect(ratio).toBeLessThan(2.2)
  })

  it('a real turn: Surf into Water Absorb still deals 0 damage', () => {
    const s = singleSession(['MOVE_SURF', 'MOVE_TACKLE'])
    s.state.battlers[1]!.mon.abilities = { ability: 'ABILITY_WATER_ABSORB', innates: [null, null, null] }
    expect(ourDamageRange(s, 'MOVE_SURF', 0, 1)!.isImmune).toBe(true)
    const action = buildMoveAction(s.state, s.data, 0, 'MOVE_SURF', s.turnDeps.damage, 1)
    const before = s.state.battlers[1]!.mon.hp
    stepTurn(s, action)
    expect(before - s.state.battlers[1]!.mon.hp).toBe(0)
  })
})
