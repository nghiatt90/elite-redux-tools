/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga7c: TestImmunityAbilities must scan every relevant battler, not just the
// target's own ability slots.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/):
//   battle_util.c:8953-8977  TestImmunityAbilities' loop:
//                            `testBattler = (battler + i) % gBattlersCount`,
//                            kept when `testBattler == attacker || testBattler == battler
//                            || IsBattlerAlive(testBattler)`, and gated per ability by
//                            `IsApplyOnFlagAppropriate(battler, testBattler, onImmuneFor)`.
//                            The hook receives the TARGET as `battler`.
//   abilities.cc:190-198     IsApplyOnFlagAppropriate: SELF means holder == target,
//                            ALLY also allows the target's side, ANY allows everyone.
//   abilities.cc:2981-2991   Queenly Majesty: different sides and GetMovePriority > 0.
//   abilities.cc:7510        Noise Cancel: onImmuneFor = APPLY_ON_ALLY (sound moves).
//   abilities.cc:5544-5553   Radiance: onImmuneFor = APPLY_ON_ANY.
//   battle_util.c:9253-9261  IsSuppressed: the attacker's own ability is never
//                            suppressed by its own Mold Breaker.
//
// Draw order is unchanged: no test here scripts random draws -- every assertion is
// either a 0-vs-positive damage split or an AI score, both determined before the roll.

import { describe, expect, it } from 'vitest'

import { STATUS3_GASTRO_ACID } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { aiDamageDepsFor, buildMoveAction, createSession, stepTurn } from './driver/session'
import type { BattleSession } from './driver/session'
import { ourDamageRange } from './driver/policyInputs'
import { aiCalcDamage } from './ai/aiCalcDamage'
import { aiCheckBadMove } from './ai/aiCheckBadMove'
import { blocksStatusMove } from './turn'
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

/** battler 0 attacks / 2 is its partner; battler 1 is the target / 3 is its partner. */
const DOUBLE_PLAYER: PlayerMonSpec[] = [
  {
    species: 'SPECIES_RAYQUAZA',
    level: 50,
    moves: ['MOVE_QUICK_ATTACK', 'MOVE_BABY_DOLL_EYES', 'MOVE_BUG_BUZZ', 'MOVE_BITE'],
  },
  { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_CELEBRATE'] },
]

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

/** Forced-double session with the named abilities on the two opponent battlers.
 * Every other ability slot is blanked so the species' natural innates cannot
 * decide a case. */
function doubleSession(targetAbility: string, partnerAbility: string): BattleSession {
  const s = createSession({
    data,
    playerParty: buildPlayerParty(DOUBLE_PLAYER, 50, data),
    opponentTrainer: opponent([
      mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'], targetAbility),
      mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'], partnerAbility),
    ], { forcedDouble: true }),
    rng: createRandomSource(1),
  })
  normalise(s)
  s.state.battlers[1]!.mon.abilities = { ability: targetAbility, innates: [null, null, null] }
  s.state.battlers[3]!.mon.abilities = { ability: partnerAbility, innates: [null, null, null] }
  return s
}

function singleSession(ability: string, innates: [string | null, string | null, string | null] = [null, null, null]): BattleSession {
  const s = createSession({
    data,
    playerParty: buildPlayerParty([{ species: 'SPECIES_RAYQUAZA', level: 50, moves: ['MOVE_BITE', 'MOVE_QUICK_ATTACK'] }], 50, data),
    opponentTrainer: opponent([mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])], { forcedDouble: false }),
    rng: createRandomSource(1),
  })
  normalise(s)
  s.state.battlers[0]!.mon.abilities = { ability, innates }
  return s
}

const damageDeps = (s: BattleSession) => aiDamageDepsFor(s.data, s.state, s.inverseBattle)
const statusDeps = (s: BattleSession) => ({
  dataContext: s.data.dataContext,
  grounding: s.turnDeps.grounding,
  damage: s.turnDeps.damage,
})

/** One real double turn with all four battlers scripted: battler 0 uses `moveId`
 * on `targetId`, everyone else uses the harmless MOVE_CELEBRATE. Returns the HP
 * the target lost. */
function runDoubleTurn(s: BattleSession, moveId: string, targetId = 1): number {
  const action = buildMoveAction(s.state, s.data, 0, moveId, s.turnDeps.damage, targetId)
  const foeAction = buildMoveAction(s.state, s.data, 1, 'MOVE_CELEBRATE', s.turnDeps.damage)
  const partnerAction = buildMoveAction(s.state, s.data, 2, 'MOVE_CELEBRATE', s.turnDeps.damage)
  const foePartnerAction = buildMoveAction(s.state, s.data, 3, 'MOVE_CELEBRATE', s.turnDeps.damage)
  const before = s.state.battlers[targetId]!.mon.hp
  stepTurn(s, action, foeAction, { 2: partnerAction, 3: foePartnerAction })
  return before - s.state.battlers[targetId]!.mon.hp
}

describe('cycle ga7c - immunity abilities of every relevant battler', () => {
  it('partner-held Queenly Majesty blocks a priority attack and a priority status move', () => {
    const blocked = doubleSession('ABILITY_GUTS', 'ABILITY_QUEENLY_MAJESTY')
    const deps = damageDeps(blocked)
    expect(aiCalcDamage(blocked.state, 'MOVE_QUICK_ATTACK', 0, 1, deps).dmg).toBeGreaterThan(0)
    expect(ourDamageRange(blocked, 'MOVE_QUICK_ATTACK', 0, 1)!.isImmune).toBe(true)
    expect(blocksStatusMove(blocked.state, 0, 1, 'MOVE_BABY_DOLL_EYES', statusDeps(blocked))).toBe(true)
    expect(runDoubleTurn(blocked, 'MOVE_QUICK_ATTACK')).toBe(0)

    const control = doubleSession('ABILITY_GUTS', 'ABILITY_GUTS')
    const controlDeps = damageDeps(control)
    expect(aiCalcDamage(control.state, 'MOVE_QUICK_ATTACK', 0, 1, controlDeps).dmg).toBeGreaterThan(0)
    expect(ourDamageRange(control, 'MOVE_QUICK_ATTACK', 0, 1)!.isImmune).toBe(false)
    expect(blocksStatusMove(control.state, 0, 1, 'MOVE_BABY_DOLL_EYES', statusDeps(control))).toBe(false)
    expect(runDoubleTurn(control, 'MOVE_QUICK_ATTACK')).toBeGreaterThan(0)
  })

  it('with the Queenly Majesty partner fainted, Quick Attack deals damage', () => {
    const s = doubleSession('ABILITY_GUTS', 'ABILITY_QUEENLY_MAJESTY')
    s.state.battlers[3]!.mon.hp = 0
    const deps = damageDeps(s)
    expect(aiCalcDamage(s.state, 'MOVE_QUICK_ATTACK', 0, 1, deps).dmg).toBeGreaterThan(0)
    expect(ourDamageRange(s, 'MOVE_QUICK_ATTACK', 0, 1)!.isImmune).toBe(false)
    expect(blocksStatusMove(s.state, 0, 1, 'MOVE_BABY_DOLL_EYES', statusDeps(s))).toBe(false)
  })

  it('a priority move aimed at the user\'s own ally is not blocked by that ally\'s Queenly Majesty', () => {
    const s = doubleSession('ABILITY_GUTS', 'ABILITY_GUTS')
    s.state.battlers[2]!.mon.abilities = { ability: 'ABILITY_QUEENLY_MAJESTY', innates: [null, null, null] }
    const deps = damageDeps(s)
    // Attacker 0 and target 2 are on the same side: the side test (abilities.cc:2985-2986) fails.
    expect(aiCalcDamage(s.state, 'MOVE_QUICK_ATTACK', 0, 2, deps).dmg).toBeGreaterThan(0)
    expect(blocksStatusMove(s.state, 0, 2, 'MOVE_BABY_DOLL_EYES', statusDeps(s))).toBe(false)
    // The same ability on the opposite side still blocks: only the side test differs.
    s.state.battlers[1]!.mon.abilities = { ability: 'ABILITY_QUEENLY_MAJESTY', innates: [null, null, null] }
    expect(blocksStatusMove(s.state, 0, 1, 'MOVE_BABY_DOLL_EYES', statusDeps(s))).toBe(true)
  })

  it('partner-held Soundproof does not protect the target; partner-held Noise Cancel does', () => {
    const soundproof = doubleSession('ABILITY_GUTS', 'ABILITY_SOUNDPROOF')
    expect(aiCalcDamage(soundproof.state, 'MOVE_BUG_BUZZ', 0, 1, damageDeps(soundproof)).dmg).toBeGreaterThan(0)
    expect(ourDamageRange(soundproof, 'MOVE_BUG_BUZZ', 0, 1)!.isImmune).toBe(false)

    const noiseCancel = doubleSession('ABILITY_GUTS', 'ABILITY_NOISE_CANCEL')
    expect(aiCalcDamage(noiseCancel.state, 'MOVE_BUG_BUZZ', 0, 1, damageDeps(noiseCancel)).dmg).toBeGreaterThan(0)
    expect(ourDamageRange(noiseCancel, 'MOVE_BUG_BUZZ', 0, 1)!.isImmune).toBe(true)
    expect(runDoubleTurn(noiseCancel, 'MOVE_BUG_BUZZ')).toBe(0)
  })

  it('partner-held Queenly Majesty under Gastro Acid does not block', () => {
    const s = doubleSession('ABILITY_GUTS', 'ABILITY_QUEENLY_MAJESTY')
    expect(aiCalcDamage(s.state, 'MOVE_QUICK_ATTACK', 0, 1, damageDeps(s)).dmg).toBeGreaterThan(0)
    s.state.battlers[3]!.statuses3 |= STATUS3_GASTRO_ACID
    expect(aiCalcDamage(s.state, 'MOVE_QUICK_ATTACK', 0, 1, damageDeps(s)).dmg).toBeGreaterThan(0)
    expect(blocksStatusMove(s.state, 0, 1, 'MOVE_BABY_DOLL_EYES', statusDeps(s))).toBe(false)
  })

  it('aiCheckBadMove gives -20 for every block, including partner- and attacker-held ones', () => {
    const queenly = doubleSession('ABILITY_GUTS', 'ABILITY_QUEENLY_MAJESTY')
    const queenlyDeps = damageDeps(queenly)
    expect(aiCheckBadMove(queenly.state, 0, 1, 'MOVE_QUICK_ATTACK', 100, queenlyDeps).score).toBe(80)
    expect(aiCheckBadMove(queenly.state, 0, 1, 'MOVE_BABY_DOLL_EYES', 100, queenlyDeps).score).toBe(80)

    const noiseCancel = doubleSession('ABILITY_GUTS', 'ABILITY_NOISE_CANCEL')
    expect(aiCheckBadMove(noiseCancel.state, 0, 1, 'MOVE_BUG_BUZZ', 100, damageDeps(noiseCancel)).score).toBe(80)

    const soundproof = doubleSession('ABILITY_GUTS', 'ABILITY_SOUNDPROOF')
    expect(aiCheckBadMove(soundproof.state, 0, 1, 'MOVE_BUG_BUZZ', 100, damageDeps(soundproof)).score).toBe(100)

    const acid = doubleSession('ABILITY_GUTS', 'ABILITY_QUEENLY_MAJESTY')
    acid.state.battlers[3]!.statuses3 |= STATUS3_GASTRO_ACID
    expect(aiCheckBadMove(acid.state, 0, 1, 'MOVE_QUICK_ATTACK', 100, damageDeps(acid)).score).toBe(100)
  })

  it('an attacker\'s ally-scoped Noise Cancel blocks the real hit, but not AI_CalcDamage\'s estimate', () => {
    // battler 0 is the attacker and battler 2 its partner. TestImmunityAbilities
    // visits the attacker too (battle_util.c:8956) and asks
    // IsApplyOnFlagAppropriate(target=2, holder=0, onImmuneFor): the two are on the
    // same side, so an APPLY_ON_ALLY ability applies (abilities.cc:190-198). Noise
    // Cancel is APPLY_ON_ALLY (abilities.cc:7510) and blocks sound moves.
    const s = doubleSession('ABILITY_GUTS', 'ABILITY_GUTS')
    s.state.battlers[0]!.mon.abilities = { ability: 'ABILITY_NOISE_CANCEL', innates: [null, null, null] }
    // AI_CalcDamage never calls TestImmunityAbilities (battle_ai_util.c:650-765).
    expect(aiCalcDamage(s.state, 'MOVE_BUG_BUZZ', 0, 2, damageDeps(s)).dmg).toBeGreaterThan(0)
    expect(ourDamageRange(s, 'MOVE_BUG_BUZZ', 0, 2)!.isImmune).toBe(true)
    // The turn path has no targetAlly fallback here (battler 2 IS the attacker's
    // partner), so this status check exercises computeIsImmune's attacker slot.
    expect(blocksStatusMove(s.state, 0, 2, 'MOVE_CONFIDE', statusDeps(s))).toBe(true)
    expect(runDoubleTurn(s, 'MOVE_BUG_BUZZ', 2)).toBe(0)

    // The attacker's own ability is never suppressed by its own Mold Breaker
    // (IsSuppressed skips `battler == gBattlerAttacker`, battle_util.c:9253-9261).
    const moldBreaker = doubleSession('ABILITY_GUTS', 'ABILITY_GUTS')
    moldBreaker.state.battlers[0]!.mon.abilities = {
      ability: 'ABILITY_NOISE_CANCEL',
      innates: ['ABILITY_MOLD_BREAKER', null, null],
    }
    expect(aiCalcDamage(moldBreaker.state, 'MOVE_BUG_BUZZ', 0, 2, damageDeps(moldBreaker)).dmg).toBeGreaterThan(0)
    expect(ourDamageRange(moldBreaker, 'MOVE_BUG_BUZZ', 0, 2)!.isImmune).toBe(true)

    // Control: without Noise Cancel, Bug Buzz on the partner lands.
    const control = doubleSession('ABILITY_GUTS', 'ABILITY_GUTS')
    expect(aiCalcDamage(control.state, 'MOVE_BUG_BUZZ', 0, 2, damageDeps(control)).dmg).toBeGreaterThan(0)
    expect(ourDamageRange(control, 'MOVE_BUG_BUZZ', 0, 2)!.isImmune).toBe(false)
    expect(blocksStatusMove(control.state, 0, 2, 'MOVE_CONFIDE', statusDeps(control))).toBe(false)
  })

  it('a Radiance holder\'s own damaging Dark move fails, though AI_CalcDamage ignores the block', () => {
    const radiance = singleSession('ABILITY_RADIANCE')
    expect(aiCalcDamage(radiance.state, 'MOVE_BITE', 0, 1, damageDeps(radiance)).dmg).toBeGreaterThan(0)
    expect(ourDamageRange(radiance, 'MOVE_BITE', 0, 1)!.isImmune).toBe(true)
    // A different type is unaffected.
    expect(aiCalcDamage(radiance.state, 'MOVE_QUICK_ATTACK', 0, 1, damageDeps(radiance)).dmg).toBeGreaterThan(0)

    // IsSuppressed never suppresses the attacker's own ability (battle_util.c:9253-9261).
    const moldBreaker = singleSession('ABILITY_RADIANCE', ['ABILITY_MOLD_BREAKER', null, null])
    expect(aiCalcDamage(moldBreaker.state, 'MOVE_BITE', 0, 1, damageDeps(moldBreaker)).dmg).toBeGreaterThan(0)
    expect(ourDamageRange(moldBreaker, 'MOVE_BITE', 0, 1)!.isImmune).toBe(true)

    // Without Radiance the same Dark move lands -- other singles results do not change.
    const control = singleSession('ABILITY_GUTS')
    expect(aiCalcDamage(control.state, 'MOVE_BITE', 0, 1, damageDeps(control)).dmg).toBeGreaterThan(0)
    expect(ourDamageRange(control, 'MOVE_BITE', 0, 1)!.isImmune).toBe(false)

    // A real turn: the move is cancelled, so the target takes no damage at all.
    const turn = singleSession('ABILITY_RADIANCE')
    const action = buildMoveAction(turn.state, turn.data, 0, 'MOVE_BITE', turn.turnDeps.damage, 1)
    const before = turn.state.battlers[1]!.mon.hp
    stepTurn(turn, action)
    expect(before - turn.state.battlers[1]!.mon.hp).toBe(0)
  })
})
