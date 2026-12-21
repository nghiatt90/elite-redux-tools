// Evaluates a C-bridge policy fixture with the TS role policy only, so the same
// fixture can be scored on both engines and compared fight by fight. Pure and
// headless: no React, no node:fs.

import type { SimDataBundle } from './loadSimData'
import {
  buildFightSetup,
  gameSeed,
  playComparisonGame,
  type ComparisonGameOptions,
  type ComparisonGameRecord,
  type PolicyComparisonFixture,
  type PolicyFightSetup,
} from './policyComparison'
import { wilson95 } from './trialSolve'

export interface EvalFixtureFight {
  fight: number // index into fixture.fights
  trainer: string
  kind: string
  level: number // setup.levelCap
  games: number
  clean: number // games whose outcome is not an error and not capped (record.capped === false)
  wins: number // records with won === true among clean games
  margin?: number // mean over clean games of 1 - opponentPartyHp / opponentPartyMaxHp, 1 for a won game, 0 when clean === 0
  win_rate: number // wins / clean, 0 when clean === 0
  wilson: [number, number] // wilson95(wins, clean)
  pass: boolean // clean >= need && win_rate >= passRate
  wall: number // seconds spent on this fight
  error?: string // set when buildFightSetup throws; then games = clean = wins = 0
}

export interface EvalFixtureLog {
  fight: number
  game: number
  seed: number
  won: boolean
  log: string
}

export interface EvalFixtureScore {
  config: 'role'
  engine: 'ts'
  need: number
  pass_rate: number
  fights: EvalFixtureFight[]
  /** Present only when options.logGames > 0. One entry per logged game that
   * returned a record, ordered by fight ascending then game ascending. */
  logs?: EvalFixtureLog[]
}

/** Fight indices evaluated for a fixture: every fight in fixture order by
 * default, and explicit selections sorted so output order does not depend on
 * the CLI argument order. */
export function selectedFightIndices(
  fixture: PolicyComparisonFixture,
  fights?: number[],
): number[] {
  const selected = fights ?? fixture.fights.map((_, index) => index)
  return [...selected].sort((a, b) => a - b)
}

/** One role-policy game on a fight setup, the same game loop `evalFixture`
 * uses for every fight. Extra options are the comparison loop's observer hooks. */
export function playRoleFixtureGame(
  setup: PolicyFightSetup,
  seed: number,
  options: ComparisonGameOptions = {},
): ComparisonGameRecord {
  return playComparisonGame(setup, 'role', seed, options)
}

/** How much of the foe team was beaten in one game: 1 for a won game, else
 * 1 - sum(opponentPartyHp) / sum(opponentPartyMaxHp), 0 when the max-HP sum is 0. */
function gameMargin(record: ComparisonGameRecord): number {
  if (record.won) return 1
  let sumHp = 0
  let sumMaxHp = 0
  for (let i = 0; i < record.opponentPartyMaxHp.length; i++) {
    sumMaxHp += record.opponentPartyMaxHp[i] ?? 0
    sumHp += record.opponentPartyHp[i] ?? 0
  }
  if (sumMaxHp <= 0) return 0
  return 1 - sumHp / sumMaxHp
}

export function evalFixture(
  data: SimDataBundle,
  fixture: PolicyComparisonFixture,
  options: {
    games: number
    fights?: number[]
    seedOffset?: number
    need?: number
    passRate?: number
    maxTurns?: number
    logGames?: number
  },
): EvalFixtureScore {
  const { games, seedOffset = 0, maxTurns, logGames = 0 } = options
  const maxTurnsIfSet = maxTurns !== undefined ? { maxTurns } : {}
  const need = options.need ?? games
  const passRate = options.passRate ?? 0.7
  const indices = selectedFightIndices(fixture, options.fights)

  const results: EvalFixtureFight[] = []
  const logs: EvalFixtureLog[] = []
  for (const index of indices) {
    const fight = fixture.fights[index]
    const started = performance.now()
    // buildFightSetup throws on an unknown trainer; record it as a failed
    // fight instead of aborting the whole evaluation.
    try {
      const setup = buildFightSetup(data, fight!)
      let clean = 0
      let wins = 0
      let marginSum = 0
      const logUpTo = Math.min(logGames, games)
      for (let game = 1; game <= games; game++) {
        try {
          const seed = gameSeed(seedOffset, game)
          const logging = logGames > 0 && game <= logUpTo
          const record = playRoleFixtureGame(
            setup,
            seed,
            logging ? { ...maxTurnsIfSet, collectLog: true } : maxTurnsIfSet,
          )
          if (logging) {
            logs.push({
              fight: index,
              game,
              seed,
              won: record.won,
              log: record.log ?? '',
            })
          }
          if (!record.capped) {
            clean++
            if (record.won) wins++
            marginSum += gameMargin(record)
          }
        } catch {
          // A thrown game is not clean; keep playing the rest.
        }
      }
      const winRate = clean === 0 ? 0 : wins / clean
      const margin = clean === 0 ? 0 : marginSum / clean
      // summarizePolicy's convention for zero games (policyComparison.ts): no
      // sample means no interval rather than wilsonInterval's n > 0 throw.
      const wilson = clean > 0 ? wilson95(wins, clean) : ([0, 0] as [number, number])
      results.push({
        fight: index,
        trainer: fight!.trainer,
        kind: fight!.kind,
        level: setup.levelCap,
        games,
        clean,
        wins,
        margin,
        win_rate: winRate,
        wilson,
        pass: clean >= need && winRate >= passRate,
        wall: (performance.now() - started) / 1000,
      })
    } catch (e) {
      results.push({
        fight: index,
        trainer: fight?.trainer ?? '',
        kind: fight?.kind ?? '',
        level: 0,
        games: 0,
        clean: 0,
        wins: 0,
        margin: 0,
        win_rate: 0,
        wilson: [0, 0],
        pass: false,
        wall: (performance.now() - started) / 1000,
        error: String(e),
      })
    }
  }

  return {
    config: 'role',
    engine: 'ts',
    need,
    pass_rate: passRate,
    fights: results,
    ...(logGames > 0 ? { logs } : {}),
  }
}
