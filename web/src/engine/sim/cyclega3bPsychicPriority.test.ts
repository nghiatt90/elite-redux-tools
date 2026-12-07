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
// Cycle ga13: the C case has NO split check, so a positive-priority STATUS move
// aimed at an opposing battler is cancelled too (Baby-Doll Eyes, a Prankster
// hazard). `evaluateMoves` must report it blocked and every role rule must skip
// it while another move is available; a USER-target move (Protect) resolves to
// the attacker's own even battler id and stays unblocked.
//
// Fury Cutter on SPECIES_SCYTHER_MEGA has declared priority 0 but real priority > 0:
// ATTACKER slots [Perfectionist, Edgelord, Technician] (species.json), where
// Perfectionist's onPriority gives +1 at power <= 25 (data/v2.65beta/abilityHooks.json)
// and Edgelord's onEntry aliases Cutthroat, setting STATUS4_CUTTHROAT, which gives
// keen-edge moves +1 (turnOrder.ts getMovePriority; Fury Cutter is sliceBased).
// Both are read through the action's `chosenMove` view, never the declared field.
import { describe, expect, it } from 'vitest'

import { DEFAULT_STAT_STAGE, STAT_ATK, STATUS_FIELD_PSYCHIC_TERRAIN } from './constants'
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

  it('blocks a positive-priority STATUS move aimed at a terrain-affected foe', () => {
    // Baby-Doll Eyes is split STATUS, targets the foe (SELECTED -> slot 1) and has
    // declared priority 1 (data/v2.65beta/moves.json), so the real priority is > 0
    // and every gate holds. CANCELLER_PSYCHIC_TERRAIN (battle_util.c:3542-3549)
    // has no split check, so it must be blocked.
    const s = session(
      [{ species: 'SPECIES_SCYTHER_MEGA', level: 50, moves: ['MOVE_BABY_DOLL_EYES'] }],
      [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])],
    )
    beginTurn(s)
    s.state.field.statuses |= STATUS_FIELD_PSYCHIC_TERRAIN
    const babyDollEyes = evaluateMoves(s, null).find((info) => info.moveId === 'MOVE_BABY_DOLL_EYES')!
    // The precondition: this move clears the priority gate on its own, so only a
    // split guard could keep it unblocked.
    expect(getMovePriority(s.state, 0, babyDollEyes.choice.action.chosenMove!, 1)).toBeGreaterThan(0)
    expect(babyDollEyes.choice.action.chosenMove!.split).toBe('STATUS')
    expect(babyDollEyes.choice.action.target).toBe(1)
    expect(babyDollEyes.blocked).toBe(true)
    expect(babyDollEyes.range).toBeNull()

    const attackStage = () => s.state.battlers[1]!.mon.statStages[STAT_ATK] ?? DEFAULT_STAT_STAGE
    expect(attackStage()).toBe(DEFAULT_STAT_STAGE)
    stepTurn(s, babyDollEyes.choice.action)
    // The canceller stops the move before its effect runs: Attack stays at 6.
    expect(attackStage()).toBe(DEFAULT_STAT_STAGE)

    // Negative: the same position without the terrain lets the effect land.
    const clear = session(
      [{ species: 'SPECIES_SCYTHER_MEGA', level: 50, moves: ['MOVE_BABY_DOLL_EYES'] }],
      [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])],
    )
    beginTurn(clear)
    const landed = evaluateMoves(clear, null).find((info) => info.moveId === 'MOVE_BABY_DOLL_EYES')!
    expect(landed.blocked).toBe(false)
    stepTurn(clear, landed.choice.action)
    expect(clear.state.battlers[1]!.mon.statStages[STAT_ATK] ?? DEFAULT_STAT_STAGE).toBe(
      DEFAULT_STAT_STAGE - 1,
    )
  })

  it('keeps a positive-priority status move that targets the user unblocked (Protect)', () => {
    // GetMoveTarget (battle_util.c:6380-6392) resolves MOVE_TARGET_USER to the
    // attacker, so the C's side comparison fails and the canceller leaves it
    // alone; the choice action's target is the attacker's own even id.
    const s = session(
      [{ species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_PROTECT'] }],
      [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])],
    )
    beginTurn(s)
    s.state.field.statuses |= STATUS_FIELD_PSYCHIC_TERRAIN
    const protect = evaluateMoves(s, null).find((info) => info.moveId === 'MOVE_PROTECT')!
    expect(getMovePriority(s.state, 0, protect.choice.action.chosenMove!, 1)).toBeGreaterThan(0)
    expect(protect.choice.action.target).toBe(0)
    expect(protect.blocked).toBe(false)
  })

  it('a staller skips a blocked priority status move and keeps another move', () => {
    // Prankster gives Thunder Wave (declared priority 0) real priority +1
    // (battle_util.c:3542-3549 via getMovePriority's ability bonus). Under the
    // terrain it is cancelled, so the staller must not return it.
    const staller = (): PlayerMonSpec[] => [
      { species: 'SPECIES_SNORLAX', level: 50, ability: 'ABILITY_PRANKSTER', moves: ['MOVE_THUNDER_WAVE', 'MOVE_TACKLE'] },
    ]
    const s = session(staller(), [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])])
    beginTurn(s)
    s.state.field.statuses |= STATUS_FIELD_PSYCHIC_TERRAIN
    const thunderWave = evaluateMoves(s, null).find((info) => info.moveId === 'MOVE_THUNDER_WAVE')!
    expect(getMovePriority(s.state, 0, thunderWave.choice.action.chosenMove!, 1)).toBeGreaterThan(0)
    expect(thunderWave.blocked).toBe(true)
    expect(moveId(chooseRoleAction(s, 'staller', {}, memory()))).toBe('MOVE_TACKLE')

    // Negative: without the terrain the same staller picks the status move.
    const clear = session(staller(), [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])])
    beginTurn(clear)
    const lands = evaluateMoves(clear, null).find((info) => info.moveId === 'MOVE_THUNDER_WAVE')!
    expect(lands.blocked).toBe(false)
    expect(moveId(chooseRoleAction(clear, 'staller', {}, memory()))).toBe('MOVE_THUNDER_WAVE')
  })

  it('a Prankster lead does not lay Spikes into a terrain-affected foe', () => {
    // MOVE_TARGET_OPPONENTS_FIELD still gives GetMoveTarget an opposing battler
    // (battle_util.c:6380-6392), so a Prankster Spikes is cancelled under the
    // terrain even though it does not target a mon.
    const lead = (): PlayerMonSpec[] => [
      { species: 'SPECIES_SNORLAX', level: 50, ability: 'ABILITY_PRANKSTER', moves: ['MOVE_SPIKES', 'MOVE_TACKLE'] },
    ]
    const s = session(lead(), [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])])
    beginTurn(s)
    s.state.field.statuses |= STATUS_FIELD_PSYCHIC_TERRAIN
    const spikes = evaluateMoves(s, null).find((info) => info.moveId === 'MOVE_SPIKES')!
    expect(getMovePriority(s.state, 0, spikes.choice.action.chosenMove!, 1)).toBeGreaterThan(0)
    expect(spikes.choice.action.target).toBe(1)
    expect(spikes.blocked).toBe(true)
    expect(moveId(chooseRoleAction(s, 'leadHazard', {}, memory()))).not.toBe('MOVE_SPIKES')

    // Negative: without the terrain the hazard goes down.
    const clear = session(lead(), [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])])
    beginTurn(clear)
    const lands = evaluateMoves(clear, null).find((info) => info.moveId === 'MOVE_SPIKES')!
    expect(lands.blocked).toBe(false)
    expect(moveId(chooseRoleAction(clear, 'leadHazard', {}, memory()))).toBe('MOVE_SPIKES')
  })
})
