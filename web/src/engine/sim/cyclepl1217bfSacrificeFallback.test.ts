/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { buildPlayerParty, type PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { DEFAULT_SAFETY_PCT, readPredictions } from './driver/rolePolicy'
import { beginTurn, createSession, type BattleSession } from './driver/session'
import { predictedAgainstCandidate, scoreBench } from './driver/teamBench'
import { ruleSacrifice } from './driver/teamFodder'
import { DEFAULT_TEAM_GENES } from './driver/teamGenes'
import { isGoodCounter } from './driver/teamLayer'
import { createRandomSource } from './rng'
import type { BattleState } from './state'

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

const OUR_PIDGEOT: PlayerMonSpec = { species: 'SPECIES_PIDGEOT', level: 50, moves: ['MOVE_TACKLE'] }
const OUR_AGGRON: PlayerMonSpec = { species: 'SPECIES_AGGRON', level: 50, moves: ['MOVE_IRON_HEAD'] }
const OUR_DONPHAN: PlayerMonSpec = { species: 'SPECIES_DONPHAN', level: 50, moves: ['MOVE_TACKLE'] }

/** Pidgeot active (slot 0, 80 HP; Ground-immune so the AI predicts Body Slam
 * against it), Aggron (slot 1, the only good counter) and Donphan (slot 2,
 * fodder). Their Machamp at 150 HP. With Earthquake in its moveset the AI
 * predicts Earthquake once Aggron is in; Machamp is faster and KOs it --
 * the own-failed counter fallback. */
function buildPosition(foeMoves: string[], aggronHp: number): BattleSession {
  const playerMons = [OUR_PIDGEOT, OUR_AGGRON, OUR_DONPHAN]
  const s = createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent([mon('SPECIES_MACHAMP', foeMoves)]),
    rng: createRandomSource(1),
  })
  patchMon(s.state, 1, 0, { hp: 150, maxHp: 150 })
  patchMon(s.state, 0, 0, { hp: 80 })
  patchMon(s.state, 0, 1, { hp: aggronHp })
  return s
}

describe('cycle pl1217bf: sacrificeFallback gene gates the own-failed counter fallback', () => {
  it('own-failed counter: sacrifice fires under default genes and is gated off when sacrificeFallback is false', () => {
    const s = buildPosition(['MOVE_BODY_SLAM', 'MOVE_EARTHQUAKE'], 40)
    beginTurn(s)
    const view = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view.predictedMoveId).toBe('MOVE_BODY_SLAM')

    // Derivation: Aggron is a good counter that survives the predicted Body
    // Slam aimed at it (18/40 < 1) but fails the predicted move aimed at Aggron
    // itself (Earthquake KOs it and it is slower), so it lands in ownFailedCounters.
    const aggron = scoreBench(s, 1, ['MOVE_BODY_SLAM'], DEFAULT_TEAM_GENES.switchInSafety)!
    expect(isGoodCounter(s, 1, aggron, 150, view.predictedAction)).toBe(true)
    expect(aggron.incomingFraction).toBeLessThan(1)
    const own = scoreBench(s, 1, predictedAgainstCandidate(s, s.state, 1), DEFAULT_TEAM_GENES.switchInSafety)!
    expect(own.incomingFraction).toBeGreaterThanOrEqual(1)
    expect(own.outspeeds).toBe(false)

    const withFallback = ruleSacrifice(s, view, DEFAULT_TEAM_GENES, new Set(), false)
    expect(withFallback).not.toBeNull()
    expect(withFallback?.counterSlot).toBe(1)
    expect(withFallback?.counterFallback).toBe(true)

    expect(
      ruleSacrifice(s, view, { ...DEFAULT_TEAM_GENES, sacrificeFallback: false }, new Set(), false),
    ).toBeNull()
  })

  it('surviving counter: the result is identical with the gene on and off', () => {
    const s = buildPosition(['MOVE_BODY_SLAM'], 40)
    beginTurn(s)
    const view = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view.predictedMoveId).toBe('MOVE_BODY_SLAM')

    const aggron = scoreBench(s, 1, ['MOVE_BODY_SLAM'], DEFAULT_TEAM_GENES.switchInSafety)!
    expect(isGoodCounter(s, 1, aggron, 150, view.predictedAction)).toBe(true)
    expect(aggron.incomingFraction).toBeLessThan(1)
    const own = scoreBench(s, 1, predictedAgainstCandidate(s, s.state, 1), DEFAULT_TEAM_GENES.switchInSafety)!
    expect(own.incomingFraction).toBeLessThan(1)

    const withFallback = ruleSacrifice(s, view, DEFAULT_TEAM_GENES, new Set(), false)
    const withoutFallback = ruleSacrifice(
      s,
      view,
      { ...DEFAULT_TEAM_GENES, sacrificeFallback: false },
      new Set(),
      false,
    )
    expect(withFallback).not.toBeNull()
    expect(withFallback?.counterSlot).toBe(1)
    expect(withFallback?.counterFallback).toBe(false)
    expect(withoutFallback).toEqual(withFallback)
  })
})
