/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga7f: a foe's Radiance also protects the user's own partner, and a mon
// holding an Ability Shield keeps its abilities against Mold Breaker.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/):
//   battle_util.c:8953-8977  TestImmunityAbilities loops EVERY battler
//                            (`testBattler = (battler + i) % gBattlersCount`),
//                            keeping the attacker, the target, and every living
//                            battler, and gating each ability on
//                            `IsApplyOnFlagAppropriate(battler, testBattler, onImmuneFor)`.
//                            The hook receives the TARGET as `battler`.
//   abilities.cc:190-198     IsApplyOnFlagAppropriate: an opposite-side holder
//                            counts only for APPLY_ON_FOE, and no immunity
//                            ability uses it -- Radiance is APPLY_ON_ANY.
//   abilities.cc:5544-5553   Radiance: onImmune = DARK, onImmuneFor = APPLY_ON_ANY,
//                            breakable = TRUE.
//   abilities.cc:2981-2991   Queenly Majesty: different sides and priority > 0;
//                            onImmuneFor = APPLY_ON_ALLY, so it can never apply to
//                            a FOE of the target.
//   battle_util.c:9253-9261   IsSuppressed returns `!DoesBattlerHaveAbilityShield(battler)`
//                            for both its Mold Breaker and Gastro Acid branches.
//   battle_util.c:6539-6545   DoesBattlerHaveAbilityShield: the holder has the item
//                            (raw hold effect, so Klutz does not matter) and no
//                            STATUS3_EMBARGO.
//
// Draw order is untouched: every assertion is a 0-vs-positive split or a
// full-vs-half comparison, both decided before the random roll.

import { describe, expect, it } from 'vitest'

import { STATUS3_EMBARGO } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn } from './driver/session'
import type { BattleSession } from './driver/session'
import { ourDamageRange } from './driver/policyInputs'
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
    moves: ['MOVE_QUICK_ATTACK', 'MOVE_BITE', 'MOVE_BRUTAL_SWING', 'MOVE_BODY_SLAM'],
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

function singleSession(ability: string): BattleSession {
  const s = createSession({
    data,
    playerParty: buildPlayerParty(
      [{ species: 'SPECIES_RAYQUAZA', level: 50, moves: ['MOVE_BODY_SLAM', 'MOVE_BITE', 'MOVE_QUICK_ATTACK'] }],
      50,
      data,
    ),
    opponentTrainer: opponent([mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])], { forcedDouble: false }),
    rng: createRandomSource(1),
  })
  normalise(s)
  s.state.battlers[0]!.mon.abilities = { ability, innates: [null, null, null] }
  return s
}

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

/** One real double turn with a FOES_AND_ALLY move from battler 0. Returns the HP
 * lost by each of the three other battlers (1, 2, 3). */
function runSpreadTurn(s: BattleSession, moveId: string): Record<number, number> {
  const ids = [1, 2, 3]
  const before = new Map(ids.map((id) => [id, s.state.battlers[id]!.mon.hp]))
  const action = buildMoveAction(s.state, s.data, 0, moveId, s.turnDeps.damage, 1)
  const foeAction = buildMoveAction(s.state, s.data, 1, 'MOVE_CELEBRATE', s.turnDeps.damage)
  const partnerAction = buildMoveAction(s.state, s.data, 2, 'MOVE_CELEBRATE', s.turnDeps.damage)
  const foePartnerAction = buildMoveAction(s.state, s.data, 3, 'MOVE_CELEBRATE', s.turnDeps.damage)
  stepTurn(s, action, foeAction, { 2: partnerAction, 3: foePartnerAction })
  const lost: Record<number, number> = {}
  for (const id of ids) lost[id] = before.get(id)! - s.state.battlers[id]!.mon.hp
  return lost
}

describe('cycle ga7f - Radiance protects every foe of the target', () => {
  it('Brutal Swing is blocked for all three targets when either foe holds Radiance', () => {
    const control = doubleSession('ABILITY_GUTS', 'ABILITY_GUTS')
    const controlLoss = runSpreadTurn(control, 'MOVE_BRUTAL_SWING')
    expect(controlLoss[1]).toBeGreaterThan(0)
    expect(controlLoss[2]).toBeGreaterThan(0)
    expect(controlLoss[3]).toBeGreaterThan(0)

    for (const radianceId of [1, 3]) {
      const s = doubleSession(
        radianceId === 1 ? 'ABILITY_RADIANCE' : 'ABILITY_GUTS',
        radianceId === 3 ? 'ABILITY_RADIANCE' : 'ABILITY_GUTS',
      )
      const loss = runSpreadTurn(s, 'MOVE_BRUTAL_SWING')
      expect(loss[1]).toBe(0)
      expect(loss[2]).toBe(0)
      expect(loss[3]).toBe(0)
    }
  })

  it('Bite at the own partner is blocked by a foe\'s Radiance, and Mold Breaker bypasses it', () => {
    const control = doubleSession('ABILITY_GUTS', 'ABILITY_GUTS')
    expect(ourDamageRange(control, 'MOVE_BITE', 0, 2)!.isImmune).toBe(false)
    expect(runDoubleTurn(control, 'MOVE_BITE', 2)).toBeGreaterThan(0)

    // Battler 3 is a FOE of the target 2; the old attacker-partner-only scan
    // never tested it, so the hit landed.
    const radiance = doubleSession('ABILITY_GUTS', 'ABILITY_RADIANCE')
    expect(ourDamageRange(radiance, 'MOVE_BITE', 0, 2)!.isImmune).toBe(true)
    expect(runDoubleTurn(radiance, 'MOVE_BITE', 2)).toBe(0)

    const fainted = doubleSession('ABILITY_GUTS', 'ABILITY_RADIANCE')
    fainted.state.battlers[3]!.mon.hp = 0
    expect(ourDamageRange(fainted, 'MOVE_BITE', 0, 2)!.isImmune).toBe(false)

    // Radiance is breakable (abilities.cc:5552), so the attacker's Mold Breaker wins.
    const moldBreaker = doubleSession('ABILITY_GUTS', 'ABILITY_RADIANCE')
    moldBreaker.state.battlers[0]!.mon.abilities = { ability: 'ABILITY_MOLD_BREAKER', innates: [null, null, null] }
    expect(ourDamageRange(moldBreaker, 'MOVE_BITE', 0, 2)!.isImmune).toBe(false)
    expect(runDoubleTurn(moldBreaker, 'MOVE_BITE', 2)).toBeGreaterThan(0)
  })

  it('Torment aimed at the own partner is blocked by a foe\'s Radiance', () => {
    const radiance = doubleSession('ABILITY_GUTS', 'ABILITY_RADIANCE')
    expect(blocksStatusMove(radiance.state, 0, 2, 'MOVE_TORMENT', statusDeps(radiance))).toBe(true)

    const control = doubleSession('ABILITY_GUTS', 'ABILITY_GUTS')
    expect(blocksStatusMove(control.state, 0, 2, 'MOVE_TORMENT', statusDeps(control))).toBe(false)
  })

  it('Queenly Majesty on a foe of the target does not block (it is APPLY_ON_ALLY)', () => {
    // Negative case: the target's Foes are scanned with ANY scope only, and
    // Queenly Majesty is APPLY_ON_ALLY (abilities.cc:2990).
    const s = doubleSession('ABILITY_GUTS', 'ABILITY_QUEENLY_MAJESTY')
    expect(ourDamageRange(s, 'MOVE_QUICK_ATTACK', 0, 2)!.isImmune).toBe(false)
    expect(runDoubleTurn(s, 'MOVE_QUICK_ATTACK', 2)).toBeGreaterThan(0)
  })
})

describe('cycle ga7f - Ability Shield stops Mold Breaker', () => {
  it('keeps Queenly Majesty on the target through Mold Breaker', () => {
    const setup = (options: { shield?: boolean; embargo?: boolean }) => {
      const s = doubleSession('ABILITY_QUEENLY_MAJESTY', 'ABILITY_GUTS')
      s.state.battlers[0]!.mon.abilities = { ability: 'ABILITY_MOLD_BREAKER', innates: [null, null, null] }
      if (options.shield) s.state.battlers[1]!.mon.itemId = 'ITEM_ABILITY_SHIELD'
      if (options.embargo) s.state.battlers[1]!.statuses3 |= STATUS3_EMBARGO
      return s
    }

    const bare = setup({})
    expect(ourDamageRange(bare, 'MOVE_QUICK_ATTACK', 0, 1)!.isImmune).toBe(false)
    expect(runDoubleTurn(bare, 'MOVE_QUICK_ATTACK', 1)).toBeGreaterThan(0)

    const shielded = setup({ shield: true })
    expect(ourDamageRange(shielded, 'MOVE_QUICK_ATTACK', 0, 1)!.isImmune).toBe(true)
    expect(runDoubleTurn(shielded, 'MOVE_QUICK_ATTACK', 1)).toBe(0)

    // Embargo switches the shield off (battle_util.c:6544).
    const embargoed = setup({ shield: true, embargo: true })
    expect(ourDamageRange(embargoed, 'MOVE_QUICK_ATTACK', 0, 1)!.isImmune).toBe(false)
    expect(runDoubleTurn(embargoed, 'MOVE_QUICK_ATTACK', 1)).toBeGreaterThan(0)
  })

  it('keeps Queenly Majesty on the target\'s partner through Mold Breaker', () => {
    const setup = (options: { shield?: boolean; embargo?: boolean }) => {
      const s = doubleSession('ABILITY_GUTS', 'ABILITY_QUEENLY_MAJESTY')
      s.state.battlers[0]!.mon.abilities = { ability: 'ABILITY_MOLD_BREAKER', innates: [null, null, null] }
      if (options.shield) s.state.battlers[3]!.mon.itemId = 'ITEM_ABILITY_SHIELD'
      if (options.embargo) s.state.battlers[3]!.statuses3 |= STATUS3_EMBARGO
      return s
    }

    const bare = setup({})
    expect(ourDamageRange(bare, 'MOVE_QUICK_ATTACK', 0, 1)!.isImmune).toBe(false)
    expect(runDoubleTurn(bare, 'MOVE_QUICK_ATTACK', 1)).toBeGreaterThan(0)

    const shielded = setup({ shield: true })
    expect(ourDamageRange(shielded, 'MOVE_QUICK_ATTACK', 0, 1)!.isImmune).toBe(true)
    expect(runDoubleTurn(shielded, 'MOVE_QUICK_ATTACK', 1)).toBe(0)

    const embargoed = setup({ shield: true, embargo: true })
    expect(ourDamageRange(embargoed, 'MOVE_QUICK_ATTACK', 0, 1)!.isImmune).toBe(false)
    expect(runDoubleTurn(embargoed, 'MOVE_QUICK_ATTACK', 1)).toBeGreaterThan(0)
  })

  it('lets Multiscale survive Mold Breaker in singles: about half the damage', () => {
    const s = singleSession('ABILITY_MOLD_BREAKER')
    s.state.battlers[1]!.mon.abilities = { ability: 'ABILITY_MULTISCALE', innates: [null, null, null] }
    const unshielded = ourDamageRange(s, 'MOVE_BODY_SLAM', 0, 1)!
    expect(unshielded.isImmune).toBe(false)
    const full = unshielded.rolls[15]!

    s.state.battlers[1]!.mon.itemId = 'ITEM_ABILITY_SHIELD'
    const shielded = ourDamageRange(s, 'MOVE_BODY_SLAM', 0, 1)!
    expect(shielded.isImmune).toBe(false)
    const half = shielded.rolls[15]!

    expect(full).toBeGreaterThan(0)
    expect(half).toBeGreaterThan(0)
    expect(half).toBeLessThan(full)
    expect(Math.abs(half / full - 0.5)).toBeLessThan(0.05)
  })
})
