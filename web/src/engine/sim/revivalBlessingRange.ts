// Revival Blessing's fainted-party-slot search range and on-field partner
// send-out. GetFirstFaintedPartyIndex (src/battle_script_commands.c:9133-9159)
// and VARIOUS_TRY_REVIVAL_BLESSING (:8434-8461).

import {
  BATTLE_TYPE_DOUBLE,
  BATTLE_TYPE_INGAME_PARTNER,
  BATTLE_TYPE_TWO_OPPONENTS,
  PARTY_SIZE,
  clearFlag,
} from './constants'
import type { HazardDeps } from './hazards'
import { switchIn } from './switchIn'
import type { BattleState } from './state'

/**
 * `[start, end)` party slots GetFirstFaintedPartyIndex scans for `battlerId`
 * (src/battle_script_commands.c:9133-9159). The six-slot party is split into
 * two three-slot halves only when the battler is on the PLAYER side with
 * BATTLE_TYPE_INGAME_PARTNER or on the OPPONENT side with
 * BATTLE_TYPE_TWO_OPPONENTS; then a LEFT battler (0 or 1) scans [0,3) and a
 * RIGHT battler (2 or 3) scans [3,6). Unlike partySlotsFor (partySlots.ts),
 * INGAME_PARTNER does not split the opponent side and TWO_OPPONENTS does not
 * split the player side.
 */
export function revivalBlessingSlots(battleTypeFlags: number, battlerId: number): [number, number] {
  const splitSide =
    ((battlerId & 1) === 0 && (battleTypeFlags & BATTLE_TYPE_INGAME_PARTNER) !== 0) ||
    ((battlerId & 1) === 1 && (battleTypeFlags & BATTLE_TYPE_TWO_OPPONENTS) !== 0)
  if (!splitSide) return [0, PARTY_SIZE]
  const half = PARTY_SIZE / 2
  return (battlerId & 2) === 0 ? [0, half] : [half, PARTY_SIZE]
}

/**
 * VARIOUS_TRY_REVIVAL_BLESSING's send-out branch
 * (src/battle_script_commands.c:8449-8452,
 * data/battle_scripts_1.s:11850-11854): in a double, when the revived party
 * slot belongs to the user's partner (BATTLE_PARTNER is `battlerId ^ 2`,
 * include/constants/battle.h:37), that partner battler is sent back out with
 * switchinanim + switchineffects. Cmd_switchinanim clears its absent bit
 * (src/battle_script_commands.c:5051), and switchIn rebuilds its battle mon
 * (now at the revived HP) and runs entry hazards and switch-in abilities.
 */
export function sendOutRevivedPartner(
  state: BattleState,
  battlerId: number,
  revivedIndex: number,
  deps: HazardDeps,
  unmodelled: string[],
): void {
  if ((state.battleTypeFlags & BATTLE_TYPE_DOUBLE) === 0) return
  const partnerId = battlerId ^ 2
  const partner = state.battlers[partnerId]
  if (!partner || partner.partyIndex !== revivedIndex) return
  state.absentBattlerFlags = clearFlag(state.absentBattlerFlags, 1 << partnerId)
  switchIn(state, partnerId, revivedIndex, deps, unmodelled, undefined, false, true)
}
