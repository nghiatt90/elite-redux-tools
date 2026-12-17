// Per-variant score report: runs buildUnitSets restricted to one ability x nature
// variant so every variant's score and moves can be inspected side by side.

import type { StatKey } from '../../types'
import type { SimDataBundle } from './loadSimData'
import { PRESETS, buildUnitSets, orderPartnerOnlyAbilitiesLast } from './setBuilder'

export interface VariantRow {
  ability: string
  nature: string
  evs: Partial<Record<StatKey, number>>
  unitScore: number
  moves: string[]
  items: string[]
}

/** One row per species ability (deduped, ABILITY_NONE removed, same order as
 * buildUnitSets) x PRESETS entry, sorted by unitScore descending. */
export function explainVariants(
  data: SimDataBundle,
  trainerId: string,
  speciesId: string,
): VariantRow[] {
  const species = data.speciesById.get(speciesId)
  if (!species) throw new Error(`explainVariants: unknown species ${speciesId}`)
  const rawAbilities = (species.abilities ?? []) as (string | null)[]
  const abilities = orderPartnerOnlyAbilitiesLast([...new Set(rawAbilities.filter((a): a is string => Boolean(a) && a !== 'ABILITY_NONE'))])
  const rows: VariantRow[] = []
  for (const ability of abilities) {
    for (const preset of PRESETS) {
      const result = buildUnitSets(data, [trainerId], [speciesId], 1, {
        onlyVariant: { ability, nature: preset.nature, evs: preset.evs },
      })
      rows.push({
        ability,
        nature: preset.nature,
        evs: { ...preset.evs },
        unitScore: result.unitScores[0]![0]!,
        moves: result.sets[0]![0]!.moves.filter((m): m is string => Boolean(m)),
        items: result.itemsPerFight[0]![0]!,
      })
    }
  }
  return rows.sort((a, b) => b.unitScore - a.unitScore)
}
