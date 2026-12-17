/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'
import type { DistillGame } from './distillPlaybook'
import { replaceVsOf } from './distillReplaceVs'

function game(events: [string, string | null][]): DistillGame {
  return {
    won: true,
    samples: [],
    replacements: events.map(([species, foe]) => ({ species, foe })),
  }
}

const CROBAT = 'SPECIES_CROBAT'
const SUDOWOODO = 'SPECIES_SUDOWOODO'
const JUMPLUFF = 'SPECIES_JUMPLUFF'

describe('replaceVsOf', () => {
  it('emits a foe order with >= 3 events when the top choice differs from replace[0]', () => {
    const games = [
      game([[SUDOWOODO, CROBAT]]),
      game([[SUDOWOODO, CROBAT]]),
      game([[SUDOWOODO, CROBAT]]),
    ]
    expect(replaceVsOf(games, [JUMPLUFF, SUDOWOODO])).toEqual({
      SPECIES_CROBAT: [SUDOWOODO],
    })
  })

  it('omits a foe with fewer than 3 events', () => {
    const games = [game([[SUDOWOODO, CROBAT]]), game([[SUDOWOODO, CROBAT]])]
    expect(replaceVsOf(games, [JUMPLUFF])).toEqual({})
  })

  it('omits a foe whose top choice equals replace[0]', () => {
    const games = [
      game([[JUMPLUFF, CROBAT]]),
      game([[JUMPLUFF, CROBAT]]),
      game([[JUMPLUFF, CROBAT]]),
    ]
    expect(replaceVsOf(games, [JUMPLUFF])).toEqual({})
  })

  it('orders by count desc with ties by first occurrence and skips null foes', () => {
    const games = [
      game([
        [SUDOWOODO, CROBAT],
        [JUMPLUFF, null],
      ]),
      game([
        [JUMPLUFF, CROBAT],
        [SUDOWOODO, CROBAT],
      ]),
      game([[SUDOWOODO, CROBAT]]),
    ]
    // SUDOWOODO 3, JUMPLUFF 1; the null-foe event is ignored.
    expect(replaceVsOf(games, [JUMPLUFF])).toEqual({
      SPECIES_CROBAT: [SUDOWOODO, JUMPLUFF],
    })

    const tie = [
      game([[JUMPLUFF, CROBAT]]),
      game([[SUDOWOODO, CROBAT]]),
      game([[JUMPLUFF, CROBAT]]),
      game([[SUDOWOODO, CROBAT]]),
    ]
    // JUMPLUFF first seen before SUDOWOODO, and replace[0] is not JUMPLUFF.
    expect(replaceVsOf(tie, ['SPECIES_OTHER'])).toEqual({
      SPECIES_CROBAT: [JUMPLUFF, SUDOWOODO],
    })
  })
})
