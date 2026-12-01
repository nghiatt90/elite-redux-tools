/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle s20jc: a locked battler keeps the target it stored on the charge turn.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/battle_util.c):
//   :217-219  HandleAction_UseMove -- with STATUS2_MULTIPLETURNS or STATUS2_RECHARGE,
//             gCurrentMove = gChosenMove = gLockedMoves[attacker] and
//             gBattlerTarget = gBattleStruct->moveTarget[attacker].
//   :154-167  GetChosenMove / GetFullChosenTarget order the turn from the same two values.
// C lines checked (pipeline/.upstream/eliteredux-source/src/battle_main.c):
//   :3642     STATE_BEFORE_ACTION_CHOSEN resets monToSwitchIntoId to PARTY_SIZE for everyone.
//   :3653-3655 a locked battler skips selection entirely (no move menu, no switch, no item).
//   :3916     moveTarget is written only when a controller chooses a move, so a locked battler
//             still holds the charge turn's target.
// C lines checked (pipeline/.upstream/eliteredux-source/data/battle_scripts_1.s:5812-5832):
//   Sky Drop turn two; Seismic Toss takes calculatesetdamage, i.e. damage = attacker's level.
//
// Every test drives the lock by actually playing the charge turn through createSession /
// stepTurn; nothing assigns status2 or lockedMoves by hand.
import { describe, expect, it } from 'vitest'

import { PARTY_SIZE, STATUS2_MULTIPLETURNS } from './constants'
import { buildPlayerParty, type PlayerMonSpec } from './driver/buildParty'
import { legalChoices } from './driver/expectimax'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn, type BattleSession } from './driver/session'
import type { ChosenAction } from './turnOrder'

const data = loadSimData()

const trainerMon = (species: string, moves: string[], overrides: Partial<TrainerMonData> = {}): TrainerMonData => ({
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
const trainerParties = (mons: TrainerMonData[]) => ({ ace: mons, elite: mons, hell: mons })
const opponentTrainer = (mons: TrainerMonData[]): TrainerData => ({
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: trainerParties(mons),
})

const PLAYER_MOVES = ['MOVE_SEISMIC_TOSS', 'MOVE_WISH', 'MOVE_TACKLE', 'MOVE_GROWL']

/** The player leads a fast Pidgeot (the locked attacker) with a living Mudkip on the bench;
 * the foe is a slow Mudkip so the charge action always resolves first. */
function buildSession(): BattleSession {
  const playerMons: PlayerMonSpec[] = [
    { species: 'SPECIES_PIDGEOT', moves: PLAYER_MOVES },
    { species: 'SPECIES_MUDKIP', moves: ['MOVE_TACKLE'] },
  ]
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponentTrainer([trainerMon('SPECIES_TREECKO', ['MOVE_TACKLE'], { ability: 'ABILITY_OVERGROW' })]),
    tier: 'elite',
    // An accuracy roll of 0 hits and damage roll 0 is the max roll; the foe is at full HP.
    rng: { random16: () => 0 },
  })
}

/** Turn 1: the player charges Seismic Toss (EFFECT_SKY_DROP) and lifts the foe. The foe's
 * action is null so nothing else moves; the charge turn stores moveTarget[0] = 1
 * (battle_main.c:3916). */
function chargeSeismicToss(session: BattleSession): void {
  stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_SEISMIC_TOSS'), null)
  expect(session.state.battlers[1]!.volatiles.skyDropped).toBe(true)
  expect(session.state.battlers[1]!.volatiles.skyDroppedBy).toBe(0)
  expect(session.state.battlers[0]!.mon.status2 & STATUS2_MULTIPLETURNS).toBeTruthy()
  expect(session.state.lockedMoves[0]).toBe('MOVE_SEISMIC_TOSS')
  expect(session.state.moveTarget[0]).toBe(1)
}

const switchChosenAction: ChosenAction = { action: 'SWITCH', moveToBeUsed: null, chosenMove: null, target: null }

describe('Cycle s20jc: a locked battler keeps its stored target', () => {
  it('1. a self-targeting Wish choice does not redirect the locked Seismic Toss', () => {
    const session = buildSession()
    chargeSeismicToss(session)
    const attackerMaxHp = session.state.battlers[0]!.mon.maxHp
    const foeHpBefore = session.state.battlers[1]!.mon.hp
    const wishPpBefore = session.state.battlers[0]!.mon.pp[1]

    // The policy picks Wish (target USER = battler 0); battle_util.c:217-219 keeps the stored
    // target, so the drop lands on battler 1 for the attacker's level (50).
    const turn = stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_WISH'), null)

    expect(session.state.battlers[1]!.mon.hp).toBe(foeHpBefore - 50)
    expect(session.state.battlers[0]!.mon.hp).toBe(attackerMaxHp)
    expect(session.state.battlers[1]!.volatiles.skyDropped).toBe(false)
    expect(session.state.battlers[0]!.mon.status2 & STATUS2_MULTIPLETURNS).toBe(0)
    expect(session.state.battlers[0]!.mon.pp[1]).toBe(wishPpBefore)
    expect(session.state.field.wishCounter[0]).toBe(0)
    const outcome = turn.outcome.actions.find((a) => a.battlerId === 0)!
    expect(outcome.targetId).toBe(1)
    expect(outcome.targetDamage).toBe(50)
  })

  it('2. a SWITCH choice neither switches nor consumes its pending party slot', () => {
    const session = buildSession()
    chargeSeismicToss(session)
    const foeHpBefore = session.state.battlers[1]!.mon.hp
    // playPolicyBattle writes the SWITCH choice's slot before stepTurn (policyBattle.ts:99).
    session.state.battlers[0]!.monToSwitchIntoId = 1

    const turn = stepTurn(session, switchChosenAction, null)

    expect(session.state.battlers[0]!.mon.speciesId).toBe('SPECIES_PIDGEOT')
    expect(session.state.battlers[0]!.monToSwitchIntoId).toBe(PARTY_SIZE)
    expect(session.state.battlers[1]!.mon.hp).toBe(foeHpBefore - 50)
    expect(session.state.battlers[1]!.volatiles.skyDropped).toBe(false)
    const outcome = turn.outcome.actions.find((a) => a.battlerId === 0)!
    expect(outcome.action).toBe('USE_MOVE')
    expect(outcome.targetDamage).toBe(50)
  })

  it('3. choosing the locked move itself with the attacker as target still hits the stored target', () => {
    const session = buildSession()
    chargeSeismicToss(session)
    const attackerMaxHp = session.state.battlers[0]!.mon.maxHp
    const foeHpBefore = session.state.battlers[1]!.mon.hp

    const misdirected = { ...buildMoveAction(session.state, data, 0, 'MOVE_SEISMIC_TOSS'), target: 0 }
    stepTurn(session, misdirected, null)

    expect(session.state.battlers[1]!.mon.hp).toBe(foeHpBefore - 50)
    expect(session.state.battlers[0]!.mon.hp).toBe(attackerMaxHp)
    expect(session.state.battlers[1]!.volatiles.skyDropped).toBe(false)
  })

  it('4. legalChoices offers exactly the locked move against the stored target', () => {
    const session = buildSession()
    chargeSeismicToss(session)

    const choices = legalChoices(session)
    expect(choices).toHaveLength(1)
    expect(choices[0]!.action.action).toBe('USE_MOVE')
    expect(choices[0]!.action.chosenMove?.id).toBe('MOVE_SEISMIC_TOSS')
    expect(choices[0]!.action.target).toBe(1)
    expect(choices[0]!.switchTo).toBeUndefined()
  })

  it('5. before the charge and after the drop resolves, every move and the switch are legal again', () => {
    const session = buildSession()
    const before = legalChoices(session)
    expect(before.map((c) => (c.action.action === 'USE_MOVE' ? c.action.chosenMove?.id : 'SWITCH'))).toEqual([
      'MOVE_SEISMIC_TOSS',
      'MOVE_WISH',
      'MOVE_TACKLE',
      'MOVE_GROWL',
      'SWITCH',
    ])

    chargeSeismicToss(session)
    stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_WISH'), null)
    expect(session.state.battlers[0]!.mon.status2 & STATUS2_MULTIPLETURNS).toBe(0)

    const after = legalChoices(session)
    expect(after.map((c) => (c.action.action === 'USE_MOVE' ? c.action.chosenMove?.id : 'SWITCH'))).toEqual([
      'MOVE_SEISMIC_TOSS',
      'MOVE_WISH',
      'MOVE_TACKLE',
      'MOVE_GROWL',
      'SWITCH',
    ])
  })

  it('6. a second two-turn move (Fly) also keeps the stored target against a self-targeting choice', () => {
    const playerMons: PlayerMonSpec[] = [
      { species: 'SPECIES_PIDGEOT', moves: ['MOVE_FLY', 'MOVE_WISH', 'MOVE_TACKLE', 'MOVE_GROWL'] },
      { species: 'SPECIES_MUDKIP', moves: ['MOVE_TACKLE'] },
    ]
    const session = createSession({
      data,
      playerParty: buildPlayerParty(playerMons, 50, data),
      opponentTrainer: opponentTrainer([trainerMon('SPECIES_TREECKO', ['MOVE_TACKLE'], { ability: 'ABILITY_OVERGROW' })]),
      tier: 'elite',
      rng: { random16: () => 0 },
    })

    stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_FLY'), null)
    expect(session.state.lockedMoves[0]).toBe('MOVE_FLY')
    expect(session.state.moveTarget[0]).toBe(1)
    const attackerMaxHp = session.state.battlers[0]!.mon.maxHp
    const foeHpBefore = session.state.battlers[1]!.mon.hp
    const wishPpBefore = session.state.battlers[0]!.mon.pp[1]

    const turn = stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_WISH'), null)

    expect(session.state.battlers[1]!.mon.hp).toBeLessThan(foeHpBefore)
    expect(session.state.battlers[0]!.mon.hp).toBe(attackerMaxHp)
    expect(session.state.battlers[0]!.mon.pp[1]).toBe(wishPpBefore)
    expect(session.state.battlers[0]!.mon.status2 & STATUS2_MULTIPLETURNS).toBe(0)
    const outcome = turn.outcome.actions.find((a) => a.battlerId === 0)!
    expect(outcome.targetId).toBe(1)
    expect(outcome.targetDamage ?? 0).toBeGreaterThan(0)
  })
})
