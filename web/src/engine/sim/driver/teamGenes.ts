import type { TeamGenes, TeamPurpose } from './teamBench'

/** Every purpose, in decision 14's own order (preserve, sacrifice, counter,
 * double switch, entry ability, bring in support, PP stall loop). The default
 * gene order. */
export const TEAM_PURPOSES: readonly TeamPurpose[] = [
  'preserve',
  'sacrifice',
  'counter',
  'doubleSwitch',
  'entryAbility',
  'support',
  'ppLoop',
]

/** Decision 14's defaults: "seven purposes, checked in the GENE order (a
 * permutation) ... each with an on/off gene"; "Team genes: purpose order,
 * purpose flags, switch-in safety threshold, other-move KO risk, preserve".
 * The order below is the design's own listing (preserve, sacrifice, counter,
 * double switch, entry ability, bring in support, PP stall loop), every flag on,
 * the 20% switch-in safety line (negligible loss), the 0.15 other-move KO risk,
 * and slot-order sacrifice priority (the last party slot is the preserve
 * member by default). */
export const DEFAULT_TEAM_GENES: TeamGenes = {
  purposeOrder: [...TEAM_PURPOSES],
  purposeFlags: {
    preserve: true,
    sacrifice: true,
    counter: true,
    doubleSwitch: true,
    entryAbility: true,
    support: true,
    ppLoop: true,
  },
  switchInSafety: 20,
  otherMoveKoRisk: 0.15,
  sacrificePriority: [0, 1, 2, 3, 4, 5],
  sacrificeFallback: true,
  entryAbilitySkipsPreserve: true,
}
