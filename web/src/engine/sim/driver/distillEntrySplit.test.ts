/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'
import { entrySplit } from './distillEntrySplit'
import { distillFight, type DistillSample } from './distillPlaybook'
import type { PlaybookAction } from './playbook'

const mv = (id: string): PlaybookAction => ({ move: id })
const sw = (id: string): PlaybookAction => ({ switch: id })

function sample(
  ourHpPct: number,
  action: PlaybookAction,
  onEntry: boolean,
  foeSpecies = 'SPECIES_CROBAT',
): DistillSample {
  return { ourSpecies: 'SPECIES_SUNFLORA', foeSpecies, ourHpPct, foeHpPct: 100, action, onEntry, foeCanKo: false, ourCanKo: false, foeFaster: false, ourAtkStage: 0, ourSpaStage: 0 }
}

const SPEC = { trainer: 'TRAINER_TEST', team: ['SPECIES_SUNFLORA', 'SPECIES_JUMPLUFF'] }

describe('entrySplit', () => {
  it('splits an on-entry switch from later Fire Blasts and distils the rule first', () => {
    const entry = [
      ...Array.from({ length: 4 }, () => sample(100, sw('SPECIES_JUMPLUFF'), true)),
    ]
    const rest = [
      ...Array.from({ length: 4 }, () => sample(100, mv('MOVE_FIRE_BLAST'), false)),
    ]
    const cell = [...entry, ...rest]

    const split = entrySplit(cell)
    expect(split?.entry).toEqual({ switch: 'SPECIES_JUMPLUFF' })
    expect(split?.rest).toHaveLength(4)
    expect(split?.rest.every((s) => !s.onEntry)).toBe(true)

    const fight = distillFight(SPEC, [{ won: true, samples: cell, replacements: [] }])
    expect(fight.rules.SPECIES_SUNFLORA).toEqual([
      { if: { foe: ['SPECIES_CROBAT'], onEntry: true }, do: { switch: 'SPECIES_JUMPLUFF' } },
      { if: { foe: ['SPECIES_CROBAT'] }, do: { move: 'MOVE_FIRE_BLAST' } },
      { do: { move: 'MOVE_FIRE_BLAST' } },
    ])
  })

  it('returns null when there are fewer than 3 on-entry samples', () => {
    const cell = [
      ...Array.from({ length: 2 }, () => sample(100, sw('SPECIES_JUMPLUFF'), true)),
      ...Array.from({ length: 4 }, () => sample(100, mv('MOVE_FIRE_BLAST'), false)),
    ]
    expect(entrySplit(cell)).toBeNull()
  })

  it('returns null when entry and rest share a majority action', () => {
    const cell = [
      sample(100, mv('MOVE_A'), true),
      sample(100, mv('MOVE_A'), true),
      sample(100, mv('MOVE_A'), true),
      sample(100, mv('MOVE_B'), true),
      sample(100, mv('MOVE_A'), false),
      sample(100, mv('MOVE_A'), false),
      sample(100, mv('MOVE_A'), false),
      sample(100, mv('MOVE_C'), false),
    ]
    expect(entrySplit(cell)).toBeNull()
  })

  it('returns null when the split gains fewer than 2 matches over the cell majority', () => {
    // Entry: 2 A + 1 B; rest: 2 C + 1 A; cell majority A (3 matches) -> 2 + 2 - 3 = 1.
    const cell = [
      sample(100, mv('MOVE_A'), true),
      sample(100, mv('MOVE_A'), true),
      sample(100, mv('MOVE_B'), true),
      sample(100, mv('MOVE_C'), false),
      sample(100, mv('MOVE_C'), false),
      sample(100, mv('MOVE_A'), false),
    ]
    expect(entrySplit(cell)).toBeNull()
  })
})
