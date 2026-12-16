// The damage-race check for the team layer's active-mon gate: a slower active
// mon that loses the damage race (the foe KOs it in fewer hits than it needs to
// KO the foe, or in as many hits while moving second) is not "winning" the
// matchup even when one of its moves would KO in two.

import { aiDamageRolls } from '../ai/aiCalcDamage'
import { highestRoll } from './rolePolicy'
import type { PredictionView } from './rolePolicy'
import { aiDamageDepsFor } from './session'
import type { BattleSession } from './session'

export interface RaceInput {
  ourHp: number
  theirHp: number
  ourBestLow: number
  foeHigh: number
  activeOutspeeds: boolean
}

/** Whether our active mon loses the damage race against their active mon.
 * `ourBestLow` is the highest lowest-roll among our active's damaging moves;
 * `foeHigh` is the highest roll of the predicted foe move against our active.
 *
 * MODEL CHOICE: the foe side uses its highest roll and ours the lowest, i.e.
 * pessimistic for us; this is a policy threshold, not a game fact. */
export function activeLosesRace(a: RaceInput): boolean {
  if (a.foeHigh <= 0) return false
  if (a.ourBestLow <= 0) return true
  const hitsWeNeed = Math.ceil(a.theirHp / a.ourBestLow)
  const hitsTheyNeed = Math.ceil(a.ourHp / a.foeHigh)
  return hitsTheyNeed < hitsWeNeed || (hitsTheyNeed === hitsWeNeed && !a.activeOutspeeds)
}

/** The highest roll of the predicted foe move (`view.predictedMoveId`, battler
 * 1 -> 0) against our active mon; 0 when there is no prediction or the range is
 * null or immune. Same call shape as `readPredictions` in rolePolicy.ts. */
export function predictedFoeHigh(session: BattleSession, view: PredictionView): number {
  if (view.predictedMoveId === null) return 0
  const range = aiDamageRolls(
    session.state,
    view.predictedMoveId,
    1,
    0,
    aiDamageDepsFor(session.data, session.state, session.inverseBattle),
  )
  return range === null || range.isImmune ? 0 : highestRoll(range)
}
