/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'
import { bestCellSplit } from './distillCellSplit'
import { distillFight, sampleAgreement, type DistillSample } from './distillPlaybook'
import {
  bestFoeHpSplit,
  bestHpSplit,
  bestKoSplit,
  bestOurKoSplit,
  splitByFoeFaster,
} from './distillSplit'
import type { PlaybookAction } from './playbook'

const mv = (id: string): PlaybookAction => ({ move: id })
const sw = (id: string): PlaybookAction => ({ switch: id })

function sample(
  ourHpPct: number,
  action: PlaybookAction,
  foeSpecies = 'SPECIES_X',
  foeCanKo = false,
  ourCanKo = false,
  foeHpPct = 100,
  foeFaster = false,
): DistillSample {
  return {
    ourSpecies: 'SPECIES_A',
    foeSpecies,
    ourHpPct,
    foeHpPct,
    action,
    onEntry: false,
    foeCanKo,
    ourCanKo,
    foeFaster,
    ourAtkStage: 0,
    ourSpaStage: 0,
  }
}

function repeat(
  count: number,
  ourHpPct: number,
  action: PlaybookAction,
  foeCanKo = false,
  ourCanKo = false,
  foeHpPct = 100,
  foeFaster = false,
): DistillSample[] {
  return Array.from({ length: count }, () =>
    sample(ourHpPct, action, 'SPECIES_X', foeCanKo, ourCanKo, foeHpPct, foeFaster),
  )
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
      score: 10,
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

describe('bestFoeHpSplit', () => {
  it('splits a cell by foe HP when our HP and KO flags do not', () => {
    const cell = [
      ...repeat(5, 100, mv('MOVE_X'), false, false, 20),
      ...repeat(5, 100, mv('MOVE_Y'), false, false, 90),
    ]
    const split = bestFoeHpSplit(cell)
    expect(split).toEqual({
      threshold: 50,
      low: { move: 'MOVE_X' },
      high: { move: 'MOVE_Y' },
      score: 10,
    })
    expect(split!.threshold).toBeGreaterThanOrEqual(30)
    expect(split!.threshold).toBeLessThanOrEqual(90)

    const fight = distillFight(
      { trainer: 'TRAINER_TEST', team: ['SPECIES_A'] },
      [{ won: true, samples: cell, replacements: [] }],
    )
    expect(fight.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'], foeHpPctBelow: 50 }, do: { move: 'MOVE_X' } },
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_Y' } },
      { do: { move: 'MOVE_X' } },
    ])
  })

  it('returns null when a side has fewer than 4 samples', () => {
    expect(
      bestFoeHpSplit([
        ...repeat(4, 100, mv('MOVE_X'), false, false, 20),
        ...repeat(3, 100, mv('MOVE_Y'), false, false, 90),
      ]),
    ).toBeNull()
    expect(
      bestFoeHpSplit([
        ...repeat(3, 100, mv('MOVE_X'), false, false, 20),
        ...repeat(4, 100, mv('MOVE_Y'), false, false, 90),
      ]),
    ).toBeNull()
  })

  it('prefers the our-HP split over the foe-HP split when both score the same', () => {
    const cell = [
      ...repeat(4, 90, mv('MOVE_HIGH'), false, false, 90),
      ...repeat(4, 10, mv('MOVE_LOW'), false, false, 10),
    ]
    expect(bestHpSplit(cell)?.score).toBe(8)
    expect(bestFoeHpSplit(cell)?.score).toBe(8)
    const fight = distillFight(
      { trainer: 'TRAINER_TEST', team: ['SPECIES_A'] },
      [{ won: true, samples: cell, replacements: [] }],
    )
    expect(fight.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'], ourHpPctBelow: 50 }, do: { move: 'MOVE_LOW' } },
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_HIGH' } },
      { do: { move: 'MOVE_HIGH' } },
    ])
  })
})

describe('bestKoSplit', () => {
  it('splits a cell by foeCanKo with identical HP values', () => {
    const cell = [
      ...repeat(6, 100, sw('SPECIES_B'), true),
      ...repeat(6, 100, mv('MOVE_M'), false),
    ]
    expect(bestKoSplit(cell)).toEqual({
      ko: { switch: 'SPECIES_B' },
      safe: { move: 'MOVE_M' },
      score: 12,
    })

    const fight = distillFight(
      { trainer: 'TRAINER_TEST', team: ['SPECIES_A'] },
      [{ won: true, samples: cell, replacements: [] }],
    )
    expect(fight.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'], foeCanKo: true }, do: { switch: 'SPECIES_B' } },
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_M' } },
      { do: { switch: 'SPECIES_B' } },
    ])
  })

  it('returns null when foeCanKo does not separate the actions', () => {
    expect(
      bestKoSplit([
        ...repeat(6, 100, sw('SPECIES_B'), true),
        ...repeat(6, 100, sw('SPECIES_B'), false),
      ]),
    ).toBeNull()
  })

  it('returns null when a side has fewer than 4 samples or the gain is under 2', () => {
    expect(
      bestKoSplit([
        ...repeat(4, 100, sw('SPECIES_B'), true),
        ...repeat(3, 100, mv('MOVE_M'), false),
      ]),
    ).toBeNull()

    // ko majority MOVE_A (5 of 6), safe majority MOVE_C (3 of 6, listed first);
    // overall majority MOVE_A (8 of 12), so the split gains 5 + 3 - 8 = 0.
    const lowGain = [
      ...repeat(5, 100, mv('MOVE_A'), true),
      ...repeat(1, 100, mv('MOVE_B'), true),
      ...repeat(3, 100, mv('MOVE_C'), false),
      ...repeat(3, 100, mv('MOVE_A'), false),
    ]
    expect(bestKoSplit(lowGain)).toBeNull()
  })

  it('prefers the foeCanKo split when both splits score the same', () => {
    const cell = [
      ...repeat(4, 90, mv('MOVE_HIGH'), true),
      ...repeat(4, 10, mv('MOVE_LOW'), false),
    ]
    expect(bestKoSplit(cell)?.score).toBe(8)
    expect(bestHpSplit(cell)?.score).toBe(8)
    const fight = distillFight(
      { trainer: 'TRAINER_TEST', team: ['SPECIES_A'] },
      [{ won: true, samples: cell, replacements: [] }],
    )
    expect(fight.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'], foeCanKo: true }, do: { move: 'MOVE_HIGH' } },
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_LOW' } },
      { do: { move: 'MOVE_HIGH' } },
    ])
  })
})

describe('bestOurKoSplit', () => {
  it('splits a cell by ourCanKo with identical HP values and foeCanKo false', () => {
    const cell = [
      ...repeat(5, 100, mv('MOVE_X'), false, true),
      ...repeat(5, 100, mv('MOVE_Y'), false, false),
    ]
    expect(bestOurKoSplit(cell)).toEqual({
      ko: { move: 'MOVE_X' },
      safe: { move: 'MOVE_Y' },
      score: 10,
    })

    const fight = distillFight(
      { trainer: 'TRAINER_TEST', team: ['SPECIES_A'] },
      [{ won: true, samples: cell, replacements: [] }],
    )
    expect(fight.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'], ourCanKo: true }, do: { move: 'MOVE_X' } },
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_Y' } },
      { do: { move: 'MOVE_X' } },
    ])
  })

  it('returns null when one side has fewer than 4 samples', () => {
    expect(
      bestOurKoSplit([
        ...repeat(4, 100, mv('MOVE_X'), false, true),
        ...repeat(3, 100, mv('MOVE_Y'), false, false),
      ]),
    ).toBeNull()
    expect(
      bestOurKoSplit([
        ...repeat(3, 100, mv('MOVE_X'), false, true),
        ...repeat(4, 100, mv('MOVE_Y'), false, false),
      ]),
    ).toBeNull()
  })

  it('prefers the ourCanKo split over the HP split when both score the same', () => {
    const cell = [
      ...repeat(4, 90, mv('MOVE_HIGH'), false, true),
      ...repeat(4, 10, mv('MOVE_LOW'), false, false),
    ]
    expect(bestOurKoSplit(cell)?.score).toBe(8)
    expect(bestHpSplit(cell)?.score).toBe(8)
    const fight = distillFight(
      { trainer: 'TRAINER_TEST', team: ['SPECIES_A'] },
      [{ won: true, samples: cell, replacements: [] }],
    )
    expect(fight.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'], ourCanKo: true }, do: { move: 'MOVE_HIGH' } },
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_LOW' } },
      { do: { move: 'MOVE_HIGH' } },
    ])
  })
})

describe('splitByFoeFaster', () => {
  it('splits a cell by foeFaster with identical HP values and KO flags false', () => {
    const cell = [
      ...repeat(5, 100, sw('SPECIES_B'), false, false, 100, true),
      ...repeat(5, 100, mv('MOVE_M'), false, false, 100, false),
    ]
    expect(splitByFoeFaster(cell)).toEqual({
      fast: { switch: 'SPECIES_B' },
      slow: { move: 'MOVE_M' },
      score: 10,
    })

    const fight = distillFight(
      { trainer: 'TRAINER_TEST', team: ['SPECIES_A'] },
      [{ won: true, samples: cell, replacements: [] }],
    )
    expect(fight.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'], foeFaster: true }, do: sw('SPECIES_B') },
      { if: { foe: ['SPECIES_X'] }, do: mv('MOVE_M') },
      { do: sw('SPECIES_B') },
    ])
  })

  it('returns null when one side has fewer than 4 samples', () => {
    expect(
      splitByFoeFaster([
        ...repeat(4, 100, sw('SPECIES_B'), false, false, 100, true),
        ...repeat(3, 100, mv('MOVE_M'), false, false, 100, false),
      ]),
    ).toBeNull()
    expect(
      splitByFoeFaster([
        ...repeat(3, 100, sw('SPECIES_B'), false, false, 100, true),
        ...repeat(4, 100, mv('MOVE_M'), false, false, 100, false),
      ]),
    ).toBeNull()
  })

  it('returns null when foeFaster does not separate the actions', () => {
    expect(
      splitByFoeFaster([
        ...repeat(6, 100, sw('SPECIES_B'), false, false, 100, true),
        ...repeat(6, 100, sw('SPECIES_B'), false, false, 100, false),
      ]),
    ).toBeNull()
  })
})

describe('bestCellSplit foeFaster tie order', () => {
  const FAST_HP = 10
  const SLOW_HP = 90
  const fast = (overrides: {
    foeCanKo?: boolean
    ourCanKo?: boolean
    ourHpPct?: number
    foeHpPct?: number
  }) =>
    sample(
      overrides.ourHpPct ?? FAST_HP,
      sw('SPECIES_B'),
      'SPECIES_X',
      overrides.foeCanKo ?? false,
      overrides.ourCanKo ?? false,
      overrides.foeHpPct ?? FAST_HP,
      true,
    )
  const slow = (overrides: {
    foeCanKo?: boolean
    ourCanKo?: boolean
    ourHpPct?: number
    foeHpPct?: number
  }) =>
    sample(
      overrides.ourHpPct ?? SLOW_HP,
      mv('MOVE_M'),
      'SPECIES_X',
      overrides.foeCanKo ?? false,
      overrides.ourCanKo ?? false,
      overrides.foeHpPct ?? SLOW_HP,
      false,
    )
  const both = (
    count: number,
    ctor: typeof fast,
    overrides: Parameters<typeof fast>[0],
  ) => Array.from({ length: count }, () => ctor(overrides))

  it('ranks foeFaster after foeCanKo when all five splits tie', () => {
    const cell = [
      ...both(4, fast, { foeCanKo: true, ourCanKo: true }),
      ...both(4, slow, { foeCanKo: false, ourCanKo: false }),
    ]
    expect(bestCellSplit(cell)?.cond).toEqual({ foeCanKo: true })
  })

  it('ranks foeFaster after ourCanKo when foeCanKo does not split', () => {
    const cell = [
      ...both(4, fast, { ourCanKo: true }),
      ...both(4, slow, { ourCanKo: false }),
    ]
    expect(bestCellSplit(cell)?.cond).toEqual({ ourCanKo: true })
  })

  it('ranks foeFaster after the HP split when KO flags do not split', () => {
    const cell = [...both(4, fast, {}), ...both(4, slow, {})]
    expect(bestCellSplit(cell)?.cond).toEqual({ ourHpPctBelow: 50 })
  })

  it('ranks foeFaster after the foe-HP split when our HP does not split', () => {
    const cell = [
      ...both(4, fast, { ourHpPct: 50, foeHpPct: FAST_HP }),
      ...both(4, slow, { ourHpPct: 50, foeHpPct: SLOW_HP }),
    ]
    expect(bestCellSplit(cell)?.cond).toEqual({ foeHpPctBelow: 50 })
  })

  it('picks foeFaster when no other condition splits the cell', () => {
    const cell = [
      ...both(4, fast, { ourHpPct: 50, foeHpPct: 50 }),
      ...both(4, slow, { ourHpPct: 50, foeHpPct: 50 }),
    ]
    expect(bestCellSplit(cell)?.cond).toEqual({ foeFaster: true })
  })
})

describe('cellSplitRules depth 2', () => {
  const SPEC = { trainer: 'TRAINER_TEST', team: ['SPECIES_A'] }
  const fightOf = (cell: DistillSample[], maxSplitDepth: 1 | 2) =>
    distillFight(SPEC, [{ won: true, samples: cell, replacements: [] }], maxSplitDepth)

  it('splits a low-HP side again by foeCanKo to reproduce all 20 samples', () => {
    // action = switch B iff (ourHpPct < 50 AND foeCanKo), else move X.
    // 6/4/5/5 rather than 5/5/5/5: an even low side ties on its HP split,
    // scoring 15 against the 15 move X majority (gain 0), so no first split.
    const cell = [
      ...repeat(6, 20, sw('SPECIES_B'), true),
      ...repeat(4, 20, mv('MOVE_X'), false),
      ...repeat(5, 80, mv('MOVE_X'), true),
      ...repeat(5, 80, mv('MOVE_X'), false),
    ]
    const depth2 = fightOf(cell, 2)
    expect(sampleAgreement(depth2, cell)).toEqual({ agree: 20, total: 20 })
    expect(depth2.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'], ourHpPctBelow: 50, foeCanKo: true }, do: sw('SPECIES_B') },
      { if: { foe: ['SPECIES_X'], ourHpPctBelow: 50 }, do: mv('MOVE_X') },
      { if: { foe: ['SPECIES_X'] }, do: mv('MOVE_X') },
      { do: mv('MOVE_X') },
    ])

    const depth1 = fightOf(cell, 1)
    expect(sampleAgreement(depth1, cell)).toEqual({ agree: 16, total: 20 })
    expect(depth1.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'], ourHpPctBelow: 50 }, do: sw('SPECIES_B') },
      { if: { foe: ['SPECIES_X'] }, do: mv('MOVE_X') },
      { do: mv('MOVE_X') },
    ])
  })

  it('adds no second split when both sides are pure after the first split', () => {
    const cell = [...repeat(8, 20, sw('SPECIES_B')), ...repeat(8, 80, mv('MOVE_X'))]
    const depth2 = fightOf(cell, 2)
    expect(depth2.rules).toEqual(fightOf(cell, 1).rules)
    expect(sampleAgreement(depth2, cell)).toEqual({ agree: 16, total: 16 })
  })

  it('rejects a second split whose condition key repeats the first split key', () => {
    // First split: ourHpPctBelow 50 (low 5 move X vs high 6 switch B + 4 move X).
    // The high side's own best split is ourHpPctBelow 60, the same key.
    const cell = [
      ...repeat(5, 20, mv('MOVE_X')),
      ...repeat(6, 50, sw('SPECIES_B')),
      ...repeat(4, 70, mv('MOVE_X')),
    ]
    const high = cell.filter((s) => s.ourHpPct >= 50)
    expect(bestCellSplit(high)?.cond).toEqual({ ourHpPctBelow: 60 })
    const depth2 = fightOf(cell, 2)
    expect(depth2.rules).toEqual(fightOf(cell, 1).rules)
    expect(depth2.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'], ourHpPctBelow: 50 }, do: mv('MOVE_X') },
      { if: { foe: ['SPECIES_X'] }, do: sw('SPECIES_B') },
      { do: mv('MOVE_X') },
    ])
  })

  it('splits the no side by foeCanKo after the first split and keeps first-match order', () => {
    const cell = [
      ...repeat(6, 20, sw('SPECIES_B'), false),
      ...repeat(4, 80, sw('SPECIES_B'), true),
      ...repeat(6, 80, mv('MOVE_X'), false),
    ]
    const depth2 = fightOf(cell, 2)
    expect(sampleAgreement(depth2, cell)).toEqual({ agree: 16, total: 16 })
    expect(depth2.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'], ourHpPctBelow: 50 }, do: sw('SPECIES_B') },
      { if: { foe: ['SPECIES_X'], foeCanKo: true }, do: sw('SPECIES_B') },
      { if: { foe: ['SPECIES_X'] }, do: mv('MOVE_X') },
      { do: sw('SPECIES_B') },
    ])
    expect(sampleAgreement(fightOf(cell, 1), cell)).toEqual({ agree: 12, total: 16 })
  })
})
