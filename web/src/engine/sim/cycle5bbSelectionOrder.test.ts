/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle pl1217al (pl1217am): doubles AI scores every battler's moves before any
// switch check.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/):
//   battle_main.c:3629       `for (gActiveBattler = 0; gActiveBattler < gBattlersCount; gActiveBattler++)`
//   battle_main.c:3632-3639  STATE_TURN_START_RECORD -> ComputeBattleAiScores(gActiveBattler)
//                            for every AI-controlled battler, before action choice.
//   battle_main.c:3641-3642  STATE_BEFORE_ACTION_CHOSEN (monToSwitchIntoId reset, action choice).
//   battle_controller_opponent.c:1557-1561 OpponentHandleChooseAction -> AI_TrySwitchOrUseItem.
//   battle_ai_switch_items.c:242-245 FindMonThatAbsorbsOpponentsMove skips the party slot
//                            queued in the partner's monToSwitchIntoId.

import { describe, expect, it } from 'vitest'

import { loadSimData } from './driver/loadSimData'
import { buildPlayerParty } from './driver/buildParty'
import { beginTurn, buildMoveAction, createSession, stepTurn } from './driver/session'
import { selectDoublesActions } from './driver/doublesSelectionOrder'
import { chooseAiAction, decideAiAction, scoreAiAction } from './ai/chooseAiAction'
import { createRandomSource } from './rng'
import type { BattleSession } from './driver/session'
import type { RandomSource } from './state'
import { PARTY_SIZE, STATUS3_PERISH_SONG } from './constants'

const data = loadSimData()
// Tate & Liza is the forced-double case: trainers.json sets forcedDouble true and
// the elite tier holds six mons, so the four-battler roster has a reserve.
const tateAndLiza = data.trainersById.get('TRAINER_TATE_AND_LIZA_1')!
const trainerA = data.trainersById.get('TRAINER_SAWYER_1')!

const PLAYER_SPECS = [
  { species: 'SPECIES_TYRANITAR', level: 50, moves: ['MOVE_TACKLE'] },
  { species: 'SPECIES_METAGROSS', level: 50, moves: ['MOVE_TACKLE'] },
  { species: 'SPECIES_SWAMPERT', level: 50, moves: ['MOVE_TACKLE'] },
]

function playerParty() {
  return buildPlayerParty(PLAYER_SPECS, 50, data)
}

function recording(seed: number): { rng: RandomSource; values: number[] } {
  const base = createRandomSource(seed)
  const values: number[] = []
  return {
    rng: {
      random16(): number {
        const value = base.random16()
        values.push(value)
        return value
      },
    },
    values,
  }
}

/** Clear status/items/abilities/flinch state and set every battler to one move.
 * Every battler stays alive so all four action slots are reached. */
function normalise(session: BattleSession): void {
  for (const battler of session.state.battlers) {
    if (!battler) continue
    battler.mon.hp = battler.mon.maxHp = 3000
    battler.mon.status1 = 0
    battler.mon.status2 = 0
    battler.statuses3 = 0
    battler.statuses4 = 0
    battler.mon.itemId = null
    battler.mon.abilities = { ability: 'ABILITY_BLAZE', innates: [null, null, null] }
    battler.mon.moves = ['MOVE_TACKLE', null, null, null]
    battler.mon.pp = [10, 0, 0, 0]
    battler.volatiles.encoredMove = null
    battler.lastLandedMove = null
  }
  for (const side of session.state.sides) {
    for (const mon of side.party) {
      if (!mon) continue
      mon.hp = mon.maxHp = 3000
      mon.status1 = 0
      mon.itemId = null
      mon.abilities = { ability: 'ABILITY_BLAZE', innates: [null, null, null] }
      mon.moves = ['MOVE_TACKLE', null, null, null]
      mon.pp = [10, 0, 0, 0]
    }
  }
}

function makeDouble(seed: number): { session: BattleSession; values: number[]; start: number } {
  const run = recording(seed)
  const session = createSession({
    data,
    playerParty: playerParty(),
    opponentTrainer: tateAndLiza,
    tier: 'elite',
    rng: run.rng,
  })
  normalise(session)
  beginTurn(session)
  return { session, values: run.values, start: run.values.length }
}

function makeSingles(seed: number): { session: BattleSession; values: number[]; start: number } {
  const run = recording(seed)
  const session = createSession({
    data,
    playerParty: playerParty(),
    opponentTrainer: trainerA,
    tier: 'elite',
    rng: run.rng,
  })
  normalise(session)
  beginTurn(session)
  return { session, values: run.values, start: run.values.length }
}

describe('cycle pl1217al: doubles selection order', () => {
  it('1. a 4-battler session without a partner draws score 1, score 3, switch 1, switch 3', () => {
    const SEED = 4242
    /** Give both opponent battlers a super-effective move against a Fire opponent
     * so their decide steps draw (ShouldSwitch's FindMonThatAbsorbs/SE checks)
     * but do not switch. */
    const configure = (session: BattleSession): void => {
      for (const id of [0, 2]) {
        const mon = session.state.battlers[id]!.mon
        mon.types = ['FIRE', 'MYSTERY', 'MYSTERY']
      }
      for (const id of [1, 3]) {
        const mon = session.state.battlers[id]!.mon
        mon.types = ['WATER', 'MYSTERY', 'MYSTERY']
        mon.moves = ['MOVE_WATER_GUN', null, null, null]
        mon.pp = [10, 0, 0, 0]
      }
    }

    const stepped = makeDouble(SEED)
    configure(stepped.session)
    const player0 = buildMoveAction(stepped.session.state, data, 0, 'MOVE_TACKLE', stepped.session.turnDeps.damage)
    const player2 = buildMoveAction(stepped.session.state, data, 2, 'MOVE_TACKLE', stepped.session.turnDeps.damage)
    const step = stepTurn(stepped.session, player0, undefined, { 2: player2 })
    const stepDraws = stepped.values.slice(stepped.start)

    // The replay twin runs the exact steps in the game's order: score 1, score 3,
    // decide 1, decide 3. Record the draw segment after each step.
    const replayTwin = makeDouble(SEED)
    configure(replayTwin.session)
    const score1 = scoreAiAction(replayTwin.session.state, 1, replayTwin.session.chooseAiDeps)
    const afterScore1 = replayTwin.values.slice(replayTwin.start)
    const score3 = scoreAiAction(replayTwin.session.state, 3, replayTwin.session.chooseAiDeps)
    const afterScore3 = replayTwin.values.slice(replayTwin.start)
    const decide1 = decideAiAction(replayTwin.session.state, replayTwin.session.chooseAiDeps, score1)
    const afterDecide1 = replayTwin.values.slice(replayTwin.start)
    const decide3 = decideAiAction(replayTwin.session.state, replayTwin.session.chooseAiDeps, score3, decide1.action)
    const replay = replayTwin.values.slice(replayTwin.start)

    const score1Draws = afterScore1
    const score3Draws = afterScore3.slice(afterScore1.length)
    const switch1Draws = afterDecide1.slice(afterScore3.length)
    const switch3Draws = replay.slice(afterDecide1.length)
    // Every segment draws, so the order is observable in the recorded stream.
    expect(score1Draws.length).toBeGreaterThan(0)
    expect(score3Draws.length).toBeGreaterThan(0)
    expect(switch1Draws.length).toBeGreaterThan(0)
    expect(switch3Draws.length).toBeGreaterThan(0)
    // A fresh score-1-only twin draws exactly the first segment.
    const score1Twin = makeDouble(SEED)
    configure(score1Twin.session)
    scoreAiAction(score1Twin.session.state, 1, score1Twin.session.chooseAiDeps)
    expect(score1Twin.values.slice(score1Twin.start)).toEqual(score1Draws)

    // stepTurn draws the replay sequence first (executeTurn's own draws follow).
    expect(stepDraws.slice(0, replay.length)).toEqual(replay)
    expect([...score1Draws, ...score3Draws, ...switch1Draws, ...switch3Draws]).toEqual(replay)

    // The decide actions are moves (no switch/replacement interleaving), and the
    // actions stepTurn chose match the replay's.
    expect(decide1.action.action).toBe('USE_MOVE')
    expect(decide3.action.action).toBe('USE_MOVE')
    expect(step.chosenActions[1]?.action).toBe(decide1.action.action)
    expect(step.chosenActions[3]?.action).toBe(decide3.action.action)
    if (step.chosenActions[1]?.action === 'USE_MOVE' && decide1.action.action === 'USE_MOVE') {
      expect(step.chosenActions[1].chosenMove?.id).toBe(decide1.action.chosenMove?.id)
    }
    if (step.chosenActions[3]?.action === 'USE_MOVE' && decide3.action.action === 'USE_MOVE') {
      expect(step.chosenActions[3].chosenMove?.id).toBe(decide3.action.chosenMove?.id)
    }

    // Negative case: the old interleaved order (chooseAiAction(1) = score1+decide1,
    // then chooseAiAction(3) = score3+decide3) does NOT reproduce stepTurn's draws
    // when the decide-1 draws are visible as a boundary.
    const oldOrder = makeDouble(SEED)
    configure(oldOrder.session)
    chooseAiAction(oldOrder.session.state, 1, oldOrder.session.chooseAiDeps)
    const old3 = chooseAiAction(oldOrder.session.state, 3, oldOrder.session.chooseAiDeps)
    expect(old3.action.action).toBe('USE_MOVE')
    if (old3.action.action === 'USE_MOVE') {
      // score3 now receives the draws that old order handed to decide1's switch
      // check, so battler 3's target tie-break lands differently: the recorded
      // source proves stepTurn followed score1 -> score3 -> switch1 -> switch3.
      expect(old3.action.target).not.toBe(decide3.action.target)
    }
    expect(step.chosenActions[3]?.target).toBe(decide3.action.target)
  })

  it('2. battler 1 switches to party slot 2 and battler 3 never picks slot 2', () => {
    const SEED = 17
    const setup = (): BattleSession => {
      const run = recording(SEED)
      const session = createSession({
        data,
        playerParty: playerParty(),
        opponentTrainer: tateAndLiza,
        tier: 'elite',
        rng: run.rng,
      })
      normalise(session)
      // Both opposing battlers want to switch (ShouldSwitchIfPerishSong, no RNG).
      for (const id of [1, 3]) {
        const battler = session.state.battlers[id]!
        battler.statuses3 = STATUS3_PERISH_SONG
        battler.volatiles.perishSongTimer = 0
      }
      // Only reserve slots 2 and 3 are alive (4, 5 are empty).
      const party = session.state.sides[1].party
      for (let i = 4; i < PARTY_SIZE; i++) {
        if (party[i]) {
          party[i]!.hp = 0
          party[i]!.speciesId = null
        }
      }
      // Player battlers are Fire, so both reserve candidates are evaluated against Fire.
      for (const id of [0, 2]) {
        session.state.battlers[id]!.mon.types = ['FIRE', 'MYSTERY', 'MYSTERY']
      }
      // Slot 2 is Water with a super-effective Water Gun vs the Fire foes; slot 3
      // is Normal with Tackle and is never the first choice.
      party[2]!.speciesId = 'SPECIES_MUDKIP'
      party[2]!.hp = party[2]!.maxHp = 3000
      party[2]!.types = ['WATER', 'MYSTERY', 'MYSTERY']
      party[2]!.moves = ['MOVE_WATER_GUN', null, null, null]
      party[2]!.pp = [10, 0, 0, 0]
      party[2]!.abilities = { ability: 'ABILITY_BLAZE', innates: [null, null, null] }
      party[3]!.speciesId = 'SPECIES_MUDKIP'
      party[3]!.hp = party[3]!.maxHp = 3000
      party[3]!.types = ['NORMAL', 'MYSTERY', 'MYSTERY']
      party[3]!.moves = ['MOVE_TACKLE', null, null, null]
      party[3]!.pp = [10, 0, 0, 0]
      party[3]!.abilities = { ability: 'ABILITY_BLAZE', innates: [null, null, null] }
      return session
    }

    const session = setup()
    const picked = selectDoublesActions(
      session.state,
      session.chooseAiDeps,
      session.turnDeps.replacement,
      null,
    )
    expect(picked.opponentAction?.action).toBe('SWITCH')
    expect(picked.secondOpponentAction?.action).toBe('SWITCH')
    // Battler 1 resolves to party slot 2; battler 3 must see it queued and pick 3.
    expect(session.state.battlers[1]!.monToSwitchIntoId).toBe(2)
    expect(session.state.battlers[3]!.monToSwitchIntoId).toBe(3)
    expect(session.state.battlers[3]!.monToSwitchIntoId).not.toBe(2)
    expect(session.state.battlers[3]!.aiMonToSwitchIntoId).not.toBe(2)

    // Negative case: with battler 1's monToSwitchIntoId left at the reset sentinel,
    // the same battler 3 decision DOES pick slot 2.
    const twin = setup()
    const score3 = scoreAiAction(twin.state, 3, twin.chooseAiDeps)
    expect(twin.state.battlers[1]!.monToSwitchIntoId).toBe(PARTY_SIZE)
    const decide3 = decideAiAction(twin.state, twin.chooseAiDeps, score3)
    expect(decide3.action.action).toBe('SWITCH')
    expect(twin.state.battlers[3]!.monToSwitchIntoId).toBe(2)
  })

  it('3. a single battle draws the same random numbers as chooseAiAction called directly', () => {
    const SEED = 31
    const stepped = makeSingles(SEED)
    const playerAction = buildMoveAction(stepped.session.state, data, 0, 'MOVE_TACKLE', stepped.session.turnDeps.damage)
    const steppedStart = stepped.values.length
    stepTurn(stepped.session, playerAction)
    const stepDraws = stepped.values.slice(steppedStart)

    // Same board and seed, calling chooseAiAction directly after turn-start events.
    const twin = makeSingles(SEED)
    const ai = chooseAiAction(twin.session.state, 1, twin.session.chooseAiDeps)
    const aiDraws = twin.values.slice(twin.start)
    expect(aiDraws.length).toBeGreaterThan(0)
    // stepTurn's AI selection draws are a prefix-identical match; executeTurn's
    // own draws (if any) follow afterwards.
    expect(stepDraws.slice(0, aiDraws.length)).toEqual(aiDraws)

    // No battler-3 draw: the singles session has only two battlers.
    expect(stepped.session.state.battlersCount).toBe(2)
    expect(ai.action.action).toBe('USE_MOVE')
    expect(stepped.session.state.battlers[1]!.mon.hp).toBeLessThanOrEqual(3000)
  })
})
