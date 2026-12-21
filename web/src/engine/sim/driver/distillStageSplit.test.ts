/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'
import { bestCellSplit } from './distillCellSplit'
import { distillFight, sampleAgreement, type DistillSample } from './distillPlaybook'
import { bestStageDropSplit } from './distillSplit'
import type { PlaybookAction } from './playbook'

const mv = (id: string): PlaybookAction => ({ move: id })
const sw = (id: string): PlaybookAction => ({ switch: id })

function sample(
  action: PlaybookAction,
  ourAtkStage = 0,
  ourSpaStage = 0,
  overrides: { ourHpPct?: number; foeHpPct?: number; foeFaster?: boolean } = {},
): DistillSample {
  return {
    ourSpecies: 'SPECIES_A',
    foeSpecies: 'SPECIES_X',
    ourHpPct: overrides.ourHpPct ?? 100,
    foeHpPct: overrides.foeHpPct ?? 100,
    action,
    onEntry: false,
    foeCanKo: false,
    ourCanKo: false,
    foeFaster: overrides.foeFaster ?? false,
    ourAtkStage,
    ourSpaStage,
  }
}

function repeat(
  count: number,
  action: PlaybookAction,
  ourAtkStage = 0,
  ourSpaStage = 0,
  overrides: { ourHpPct?: number; foeHpPct?: number; foeFaster?: boolean } = {},
): DistillSample[] {
  return Array.from({ length: count }, () => sample(action, ourAtkStage, ourSpaStage, overrides))
}

const LEAF_STORM = mv('MOVE_LEAF_STORM')
const SWITCH_POLITOED = sw('SPECIES_POLITOED')

function dropCell(): DistillSample[] {
  return [
    ...repeat(6, LEAF_STORM, 0, 0),
    ...repeat(6, SWITCH_POLITOED, 0, -2),
  ]
}

describe('bestStageDropSplit', () => {
  it('splits a cell on our Sp. Atk stage dropping below 0', () => {
    expect(bestStageDropSplit(dropCell())).toEqual({
      stat: 'spa',
      dropped: { switch: 'SPECIES_POLITOED' },
      ok: { move: 'MOVE_LEAF_STORM' },
      score: 12,
    })
  })

  it('returns null when all stat stages are 0', () => {
    const cell = [...repeat(6, LEAF_STORM), ...repeat(6, SWITCH_POLITOED)]
    expect(bestStageDropSplit(cell)).toBeNull()
  })

  it('returns null when one side has fewer than 4 samples', () => {
    expect(
      bestStageDropSplit([
        ...repeat(4, LEAF_STORM, 0, 0),
        ...repeat(3, SWITCH_POLITOED, 0, -2),
      ]),
    ).toBeNull()
    expect(
      bestStageDropSplit([
        ...repeat(3, LEAF_STORM, 0, 0),
        ...repeat(4, SWITCH_POLITOED, 0, -2),
      ]),
    ).toBeNull()
  })

  it('returns null when the stage drop does not separate the actions', () => {
    expect(
      bestStageDropSplit([
        ...repeat(6, LEAF_STORM, 0, 0),
        ...repeat(6, LEAF_STORM, 0, -2),
      ]),
    ).toBeNull()
  })

  it('returns null when the split gains fewer than 2 samples', () => {
    // ok: 4 Leaf Storm; dropped: 3 switch + 2 Leaf Storm.
    // Cell majority Leaf Storm (6 of 9, baseline 6); split = 4 + 3 = 7; gain 1.
    const gainOne = [
      ...repeat(4, LEAF_STORM, 0, 0),
      ...repeat(3, SWITCH_POLITOED, 0, -2),
      ...repeat(2, LEAF_STORM, 0, -2),
    ]
    expect(bestStageDropSplit(gainOne)).toBeNull()

    // ok: 4 Leaf Storm + 1 switch; dropped: 3 switch + 1 Leaf Storm.
    // Cell majority Leaf Storm (5 of 9, baseline 5); split = 4 + 3 = 7; gain 2.
    const gainTwo = [
      ...repeat(4, LEAF_STORM, 0, 0),
      ...repeat(1, SWITCH_POLITOED, 0, 0),
      ...repeat(3, SWITCH_POLITOED, 0, -2),
      ...repeat(1, LEAF_STORM, 0, -2),
    ]
    expect(bestStageDropSplit(gainTwo)?.score).toBe(7)
  })

  it('prefers atk when the atk and spa splits tie', () => {
    const cell = [
      ...repeat(6, LEAF_STORM, 0, 0),
      ...repeat(6, SWITCH_POLITOED, -1, -1),
    ]
    expect(bestStageDropSplit(cell)).toEqual({
      stat: 'atk',
      dropped: { switch: 'SPECIES_POLITOED' },
      ok: { move: 'MOVE_LEAF_STORM' },
      score: 12,
    })
  })
})

describe('bestCellSplit stage drop', () => {
  it('emits ourStageAtLeast with yes = ok and no = dropped', () => {
    const split = bestCellSplit(dropCell())
    expect(split).toEqual({
      cond: { ourStageAtLeast: { stat: 'spa', n: 0 } },
      yes: { move: 'MOVE_LEAF_STORM' },
      no: { switch: 'SPECIES_POLITOED' },
      score: 12,
      yesSamples: repeat(6, LEAF_STORM, 0, 0),
      noSamples: repeat(6, SWITCH_POLITOED, 0, -2),
    })
  })

  it('distils an ourStageAtLeast rule that reproduces the cell', () => {
    const cell = dropCell()
    const fight = distillFight(
      { trainer: 'TRAINER_TEST', team: ['SPECIES_A'] },
      [{ won: true, samples: cell, replacements: [] }],
    )
    expect(fight.rules.SPECIES_A).toEqual([
      {
        if: { foe: ['SPECIES_X'], ourStageAtLeast: { stat: 'spa', n: 0 } },
        do: mv('MOVE_LEAF_STORM'),
      },
      { if: { foe: ['SPECIES_X'] }, do: sw('SPECIES_POLITOED') },
      { do: mv('MOVE_LEAF_STORM') },
    ])
    expect(sampleAgreement(fight, cell)).toEqual({ agree: 12, total: 12 })
  })

  it('ranks the stage split after foeFaster when both tie', () => {
    const cell = [
      ...repeat(4, LEAF_STORM, 0, 0, { foeFaster: true }),
      ...repeat(4, SWITCH_POLITOED, 0, -2, { foeFaster: false }),
    ]
    expect(bestStageDropSplit(cell)?.score).toBe(8)
    expect(bestCellSplit(cell)?.cond).toEqual({ foeFaster: true })
  })
})

describe('sampleAgreement ourStageAtLeast', () => {
  const fight = {
    trainer: 'TRAINER_TEST',
    replace: [] as string[],
    rules: {
      SPECIES_A: [
        { if: { ourStageAtLeast: { stat: 'spa' as const, n: 0 } }, do: mv('MOVE_LEAF_STORM') },
      ],
    },
  }

  it('matches ourSpaStage >= n and rejects a negative stage', () => {
    expect(sampleAgreement(fight, [sample(LEAF_STORM, 0, 0)])).toEqual({ agree: 1, total: 1 })
    expect(sampleAgreement(fight, [sample(LEAF_STORM, 0, -1)])).toEqual({ agree: 0, total: 1 })
  })

  it('checks ourAtkStage for the atk stat', () => {
    const atkFight = {
      trainer: 'TRAINER_TEST',
      replace: [] as string[],
      rules: {
        SPECIES_A: [{ if: { ourStageAtLeast: { stat: 'atk' as const, n: 0 } }, do: mv('MOVE_LEAF_STORM') }],
      },
    }
    expect(sampleAgreement(atkFight, [sample(LEAF_STORM, 0, -2)])).toEqual({ agree: 1, total: 1 })
    expect(sampleAgreement(atkFight, [sample(LEAF_STORM, -1, 0)])).toEqual({ agree: 0, total: 1 })
  })

  it('treats any other stat as not sample-checkable', () => {
    const defFight = {
      trainer: 'TRAINER_TEST',
      replace: [] as string[],
      rules: {
        SPECIES_A: [{ if: { ourStageAtLeast: { stat: 'def' as const, n: 0 } }, do: mv('MOVE_LEAF_STORM') }],
      },
    }
    expect(sampleAgreement(defFight, [sample(LEAF_STORM, 0, 0)])).toEqual({ agree: 0, total: 1 })
  })
})
