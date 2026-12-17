// Test helper: fast stand-in for buildUnitSets for routing tests that only
// check which fights are emitted/skipped and with what metadata, not set quality.

import type { PlayerMonSpec } from './buildParty'
import type { SimDataBundle } from './loadSimData'
import type { BuildUnitSetsOptions, BuildUnitSetsResult } from './setBuilder'

/** The last `options` argument passed to stubUnitSets, for assertions on
 * levelCaps (e.g. deferred rows). */
export let lastStubOptions: BuildUnitSetsOptions | undefined

export function stubUnitSets(
  data: SimDataBundle,
  _trainerIds: readonly string[],
  speciesIds: readonly string[],
  _k = 3,
  options?: BuildUnitSetsOptions,
): BuildUnitSetsResult {
  lastStubOptions = options
  const sets: PlayerMonSpec[][] = []
  const itemsPerFight: string[][][] = []
  const unitScores: number[][] = []
  for (const speciesId of speciesIds) {
    const species = data.speciesById.get(speciesId)
    if (!species) {
      throw new Error(`stubUnitSets: unknown species ${speciesId}`)
    }
    const rawAbilities = (species.abilities ?? []) as (string | null)[]
    const ability = rawAbilities.find((a) => Boolean(a) && a !== 'ABILITY_NONE') ?? null
    sets.push([
      {
        species: speciesId,
        ability,
        nature: 'NATURE_HARDY',
        evs: {},
        moves: ['MOVE_TACKLE', null, null, null],
      },
    ])
    itemsPerFight.push([['ITEM_LEFTOVERS']])
    unitScores.push([0])
  }
  return { sets, itemsPerFight, unitScores }
}
