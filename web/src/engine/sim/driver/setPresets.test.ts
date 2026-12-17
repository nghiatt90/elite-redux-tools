/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { explainVariants } from './explainVariants'
import { loadSimData } from './loadSimData'
import { PRESETS, buildUnitSets } from './setBuilder'
import { EV_TEMPLATES } from './solver'

const data = loadSimData()

const TRAINER = 'TRAINER_ROXANNE_1'
const SPECIES = 'SPECIES_AIPOM'

function firstAbility(speciesId: string): string {
  const species = data.speciesById.get(speciesId)!
  const rawAbilities = (species.abilities ?? []) as (string | null)[]
  const ability = rawAbilities.find((a): a is string => Boolean(a) && a !== 'ABILITY_NONE')
  if (!ability) throw new Error(`no ability for ${speciesId}`)
  return ability
}

describe('pl1217ai: bulky EV presets in the set builder', () => {
  it('PRESETS has 4 entries: the two old offensive presets first, then the two bulky ones', () => {
    expect(PRESETS).toHaveLength(4)
    expect(PRESETS[0]).toEqual({ nature: 'NATURE_ADAMANT', evs: EV_TEMPLATES.atkSpe })
    expect(PRESETS[1]).toEqual({ nature: 'NATURE_MODEST', evs: EV_TEMPLATES.spaSpe })
    expect(PRESETS[2]).toEqual({ nature: 'NATURE_ADAMANT', evs: EV_TEMPLATES.hpAtk })
    expect(PRESETS[3]).toEqual({ nature: 'NATURE_MODEST', evs: EV_TEMPLATES.hpSpa })
  })

  it('onlyVariant with evs selects the matching spread', { timeout: 120_000 }, () => {
    const ability = firstAbility(SPECIES)
    const result = buildUnitSets(data, [TRAINER], [SPECIES], 1, {
      onlyVariant: { ability, nature: 'NATURE_ADAMANT', evs: EV_TEMPLATES.hpAtk },
    })
    const set = result.sets[0]![0]!
    expect(set.evs).toEqual(EV_TEMPLATES.hpAtk)
    expect(set.evs).not.toEqual(EV_TEMPLATES.atkSpe)

    // Negative case: an EV spread no preset has throws rather than silently matching
    // the ability+nature variants.
    expect(() =>
      buildUnitSets(data, [TRAINER], [SPECIES], 1, {
        onlyVariant: { ability, nature: 'NATURE_ADAMANT', evs: EV_TEMPLATES.hpDef },
      }),
    ).toThrow(/no variant matches/)
  })

  it('the unrestricted builder scores at least as high as either old preset alone', { timeout: 300_000 }, () => {
    const unrestricted = buildUnitSets(data, [TRAINER], [SPECIES], 1, { maxUtility: 1 })
    const chosenScore = unrestricted.unitScores[0]![0]!
    const ability = unrestricted.sets[0]![0]!.ability!
    const oldPresetScores = [
      buildUnitSets(data, [TRAINER], [SPECIES], 1, {
        maxUtility: 1,
        onlyVariant: { ability, nature: 'NATURE_ADAMANT', evs: EV_TEMPLATES.atkSpe },
      }).unitScores[0]![0]!,
      buildUnitSets(data, [TRAINER], [SPECIES], 1, {
        maxUtility: 1,
        onlyVariant: { ability, nature: 'NATURE_MODEST', evs: EV_TEMPLATES.spaSpe },
      }).unitScores[0]![0]!,
    ]
    expect(chosenScore).toBeGreaterThanOrEqual(Math.max(...oldPresetScores))
  })

  it('explainVariants returns 4 rows per ability with distinct EV spreads', { timeout: 300_000 }, () => {
    const rows = explainVariants(data, TRAINER, SPECIES)
    const species = data.speciesById.get(SPECIES)!
    const rawAbilities = (species.abilities ?? []) as (string | null)[]
    const abilities = new Set(
      rawAbilities.filter((a): a is string => Boolean(a) && a !== 'ABILITY_NONE'),
    )
    // Old code produced 2 rows per ability (3 for Politoed); with the bulky presets
    // each ability gets one row per PRESETS entry.
    expect(rows).toHaveLength(4 * abilities.size)
    for (const ability of abilities) {
      const forAbility = rows.filter((r) => r.ability === ability)
      expect(forAbility).toHaveLength(4)
      const spreads = new Set(forAbility.map((r) => JSON.stringify(r.evs)))
      expect(spreads.size).toBe(4)
    }
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i - 1]!.unitScore).toBeGreaterThanOrEqual(rows[i]!.unitScore)
    }
  })
})
