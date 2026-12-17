/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'
import { distillFight, type DistillSample } from './distillPlaybook'
import { bestHpSplit } from './distillSplit'
import type { PlaybookAction } from './playbook'

const mv = (id: string): PlaybookAction => ({ move: id })
const sw = (id: string): PlaybookAction => ({ switch: id })

function sample(
  ourHpPct: number,
  action: PlaybookAction,
  foeSpecies = 'SPECIES_X',
): DistillSample {
  return { ourSpecies: 'SPECIES_A', foeSpecies, ourHpPct, action, onEntry: false }
}

function repeat(count: number, ourHpPct: number, action: PlaybookAction): DistillSample[] {
  return Array.from({ length: count }, () => sample(ourHpPct, action))
}

describe('bestHpSplit', () => {
  it('splits the Wally shape: Karate Chop at 100, switch Azumarill at 79', () => {
    const cell = [
      ...repeat(5, 100, mv('MOVE_KARATE_CHOP')),
      ...repeat(5, 79, sw('SPECIES_AZUMARILL')),
    ]
    expect(bestHpSplit(cell)).toEqual({
      threshold: 80,
      low: { switch: 'SPECIES_AZUMARILL' },
      high: { move: 'MOVE_KARATE_CHOP' },
    })

    const fight = distillFight(
      { trainer: 'TRAINER_TEST', team: ['SPECIES_A'] },
      [{ won: true, samples: cell, replacements: [] }],
    )
    expect(fight.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'], ourHpPctBelow: 80 }, do: { switch: 'SPECIES_AZUMARILL' } },
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_KARATE_CHOP' } },
      { do: { move: 'MOVE_KARATE_CHOP' } },
    ])
  })

  it('returns null when the split gains fewer than 2 samples over the cell majority', () => {
    // Cell majority is MOVE_A (5 vs 4); the T=40..100 split scores 3 + 3 = 6, gain 1.
    const gainOne = [
      ...repeat(3, 30, mv('MOVE_B')),
      ...repeat(2, 30, mv('MOVE_A')),
      ...repeat(3, 100, mv('MOVE_A')),
      ...repeat(1, 100, mv('MOVE_B')),
    ]
    expect(bestHpSplit(gainOne)).toBeNull()
    expect(
      bestHpSplit([
        ...repeat(4, 100, mv('MOVE_A')),
        ...repeat(4, 30, mv('MOVE_A')),
        sample(30, mv('MOVE_B')),
      ]),
    ).toBeNull()
  })

  it('returns null when fewer than 4 samples fall on a side at every threshold', () => {
    expect(
      bestHpSplit([
        ...repeat(3, 100, mv('MOVE_HIGH')),
        ...repeat(3, 30, mv('MOVE_LOW')),
      ]),
    ).toBeNull()
    expect(
      bestHpSplit([
        ...repeat(3, 100, mv('MOVE_HIGH')),
        ...repeat(5, 30, mv('MOVE_LOW')),
      ]),
    ).toBeNull()
  })

  it('breaks score ties towards the threshold closest to 50', () => {
    // T=70 and T=80 both separate 65 from 85 perfectly; 70 is closer to 50.
    const cell = [
      ...repeat(4, 85, mv('MOVE_HIGH')),
      ...repeat(4, 65, mv('MOVE_LOW')),
    ]
    expect(bestHpSplit(cell)?.threshold).toBe(70)
  })
})
