/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle pl1217aa: in a multi battle with an in-game partner
// (BATTLE_TYPE_INGAME_PARTNER: Maxie + Courtney with Steven/May), the game's AI
// controls battler 2. The doubles player loops must therefore not apply a player
// choice for battler 2 and must call stepTurn with no slot-2 entry
// (`slotActions?.[2] === undefined`, session.ts:712-726; `null` is not undefined
// and would suppress the partner AI). The joint search itself may keep modelling
// battler 2 as a player choice in its lookahead; only the real turn changes.
// Non-partner doubles (Tate & Liza) stay player-controlled for battler 2.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/):
//   battle_main.c:3629  action selection loops gActiveBattler 0..gBattlersCount-1
//   battle_controller_player_partner.c:1517-1521  partner action comes from
//                        PlayerPartnerHandleChooseAction -> AI_TrySwitchOrUseItem

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { BATTLE_TYPE_INGAME_PARTNER, hasFlag } from '../constants'
import { createRandomSource } from '../rng'
import type { ChosenAction } from '../turnOrder'
import { buildPlayerParty } from './buildParty'
import { playExpectimaxBattle, type PlayerChoice } from './expectimax'
import { fightSpecFor } from './fightSpec'
import { loadSimData } from './loadSimData'
import { playerSlot2Action } from './partnerSlot'
import { playPolicyBattle } from './policyBattle'
import { buildMoveAction, createSession, stepTurn } from './session'
import type * as SessionModule from './session'
import type { BattleSession, StepResult } from './session'

vi.mock('./session', async (importOriginal) => {
  const actual = await importOriginal<typeof SessionModule>()
  return { ...actual, stepTurn: vi.fn(actual.stepTurn) }
})

const data = loadSimData()
const stepTurnSpy = vi.mocked(stepTurn)

const PLAYER_3_MONS = [
  { species: 'SPECIES_TYRANITAR', level: 50, moves: ['MOVE_TACKLE'] },
  { species: 'SPECIES_METAGROSS', level: 50, moves: ['MOVE_TACKLE'] },
  { species: 'SPECIES_SWAMPERT', level: 50, moves: ['MOVE_TACKLE'] },
]
const playerParty = () => buildPlayerParty(PLAYER_3_MONS, 50, data)

function sessionFor(trainerId: string): { spec: ReturnType<typeof fightSpecFor>; session: BattleSession } {
  const spec = fightSpecFor(data, trainerId)
  const session = createSession({
    data,
    playerParty: playerParty(),
    opponentTrainer: spec.opponentTrainer,
    format: spec.format,
    rng: createRandomSource(42),
  })
  return { spec, session }
}

const FORCED_SWITCH: ChosenAction = { action: 'SWITCH', moveToBeUsed: null, chosenMove: null, target: null }
const CHEAP_EXPECTIMAX = { depth: 1, samples: 1, innerSamples: 1, switchMargin: 0.05, statusTerms: false }

describe('pl1217aa: the in-game partner AI picks battler 2 in the doubles player loops', () => {
  beforeEach(() => {
    stepTurnSpy.mockClear()
  })

  it('playerSlot2Action omits slot 2 for a partner battle (undefined, not { 2: null })', () => {
    const maxie = sessionFor('TRAINER_MAXIE_MOSSDEEP')
    expect(maxie.spec.format.partner?.id).toBe('TRAINER_STEVEN_MOSSDEEP')
    expect(hasFlag(maxie.session.state.battleTypeFlags, BATTLE_TYPE_INGAME_PARTNER)).toBe(true)
    const action = buildMoveAction(maxie.session.state, data, 2, 'MOVE_SPLASH', maxie.session.turnDeps.damage)
    expect(playerSlot2Action(maxie.session, action)).toBeUndefined()

    // Negative: a non-partner double still passes the player's battler-2 choice.
    const tate = sessionFor('TRAINER_TATE_AND_LIZA_1')
    expect(hasFlag(tate.session.state.battleTypeFlags, BATTLE_TYPE_INGAME_PARTNER)).toBe(false)
    expect(playerSlot2Action(tate.session, action)).toEqual({ 2: action })
  })

  it('playPolicyBattle: Maxie + Steven partner ignores the player battler-2 choice', () => {
    const spec = fightSpecFor(data, 'TRAINER_MAXIE_MOSSDEEP')
    const forcedPartnerChoice = (session: BattleSession): PlayerChoice => ({
      // Steven's Aggron does not know Splash, so this is recognisably not the AI's pick.
      action: buildMoveAction(session.state, data, 2, 'MOVE_SPLASH', session.turnDeps.damage),
    })
    const steps: StepResult[] = []
    const result = playPolicyBattle({
      data,
      playerParty: playerParty(),
      opponentTrainer: spec.opponentTrainer,
      format: spec.format,
      seed: 42,
      maxTurns: 1,
      policy: () => null,
      doublePolicy: (session) => ({
        0: { action: buildMoveAction(session.state, data, 0, 'MOVE_TACKLE', session.turnDeps.damage, 1) },
        2: forcedPartnerChoice(session),
      }),
      onTurn: (_turn, _choice, step) => steps.push(step),
    })

    expect(result.turns).toBe(1)
    expect(steps).toHaveLength(1)
    const battler2Action = steps[0]!.chosenActions[2]
    expect(battler2Action).not.toBeNull()
    const battler2Move = battler2Action?.action === 'USE_MOVE' ? battler2Action.chosenMove?.id ?? null : null
    expect(battler2Move).not.toBe('MOVE_SPLASH')

    // The loop passed no battler-2 slot entry: undefined / no key 2.
    expect(stepTurnSpy).toHaveBeenCalledTimes(1)
    const slotActions = stepTurnSpy.mock.calls[0]![3]
    expect(slotActions === undefined || !(2 in slotActions)).toBe(true)
  })

  it('playPolicyBattle: Tate & Liza (no partner) still executes the player battler-2 choice', () => {
    const spec = fightSpecFor(data, 'TRAINER_TATE_AND_LIZA_1')
    const steps: StepResult[] = []
    playPolicyBattle({
      data,
      playerParty: playerParty(),
      opponentTrainer: spec.opponentTrainer,
      format: spec.format,
      seed: 42,
      maxTurns: 1,
      policy: () => null,
      doublePolicy: (session) => ({
        0: { action: buildMoveAction(session.state, data, 0, 'MOVE_TACKLE', session.turnDeps.damage, 1) },
        2: { action: FORCED_SWITCH, switchTo: 2 },
      }),
      onTurn: (_turn, _choice, step) => steps.push(step),
    })

    expect(steps).toHaveLength(1)
    expect(steps[0]!.chosenActions[2]).toEqual(FORCED_SWITCH)
    const slotActions = stepTurnSpy.mock.calls[0]![3]
    expect(slotActions).toEqual({ 2: FORCED_SWITCH })
  })

  it('playExpectimaxBattle: Maxie + Steven partner calls stepTurn without slot 2', () => {
    const spec = fightSpecFor(data, 'TRAINER_MAXIE_MOSSDEEP')
    const result = playExpectimaxBattle({
      data,
      playerParty: playerParty(),
      opponentTrainer: spec.opponentTrainer,
      format: spec.format,
      seed: 42,
      maxTurns: 1,
      expectimax: CHEAP_EXPECTIMAX,
    })

    expect(result.turns).toBe(1)
    // The lookahead's internal stepTurn calls pass sample.action as the 3rd
    // argument; only the real turn loop passes `undefined` there.
    const realCalls = stepTurnSpy.mock.calls.filter((call) => call[2] === undefined)
    expect(realCalls).toHaveLength(1)
    const slotActions = realCalls[0]![3]
    expect(slotActions === undefined || !(2 in slotActions)).toBe(true)
  })

  it('playExpectimaxBattle: Tate & Liza still passes a battler-2 slot action', () => {
    const spec = fightSpecFor(data, 'TRAINER_TATE_AND_LIZA_1')
    const result = playExpectimaxBattle({
      data,
      playerParty: playerParty(),
      opponentTrainer: spec.opponentTrainer,
      format: spec.format,
      seed: 42,
      maxTurns: 1,
      expectimax: CHEAP_EXPECTIMAX,
    })

    expect(result.turns).toBe(1)
    const realCalls = stepTurnSpy.mock.calls.filter((call) => call[2] === undefined)
    expect(realCalls).toHaveLength(1)
    const slotActions = realCalls[0]![3]
    expect(slotActions).toBeDefined()
    expect(2 in slotActions!).toBe(true)
  })
})
