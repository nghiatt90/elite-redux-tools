/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga9c: the doubles search must not choose a sleep move on both battlers of
// one side in the same turn.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/):
//   battle_util.c:4977-5018  IsSleepClauseDisablingMove: EFFECT_SLEEP / EFFECT_YAWN
//                            is refused when `gChosenMoveByBattler[BATTLE_PARTNER(battlerId)]`
//                            (:4981 `gChosenMoveByBattler[BATTLE_PARTNER(battlerId)]`,
//                            :5003 `switch (gBattleMoves[partnerchosenmove].effect)`) is
//                            itself EFFECT_SLEEP / EFFECT_YAWN (:5013-5015).
//   battle_util.c:4990       the partner move is only read while
//                            IsBattlerAlive(BATTLE_PARTNER(battlerId)) and the battle is a
//                            double battle.
//   battle_main.c:3517-3520  gChosenMoveByBattler is cleared at the start of each turn
//                            (:3519).
//   battle_main.c:3629       action selection loops battler 0..gBattlersCount-1, so
//                            battler 0 chooses before battler 2 and only the second sleep
//                            move is refused.
//   battle_util.c:1532-1541  TrySetCantSelectMoveBattleScript's Sleep Clause refusal.
//
// The sim models that by giving CheckMoveLimitations a chosenMoveByBattler array
// (`legalChoices`'s third parameter) and by refusing the (sleep, sleep) pair for
// battler 2 in the joint expectimax search.

import { describe, expect, it } from 'vitest'

import { buildPlayerParty } from './driver/buildParty'
import type { PlayerChoice } from './driver/expectimax'
import { chooseExpectimaxJointAction, legalChoices } from './driver/expectimax'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { createSession } from './driver/session'
import type { BattleSession } from './driver/session'
import { BATTLE_TYPE_INGAME_PARTNER } from './constants'
import { createRandomSource } from './rng'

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

/** Forced double battle: battlers 0 / 2 are the player's mons, 1 / 3 the foes.
 * The foes only Celebrate and hold ABILITY_GUTS, so nothing protects them from
 * sleep on either side of the clause. */
function doubleSession(playerMoves: [string[], string[]], foeMoves: [string[], string[]] = [['MOVE_CELEBRATE'], ['MOVE_CELEBRATE']]): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(
      [
        { species: 'SPECIES_SNORLAX', level: 50, moves: playerMoves[0] },
        { species: 'SPECIES_SNORLAX', level: 50, moves: playerMoves[1] },
      ],
     50,
      data,
    ),
    opponentTrainer: opponent(
      [mon('SPECIES_MACHAMP', foeMoves[0]), mon('SPECIES_MACHAMP', foeMoves[1])],
      { forcedDouble: true },
    ),
    rng: createRandomSource(1),
  })
}

function singleSession(playerMoves: string[]): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty([{ species: 'SPECIES_SNORLAX', level: 50, moves: playerMoves }], 50, data),
    opponentTrainer: opponent([mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])], { forcedDouble: false }),
    rng: createRandomSource(1),
  })
}

/** A partner-format session (battle_tower.c:1645-1647): two opponents plus an
 * in-game partner, so battler 2 is the partner's lead (FillPartnerParty,
 * battle_tower.c:2394-2399). The foes only Celebrate. */
function partnerSession(playerMoves: string[], partnerMoves: string[]): BattleSession {
  const foe = opponent([mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])], { forcedDouble: true })
  const partner = opponent([mon('SPECIES_MACHAMP', partnerMoves)], { forcedDouble: true })
  return createSession({
    data,
    playerParty: buildPlayerParty([{ species: 'SPECIES_SNORLAX', level: 50, moves: playerMoves }], 50, data),
    opponentTrainer: foe,
    rng: createRandomSource(1),
    format: { opponents: [foe, opponent([mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])], { forcedDouble: true })], partner },
  })
}

/** The move ids among a legal-choice list, in order (SWITCH choices dropped). */
function moveIds(s: BattleSession, battlerId = 0, partnerMoveId: string | null = null): string[] {
  return legalChoices(s, battlerId, partnerMoveId)
    .filter((choice) => choice.action.action === 'USE_MOVE')
    .map((choice) => choice.action.chosenMove?.id ?? null)
    .filter((id): id is string => id !== null)
}

const jointMoveId = (choice: PlayerChoice | null): string | null => choice?.action.chosenMove?.id ?? null

const isSleepMove = (moveId: string | null): boolean => moveId === 'MOVE_SPORE' || moveId === 'MOVE_YAWN'

describe('cycle ga9c - legalChoices honours the partner\'s chosen sleep move', () => {
  it('case 1: a partner sleep move refuses Spore and Yawn but not Tackle; no partner keeps both', () => {
    const s = doubleSession([['MOVE_SPORE'], ['MOVE_SPORE', 'MOVE_YAWN', 'MOVE_TACKLE']])

    // gChosenMoveByBattler is only read for the partner's slot (battler 0 here).
    expect(moveIds(s, 2)).toEqual(['MOVE_SPORE', 'MOVE_YAWN', 'MOVE_TACKLE'])
    expect(moveIds(s, 2, 'MOVE_SPORE')).toEqual(['MOVE_TACKLE'])
    expect(moveIds(s, 2, 'MOVE_YAWN')).toEqual(['MOVE_TACKLE'])
    // A non-sleep partner move has no effect (battle_util.c:5008-5015).
    expect(moveIds(s, 2, 'MOVE_TACKLE')).toEqual(['MOVE_SPORE', 'MOVE_YAWN', 'MOVE_TACKLE'])
  })

  it('case 2: with Spore as the only move, the partner choice falls back to Struggle', () => {
    const s = doubleSession([['MOVE_SPORE'], ['MOVE_SPORE']])
    expect(moveIds(s, 2, 'MOVE_SPORE')).toEqual(['MOVE_STRUGGLE'])

    // Negative case: without the partner's sleep move the move is selectable.
    expect(moveIds(s, 2)).toEqual(['MOVE_SPORE'])
  })

  it('case 3: a fainted partner does not refuse the sleep move', () => {
    const s = doubleSession([['MOVE_SPORE'], ['MOVE_SPORE']])
    s.state.battlers[0]!.mon.hp = 0
    // IsBattlerAlive(BATTLE_PARTNER(battlerId)) is false, so partnerchosenmove = MOVE_NONE.
    expect(moveIds(s, 2, 'MOVE_SPORE')).toEqual(['MOVE_SPORE'])
  })

  it('case 4: singles is unchanged -- the partner slot is not read', () => {
    const s = singleSession(['MOVE_SPORE', 'MOVE_TACKLE'])
    expect(moveIds(s)).toEqual(['MOVE_SPORE', 'MOVE_TACKLE'])
    // BATTLE_TYPE_DOUBLE is off, so even a non-null partner move changes nothing.
    expect(moveIds(s, 0, 'MOVE_SPORE')).toEqual(['MOVE_SPORE', 'MOVE_TACKLE'])
  })
})

describe('cycle ga9c - the joint search never plays two sleep moves', () => {
  it('case 5: Spore on both mons, five seeds, never Spore + Spore', () => {
    const options = { depth: 2, samples: 2, innerSamples: 1, switchMargin: 0.05, statusTerms: false }
    for (let seed = 1; seed <= 5; seed++) {
      const s = doubleSession([
        ['MOVE_SPORE', 'MOVE_CELEBRATE'],
        ['MOVE_SPORE', 'MOVE_CELEBRATE'],
      ])
      const joint = chooseExpectimaxJointAction(s, options, seed)
      const m0 = jointMoveId(joint[0])
      const m2 = jointMoveId(joint[2])
      expect(isSleepMove(m0) && isSleepMove(m2), `seed ${seed}: ${m0} + ${m2}`).toBe(false)
    }
  })

  it('case 6: when battler 2 has only Spore, battler 0\'s Spore forces it to Struggle', () => {
    const options = { depth: 1, samples: 2, innerSamples: 1, switchMargin: 0.05, statusTerms: false }
    // Battler 0 has no way to act other than Spore, so the only legal pair is
    // (Spore, Struggle); a second sleep move is impossible for battler 2.
    const s = doubleSession([['MOVE_SPORE'], ['MOVE_SPORE']])
    const joint = chooseExpectimaxJointAction(s, options, 7)
    expect(jointMoveId(joint[0])).toBe('MOVE_SPORE')
    expect(jointMoveId(joint[2])).toBe('MOVE_STRUGGLE')
  })

  it('case 7: a non-sleep alternative is kept, so battler 2 is not forced to Struggle', () => {
    const options = { depth: 1, samples: 2, innerSamples: 1, switchMargin: 0.05, statusTerms: false }
    const s = doubleSession([
      ['MOVE_SPORE', 'MOVE_CELEBRATE'],
      ['MOVE_SPORE', 'MOVE_CELEBRATE'],
    ])
    // The refused slot is only Spore; Celebrate survives, which is the branch that
    // skips the pair instead of substituting Struggle.
    expect(moveIds(s, 2, 'MOVE_SPORE')).toEqual(['MOVE_CELEBRATE'])
    const joint = chooseExpectimaxJointAction(s, options, 3)
    expect(jointMoveId(joint[2])).not.toBe('MOVE_STRUGGLE')
    expect(isSleepMove(jointMoveId(joint[0])) && isSleepMove(jointMoveId(joint[2]))).toBe(false)
  })

  it('case 8: an in-game partner battle is unaffected -- both Spore choices survive', () => {
    const options = { depth: 1, samples: 2, innerSamples: 1, switchMargin: 0.05, statusTerms: false }
    const s = partnerSession(['MOVE_SPORE'], ['MOVE_SPORE'])
    expect(s.state.battlersCount).toBe(4)
    expect(s.state.battleTypeFlags & BATTLE_TYPE_INGAME_PARTNER).toBe(BATTLE_TYPE_INGAME_PARTNER)
    // Both battlers know only Spore; without the partner-format exemption the pair
    // would be refused and battler 2 forced to Struggle.
    const joint = chooseExpectimaxJointAction(s, options, 11)
    expect(jointMoveId(joint[0])).toBe('MOVE_SPORE')
    expect(jointMoveId(joint[2])).toBe('MOVE_SPORE')
  })
})
