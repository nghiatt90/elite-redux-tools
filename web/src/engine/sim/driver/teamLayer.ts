// The solver-v2 TEAM LAYER (plan decision 14, "Team layer";
// docs/battle-sim/solver-v2-plan.md): voluntary switching and faint replacement
// decided ACROSS the party, composed with `chooseRoleAction` into one policy for
// `playPolicyBattle`.
//
// The layer runs BEFORE the active mon's role rule: seven team PURPOSES are
// checked in the GENE order (`genes.purposeOrder`, a permutation), each with its
// own on/off gene, and the first that fires decides the turn. A purpose that
// does not fire falls through, and the active mon's `roles[partyIndex]` rule
// decides as usual. `replacement` is the same idea for the turn after a faint.
//
// All seven purposes are implemented: preserve, sacrifice, counter, doubleSwitch
// and the switch mechanism they share (s20c, s20k), plus entryAbility, support
// and the PP stall loop (s20c2). The entry-ability, support and double-switch
// probes run on cloned sessions, and the PP loop keeps a per-layer stall counter
// plus a latched stop; none of them touch the real RNG. The PP loop also prices
// each bench candidate's SWITCH-IN on its own clone: entry hazards
// (`applySwitchInHazards`) and Toxic Terrain chip, and it disqualifies a
// candidate the sim's hazard port gives a status, so a loop that is free of move
// damage but not of switching is not counted as free (s20c2bb, s20c2bc).
//
// Pure and headless: no React, no I/O. Every game rule cites the C or the data
// row that fixes it; every threshold a player chose is marked MODEL CHOICE.

export { acceptableSwitchIn, scoreBench, theirUsableMoves } from './teamBench'
export type { BenchScore, TeamGenes, TeamPurpose } from './teamBench'

export { DEFAULT_TEAM_GENES, TEAM_PURPOSES } from './teamGenes'
export { ENTRY_ABILITIES_HANDLED } from './teamEntry'
export { PP_LOOP_LITTLE_PCT, PP_LOOP_STALL_LIMIT } from './teamPpCore'
export { STAY_KO_CHANCE, isGoodCounter, isKoMove, stayTest } from './teamStay'
export type { StayDecision } from './teamStay'
export {
  FODDER_ABILITY_GAPS,
  FODDER_ABILITY_SEEDS,
  ON_ABSORB_ABILITIES,
  ON_DISGUISE_ABILITIES,
  ON_REVIVE_ABILITIES,
} from './teamFodderProbe'
export type { FodderAbilityGap, FodderAbilityTriggers, FodderHook } from './teamFodderProbe'
export { fodderAbilityTriggers } from './teamFodder'
export {
  CHIP_K,
  CHIP_SEED_AI,
  CHIP_SEED_WORST,
  CHIP_TURN_CAP,
  chipCandidates,
  chipOrders,
  chipReplacement,
  compareChipScore,
  createTeamLayer,
  livingFoeSlots,
  rolloutBaseline,
  rolloutOrder,
  runRollout,
  scoreBaseline,
  scoreOrder,
  scoreRollout,
  sweepRaces,
  sweepValue,
  winConditionSlot,
  worstFoeAction,
} from './teamChip'
export type {
  ChipScore,
  RolloutEnd,
  RolloutMode,
  RolloutOptions,
  RolloutStop,
  SweepRace,
  SweepValue,
} from './teamChip'
export { DOUBLE_SWITCH_PROBE_SEED, planDoubleSwitch } from './teamRules'
export type { DoubleSwitchPlan } from './teamRules'
