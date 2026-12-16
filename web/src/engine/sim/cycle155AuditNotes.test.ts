// Cycle 155: the ability audit's note partitioner. Gap notes that name no ability
// are counted, not dropped; notes that name a different ability stay out of the row.
import { describe, expect, it } from 'vitest'

import { GAP_NOTE, partitionAuditNotes } from './driver/abilityAuditNotes'

const ABILITY_ID = 'ABILITY_TEST_SUBJECT'
const EMPTY_BASELINE: ReadonlySet<string> = new Set<string>()

describe('partitionAuditNotes', () => {
  it('attributes a note that contains the ability id', () => {
    const note = 'move-end defender ability ABILITY_TEST_SUBJECT is not modelled yet'
    const { attributed, unattributed } = partitionAuditNotes([note], ABILITY_ID, EMPTY_BASELINE)
    expect(attributed).toEqual([note])
    expect(unattributed).toEqual([])
  })

  it('keeps an id-less gap note as unattributed', () => {
    const note = 'move-end target hold effect HOLD_EFFECT_X is not modelled yet'
    const { attributed, unattributed } = partitionAuditNotes([note], ABILITY_ID, EMPTY_BASELINE)
    expect(attributed).toEqual([])
    expect(unattributed).toEqual([note])
  })

  it('drops an id-less gap note that is in the control baseline', () => {
    const note = 'move-end target hold effect HOLD_EFFECT_X is not modelled yet'
    const { attributed, unattributed } = partitionAuditNotes([note], ABILITY_ID, new Set([note]))
    expect(attributed).toEqual([])
    expect(unattributed).toEqual([])
  })

  it('leaves a note naming another ability to that ability', () => {
    const note = 'move-end defender ability ABILITY_OTHER is not modelled yet'
    const { attributed, unattributed } = partitionAuditNotes([note], ABILITY_ID, EMPTY_BASELINE)
    expect(attributed).toEqual([])
    expect(unattributed).toEqual([])
  })

  it('ignores a note with no ability id and no gap phrase', () => {
    const note = 'Stealth Rock damage dealt'
    const { attributed, unattributed } = partitionAuditNotes([note], ABILITY_ID, EMPTY_BASELINE)
    expect(attributed).toEqual([])
    expect(unattributed).toEqual([])
  })

  it('treats the plural "are not modelled" as a gap phrase', () => {
    const note = 'the Monotype Champion type overrides (Fairy/Dragon/Rock) are not modelled'
    expect(GAP_NOTE.test(note)).toBe(true)
    const { attributed, unattributed } = partitionAuditNotes([note], ABILITY_ID, EMPTY_BASELINE)
    expect(attributed).toEqual([])
    expect(unattributed).toEqual([note])
  })
})
