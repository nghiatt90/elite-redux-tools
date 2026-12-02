/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { STATUS1_PARALYSIS } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn, type BattleSession } from './driver/session'
import { aiCalcDamage } from './ai/aiCalcDamage'
import { recordKnownMove, recordLastUsedMoveBy } from './ai/aiHistory'
import { MOVE_ENUM_NAMES, moveEnumId } from './moveEnumIds'
import type { RandomSource, SimBattleMon } from './state'

const data = loadSimData()

// Fixed RNG: returns 1 on every draw.
// - accuracy: 1 % 100 = 1 < 100 (100%-acc moves hit)
// - crit: 1 % 24 = 1 !== 0 (no crit)
// - damage roll: 1 % 16 = 1 -> values[15 - 1] = values[14] (99% roll)
function onesRng(): RandomSource {
  return { random16: () => 1 }
}

function foeMon(species: string, moves: string[], item = 'ITEM_NONE'): TrainerMonData {
  return {
    species,
    item,
    nature: 'NATURE_HARDY',
    ability: 'ABILITY_NONE',
    evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
    moves,
    ironPill: false,
    hiddenPowerType: 'TYPE_NORMAL',
  }
}

function trainer(mons: TrainerMonData[]): TrainerData {
  return {
    ...data.trainersById.get('TRAINER_SAWYER_1')!,
    noSwitching: true,
    parties: { ace: mons, elite: mons, hell: mons },
  }
}

const noAbilities: SimBattleMon['abilities'] = { ability: null, innates: [null, null, null] }

function makeSession(opts: { playerMoves?: string[]; foeMoves?: string[] } = {}): BattleSession {
  const party = buildPlayerParty(
    [{ species: 'SPECIES_MUDKIP', level: 50, moves: opts.playerMoves ?? ['MOVE_TACKLE', 'MOVE_SURF'] }],
    50,
    data,
  )
  party[0]!.abilities = noAbilities
  // Give player high speed so it always moves first cleanly.
  party[0]!.rawStats.spe = 200

  const s = createSession({
    data,
    playerParty: party,
    opponentTrainer: trainer([foeMon('SPECIES_SNORLAX', opts.foeMoves ?? ['MOVE_SPLASH'])]),
    rng: onesRng(),
  })
  s.state.battlers[1]!.mon.abilities = noAbilities
  return s
}

function playerAction(s: BattleSession, moveId: string) {
  return buildMoveAction(s.state, data, 0, moveId, undefined, 1)
}

function foeAction(s: BattleSession, moveId: string) {
  return buildMoveAction(s.state, data, 1, moveId, undefined, 0)
}

describe('cyclece11 - numeric MoveEnum ids and the BattleHistory writers', () => {
  it('1. moveEnumId maps sim move strings to the C MoveEnum numeric ids; every snapshot move resolves', () => {
    expect(moveEnumId('MOVE_NONE')).toBe(0)
    expect(moveEnumId('MOVE_CUT')).toBe(15)
    expect(moveEnumId('MOVE_PECK')).toBe(64)
    expect(moveEnumId('MOVE_TOXIC')).toBe(92)
    expect(moveEnumId('MOVE_DARK_VOID')).toBe(464)
    // The sim's 0xFFFF "no move" stand-in is not a MoveEnum entry.
    expect(moveEnumId('MOVE_UNSET')).toBe(0xffff)
    expect(moveEnumId(null)).toBe(0)
    expect(moveEnumId(undefined)).toBe(0)
    expect(() => moveEnumId('MOVE_THIS_IS_NOT_A_MOVE')).toThrow(/unknown move id/)

    // 1032 MOVE_ lines in the pinned MoveEnum.proto, dense 0..1031.
    expect(MOVE_ENUM_NAMES.length).toBe(1032)
    let count = 0
    for (const id of data.movesById.keys()) {
      const numeric = moveEnumId(id)
      expect(numeric).toBeGreaterThanOrEqual(0)
      expect(numeric).toBeLessThanOrEqual(0xffff)
      count++
    }
    expect(count).toBe(1032)
  })

  it('2. recordLastUsedMoveBy pre-increments the ring index: slots 1, 2, 0, then overwrites slot 1', () => {
    const s = makeSession()
    const history = s.state.battleHistory

    recordLastUsedMoveBy(s.state, 0, 'MOVE_TACKLE')
    expect(history.moveHistoryIndex[0]).toBe(1)
    expect(history.moveHistory[0]![1]).toBe('MOVE_TACKLE')

    recordLastUsedMoveBy(s.state, 0, 'MOVE_SURF')
    expect(history.moveHistoryIndex[0]).toBe(2)
    expect(history.moveHistory[0]![2]).toBe('MOVE_SURF')

    recordLastUsedMoveBy(s.state, 0, 'MOVE_GROWL')
    expect(history.moveHistoryIndex[0]).toBe(0)
    expect(history.moveHistory[0]![0]).toBe('MOVE_GROWL')

    recordLastUsedMoveBy(s.state, 0, 'MOVE_LEER')
    expect(history.moveHistoryIndex[0]).toBe(1)
    expect(history.moveHistory[0]![1]).toBe('MOVE_LEER')
    // The slot-2 entry from the first lap is untouched.
    expect(history.moveHistory[0]![2]).toBe('MOVE_SURF')
  })

  it('3. recordKnownMove fills usedMoves in order, ignores repeats, drops a fifth distinct move and null', () => {
    const s = makeSession()
    const used = s.state.battleHistory.usedMoves[0]!

    recordKnownMove(s.state, 0, 'MOVE_TACKLE')
    expect(used).toEqual(['MOVE_TACKLE', null, null, null])

    recordKnownMove(s.state, 0, 'MOVE_SURF')
    expect(used).toEqual(['MOVE_TACKLE', 'MOVE_SURF', null, null])

    // A repeat is not added (the first loop test breaks).
    recordKnownMove(s.state, 0, 'MOVE_TACKLE')
    expect(used).toEqual(['MOVE_TACKLE', 'MOVE_SURF', null, null])

    recordKnownMove(s.state, 0, 'MOVE_GROWL')
    recordKnownMove(s.state, 0, 'MOVE_LEER')
    expect(used).toEqual(['MOVE_TACKLE', 'MOVE_SURF', 'MOVE_GROWL', 'MOVE_LEER'])

    // A fifth distinct move is dropped: the loop ends with no break-write.
    recordKnownMove(s.state, 0, 'MOVE_SPLASH')
    expect(used).toEqual(['MOVE_TACKLE', 'MOVE_SURF', 'MOVE_GROWL', 'MOVE_LEER'])

    // MOVE_NONE (null) writes nothing visible in any row state.
    recordKnownMove(s.state, 0, null)
    expect(used).toEqual(['MOVE_TACKLE', 'MOVE_SURF', 'MOVE_GROWL', 'MOVE_LEER'])
  })

  it('4. through stepTurn: each battler records its used move in ring slot 1, then slot 2', () => {
    // Both moves here go through the damage path (handler-less/attacking moves),
    // which is the path that runs the full move-end ladder including case 21.
    const s = makeSession({ playerMoves: ['MOVE_TACKLE', 'MOVE_SURF'], foeMoves: ['MOVE_SPLASH', 'MOVE_TACKLE'] })
    const history = s.state.battleHistory

    stepTurn(s, playerAction(s, 'MOVE_TACKLE'), foeAction(s, 'MOVE_SPLASH'))
    expect(history.moveHistoryIndex[0]).toBe(1)
    expect(history.moveHistory[0]![1]).toBe('MOVE_TACKLE')
    expect(history.moveHistoryIndex[1]).toBe(1)
    expect(history.moveHistory[1]![1]).toBe('MOVE_SPLASH')

    stepTurn(s, playerAction(s, 'MOVE_SURF'), foeAction(s, 'MOVE_TACKLE'))
    expect(history.moveHistoryIndex[0]).toBe(2)
    expect(history.moveHistory[0]![2]).toBe('MOVE_SURF')
    expect(history.moveHistoryIndex[1]).toBe(2)
    expect(history.moveHistory[1]![2]).toBe('MOVE_TACKLE')
    // Slot 1 keeps the first turn's move.
    expect(history.moveHistory[0]![1]).toBe('MOVE_TACKLE')
    expect(history.moveHistory[1]![1]).toBe('MOVE_SPLASH')
  })

  it('5. through stepTurn: the foe AI reveals the player lastMove into usedMoves[player][0]; its own row stays empty in singles', () => {
    const s = makeSession({ playerMoves: ['MOVE_TACKLE', 'MOVE_SURF'], foeMoves: ['MOVE_SPLASH'] })
    const history = s.state.battleHistory

    // Turn 1: both actions fixed, so chooseAiAction (and its GetAiLogicData loop)
    // does not run -- nothing is revealed yet.
    stepTurn(s, playerAction(s, 'MOVE_TACKLE'), foeAction(s, 'MOVE_SPLASH'))
    expect(history.usedMoves[0]).toEqual([null, null, null, null])
    expect(history.usedMoves[1]).toEqual([null, null, null, null])

    // Turn 2: the foe chooses its own action, which runs GetAiLogicData's
    // RecordKnownMove(player, gLastMoves[player]) BEFORE scoring. The player's
    // lastMove is turn 1's Tackle.
    stepTurn(s, playerAction(s, 'MOVE_SURF'))
    expect(s.state.battlers[0]!.lastMove).toBe('MOVE_SURF') // turn 2 overwrote it after the record
    expect(history.usedMoves[0]![0]).toBe('MOVE_TACKLE')
    expect(history.usedMoves[0]!.slice(1)).toEqual([null, null, null])
    // battlerAtk runs only over AI-controlled battlers (battler 1), and battlerDef
    // skips battlerAtk, so the AI's OWN row is never recorded in singles.
    expect(history.usedMoves[1]).toEqual([null, null, null, null])
  })

  it('6. a fully-paralysed player action still records moveHistory: its cancel script reaches moveendall', () => {
    const s = makeSession({ playerMoves: ['MOVE_TACKLE'], foeMoves: ['MOVE_SPLASH'] })
    const history = s.state.battleHistory

    s.state.battlers[0]!.mon.status1 |= STATUS1_PARALYSIS
    // random16()=0 -> CANCELLER_PARALYSED's `Random() % 4 == 0` fires, so the move
    // is cancelled in Cmd_attackcanceler and never deals damage.
    s.state.rng = { random16: () => 0 }

    stepTurn(s, playerAction(s, 'MOVE_TACKLE'), foeAction(s, 'MOVE_SPLASH'))
    // BattleScript_MoveUsedIsParalyzed jumps to BattleScript_MoveEnd
    // (data/battle_scripts_1.s:8700-8706), whose `moveendall` (:2883-2885) walks
    // Cmd_moveend through case 21 and runs
    // `RecordLastUsedMoveBy(gBattlerAttacker, gCurrentMove)` (battle_script_commands.c:4820).
    expect(history.moveHistory[0]![1]).toBe('MOVE_TACKLE')
    expect(history.moveHistoryIndex[0]).toBe(1)
    // The foe still acted and recorded its own move.
    expect(history.moveHistory[1]![1]).toBe('MOVE_SPLASH')
  })

  it('8. a handled status move (Swords Dance) records through the moveendall tail, exactly once', () => {
    const s = makeSession({ playerMoves: ['MOVE_SWORDS_DANCE', 'MOVE_TACKLE'], foeMoves: ['MOVE_SPLASH'] })
    const history = s.state.battleHistory

    stepTurn(s, playerAction(s, 'MOVE_SWORDS_DANCE'), foeAction(s, 'MOVE_SPLASH'))
    // A handled status move's script ends in `goto BattleScript_MoveEnd`
    // (e.g. BattleScript_EffectStatChanges, data/battle_scripts_1.s:2881-2885), so the
    // `moveendall` walk reaches case 21's RecordLastUsedMoveBy (:4820).
    expect(history.moveHistory[0]![1]).toBe('MOVE_SWORDS_DANCE')
    expect(history.moveHistoryIndex[0]).toBe(1)
    expect(history.moveHistory[1]![1]).toBe('MOVE_SPLASH')
    expect(history.moveHistoryIndex[1]).toBe(1)
  })

  it('9. an accuracy miss of a single-hit move records: BattleScript_MoveMissed also reaches moveendall', () => {
    const s = makeSession({ playerMoves: ['MOVE_HYDRO_PUMP', 'MOVE_TACKLE'], foeMoves: ['MOVE_SPLASH'] })
    const history = s.state.battleHistory

    // Hydro Pump's accuracy is below 100, so `Random() % 100 >= accuracy` misses when the
    // draw is 99 (battle_script_commands.c:1433). The miss jumps to
    // BattleScript_MoveMissed -> `goto BattleScript_MoveEnd`
    // (data/battle_scripts_1.s:3092-3101), whose `moveendall` (:2883-2885) records at :4820.
    s.state.rng = { random16: () => 99 }
    const foeHpBefore = s.state.battlers[1]!.mon.hp

    stepTurn(s, playerAction(s, 'MOVE_HYDRO_PUMP'), foeAction(s, 'MOVE_SPLASH'))
    // Confirms the action really missed rather than landing and recording some other way.
    expect(s.state.battlers[1]!.mon.hp).toBe(foeHpBefore)
    expect(history.moveHistory[0]![1]).toBe('MOVE_HYDRO_PUMP')
    expect(history.moveHistoryIndex[0]).toBe(1)
    // Recorded once, not once for the miss report and again from a tail.
    expect(history.moveHistory[0]![2]).toBeNull()
    expect(history.moveHistoryIndex[1]).toBe(1)
  })

  it('10. a preFail move (Fake Out on turn 2) records through BattleScript_ButItFailed', () => {
    const s = makeSession({ playerMoves: ['MOVE_FAKE_OUT', 'MOVE_TACKLE'], foeMoves: ['MOVE_SPLASH'] })
    const history = s.state.battleHistory

    // Turn 1: Fake Out would be legal, so use Tackle and burn the first-turn flag.
    stepTurn(s, playerAction(s, 'MOVE_TACKLE'), foeAction(s, 'MOVE_SPLASH'))
    expect(history.moveHistoryIndex[0]).toBe(1)
    expect(history.moveHistory[0]![1]).toBe('MOVE_TACKLE')

    // Turn 2: Cmd_jumpifnotfirstturn fails (battle_script_commands.c:9439-9446), so the
    // script jumps to BattleScript_ButItFailedAtkStringPpReduce -> BattleScript_MoveEnd
    // (data/battle_scripts_1.s:5938-5945); `moveendall` (:2883-2885) records at :4820.
    const foeHpBefore = s.state.battlers[1]!.mon.hp
    stepTurn(s, playerAction(s, 'MOVE_FAKE_OUT'), foeAction(s, 'MOVE_SPLASH'))
    // A landed Fake Out would have damaged the foe; unchanged HP proves the preFail gate fired.
    expect(s.state.battlers[1]!.mon.hp).toBe(foeHpBefore)
    expect(history.moveHistory[0]![2]).toBe('MOVE_FAKE_OUT')
    expect(history.moveHistoryIndex[0]).toBe(2)
  })

  it('7. a revealed move slot feeds a nonzero AI estimate; an unrevealed (blanked) slot estimates 0', () => {
    const s = makeSession({ playerMoves: ['MOVE_TACKLE', 'MOVE_SURF'], foeMoves: ['MOVE_SPLASH'] })
    stepTurn(s, playerAction(s, 'MOVE_TACKLE'), foeAction(s, 'MOVE_SPLASH'))
    stepTurn(s, playerAction(s, 'MOVE_SURF')) // AI choice records the player's lastMove

    const used = s.state.battleHistory.usedMoves[0]!
    const revealed = used[0]
    const unrevealed = used[1]
    expect(revealed).toBe('MOVE_TACKLE')
    expect(unrevealed).toBeNull()

    // The AI's estimate of the revealed move, player attacking the AI. SetBattlerData
    // keeps a slot whose usedMoves entry is nonzero and blanks the rest to MOVE_NONE
    // (battle_ai_util.c:538-541); MOVE_NONE's power is 0, so its estimate is 0.
    expect(aiCalcDamage(s.state, revealed!, 0, 1, s.chooseAiDeps).dmg).toBeGreaterThan(0)
    expect(aiCalcDamage(s.state, unrevealed ?? 'MOVE_NONE', 0, 1, s.chooseAiDeps).dmg).toBe(0)
  })
})
