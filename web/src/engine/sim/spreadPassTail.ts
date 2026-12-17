/**
 * The deferred tail state of a spread move's passes (MOVEEND_NEXT_TARGET,
 * src/battle_script_commands.c:4782-4822). Cases 22-30 run once after the last pass,
 * against the summed savedDmg (:4334-4342) and the last pass's result flags.
 */
export interface SpreadTailAccumulator {
  targetId: number
  /** Sum of every pass's targetDamage (the sim's stand-in for gTurnStructs[attacker].damagedMons). */
  targetDamage: number
  /** Sum of every pass's gHpDealt -- gTurnStructs[attacker].savedDmg (:4335). */
  hpDealt: number
  noEffect: boolean
  moveEffect2: string | null
  isCriticalHit: boolean | undefined
  isSuperEffective: boolean | undefined
  resolvedMoveType: string | null | undefined
}

/**
 * An absorbed or immunity-blocked pass is a MOVE_RESULT_DOESNT_AFFECT_FOE pass: it adds no
 * damage and sums the stale gHpDealt (:4334-4335), and is the last pass if the spread loop
 * stops after it.
 */
export function noEffectSpreadTail(
  prev: SpreadTailAccumulator | null,
  targetId: number,
  resolvedMoveType: string | null | undefined,
  staleHpDealt = 0,
): SpreadTailAccumulator {
  return {
    targetId,
    targetDamage: prev?.targetDamage ?? 0,
    hpDealt: (prev?.hpDealt ?? 0) + staleHpDealt,
    noEffect: true,
    moveEffect2: null,
    isCriticalHit: undefined,
    isSuperEffective: undefined,
    resolvedMoveType,
  }
}
