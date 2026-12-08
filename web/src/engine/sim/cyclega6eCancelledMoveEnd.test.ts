/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga6e: a cancelled, blocked or missed move still runs the move-end cases the C runs.
//
//  - MOVEEND_DANCER (case 4, src/battle_script_commands.c:4854-4879) runs unless
//    gMoveResultFlags has MOVE_RESULT_NO_EFFECT or the user hit itself in confusion; most
//    canceller scripts set no result flag, so a sleeping user's Swords Dance is still copied
//    by a foe with Dancer. UseOutOfTurnAttack (src/battle_util.c:3759-3777) only checks the
//    copying mon.
//  - MOVEEND_CHARGE (case 24, :4922-4933) clears STATUS3_CHARGED_UP on an Electric damaging
//    move and never reads the move's result, so a flinch/sleep/miss/Protect still spends the
//    charge. Its only skip is the confusion self-hit guard (:4924).
//  - HITMARKER_OBEYS is set once at :1146 and MoveValuesCleanUp (:3761-3769) does not clear
//    it before a spread move's next target, so a later target blocked by an immunity ability
//    still records the user's lastMove.
import { describe, expect, it } from 'vitest'

import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { beginTurn, buildMoveAction, createSession, stepTurn } from './driver/session'
import type { BattleSession } from './driver/session'
import type { RandomSource } from './state'
import {
  DEFAULT_STAT_STAGE,
  MIN_STAT_STAGE,
  MOVE_UNSET,
  STAT_ACC,
  STAT_ATK,
  STAT_SPATK,
  STATUS1_SLEEP,
  STATUS2_CONFUSION,
  STATUS2_FLINCHED,
  STATUS2_POWDER,
  STATUS3_CHARGED_UP,
  hasFlag,
  setCounter,
} from './constants'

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

/** A RandomSource whose turn-time queue can be reset after createSession (which draws once for the
 * battle-start speed order). `calls` counts every draw since the last `queue`. */
type CtlRng = RandomSource & { calls: number; queue: (values: number[]) => void }
function makeRng(): CtlRng {
  let values: number[] = []
  let i = 0
  const rng = {
    calls: 0,
    random16: () => {
      rng.calls++
      return values[i++] ?? 0
    },
    queue: (next: number[]) => {
      values = next
      i = 0
      rng.calls = 0
    },
  }
  return rng
}

function session(
  playerMons: PlayerMonSpec[],
  foeMons: TrainerMonData[],
  rng: RandomSource,
  format?: { opponents: [TrainerData]; forcedDouble?: boolean },
): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons),
    ...(format ? { format } : {}),
    rng,
  })
}

/** Writes an explicit Speed on both copies of party slot 0 so the turn order is deterministic. */
function patchSpe(s: BattleSession, side: 0 | 1, spe: number): void {
  s.state.sides[side].party[0]!.rawStats.spe = spe
  const active = s.state.battlers[side]
  if (active) active.mon.rawStats.spe = spe
}

const playerOne = (moves: string[], ability?: string, item?: string): PlayerMonSpec[] => [
  { species: 'SPECIES_SNORLAX', level: 50, moves, ...(ability ? { ability } : {}), ...(item ? { item } : {}) },
]

const IDLE = () => mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])
const DANCER = () => mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'], { ability: 'ABILITY_DANCER' })
const GOOD_AS_GOLD = () => mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'], { ability: 'ABILITY_GOOD_AS_GOLD' })

/** Drives one player action with no opponent action, after a controllable RNG reset. */
function playerTurn(s: BattleSession, rng: CtlRng, moveId: string, draws: number[], target?: number): number {
  rng.queue(draws)
  beginTurn(s)
  stepTurn(s, buildMoveAction(s.state, data, 0, moveId, undefined, target), null)
  return rng.calls
}

const charged = (s: BattleSession): boolean => hasFlag(s.state.battlers[0]!.statuses3, STATUS3_CHARGED_UP)

describe('cycle ga6e - MOVEEND_CHARGE clears on a cancelled, missed or protected Electric move', () => {
  function chargedThunderbolt(): BattleSession {
    const rng = makeRng()
    const s = session(playerOne(['MOVE_THUNDERBOLT']), [IDLE()], rng)
    patchSpe(s, 0, 100)
    patchSpe(s, 1, 10)
    s.state.battlers[0]!.statuses3 |= STATUS3_CHARGED_UP
    return s
  }

  it('a flinched user still spends the charge', () => {
    const s = chargedThunderbolt()
    s.state.battlers[0]!.mon.status2 |= STATUS2_FLINCHED
    playerTurn(s, s.state.rng as CtlRng, 'MOVE_THUNDERBOLT', [])
    expect(charged(s)).toBe(false)
  })

  it('a sleeping user still spends the charge', () => {
    const s = chargedThunderbolt()
    s.state.battlers[0]!.mon.status1 = setCounter(0, STATUS1_SLEEP, 3)
    playerTurn(s, s.state.rng as CtlRng, 'MOVE_THUNDERBOLT', [])
    expect(charged(s)).toBe(false)
  })

  it('a missed Thunderbolt still spends the charge', () => {
    const s = chargedThunderbolt()
    // Accuracy stage -6 (internal 0) makes Thunderbolt 100 * 1/3 = 33% accurate; every queued
    // roll is 99, so whichever pre-accuracy draw consumes it, the %100 accuracy roll misses.
    s.state.battlers[0]!.mon.statStages[STAT_ACC] = MIN_STAT_STAGE
    playerTurn(s, s.state.rng as CtlRng, 'MOVE_THUNDERBOLT', [99, 99, 99, 99])
    expect(s.state.battlers[1]!.mon.hp).toBe(s.state.battlers[1]!.mon.maxHp)
    expect(charged(s)).toBe(false)
  })

  it('a Protect block still spends the charge', () => {
    const s = chargedThunderbolt()
    s.state.battlers[1]!.round.protectMove = 'MOVE_PROTECT'
    playerTurn(s, s.state.rng as CtlRng, 'MOVE_THUNDERBOLT', [])
    expect(s.state.battlers[1]!.mon.hp).toBe(s.state.battlers[1]!.mon.maxHp)
    expect(charged(s)).toBe(false)
  })

  it('a confusion self-hit keeps the charge (REQUIRE_NOT at :4924)', () => {
    const s = chargedThunderbolt()
    // STATUS2_CONFUSION counter 2 decrements to 1; Random() % 3 === 0 is the self-hit.
    s.state.battlers[0]!.mon.status2 = setCounter(0, STATUS2_CONFUSION, 2)
    playerTurn(s, s.state.rng as CtlRng, 'MOVE_THUNDERBOLT', [0, 0, 0, 0])
    expect(charged(s)).toBe(true)
  })

  it('a Truant loaf keeps the charge: its script stops at MOVEEND_NEXT_TARGET, before case 24', () => {
    const rng = makeRng()
    const s = session(playerOne(['MOVE_THUNDERBOLT'], 'ABILITY_TRUANT'), [IDLE()], rng)
    patchSpe(s, 0, 100)
    patchSpe(s, 1, 10)
    s.state.battlers[0]!.statuses3 |= STATUS3_CHARGED_UP
    s.state.battlers[0]!.volatiles.abilityState[0] = 1 // TRUANT's ability slot
    playerTurn(s, rng, 'MOVE_THUNDERBOLT', [])
    expect(charged(s)).toBe(true)
  })

  it('negative: a flinched user that chose the non-Electric Tackle keeps the charge', () => {
    const rng = makeRng()
    const s = session(playerOne(['MOVE_TACKLE']), [IDLE()], rng)
    patchSpe(s, 0, 100)
    patchSpe(s, 1, 10)
    s.state.battlers[0]!.statuses3 |= STATUS3_CHARGED_UP
    s.state.battlers[0]!.mon.status2 |= STATUS2_FLINCHED
    playerTurn(s, rng, 'MOVE_TACKLE', [])
    expect(charged(s)).toBe(true)
  })

  it('negative: a non-Electric move clears nothing, and a normal Thunderbolt does clear (control)', () => {
    {
      const rng = makeRng()
      const s = session(playerOne(['MOVE_TACKLE']), [IDLE()], rng)
      patchSpe(s, 0, 100)
      patchSpe(s, 1, 10)
      s.state.battlers[0]!.statuses3 |= STATUS3_CHARGED_UP
      playerTurn(s, rng, 'MOVE_TACKLE', [])
      expect(charged(s)).toBe(true)
    }
    {
      const s = chargedThunderbolt()
      playerTurn(s, s.state.rng as CtlRng, 'MOVE_THUNDERBOLT', [])
      expect(s.state.battlers[1]!.mon.hp).toBeLessThan(s.state.battlers[1]!.mon.maxHp)
      expect(charged(s)).toBe(false)
    }
  })
})

const attackStage = (s: BattleSession, id: number): number =>
  s.state.battlers[id]!.mon.statStages[STAT_ATK] ?? DEFAULT_STAT_STAGE
const spatkStage = (s: BattleSession, id: number): number =>
  s.state.battlers[id]!.mon.statStages[STAT_SPATK] ?? DEFAULT_STAT_STAGE

describe('cycle ga6e - MOVEEND_DANCER copies a cancelled dance move', () => {
  function danceSession(foe: TrainerMonData, foeStatus1 = 0): { s: BattleSession; rng: CtlRng } {
    const rng = makeRng()
    const s = session(playerOne(['MOVE_SWORDS_DANCE']), [foe], rng)
    patchSpe(s, 0, 100)
    patchSpe(s, 1, 10)
    s.state.battlers[0]!.mon.status1 = setCounter(0, STATUS1_SLEEP, 3)
    if (foeStatus1 !== 0) s.state.battlers[1]!.mon.status1 = foeStatus1
    return { s, rng }
  }

  it("a sleeping user's Swords Dance is copied by a foe with Dancer: the foe goes 6 -> 8, the user stays 6", () => {
    const { s, rng } = danceSession(DANCER())
    playerTurn(s, rng, 'MOVE_SWORDS_DANCE', [])
    expect(attackStage(s, 1)).toBe(DEFAULT_STAT_STAGE + 2)
    expect(attackStage(s, 0)).toBe(DEFAULT_STAT_STAGE)
  })

  it('negative: the same cancelled Swords Dance copies nothing without Dancer', () => {
    const { s, rng } = danceSession(IDLE())
    playerTurn(s, rng, 'MOVE_SWORDS_DANCE', [])
    expect(attackStage(s, 1)).toBe(DEFAULT_STAT_STAGE)
    expect(attackStage(s, 0)).toBe(DEFAULT_STAT_STAGE)
  })

  it('negative: an asleep Dancer does not copy (UseOutOfTurnAttack STATUS1_SLEEP gate, :3761)', () => {
    const { s, rng } = danceSession(DANCER(), setCounter(0, STATUS1_SLEEP, 3))
    playerTurn(s, rng, 'MOVE_SWORDS_DANCE', [])
    expect(attackStage(s, 1)).toBe(DEFAULT_STAT_STAGE)
    expect(attackStage(s, 0)).toBe(DEFAULT_STAT_STAGE)
  })

  it('negative: a Powder cancel (MOVE_RESULT_FAILED) copies nothing', () => {
    const rng = makeRng()
    const s = session(playerOne(['MOVE_FIERY_DANCE']), [DANCER()], rng)
    patchSpe(s, 0, 100)
    patchSpe(s, 1, 10)
    s.state.battlers[0]!.mon.status2 |= STATUS2_POWDER
    playerTurn(s, rng, 'MOVE_FIERY_DANCE', [])
    // Fiery Dance's on-hit effect raises the USER's Sp. Atk; a copy would raise the Dancer's.
    expect(spatkStage(s, 1)).toBe(DEFAULT_STAT_STAGE)
  })

  it('negative: a Truant loaf on a dance move copies nothing', () => {
    const rng = makeRng()
    const s = session(playerOne(['MOVE_FIERY_DANCE'], 'ABILITY_TRUANT'), [DANCER()], rng)
    patchSpe(s, 0, 100)
    patchSpe(s, 1, 10)
    s.state.battlers[0]!.volatiles.abilityState[0] = 1 // TRUANT's ability slot
    playerTurn(s, rng, 'MOVE_FIERY_DANCE', [])
    expect(spatkStage(s, 1)).toBe(DEFAULT_STAT_STAGE)
  })
})

describe('cycle ga6e - HITMARKER_OBEYS persists to the second target of a spread move', () => {
  function doublesSession(foeMons: TrainerMonData[], rng: RandomSource): BattleSession {
    const trainer = opponent(foeMons)
    return createSession({
      data,
      playerParty: buildPlayerParty(playerOne(['MOVE_LEER']), 50, data),
      opponentTrainer: trainer,
      format: { opponents: [trainer], forcedDouble: true },
      rng,
    })
  }

  it('first target normal, second with Good as Gold: lastMove stays MOVE_LEER', () => {
    const rng = makeRng()
    const s = doublesSession([IDLE(), GOOD_AS_GOLD()], rng)
    playerTurn(s, rng, 'MOVE_LEER', [])
    expect(s.state.battlers[0]!.lastMove).toBe('MOVE_LEER')
  })

  it('both targets with Good as Gold: lastMove is MOVE_UNSET', () => {
    const rng = makeRng()
    const s = doublesSession([GOOD_AS_GOLD(), GOOD_AS_GOLD()], rng)
    playerTurn(s, rng, 'MOVE_LEER', [])
    expect(s.state.battlers[0]!.lastMove).toBe(MOVE_UNSET)
  })
})

describe('cycle ga6e - spread Electric move keeps Charge across a protected first pass', () => {
  function doublesElectroweb(rng: RandomSource): BattleSession {
    const trainer = opponent([IDLE(), IDLE()])
    const s = createSession({
      data,
      playerParty: buildPlayerParty(playerOne(['MOVE_ELECTROWEB']), 50, data),
      opponentTrainer: trainer,
      format: { opponents: [trainer], forcedDouble: true },
      rng,
    })
    patchSpe(s, 0, 100)
    return s
  }

  it('first target protects: second target still takes charged damage and Charge is cleared after', () => {
    const run = (withCharge: boolean) => {
      const rng = makeRng()
      const s = doublesElectroweb(rng)
      if (withCharge) s.state.battlers[0]!.statuses3 |= STATUS3_CHARGED_UP
      s.state.battlers[1]!.round.protectMove = 'MOVE_PROTECT'
      playerTurn(s, rng, 'MOVE_ELECTROWEB', [0, 0, 0, 0], 1)
      return {
        s,
        firstHpLost: s.state.battlers[1]!.mon.maxHp - s.state.battlers[1]!.mon.hp,
        secondHpLost: s.state.battlers[3]!.mon.maxHp - s.state.battlers[3]!.mon.hp,
      }
    }

    const uncharged = run(false)
    const chargedRun = run(true)
    expect(chargedRun.firstHpLost).toBe(0)
    expect(uncharged.secondHpLost).toBeGreaterThan(0)
    expect(chargedRun.secondHpLost).toBeGreaterThan(uncharged.secondHpLost)
    expect(charged(chargedRun.s)).toBe(false)
  })

  it('all targets protected: Charge is still cleared after the action', () => {
    const rng = makeRng()
    const s = doublesElectroweb(rng)
    s.state.battlers[0]!.statuses3 |= STATUS3_CHARGED_UP
    s.state.battlers[1]!.round.protectMove = 'MOVE_PROTECT'
    s.state.battlers[3]!.round.protectMove = 'MOVE_PROTECT'
    playerTurn(s, rng, 'MOVE_ELECTROWEB', [0, 0, 0, 0], 1)
    expect(s.state.battlers[1]!.mon.hp).toBe(s.state.battlers[1]!.mon.maxHp)
    expect(s.state.battlers[3]!.mon.hp).toBe(s.state.battlers[3]!.mon.maxHp)
    expect(charged(s)).toBe(false)
  })
})
