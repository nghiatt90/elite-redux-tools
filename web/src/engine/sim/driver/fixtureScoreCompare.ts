// Shared ordering for fixture search scores: more wins, then higher clean,
// then a margin gain of at least MIN_MARGIN_GAIN unless every game was won.

import type { FixtureScore } from './searchFixtureSets'

export const MIN_MARGIN_GAIN = 0.03

const EPSILON = 1e-9

/** Strictly better only, so ties keep the current member. A missing margin
 * counts as 0. When wins === clean every game was already won, so the margin
 * step is skipped and the current member stays. */
export function isBetterFixtureScore(
  candidate: FixtureScore,
  current: FixtureScore,
): boolean {
  if (candidate.wins !== current.wins) return candidate.wins > current.wins
  if (candidate.clean !== current.clean) return candidate.clean > current.clean
  if (candidate.wins === candidate.clean) return false
  const candidateMargin = candidate.margin ?? 0
  const currentMargin = current.margin ?? 0
  return candidateMargin - currentMargin >= MIN_MARGIN_GAIN - EPSILON
}
