/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData } from './driver/loadSimData'
import { buildUnitSets, moveRateFactor, specFightSession } from './driver/setBuilder'
import { EV_TEMPLATES } from './driver/solver'

const data = loadSimData()

const SPEC: PlayerMonSpec = {
  species: 'SPECIES_AIPOM',
  ability: 'ABILITY_SUPER_LUCK',
  nature: 'NATURE_ADAMANT',
  evs: EV_TEMPLATES.atkSpe,
  item: null,
  moves: [null, null, null, null],
}

const baseState = specFightSession(data, 'TRAINER_ROXANNE_1', SPEC, { skipBattleStartPass: true }).state

describe('pl1216z: self-fainting moves count for less in the set builder', () => {
  it('(a) moveRateFactor weighs self-fainting moves at 0.3 and leaves Tackle at 1', () => {
    expect(moveRateFactor(data, baseState, 'MOVE_EXPLOSION')).toBe(0.3)
    expect(moveRateFactor(data, baseState, 'MOVE_SELF_DESTRUCT')).toBe(0.3)
    expect(moveRateFactor(data, baseState, 'MOVE_MISTY_EXPLOSION')).toBe(0.3)
    expect(moveRateFactor(data, baseState, 'MOVE_TACKLE')).toBe(1)
  })

  it('(b) Jumpluff does not pick Misty Explosion against Steven', { timeout: 120_000 }, () => {
    // Note: on the unchanged code this test already passed -- Jumpluff chose
    // ["MOVE_ZEPHYR_RUSH","MOVE_DOUBLE_EDGE","MOVE_SWORDS_DANCE","MOVE_LEAF_STORM"],
    // so (c) uses a pair whose old-code set actually contains an EFFECT_EXPLOSION move.
    const result = buildUnitSets(data, ['TRAINER_STEVEN'], ['SPECIES_JUMPLUFF'], 1, { maxUtility: 1 })
    expect(result.sets[0]![0]!.moves).not.toContain('MOVE_MISTY_EXPLOSION')
  })

  it('(c) Golem does not pick an EFFECT_EXPLOSION move against Steven', { timeout: 120_000 }, () => {
    // On the unchanged code Golem chose
    // ["MOVE_EXPLOSION","MOVE_BODY_PRESS","MOVE_CURSE","MOVE_HEAD_SMASH"].
    const result = buildUnitSets(data, ['TRAINER_STEVEN'], ['SPECIES_GOLEM'], 1, { maxUtility: 1 })
    const moves = result.sets[0]![0]!.moves
    expect(moves).not.toContain('MOVE_EXPLOSION')
    expect(moves.some((m) => m && data.dataContext.move(m)?.effect === 'EFFECT_EXPLOSION')).toBe(false)
  })
})
