// Per-fight team derivation for a fixed 6-species run.
//
// A mon evolves at level L when it reaches L (data/v2.65beta/species.json
// evolution entries are `{ level, to }` or `{ gender, level, to }`; gender is
// ignored because the player's gender is not modelled). At each fight every
// slot is the furthest evolution its own line reaches at that fight's level
// cap, found by `levelCapFor(highestBadgeRange(row).min)`.

import { levelCapFor } from '../innateGate'
import { FIGHTS } from './fights'
import type { SimDataBundle } from './loadSimData'
import { highestBadgeRange } from './progression'

export interface RunFightTeam {
  fightId: string
  cap: number
  species: string[] // same length/order as the base team
  status: 'placed' | 'deferred' | 'excluded' | 'awaitingRoute'
  warnings: string[]
}

interface EvolutionEntry {
  to?: unknown
  level?: unknown
}

/** Furthest evolution of `base` reachable at `cap`, moving forward only.
 * Branches stop at the current species with a warning unless `branchChoice`
 * names one of the eligible `to` ids for that species. */
export function speciesAtCap(
  data: SimDataBundle,
  base: string,
  cap: number,
  branchChoice?: Readonly<Record<string, string>>,
): { species: string; warnings: string[] } {
  let current = base
  const warnings: string[] = []
  const visited = new Set<string>([base])

  for (;;) {
    const entry = data.speciesById.get(current)
    const evolutions: EvolutionEntry[] = Array.isArray(entry?.evolutions) ? entry.evolutions : []
    const eligible = evolutions.filter(
      (e) =>
        typeof e?.to === 'string' &&
        typeof e?.level === 'number' &&
        e.level <= cap,
    )
    if (eligible.length === 0) break

    if (eligible.length === 1) {
      const next = eligible[0]!.to as string
      if (visited.has(next)) break
      visited.add(next)
      current = next
      continue
    }

    const choice = branchChoice?.[current]
    const chosen = eligible.find((e) => e.to === choice)
    if (chosen) {
      const next = chosen.to as string
      if (visited.has(next)) break
      visited.add(next)
      current = next
      continue
    }

    warnings.push(
      `${current}: branch ${eligible.map((e) => e.to as string).join('|')} needs branchChoice`,
    )
    break
  }

  return { species: current, warnings }
}

/** One entry per FIGHTS row in array order, including deferred/excluded/awaitingRoute rows. */
export function deriveRunTeams(
  data: SimDataBundle,
  baseTeam: readonly string[],
  branchChoice?: Readonly<Record<string, string>>,
): RunFightTeam[] {
  for (const base of baseTeam) {
    if (!data.speciesById.has(base)) {
      throw new Error(`deriveRunTeams: unknown base species ${base}`)
    }
  }

  return FIGHTS.map((row) => {
    const cap = levelCapFor(highestBadgeRange(row).min)
    const species: string[] = []
    const warnings: string[] = []
    for (const base of baseTeam) {
      const result = speciesAtCap(data, base, cap, branchChoice)
      species.push(result.species)
      warnings.push(...result.warnings)
    }

    const status: RunFightTeam['status'] =
      row.excluded !== undefined
        ? 'excluded'
        : row.deferred === true
          ? 'deferred'
          : row.awaitingRoute === true
            ? 'awaitingRoute'
            : 'placed'

    return { fightId: row.fightId, cap, species, status, warnings }
  })
}
