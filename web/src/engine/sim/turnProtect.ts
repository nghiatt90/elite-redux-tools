import type { BattleState } from './state'
import type { TurnLoopDeps } from './turnTypes'
import { gapsToUnmodelled } from './bridge'
import { buildAccuracyInputs } from './accuracyBridge'
import { getTotalAccuracy } from './accuracy'
import { resolveEffectiveMoveType } from '../abilities/dispatchCalc'
import { SIDE_STATUS_CRAFTY_SHIELD, SIDE_STATUS_MAT_BLOCK, SIDE_STATUS_WIDE_GUARD } from './constants'
import { battlerHasSimAbility } from './statBuffs'
import { isKeenEdgeMove } from './statusEffects'
export { PROTECT_LIKE_MOVE_EFFECTS, handleProtectLikeMoveEnd } from './turnProtectEnd'

/**
 * ProtectType enum, include/battle_util.h:286-291.
 */
export const ProtectType = {
  PROTECT_NONE: 0,
  PROTECT_BLOCK: 1 << 0,
  PROTECT_TOUCH_BUT_DAMAGED: 1 << 1,
  PROTECT_BLOCK_ALWAYS_TOUCH: (1 << 0) | (1 << 2),
} as const
export type ProtectType = (typeof ProtectType)[keyof typeof ProtectType]

/** FLAG_PROTECT_AFFECTED as the codegen emits it (BattleMovesGenerator.kt:16-24, :89):
 * `!move.ignoresProtect && move.target in PROTECT_AFFECTED_TARGETS`. */
const PROTECT_AFFECTED_TARGETS = new Set(['BOTH', 'DEPENDS', 'FOES_AND_ALLY', 'RANDOM', 'SELECTED', 'USER_OR_SELECTED'])
function isProtectAffected(moveData: { flags?: Record<string, true>; target?: string } | undefined): boolean {
  return !moveData?.flags?.ignoresProtect && PROTECT_AFFECTED_TARGETS.has(moveData?.target ?? '')
}

/**
 * Port of IsBattlerProtected, src/battle_util.c:6571-6645.
 */
export function isBattlerProtected(
  state: BattleState,
  attackerId: number,
  targetId: number,
  moveId: string,
  targetHasActedThisTurn: boolean,
  deps: TurnLoopDeps,
  unmodelled: string[],
): ProtectType {
  const targetBattler = state.battlers[targetId]
  const attackerBattler = state.battlers[attackerId]
  if (!targetBattler || !attackerBattler) return ProtectType.PROTECT_NONE

  const moveData = deps.dataContext.move(moveId)
  const isStatus = moveData?.split === 'STATUS'
  const moveType = moveData?.type ?? null

  // :6578 -- if (IS_MOVE_STATUS(move) && !(gBattleMoves[move].flags & FLAG_PROTECT_AFFECTED)) return PROTECT_NONE;
  const protectAffected = isProtectAffected(moveData)
  if (isStatus && !protectAffected) {
    return ProtectType.PROTECT_NONE
  }

  // :6580-6588 -- switch (gRoundStructs[battlerId].protectMove) for Merculight and Detect
  switch (targetBattler.round.protectMove) {
    case 'MOVE_MERCULIGHT': {
      // IsBattlerProtected (battle_util.c:6579-6588) only calls GetTotalAccuracy;
      // Cmd_accuracycheck's Anticipation branch is in a different function and
      // never runs for this protect check.
      const { inputs, gaps } = buildAccuracyInputs(state, attackerId, targetId, moveId, targetHasActedThisTurn, deps)
      unmodelled.push(...gapsToUnmodelled(gaps))
      const accResult = getTotalAccuracy(inputs)
      unmodelled.push(...gapsToUnmodelled(accResult.gaps))
      if (accResult.accuracy < 101 && !isStatus) {
        return ProtectType.PROTECT_BLOCK_ALWAYS_TOUCH
      }
      break
    }
    case 'MOVE_DETECT': {
      // IsBattlerProtected (battle_util.c:6579-6588) only calls GetTotalAccuracy;
      // Cmd_accuracycheck's Anticipation branch is in a different function and
      // never runs for this protect check.
      const { inputs, gaps } = buildAccuracyInputs(state, attackerId, targetId, moveId, targetHasActedThisTurn, deps)
      unmodelled.push(...gapsToUnmodelled(gaps))
      const accResult = getTotalAccuracy(inputs)
      unmodelled.push(...gapsToUnmodelled(accResult.gaps))
      if (accResult.accuracy < 101) {
        return ProtectType.PROTECT_BLOCK
      }
      break
    }
  }

  // :6590-6603 -- evadesProtect logic
  let evadesProtect = false
  const isContact = moveData?.flags?.contact === true

  // battle_util.c:6574 GET_MOVE_TYPE(move, moveType) reads the ATTACKER's resolved
  // type (GetMoveTypeInternal / gBattleStruct->dynamicMoveType), which the Pinnacle
  // Blade branch below passes to IsKeenEdge (:6597). For a `type2` move that
  // dynamicMoveType already holds Cmd_attackcanceler's type2 pick (:1048-1056,
  // battle_util.c:7775-7785), so the resolver's typeEffectiveness answer -- the same
  // one Camouflage reads -- wins over the plain GetMoveTypeInternal answer below.
  const attackerHasPinnacleBlade = battlerHasSimAbility(
    state,
    attackerBattler,
    'ABILITY_PINNACLE_BLADE',
    false,
    attackerId,
    false,
    deps.dataContext,
  )

  // Resolved lazily, only on the Pinnacle Blade branch (below): a resolver that
  // cannot name the type leaves the onMoveType fallback to run inside the predicate.
  // The type2 pick comes first; for any other move both calls agree
  // (typeEffectiveness' effectiveMoveType for a non-type2 move is exactly
  // resolveMoveType's answer), but there is nothing to gain from the heavier call then.
  const attackerResolvedMoveType = (): string | null => {
    if (moveData?.type2 && deps.damage.typeEffectiveness) {
      const pick = deps.damage.typeEffectiveness(state, attackerId, targetId, moveId)
      if (pick.effectiveMoveType) return pick.effectiveMoveType.replace(/^TYPE_/, '')
    }
    if (deps.damage.moveType) return deps.damage.moveType(state, attackerId, targetId, moveId).moveType
    return moveData?.type
      ? resolveEffectiveMoveType(attackerBattler.mon.abilities, moveId, moveData.type, moveData.flags ?? {}).moveType
      : null
  }

  if (
    (battlerHasSimAbility(state, attackerBattler, 'ABILITY_UNSEEN_FIST', false, attackerId, false, deps.dataContext) ||
      battlerHasSimAbility(state, attackerBattler, 'ABILITY_FINAL_BLOW', false, attackerId, false, deps.dataContext)) &&
    isContact
  ) {
    evadesProtect = true
  } else if (
    battlerHasSimAbility(state, attackerBattler, 'ABILITY_DEMOLITIONIST', false, attackerId, false, deps.dataContext) &&
    attackerBattler.volatiles.readiedAction
  ) {
    evadesProtect = true
  } else if (
    attackerHasPinnacleBlade &&
    // battle_util.c:6597: IsKeenEdge(battlerId, move, moveType). The first argument is this
    // function's own `battlerId` parameter (:6571) -- the PROTECTING battler -- not
    // gBattlerAttacker, so DoesMoveMatchFlag scans the TARGET's ability slots. That is a C
    // quirk (see REPORT.md); the sim passes targetId for the same reason. The MOVE TYPE,
    // however, is the attacker's (:6574): passing attackerResolvedMoveType() stops the
    // target's "-ate" abilities from deciding it (isKeenEdgeMove's own fallback reads
    // whoever it is given, which here is the target).
    isKeenEdgeMove(
      state,
      targetId,
      moveId,
      { dataContext: deps.dataContext, grounding: deps.grounding },
      unmodelled,
      attackerResolvedMoveType(),
    )
  ) {
    evadesProtect = true
  } else if (!protectAffected) {
    evadesProtect = true
  } else if (moveData?.effect === 'EFFECT_FEINT' || moveData?.effect === 'EFFECT_HYPERSPACE_FURY') {
    evadesProtect = true
  }

  // :6604-6636
  if (!evadesProtect) {
    const protectMove = targetBattler.round.protectMove
    if (protectMove) {
      switch (protectMove) {
        case 'MOVE_NONE':
          break

        case 'MOVE_OBSTRUCT':
        case 'MOVE_SILK_TRAP':
        case 'MOVE_BURNING_BULWARK':
        case 'MOVE_KINGS_SHIELD':
        case 'MOVE_IRON_DEFENSE':
          if (!isStatus) return ProtectType.PROTECT_BLOCK
          break

        case 'MOVE_TANGLING_HUSK':
          if (moveType !== 'FIRE') return ProtectType.PROTECT_BLOCK
          break

        case 'MOVE_CAMOUFLAGE':
          return ProtectType.PROTECT_BLOCK_ALWAYS_TOUCH

        case 'MOVE_ICE_BURN':
        case 'MOVE_FREEZE_SHOCK':
          break

        default:
          return ProtectType.PROTECT_BLOCK
      }
    }

    const side = targetId & 1
    const sideStatuses = state.sides[side]?.statuses ?? 0
    if (
      (sideStatuses & SIDE_STATUS_WIDE_GUARD) &&
      (moveData?.target === 'BOTH' || moveData?.target === 'FOES_AND_ALLY')
    ) {
      return ProtectType.PROTECT_BLOCK
    } else if ((sideStatuses & SIDE_STATUS_CRAFTY_SHIELD) && isStatus) {
      return ProtectType.PROTECT_BLOCK
    } else if ((sideStatuses & SIDE_STATUS_MAT_BLOCK) && !isStatus) {
      return ProtectType.PROTECT_BLOCK
    }
  }

  // :6638-6642
  const protectMove = targetBattler.round.protectMove
  if (protectMove === 'MOVE_ICE_BURN' || protectMove === 'MOVE_FREEZE_SHOCK') {
    return ProtectType.PROTECT_TOUCH_BUT_DAMAGED
  }

  return ProtectType.PROTECT_NONE
}


