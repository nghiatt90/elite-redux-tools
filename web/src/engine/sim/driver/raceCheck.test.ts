/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { buildPlayerParty } from './buildParty'
import type { PlayerMonSpec } from './buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './loadSimData'
import type { PolicyTraceEntry } from './policyBattle'
import { DEFAULT_SAFETY_PCT, evaluateMoves, lowestRoll, readPredictions, stateWithReserve } from './rolePolicy'
import { activeLosesRace } from './raceCheck'
import { beginTurn, cloneSession, createSession } from './session'
import type { BattleSession } from './session'
import { DEFAULT_TEAM_GENES, acceptableSwitchIn, createTeamLayer } from './teamLayer'
import type { TeamPurpose } from './teamLayer'
import { createRandomSource } from '../rng'
import type { BattleState } from '../state'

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

const opponent = (mons: TrainerMonData[]): TrainerData => ({
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: parties(mons),
})

function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

const onlyPurpose = (purpose: TeamPurpose): Record<TeamPurpose, boolean> => ({
  preserve: purpose === 'preserve',
  sacrifice: purpose === 'sacrifice',
  counter: purpose === 'counter',
  doubleSwitch: purpose === 'doubleSwitch',
  entryAbility: purpose === 'entryAbility',
  support: purpose === 'support',
  ppLoop: purpose === 'ppLoop',
})

describe('raceCheck - activeLosesRace', () => {
  it('returns true when both need two hits and the foe moves first', () => {
    expect(
      activeLosesRace({
        ourHp: 62,
        theirHp: 53,
        ourBestLow: 36,
        foeHigh: 59,
        activeOutspeeds: false,
      }),
    ).toBe(true)
  })

  it('returns false when both need two hits and we move first', () => {
    expect(
      activeLosesRace({
        ourHp: 62,
        theirHp: 53,
        ourBestLow: 36,
        foeHigh: 59,
        activeOutspeeds: true,
      }),
    ).toBe(false)
  })

  it('returns false when they need more hits than we do', () => {
    expect(
      activeLosesRace({
        ourHp: 62,
        theirHp: 53,
        ourBestLow: 30,
        foeHigh: 20,
        activeOutspeeds: false,
      }),
    ).toBe(false)
  })

  it('returns true when we cannot damage them at all', () => {
    expect(
      activeLosesRace({
        ourHp: 62,
        theirHp: 53,
        ourBestLow: 0,
        foeHigh: 59,
        activeOutspeeds: true,
      }),
    ).toBe(true)
  })

  it('returns false when the foe deals no damage', () => {
    expect(
      activeLosesRace({
        ourHp: 62,
        theirHp: 53,
        ourBestLow: 36,
        foeHigh: 0,
        activeOutspeeds: false,
      }),
    ).toBe(false)
  })

  it('returns true when the foe KOs us in one hit even though we would 1HKO', () => {
    expect(
      activeLosesRace({
        ourHp: 62,
        theirHp: 53,
        ourBestLow: 53,
        foeHigh: 70,
        activeOutspeeds: false,
      }),
    ).toBe(true)
  })

  it('returns false when the foe KOs us in one hit but we move first and 1HKO', () => {
    expect(
      activeLosesRace({
        ourHp: 62,
        theirHp: 53,
        ourBestLow: 53,
        foeHigh: 70,
        activeOutspeeds: true,
      }),
    ).toBe(false)
  })
})

describe('raceCheck - team layer counter gate', () => {
  function session(playerMons: PlayerMonSpec[], foeMons: TrainerMonData[]): BattleSession {
    return createSession({
      data,
      playerParty: buildPlayerParty(playerMons, 50, data),
      opponentTrainer: opponent(foeMons),
      rng: createRandomSource(1),
    })
  }

  it('switches to a resistant 2HKOing bench mon when a slower active 2HKOs but is OHKOed first', () => {
    const lead: PlayerMonSpec = {
      species: 'SPECIES_SNORLAX',
      level: 50,
      ability: 'ABILITY_GUTS',
      moves: ['MOVE_BODY_SLAM'],
    }
    const counter: PlayerMonSpec = {
      species: 'SPECIES_GENGAR',
      level: 50,
      ability: 'ABILITY_GUTS',
      moves: ['MOVE_PSYCHIC'],
    }
    const foe = mon('SPECIES_MACHAMP', ['MOVE_CROSS_CHOP'])
    const s = session([lead, counter], [foe])

    const leadMoves = evaluateMoves(s, null).filter(
      (info) => info.moveId === 'MOVE_BODY_SLAM' && info.range !== null && !info.range.isImmune,
    )
    expect(leadMoves.length).toBe(1)
    const leadLow = lowestRoll(leadMoves[0]!.range!)

    const sub = stateWithReserve(s.state, 0, s.state.sides[0].party[1]!, 1)
    const probe = cloneSession({ ...s, state: sub }, 0)
    const counterMoves = evaluateMoves(probe, null).filter(
      (info) => info.moveId === 'MOVE_PSYCHIC' && info.range !== null && !info.range.isImmune,
    )
    expect(counterMoves.length).toBe(1)
    const counterLow = lowestRoll(counterMoves[0]!.range!)

    // Foe survives one Body Slam (so our active needs two hits) but not two.
    const foeHp = 2 * leadLow
    expect(leadLow).toBeGreaterThan(0)
    expect(foeHp).toBeGreaterThan(leadLow)
    // The counter also 2HKOs the foe.
    expect(2 * counterLow).toBeGreaterThanOrEqual(foeHp)
    patchMon(s.state, 1, 0, { hp: foeHp, maxHp: foeHp })

    // Patch our active's HP low enough that the predicted move KOs it at its
    // highest roll before reading the prediction.
    patchMon(s.state, 0, 0, { hp: 10, maxHp: 10 })
    const view = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view.predictedMoveId).toBe('MOVE_CROSS_CHOP')
    expect(view.koThreat).toBe(true)
    expect(view.threatened).toBe(true)

    // The counter is immune to the predicted Fighting move and safe to bring in.
    const genes = {
      ...DEFAULT_TEAM_GENES,
      purposeFlags: onlyPurpose('counter'),
      switchInSafety: 50,
    }
    expect(acceptableSwitchIn(s, 1, ['MOVE_CROSS_CHOP'], genes)).not.toBeNull()

    // Old gate: active KO in two (Body Slam doubles past foeHp), slower, so no
    // switch. New gate: it loses the race and opens for the counter.
    const layer = createTeamLayer({
      roles: ['attacker', 'attacker'],
      genes,
    })
    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)
    expect(choice).not.toBeNull()
    expect(choice!.action.action).toBe('SWITCH')
    expect(choice!.switchTo).toBe(1)
    expect(trace[0]!.tags).toEqual(['team', 'counter'])
  })
})
