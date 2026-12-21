// Searches each selected fight's lead slot with the TS role evaluator: for
// every team index, scores the fight on the same seeds and keeps the lead that
// wins most often. Pure and headless: no React, no node:fs.

import { evalFixture } from './evalFixture'
import { MIN_MARGIN_GAIN } from './fixtureScoreCompare'
import type { SimDataBundle } from './loadSimData'
import type { PolicyComparisonFixture } from './policyComparison'

export interface LeadScore {
  lead: number
  wins: number
  clean: number
  margin?: number
}

export interface SearchFixtureLeadEntry {
  fight: number
  trainer: string
  kind: string
  original: number
  chosen: number
  perLead: LeadScore[]
}

export interface SearchFixtureLeadsResult {
  fixture: PolicyComparisonFixture
  report: SearchFixtureLeadEntry[]
}

// Most wins, then higher clean, then higher margin (skipped when wins ===
// clean), where a lead within MIN_MARGIN_GAIN of the best margin counts as
// tied; then the fixture's original lead, then the lowest lead index.
export function pickLead(original: number, results: LeadScore[]): number {
  if (results.length === 0) return original
  let bestWins = -Infinity
  let bestClean = -Infinity
  for (const result of results) {
    if (result.wins > bestWins || (result.wins === bestWins && result.clean > bestClean)) {
      bestWins = result.wins
      bestClean = result.clean
    }
  }
  const scoreTied = results.filter(
    (result) => result.wins === bestWins && result.clean === bestClean,
  )
  let tied = scoreTied
  if (bestWins !== bestClean) {
    const bestMargin = Math.max(...scoreTied.map((result) => result.margin ?? 0))
    tied = scoreTied.filter(
      (result) => bestMargin - (result.margin ?? 0) <= MIN_MARGIN_GAIN + 1e-9,
    )
  }
  if (tied.some((result) => result.lead === original)) return original
  return Math.min(...tied.map((result) => result.lead))
}

export function searchFixtureLeads(
  data: SimDataBundle,
  fixture: PolicyComparisonFixture,
  options: { games: number; fights?: number[]; seedOffset?: number },
): SearchFixtureLeadsResult {
  const { games, seedOffset = 0 } = options
  const selected = options.fights ?? fixture.fights.map((_, index) => index)
  const indices = [...selected].sort((a, b) => a - b)

  const fights = [...fixture.fights]
  const report: SearchFixtureLeadEntry[] = []

  for (const index of indices) {
    const fight = fixture.fights[index]
    if (fight === undefined) {
      throw new Error(`searchFixtureLeads: fight index ${index} is out of range`)
    }
    const perLead: LeadScore[] = []
    let allErrored = true
    for (let lead = 0; lead < fight.team.length; lead++) {
      const copy = structuredClone(fight)
      copy.lead = lead
      const score = evalFixture(
        data,
        { source: fixture.source, fights: [copy] },
        { games, seedOffset },
      )
      const row = score.fights[0]!
      if (row.error === undefined) allErrored = false
      perLead.push({ lead, wins: row.wins, clean: row.clean, margin: row.margin ?? 0 })
    }
    // Every lead erroring (e.g. an unknown trainer) keeps the original lead.
    const chosen = allErrored ? fight.lead : pickLead(fight.lead, perLead)
    if (chosen !== fight.lead) {
      const copy = structuredClone(fight)
      copy.lead = chosen
      fights[index] = copy
    }
    report.push({
      fight: index,
      trainer: fight.trainer,
      kind: fight.kind,
      original: fight.lead,
      chosen,
      perLead,
    })
  }

  return { fixture: { ...fixture, fights }, report }
}
