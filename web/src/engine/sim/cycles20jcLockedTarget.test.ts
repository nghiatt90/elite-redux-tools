/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle s20jc: a locked battler keeps the target it stored on the charge turn.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/battle_util.c):
//   :217-219  HandleAction_UseMove -- with STATUS2_MULTIPLETURNS or STATUS2_RECHARGE,
//             gCurrentMove = gChosenMove = gLockedMoves[attacker] and
//             gBattlerTarget = gBattleStruct->moveTarget[attacker].
//   :226, :236 both Encore branches store the GetMoveTarget result they derive:
//             `gBattlerTarget = gBattleStruct->moveTarget[gBattlerAttacker] = GetMoveTarget(...)`,
//             so a charge turn reached through Encore leaves a target for :217-219 to read.
//   :154-167  GetChosenMove / GetFullChosenTarget order the turn from the same two values.
// C lines checked (pipeline/.upstream/eliteredux-source/src/battle_main.c):
//   :3642     STATE_BEFORE_ACTION_CHOSEN resets monToSwitchIntoId to PARTY_SIZE for everyone.
//   :3653-3655 a locked battler skips selection entirely (no move menu, no switch, no item,
//             and no Mega request -- mega.toEvolve is set only in the move-chosen branch).
//   :3916     moveTarget is written only when a controller chooses a move, so a locked battler
//             still holds the charge turn's target; the Mega request is set just after it.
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
import { canMegaEvolve } from './formChange'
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

  it('6. a second two-turn move (Fly) also keeps the stored target against a self-targeting choice', () => {    const playerMons: PlayerMonSpec[] = [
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

  // battle_util.c:226 / :236 -- both Encore branches WRITE the target they derive. The player
  // charges Fly (turn 1), releases it (turn 2), then chooses Wish (target USER, battler 0) on
  // turn 3, where a faster foe's Encore reaches the action after selection (battle_util.c:222).
  // The Encore branch makes turn 3 a Fly charge turn; without the store, moveTarget[0] would
  // still hold Wish's 0 and the turn-4 release would resolve against the attacker (battler 0),
  // leaving the foe untouched.
  it('7. an Encore landed after a Wish choice charges Fly against the foe, not its own user', () => {
    const playerMons: PlayerMonSpec[] = [
      { species: 'SPECIES_PIDGEOT', moves: ['MOVE_FLY', 'MOVE_WISH', 'MOVE_TACKLE', 'MOVE_GROWL'] },
      { species: 'SPECIES_MUDKIP', moves: ['MOVE_TACKLE'] },
    ]
    const session = createSession({
      data,
      playerParty: buildPlayerParty(playerMons, 50, data),
      // Speed 200 versus Pidgeot's 101, so the foe's Encore always resolves first.
      opponentTrainer: opponentTrainer([
        trainerMon('SPECIES_REGIELEKI', ['MOVE_ENCORE', 'MOVE_TACKLE'], {
          ability: 'ABILITY_TRANSISTOR',
          nature: 'NATURE_BOLD',
          evs: { hp: 252, atk: 0, def: 252, spatk: 0, spdef: 0, spe: 0 },
        }),
      ]),
      tier: 'elite',
      rng: { random16: () => 0 },
    })

    // Turns 1-2: charge and release Fly, so MOVE_FLY is the last move used.
    stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_FLY'), null)
    stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_FLY'), null)
    expect(session.state.battlers[0]!.lastMove).toBe('MOVE_FLY')
    // The lock is spent: status2 no longer carries the multi-turn flag (the sim leaves
    // lockedMoves[0] populated; lockedMoveOf requires the flag too).
    expect(session.state.battlers[0]!.mon.status2 & STATUS2_MULTIPLETURNS).toBe(0)

    // Turn 3: Wish at selection, Encore from the faster foe at execution.
    const foeEncore = buildMoveAction(session.state, data, 1, 'MOVE_ENCORE')
    stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_WISH'), foeEncore)

    expect(session.state.battlers[0]!.volatiles.encoredMove).toBe('MOVE_FLY')
    expect(session.state.lockedMoves[0]).toBe('MOVE_FLY')
    expect(session.state.battlers[0]!.mon.status2 & STATUS2_MULTIPLETURNS).toBeTruthy()
    // battle_util.c:226 -- the encored charge turn stored the target it derived.
    expect(session.state.moveTarget[0]).toBe(1)

    // Turn 4: the locked release. Wish is chosen again to prove the choice's target is ignored.
    const playerMaxHp = session.state.battlers[0]!.mon.maxHp
    const foeHpBefore = session.state.battlers[1]!.mon.hp
    const turn = stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_WISH'), null)

    expect(session.state.battlers[0]!.mon.hp).toBe(playerMaxHp)
    expect(session.state.battlers[1]!.mon.hp).toBeLessThan(foeHpBefore)
    expect(session.state.battlers[0]!.mon.status2 & STATUS2_MULTIPLETURNS).toBe(0)
    const outcome = turn.outcome.actions.find((a) => a.battlerId === 0)!
    expect(outcome.targetId).toBe(1)
    expect(outcome.targetDamage ?? 0).toBeGreaterThan(0)
  })

  // battle_main.c:3653-3655 -- a locked battler never reaches move selection, and mega.toEvolve
  // is set only in the move-chosen branch just after :3916. So neither the legalChoices early
  // return nor applyLockedMove may hand out a Mega request, even for a Mega-capable mon.
  it('8. a locked turn never carries a Mega request', () => {
    const playerMons: PlayerMonSpec[] = [
      {
        species: 'SPECIES_PIDGEOT',
        item: 'ITEM_PIDGEOTITE',
        moves: ['MOVE_FLY', 'MOVE_WISH', 'MOVE_TACKLE', 'MOVE_GROWL'],
      },
      { species: 'SPECIES_MUDKIP', moves: ['MOVE_TACKLE'] },
    ]
    const session = createSession({
      data,
      playerParty: buildPlayerParty(playerMons, 50, data),
      opponentTrainer: opponentTrainer([trainerMon('SPECIES_TREECKO', ['MOVE_TACKLE'], { ability: 'ABILITY_OVERGROW' })]),
      tier: 'elite',
      rng: { random16: () => 0 },
    })
    expect(canMegaEvolve(session.state, 0, data.dataContext)).toBe(true)

    // The charge turn is chosen without Mega, so the choice's `mega` is simply not set.
    const charge = buildMoveAction(session.state, data, 0, 'MOVE_FLY')
    const chargeWithoutMega: ChosenAction = {
      action: 'USE_MOVE',
      moveToBeUsed: charge.moveToBeUsed,
      chosenMove: charge.chosenMove,
      target: charge.target,
    }
    stepTurn(session, chargeWithoutMega, null)
    expect(session.state.battlers[0]!.mon.status2 & STATUS2_MULTIPLETURNS).toBeTruthy()
    expect(session.state.mega.alreadyEvolved[0]).toBe(false)
    expect(session.state.battlers[0]!.mon.speciesId).toBe('SPECIES_PIDGEOT')

    const choices = legalChoices(session)
    expect(choices).toHaveLength(1)
    expect(choices[0]!.action.action).toBe('USE_MOVE')
    expect(choices[0]!.action.chosenMove?.id).toBe('MOVE_FLY')
    expect(Object.prototype.hasOwnProperty.call(choices[0]!.action, 'mega')).toBe(false)

    // Even a caller that asks for Mega on the locked turn does not evolve.
    const foeHpBefore = session.state.battlers[1]!.mon.hp
    stepTurn(session, { ...choices[0]!.action, mega: true }, null)
    expect(session.state.mega.alreadyEvolved[0]).toBe(false)
    expect(session.state.battlers[0]!.mon.speciesId).toBe('SPECIES_PIDGEOT')
    expect(session.state.mega.toEvolve).toBe(0)
    expect(session.state.battlers[1]!.mon.hp).toBeLessThan(foeHpBefore)
  })
})
