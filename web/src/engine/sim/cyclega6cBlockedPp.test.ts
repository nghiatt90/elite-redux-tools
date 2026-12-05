/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga6c: an immunity ability that blocks a later turn of a multi-turn move must not spend PP.
// battle_util.c:4419 sets HITMARKER_NO_PPDEDUCT when the block fires and the attacker still has
// STATUS2_MULTIPLETURNS, so the block script's `ppreduce` (data/battle_scripts_1.s:10117) skips.
// The marker is set before the script runs, so the sim must read STATUS2_MULTIPLETURNS before
// cancelMultiTurnMoves (statusEffects.ts:744) clears it.
import { describe, expect, it } from 'vitest'

import { STATUS2_MULTIPLETURNS, hasFlag } from './constants'
import type { RandomSource } from './state'

import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { beginTurn, buildMoveAction, createSession, stepTurn } from './driver/session'
import type { BattleSession } from './driver/session'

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

function session(playerMons: PlayerMonSpec[], foeMons: TrainerMonData[], rng: RandomSource): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons),
    rng,
  })
}

/** Writes an explicit Speed on both copies of party slot 0 so the turn order is deterministic. */
function patchSpe(s: BattleSession, side: 0 | 1, spe: number): void {
  s.state.sides[side].party[0]!.rawStats.spe = spe
  const active = s.state.battlers[side]
  if (active) active.mon.rawStats.spe = spe
}

const playerOne = (moves: string[]): PlayerMonSpec[] => [
  { species: 'SPECIES_SNORLAX', level: 50, moves },
]

/** Drives one player action with no opponent action, after a controllable RNG reset. */
function playerTurn(s: BattleSession, rng: CtlRng, moveId: string, draws: number[]): number {
  rng.queue(draws)
  beginTurn(s)
  stepTurn(s, buildMoveAction(s.state, data, 0, moveId), null)
  return rng.calls
}

/** Player Uproar (EFFECT_RAMPAGE, flag sound) into a Soundproof Snorlax: the block always fires. */
function uproarSession(rng: CtlRng): BattleSession {
  const s = session(
    playerOne(['MOVE_UPROAR']),
    [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'], { ability: 'ABILITY_SOUNDPROOF' })],
    rng,
  )
  patchSpe(s, 0, 100)
  patchSpe(s, 1, 10)
  return s
}

describe('cycle ga6c - a blocked later multi-turn turn spends no PP', () => {
  it('Uproar locked on turn 2 into Soundproof: PP unchanged and STATUS2_MULTIPLETURNS cleared', () => {
    const rng = makeRng()
    const s = uproarSession(rng)
    const attacker = s.state.battlers[0]!
    // Turn 1 of the rampage already ran: the game leaves the user locked on Uproar with
    // STATUS2_MULTIPLETURNS set (BattleScript_EffectRampage, data/battle_scripts_1.s:3749-3750).
    attacker.mon.status2 |= STATUS2_MULTIPLETURNS
    s.state.lockedMoves[0] = 'MOVE_UPROAR'
    s.state.moveTarget[0] = 1
    const ppBefore = attacker.mon.pp[0]!
    const hpBefore = s.state.battlers[1]!.mon.hp

    const draws = playerTurn(s, rng, 'MOVE_UPROAR', [])

    expect(s.state.battlers[1]!.mon.hp).toBe(hpBefore) // Soundproof blocked the hit
    expect(s.state.battlers[0]!.mon.pp[0]).toBe(ppBefore) // HITMARKER_NO_PPDEDUCT skipped ppreduce
    expect(hasFlag(s.state.battlers[0]!.mon.status2, STATUS2_MULTIPLETURNS)).toBe(false) // cancelMultiTurnMoves ran
    expect(draws).toBe(0) // the block is before accuracy / secondary / ability draws
  })

  it('negative: the first turn (no STATUS2_MULTIPLETURNS) into Soundproof spends 1 PP', () => {
    const rng = makeRng()
    const s = uproarSession(rng)
    const attacker = s.state.battlers[0]!
    const ppBefore = attacker.mon.pp[0]!
    const hpBefore = s.state.battlers[1]!.mon.hp

    const draws = playerTurn(s, rng, 'MOVE_UPROAR', [])

    expect(s.state.battlers[1]!.mon.hp).toBe(hpBefore)
    expect(s.state.battlers[0]!.mon.pp[0]).toBe(ppBefore - 1) // ordinary block: the script's ppreduce runs
    expect(hasFlag(s.state.battlers[0]!.mon.status2, STATUS2_MULTIPLETURNS)).toBe(false)
    expect(draws).toBe(0)
  })
})
