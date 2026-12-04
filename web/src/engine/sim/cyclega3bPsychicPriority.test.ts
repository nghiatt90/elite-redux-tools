/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga3b: role policy must not pick a move CANCELLER_PSYCHIC_TERRAIN stops.
//
// src/battle_util.c:3542-3549 cancels an opposing move before it deals damage when
// all of these hold: the target is affected by STATUS_FIELD_PSYCHIC_TERRAIN
// (IsBattlerTerrainAffected, battle_util.c:4901-4929), the attacker is not processing
// extra attacks, GetChosenMovePriority(attacker, target) > 0 and the two battlers are
// on opposite sides. A cancelled damaging move therefore deals no damage, and
// `evaluateMoves` must rank it as such (`range: null`, `blocked: true`).
//
// Fury Cutter on SPECIES_SCYTHER_MEGA has declared priority 0 but real priority > 0:
// ATTACKER slots [Perfectionist, Edgelord, Technician] (species.json), where
// Perfectionist's onPriority gives +1 at power <= 25 (data/v2.65beta/abilityHooks.json)
// and Edgelord's onEntry aliases Cutthroat, setting STATUS4_CUTTHROAT, which gives
// keen-edge moves +1 (turnOrder.ts getMovePriority; Fury Cutter is sliceBased).
// Both are read through the action's `chosenMove` view, never the declared field.
import { describe, expect, it } from 'vitest'

import { STATUS_FIELD_PSYCHIC_TERRAIN } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import type { PlayerChoice } from './driver/expectimax'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { ourDamageRange } from './driver/policyInputs'
import type { RoleMemory } from './driver/rolePolicy'
import {
  accuracyWeightedDamage,
  chooseRoleAction,
  evaluateMoves,
  meanRoll,
} from './driver/rolePolicy'
import type { BattleSession } from './driver/session'
import { beginTurn, createSession, stepTurn } from './driver/session'
import { createRandomSource } from './rng'
import type { BattleState } from './state'
import { getMovePriority } from './turnOrder'

const data = loadSimData()

const mon = (species: string, moves: string[]): TrainerMonData => ({
  species,
  item: 'ITEM_NONE',
  nature: 'NATURE_HARDY',
  ability: 'ABILITY_GUTS',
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

function session(
  playerMons: PlayerMonSpec[],
  foeMons: TrainerMonData[],
  overrides: Partial<TrainerData> = {},
): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons, overrides),
    rng: createRandomSource(1),
  })
}

/** Writes a patch on both copies of a party slot (the active battler's mon and
 * the party mon), the shape a fixture needs for HP overrides. */
function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

const memory = (): RoleMemory => ({ turn: 0, lastMove: null })

const moveId = (choice: PlayerChoice): string | null =>
  choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? null

/** The Scyther Mega under test: Fury Cutter first (real priority > 0), then Tackle
 * (priority 0, unblocked). Technician + Perfectionist + Edgelord are its innates. */
const SCYTHER: PlayerMonSpec = {
  species: 'SPECIES_SCYTHER_MEGA',
  level: 50,
  moves: ['MOVE_FURY_CUTTER', 'MOVE_TACKLE'],
}

const playerOne = (): PlayerMonSpec[] => [SCYTHER]

const furyOf = (s: BattleSession, targetSlot: number | null) =>
  evaluateMoves(s, targetSlot).find((info) => info.moveId === 'MOVE_FURY_CUTTER')!

describe('cycle ga3b - Psychic Terrain blocks the role policy pick', () => {
  it('precondition: Fury Cutter has declared priority 0 but real priority > 0', () => {
    // Perfectionist (+1, power 20 <= 25) and Edgelord via Cutthroat (+1, sliceBased)
    // are both live on Scyther Mega, so the chosenMove view reports > 0 while
    // moves.json declares 0.
    const s = session(playerOne(), [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])])
    const fury = furyOf(s, null)
    expect(s.data.dataContext.move('MOVE_FURY_CUTTER')?.priority).toBe(0)
    expect(fury.priority).toBe(0)
    expect(getMovePriority(s.state, 0, fury.choice.action.chosenMove!, 1)).toBeGreaterThan(0)
  })

  it('picks the unblocked move under terrain + grounded foe, and it deals damage', () => {
    const s = session(playerOne(), [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])])
    beginTurn(s)
    s.state.field.statuses |= STATUS_FIELD_PSYCHIC_TERRAIN
    const fury = furyOf(s, null)
    expect(fury.blocked).toBe(true)
    expect(fury.range).toBeNull()
    const choice = chooseRoleAction(s, 'attacker', {}, memory())
    expect(moveId(choice)).toBe('MOVE_TACKLE')

    const foeHpBefore = s.state.battlers[1]!.mon.hp
    stepTurn(s, choice.action)
    expect(s.state.battlers[1]!.mon.hp).toBeLessThan(foeHpBefore)
  })

  it('picks Fury Cutter without terrain (today\'s pick)', () => {
    const s = session(playerOne(), [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])])
    beginTurn(s)
    const fury = furyOf(s, null)
    expect(fury.blocked).toBe(false)
    // Fury Cutter outranks Tackle on accuracy-weighted damage against a grounded,
    // neutral target (Technician + STAB on a triple kick).
    const tackle = evaluateMoves(s, null).find((info) => info.moveId === 'MOVE_TACKLE')!
    expect(accuracyWeightedDamage(fury)).toBeGreaterThan(accuracyWeightedDamage(tackle))
    expect(meanRoll(ourDamageRange(s, 'MOVE_FURY_CUTTER', 0, 1)!)).toBeGreaterThan(0)
    expect(moveId(chooseRoleAction(s, 'attacker', {}, memory()))).toBe('MOVE_FURY_CUTTER')
  })

  it('picks Fury Cutter under terrain when the foe is not grounded', () => {
    const s = session(playerOne(), [mon('SPECIES_SKARMORY', ['MOVE_CELEBRATE'])])
    beginTurn(s)
    s.state.field.statuses |= STATUS_FIELD_PSYCHIC_TERRAIN
    const fury = furyOf(s, null)
    expect(fury.blocked).toBe(false)
    expect(moveId(chooseRoleAction(s, 'attacker', {}, memory()))).toBe('MOVE_FURY_CUTTER')
  })

  it('does not take the blocked Fury Cutter as the KO', () => {
    const s = session(playerOne(), [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])])
    beginTurn(s)
    s.state.field.statuses |= STATUS_FIELD_PSYCHIC_TERRAIN
    patchMon(s.state, 1, 0, { hp: 1 })
    expect(furyOf(s, null).range).toBeNull()
    const choice = chooseRoleAction(s, 'attacker', {}, memory())
    expect(moveId(choice)).not.toBe('MOVE_FURY_CUTTER')
    expect(moveId(choice)).toBe('MOVE_TACKLE')
  })

  it('reads the substituted switch-in for targetSlot (grounded and ungrounded)', () => {
    // Ungrounded active foe, grounded reserve: slot 1 blocks, null does not.
    const ungroundedActive = session(
      playerOne(),
      [mon('SPECIES_SKARMORY', ['MOVE_CELEBRATE']), mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])],
    )
    beginTurn(ungroundedActive)
    ungroundedActive.state.field.statuses |= STATUS_FIELD_PSYCHIC_TERRAIN
    expect(furyOf(ungroundedActive, 1).blocked).toBe(true)
    expect(furyOf(ungroundedActive, null).blocked).toBe(false)

    // Grounded active foe, ungrounded reserve: slot 1 does not block.
    const groundedActive = session(
      playerOne(),
      [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE']), mon('SPECIES_SKARMORY', ['MOVE_CELEBRATE'])],
    )
    beginTurn(groundedActive)
    groundedActive.state.field.statuses |= STATUS_FIELD_PSYCHIC_TERRAIN
    expect(furyOf(groundedActive, 1).blocked).toBe(false)
  })

  it('never blocks a status move', () => {
    // Baby-Doll Eyes is split STATUS, targets the foe (SELECTED -> slot 1) and has
    // declared priority 1 (data/v2.65beta/moves.json), so the real priority is > 0
    // and every gate except the split check holds. If the `move.split === 'STATUS'`
    // guard were removed, the canceller would wrongly block it and this would fail.
    const s = session(
      [{ species: 'SPECIES_SCYTHER_MEGA', level: 50, moves: ['MOVE_BABY_DOLL_EYES'] }],
      [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])],
    )
    beginTurn(s)
    s.state.field.statuses |= STATUS_FIELD_PSYCHIC_TERRAIN
    const babyDollEyes = evaluateMoves(s, null).find((info) => info.moveId === 'MOVE_BABY_DOLL_EYES')!
    // The precondition: this move really does clear the priority gate on its own,
    // so only the split check keeps it unblocked.
    expect(getMovePriority(s.state, 0, babyDollEyes.choice.action.chosenMove!, 1)).toBeGreaterThan(0)
    expect(babyDollEyes.choice.action.chosenMove!.split).toBe('STATUS')
    expect(babyDollEyes.choice.action.target).toBe(1)
    expect(babyDollEyes.blocked).toBe(false)
  })
})
