/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// A full-HP foe holding an unused Focus Sash is not a guaranteed one-hit KO.
//
// `guaranteedKoMoves` compares the lowest damage roll with the target's HP;
// the Sash rule (turn.ts:2103, HOLD_EFFECT_FOCUS_SASH; AI check
// aiCheckViability.ts:645) keeps the target alive at 1 HP, so the `ko` tag must
// not fire against a full-HP Sash holder.
import { describe, expect, it } from 'vitest'

import { aiDamageRolls } from '../ai/aiCalcDamage'
import type { PlayerMonSpec } from './buildParty'
import { buildPlayerParty } from './buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './loadSimData'
import type { PolicyTraceEntry } from './policyBattle'
import { ourDamageRange } from './policyInputs'
import type { RoleMemory } from './rolePolicy'
import { chooseRoleAction, highestRoll, readPredictions } from './rolePolicy'
import { foeSashHolds, ourSashHolds } from './sashGuard'
import type { BattleSession } from './session'
import { aiDamageDepsFor, beginTurn, createSession } from './session'
import { createRandomSource } from '../rng'
import type { BattleState } from '../state'

const data = loadSimData()

const mon = (species: string, moves: string[], overrides: Partial<TrainerMonData> = {}): TrainerMonData => ({
  species,
  item: 'ITEM_NONE',
  nature: 'NATURE_HARDY',
  ability: 'ABILITY_GUTS',
  evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
  moves,
  ironPill: false,
  hiddenPowerType: 'TYPE_NORMAL',
  ...overrides,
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

/** Writes a patch on both copies of a party slot (the active battler's mon and
 * the party mon). */
function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

const memory = (): RoleMemory => ({ turn: 0, lastMove: null })

const foeCacturne = (item: string): TrainerMonData =>
  mon('SPECIES_CACTURNE', ['MOVE_NEEDLE_ARM', 'MOVE_SUCKER_PUNCH'], {
    item,
    ability: 'ABILITY_SAND_RUSH',
  })

/** Level 16 Snorlax against the level 16 full-HP Cacturne (opponent level
 * follows the player's highest level): our attacker's Sp. Atk is raised so
 * Flamethrower's lowest roll exceeds the foe's HP. */
function sashPosition(item: string): BattleSession {
  const s = session([{ species: 'SPECIES_SNORLAX', level: 16, moves: ['MOVE_FLAMETHROWER', 'MOVE_TACKLE'] }], [
    foeCacturne(item),
  ])
  const lead = s.state.battlers[0]!
  patchMon(s.state, 0, 0, { rawStats: { ...lead.mon.rawStats, spatk: 500 } })
  return s
}

/** Level 16 Snorlax with Double Hit against the level 16 full-HP Cacturne
 * (opponent level follows the player's highest level): our attacker's Attack
 * is raised so Double Hit's lowest total roll reaches the foe's HP. */
function multiHitSashPosition(item: string): BattleSession {
  const s = session(
    [{ species: 'SPECIES_SNORLAX', level: 16, moves: ['MOVE_DOUBLE_HIT', 'MOVE_TACKLE'] }],
    [foeCacturne(item)],
  )
  const lead = s.state.battlers[0]!
  patchMon(s.state, 0, 0, { rawStats: { ...lead.mon.rawStats, atk: 500 } })
  return s
}

function beginAndDecide(s: BattleSession): PolicyTraceEntry[] {
  beginTurn(s)
  const trace: PolicyTraceEntry[] = []
  chooseRoleAction(s, 'attacker', {}, memory(), trace)
  return trace
}

describe('sashGuard - a full-HP Focus Sash foe is not a guaranteed KO', () => {
  it('foeSashHolds is true for a full-HP Focus Sash holder, false without the item or below full HP', () => {
    const s = sashPosition('ITEM_FOCUS_SASH')
    const foe = s.state.battlers[1]!
    expect(foeSashHolds(s, foe.mon.hp)).toBe(true)

    // Negative case: the item is gone (used or absent).
    const noItem = sashPosition('ITEM_FOCUS_SASH')
    patchMon(noItem.state, 1, 0, { itemId: null })
    expect(foeSashHolds(noItem, noItem.state.battlers[1]!.mon.hp)).toBe(false)

    // Negative case: the foe is not at full HP.
    const hurt = sashPosition('ITEM_FOCUS_SASH')
    const maxHp = hurt.state.battlers[1]!.mon.maxHp
    const hurtHp = maxHp - 1
    patchMon(hurt.state, 1, 0, { hp: hurtHp })
    expect(foeSashHolds(hurt, hurtHp)).toBe(false)
  })

  it('attacker does not tag a guaranteed KO against a full-HP Sash holder, but does without the item', () => {
    const s = sashPosition('ITEM_FOCUS_SASH')
    const foe = s.state.battlers[1]!
    const range = ourDamageRange(s, 'MOVE_FLAMETHROWER', 0, 1)!
    const rolls = range.totalRolls ?? range.rolls
    expect(rolls[0]!).toBeGreaterThan(foe.mon.hp)

    const sashTags = beginAndDecide(s)[0]!.tags
    expect(sashTags).not.toContain('ko')

    const bare = sashPosition('ITEM_NONE')
    const bareRange = ourDamageRange(bare, 'MOVE_FLAMETHROWER', 0, 1)!
    expect((bareRange.totalRolls ?? bareRange.rolls)[0]!).toBeGreaterThan(bare.state.battlers[1]!.mon.hp)
    const bareTags = beginAndDecide(bare)[0]!.tags
    expect(bareTags).toContain('ko')
  })

  it('attacker tags a guaranteed KO with our multi-hit move through a full-HP Sash holder', () => {
    const s = multiHitSashPosition('ITEM_FOCUS_SASH')
    const foe = s.state.battlers[1]!
    const range = ourDamageRange(s, 'MOVE_DOUBLE_HIT', 0, 1)!
    expect(range.totalRolls).not.toBeNull()
    expect(range.totalRolls![0]!).toBeGreaterThanOrEqual(foe.mon.hp)
    expect(foeSashHolds(s, foe.mon.hp)).toBe(true)

    const sashTags = beginAndDecide(s)[0]!.tags
    expect(sashTags).toContain('ko')

    // Negative case: a single-hit move that reaches the same HP is still not a
    // guaranteed KO against the Sash.
    const single = sashPosition('ITEM_FOCUS_SASH')
    const singleRange = ourDamageRange(single, 'MOVE_FLAMETHROWER', 0, 1)!
    expect(singleRange.totalRolls).toBeNull()
    expect(singleRange.rolls[0]!).toBeGreaterThan(single.state.battlers[1]!.mon.hp)
    expect(beginAndDecide(single)[0]!.tags).not.toContain('ko')
  })
})

describe('sashGuard - a full-HP Sturdy or Immovable Object foe is not a guaranteed KO', () => {
  const foeAbilityPosition = (foeAbility: string, ourAbility?: string): BattleSession =>
    session(
      [
        {
          species: 'SPECIES_SNORLAX',
          level: 16,
          ...(ourAbility ? { ability: ourAbility } : {}),
          moves: ['MOVE_FLAMETHROWER', 'MOVE_TACKLE'],
        },
      ],
      [mon('SPECIES_CACTURNE', ['MOVE_NEEDLE_ARM', 'MOVE_SUCKER_PUNCH'], { ability: foeAbility })],
    )

  it('foeSashHolds is true for a full-HP Sturdy foe, false below full HP or under Mold Breaker', () => {
    const sturdy = foeAbilityPosition('ABILITY_STURDY')
    expect(foeSashHolds(sturdy, sturdy.state.battlers[1]!.mon.hp)).toBe(true)

    // Negative case: the foe is not at full HP.
    const hurt = foeAbilityPosition('ABILITY_STURDY')
    const maxHp = hurt.state.battlers[1]!.mon.maxHp
    patchMon(hurt.state, 1, 0, { hp: maxHp - 1 })
    expect(foeSashHolds(hurt, maxHp - 1)).toBe(false)

    // Negative case: our active Mold Breaker breaks Sturdy.
    const mold = foeAbilityPosition('ABILITY_STURDY', 'ABILITY_MOLD_BREAKER')
    expect(foeSashHolds(mold, mold.state.battlers[1]!.mon.hp)).toBe(false)
  })

  it('foeSashHolds is true for a full-HP Immovable Object foe even with our Mold Breaker', () => {
    const s = foeAbilityPosition('ABILITY_IMMOVABLE_OBJECT', 'ABILITY_MOLD_BREAKER')
    expect(foeSashHolds(s, s.state.battlers[1]!.mon.hp)).toBe(true)

    // Negative case: without Sturdy / Immovable Object and no Sash item.
    const bare = foeAbilityPosition('ABILITY_SAND_RUSH', 'ABILITY_MOLD_BREAKER')
    expect(foeSashHolds(bare, bare.state.battlers[1]!.mon.hp)).toBe(false)
  })
})

/** Level 5 Snorlax against a level 5 Cacturne whose Attack is raised so
 * Needle Arm's highest roll exceeds our HP. */
function ourSashPosition(item: string): BattleSession {
  const s = session([{ species: 'SPECIES_SNORLAX', level: 5, item, moves: ['MOVE_TACKLE'] }], [
    mon('SPECIES_CACTURNE', ['MOVE_NEEDLE_ARM'], { ability: 'ABILITY_SAND_RUSH' }),
  ])
  const foe = s.state.battlers[1]!
  patchMon(s.state, 1, 0, { rawStats: { ...foe.mon.rawStats, atk: 500 } })
  return s
}

/** Level 5 Snorlax against a level 5 Cacturne whose Attack is raised so
 * Double Hit's highest total roll exceeds our HP. */
function ourMultiHitSashPosition(item: string): BattleSession {
  const s = session([{ species: 'SPECIES_SNORLAX', level: 5, item, moves: ['MOVE_TACKLE'] }], [
    mon('SPECIES_CACTURNE', ['MOVE_DOUBLE_HIT'], { ability: 'ABILITY_SAND_RUSH' }),
  ])
  const foe = s.state.battlers[1]!
  patchMon(s.state, 1, 0, { rawStats: { ...foe.mon.rawStats, atk: 500 } })
  return s
}

describe('ourSashHolds - a full-HP Focus Sash holder on our side is not KO-threatened', () => {
  it('ourSashHolds is true for a full-HP battler 0 with Focus Sash, false below full HP or without the item', () => {
    const s = ourSashPosition('ITEM_FOCUS_SASH')
    expect(ourSashHolds(s)).toBe(true)

    // Negative case: not at full HP.
    const hurt = ourSashPosition('ITEM_FOCUS_SASH')
    const maxHp = hurt.state.battlers[0]!.mon.maxHp
    patchMon(hurt.state, 0, 0, { hp: maxHp - 1 })
    expect(ourSashHolds(hurt)).toBe(false)

    // Negative case: no item.
    const bare = ourSashPosition('ITEM_NONE')
    expect(ourSashHolds(bare)).toBe(false)
  })

  it('readPredictions does not set koThreat against a full-HP Sash holder, but does without it or below full HP', () => {
    const threatOf = (s: BattleSession): boolean => {
      const view = readPredictions(s, 100)
      expect(view.predictedMoveId).not.toBeNull()
      const deps = aiDamageDepsFor(s.data, s.state, s.inverseBattle)
      const range = aiDamageRolls(s.state, view.predictedMoveId!, 1, 0, deps)
      expect(range).not.toBeNull()
      expect(highestRoll(range!)).toBeGreaterThanOrEqual(s.state.battlers[0]!.mon.hp)
      return view.koThreat
    }

    // No item: the predicted hit reaches our HP, so it is a KO threat.
    expect(threatOf(ourSashPosition('ITEM_NONE'))).toBe(true)

    // Full-HP Focus Sash: the same hit is not a KO threat.
    expect(threatOf(ourSashPosition('ITEM_FOCUS_SASH'))).toBe(false)

    // Negative case: the Sash holder at maxHp-1 is threatened again.
    const hurt = ourSashPosition('ITEM_FOCUS_SASH')
    const maxHp = hurt.state.battlers[0]!.mon.maxHp
    patchMon(hurt.state, 0, 0, { hp: maxHp - 1 })
    expect(threatOf(hurt)).toBe(true)
  })

  it('ourSashHolds is true for a full-HP battler 0 with Sturdy, false below full HP or under Mold Breaker', () => {
    const sturdy = (ourAbility: string, foeAbility = 'ABILITY_SAND_RUSH'): BattleSession =>
      session(
        [{ species: 'SPECIES_SNORLAX', level: 5, ability: ourAbility, moves: ['MOVE_TACKLE'] }],
        [mon('SPECIES_CACTURNE', ['MOVE_NEEDLE_ARM'], { ability: foeAbility })],
      )

    const s = sturdy('ABILITY_STURDY')
    expect(ourSashHolds(s)).toBe(true)

    // Negative case: not at full HP.
    const hurt = sturdy('ABILITY_STURDY')
    const maxHp = hurt.state.battlers[0]!.mon.maxHp
    patchMon(hurt.state, 0, 0, { hp: maxHp - 1 })
    expect(ourSashHolds(hurt)).toBe(false)

    // Negative case: the foe's Mold Breaker breaks Sturdy.
    expect(ourSashHolds(sturdy('ABILITY_STURDY', 'ABILITY_MOLD_BREAKER'))).toBe(false)
  })

  it('readPredictions sets koThreat when a predicted multi-hit move totals a KO through our full-HP Sash', () => {
    const s = ourMultiHitSashPosition('ITEM_FOCUS_SASH')
    const view = readPredictions(s, 100)
    expect(view.predictedMoveId).toBe('MOVE_DOUBLE_HIT')
    const deps = aiDamageDepsFor(s.data, s.state, s.inverseBattle)
    const range = aiDamageRolls(s.state, view.predictedMoveId!, 1, 0, deps)
    expect(range).not.toBeNull()
    expect(range!.totalRolls).not.toBeNull()
    expect(highestRoll(range!)).toBeGreaterThanOrEqual(s.state.battlers[0]!.mon.hp)
    expect(view.koThreat).toBe(true)
  })
})
