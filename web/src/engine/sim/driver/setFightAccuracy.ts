// Accuracy-bridge inputs for the set builder's matchup scoring, split out of
// setFightScoring.ts to keep that file within its line budget.

import type { AccuracyBridgeDeps } from '../accuracyBridge'
import { createBridgeDamageResolver } from '../damageResolver'
import type { BattleState } from '../state'
import type { SimDataBundle } from './loadSimData'
import { groundingFor, turnOrderFor } from './session'

/** Accuracy-bridge dependencies for `state`, built the same way the battle
 * session builds its `turnDeps` (session.ts buildDeps: grounding + dataContext +
 * the bridge damage resolver for type effectiveness). */
export function accuracyBridgeDepsFor(
  data: SimDataBundle,
  state: BattleState,
  inverseBattle: boolean,
): AccuracyBridgeDeps {
  const grounding = groundingFor(data, state)
  const turnOrder = turnOrderFor(data, state)
  return {
    grounding,
    dataContext: data.dataContext,
    damage: createBridgeDamageResolver({
      dataContext: data.dataContext,
      grounding,
      turnOrder,
      statStageRatios: data.statStageRatios,
      inverseBattle,
      moveData: data.moveData,
      typeChart: data.typeChart,
      inverseTypeChart: data.inverseTypeChart,
      moveBehaviors: data.moveBehaviors,
      battleConstants: data.battleConstants,
      random: { random16: () => state.rng.random16() },
    }),
  }
}
