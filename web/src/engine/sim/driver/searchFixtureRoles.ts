// Searches each selected fight's team members over per-slot role labels with
// the TS role evaluator, scoring every candidate on the same seeds. Pure and
// headless: no React, no node:fs.

import { evalFixture } from './evalFixture'
import type { SimDataBundle } from './loadSimData'
import {
  roleNameFor,
  type PolicyComparisonFight,
  type PolicyComparisonFixture,
} from './policyComparison'
import type { RoleName } from './rolePolicy'
import type { FixtureScore } from './searchFixtureSets'

export const DEFAULT_ROLES: RoleName[] = [
  'attacker',
  'setupSweeper',
  'pivot',
  'staller',
  'support',
  'leadHazard',
]

export interface SearchFixtureRolesOptions {
  games: number
  fights?: number[]
  seedOffset?: number
  roles?: readonly RoleName[]
}

export interface FixtureRoleChange {
  slot: number
  from: string
  to: RoleName
}

export interface SearchFixtureRolesEntry {
  fight: number
  trainer: string
  kind: string
  baseline: FixtureScore
  final: FixtureScore
  evals: number
  changes: FixtureRoleChange[]
  error?: string
}

export interface SearchFixtureRolesResult {
  fixture: PolicyComparisonFixture
  report: SearchFixtureRolesEntry[]
}

// More wins, then higher clean. Strictly better only, so ties keep the current
// role.
function isBetter(candidate: FixtureScore, current: FixtureScore): boolean {
  return (
    candidate.wins > current.wins ||
    (candidate.wins === current.wins && candidate.clean > current.clean)
  )
}

interface EvalOutcome {
  score: FixtureScore
  errored: boolean
}

export function searchFixtureRoles(
  data: SimDataBundle,
  fixture: PolicyComparisonFixture,
  options: SearchFixtureRolesOptions,
): SearchFixtureRolesResult {
  const { games, seedOffset = 0 } = options
  const roles = options.roles ?? DEFAULT_ROLES
  const selected = options.fights ?? fixture.fights.map((_, index) => index)
  const indices = [...selected].sort((a, b) => a - b)

  const fights = [...fixture.fights]
  const report: SearchFixtureRolesEntry[] = []

  const evalFight = (fight: PolicyComparisonFight): EvalOutcome => {
    const scored = evalFixture(
      data,
      { source: fixture.source, fights: [fight] },
      { games, seedOffset },
    )
    const row = scored.fights[0]!
    return {
      score: { wins: row.wins, clean: row.clean },
      errored: row.error !== undefined,
    }
  }

  for (const index of indices) {
    const fight = fixture.fights[index]
    if (fight === undefined) {
      throw new Error(`searchFixtureRoles: fight index ${index} is out of range`)
    }

    let evals = 0
    const baselineOutcome = evalFight(fight)
    evals++
    const baseline = baselineOutcome.score

    if (baselineOutcome.errored) {
      report.push({
        fight: index,
        trainer: fight.trainer,
        kind: fight.kind,
        baseline,
        final: baseline,
        evals,
        changes: [],
        error: 'baseline errored',
      })
      continue
    }

    let currentScore = baselineOutcome.score
    const team = fight.team.map((member) => structuredClone(member))
    const changes: FixtureRoleChange[] = []

    for (let slot = 0; slot < team.length; slot++) {
      for (const role of roles) {
        const currentRole = roleNameFor(team[slot]!.role)
        if (role === currentRole) continue
        const from = team[slot]!.role
        const candidateTeam = team.map((member) => structuredClone(member))
        candidateTeam[slot] = { ...candidateTeam[slot]!, role }
        const candidateFight: PolicyComparisonFight = {
          ...fight,
          team: candidateTeam,
        }
        const outcome = evalFight(candidateFight)
        evals++
        if (outcome.errored) continue
        if (isBetter(outcome.score, currentScore)) {
          team[slot] = structuredClone(candidateTeam[slot]!)
          currentScore = outcome.score
          changes.push({ slot, from, to: role })
        }
      }
    }

    if (changes.length > 0) {
      fights[index] = { ...structuredClone(fight), team }
    }

    report.push({
      fight: index,
      trainer: fight.trainer,
      kind: fight.kind,
      baseline,
      final: currentScore,
      evals,
      changes,
    })
  }

  return { fixture: { ...fixture, fights }, report }
}
