/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { explainVariants } from './explainVariants'
import { loadSimData } from './loadSimData'
import { buildUnitSets } from './setBuilder'

const data = loadSimData()

describe('pl1217b: per-variant score report', () => {
  it('Politoed at Steven yields 12 rows: 3 abilities x 4 presets', { timeout: 300_000 }, () => {
    const rows = explainVariants(data, 'TRAINER_STEVEN', 'SPECIES_POLITOED')
    expect(rows).toHaveLength(12)
    expect(new Set(rows.map((r) => r.ability))).toEqual(
      new Set(['ABILITY_STORM_DRAIN', 'ABILITY_UNAWARE', 'ABILITY_HYDRATE']),
    )
    expect(new Set(rows.map((r) => r.nature))).toEqual(
      new Set(['NATURE_ADAMANT', 'NATURE_MODEST']),
    )
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i - 1]!.unitScore).toBeGreaterThanOrEqual(rows[i]!.unitScore)
    }
  })

  it('the top row matches the unrestricted buildUnitSets set 1', { timeout: 120_000 }, () => {
    const rows = explainVariants(data, 'TRAINER_STEVEN', 'SPECIES_POLITOED')
    const top = rows[0]!
    const result = buildUnitSets(data, ['TRAINER_STEVEN'], ['SPECIES_POLITOED'], 1)
    const set = result.sets[0]![0]!
    expect(top.ability).toBe(set.ability)
    expect(top.nature).toBe(set.nature)
    expect(top.moves).toEqual(set.moves.filter((m): m is string => Boolean(m)))
  })

  it('onlyVariant with a nature no preset has throws', { timeout: 120_000 }, () => {
    expect(() =>
      buildUnitSets(data, ['TRAINER_STEVEN'], ['SPECIES_POLITOED'], 1, {
        onlyVariant: { ability: 'ABILITY_STORM_DRAIN', nature: 'NATURE_TIMID' },
      }),
    ).toThrow(/no variant matches/)
  })
})
