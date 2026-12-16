import { evalFixture } from './evalFixture'
import type { SimDataBundle } from './loadSimData'
import type { PolicyComparisonFixture } from './policyComparison'

export const LEAGUE_TRAINERS = [
  'TRAINER_SIDNEY',
  'TRAINER_PHOEBE',
  'TRAINER_GLACIA',
  'TRAINER_DRAKE',
  'TRAINER_STEVEN',
] as const

const LEAGUE_TRAINER_SET = new Set<string>(LEAGUE_TRAINERS)

function nonNullMoves(moves: readonly (string | null)[]): string[] {
  return moves.filter((m): m is string => m !== null)
}

function sortedMoveSet(moves: readonly (string | null)[]): string[] {
  return [...new Set(nonNullMoves(moves))].sort()
}

function movesetKey(sortedMoves: readonly string[]): string {
  return sortedMoves.join('\0')
}

export interface LeagueMoveLockViolation {
  species: string
  trainers: string[]
  movesets: string[][]
}

export function leagueMoveLockViolations(
  fixture: PolicyComparisonFixture,
): LeagueMoveLockViolation[] {
  const bySpecies = new Map<
    string,
    { trainers: string[]; trainerSet: Set<string>; movesetsByKey: Map<string, string[]> }
  >()

  for (const fight of fixture.fights) {
    if (!LEAGUE_TRAINER_SET.has(fight.trainer)) continue
    for (const member of fight.team) {
      let entry = bySpecies.get(member.species)
      if (!entry) {
        entry = {
          trainers: [],
          trainerSet: new Set(),
          movesetsByKey: new Map(),
        }
        bySpecies.set(member.species, entry)
      }
      if (!entry.trainerSet.has(fight.trainer)) {
        entry.trainerSet.add(fight.trainer)
        entry.trainers.push(fight.trainer)
      }
      const sorted = sortedMoveSet(member.moves)
      const key = movesetKey(sorted)
      if (!entry.movesetsByKey.has(key)) {
        entry.movesetsByKey.set(key, sorted)
      }
    }
  }

  const violations: LeagueMoveLockViolation[] = []
  for (const [species, entry] of bySpecies) {
    if (entry.movesetsByKey.size > 1) {
      violations.push({
        species,
        trainers: entry.trainers,
        movesets: [...entry.movesetsByKey.values()],
      })
    }
  }
  return violations
}

interface CandidateMoveset {
  key: string
  sorted: string[]
  originalMoves: string[]
}

function setSpeciesMovesInLeague(
  target: PolicyComparisonFixture,
  leagueIndices: readonly number[],
  species: string,
  chosenKey: string,
  chosenMoves: readonly string[],
): void {
  for (const idx of leagueIndices) {
    for (const member of target.fights[idx]!.team) {
      if (member.species !== species) continue
      const memberKey = movesetKey(sortedMoveSet(member.moves))
      if (memberKey === chosenKey) continue
      member.moves = [...chosenMoves]
    }
  }
}

function scoreLeagueFights(
  data: SimDataBundle,
  target: PolicyComparisonFixture,
  leagueIndices: readonly number[],
  options: { games: number; seedOffset?: number },
): { wins: number; clean: number } {
  const score = evalFixture(data, target, {
    games: options.games,
    fights: [...leagueIndices],
    ...(options.seedOffset !== undefined ? { seedOffset: options.seedOffset } : {}),
  })
  let wins = 0
  let clean = 0
  for (const fight of score.fights) {
    wins += fight.wins
    clean += fight.clean
  }
  return { wins, clean }
}

export interface LeagueMoveLockChoice {
  species: string
  moves: string[]
  wins: number
  clean: number
}

export function applyLeagueMoveLock(
  data: SimDataBundle,
  fixture: PolicyComparisonFixture,
  options: { games: number; seedOffset?: number },
): {
  fixture: PolicyComparisonFixture
  chosen: LeagueMoveLockChoice[]
} {
  const working: PolicyComparisonFixture = structuredClone(fixture)
  const leagueFightIndices: number[] = []
  for (let i = 0; i < working.fights.length; i++) {
    if (LEAGUE_TRAINER_SET.has(working.fights[i]!.trainer)) {
      leagueFightIndices.push(i)
    }
  }

  if (leagueFightIndices.length === 0) {
    return { fixture: working, chosen: [] }
  }

  const speciesOrder: string[] = []
  const candidatesBySpecies = new Map<string, Map<string, CandidateMoveset>>()

  for (const trainer of LEAGUE_TRAINERS) {
    for (const idx of leagueFightIndices) {
      const fight = working.fights[idx]!
      if (fight.trainer !== trainer) continue
      for (const member of fight.team) {
        let candidates = candidatesBySpecies.get(member.species)
        if (!candidates) {
          candidates = new Map()
          candidatesBySpecies.set(member.species, candidates)
          speciesOrder.push(member.species)
        }
        const originalMoves = nonNullMoves(member.moves)
        const sorted = [...new Set(originalMoves)].sort()
        const key = movesetKey(sorted)
        if (!candidates.has(key)) {
          candidates.set(key, { key, sorted, originalMoves })
        }
      }
    }
  }

  const chosen: LeagueMoveLockChoice[] = []
  let lastScore: { wins: number; clean: number } | null = null

  for (const species of speciesOrder) {
    const candidates = [...candidatesBySpecies.get(species)!.values()]
    if (candidates.length === 1) {
      const only = candidates[0]!
      const score: { wins: number; clean: number } =
        lastScore ?? scoreLeagueFights(data, working, leagueFightIndices, options)
      lastScore = score
      chosen.push({
        species,
        moves: [...only.originalMoves],
        wins: score.wins,
        clean: score.clean,
      })
      continue
    }

    let bestCandidate = candidates[0]!
    let bestScore = { wins: -1, clean: -1 }
    for (const candidate of candidates) {
      const trial = structuredClone(working)
      setSpeciesMovesInLeague(
        trial,
        leagueFightIndices,
        species,
        candidate.key,
        candidate.originalMoves,
      )
      const score = scoreLeagueFights(data, trial, leagueFightIndices, options)
      if (
        score.wins > bestScore.wins ||
        (score.wins === bestScore.wins && score.clean > bestScore.clean)
      ) {
        bestScore = score
        bestCandidate = candidate
      }
    }

    setSpeciesMovesInLeague(
      working,
      leagueFightIndices,
      species,
      bestCandidate.key,
      bestCandidate.originalMoves,
    )
    lastScore = bestScore
    chosen.push({
      species,
      moves: [...bestCandidate.originalMoves],
      wins: bestScore.wins,
      clean: bestScore.clean,
    })
  }

  return { fixture: working, chosen }
}
