// Builds a C-bridge fixture (same JSON shape as
// docs/battle-sim/role-policy-test-fights.json) for a fixed 6-species run
// across placed singles fights, using the baseline set builder (no search).

import { FIGHTS, type FightRow } from './fights'
import type { SimDataBundle } from './loadSimData'
import type {
  PolicyComparisonFight,
  PolicyComparisonFixture,
  PolicyComparisonMember,
} from './policyComparison'
import { deriveRunTeams } from './runTeam'
import { buildUnitSets } from './setBuilder'

export interface RunFixtureOptions {
  fightIds?: readonly string[]
  branchChoice?: Readonly<Record<string, string>>
}

export interface RunFixtureSkip {
  fightId: string
  reason: string
}

export interface RunFixtureResult {
  fixture: PolicyComparisonFixture
  fightIds: string[]
  skipped: RunFixtureSkip[]
}

function memberMoves(moves: readonly (string | null)[] | undefined): (string | null)[] {
  return [moves?.[0] ?? null, moves?.[1] ?? null, moves?.[2] ?? null, moves?.[3] ?? null]
}

export function buildRunFixture(
  data: SimDataBundle,
  baseTeam: readonly string[],
  options?: RunFixtureOptions,
): RunFixtureResult {
  const rows = deriveRunTeams(data, baseTeam, options?.branchChoice)
  const fightsById = new Map<string, FightRow>(FIGHTS.map((row) => [row.fightId, row]))

  let selected = rows
  if (options?.fightIds !== undefined) {
    for (const id of options.fightIds) {
      if (!fightsById.has(id)) {
        throw new Error(`buildRunFixture: unknown fight id ${id}`)
      }
    }
    const wanted = new Set(options.fightIds)
    selected = rows.filter((row) => wanted.has(row.fightId))
  }

  const fights: PolicyComparisonFight[] = []
  const fightIds: string[] = []
  const skipped: RunFixtureSkip[] = []

  for (const row of selected) {
    const figRow = fightsById.get(row.fightId)
    if (!figRow) {
      skipped.push({ fightId: row.fightId, reason: `unknown FIGHTS row ${row.fightId}` })
      continue
    }
    if (row.status !== 'placed') {
      skipped.push({ fightId: row.fightId, reason: row.status })
      continue
    }
    if (figRow.format !== 'single') {
      skipped.push({ fightId: row.fightId, reason: `format ${figRow.format}` })
      continue
    }
    if (row.warnings.length > 0) {
      skipped.push({ fightId: row.fightId, reason: row.warnings.join(';') })
      continue
    }

    let built: ReturnType<typeof buildUnitSets>
    try {
      built = buildUnitSets(data, [row.fightId], row.species, 1)
    } catch (err) {
      skipped.push({
        fightId: row.fightId,
        reason: err instanceof Error ? err.message : String(err),
      })
      continue
    }

    const team: PolicyComparisonMember[] = row.species.map((_, i) => {
      const spec = built.sets[i]![0]!
      return {
        species: spec.species,
        ability: spec.ability ?? null,
        item: built.itemsPerFight[i]?.[0]?.[0] ?? null,
        nature: spec.nature ?? 'NATURE_HARDY',
        evs: spec.evs ?? {},
        moves: memberMoves(spec.moves),
        role: 'attacker',
      }
    })

    fights.push({ trainer: row.fightId, kind: 'attack', lead: 0, team })
    fightIds.push(row.fightId)
  }

  return {
    fixture: {
      source: `runFixture baseTeam=${baseTeam.join(',')}`,
      fights,
    },
    fightIds,
    skipped,
  }
}
