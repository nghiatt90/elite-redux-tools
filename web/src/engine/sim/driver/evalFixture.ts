// Evaluates a C-bridge policy fixture with the TS role policy only, so the same
// fixture can be scored on both engines and compared fight by fight. Pure and
// headless: no React, no node:fs.

import type { SimDataBundle } from './loadSimData'
import {
  buildFightSetup,
  gameSeed,
  playComparisonGame,
  type PolicyComparisonFixture,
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
  win_rate: number // wins / clean, 0 when clean === 0
  wilson: [number, number] // wilson95(wins, clean)
  pass: boolean // clean >= need && win_rate >= passRate
  wall: number // seconds spent on this fight
  error?: string // set when buildFightSetup throws; then games = clean = wins = 0
}

export interface EvalFixtureScore {
  config: 'role'
  engine: 'ts'
  need: number
  pass_rate: number
  fights: EvalFixtureFight[]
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
  },
): EvalFixtureScore {
  const { games, seedOffset = 0, maxTurns } = options
  const need = options.need ?? games
  const passRate = options.passRate ?? 0.7
  // Default: every fight in fixture order. An explicit selection is sorted so
  // the output order does not depend on the CLI argument order.
  const selected = options.fights ?? fixture.fights.map((_, index) => index)
  const indices = [...selected].sort((a, b) => a - b)

  const results: EvalFixtureFight[] = []
  for (const index of indices) {
    const fight = fixture.fights[index]
    const started = performance.now()
    // buildFightSetup throws on an unknown trainer; record it as a failed
    // fight instead of aborting the whole evaluation.
    try {
      const setup = buildFightSetup(data, fight!)
      let clean = 0
      let wins = 0
      for (let game = 1; game <= games; game++) {
        try {
          const record = playComparisonGame(
            setup,
            'role',
            gameSeed(seedOffset, game),
            maxTurns !== undefined ? { maxTurns } : {},
          )
          if (!record.capped) {
            clean++
            if (record.won) wins++
          }
        } catch {
          // A thrown game is not clean; keep playing the rest.
        }
      }
      const winRate = clean === 0 ? 0 : wins / clean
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
  }
}
