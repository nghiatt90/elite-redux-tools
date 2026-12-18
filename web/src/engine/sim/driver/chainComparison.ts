// No-heal chain games for the policy comparison loop (docs/battle-sim/chains-plan.md
// decision 4). Split out of policyComparison.ts to keep that file inside its
// line ratchet budget; the caller supplies the single-stage player so this
// module never imports policyComparison at runtime.

import type { SimPartyMon } from '../state'
import type { ChainStageBattleResult } from './chainRun'
import { runChainStages } from './chainRun'
import { fightSpecFor } from './fightSpec'
import type {
  ComparisonGameOptions,
  ComparisonGameRecord,
  PolicyFightSetup,
  PolicyKind,
} from './policyComparison'
import type { PolicyBattleResult } from './policyBattle'
import { clonePlayerParty } from './session'
import { TEAM_PURPOSES, type TeamPurpose } from './teamLayer'

/** One stage of a chain game, with the party the stage started from. */
export interface ComparisonChainStage {
  /** 1-based stage number in the chain. */
  stage: number
  trainer: string
  /** The party the stage started with: `setup.party` for stage 1, carried after that. */
  startParty: SimPartyMon[]
  /** The lead slot the stage was played with. */
  leadIndex: number
  record: ComparisonGameRecord
}

export interface ComparisonChainGame {
  /** The combined record: won only if every stage was won. */
  record: ComparisonGameRecord
  stages: ComparisonChainStage[]
}

function sumBy(records: ComparisonGameRecord[], pick: (record: ComparisonGameRecord) => number): number {
  return records.reduce((sum, record) => sum + pick(record), 0)
}

function sumPurposes(
  records: ComparisonGameRecord[],
  pick: (record: ComparisonGameRecord) => Record<TeamPurpose, number> | undefined,
): Record<TeamPurpose, number> | undefined {
  if (records.some((record) => pick(record) === undefined)) return undefined
  const out = Object.fromEntries(TEAM_PURPOSES.map((purpose) => [purpose, 0])) as Record<TeamPurpose, number>
  for (const record of records) {
    const values = pick(record)!
    for (const purpose of TEAM_PURPOSES) out[purpose] += values[purpose] ?? 0
  }
  return out
}

function combineChainRecords(
  seed: number,
  stages: readonly ChainStageGame[],
  expectedStages: number,
): ComparisonGameRecord {
  const records = stages.map((stage) => stage.record)
  const first = records[0]!
  const last = records[records.length - 1]!
  const combined: ComparisonGameRecord = {
    seed,
    outcome: last.outcome,
    turns: sumBy(records, (record) => record.turns),
    capped: records.some((record) => record.capped),
    won: stages.length === expectedStages && records.every((record) => record.won),
    ms: sumBy(records, (record) => record.ms),
    available: sumBy(records, (record) => record.available),
    used: sumBy(records, (record) => record.used),
    boosted: sumBy(records, (record) => record.boosted),
    attackedWhileBoosted: sumBy(records, (record) => record.attackedWhileBoosted),
    positiveStage: sumBy(records, (record) => record.positiveStage),
    aiSwitches: sumBy(records, (record) => record.aiSwitches),
    aiSwitchByThing: {},
    playerPartyHp: stages[stages.length - 1]!.carriedParty.map((mon) =>
      mon.speciesId === null ? 0 : mon.hp,
    ),
    opponentPartyHp: last.opponentPartyHp,
    opponentPartyMaxHp: last.opponentPartyMaxHp,
    batonBoostFired: sumBy(records, (record) => record.batonBoostFired ?? 0),
    batonBoostPasses: sumBy(records, (record) => record.batonBoostPasses ?? 0),
    batonBoostReceived: sumBy(records, (record) => record.batonBoostReceived ?? 0),
  }
  for (const record of records) {
    for (const [thing, count] of Object.entries(record.aiSwitchByThing)) {
      combined.aiSwitchByThing[thing] = (combined.aiSwitchByThing[thing] ?? 0) + count
    }
  }
  const teamSwitches = sumPurposes(records, (record) => record.teamSwitches)
  if (teamSwitches !== undefined) combined.teamSwitches = teamSwitches
  const teamTurnsWithoutSwitch = sumPurposes(records, (record) => record.teamTurnsWithoutSwitch)
  if (teamTurnsWithoutSwitch !== undefined) combined.teamTurnsWithoutSwitch = teamTurnsWithoutSwitch
  if (records.every((record) => record.teamStayTurns !== undefined)) {
    combined.teamStayTurns = sumBy(records, (record) => record.teamStayTurns ?? 0)
  }
  if (records.every((record) => record.teamStayOutspeedTurns !== undefined)) {
    combined.teamStayOutspeedTurns = sumBy(records, (record) => record.teamStayOutspeedTurns ?? 0)
  }
  if (records.every((record) => record.teamStayPreserveFired !== undefined)) {
    combined.teamStayPreserveFired = sumBy(records, (record) => record.teamStayPreserveFired ?? 0)
  }
  if (first.turn1Action !== undefined) combined.turn1Action = first.turn1Action
  const logs = stages
    .filter((stage) => stage.record.log !== undefined)
    .map((stage) => `=== stage ${stage.stage} ${stage.trainer} ===\n${stage.record.log}`)
  if (logs.length > 0) combined.log = logs.join('\n\n')
  return combined
}

interface ChainStageBattle extends ChainStageBattleResult {
  record: ComparisonGameRecord
}

interface ChainStageGame {
  stage: number
  trainer: string
  startParty: SimPartyMon[]
  leadIndex: number
  carriedParty: SimPartyMon[]
  record: ComparisonGameRecord
}

/** The single-stage player `playChainComparisonGame` calls for each stage. */
export type PlayComparisonStage = (
  setup: PolicyFightSetup,
  policyKind: PolicyKind,
  seed: number,
  options: ComparisonGameOptions,
) => { record: ComparisonGameRecord; result: PolicyBattleResult }

/** Plays a no-heal chain from its first trainer id (chains-plan decision 4): the
 * same party faces each trainer in script order, `carryParty` carries HP/status
 * (and restores PP/items) between stages, and the chain is won only when every
 * stage is won. Stage k uses seed `seed + k` (the `seedOffset + g*1000 + k` rule
 * when the caller seeds game g with `gameSeed(seedOffset, g)`). A fresh session
 * per stage resets stat stages, field effects and volatile status the way the C
 * battle-start setup does (`BattleStartClearSetData`, battle_main.c:2677-2721;
 * fresh battle mons at :3073-3074 clear status2 and stat stages). */
export function playChainComparisonGame(
  setup: PolicyFightSetup,
  policyKind: PolicyKind,
  seed: number,
  trainerIds: readonly string[],
  options: ComparisonGameOptions,
  playSingle: PlayComparisonStage,
): ComparisonChainGame {
  const run = runChainStages(
    trainerIds.length,
    setup.party,
    options.leadIndex ?? setup.leadIndex,
    (stage, party, leadIndex): ChainStageBattle => {
      const trainerId = trainerIds[stage - 1]!
      const trainer = setup.data.trainersById.get(trainerId)
      if (!trainer) throw new Error(`playComparisonChainGame: unknown trainer ${trainerId}`)
      const stageSetup: PolicyFightSetup = {
        ...setup,
        trainer,
        fightSpec:
          stage === 1
            ? setup.fightSpec
            : fightSpecFor(setup.data, trainerId, { defeated: new Set(setup.defeated) }),
        party,
        leadIndex: leadIndex ?? setup.leadIndex,
      }
      const { record, result } = playSingle(stageSetup, policyKind, seed + stage, {
        ...options,
        leadIndex: leadIndex ?? setup.leadIndex,
        ...(stage > 1 ? { partyCarried: true } : {}),
      })
      return {
        outcome: result.outcome,
        finalParty: clonePlayerParty(result.session.state),
        finalActive: result.session.state.battlers[0]!,
        record,
      }
    },
  )
  const stages: ChainStageGame[] = run.stages.map((entry) => ({
    stage: entry.stage,
    trainer: trainerIds[entry.stage - 1]!,
    startParty: entry.startParty,
    leadIndex: entry.leadIndex ?? setup.leadIndex,
    carriedParty: entry.carriedParty,
    record: entry.result.record,
  }))
  return {
    record: combineChainRecords(seed, stages, trainerIds.length),
    stages: stages.map(({ stage, trainer, startParty, leadIndex, record }) => ({
      stage,
      trainer,
      startParty,
      leadIndex,
      record,
    })),
  }
}
