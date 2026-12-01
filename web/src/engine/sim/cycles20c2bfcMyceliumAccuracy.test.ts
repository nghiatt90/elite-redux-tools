/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle s20c2bfc: Mycelium Might never misses in the accuracy bridge.
//
// GetTotalAccuracy returns 101 for the marked attacker before the
// semi-invulnerability / Trepidation checks:
//
//   battle_script_commands.c:1262-1265
//     if (... STATUS3_ALWAYS_HITS ...) return 101;
//     if (... STATUS3_TELEKINESIS ...) return 101;
//     if (B_TOXIC_NEVER_MISS >= GEN_6 && ... EFFECT_TOXIC ...) return 101;
//     if (IsMyceliumMightActive(battlerAtk)) return 101;
//
// and IsMyceliumMightActive is
//
//   battle_main.c:4249
//     return battlerId == gBattlerAttacker && gHitMarker & HITMARKER_MYCELIUM_MIGHT;
//
// which is exactly the sim's (state.myceliumMightMarker, state.myceliumMightBattler)
// pair. accuracyBridge.ts used to hard-wire myceliumMightActive: false; these cases
// pin the derived value and the 101 it produces (status moves, damaging moves,
// before semi-invulnerability, at action boundaries, and only for the marked battler).

import { describe, expect, it } from 'vitest'

import { buildAccuracyInputs } from './accuracyBridge'
import { getTotalAccuracy } from './accuracy'
import { STATUS1_NONE, STATUS1_SLEEP, STATUS3_ON_AIR, hasFlag } from './constants'
import { withMyceliumMightMarker } from './statusEffects'
import { buildPlayerParty, type PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn, type BattleSession } from './driver/session'
import { createRandomSource } from './rng'

const simData = loadSimData()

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

const opponentTrainer = (mons: TrainerMonData[], overrides: Partial<TrainerData> = {}): TrainerData => ({
  ...simData.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: trainerParties(mons),
  ...overrides,
})

function buildSession(
  playerMons: PlayerMonSpec[],
  foeMons: TrainerMonData[],
  overrides: Partial<TrainerData> = {},
  seed = 1,
): BattleSession {
  return createSession({
    data: simData,
    playerParty: buildPlayerParty(playerMons, 50, simData),
    opponentTrainer: opponentTrainer(foeMons, overrides),
    rng: createRandomSource(seed),
  })
}

/** One Snorlax (Normal, innates Self Sufficient / Thick Fat / Gluttony -- none
 * touch accuracy or sleep), ability chosen by the case. */
function player(ability: string, moves: string[]): PlayerMonSpec {
  return { species: 'SPECIES_SNORLAX', level: 50, ability, moves }
}

const FOE = () => [trainerMon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])]

/** Step one turn; every later draw is 99. 99 % 100 = 99 is >= 60 (Hypnosis) and
 * >= 50 (Zap Cannon), so a normal accuracy check MISSES, and it is never >= 101. */
function playOneTurn(session: BattleSession, playerMove: string, foeMove = 'MOVE_CELEBRATE') {
  session.state.rng = { random16: () => 99 }
  return stepTurn(
    session,
    buildMoveAction(session.state, session.data, 0, playerMove),
    buildMoveAction(session.state, session.data, 1, foeMove),
  )
}

function actionOf(result: ReturnType<typeof stepTurn>, battlerId: number) {
  const action = result.outcome.actions.find((a) => a.battlerId === battlerId)
  if (!action) throw new Error(`no action for battler ${battlerId}`)
  return action
}

/** Set the RAW Speed stat on the battler and its party copy (turn order reads
 * mon.rawStats.spe; the party copy stays consistent, as cycles20lItemTurnOrder does). */
function setRawSpeed(session: BattleSession, battlerId: number, spe: number): void {
  session.state.battlers[battlerId]!.mon.rawStats.spe = spe
  const party = session.state.sides[battlerId & 1].party[session.state.battlers[battlerId]!.partyIndex]
  if (party) party.rawStats.spe = spe
}

describe('Cycle s20c2bfc: Mycelium Might accuracy', () => {
  it('1. status move: a Mycelium Might Hypnosis hits at rng 99 (accuracy 101); the control without the ability misses and leaves the foe unstatused', () => {
    const mm = buildSession([player('ABILITY_MYCELIUM_MIGHT', ['MOVE_HYPNOSIS'])], FOE())
    const mmOut = playOneTurn(mm, 'MOVE_HYPNOSIS')
    expect(actionOf(mmOut, 0).missed).toBe(false)
    expect(hasFlag(mm.state.battlers[1]!.mon.status1, STATUS1_SLEEP)).toBe(true)

    const control = buildSession([player('ABILITY_IMMUNITY', ['MOVE_HYPNOSIS'])], FOE())
    const controlOut = playOneTurn(control, 'MOVE_HYPNOSIS')
    expect(actionOf(controlOut, 0).missed).toBe(true)
    expect(control.state.battlers[1]!.mon.status1).toBe(STATUS1_NONE)
  })

  it('2. damaging move: a Mycelium Might Zap Cannon hits at rng 99 and drops the foe HP; the control misses and leaves the HP unchanged', () => {
    const mm = buildSession([player('ABILITY_MYCELIUM_MIGHT', ['MOVE_ZAP_CANNON'])], FOE())
    const hpBefore = mm.state.battlers[1]!.mon.hp
    const mmOut = playOneTurn(mm, 'MOVE_ZAP_CANNON')
    expect(actionOf(mmOut, 0).missed).toBe(false)
    expect(mm.state.battlers[1]!.mon.hp).toBeLessThan(hpBefore)

    const control = buildSession([player('ABILITY_IMMUNITY', ['MOVE_ZAP_CANNON'])], FOE())
    const controlHpBefore = control.state.battlers[1]!.mon.hp
    const controlOut = playOneTurn(control, 'MOVE_ZAP_CANNON')
    expect(actionOf(controlOut, 0).missed).toBe(true)
    expect(control.state.battlers[1]!.mon.hp).toBe(controlHpBefore)
  })

  it('3. order: the foe charges Fly first (airborne when our move resolves); Mycelium Might Hypnosis still hits, the control misses from semi-invulnerability alone (rng 0)', () => {
    // Foe faster, so Fly's charge turn runs before the player's Hypnosis.
    const mm = buildSession([player('ABILITY_MYCELIUM_MIGHT', ['MOVE_HYPNOSIS'])], [
      trainerMon('SPECIES_SNORLAX', ['MOVE_FLY']),
    ])
    setRawSpeed(mm, 0, 20)
    setRawSpeed(mm, 1, 200)
    mm.state.rng = { random16: () => 99 }
    const mmOut = stepTurn(
      mm,
      buildMoveAction(mm.state, mm.data, 0, 'MOVE_HYPNOSIS'),
      buildMoveAction(mm.state, mm.data, 1, 'MOVE_FLY'),
    )
    // Assert the order from the recorded actions: the foe's Fly charge resolved
    // first, so the target was airborne when our move resolved. The ON_AIR bit
    // itself does not survive the turn: a landed STATUS1_SLEEP applies
    // CancelMultiTurnMoves(gEffectBattler) (battle_script_commands.c:2404),
    // which clears the charge. `missed: false` plus the sleep status is the hit.
    expect(mmOut.outcome.actions[0]?.battlerId).toBe(1)
    expect(actionOf(mmOut, 0).missed).toBe(false)
    expect(hasFlag(mm.state.battlers[1]!.mon.status1, STATUS1_SLEEP)).toBe(true)

    // Control: accuracy 0 (ALWAYS_MISSES), so rng 0 hits any nonzero accuracy but
    // never 0 -- the miss can only come from semi-invulnerability.
    const control = buildSession([player('ABILITY_IMMUNITY', ['MOVE_HYPNOSIS'])], [
      trainerMon('SPECIES_SNORLAX', ['MOVE_FLY']),
    ])
    setRawSpeed(control, 0, 20)
    setRawSpeed(control, 1, 200)
    control.state.rng = { random16: () => 0 }
    const controlOut = stepTurn(
      control,
      buildMoveAction(control.state, control.data, 0, 'MOVE_HYPNOSIS'),
      buildMoveAction(control.state, control.data, 1, 'MOVE_FLY'),
    )
    // The miss applies no status, so nothing cancels the charge: the foe is
    // still airborne and its Fly stays locked.
    expect(controlOut.outcome.actions[0]?.battlerId).toBe(1)
    expect(hasFlag(control.state.battlers[1]!.statuses3, STATUS3_ON_AIR)).toBe(true)
    expect(control.state.lockedMoves[1]).toBe('MOVE_FLY')
    expect(actionOf(controlOut, 0).missed).toBe(true)
    expect(control.state.battlers[1]!.mon.status1).toBe(STATUS1_NONE)
  })

  it('4. action boundary: the marker is clear on a fresh session and after the Mycelium Might user moved, so the bridge sees false and accuracy 60', () => {
    const session = buildSession([player('ABILITY_MYCELIUM_MIGHT', ['MOVE_HYPNOSIS'])], FOE())

    // Fresh session: no action has set the marker yet.
    expect(session.state.myceliumMightMarker).toBe(false)
    const fresh = buildAccuracyInputs(session.state, 0, 1, 'MOVE_HYPNOSIS', false, session.turnDeps)
    expect(fresh.inputs.myceliumMightActive).toBe(false)
    expect(getTotalAccuracy(fresh.inputs).accuracy).toBe(60)

    playOneTurn(session, 'MOVE_HYPNOSIS')

    expect(session.state.myceliumMightMarker).toBe(false)
    const after = buildAccuracyInputs(session.state, 0, 1, 'MOVE_HYPNOSIS', false, session.turnDeps)
    expect(after.inputs.myceliumMightActive).toBe(false)
    expect(getTotalAccuracy(after.inputs).accuracy).toBe(60)
  })

  it('5. only the marked attacker: with the marker on battler 0 and both sides holding Mycelium Might, battler 0 gets 101 and battler 1 gets the move accuracy', () => {
    const session = buildSession([player('ABILITY_MYCELIUM_MIGHT', ['MOVE_HYPNOSIS'])], [
      trainerMon('SPECIES_SNORLAX', ['MOVE_HYPNOSIS'], { ability: 'ABILITY_MYCELIUM_MIGHT' }),
    ])
    const marked = withMyceliumMightMarker(session.state, 0, session.turnDeps)
    expect(marked.myceliumMightMarker).toBe(true)
    expect(marked.myceliumMightBattler).toBe(0)

    const markedAttacker = buildAccuracyInputs(marked, 0, 1, 'MOVE_HYPNOSIS', false, session.turnDeps)
    expect(markedAttacker.inputs.myceliumMightActive).toBe(true)
    expect(getTotalAccuracy(markedAttacker.inputs).accuracy).toBe(101)

    // The foe also holds Mycelium Might but is NOT gBattlerAttacker for this action.
    const unmarkedAttacker = buildAccuracyInputs(marked, 1, 0, 'MOVE_HYPNOSIS', false, session.turnDeps)
    expect(unmarkedAttacker.inputs.myceliumMightActive).toBe(false)
    expect(getTotalAccuracy(unmarkedAttacker.inputs).accuracy).toBe(60)
  })

  it('6. gap gone: the bridge reports no myceliumMightActive structural gap', () => {
    const session = buildSession([player('ABILITY_MYCELIUM_MIGHT', ['MOVE_HYPNOSIS'])], FOE())
    const built = buildAccuracyInputs(session.state, 0, 1, 'MOVE_HYPNOSIS', false, session.turnDeps)
    expect(built.gaps.some((gap) => gap.field === 'myceliumMightActive')).toBe(false)
  })
})
