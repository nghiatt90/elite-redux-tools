// The team layer implementation lives in ./teamChip (which also holds the
// chip/rollout block); this module re-exports its public surface so existing
// imports keep working.

export { acceptableSwitchIn, scoreBench, theirUsableMoves } from './teamBench'
export type { BenchScore, TeamGenes, TeamPurpose } from './teamBench'

export {
  CHIP_K,
  CHIP_SEED_AI,
  CHIP_SEED_WORST,
  CHIP_TURN_CAP,
  DEFAULT_TEAM_GENES,
  DOUBLE_SWITCH_PROBE_SEED,
  ENTRY_ABILITIES_HANDLED,
  FODDER_ABILITY_GAPS,
  FODDER_ABILITY_SEEDS,
  ON_ABSORB_ABILITIES,
  ON_DISGUISE_ABILITIES,
  ON_REVIVE_ABILITIES,
  PP_LOOP_LITTLE_PCT,
  PP_LOOP_STALL_LIMIT,
  STAY_KO_CHANCE,
  TEAM_PURPOSES,
  chipCandidates,
  chipOrders,
  chipReplacement,
  compareChipScore,
  createTeamLayer,
  fodderAbilityTriggers,
  isGoodCounter,
  isKoMove,
  livingFoeSlots,
  planDoubleSwitch,
  rolloutBaseline,
  rolloutOrder,
  runRollout,
  scoreBaseline,
  scoreOrder,
  scoreRollout,
  stayTest,
  sweepRaces,
  sweepValue,
  winConditionSlot,
  worstFoeAction,
} from './teamChip'

export type {
  ChipScore,
  DoubleSwitchPlan,
  FodderAbilityGap,
  FodderAbilityTriggers,
  FodderHook,
  RolloutEnd,
  RolloutMode,
  RolloutOptions,
  RolloutStop,
  StayDecision,
  SweepRace,
  SweepValue,
} from './teamChip'
