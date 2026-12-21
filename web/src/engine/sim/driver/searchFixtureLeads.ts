// Searches each selected fight's lead slot with the TS role evaluator: for
// every team index, scores the fight on the same seeds and keeps the lead that
// wins most often. Pure and headless: no React, no node:fs.

import { benchOrders } from './benchStatus'
import { evalFixture } from './evalFixture'
import { fightSpecFor } from './fightSpec'
import { MIN_MARGIN_GAIN, isBetterFixtureScore } from './fixtureScoreCompare'
import type { SimDataBundle } from './loadSimData'
import type {
  PolicyComparisonFight,
  PolicyComparisonFixture,
} from './policyComparison'

export interface LeadScore {
  lead: number
  wins: number
  clean: number
  margin?: number
}

export interface BenchOrderScore {
  tried: number
  species: string[]
  wins: number
  clean: number
  margin: number
}

export interface SearchFixtureLeadEntry {
  fight: number
  trainer: string
  kind: string
  original: number
  chosen: number
  perLead: LeadScore[]
  benchOrder?: BenchOrderScore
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

/** Applies a benchOrder-style permutation: order[i] is the original fixture
 * slot whose member now occupies slot i. Every member keeps its own set, item
 * and role, and fight.lead is moved to where the old lead mon lands. */
function applyBenchOrder(
  fight: PolicyComparisonFight,
  order: readonly number[],
): PolicyComparisonFight {
  const copy = structuredClone(fight)
  const team = order.map((slot) => copy.team[slot]!)
  const lead = order.indexOf(fight.lead)
  return { ...copy, team, lead: lead >= 0 ? lead : copy.lead }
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
    let chosenFight: PolicyComparisonFight = fight
    if (chosen !== fight.lead) {
      const copy = structuredClone(fight)
      copy.lead = chosen
      chosenFight = copy
    }

    let benchOrder: BenchOrderScore | undefined
    if (!allErrored) {
      const defeated = [...(fight.defeated ?? []), ...(fight.buffsOff ?? [])]
      const fightSpec = fightSpecFor(data, fight.trainer, { defeated: new Set(defeated) })
      const orders = benchOrders(fightSpec, fight.team.length, chosen)
      if (orders.length > 1) {
        const chosenRow = perLead.find((row) => row.lead === chosen)
        let bestScore = {
          wins: chosenRow?.wins ?? 0,
          clean: chosenRow?.clean ?? 0,
          margin: chosenRow?.margin ?? 0,
        }
        let bestFight = chosenFight
        for (let i = 1; i < orders.length; i++) {
          const candidateFight = applyBenchOrder(chosenFight, orders[i]!)
          const score = evalFixture(
            data,
            { source: fixture.source, fights: [candidateFight] },
            { games, seedOffset },
          )
          const row = score.fights[0]!
          if (row.error !== undefined) continue
          const candidateScore = {
            wins: row.wins,
            clean: row.clean,
            margin: row.margin ?? 0,
          }
          if (isBetterFixtureScore(candidateScore, bestScore)) {
            bestScore = candidateScore
            bestFight = candidateFight
          }
        }
        chosenFight = bestFight
        benchOrder = {
          tried: orders.length,
          species: chosenFight.team.map((member) => member.species),
          wins: bestScore.wins,
          clean: bestScore.clean,
          margin: bestScore.margin,
        }
      }
    }
    fights[index] = chosenFight
    report.push({
      fight: index,
      trainer: fight.trainer,
      kind: fight.kind,
      original: fight.lead,
      chosen,
      perLead,
      ...(benchOrder ? { benchOrder } : {}),
    })
  }

  return { fixture: { ...fixture, fights }, report }
}
