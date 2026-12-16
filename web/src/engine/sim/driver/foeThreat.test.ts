/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import type { PlayerMonSpec } from './buildParty'
import { loadSimData } from './loadSimData'
import { oneFoeTableScore, scoreFoesForSpec, type FoeMatchupEntry } from './setBuilder'
import { EV_TEMPLATES } from './solver'

const data = loadSimData()

describe('pl1217o: foe-OHKO penalty in the set builder', () => {
  it('(a) oneFoeTableScore subtracts exactly 3 when foeOhkosUs is true', () => {
    const base: FoeMatchupEntry = {
      outspeeds: false,
      moves: { M: { minPct: 60, maxPct: 70 } },
    }
    const threatened: FoeMatchupEntry = { ...base, foeOhkosUs: true }
    expect(oneFoeTableScore(threatened, ['M'])).toBeCloseTo(
      oneFoeTableScore(base, ['M']) - 3,
      10,
    )
    // Negative case: explicit false and the omitted field agree.
    expect(oneFoeTableScore({ ...base, foeOhkosUs: false }, ['M'])).toBeCloseTo(
      oneFoeTableScore(base, ['M']),
      10,
    )
  })

  it('(b) Azumarill L80 vs Steven: Kartana-Fallen OHKOs it through Life Orb (min 319 vs 275 HP), Focus Sash flips the flag', () => {
    // Steven party slot 4 is SPECIES_KARTANA_FALLEN. Its best minimum roll against
    // level-80 Azumarill (4 HP/252 Atk/252 Spe, Adamant, Huge Power) is Excalibur
    // at 319 on 275 HP; Mega Mewtwo-Y's Psystrike only reaches 267 and does not
    // OHKO, so the OHKO test uses Kartana.
    const spec: PlayerMonSpec = {
      species: 'SPECIES_AZUMARILL',
      ability: 'ABILITY_HUGE_POWER',
      nature: 'NATURE_ADAMANT',
      evs: EV_TEMPLATES.atkSpe,
      item: 'ITEM_LIFE_ORB',
      moves: ['MOVE_PLAY_ROUGH', 'MOVE_LIQUIDATION', 'MOVE_AQUA_JET', 'MOVE_KNOCK_OFF'],
    }
    const KARTANA_SLOT = 4
    const lifeOrbFoes = scoreFoesForSpec(data, 'TRAINER_STEVEN', spec)
    const kartana = lifeOrbFoes[KARTANA_SLOT]!
    expect(kartana.foeOhkosUs).toBe(true)

    const sashFoes = scoreFoesForSpec(data, 'TRAINER_STEVEN', { ...spec, item: 'ITEM_FOCUS_SASH' })
    const kartanaSash = sashFoes[KARTANA_SLOT]!
    expect(kartanaSash.foeOhkosUs).toBe(false)

    // Negative case: a foe that does not OHKO (Zamazenta, slot 3) leaves the flag false.
    expect(lifeOrbFoes[3]!.foeOhkosUs).toBe(false)
  })
})
