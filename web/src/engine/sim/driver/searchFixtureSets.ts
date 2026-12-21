// Searches each selected fight's team members over per-slot set alternatives
// and held items with the TS role evaluator, scoring every candidate on the
// same seeds. Pure and headless: no React, no node:fs.

import { benchStatusBySlot } from './benchStatus'
import type { PlayerMonSpec } from './buildParty'
import { slotEntersOnHazardsFor } from './entryHazardHp'
import { evalFixture } from './evalFixture'
import { fightSpecFor } from './fightSpec'
import { isBetterFixtureScore } from './fixtureScoreCompare'
import type { SimDataBundle } from './loadSimData'
import type {
  PolicyComparisonFight,
  PolicyComparisonFixture,
  PolicyComparisonMember,
} from './policyComparison'
import { buildUnitSets, type BuildUnitSetsResult } from './setBuilder'

export interface SearchFixtureSetsOptions {
  games: number
  fights?: number[]
  seedOffset?: number
  k?: number
  items?: number
  setBuilder?: typeof buildUnitSets // Test seam; default buildUnitSets.
}

export interface FixtureScore {
  wins: number
  clean: number
  margin?: number
}

export interface FixtureMemberSummary {
  moves: (string | null)[]
  item: string | null
  ability: string | null
  nature: string
}

export interface FixtureSetChange {
  slot: number
  from: FixtureMemberSummary
  to: FixtureMemberSummary
}

export interface SearchFixtureSetsEntry {
  fight: number
  trainer: string
  kind: string
  baseline: FixtureScore
  final: FixtureScore
  evals: number
  changes: FixtureSetChange[]
  error?: string
}

export interface SearchFixtureSetsResult {
  fixture: PolicyComparisonFixture
  report: SearchFixtureSetsEntry[]
}

function padMoves(moves: readonly (string | null)[] | undefined): (string | null)[] {
  return [moves?.[0] ?? null, moves?.[1] ?? null, moves?.[2] ?? null, moves?.[3] ?? null]
}

// Builds a fixture member from a builder spec the same way runFixture.ts does,
// keeping the current member's role.
function memberFromSet(
  spec: PlayerMonSpec,
  current: PolicyComparisonMember,
  item: string | null,
): PolicyComparisonMember {
  return {
    species: spec.species,
    ability: spec.ability ?? null,
    item,
    nature: spec.nature ?? 'NATURE_HARDY',
    evs: spec.evs ?? {},
    moves: padMoves(spec.moves),
    role: current.role,
  }
}

function memberMatchesSpec(member: PolicyComparisonMember, spec: PlayerMonSpec): boolean {
  if (member.species !== spec.species) return false
  if (member.ability !== (spec.ability ?? null)) return false
  if (member.nature !== (spec.nature ?? 'NATURE_HARDY')) return false
  const memberMoves = padMoves(member.moves)
  const specMoves = padMoves(spec.moves)
  for (let i = 0; i < 4; i++) {
    if (memberMoves[i] !== specMoves[i]) return false
  }
  const memberEvs = member.evs ?? {}
  const specEvs = spec.evs ?? {}
  const memberKeys = Object.keys(memberEvs).sort()
  const specKeys = Object.keys(specEvs).sort()
  if (memberKeys.length !== specKeys.length) return false
  for (let i = 0; i < memberKeys.length; i++) {
    if (memberKeys[i] !== specKeys[i]) return false
    const key = memberKeys[i] as keyof typeof memberEvs
    if (memberEvs[key] !== specEvs[key]) return false
  }
  return true
}

function summarize(member: PolicyComparisonMember): FixtureMemberSummary {
  return {
    moves: [...member.moves],
    item: member.item,
    ability: member.ability,
    nature: member.nature,
  }
}

function itemCandidatesFor(
  built: BuildUnitSetsResult,
  slot: number,
  setIndex: number,
  limit: number,
): string[] {
  const raw = built.itemsPerFight[slot]?.[setIndex] ?? []
  const seen = new Set<string>()
  const items: string[] = []
  for (const item of raw) {
    if (item === null || item === undefined) continue
    if (seen.has(item)) continue
    seen.add(item)
    items.push(item)
    if (items.length >= limit) break
  }
  return items
}

interface EvalOutcome {
  score: FixtureScore
  errored: boolean
}

export function searchFixtureSets(
  data: SimDataBundle,
  fixture: PolicyComparisonFixture,
  options: SearchFixtureSetsOptions,
): SearchFixtureSetsResult {
  const { games, seedOffset = 0, k = 3, items = 3 } = options
  const selected = options.fights ?? fixture.fights.map((_, index) => index)
  const indices = [...selected].sort((a, b) => a - b)

  const fights = [...fixture.fights]
  const report: SearchFixtureSetsEntry[] = []

  const evalFight = (fight: PolicyComparisonFight): EvalOutcome => {
    const scored = evalFixture(
      data,
      { source: fixture.source, fights: [fight] },
      { games, seedOffset },
    )
    const row = scored.fights[0]!
    return {
      score: { wins: row.wins, clean: row.clean, margin: row.margin ?? 0 },
      errored: row.error !== undefined,
    }
  }

  for (const index of indices) {
    const fight = fixture.fights[index]
    if (fight === undefined) {
      throw new Error(`searchFixtureSets: fight index ${index} is out of range`)
    }

    let built: BuildUnitSetsResult
    try {
      const defeated = [...(fight.defeated ?? []), ...(fight.buffsOff ?? [])]
      const fightSpec = fightSpecFor(data, fight.trainer, { defeated: new Set(defeated) })
      const slotStatus1 = benchStatusBySlot(fightSpec, fight.team.length, fight.lead)
      const slotEntersOnHazards = slotEntersOnHazardsFor(fightSpec, fight.team.length, fight.lead)
      built = (options.setBuilder ?? buildUnitSets)(
        data,
        [fight.trainer],
        fight.team.map((member) => member.species),
        k,
        {
          ...(fight.levelCap !== undefined ? { levelCaps: { [fight.trainer]: fight.levelCap } } : {}),
          slotStatus1,
          ...(slotEntersOnHazards ? { slotEntersOnHazards } : {}),
        },
      )
    } catch (err) {
      report.push({
        fight: index,
        trainer: fight.trainer,
        kind: fight.kind,
        baseline: { wins: 0, clean: 0, margin: 0 },
        final: { wins: 0, clean: 0, margin: 0 },
        evals: 0,
        changes: [],
        error: err instanceof Error ? err.message : String(err),
      })
      continue
    }

    let evals = 0
    let succeededEvals = 0

    const baselineOutcome = evalFight(fight)
    evals++
    if (!baselineOutcome.errored) succeededEvals++
    const baseline = baselineOutcome.score
    let currentScore = baselineOutcome.score

    const team = fight.team.map((member) => structuredClone(member))
    const changes: FixtureSetChange[] = []

    for (let slot = 0; slot < team.length; slot++) {
      const current = team[slot]!
      const sets = built.sets[slot] ?? []
      const slotStart = summarize(current)

      interface SetCandidate {
        setIndex: number
        spec: PlayerMonSpec
        itemCandidates: string[]
        member: PolicyComparisonMember
        score: FixtureScore
        errored: boolean
      }

      const candidates: SetCandidate[] = []
      for (let setIndex = 0; setIndex < sets.length; setIndex++) {
        const spec = sets[setIndex]!
        const itemCandidates = itemCandidatesFor(built, slot, setIndex, items)
        const item = itemCandidates[0] ?? current.item
        const member = memberFromSet(spec, current, item)
        const candidateFight: PolicyComparisonFight = { ...fight, team: [...team] }
        candidateFight.team[slot] = member
        const outcome = evalFight(candidateFight)
        evals++
        if (!outcome.errored) succeededEvals++
        candidates.push({
          setIndex,
          spec,
          itemCandidates,
          member,
          score: outcome.score,
          errored: outcome.errored,
        })
      }

      // Best candidate set by wins, clean then margin; ties between candidates
      // keep the earlier set, ties against the current member keep the current
      // member.
      let bestSet: SetCandidate | null = null
      for (const candidate of candidates) {
        if (candidate.errored) continue
        if (bestSet === null || isBetterFixtureScore(candidate.score, bestSet.score)) {
          bestSet = candidate
        }
      }

      let keptSet: SetCandidate | null = bestSet
      if (bestSet !== null && isBetterFixtureScore(bestSet.score, currentScore)) {
        team[slot] = structuredClone(bestSet.member)
        currentScore = bestSet.score
      } else {
        // The current member's set stays; if it matches a candidate set, use
        // that set's ranked items for the item pass.
        const matching = candidates.find(
          (candidate) =>
            !candidate.errored && memberMatchesSpec(current, candidate.spec),
        )
        keptSet = matching ?? bestSet
      }

      if (keptSet !== null) {
        const keptSpec = keptSet.spec
        for (const item of keptSet.itemCandidates) {
          const member = memberFromSet(keptSpec, team[slot]!, item)
          const candidateFight: PolicyComparisonFight = { ...fight, team: [...team] }
          candidateFight.team[slot] = member
          const outcome = evalFight(candidateFight)
          evals++
          if (!outcome.errored) succeededEvals++
          if (outcome.errored) continue
          if (isBetterFixtureScore(outcome.score, currentScore)) {
            team[slot] = structuredClone(member)
            currentScore = outcome.score
          }
        }
      }

      const slotEnd = summarize(team[slot]!)
      if (JSON.stringify(slotStart) !== JSON.stringify(slotEnd)) {
        changes.push({ slot, from: slotStart, to: slotEnd })
      }
    }

    // A fight whose evals all error keeps its original team.
    const changed = succeededEvals > 0 && changes.length > 0
    if (changed) {
      fights[index] = { ...structuredClone(fight), team }
    } else if (succeededEvals === 0) {
      currentScore = baseline
    }

    report.push({
      fight: index,
      trainer: fight.trainer,
      kind: fight.kind,
      baseline,
      final: currentScore,
      evals,
      changes: changed ? changes : [],
      ...(baselineOutcome.errored && succeededEvals === 0
        ? { error: 'all evaluations errored' }
        : {}),
    })
  }

  return { fixture: { ...fixture, fights }, report }
}
