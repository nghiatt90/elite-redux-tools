/**
 * The action-scoped gHpDealt that Cmd_moveend's MOVEEND_SUM_DAMAGE re-adds on every
 * move-end pass (src/battle_script_commands.c:4334-4335):
 *
 *   case MOVEEND_SUM_DAMAGE:
 *       gTurnStructs[gBattlerAttacker].savedDmg += gHpDealt;
 *
 * gHpDealt is reset only at action start (ClearMiscTurnFlags, src/battle_util.c:733) and in
 * the multi-hit loop (MOVEEND_MULTIHIT_MOVE, src/battle_script_commands.c:4884). Otherwise
 * Cmd_datahpupdate (src/battle_script_commands.c:1864-1933) writes it on every HP loss,
 * including damage the attacker takes. A spread-move pass that deals nothing (missed,
 * protected, immune, absorbed, Disguise) therefore sums the previous pass's last gHpDealt a
 * second time. That is a game bug, and the sim reproduces it.
 */
export interface SpreadHpDealtTracker {
  /** Record the last non-zero gHpDealt a pass wrote. */
  onPassDealt(hpDealt: number): void
  /** The stale gHpDealt that a pass which wrote nothing re-adds to savedDmg. */
  staleForEmptyPass(): number
}

export function createSpreadHpDealtTracker(): SpreadHpDealtTracker {
  let lastNonZero = 0
  return {
    onPassDealt(hpDealt: number) {
      if (hpDealt > 0) lastNonZero = hpDealt
    },
    staleForEmptyPass() {
      return lastNonZero
    },
  }
}
