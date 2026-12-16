// Shared no-heal chain loop (docs/battle-sim/chains-plan.md decision 4): runs a
// chain's stages in script order, carries the player's party between them with
// `carryParty`, and ends the chain on the first stage that is not WON, so the
// chain counts as a win only when every stage is won. Used by `scoreChain` /
// `playChainOnce` and by the fixture game loop.

import type { BattlerState, SimPartyMon } from '../state'
import { carryParty, firstLiveSlot } from './carryParty'

export interface ChainStageBattleResult {
  outcome: 'WON' | 'LOST' | 'DREW' | 'MAX_TURNS'
  finalParty: SimPartyMon[]
  finalActive?: BattlerState
  finalActives?: BattlerState[]
}

export interface ChainStageRun<R extends ChainStageBattleResult> {
  /** 1-based stage number in the chain. */
  stage: number
  /** The party the stage started with (carried from the previous stage from stage 2). */
  startParty: SimPartyMon[]
  /** The lead slot passed to the stage; undefined means the session's own default. */
  leadIndex: number | undefined
  result: R
  /** The party carried into the next stage (or exposed after a loss). */
  carriedParty: SimPartyMon[]
}

export interface ChainRunResult<R extends ChainStageBattleResult> {
  /** True only when every stage was played and every one ended WON. */
  won: boolean
  /** The stages played, in order; stops at the first non-WON stage. */
  stages: ChainStageRun<R>[]
  /** The carried party after the last played stage. */
  party: SimPartyMon[]
}

export function runChainStages<R extends ChainStageBattleResult>(
  stageCount: number,
  startParty: SimPartyMon[],
  initialLeadIndex: number | undefined,
  playStage: (
    stage: number,
    party: SimPartyMon[],
    leadIndex: number | undefined,
  ) => R,
): ChainRunResult<R> {
  const stages: ChainStageRun<R>[] = []
  let party = startParty
  let leadIndex = initialLeadIndex
  let won = true
  for (let stage = 1; stage <= stageCount; stage++) {
    const startPartyForStage = party
    const result = playStage(stage, party, leadIndex)
    const carriedParty = carryParty(
      party,
      result.finalParty,
      result.finalActives ?? result.finalActive,
    )
    stages.push({ stage, startParty: startPartyForStage, leadIndex, result, carriedParty })
    party = carriedParty
    leadIndex = firstLiveSlot(party)
    if (result.outcome !== 'WON') {
      won = false
      break
    }
  }
  return { won, stages, party }
}
