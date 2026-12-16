/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { aiDamageRolls } from '../ai/aiCalcDamage'
import type { PlayerMonSpec } from './buildParty'
import { loadSimData } from './loadSimData'
import {
  EMPTY_MODIFIER,
  buildFoeWithOptionalMega,
  moveRateFactor,
  resolveFightContext,
  scoreFoeWithState,
  setupSpecFight,
} from './setFightScoring'
import { aiDamageDepsFor } from './session'
import { EV_TEMPLATES } from './solver'

const data = loadSimData()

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
