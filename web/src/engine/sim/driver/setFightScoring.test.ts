/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { aiDamageRolls } from '../ai/aiCalcDamage'
import { createRandomSource } from '../rng'
import type { BattleState } from '../state'
import type { PlayerMonSpec } from './buildParty'
import { buildPlayerParty } from './buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './loadSimData'
import {
  EMPTY_MODIFIER,
  buildFoeWithOptionalMega,
  moveRateFactor,
  resolveFightContext,
  scoreFoeWithState,
  setupSpecFight,
} from './setFightScoring'
import { aiDamageDepsFor, createSession } from './session'
import { EV_TEMPLATES } from './solver'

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

function session(playerMons: PlayerMonSpec[], foeMons: TrainerMonData[]) {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 5, data),
    opponentTrainer: opponent(foeMons),
    rng: createRandomSource(1),
  })
}

function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

/** Level 5 full-HP Focus Sash Snorlax vs a level 5 Cacturne whose Attack is raised
 * so the foe move's minimum roll exceeds our HP. */
function foePosition(foeMoves: string[], ability: string, item = 'ITEM_FOCUS_SASH') {
  const s = session(
    [{ species: 'SPECIES_SNORLAX', level: 5, item, moves: ['MOVE_TACKLE'] }],
    [mon('SPECIES_CACTURNE', foeMoves, { ability })],
  )
  const foe = s.state.battlers[1]!
  patchMon(s.state, 1, 0, { rawStats: { ...foe.mon.rawStats, atk: 500 } })
  return s
}

describe('pl1217v: set builder weighs each move by its hit chance', () => {
  it('Hydro Pump maxPct is scaled by its accuracy, Surf (100%) is unchanged', () => {
    // Pinned data/v2.65beta/moves.json: MOVE_HYDRO_PUMP accuracy 85, MOVE_SURF 100.
    expect(data.dataContext.move('MOVE_HYDRO_PUMP')?.accuracy).toBe(85)
    expect(data.dataContext.move('MOVE_SURF')?.accuracy).toBe(100)

    const spec: PlayerMonSpec = {
      species: 'SPECIES_AZUMARILL',
      ability: 'ABILITY_HUGE_POWER',
      nature: 'NATURE_ADAMANT',
      evs: EV_TEMPLATES.atkSpe,
      item: 'ITEM_LIFE_ORB',
      moves: ['MOVE_HYDRO_PUMP', 'MOVE_SURF', 'MOVE_LIQUIDATION', 'MOVE_AQUA_JET'],
    }
    const fight = resolveFightContext(data, 'TRAINER_ROXANNE_1')
    const { party, session } = setupSpecFight(data, fight, spec, true)
    // Foe 0 (Sandygast) sets sand on entry and has Sand Veil, which would scale
    // both moves' accuracy; foe 1 (Lairon) leaves the field clear.
    const foe = session.state.sides[1].party[1]!
    const state = buildFoeWithOptionalMega(data, session.state, party[0]!, foe, 1, EMPTY_MODIFIER)
    const entry = scoreFoeWithState(data, state, fight.fightSpec.inverseBattle, [
      'MOVE_HYDRO_PUMP',
      'MOVE_SURF',
    ])

    const deps = aiDamageDepsFor(data, state, fight.fightSpec.inverseBattle)
    const foeMaxHp = state.battlers[1]!.mon.maxHp
    const rawMaxPct = (moveId: string): number => {
      const res = aiDamageRolls(state, moveId, 0, 1, deps)
      const rolls = res!.totalRolls ?? res!.rolls
      const maxRoll = Math.max(...rolls)
      return (maxRoll / foeMaxHp) * 100 * moveRateFactor(data, state, moveId)
    }

    expect(entry.moves['MOVE_HYDRO_PUMP']!.maxPct).toBeCloseTo(rawMaxPct('MOVE_HYDRO_PUMP') * 0.85, 6)
    expect(entry.moves['MOVE_HYDRO_PUMP']!.minPct).toBeLessThanOrEqual(entry.moves['MOVE_HYDRO_PUMP']!.maxPct)
    // Negative case: a 100%-accurate move is not scaled.
    expect(entry.moves['MOVE_SURF']!.maxPct).toBeCloseTo(rawMaxPct('MOVE_SURF'), 6)
  })
})

describe('pl1218j: Focus Sash does not survive a multi-hit OHKO', () => {
  it('foeOhkosUs is true when a multi-hit move totals a knockout through the Sash', () => {
    const s = foePosition(['MOVE_DOUBLE_HIT'], 'ABILITY_SAND_RUSH')
    const ourHp = s.state.battlers[0]!.mon.hp
    const deps = aiDamageDepsFor(data, s.state, false)
    const res = aiDamageRolls(s.state, 'MOVE_DOUBLE_HIT', 1, 0, deps)
    expect(res).not.toBeNull()
    expect(res!.totalRolls).not.toBeNull()
    expect(Math.min(...res!.totalRolls!)).toBeGreaterThan(ourHp)

    const entry = scoreFoeWithState(data, s.state, false, ['MOVE_TACKLE'])
    expect(entry.foeOhkosUs).toBe(true)
  })

  it('foeOhkosUs stays false when a single-hit move knocks out through the Sash', () => {
    const s = foePosition(['MOVE_NEEDLE_ARM'], 'ABILITY_SAND_RUSH')
    const ourHp = s.state.battlers[0]!.mon.hp
    const deps = aiDamageDepsFor(data, s.state, false)
    const res = aiDamageRolls(s.state, 'MOVE_NEEDLE_ARM', 1, 0, deps)
    expect(res).not.toBeNull()
    expect(res!.totalRolls).toBeNull()
    expect(Math.min(...res!.rolls)).toBeGreaterThan(ourHp)

    const entry = scoreFoeWithState(data, s.state, false, ['MOVE_TACKLE'])
    expect(entry.foeOhkosUs).toBe(false)

    // Negative case: without the Sash the same single hit is a knockout.
    const bare = foePosition(['MOVE_NEEDLE_ARM'], 'ABILITY_SAND_RUSH', 'ITEM_NONE')
    expect(scoreFoeWithState(data, bare.state, false, ['MOVE_TACKLE']).foeOhkosUs).toBe(true)
  })

  it('Hyper Aggressive turns a single-hit move into a multi-hit totalRolls knockout', () => {
    const s = foePosition(['MOVE_TACKLE'], 'ABILITY_HYPER_AGGRESSIVE')
    const ourHp = s.state.battlers[0]!.mon.hp
    const deps = aiDamageDepsFor(data, s.state, false)
    const res = aiDamageRolls(s.state, 'MOVE_TACKLE', 1, 0, deps)
    expect(res).not.toBeNull()
    expect(res!.totalRolls).not.toBeNull()
    expect(Math.min(...res!.totalRolls!)).toBeGreaterThan(ourHp)

    const entry = scoreFoeWithState(data, s.state, false, ['MOVE_TACKLE'])
    expect(entry.foeOhkosUs).toBe(true)
  })
})
