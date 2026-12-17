/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import type { PlayerMonSpec } from './buildParty'
import { loadSimData } from './loadSimData'
import { oneFoeTableScore, scoreFoesForSpec, type FoeMatchupEntry } from './setBuilder'
import { EV_TEMPLATES } from './solver'

const data = loadSimData()

const foeWith = (
  priority: number,
  overrides: Partial<FoeMatchupEntry> = {},
): FoeMatchupEntry => ({
  outspeeds: false,
  moves: {
    QUICK: { minPct: 10, maxPct: 12, priority },
    NORMAL: { minPct: 60, maxPct: 70, priority: 0 },
  },
  foeHangsOn: true,
  ...overrides,
})

const MOVE_IDS = ['QUICK', 'NORMAL']

describe('pl1218n: priority finisher bonus against a faster Sash/Sturdy foe', () => {
  it('(a) adds exactly 2 when the foe hangs on, we are slower, and a priority move can hit', () => {
    const withPriority = foeWith(1)
    const withoutPriority = foeWith(0)
    expect(oneFoeTableScore(withPriority, MOVE_IDS)).toBeCloseTo(
      oneFoeTableScore(withoutPriority, MOVE_IDS) + 2,
      10,
    )
  })

  it('(b) no bonus when we outspeed the foe', () => {
    const withPriority = foeWith(1, { outspeeds: true })
    const withoutPriority = foeWith(0, { outspeeds: true })
    expect(oneFoeTableScore(withPriority, MOVE_IDS)).toBeCloseTo(
      oneFoeTableScore(withoutPriority, MOVE_IDS),
      10,
    )
  })

  it('(c) no bonus when the foe does not hang on (false or absent)', () => {
    const withPriorityFalse = foeWith(1, { foeHangsOn: false })
    const withoutPriorityFalse = foeWith(0, { foeHangsOn: false })
    expect(oneFoeTableScore(withPriorityFalse, MOVE_IDS)).toBeCloseTo(
      oneFoeTableScore(withoutPriorityFalse, MOVE_IDS),
      10,
    )
    const withPriorityAbsent = foeWith(1, { foeHangsOn: undefined })
    const withoutPriorityAbsent = foeWith(0, { foeHangsOn: undefined })
    expect(oneFoeTableScore(withPriorityAbsent, MOVE_IDS)).toBeCloseTo(
      oneFoeTableScore(withoutPriorityAbsent, MOVE_IDS),
      10,
    )
  })

  it('(d) no bonus when the priority move has minPct 0 (immune)', () => {
    const immuneFoe = (priority: number): FoeMatchupEntry => ({
      outspeeds: false,
      foeHangsOn: true,
      moves: {
        QUICK: { minPct: 0, maxPct: 0, priority },
        NORMAL: { minPct: 60, maxPct: 70, priority: 0 },
      },
    })
    expect(oneFoeTableScore(immuneFoe(1), MOVE_IDS)).toBeCloseTo(
      oneFoeTableScore(immuneFoe(0), MOVE_IDS),
      10,
    )
  })

  it('(e) scoreFoeWithState sets foeHangsOn for a foe holding Focus Sash', () => {
    // TRAINER_PHOEBE elite slot 3 (SPECIES_MARSHADOW) holds ITEM_FOCUS_SASH;
    // slot 0 (SPECIES_GIRATINA) holds ITEM_GRISEOUS_ORB and has no Sturdy.
    const spec: PlayerMonSpec = {
      species: 'SPECIES_AZUMARILL',
      ability: 'ABILITY_HUGE_POWER',
      nature: 'NATURE_ADAMANT',
      evs: EV_TEMPLATES.atkSpe,
      item: 'ITEM_LIFE_ORB',
      moves: ['MOVE_PLAY_ROUGH', 'MOVE_LIQUIDATION', 'MOVE_AQUA_JET', 'MOVE_KNOCK_OFF'],
    }
    const foes = scoreFoesForSpec(data, 'TRAINER_PHOEBE', spec)
    expect(foes[3]!.foeHangsOn).toBe(true)
    expect(foes[0]!.foeHangsOn).toBe(false)
  })
})
