import {
  DEFAULT_STAT_STAGE,
  MIN_STAT_STAGE,
  STAT_ATK,
  STATUS1_ANY,
  STATUS1_BLEED,
  STATUS1_SLEEP,
  STATUS3_LEECHSEED,
  STATUS_FIELD_ELECTRIC_TERRAIN,
  STATUS_FIELD_MISTY_TERRAIN,
} from '../constants'
import { isHealingBlocked } from '../endTurn'
import type { BattlerState } from '../state'
import { attackerHasMoldBreakerActive, battlerHasMagicBounce, battlerHasSimAbility } from '../statBuffs'
import {
  CHECK_SLEEP,
  canBeBurned,
  canBeParalyzed,
  canBeParalyzedIgnoreType,
  canBePoisoned,
  canSleep,
  doesSubstituteBlockMove,
  isAbilityStatusProtected,
  isBattlerTerrainAffected,
  isPowderImmune,
  withMyceliumMightMarker,
} from '../statusEffects'
import { blocksStatusMove, getStatusMoveAbsorbingAbility } from '../turn'
import type { BattleSession } from './session'
import { aiDamageDepsFor } from './session'

/** The target-side gates every status move runs before its own eligibility
 * check, shared by `statusMoveWorks` and the staller's Leech Seed pick:
 * - DoesSubstituteBlockMove (battle_script_commands.c:12252-12260): Will-O-Wisp
 *   and Leech Seed run `jumpifsubstituteblocks` (battle_scripts_1.s:6094, :4584)
 *   and Toxic / Poison / Paralyze / Sleep hit SetMoveEffect's early return on
 *   the same predicate (:2388, skipped only for MOVE_EFFECT_AFFECTS_USER).
 *   `checkSubstitute` is false when the caller's `effect` is merely a downstream
 *   substitute effect (teamLayer probes Yawn, Toxic Thread, Gastro Acid and
 *   Spectral Flame as other moves' effects); their own scripts were not
 *   researched, so their Substitute behaviour stays as it is.
 * - Magic Bounce (Cmd_attackcanceler, battle_script_commands.c:1153-1173): a
 *   move carrying FLAG_MAGIC_COAT_AFFECTED is bounced by a target whose
 *   unsuppressed ability carries the `magicBounce` flag. Flag-driven, so it
 *   applies to every call. Per-turn execution flags (`usesBouncedMove`, Magic
 *   Coat's `bounceMove`) are not modelled at choice time. */
export function targetBlocksStatusMove(
  session: BattleSession,
  moveId: string,
  attackerId: number,
  targetId: number,
  deps: ReturnType<typeof aiDamageDepsFor>,
  checkSubstitute: boolean,
): boolean {
  if (checkSubstitute && doesSubstituteBlockMove(session.state, attackerId, targetId, moveId, deps)) {
    return true
  }
  if (blocksStatusMove(session.state, attackerId, targetId, moveId, deps)) {
    return true
  }
  if (checkSubstitute && getStatusMoveAbsorbingAbility(session.state, attackerId, targetId, moveId, deps)) {
    return true
  }
  if (!session.data.dataContext.move(moveId)?.flags.magicCoatAffected) return false
  const target = session.state.battlers[targetId]
  const attacker = session.state.battlers[attackerId]
  if (!target || !attacker) return false
  return battlerHasMagicBounce(
    session.state,
    target,
    attackerId,
    attackerHasMoldBreakerActive(attacker, deps),
    session.data.dataContext,
  )
}

/** Leech Seed can land on the active target: it is not already seeded, is not
 * Grass, and the move is not stopped by a substitute or Magic Bounce
 * (handleLeechSeed, battle_scripts_1.s:4579-4590; jumpifsubstituteblocks :4584).
 * Shared by chooseStaller rule 4 and the attacker's last-move fallback. */
export function leechSeedWorks(
  session: BattleSession,
  moveId: string,
  deps: ReturnType<typeof aiDamageDepsFor>,
): boolean {
  const target = session.state.battlers[1]
  if (!target) return false
  return (
    (target.statuses3 & STATUS3_LEECHSEED) === 0 &&
    !target.mon.types.includes('GRASS') &&
    !targetBlocksStatusMove(session, moveId, 0, 1, deps, true)
  )
}

/** Whether `moveId`'s status effect can land on the target (battler 0 by
 * default, the shape every role-call site uses), using the same CanBe* helpers
 * the move handlers use (so type immunity -- Fire vs Will-O-Wisp, Poison/Steel
 * vs Toxic -- and an existing status are respected), plus the two gates that
 * run before them: the powder canceller
 * (CANCELLER_POWDER_MOVE, battle_util.c:3455-3466 -> IsPowderImmune :3190-3197)
 * and, for EFFECT_PARALYZE only, typecalc (battle_scripts_1.s:4366). The
 * attacker/target override lets a caller probe the other direction (the PP
 * loop checks their battler 1 statusing our battler 0). */
export function statusMoveWorks(
  session: BattleSession,
  moveId: string,
  effect: string,
  attackerId = 0,
  targetId = 1,
): boolean {
  if (((session.state.battlers[targetId]?.mon.status1 ?? 0) & STATUS1_ANY) !== 0) return false
  const deps = aiDamageDepsFor(session.data, session.state, session.inverseBattle)
  const probeState = withMyceliumMightMarker(session.state, attackerId, deps)
  const move = session.data.dataContext.move(moveId)
  // Substitute (only when the caller's `effect` is this move's own) and Magic
  // Bounce, both from the attackcanceler / jumpifsubstituteblocks stages that
  // precede the status handlers.
  if (targetBlocksStatusMove(session, moveId, attackerId, targetId, deps, move?.effect === effect)) return false
  // CANCELLER_POWDER_MOVE (battle_util.c:3455-3466): a FLAG_POWDER move is
  // cancelled outright when IsPowderImmune (battle_util.c:3190-3197) holds --
  // attacker != target and no Mycelium Might on the attacker are the C's own
  // entry conditions and isPowderImmune already applies the Mycelium Might
  // bypass, matching attackCanceller.ts:580. Covers Spore, Sleep Powder,
  // Stun Spore and Poison Powder.
  if (move?.flags.powderAffected && isPowderImmune(probeState, attackerId, targetId, deps)) {
    return false
  }
  switch (effect) {
    case 'EFFECT_TOXIC':
    case 'EFFECT_POISON':
      return canBePoisoned(probeState, attackerId, targetId, moveId, deps)
    case 'EFFECT_WILL_O_WISP':
      return canBeBurned(probeState, targetId, attackerId, deps)
    case 'EFFECT_PARALYZE': {
      // BattleScript_EffectParalyze runs typecalc (:4366) before
      // requirecandoeffect (:4367), so an Electric-type move on a Ground target
      // sets MOVE_RESULT_DOESNT_AFFECT_FOE and accuracycheck (:4369) jumps to
      // BattleScript_ButItFailed (JumpIfMoveFailed,
      // battle_script_commands.c:1213) -- the same check handleParalyze makes
      // (moveEffects.ts:2025-2028). The later `setmoveeffect MOVE_EFFECT_PARALYSIS`
      // (:4372, no ignore-type flag) re-checks CanBeParalyzed
      // (battle_script_commands.c:2506; battle_util.c:5072-5080), which
      // canBeParalyzed ports -- keeping it, not the ignore-type variant, is what
      // stops an Electric target from being reported as paralyzable.
      const target = session.state.battlers[targetId]
      const moveType = (session.data.dataContext.move(moveId)?.type ?? 'TYPE_ELECTRIC').replace(/^TYPE_/, '')
      if (moveType === 'ELECTRIC' && (target?.mon.types.includes('GROUND') ?? false)) return false
      return canBeParalyzed(probeState, attackerId, targetId, deps)
    }
    case 'EFFECT_PARALYZE_IGNORE_TYPE':
      // BattleScript_EffectParalyzeIgnoreType (:4346-4360) keeps
      // MOVE_EFFECT_IGNORE_TYPE_IMMUNITIES on setmoveeffect and has no typecalc,
      // so Ground typing does not stop it.
      return canBeParalyzedIgnoreType(probeState, attackerId, targetId, deps)
    case 'EFFECT_SLEEP':
      return canSleep(probeState, targetId, attackerId, deps)
    default:
      return false
  }
}

/**
 * Whether a recovery move's healing effect would succeed and heal battler 0
 * (chooseStaller rule 2).
 *
 * 1. EFFECT_RESTORE_HP (battle_scripts_1.s:3940-3955) and EFFECT_SOFTBOILED (:5909-5924):
 *    `jumpifhealingblocked` fails the move. Usable unless `isHealingBlocked`.
 *    A bleeding user cures the bleed on execution, so isHealingBlocked's STATUS1_BLEED
 *    strip allows it.
 * 2. EFFECT_ROOST (:2736-2742): MODEL CHOICE: the script does not fail, but
 *    `Cmd_tryhealhalfhealth` (battle_script_commands.c:9255-9274) zeroes the heal when
 *    `!CanBattlerHeal`, so a blocked Roost would repeat for nothing; same gate as 1.
 * 3. EFFECT_MORNING_SUN, SYNTHESIS, MOONLIGHT, SHORE_UP (:5495-5503):
 *    `Cmd_recoverbasedonsunlight` (battle_script_commands.c:11433-11462) fails only at
 *    full HP and has no heal-block check. Usable below max HP.
 * 4. EFFECT_REST (:4023-4036, Cmd_trysetrest :9415-9437, handleRest):
 *    Not usable when asleep, has Comatose, ability-protected from sleep (CHECK_SLEEP),
 *    or on Electric or Misty Terrain.
 * 5. EFFECT_STRENGTH_SAP (:896-945, handleStrengthSap):
 *    Not usable when substitute blocks or target's Attack stage is MIN_STAT_STAGE.
 * 6. EFFECT_JUNGLE_HEALING (:773-804, handleJungleHealing):
 *    Not usable when healing is blocked. Additionally MOVE_LIFE_DEW is not usable
 *    while bleeding (heals nothing under bleed and skips status cure, :791).
 */
export function recoveryMoveWorks(
  session: BattleSession,
  moveId: string,
  effect: string,
  battler: BattlerState = session.state.battlers[0]!,
  deps = aiDamageDepsFor(session.data, session.state, session.inverseBattle),
): boolean {
  if (!battler) return false
  switch (effect) {
    case 'EFFECT_RESTORE_HP':
    case 'EFFECT_SOFTBOILED':
    case 'EFFECT_ROOST':
      // BattleScript_EffectRestoreHp (battle_scripts_1.s:3940-3955) and Softboiled
      // (:5909-5924) fail via jumpifhealingblocked.
      // MODEL CHOICE: BattleScript_EffectRoost (:2736-2742) does not fail when
      // healing is blocked, but Cmd_tryhealhalfhealth (battle_script_commands.c:9255-9274)
      // zeroes the heal when !CanBattlerHeal, so a blocked Roost would repeat for nothing.
      return !isHealingBlocked(session.state, 0, battler, [], session.data.dataContext)

    case 'EFFECT_MORNING_SUN':
    case 'EFFECT_SYNTHESIS':
    case 'EFFECT_MOONLIGHT':
    case 'EFFECT_SHORE_UP':
      // BattleScript_EffectMorningSun / Synthesis / Moonlight / ShoreUp (:5495-5503)
      // -> Cmd_recoverbasedonsunlight (battle_script_commands.c:11433-11462) fails
      // only at full HP and has no heal-block check. Usable below max HP.
      return true

    case 'EFFECT_REST':
      // BattleScript_EffectRest (:4023-4036), Cmd_trysetrest (battle_script_commands.c:9415-9437),
      // sim handleRest (moveEffects.ts:5030): fails when already asleep, has Comatose,
      // ability-protected from sleep, or on Electric or Misty Terrain.
      if ((battler.mon.status1 & STATUS1_SLEEP) !== 0) return false
      if (battlerHasSimAbility(session.state, battler, 'ABILITY_COMATOSE', false, 0, false, session.data.dataContext)) {
        return false
      }
      if (isAbilityStatusProtected(session.state, 0, CHECK_SLEEP, 0, deps) !== null) {
        return false
      }
      if (isBattlerTerrainAffected(session.state, 0, STATUS_FIELD_ELECTRIC_TERRAIN, deps)) {
        return false
      }
      if (isBattlerTerrainAffected(session.state, 0, STATUS_FIELD_MISTY_TERRAIN, deps)) {
        return false
      }
      return true

    case 'EFFECT_STRENGTH_SAP':
      // BattleScript_EffectStrengthSap (:896-945), sim handleStrengthSap: fails when
      // blocked by substitute (:898) or target's Attack stage is MIN_STAT_STAGE (:903-908,
      // where the script falls through without healing).
      if (doesSubstituteBlockMove(session.state, 0, 1, moveId, deps)) {
        return false
      }
      if ((session.state.battlers[1]?.mon.statStages[STAT_ATK] ?? DEFAULT_STAT_STAGE) === MIN_STAT_STAGE) {
        return false
      }
      return true

    case 'EFFECT_JUNGLE_HEALING':
      // BattleScript_EffectJungleHealing (:773-804), sim handleJungleHealing:
      // not usable when healing is blocked. Additionally Life Dew (script :791)
      // skips status cure and heals nothing under bleed, so it is unusable while bleeding.
      // Jungle Healing and Lunar Blessing cure the bleed, so they stay usable.
      if (isHealingBlocked(session.state, 0, battler, [], session.data.dataContext)) {
        return false
      }
      if (moveId === 'MOVE_LIFE_DEW' && (battler.mon.status1 & STATUS1_BLEED) !== 0) {
        return false
      }
      return true

    default:
      return false
  }
}
