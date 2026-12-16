import type { BattleState } from './state'
import type { StatChangeOutcome, StatusAppliedOutcome, TurnLoopDeps } from './turnTypes'
import { weatherBallType } from '../basePower'
import { weatherFromBitfield } from './bridge'
import { resolveEffectiveMoveType } from '../abilities/dispatchCalc'
import { CHLOROPLAST_ABILITIES } from './moveEffects'
import {
  MOVE_EFFECT_ATK_MINUS_1,
  MOVE_EFFECT_BLEED,
  MOVE_EFFECT_BURN,
  MOVE_EFFECT_DEF_MINUS_1,
  MOVE_EFFECT_PARALYSIS,
  MOVE_EFFECT_POISON,
  MOVE_EFFECT_SPD_MINUS_1,
  MOVE_EFFECT_SP_DEF_MINUS_1,
  NUM_STATS,
  STAT_ATK,
} from './constants'
import {
  attackerHasMoldBreakerActive,
  battlerHasSimAbility,
  B_MSG_DEFENDER_STAT_FELL,
  changeStatBuffsImplicit,
  dispatchOnStatLowered,
  STAT_BUFF_DONT_SET_BUFFERS,
  STAT_BUFF_UPDATE_MOVE_EFFECT,
} from './statBuffs'
import {
  applyPrimaryStatusEffect,
  doesSubstituteBlockMove,
  isPreventableSecondaryEffect,
  PRIMARY_STATUS_MOVE_EFFECT,
  testSheerForceFlag,
  type StatusDeps,
} from './statusEffects'

/**
 * MOVEEND_PROTECT_LIKE_EFFECT, src/battle_script_commands.c:4343-4433. Every
 * shield but Camouflage sets gBattleScripting.moveEffect and calls
 * BattleScript_KingsShieldEffect (data/battle_scripts_1.s:10550-10557), which
 * swaps attacker and target around `seteffectsecondary` -- SetMoveEffect(FALSE,
 * FALSE) with the protector as gBattlerAttacker, the contact attacker as
 * gEffectBattler, and gCurrentMove still the contact attacker's move. The
 * script's HITMARKER_IGNORE_SUBSTITUTE is never read by DoesSubstituteBlockMove
 * (:12252-12260), so a Substitute still blocks the effect.
 *
 * MOVE_IRON_DEFENSE (Angel's Wrath) is NOT in this map: its response is a stat
 * drop, not a single MOVE_EFFECT_* value, and it has its own case in
 * handleProtectLikeMoveEnd (:4353-4374). It is reachable because the ability
 * itself writes gRoundStructs[battler].protectMove = MOVE_IRON_DEFENSE
 * (abilities.cc:5635-5641); the ordinary EFFECT_DEFENSE_UP_2 move script is not
 * what sets it. Mirror Armor's STAT_BUFF_ALLOW_PTR (:2774) is not applied, as in
 * applySecondaryMoveEffects.
 */
export const PROTECT_LIKE_MOVE_EFFECTS: Record<string, number> = {
  MOVE_BANEFUL_BUNKER: MOVE_EFFECT_POISON,
  MOVE_SILK_TRAP: MOVE_EFFECT_SPD_MINUS_1,
  MOVE_TANGLING_HUSK: MOVE_EFFECT_SPD_MINUS_1,
  MOVE_BURNING_BULWARK: MOVE_EFFECT_BURN,
  MOVE_ICE_BURN: MOVE_EFFECT_BURN,
  MOVE_SPIKY_SHIELD: MOVE_EFFECT_BLEED,
  MOVE_MERCULIGHT: MOVE_EFFECT_PARALYSIS,
  MOVE_FREEZE_SHOCK: MOVE_EFFECT_PARALYSIS,
  MOVE_OBSTRUCT: MOVE_EFFECT_DEF_MINUS_1,
  MOVE_MIND_READER: MOVE_EFFECT_SP_DEF_MINUS_1,
  MOVE_KINGS_SHIELD: MOVE_EFFECT_ATK_MINUS_1,
}

export function handleProtectLikeMoveEnd(
  state: BattleState,
  attackerId: number,
  targetId: number,
  currentMoveId: string,
  deps: TurnLoopDeps,
  unmodelled: string[],
): { statChanges: StatChangeOutcome[] | null; statusApplied: StatusAppliedOutcome | null } {
  const none = { statChanges: null, statusApplied: null }
  const attacker = state.battlers[attackerId]
  const target = state.battlers[targetId]
  if (!attacker?.round.touchedProtectLike || !target) return none
  attacker.round.touchedProtectLike = false
  const protectMove = target.round.protectMove
  if (!protectMove) return none

  // battle_script_commands.c:4415-4427 (MOVEEND_PROTECT_LIKE_EFFECT's MOVE_CAMOUFLAGE case).
  if (protectMove === 'MOVE_CAMOUFLAGE') {
    const moveData = deps.dataContext.move(currentMoveId)
    if (!moveData?.type) return none
    // GET_MOVE_TYPE(gCurrentMove, moveType) (include/battle.h:735-741) reads the
    // RESOLVED type gBattleStruct->dynamicMoveType holds. SetTypeBeforeUsingMove
    // (battle_main.c:5231-5253) writes it from GetMoveTypeInternal's full switch
    // (battle_main.c:5093-5204) -- Weather Ball, Hidden Power, Judgment/Plate,
    // Natural Gift, Fling gem, Revelation Dance/Spit Up, Synchronoise/Ivy Cudgel,
    // Terrain Pulse, Ion Deluge/Electrify/Plasma Fists and the onMoveType ("-ate")
    // abilities, in that order. After that, and BEFORE the protect check,
    // Cmd_attackcanceler (:1048-1056) runs CalculateMoveDamageAndEffectiveness for a
    // move with a `type2` and no dynamicMoveType, and stores the type2 pick into
    // dynamicMoveType when its damage is strictly higher (battle_util.c:7775-7785).
    // Camouflage therefore stacks the type2 pick for such a move, not the declared or
    // -ate type. calculateMoveDamage's `effectiveMoveType` is exactly that pick; the
    // resolver's `moveType` method is the GetMoveTypeInternal answer.
    let moveType: string
    const type2 = moveData.type2 ?? null
    const type2Pick =
      type2 && deps.damage.typeEffectiveness ? deps.damage.typeEffectiveness(state, attackerId, targetId, currentMoveId) : null
    if (type2Pick) unmodelled.push(...type2Pick.unmodelled)
    if (type2Pick?.effectiveMoveType) {
      moveType = type2Pick.effectiveMoveType.replace(/^TYPE_/, '')
    } else if (deps.damage.moveType) {
      const resolved = deps.damage.moveType(state, attackerId, targetId, currentMoveId)
      unmodelled.push(...resolved.unmodelled)
      // The move's data existed for the type check above; a resolver that
      // nonetheless cannot name the type leaves the type3 untouched, same as the C's
      // GET_MOVE_TYPE falling back to gBattleMoves[gCurrentMove].type (which is what
      // moveData.type is) -- resolved.moveType is only null when the resolver has no
      // move data at all.
      if (resolved.moveType === null) return none
      moveType = resolved.moveType.replace(/^TYPE_/, '')
    } else {
      // Narrow fallback for a resolver with no type engine behind it (test doubles and
      // stubs): the onMoveType (-ate) branch plus Weather Ball, which is everything a
      // stub resolver can be expected to answer. A real resolver (createBridgeDamageResolver)
      // always supplies moveType, so this branch is never taken in the simulator proper.
      const dynamicWeatherBall =
        moveData.effect === 'EFFECT_WEATHER_BALL'
          ? weatherBallType(
              weatherFromBitfield(state.field.weather).weather,
              battlerHasSimAbility(state, attacker, 'ABILITY_AURORA_BOREALIS', false, attackerId, false, deps.dataContext),
              CHLOROPLAST_ABILITIES.some((ab) => battlerHasSimAbility(state, attacker, ab, false, attackerId, false, deps.dataContext)),
            )
          : null
      moveType = (
        dynamicWeatherBall ??
        resolveEffectiveMoveType(attacker.mon.abilities, currentMoveId, moveData.type, moveData.flags ?? {}).moveType
      ).replace(/^TYPE_/, '')
      unmodelled.push(
        "Camouflage applies GET_MOVE_TYPE's onMoveType (-ate) resolution only; the item/effect/field dynamic-type branches (Judgment/Plate, Natural Gift, Hidden Power, Fling gem, Revelation Dance/Spit Up/Synchronoise/Ivy Cudgel, Terrain Pulse, Ion Deluge/Electrify/Plasma Fists) are not applied",
      )
    }
    if (target.mon.types.includes(moveType)) return none
    target.mon.types[2] = moveType
    return none
  }

  const protectorId = targetId
  const statusDeps: StatusDeps = { dataContext: deps.dataContext, grounding: deps.grounding }

  // battle_script_commands.c:4353-4374 (MOVEEND_PROTECT_LIKE_EFFECT's MOVE_IRON_DEFENSE
  // case, Angel's Wrath). The C swaps attacker and target (:4355-4358), so
  // gBattleMons[gBattlerTarget] is the CONTACT ATTACKER and the stat drop lands on it.
  // `statStages[j] > 0` is "not at the minimum" (MIN_STAT_STAGE is stored as 0, so a
  // neutral stage 6 is lowered too). `change = change || ChangeStatBuffs(...)` short-
  // circuits: only the FIRST stat that actually changes is dropped, in the
  // STAT_ATK..STAT_SPDEF order of `j = 1; j < NUM_STATS` (:4359-4361). A blocked drop
  // (Clear Body, Mist, ...) returns 0 and the loop tries the next stat.
  if (protectMove === 'MOVE_IRON_DEFENSE') {
    const changes: StatChangeOutcome[] = []
    for (let stat = STAT_ATK; stat < NUM_STATS; stat++) {
      if (attacker.mon.statStages[stat] === 0) continue
      // ChangeStatBuffs(gBattlerTarget, -1, j, STAT_BUFF_DONT_SET_BUFFERS, NULL) (:4361).
      // Without MOVE_EFFECT_AFFECTS_USER, changeStatBuffsImplicit lowers its SECOND battler
      // argument -- after the swap that is the contact attacker; the first is gBattlerAttacker
      // (the protector). Same call shape as the Kings-Shield drops at the end of this function.
      const res = changeStatBuffsImplicit(
        state,
        protectorId,
        attackerId,
        -1,
        stat,
        STAT_BUFF_DONT_SET_BUFFERS,
        false,
        statusDeps,
        unmodelled,
        currentMoveId,
      )
      if (res.delta !== 0) {
        changes.push({ battlerId: attackerId, stat, change: res.delta })
        break
      }
    }
    return changes.length > 0 ? { statChanges: changes, statusApplied: null } : none
  }

  const moveEffect = PROTECT_LIKE_MOVE_EFFECTS[protectMove]
  if (moveEffect === undefined) return none

  if (moveEffect <= PRIMARY_STATUS_MOVE_EFFECT) {
    const res = applyPrimaryStatusEffect(state, protectorId, attackerId, moveEffect, currentMoveId, statusDeps, unmodelled, false, false)
    return {
      statChanges: null,
      statusApplied: res.applied && res.status ? { battlerId: attackerId, status: res.status } : null,
    }
  }

  // SetMoveEffect's preamble (:2348-2388) for the stat drops; Safeguard
  // (:2352) only covers effects <= MOVE_EFFECT_CONFUSION, so it never applies.
  if (isPreventableSecondaryEffect(moveEffect)) {
    const protector = state.battlers[protectorId]
    const protectorHasMoldBreaker = protector ? attackerHasMoldBreakerActive(protector, statusDeps) : false
    const hasShieldDust = battlerHasSimAbility(
      state,
      attacker,
      'ABILITY_SHIELD_DUST',
      true,
      protectorId,
      protectorHasMoldBreaker,
      deps.dataContext,
    )
    if (hasShieldDust || deps.grounding.holdEffectOf(attackerId) === 'HOLD_EFFECT_COVERT_CLOAK') return none
  }
  if (testSheerForceFlag(state, protectorId, currentMoveId, statusDeps)) return none
  if (attacker.mon.hp === 0) return none
  if (doesSubstituteBlockMove(state, protectorId, attackerId, currentMoveId, statusDeps, unmodelled)) return none

  // :2765-2781
  const statId = moveEffect - MOVE_EFFECT_ATK_MINUS_1 + 1
  const res = changeStatBuffsImplicit(
    state,
    protectorId,
    attackerId,
    -1,
    statId,
    STAT_BUFF_UPDATE_MOVE_EFFECT,
    true,
    statusDeps,
    unmodelled,
    currentMoveId,
  )
  const changes: StatChangeOutcome[] = []
  if (res.delta !== 0) {
    changes.push({ battlerId: attackerId, stat: statId, change: res.delta })
  }
  if (res.multistringChooser === B_MSG_DEFENDER_STAT_FELL && (protectorId & 1) !== (attackerId & 1)) {
    dispatchOnStatLowered(state, attackerId, protectorId, statusDeps, unmodelled, changes)
  }
  return changes.length > 0 ? { statChanges: changes, statusApplied: null } : none
}
