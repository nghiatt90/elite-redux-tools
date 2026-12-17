// AI_CheckBadMove, battle_ai_main.c:488-2164 -- the FULL function. Cycle16
// ported :488-1298 (through EFFECT_PERISH_SONG, "part 1"); this batch
// (cycle17) ports :1299-2164 -- EFFECT_SANDSTORM through the end of the
// effect switch (:2149) plus the function's tail (the recoil-discouragement
// block and the `if (score < 0) score = 0` floor, :2151-2163). The former
// PART2_EFFECTS gap set (every part-2 case label pushing one named "handled
// in part 2" line instead of scoring) is gone now that part 2 is real code --
// removed rather than left dead, per the brief's own instruction.
//
// PART2_EFFECTS' own extraction turned up a latent defect worth recording:
// it was built by a comment-blind `grep -o "case EFFECT_..."` over
// :1299-2163, which also matched SEVEN case labels that only exist inside
// commented-out code at the end of the switch (:2121-2148 -- EFFECT_
// PLASMA_FISTS, EFFECT_SHELL_TRAP, EFFECT_BEAK_BLAST as `//`-commented TODOs,
// and EFFECT_SKY_DROP/EFFECT_NO_RETREAT/EFFECT_EXTREME_EVOBOOST/EFFECT_
// CLANGOROUS_SOUL inside a `/* */` block). None of those seven are live case
// labels in the compiled C -- they fall to `default` there, exactly as they
// do in this port's real switch below (which only contains labels the C
// switch statement itself contains). This was invisible while PART2_EFFECTS
// only gapped moves; it would have become a real scoring bug had a future
// batch trusted that set as "the real part-2 label list" for anything else.
//
// Singles is unchanged; doubles is now mostly reachable. As of dbl-4c (cycle
// 4c1) `isValidDoubleBattle` below is the real battle_ai_util.c:2270-2280
// check, so the C's `if (isDoubleBattle)` blocks are reachable in a doubles
// `BattleState` rather than dead by construction. dbl-4c3 transcribed the
// def-partner ability checks (:674-706) and the doubles halves of
// EFFECT_ROTOTILLER, EFFECT_GEAR_UP, EFFECT_MAGNETIC_FLUX and
// EFFECT_PERISH_SONG; dbl-4c4 transcribed the doubles halves of
// EFFECT_FLOWER_SHIELD, EFFECT_AROMATIC_MIST, EFFECT_PROTECT (guards and
// protectUses), EFFECT_DEFOG's partner-hazard pre-empt, EFFECT_CONFUSE/
// SWAGGER/FLATTER's partner-move operand and EFFECT_PLEDGE. EFFECT_HAZE's
// doubles half is the one remaining from the original list and is still not
// transcribed branch by branch. The five partner
// helpers that need no `gBattleStruct->moveTarget`
// (`PartnerHasSameMoveEffectWithoutTarget`, `PartnerMoveIsSameNoTarget`,
// `PartnerMoveEffectIsWeather`, `PartnerMoveEffectIsTerrain`, `PartnerMoveIs`)
// are real transcriptions, and as of dbl-4c2 the three that read
// `gBattleStruct->moveTarget` (`DoesPartnerHaveSameMoveEffect`,
// `PartnerMoveEffectIsStatusSameTarget`, `PartnerMoveIsSameAsAttacker`) are
// real too: state.ts now models `moveTarget` and turn.ts writes it from each
// USE_MOVE action (battle_main.c:3916). Each helper starts with
// `if (!IsDoubleBattle()) return FALSE;` in the C, so singles still
// short-circuits to false before any partner read.
//
// FIX PASS (post-review, cycle16): three findings from the first review
// pass are corrected here rather than left as approximations --
//   1. `PART2_EFFECTS` was hand-typed and covered barely a third of the
//      real :1299-2163 case labels, with several entries that never matched
//      any real effect name at all. Replaced with the full, mechanically
//      extracted 147-label set (see PART2_EFFECTS's own doc for the exact
//      extraction command), pinned by an oracle test.
//   2. Mold Breaker's `defAbility` used to suppress EVERY `checkMoldBreaker=
//      TRUE` ability check uniformly. It now reads the real per-ability
//      `breakable` bitfield (`MOLD_BREAKABLE_ABILITIES`, extracted from
//      abilityHooks.json the same way), matching `IsSuppressed`'s actual gate
//      and `abilities/dispatchCalc.ts`'s own `suppressedByMoldBreaker`
//      treatment of the same field for the damage path.
//   3. The three `RETURN_ABILITY_IF_FLAG`/`ON_ABILITY` scans (onStatLowered,
//      suctionCups, alwaysSleeping) that were narrowed to one hardcoded
//      ability now check the FULL ability list for that hook flag
//      (`ON_STAT_LOWERED_ABILITIES`, `SUCTION_CUPS_ABILITIES`,
//      `ALWAYS_SLEEPING_ABILITIES`), each pinned by its own oracle test.
//
// Remaining approximations (see each site's own inline note for why):
//   - `gBattleMoves[move].type` (the move's OWN declared type from
//     moves.json) stands in for `GET_MOVE_TYPE`'s dynamically-resolved type.
//     Reported as a gap only for the handful of moves whose type is
//     genuinely variable (Hidden Power, Weather Ball, Natural Gift,
//     Revelation Dance, and Judgment/Techno Blast/Multi-Attack under their
//     real shared effect name `EFFECT_CHANGE_TYPE_ON_ITEM` -- see
//     VARIABLE_TYPE_EFFECTS's own doc) since every other move's declared and
//     resolved type are the same value.
//   - `IsStatDropBlocked` has no port anywhere in this codebase (confirmed:
//     accuracy.ts's own header makes the same admission for its ACC case) --
//     always false, gapped by name whenever `shouldLowerStat` is evaluated.
//   - Anticipation (:727-730) IS scored now: switchInAbility.ts's
//     GetSingleUseAbilityCounter/SetSingleUseAbilityCounter pair is real state,
//     so the check runs as the C does (mold-breaker-aware ability, counter 0,
//     effectiveness >= x2, GetTotalAccuracy <= 100 -> -5).
//
// PART 2 (cycle17) approximations, gapped by name at each site:
//   - `sAiAbilityRatings[]` (IsAbilityOfRating, EFFECT_ROLE_PLAY) is a
//     per-ability AI-quality-rating table with no JSON export anywhere in
//     this codebase's data pipeline (abilityHooks.json carries hook bodies
//     and bitfields, not a rating score) -- always treated as below the
//     rating-5 threshold.
//   - `GetBattlerSecondaryDamage` (leech seed + nightmare + curse + trap +
//     poison + weather damage summed) has no port: reproducing it exactly
//     would need every one of those five end-of-turn damage formulas
//     re-derived outside endTurn.ts's own module-private helpers. Always
//     treated as 0 at its three call sites (EFFECT_ENDURE, EFFECT_
//     HIT_SWITCH_TARGET, EFFECT_PROTECT).
//   - `GetUsedHeldItem` (the item consumed so far this battle) has no
//     tracking anywhere in state.ts -- always ITEM_NONE, at EFFECT_RECYCLE
//     and EFFECT_BELCH.
//   - `ItemId_GetPocket(...) != POCKET_BERRIES` (EFFECT_NATURAL_GIFT,
//     EFFECT_BELCH) reuses part 1's EFFECT_STUFF_CHEEKS approximation: an
//     item-id substring check for `BERRY` rather than a real pocket lookup.
//   - `gWishFutureKnock.wishCounter[battlerAtk]` (EFFECT_WISH) has no state
//     (FieldState's own doc: "Wish, Future Sight... not modelled yet") --
//     always treated as 0 (no Wish pending).
//   - `IsMyceliumMightActive` (inside CanBeBurned/CanGetFrostbite/CanBleed/
//     CanBeConfused/CanInfatuate) needs "does the CURRENT move ignore type
//     immunity" tracking this batch does not wire -- always false, gapped
//     only when the attacker actually holds Mycelium Might (the only way it
//     could matter).
//   - `IsTrickRoomActive`'s `getMonotypeChampType() == TYPE_FLYING/NORMAL`
//     extensions (a Monotype-challenge-format concept, not modelled anywhere)
//     are dropped; only the plain `STATUS_FIELD_TRICK_ROOM` flag is checked.
//   - `AI_DATA->predictedMoves[battlerDef]` is `defender.lastMove` (`battle_ai_main.c:218`).
//   - `CanBattlerGetOrLoseItem`'s species-locked-item exclusions (Genesect+
//     Drive, Silvally+Memory, Arceus+Plate) are ported directly (cheap,
//     3 species checks); `IsItemNegated` is ported for CanFling as the
//     Embargo flag or Klutz ability check (`battle_util.c:6520-6524` has no
//     Magic Room clause).
//   - `DoesBattlerHaveAbilityShield`'s ability-loop (`blocksAbilitySuppression`)
//     is ported as a real bitfield scan, but the current abilityHooks.json
//     snapshot has zero abilities with that bitfield set, so the loop is
//     live code that never fires on this data -- not dead code by
//     construction, just empty by data, same distinction MOLD_BREAKABLE_
//     ABILITIES' own doc draws.

import type { BattleState, BattlerState } from '../state'
import {
  hasFlag,
  BATTLE_TYPE_DOUBLE,
  STAT_ATK,
  NUM_BATTLE_STATS,
  DEFAULT_STAT_STAGE,
  MAX_STAT_STAGE,
  MIN_STAT_STAGE,
  STATUS1_SLEEP,
  STATUS1_POISON_ANY,
  STATUS1_ANY,
  STATUS1_FREEZE,
  STATUS1_BURN,
  STATUS1_PARALYSIS,
  STATUS1_FROSTBITE,
  STATUS1_BLEED,
  STATUS2_SUBSTITUTE,
  STATUS2_NIGHTMARE,
  STATUS2_CURSED,
  STATUS2_CONFUSION,
  STATUS2_WRAPPED,
  STATUS2_ESCAPE_PREVENTION,
  STATUS2_RECHARGE,
  STATUS2_TORMENT,
  STATUS2_TRANSFORMED,
  STATUS2_DESTINY_BOND,
  STATUS2_INFATUATION,
  STATUS3_LEECHSEED,
  STATUS3_PERISH_SONG,
  STATUS3_ON_AIR,
  STATUS3_UNDERGROUND,
  STATUS3_UNDERWATER,
  STATUS3_PHANTOM_FORCE,
  STATUS3_ROOTED,
  STATUS3_CHARGED_UP,
  STATUS3_AQUA_RING,
  STATUS3_MAGNET_RISE,
  STATUS3_POWER_TRICK,
  STATUS3_EMBARGO,
  STATUS3_IMPRISONED_OTHERS,
  STATUS3_YAWN,
  STATUS3_GASTRO_ACID,
  STATUS3_ALWAYS_HITS,
  STATUS3_LASER_FOCUS,
  STATUS3_TELEKINESIS,
  STATUS3_SMACKED_DOWN,
  STATUS4_COMMANDED,
  STATUS4_FORESIGHT,
  SIDE_STATUS_LIGHTSCREEN,
  SIDE_STATUS_REFLECT,
  SIDE_STATUS_AURORA_VEIL,
  SIDE_STATUS_MIST,
  SIDE_STATUS_SAFEGUARD,
  SIDE_STATUS_STEALTH_ROCK,
  SIDE_STATUS_STICKY_WEB,
  SIDE_STATUS_FUTUREATTACK,
  SIDE_STATUS_HAZARDS_ANY,
  STATUS_FIELD_ELECTRIC_TERRAIN,
  STATUS_FIELD_MISTY_TERRAIN,
  STATUS_FIELD_PSYCHIC_TERRAIN,
  STATUS_FIELD_GRASSY_TERRAIN,
  STATUS_FIELD_TOXIC_TERRAIN,
  STATUS_FIELD_TERRAIN_ANY,
  STATUS_FIELD_FAIRY_LOCK,
  STATUS_FIELD_MUDSPORT,
  STATUS_FIELD_WATERSPORT,
  STATUS_FIELD_ION_DELUGE,
  STATUS_FIELD_WONDER_ROOM,
  STATUS_FIELD_MAGIC_ROOM,
  STATUS_FIELD_TRICK_ROOM,
  STATUS_FIELD_GRAVITY,
  WEATHER_PRIMAL_ANY,
  WEATHER_SUN_ANY,
  WEATHER_SUN_PRIMAL,
  WEATHER_RAIN_PRIMAL,
  WEATHER_RAIN_ANY,
  WEATHER_SANDSTORM_ANY,
  WEATHER_HAIL_ANY,
  WEATHER_FOG_ANY,
  PARTY_SIZE,
  MOVE_UNSET,
} from '../constants'
import {
  defAbility,
  selfAbility,
  isAbilityOnField,
  doesBattlerHaveAbilityShield,
  getBattlerHoldEffect,
  SOUNDPROOF_ABILITIES,
  isRolePlayBannedAbility,
  isRolePlayBannedAbilityAtk,
  isWorrySeedBannedAbility,
  isEntrainmentBannedAbilityAttacker,
  isEntrainmentTargetOrSimpleBeamBannedAbility,
} from './aiAbilityHelpers'
export { PERSISTENT_OR_UNSUPPRESSABLE_ABILITIES, isRolePlayBannedAbility, isRolePlayBannedAbilityAtk } from './aiAbilityHelpers'
import { computeAttackerHasMoldBreaker, computeIsAbsorbed, computeIsImmune } from '../../abilities/dispatchCalc'
import type { AbilitySlots } from '../../abilities/dispatch'
import { battlerHasSimAbility, isSimAbilitySuppressed } from '../statBuffs'
import { isMagicGuardProtected } from '../endTurn'
import { weatherHasEffect } from '../fieldEndTurn'
import { getWhoStrikesFirst, getBattlerTotalSpeedStat, TOTAL_SPEED_FULL } from '../turnOrder'
import { effectiveMovePriority } from '../priority'
import { buildFieldFacts, gapsToUnmodelled } from '../bridge'
import { buildAccuracyInputs } from '../accuracyBridge'
import { getTotalAccuracy, SUPER_EFFECTIVE_MULTIPLIER } from '../accuracy'
import { getSingleUseAbilityCounter } from '../switchInAbility'
import { SHIELDS_DOWN_PROTECTED_SPECIES } from '../statusEffects'
import { aiGetMoveEffectiveness, canIndexMoveFaintTarget, canTargetFaintAi, getHealthPercentage, getRecoilFraction, isAiFaster, isTargetingPartner } from './aiScorers'
import { isAbilityPreventingEscape, countUsablePartyMons, isBattlerAlive } from './aiPipeline'
import { aiCalcDamage, aiGetTypeEffectiveness as aiGetTypeEffectivenessRaw, aiHoldEffectIs, aiHoldEffectParam, aiMovePriority, holdEffectId, isBattlerAIControlled, type AiDamageDeps } from './aiCalcDamage'
import { AI_FLAG_NEGATE_UNAWARE, AI_FLAG_WILL_SUICIDE } from './aiFlags'
import { isBattlerGrounded } from '../grounding'
import { idiv } from '../../fixed'
import type { MoveBehaviorEntry } from '../../basePower'
import { CHLOROPLAST_ABILITIES } from '../../multiHit'

type Result = { score: number; unmodelled: string[] }

// ---------------------------------------------------------------------------
// Small battler-id arithmetic -- BATTLE_PARTNER/FOE macros, constants/battle.h:37
// and include/battle_ai_util.h:10. Ported in full (not special-cased to
// singles) for the same reason isTargetingPartner is: cheap, and every other
// port in this file already needs to call them at all four sites the C does.
// ---------------------------------------------------------------------------
function battlePartner(battlerId: number): number {
  return battlerId ^ 2
}
function foeOf(battlerId: number): number {
  return battlerId ^ 1
}

/** `IsDoubleBattle()`, battle_anim_mons.c:712 -> `IS_DOUBLE_BATTLE()`
 * (battle_anim_mons.c:22), i.e. `gBattleTypeFlags & BATTLE_TYPE_DOUBLE`. */
export function isDoubleBattle(state: BattleState): boolean {
  return hasFlag(state.battleTypeFlags, BATTLE_TYPE_DOUBLE)
}

/** IsValidDoubleBattle, battle_ai_util.c:2270-2280. A double battle is worth
 * partner logic when both foes are alive OR the attacker's own partner is
 * alive -- a dead partner alone does not invalidate the battle (that is why
 * the helpers below use `isDoubleBattle`, not this, for their own gate).
 * `BATTLE_OPPOSITE(b)` / `BATTLE_PARTNER(b)` (constants/battle.h:36-37) are
 * the `foeOf` / `battlePartner` helpers above. */
export function isValidDoubleBattle(state: BattleState, battlerAtk: number): boolean {
  if (!isDoubleBattle(state)) return false
  return (
    (isBattlerAlive(state, foeOf(battlerAtk)) && isBattlerAlive(state, battlePartner(foeOf(battlerAtk)))) ||
    isBattlerAlive(state, battlePartner(battlerAtk))
  )
}

/**
 * GetAllyChosenMove, battle_ai_util.c:2277-2287 -- the AI's partner's chosen
 * move, or MOVE_NONE (`null`). `sBattler_AI` is the caller's own `battlerAtk`.
 *
 * The `partnerBattler > sBattler_AI` guard is the "lower id chooses first"
 * rule: the AI only knows its ally's pick when the ally is the earlier battler.
 * `IsBattlerAIControlled` is aiCalcDamage.ts's port of the same C function; on
 * this build it is "opponent side" (`(id & 1) === B_SIDE_OPPONENT`), so a
 * player-side partner reads as not AI-controlled.
 *
 * `gBattleStruct->chosenMovePositions[partner]` is `state.chosenMovePositions`;
 * the stored value is a move SLOT index, and the array access it feeds
 * (`gBattleMons[partner].moves[slot]`) yields MOVE_NONE for an empty slot,
 * which is the sim's `null`.
 *
 * Lives here rather than in aiDoubleBattle.ts (where it was first written):
 * aiDoubleBattle imports this module, so importing it back would close a
 * runtime cycle. This is the same function text, moved.
 */
export function getAllyChosenMove(state: BattleState, battlerAtk: number): string | null {
  const partner = battlePartner(battlerAtk)
  if (!isBattlerAlive(state, partner) || !isBattlerAIControlled(partner)) return null
  else if (partner > battlerAtk) return null // Battler with the lower id chooses the move first.
  const chosenMove = state.chosenMovePositions[partner]
  return state.battlers[partner]?.mon.moves[chosenMove] ?? null
}

export function hasMoveFlag(move: ReturnType<AiDamageDeps['moveData']>, flag: string): boolean {
  return !!move?.flags?.[flag]
}

/** `moveTarget & MOVE_TARGET_USER` -- moves.json's own `target` enum spells
 * this bare 'USER' (dataContext.ts's own SimMoveData.target doc). */
export function moveTargetsUser(move: ReturnType<AiDamageDeps['moveData']>): boolean {
  return move?.target === 'USER'
}

export function isBattlerOfType(battler: BattlerState, type: string): boolean {
  return battler.mon.types.includes(type)
}

/** `IsBattlerWeatherAffected(b, W)` for a non-sun/rain flag (the Utility
 * Umbrella exemption only applies to WEATHER_SUN_ANY/WEATHER_RAIN_ANY, per
 * fieldEndTurn.ts's own VARIOUS_DO_FOG_STAT_DROPS note) -- `hasFlag(weather,
 * W) && weatherHasEffect`. */
export function isBattlerWeatherAffected(state: BattleState, weatherFlag: number, deps: AiDamageDeps): boolean {
  return hasFlag(state.field.weather, weatherFlag) && weatherHasEffect(state, deps.grounding)
}

/** GetMoveDynamicType, approximated as the move's own declared type -- see
 * this module's header for the variable-type-move gap. Verified against
 * data/v2.65beta/moves.json's real `effect` values (an earlier revision of
 * this set used 'EFFECT_JUDGMENT'/'EFFECT_TECHNO_BLAST'/'EFFECT_MULTI_ATTACK',
 * none of which any move in this snapshot actually carries -- MOVE_JUDGMENT,
 * MOVE_TECHNO_BLAST and MOVE_MULTI_ATTACK all share the real effect
 * `EFFECT_CHANGE_TYPE_ON_ITEM` instead, which is what changes their type by
 * held Plate/Drive/Memory). `EFFECT_CHANGE_TYPE_ON_ITEM` is not a case label
 * anywhere in AI_CheckBadMove's switch (grepped against the same extraction
 * this module's PART2_EFFECTS doc cites), so it correctly falls to the
 * default damage path in both part 1 and part 2 -- it only needs to be here,
 * for the pre-switch ladder's own `resolvedType` reads. */
const VARIABLE_TYPE_EFFECTS = new Set(['EFFECT_HIDDEN_POWER', 'EFFECT_WEATHER_BALL', 'EFFECT_NATURAL_GIFT', 'EFFECT_REVELATION_DANCE', 'EFFECT_CHANGE_TYPE_ON_ITEM'])
export function moveType(moveId: string, deps: AiDamageDeps, unmodelled: string[]): string | null {
  const move = deps.moveData(moveId)
  if (move?.effect && VARIABLE_TYPE_EFFECTS.has(move.effect)) {
    unmodelled.push(`AI_CheckBadMove: ${moveId} (${move.effect}) has a variable type; scored using its declared type (${move.type ?? 'null'}) rather than GetMoveDynamicType's resolved one`)
  }
  return move?.type ?? null
}

/** IsSemiInvulnerable, battle_ai_util.c:1140-1150. */
function isSemiInvulnerable(defender: BattlerState, move: ReturnType<AiDamageDeps['moveData']>): boolean {
  if (hasFlag(defender.statuses3, STATUS3_PHANTOM_FORCE)) return true
  if (!(move?.hitsAir === 'HITS' || move?.hitsAir === 'DOUBLE_DAMAGE') && hasFlag(defender.statuses3, STATUS3_ON_AIR)) return true
  if (!hasMoveFlag(move, 'hitsUnderwater') && hasFlag(defender.statuses3, STATUS3_UNDERWATER)) return true
  if (!hasMoveFlag(move, 'hitsUnderground') && hasFlag(defender.statuses3, STATUS3_UNDERGROUND)) return true
  return false
}

/** Every ability whose `onStatusImmune` hook returns TRUE for CHECK_REDIRECTION
 * (abilities.cc:10603-10609 ABILITY_PROPELLER_TAIL, :10612-10620 ABILITY_STALWART).
 * `IsAbilityStatusProtected(battler, CHECK_REDIRECTION)` (battle_script_commands.c:
 * 6579-6591) scans the battler's slots and then BATTLE_PARTNER(battler)'s with
 * `checkMoldBreaker` TRUE; the sim's statusEffects.ts table carries the same two
 * entries at its own :1137-1139. */
const REDIRECTION_PREVENTION_ABILITIES: readonly string[] = ['ABILITY_PROPELLER_TAIL', 'ABILITY_STALWART']

/** IsMoveRedirectionPrevented, battle_ai_util.c:1130-1135:
 *   if (aiFlags & AI_FLAG_NEGATE_UNAWARE) return FALSE;
 *   if (move == MOVE_SKY_DROP || move == MOVE_SNIPE_SHOT ||
 *       IsAbilityStatusProtected(battler, CHECK_REDIRECTION)) return TRUE;
 *   return FALSE;
 * `IsAbilityStatusProtected` reads the battler's own slots first and then its
 * partner's (only when that partner is alive), both through `defAbility`
 * (BattlerHasAbility(..., TRUE)): the read is on a DEFENDER-side battler, so
 * the AI's own attacker-side policy (`selfAbility`) does not apply. */
export function isMoveRedirectionPrevented(state: BattleState, deps: AiDamageDeps, moveId: string, battlerId: number, attackerHasMoldBreaker: boolean): boolean {
  if (hasFlag(state.aiFlags, AI_FLAG_NEGATE_UNAWARE)) return false
  if (moveId === 'MOVE_SKY_DROP' || moveId === 'MOVE_SNIPE_SHOT') return true
  const protectedBy = (id: number): boolean => {
    const battler = state.battlers[id]
    if (!battler) return false
    return REDIRECTION_PREVENTION_ABILITIES.some((ability) => defAbility(state, deps, battler, ability, attackerHasMoldBreaker))
  }
  if (protectedBy(battlerId)) return true
  const partner = battlePartner(battlerId)
  if (!isBattlerAlive(state, partner)) return false
  return protectedBy(partner)
}

/** IsPowderImmune, battle_util.c:3190-3204 -- Grass-type or Overcoat holder
 * is immune; Safety Goggles is a held-item exemption this port also checks
 * via resolvedHoldEffect. checkMoldBreaker is threaded through for the
 * Overcoat read (the only ability half of this check). */
export function isPowderImmune(state: BattleState, defender: BattlerState, attackerHasMoldBreaker: boolean, deps: AiDamageDeps): boolean {
  if (isBattlerOfType(defender, 'GRASS')) return true
  if (defAbility(state, deps, defender, 'ABILITY_OVERCOAT', attackerHasMoldBreaker)) return true
  if (getBattlerHoldEffect(defender, deps) === 'HOLD_EFFECT_SAFETY_GOGGLES') return true
  return false
}

/** IsAromaVeilProtectedMove, battle_ai_util.c:1056-1067. */
function isAromaVeilProtectedMove(moveId: string): boolean {
  return ['MOVE_DISABLE', 'MOVE_ATTRACT', 'MOVE_ENCORE', 'MOVE_TORMENT', 'MOVE_TAUNT', 'MOVE_HEAL_BLOCK'].includes(moveId)
}

/** IsNonVolatileStatusMoveEffect, battle_ai_util.c:1070-1082. */
const NON_VOLATILE_STATUS_EFFECTS = new Set(['EFFECT_SLEEP', 'EFFECT_TOXIC', 'EFFECT_POISON', 'EFFECT_PARALYZE', 'EFFECT_WILL_O_WISP', 'EFFECT_YAWN'])
function isNonVolatileStatusMoveEffect(effect: string | null): boolean {
  return !!effect && NON_VOLATILE_STATUS_EFFECTS.has(effect)
}

/** IsStatLoweringMoveEffect, battle_ai_util.c:1096-1116. */
const STAT_LOWERING_EFFECTS = new Set([
  'EFFECT_ATTACK_DOWN', 'EFFECT_DEFENSE_DOWN', 'EFFECT_SPEED_DOWN', 'EFFECT_SPECIAL_ATTACK_DOWN', 'EFFECT_SPECIAL_DEFENSE_DOWN',
  'EFFECT_ACCURACY_DOWN', 'EFFECT_EVASION_DOWN', 'EFFECT_ATTACK_DOWN_2', 'EFFECT_DEFENSE_DOWN_2', 'EFFECT_SPEED_DOWN_2',
  'EFFECT_SPECIAL_ATTACK_DOWN_2', 'EFFECT_SPECIAL_DEFENSE_DOWN_2', 'EFFECT_ACCURACY_DOWN_2', 'EFFECT_EVASION_DOWN_2',
])
function isStatLoweringMoveEffect(effect: string | null): boolean {
  return !!effect && STAT_LOWERING_EFFECTS.has(effect)
}

/** `SetMoldBreaker(battler, move)`, battle_script_commands.c:975-989. Returns true when
 * the move has `FLAG_TARGET_ABILITY_IGNORED`, when an unsuppressed ability of the
 * attacker has an `onMoldBreaker` hook returning true, or when the grounding layer
 * already reports the attacker has Mold Breaker (kept for the tests that set it).
 * `moveId === null` stands for the C's `MOVE_NONE`; the split then falls back to
 * PHYSICAL, which is what `gBattleMoves[MOVE_NONE].split` is, so Mycelium Might
 * (the only split-reading hook) returns false exactly as in the C. */
export function setMoldBreaker(state: BattleState, battlerAtk: number, moveId: string | null, deps: AiDamageDeps): boolean {
  if (deps.grounding.attackerHasMoldBreaker) return true
  const move = moveId === null ? undefined : deps.moveData(moveId)
  if (move?.flags.ignoresAbility) return true
  // IsSuppressed skips the attacker's own ability (battle_util.c:9285-9291), which is
  // exactly what partnerImmunitySlots' `attackerId === holder` suppression gate reproduces.
  const slots = partnerImmunitySlots(state, battlerAtk, battlerAtk, deps)
  if (!slots) return false
  return computeAttackerHasMoldBreaker(slots, moveId ?? 'MOVE_NONE', move?.split ?? 'PHYSICAL')
}

/** DoesBattlerIgnoreAbilityChecks, battle_ai_util.c:1046-1052 --
 * `battler === battlerDef` (self-targeting) always returns false, and a
 * defender holding an Ability Shield (`DoesBattlerHaveAbilityShield`, :1049)
 * is never ignored, matching the C. The rest is `SetMoldBreaker(battler, move)`. */
export function doesBattlerIgnoreAbilityChecks(state: BattleState, battlerAtk: number, battlerDef: number, moveId: string, deps: AiDamageDeps): boolean {
  if (battlerAtk === battlerDef) return false
  const defender = state.battlers[battlerDef]
  if (defender && doesBattlerHaveAbilityShield(defender, deps)) return false
  return setMoldBreaker(state, battlerAtk, moveId, deps)
}

/** DoesBattlerIgnoreAbilityorInnateChecks, battle_util.c:8655 --
 * `SetMoldBreaker(battler, MOVE_NONE)` for battlerAtk itself, which is what
 * both of this batch's call sites (:535, :539) pass. */
function doesBattlerIgnoreAbilityOrInnateChecks(state: BattleState, battlerAtk: number, deps: AiDamageDeps): boolean {
  return setMoldBreaker(state, battlerAtk, null, deps)
}

/** BattlerStatCanRise, battle_ai_util.c:1293-1303. `battler` here is always
 * battlerAtk checking its OWN ability (never suppressed by its own Mold
 * Breaker -- see this module's header). */
export function battlerStatCanRise(state: BattleState, battler: BattlerState, stat: number, deps: AiDamageDeps): boolean {
  if (isBattlerWeatherAffected(state, WEATHER_FOG_ANY, deps) && (battler.volatiles.trickOrTreat || !(isBattlerOfType(battler, 'GHOST') || isBattlerOfType(battler, 'PSYCHIC')))) {
    return false
  }
  if (selfAbility(state, deps, battler, 'ABILITY_CONTRARY')) return battler.mon.statStages[stat] > MIN_STAT_STAGE
  return battler.mon.statStages[stat] < MAX_STAT_STAGE
}

/** Every ability whose `abilityHooks.json` `hooks.onStatLowered` is present --
 * `RETURN_ABILITY_IF_FLAG(battlerDef, FALSE, onStatLowered)`'s real flag
 * scan. `FALSE` is the macro's `checkMoldBreaker` argument, so this is NEVER
 * suppressed by Mold Breaker (unlike `SUCTION_CUPS_ABILITIES` below, whose
 * own C call passes `TRUE`). Pinned to the snapshot by
 * `aiCheckBadMove.test.ts`'s own oracle test.
 *
 * Extraction: `python3 -c "import json; d=json.load(open('data/v2.65beta/
 * abilityHooks.json')); print(sorted(k for k,v in d.items() if
 * 'onStatLowered' in v.get('hooks',{})))"` -- 11 entries. */
export const ON_STAT_LOWERED_ABILITIES: readonly string[] = [
  'ABILITY_COMPETITIVE', 'ABILITY_CONTEMPT', 'ABILITY_DEFIANT', 'ABILITY_DUALITY', 'ABILITY_EMPERORS_WRATH',
  'ABILITY_FIRE_RULER', 'ABILITY_KINGS_WRATH', 'ABILITY_LUCHA_LIBRE', 'ABILITY_NARCISSIST', 'ABILITY_QUEENS_MOURNING',
  'ABILITY_RUN_AWAY',
]

/** Every ability whose `abilityHooks.json` `bitfields.suctionCups` is set --
 * `ON_ABILITY(battlerDef, TRUE, gAbilities[ability].suctionCups, ...)`'s
 * flag scan (EFFECT_ROAR). `TRUE` here is checkMoldBreaker, so each is still
 * individually gated by `defAbility`'s own real `breakable` lookup (Guard Dog
 * and Suction Cups are breakable; Strong Foundation and Superheavy are not --
 * see MOLD_BREAKABLE_ABILITIES). Pinned by aiCheckBadMove.test.ts.
 *
 * Extraction: same query as ON_STAT_LOWERED_ABILITIES with `bitfields.
 * suctionCups` in place of `'onStatLowered' in hooks` -- 4 entries. */
export const SUCTION_CUPS_ABILITIES: readonly string[] = ['ABILITY_GUARD_DOG', 'ABILITY_STRONG_FOUNDATION', 'ABILITY_SUCTION_CUPS', 'ABILITY_SUPERHEAVY']

/** Every ability whose `abilityHooks.json` `bitfields.alwaysSleeping` is set
 * -- `IsComatose`'s real flag scan (`RETURN_ABILITY_IF_FLAG(battler, FALSE,
 * alwaysSleeping)`), read without Mold-Breaker suppression (the macro's
 * `FALSE` argument) via `selfAbility`. Pinned by aiCheckBadMove.test.ts.
 *
 * Extraction: same query with `bitfields.alwaysSleeping` -- 2 entries. */
export const ALWAYS_SLEEPING_ABILITIES: readonly string[] = ['ABILITY_COMATOSE', 'ABILITY_DREAMSCAPE']

/** LoweringStatsPointlessOrBad, battle_ai_util.c:1274-1279 -- IsStatDropBlocked
 * has no port anywhere in this codebase (see this module's header). */
function loweringStatsPointlessOrBad(state: BattleState, deps: AiDamageDeps, defender: BattlerState, attackerHasMoldBreaker: boolean, unmodelled: string[]): boolean {
  unmodelled.push('LoweringStatsPointlessOrBad: IsStatDropBlocked(battlerDef, STAT_HP, FALSE) has no port anywhere in this codebase (same admission as accuracy.ts\'s own header); treated as not blocked')
  if (defAbility(state, deps, defender, 'ABILITY_CONTRARY', attackerHasMoldBreaker)) return true
  if (ON_STAT_LOWERED_ABILITIES.some((id) => selfAbility(state, deps, defender, id))) return true
  return false
}

/** ShouldLowerStat, battle_ai_util.c:1283-1291. `stat < 4` is the C's own
 * literal (statStages are 0..12, DEFAULT 6 -- already lowered two stages or
 * more). */
export function shouldLowerStat(state: BattleState, deps: AiDamageDeps, defender: BattlerState, stat: number, attackerHasMoldBreaker: boolean, unmodelled: string[]): boolean {
  if (defender.mon.statStages[stat] < 4) return false
  if (loweringStatsPointlessOrBad(state, deps, defender, attackerHasMoldBreaker, unmodelled)) return false
  unmodelled.push('ShouldLowerStat: IsStatDropBlocked(battlerDef, stat, FALSE) has no port anywhere in this codebase; treated as not blocked')
  return true
}

/** AreBattlersStatsMaxed, battle_ai_util.c:1305-1311. */
function areBattlersStatsMaxed(battler: BattlerState): boolean {
  for (let i = STAT_ATK; i < NUM_BATTLE_STATS; i++) {
    if (battler.mon.statStages[i] < MAX_STAT_STAGE) return false
  }
  return true
}

/** HasMoveWithSplit, battle_ai_util.c:1371-1380 -- GetMovesArray always
 * returns the real moveset on this build (every trainer carries
 * AI_FLAG_CHECK_FOE, aiScorers.ts's own canTargetFaintAi doc). */
export function hasMoveWithSplit(battler: BattlerState, split: 'PHYSICAL' | 'SPECIAL' | 'STATUS', deps: AiDamageDeps): boolean {
  return battler.mon.moves.some((m) => m && deps.moveData(m)?.split === split)
}

/** HasMoveWithType, battle_ai_util.c:1382-1391. */
export function hasMoveWithType(battler: BattlerState, type: string, deps: AiDamageDeps): boolean {
  return battler.mon.moves.some((m) => m && deps.moveData(m)?.type === type)
}

/** IsBattlerIncapacitated, battle_ai_util.c:2019-2028. HasThawingMove is a
 * real moveset scan (moves.json's `thawUser` flag), not a gap. */
export function isBattlerIncapacitated(battler: BattlerState, deps: AiDamageDeps): boolean {
  const hasThawingMove = battler.mon.moves.some((m) => m && deps.moveData(m)?.flags?.thawUser)
  if (hasFlag(battler.mon.status1, STATUS1_FREEZE) && !hasThawingMove) return true
  if (hasFlag(battler.mon.status1, STATUS1_SLEEP)) return true
  if (hasFlag(battler.mon.status2, STATUS2_RECHARGE)) return true // no writer in this sim; kept for parity
  return false
}

/** IsBattlerTrapped, battle_ai_util.c:566-580. `checkSwitch` is always TRUE
 * at both of this batch's call sites (the EFFECT_MEAN_LOOK branch below). */
export function isBattlerTrapped(state: BattleState, battler: BattlerState, checkSwitch: boolean, deps: AiDamageDeps): { trapped: boolean; unmodelled: string[] } {
  const unmodelled: string[] = []
  const holdEffect = aiHoldEffectParam(battler, deps) & 0xff // `u8 holdEffect`
  if (battler.volatiles.skyDropped) return { trapped: true, unmodelled }
  if (isBattlerOfType(battler, 'GHOST') || holdEffect === holdEffectId('HOLD_EFFECT_SHED_SHELL', deps) || (!checkSwitch && selfAbility(state, deps, battler, 'ABILITY_RUN_AWAY'))) {
    return { trapped: false, unmodelled }
  }
  const escapeCheck = isAbilityPreventingEscape(state, battler.id, deps)
  unmodelled.push(...escapeCheck.unmodelled)
  const trapped =
    hasFlag(battler.mon.status2, STATUS2_ESCAPE_PREVENTION | STATUS2_WRAPPED) ||
    hasFlag(battler.statuses4, STATUS4_COMMANDED) ||
    battler.volatiles.fear ||
    escapeCheck.prevents ||
    hasFlag(battler.statuses3, STATUS3_ROOTED) ||
    hasFlag(state.field.statuses, STATUS_FIELD_FAIRY_LOCK)
  return { trapped, unmodelled }
}

/** CanBePoisoned, battle_util.c:5040-5049 -- IsMyceliumMightActive and
 * IsAbilityStatusProtected both need ability-hook wiring this batch does not
 * have (the former: does the CURRENT move carry a status-bypass behavior;
 * the latter: Limber/Insomnia/Immunity/-class status-immunity abilities).
 * Gapped by name whenever reached, matching the codebase's own precedent for
 * an unwired ability-hook chain (accuracy.ts's IsStatDropBlocked). */
export function canBePoisoned(state: BattleState, attacker: BattlerState, target: BattlerState, deps: AiDamageDeps): { canPoison: boolean; unmodelled: string[] } {
  const unmodelled: string[] = []
  if (hasFlag(target.mon.status1, STATUS1_ANY)) return { canPoison: false, unmodelled }
  if (hasFlag(state.field.statuses, STATUS_FIELD_MISTY_TERRAIN)) return { canPoison: false, unmodelled }
  if (hasFlag(state.sides[target.id & 1].statuses, SIDE_STATUS_SAFEGUARD)) return { canPoison: false, unmodelled }
  unmodelled.push('CanBePoisoned/IsStatusImmune: IsAbilityStatusProtected(battlerDef, CHECK_POISON) needs an onCanStatusType ability-hook scan this batch does not wire; treated as not protected')
  if ((isBattlerOfType(target, 'POISON') || isBattlerOfType(target, 'STEEL')) && !defAbility(state, deps, attacker, 'ABILITY_CORROSION', false)) {
    return { canPoison: false, unmodelled }
  }
  return { canPoison: true, unmodelled }
}

/** CanBeParalyzed, battle_util.c mirrors CanBePoisoned's shape; ELECTRIC-type
 * targets are immune (CanParalyzeType), same onCanStatusType gap. */
export function canBeParalyzedBase(state: BattleState, target: BattlerState, _deps: AiDamageDeps): { canParalyze: boolean; unmodelled: string[] } {
  const unmodelled: string[] = []
  if (hasFlag(target.mon.status1, STATUS1_ANY)) return { canParalyze: false, unmodelled }
  if (hasFlag(state.field.statuses, STATUS_FIELD_MISTY_TERRAIN)) return { canParalyze: false, unmodelled }
  if (hasFlag(state.sides[target.id & 1].statuses, SIDE_STATUS_SAFEGUARD)) return { canParalyze: false, unmodelled }
  unmodelled.push('CanBeParalyzed/IsStatusImmune: IsAbilityStatusProtected(battlerDef, CHECK_PARALYSIS) needs an onCanStatusType ability-hook scan this batch does not wire; treated as not protected')
  if (isBattlerOfType(target, 'ELECTRIC')) return { canParalyze: false, unmodelled }
  return { canParalyze: true, unmodelled }
}

/** PartnerMoveEffectIsStatusSameTarget, battle_ai_util.c:2314-2323:
 *   if (!IsDoubleBattle()) return FALSE;
 *   if (gChosenMoveByBattler[partner] != MOVE_NONE &&
 *       gBattleStruct->moveTarget[partner] == battlerDef &&
 *       (gBattleMoves[partnerMove].effect == EFFECT_SLEEP || ... EFFECT_POISON,
 *        EFFECT_TOXIC, EFFECT_PARALYZE, EFFECT_WILL_O_WISP, EFFECT_YAWN)) return TRUE;
 * `battlerAtkPartner` is the C's explicit partner argument (BATTLE_PARTNER at the
 * AI_CanParalyze caller); `partnerMove` is `AI_DATA->partnerMove`. */
export function partnerMoveEffectIsStatusSameTarget(state: BattleState, deps: AiDamageDeps, battlerAtkPartner: number, battlerDef: number, partnerMove: string | null): boolean {
  if (!isDoubleBattle(state)) return false
  if (partnerMove === null) return false
  if (state.moveTarget[battlerAtkPartner] !== battlerDef) return false
  const effect = deps.moveData(partnerMove)?.effect
  return (
    effect === 'EFFECT_SLEEP' ||
    effect === 'EFFECT_POISON' ||
    effect === 'EFFECT_TOXIC' ||
    effect === 'EFFECT_PARALYZE' ||
    effect === 'EFFECT_WILL_O_WISP' ||
    effect === 'EFFECT_YAWN'
  )
}

/** AI_CanParalyze, battle_ai_util.c:2046-2054 -- the ONLY one of the three
 * AI_Can* wrappers that adds checks beyond its base Can-status function
 * (AI_CanPutToSleep/AI_CanPoison are bare passthroughs to CanSleep/
 * CanBePoisoned, per the C's own one-line bodies). Its last `||` operand is
 * PartnerMoveEffectIsStatusSameTarget(BATTLE_PARTNER(battlerAtk), battlerDef,
 * partnerMove), now a real transcription (dbl-4c2). */
export function aiCanParalyze(state: BattleState, attacker: BattlerState, target: BattlerState, moveId: string, deps: AiDamageDeps): { canParalyze: boolean; unmodelled: string[] } {
  const base = canBeParalyzedBase(state, target, deps)
  if (!base.canParalyze) return base
  const effResult = aiGetMoveEffectiveness(state, moveId, attacker.id, target.id, deps)
  const unmodelled = [...base.unmodelled, ...effResult.unmodelled]
  if (effResult.effectiveness === 0) return { canParalyze: false, unmodelled }
  if (doesSubstituteBlockMove(state, deps, attacker, target, deps.moveData(moveId), unmodelled)) return { canParalyze: false, unmodelled }
  const partnerMove = getAllyChosenMove(state, attacker.id)
  if (partnerMoveEffectIsStatusSameTarget(state, deps, battlePartner(attacker.id), target.id, partnerMove)) return { canParalyze: false, unmodelled }
  return { canParalyze: true, unmodelled }
}

/** CanSleep, battle_util.c:5029-5038. */
export function canSleep(state: BattleState, target: BattlerState, _deps: AiDamageDeps): { canSleep: boolean; unmodelled: string[] } {
  const unmodelled: string[] = []
  if (hasFlag(target.mon.status1, STATUS1_ANY)) return { canSleep: false, unmodelled }
  if (hasFlag(state.field.statuses, STATUS_FIELD_MISTY_TERRAIN)) return { canSleep: false, unmodelled }
  if (hasFlag(state.sides[target.id & 1].statuses, SIDE_STATUS_SAFEGUARD)) return { canSleep: false, unmodelled }
  unmodelled.push('CanSleep/IsStatusImmune: IsAbilityStatusProtected(battlerDef, CHECK_SLEEP) needs an onCanStatusType ability-hook scan this batch does not wire; treated as not protected')
  if (hasFlag(state.field.statuses, STATUS_FIELD_ELECTRIC_TERRAIN)) return { canSleep: false, unmodelled }
  return { canSleep: true, unmodelled }
}

/** CanBeConfused, battle_util.c:5116-5123 -- IsAbilityStatusProtected(CHECK_CONFUSION)
 * covers Own Tempo and similar; same gap treatment. */
export function canBeConfused(target: BattlerState, unmodelled: string[]): boolean {
  if (hasFlag(target.mon.status2, STATUS2_CONFUSION)) return false
  unmodelled.push('CanBeConfused: IsAbilityStatusProtected(battlerDef, CHECK_CONFUSION) needs an onCanStatusType ability-hook scan this batch does not wire; treated as not protected')
  return true
}

/** DoesSubstituteBlockMove, battle_script_commands.c:12252-12260. Infiltrates
 * is narrowed to the Infiltrator ability check (its dominant real-world
 * path); the move-specific Sub-piercing exemptions inside the real
 * `Infiltrates` are not modelled. */
export function doesSubstituteBlockMove(state: BattleState, deps: AiDamageDeps, attacker: BattlerState, defender: BattlerState, move: ReturnType<AiDamageDeps['moveData']>, unmodelled: string[]): boolean {
  if (!hasFlag(defender.mon.status2, STATUS2_SUBSTITUTE)) return false
  if (hasMoveFlag(move, 'sound')) return false
  if (hasMoveFlag(move, 'ignoresSubstitute')) return false
  if (selfAbility(state, deps, attacker, 'ABILITY_INFILTRATOR')) {
    unmodelled.push("DoesSubstituteBlockMove: Infiltrates() is narrowed to a plain ABILITY_INFILTRATOR check; other Infiltrates paths (move-specific Sub-piercing exemptions) are not modelled")
    return false
  }
  return true
}

/** PartnerHasSameMoveEffectWithoutTarget / DoesPartnerHaveSameMoveEffect /
 * PartnerMoveIsSameNoTarget, battle_ai_util.c:2295-2378. All three begin
 * `if (!IsDoubleBattle()) return FALSE;` -- NOT `IsValidDoubleBattle`: a dead
 * partner does not make these false by itself, and the alive/partner check
 * happens through `partnerMove` being non-null (GetAllyChosenMove already
 * returns MOVE_NONE for a dead, non-AI or higher-id partner).
 *
 * `gChosenMoveByBattler[battlerAtkPartner] != MOVE_NONE` (the C's second
 * operand in these helpers) has no separate sim field; it is
 * exactly `partnerMove !== null`, because `partnerMove` IS
 * `AI_DATA->partnerMove = GetAllyChosenMove()` for that same partner.
 * The `gBattleStruct->moveTarget[battlerAtkPartner] == battlerDef` operand is
 * `state.moveTarget[battlePartner(battlerAtk)] === battlerDef` (dbl-4c2). */
export function partnerHasSameMoveEffectWithoutTarget(state: BattleState, deps: AiDamageDeps, moveId: string, partnerMove: string | null): boolean {
  // PartnerHasSameMoveEffectWithoutTarget, battle_ai_util.c:2306-2312.
  if (!isDoubleBattle(state)) return false
  if (partnerMove === null) return false
  return (deps.moveData(moveId)?.effect ?? null) === (deps.moveData(partnerMove)?.effect ?? null)
}
function doesPartnerHaveSameMoveEffect(state: BattleState, deps: AiDamageDeps, battlerAtk: number, battlerDef: number, moveId: string): boolean {
  // DoesPartnerHaveSameMoveEffect, battle_ai_util.c:2295-2304:
  //   if (!IsDoubleBattle()) return FALSE;
  //   if (gBattleMoves[move].effect == gBattleMoves[partnerMove].effect &&
  //       gChosenMoveByBattler[battlerAtkPartner] != MOVE_NONE &&
  //       gBattleStruct->moveTarget[battlerAtkPartner] == battlerDef) return TRUE;
  if (!isDoubleBattle(state)) return false
  const partnerMove = getAllyChosenMove(state, battlerAtk)
  if (partnerMove === null) return false
  return (
    (deps.moveData(moveId)?.effect ?? null) === (deps.moveData(partnerMove)?.effect ?? null) &&
    state.moveTarget[battlePartner(battlerAtk)] === battlerDef
  )
}
function partnerMoveIsSameNoTarget(state: BattleState, moveId: string, partnerMove: string | null): boolean {
  // PartnerMoveIsSameNoTarget, battle_ai_util.c:2366-2370.
  if (!isDoubleBattle(state)) return false
  return partnerMove !== null && moveId === partnerMove
}

// ---------------------------------------------------------------------------
// Part 2 (cycle17) helpers -- battle_ai_util.c / battle_util.c / battle_script_
// commands.c functions AI_CheckBadMove's :1299-2163 range calls that part 1
// did not already need. Grouped in C source order of first use, not
// alphabetically, so a reader can match this section against the switch below.
// ---------------------------------------------------------------------------

/** PartnerMoveEffectIsWeather/PartnerMoveEffectIsTerrain/PartnerMoveIs/
 * PartnerMoveIsSameAsAttacker, battle_ai_util.c:2325-2364. Each begins
 * `if (!IsDoubleBattle()) return FALSE;`. `gChosenMoveByBattler[battlerAtkPartner]
 * != MOVE_NONE` is `partnerMove !== null` (see the part-1 family's doc). */
const WEATHER_MOVE_EFFECTS = new Set(['EFFECT_SUNNY_DAY', 'EFFECT_RAIN_DANCE', 'EFFECT_SANDSTORM', 'EFFECT_HAIL'])
const TERRAIN_MOVE_EFFECTS = new Set(['EFFECT_GRASSY_TERRAIN', 'EFFECT_MISTY_TERRAIN', 'EFFECT_ELECTRIC_TERRAIN', 'EFFECT_PSYCHIC_TERRAIN'])

function partnerMoveEffectIsWeather(state: BattleState, deps: AiDamageDeps, partnerMove: string | null): boolean {
  // PartnerMoveEffectIsWeather, battle_ai_util.c:2326-2336.
  if (!isDoubleBattle(state)) return false
  if (partnerMove === null) return false
  const effect = deps.moveData(partnerMove)?.effect
  return !!effect && WEATHER_MOVE_EFFECTS.has(effect)
}
function partnerMoveEffectIsTerrain(state: BattleState, deps: AiDamageDeps, partnerMove: string | null): boolean {
  // PartnerMoveEffectIsTerrain, battle_ai_util.c:2338-2348. Transcribed as
  // the C writes it: Toxic Terrain is NOT in this list (the EFFECT_TOXIC_TERRAIN
  // case keeps its own terrain check separately below).
  if (!isDoubleBattle(state)) return false
  if (partnerMove === null) return false
  const effect = deps.moveData(partnerMove)?.effect
  return !!effect && TERRAIN_MOVE_EFFECTS.has(effect)
}
function partnerMoveIs(state: BattleState, partnerMove: string | null, moveCheck: string): boolean {
  // PartnerMoveIs, battle_ai_util.c:2350-2356.
  if (!isDoubleBattle(state)) return false
  return partnerMove !== null && partnerMove === moveCheck
}
function partnerMoveIsSameAsAttacker(state: BattleState, battlerAtk: number, battlerDef: number, moveId: string): boolean {
  // PartnerMoveIsSameAsAttacker, battle_ai_util.c:2358-2364:
  //   if (!IsDoubleBattle()) return FALSE;
  //   if (gChosenMoveByBattler[battlerAtkPartner] != MOVE_NONE && move == partnerMove &&
  //       gBattleStruct->moveTarget[battlerAtkPartner] == battlerDef) return TRUE;
  if (!isDoubleBattle(state)) return false
  const partnerMove = getAllyChosenMove(state, battlerAtk)
  if (partnerMove === null) return false
  return moveId === partnerMove && state.moveTarget[battlePartner(battlerAtk)] === battlerDef
}

/** AnyStatIsRaised, battle_ai_util.c:1313-1320. */
export function anyStatIsRaised(battler: BattlerState): boolean {
  for (let i = STAT_ATK; i < NUM_BATTLE_STATS; i++) {
    if (battler.mon.statStages[i] > 6 /* DEFAULT_STAT_STAGE */) return true
  }
  return false
}

/** CountPositiveStatStages / CountNegativeStatStages, battle_ai_util.c:1322-1338. */
export function countPositiveStatStages(battler: BattlerState): number {
  let count = 0
  for (let i = STAT_ATK; i < NUM_BATTLE_STATS; i++) if (battler.mon.statStages[i] > 6) count++
  return count
}
export function countNegativeStatStages(battler: BattlerState): number {
  let count = 0
  for (let i = STAT_ATK; i < NUM_BATTLE_STATS; i++) if (battler.mon.statStages[i] < 6) count++
  return count
}

/**
 * Shared stat-stage penalty for EFFECT_HAZE (battle_ai_main.c:1075-1084) and
 * EFFECT_PSYCH_UP (battle_ai_main.c:1694-1701).
 *
 * The C reads `gBattleMons[BATTLE_PARTNER(battlerAtk/battlerDef)].statStages[i]`
 * without an `isDoubleBattle` guard. In a freshly started game `gBattleMons` is
 * zero-initialized (battle_main.c:186) and `case 4:` only sets `statStages[i] = 6`
 * for `0..gBattlersCount-1` (battle_main.c:3054-3074), so in singles the empty
 * partner slot has `statStages[i] == 0`: `0 > DEFAULT_STAT_STAGE` (6) is false
 * for the attacker side, and `0 < DEFAULT_STAT_STAGE` (6) is true for all 7
 * stats on the defender side (-70).
 */
function hazePsychUpStatPenalty(state: BattleState, attacker: BattlerState, defender: BattlerState): number {
  let penalty = 0
  const atkPartner = state.battlers[battlePartner(attacker.id)]
  const defPartner = state.battlers[battlePartner(defender.id)]
  for (let i = STAT_ATK; i < NUM_BATTLE_STATS; i++) {
    const atkPartnerStage = atkPartner ? atkPartner.mon.statStages[i] : 0
    if (attacker.mon.statStages[i] > DEFAULT_STAT_STAGE || atkPartnerStage > DEFAULT_STAT_STAGE) {
      penalty -= 10 // Don't want to reset our boosted stats
    }
  }
  for (let i = STAT_ATK; i < NUM_BATTLE_STATS; i++) {
    const defPartnerStage = defPartner ? defPartner.mon.statStages[i] : 0
    if (defender.mon.statStages[i] < DEFAULT_STAT_STAGE || defPartnerStage < DEFAULT_STAT_STAGE) {
      penalty -= 10 // Don't want to reset/copy enemy lowered stats
    }
  }
  return penalty
}

/** IsStickyHold, battle_util.c:9329-9333 -- `BattlerHasAbility(battler, X,
 * TRUE)` on the DEFENDER, so it goes through `defAbility` (real Mold-Breaker
 * gating; both Sticky Hold and Supersweet Syrup are in MOLD_BREAKABLE_ABILITIES). */
export function isStickyHold(state: BattleState, deps: AiDamageDeps, defender: BattlerState, attackerHasMoldBreaker: boolean): boolean {
  return defAbility(state, deps, defender, 'ABILITY_STICKY_HOLD', attackerHasMoldBreaker) || defAbility(state, deps, defender, 'ABILITY_SUPERSWEET_SYRUP', attackerHasMoldBreaker)
}

/** AI_CanBurn/CanBeBurned, battle_ai_util.c:2079-2084 + battle_util.c:5061-5069.
 * The C's second disjunct is `gBattleMoves[partnerMove].effect ==
 * EFFECT_WILL_O_WISP` -- the ally is about to burn the same target, so the AI
 * should not double up. `partnerMove` is `AI_DATA->partnerMove`, i.e.
 * `getAllyChosenMove` (MOVE_NONE/null in singles). Passed by each caller
 * rather than read here: the two aiCheckBadMove.ts call sites pass the ally's
 * real chosen move, while ShouldBurnSelf passes null because the C calls
 * `CanBeBurned` there, not AI_CanBurn -- see their call sites.
 * IsMyceliumMightActive and IsStatusImmune(CHECK_BURN) both need ability-hook
 * wiring this batch does not have -- same gap shape as part 1's canBePoisoned/
 * canSleep/canBeParalyzedBase/canBeConfused. */
export function aiCanBurn(defender: BattlerState, unmodelled: string[], partnerMove: string | null, deps: AiDamageDeps): boolean {
  if (hasFlag(defender.mon.status1, STATUS1_ANY)) return false
  if (isBattlerOfType(defender, 'FIRE')) return false
  if (partnerMove !== null && deps.moveData(partnerMove)?.effect === 'EFFECT_WILL_O_WISP') return false
  unmodelled.push('AI_CanBurn/CanBeBurned: IsMyceliumMightActive is gapped (no current-move-ignores-immunity tracking) and IsStatusImmune(battlerDef, CHECK_BURN) needs an onCanStatusType ability-hook scan this batch does not wire; treated as not protected')
  return true
}

/** AI_CanGiveFrostbite/CanGetFrostbite, battle_ai_util.c:2086-2093 +
 * battle_util.c:5096-5104. `iceStatue` is read from the real
 * `volatiles.iceStatue` field (an earlier revision gapped it as unported; the
 * field exists on VolatileState, default false). IsMyceliumMightActive stays
 * gapped, as for the other CanBe* helpers. Effectiveness/Substitute are
 * re-checked the same way part 1's aiCanParalyze does for its own status. */
export function canGetFrostbite(battler: BattlerState, unmodelled: string[]): boolean {
  if (hasFlag(battler.mon.status1, STATUS1_ANY)) return false
  if (!battler.volatiles.iceStatue && isBattlerOfType(battler, 'ICE')) return false
  unmodelled.push('AI_CanGiveFrostbite/CanGetFrostbite: IsStatusImmune(battlerDef, CHECK_FROSTBITE) needs an onCanStatusType ability-hook scan this batch does not wire; treated as not protected')
  return true
}
export function aiCanGiveFrostbite(state: BattleState, attacker: BattlerState, defender: BattlerState, moveId: string, deps: AiDamageDeps): { can: boolean; unmodelled: string[] } {
  const unmodelled: string[] = []
  if (!canGetFrostbite(defender, unmodelled)) return { can: false, unmodelled }
  const effResult = aiGetMoveEffectiveness(state, moveId, attacker.id, defender.id, deps)
  unmodelled.push(...effResult.unmodelled)
  if (effResult.effectiveness === 0) return { can: false, unmodelled }
  if (doesSubstituteBlockMove(state, deps, attacker, defender, deps.moveData(moveId), unmodelled) || partnerMoveEffectIsStatusSameTarget(state, deps, battlePartner(attacker.id), defender.id, getAllyChosenMove(state, attacker.id))) return { can: false, unmodelled }
  return { can: true, unmodelled }
}

/** AI_CanCauseBleed/CanBleed, battle_ai_util.c:2095-2102 + battle_util.c:5106-5114. */
export function aiCanCauseBleed(state: BattleState, attacker: BattlerState, defender: BattlerState, moveId: string, deps: AiDamageDeps): { can: boolean; unmodelled: string[] } {
  const unmodelled: string[] = []
  if (hasFlag(defender.mon.status1, STATUS1_ANY)) return { can: false, unmodelled }
  unmodelled.push('AI_CanCauseBleed/CanBleed: IsStatusImmune(battlerDef, CHECK_BLEED) needs an onCanStatusType ability-hook scan this batch does not wire; treated as not protected')
  if (isBattlerOfType(defender, 'ROCK') || isBattlerOfType(defender, 'GHOST')) return { can: false, unmodelled }
  const effResult = aiGetMoveEffectiveness(state, moveId, attacker.id, defender.id, deps)
  unmodelled.push(...effResult.unmodelled)
  if (effResult.effectiveness === 0) return { can: false, unmodelled }
  if (doesSubstituteBlockMove(state, deps, attacker, defender, deps.moveData(moveId), unmodelled) || partnerMoveEffectIsStatusSameTarget(state, deps, battlePartner(attacker.id), defender.id, getAllyChosenMove(state, attacker.id))) return { can: false, unmodelled }
  return { can: true, unmodelled }
}

/** AI_CanBeInfatuated/CanInfatuate, battle_ai_util.c:2104 + battle_util.c:5135-5143. */
function canInfatuate(attacker: BattlerState, defender: BattlerState, unmodelled: string[]): boolean {
  if (hasFlag(defender.mon.status2, STATUS2_INFATUATION)) return false
  if (attacker.id === defender.id) return false
  unmodelled.push('AI_CanBeInfatuated/CanInfatuate: IsAbilityStatusProtected(battlerDef, CHECK_INFATUATE) needs an onCanStatusType ability-hook scan this batch does not wire; treated as not protected')
  return true
}

/** GetBattlerAbility, battle_util.c:9327 -- the primary ability SLOT only
 * (`abilities[0]`), unlike `defAbility`/`selfAbility`'s innate-inclusive
 * scans. `ABILITY_NONE` for a battler with no ability set. */
export function battlerAbility(battler: BattlerState): string {
  return battler.mon.abilities.ability ?? 'ABILITY_NONE'
}


/** IsInstructBannedMove / MoveRequiresRecharging / MoveCallsOtherMove,
 * battle_ai_util.c:392-419 (`sInstructBannedMoves`/`sRechargeMoves`/
 * `sOtherMoveCallingMoves`), transcribed literally. */
const INSTRUCT_BANNED_MOVES = new Set([
  'MOVE_INSTRUCT', 'MOVE_BIDE', 'MOVE_FOCUS_PUNCH', 'MOVE_BEAK_BLAST', 'MOVE_SHELL_TRAP', 'MOVE_SKETCH', 'MOVE_TRANSFORM',
  'MOVE_MIMIC', 'MOVE_KINGS_SHIELD', 'MOVE_STRUGGLE', 'MOVE_BOUNCE', 'MOVE_DIG', 'MOVE_DIVE', 'MOVE_FLY',
  'MOVE_FREEZE_SHOCK', 'MOVE_GEOMANCY', 'MOVE_ICE_BURN', 'MOVE_PHANTOM_FORCE', 'MOVE_RAZOR_WIND', 'MOVE_SHADOW_FORCE', 'MOVE_SKULL_BASH',
  'MOVE_SKY_ATTACK', 'MOVE_SKY_DROP', 'MOVE_SOLAR_BEAM', 'MOVE_SOLAR_BLADE',
])
const RECHARGE_MOVES = new Set([
  'MOVE_HYPER_BEAM', 'MOVE_BLAST_BURN', 'MOVE_HYDRO_CANNON', 'MOVE_FRENZY_PLANT', 'MOVE_GIGA_IMPACT',
  'MOVE_ROCK_WRECKER', 'MOVE_ROAR_OF_TIME', 'MOVE_PRISMATIC_LASER', 'MOVE_METEOR_ASSAULT', 'MOVE_ETERNABEAM',
])
const OTHER_MOVE_CALLING_MOVES = new Set(['MOVE_ASSIST', 'MOVE_COPYCAT', 'MOVE_ME_FIRST', 'MOVE_METRONOME', 'MOVE_MIRROR_MOVE', 'MOVE_NATURE_POWER', 'MOVE_SLEEP_TALK'])
function isInstructBannedMove(moveId: string | null): boolean {
  return !!moveId && INSTRUCT_BANNED_MOVES.has(moveId)
}
function moveRequiresRecharging(moveId: string | null): boolean {
  return !!moveId && RECHARGE_MOVES.has(moveId)
}
function moveCallsOtherMove(moveId: string | null): boolean {
  return !!moveId && OTHER_MOVE_CALLING_MOVES.has(moveId)
}

/** IsHazardMoveEffect, battle_ai_util.c:1118-1127 -- EFFECT_SPIKES /
 * EFFECT_TOXIC_SPIKES / EFFECT_STICKY_WEB / EFFECT_STEALTH_ROCK. EFFECT_DEFOG's
 * doubles pre-empt (:1676-1683) calls it with the ally's chosen move's effect
 * to tell whether the partner is about to set hazards up. */
export function isHazardMoveEffect(effect: string | null): boolean {
  return effect === 'EFFECT_SPIKES' || effect === 'EFFECT_TOXIC_SPIKES' || effect === 'EFFECT_STICKY_WEB' || effect === 'EFFECT_STEALTH_ROCK'
}

/** IsConfusionMoveEffect, battle_ai_util.c:1084-1094 -- EFFECT_SWAGGER /
 * EFFECT_FLATTER / EFFECT_TEETER_DANCE only. EFFECT_CONFUSE_HIT is commented
 * out in the C (it is only called for Electric Terrain there), so a partner's
 * MOVE_CONFUSE_RAY (EFFECT_CONFUSE) deliberately does NOT count. */
export function isConfusionMoveEffect(effect: string | null): boolean {
  return effect === 'EFFECT_SWAGGER' || effect === 'EFFECT_FLATTER' || effect === 'EFFECT_TEETER_DANCE'
}

/** TERRAIN_HAS_EFFECT, include/battle_util.h:47 -- `!IsAbilityOnField(ABILITY_CLUELESS)`. */
function terrainHasEffect(state: BattleState, deps: AiDamageDeps): boolean {
  return !isAbilityOnField(state, deps, 'ABILITY_CLUELESS', null)
}
/** GetCurrentTerrain, battle_util.c:8665-8669. Returns one of the
 * STATUS_FIELD_*_TERRAIN bit values, or 0 for no terrain / Clueless on field. */
export function getCurrentTerrain(state: BattleState, deps: AiDamageDeps): number {
  if (!terrainHasEffect(state, deps)) return 0
  return state.field.statuses & STATUS_FIELD_TERRAIN_ANY
}
/** GetNaturePowerMove, battle_script_commands.c:11634-11645. The
 * `sNaturePowerMoves[gBattleTerrain]` map-location fallback (used when no
 * battle terrain is active) needs overworld-map terrain data this sim has no
 * concept of -- gapped, defaulting to the C's own MOVE_TRI_ATTACK fallback
 * (its `sNaturePowerMoves[gBattleTerrain] == MOVE_NONE` branch), rather than
 * the specific per-location move the C would actually pick. */
export function getNaturePowerMove(state: BattleState, deps: AiDamageDeps, unmodelled: string[]): string {
  const terrain = getCurrentTerrain(state, deps)
  if (terrain === STATUS_FIELD_MISTY_TERRAIN) return 'MOVE_MOONBLAST'
  if (terrain === STATUS_FIELD_ELECTRIC_TERRAIN) return 'MOVE_THUNDERBOLT'
  if (terrain === STATUS_FIELD_GRASSY_TERRAIN) return 'MOVE_ENERGY_BALL'
  if (terrain === STATUS_FIELD_PSYCHIC_TERRAIN) return 'MOVE_PSYCHIC'
  unmodelled.push('GetNaturePowerMove: sNaturePowerMoves[gBattleTerrain] (the overworld-map-location fallback) has no port -- this sim has no map-terrain concept; defaulting to MOVE_TRI_ATTACK, the C\'s own fallback for an unmapped location')
  return 'MOVE_TRI_ATTACK'
}

/** IsGravityActive, battle_util.c:8689-8695. */
function isGravityActive(state: BattleState, deps: AiDamageDeps): boolean {
  return !isAbilityOnField(state, deps, 'ABILITY_CLUELESS', null) && hasFlag(state.field.statuses, STATUS_FIELD_GRAVITY)
}
/** isMagicRoomActive, battle_util.c:8698-8704 (same shape as IsGravityActive). */
function isMagicRoomActive(state: BattleState, deps: AiDamageDeps): boolean {
  return !isAbilityOnField(state, deps, 'ABILITY_CLUELESS', null) && hasFlag(state.field.statuses, STATUS_FIELD_MAGIC_ROOM)
}
/** IsTrickRoomActive, battle_util.c:8671-8677 -- `getMonotypeChampType() ==
 * TYPE_FLYING/TYPE_NORMAL` (a Monotype-challenge-format concept) is not
 * modelled anywhere in this codebase; only the plain field-status flag is
 * checked (this module's header). */
function isTrickRoomActive(state: BattleState, deps: AiDamageDeps): boolean {
  return !isAbilityOnField(state, deps, 'ABILITY_CLUELESS', null) && hasFlag(state.field.statuses, STATUS_FIELD_TRICK_ROOM)
}
/** GetBattlerSideSpeedAverage, battle_ai_util.c:2181-2196. In singles
 * (`IsDoubleBattle()` false) this is just the battler's own fully-resolved
 * speed stat; in a double it is `(own + partner) / numBattlersAlive`, with a
 * battler counted only while `IsBattlerAlive`. The C divides two u16s, so the
 * result truncates (`Math.trunc`). A zero count would be C division by zero
 * (undefined); no caller reaches it because `AI_CheckViability` scores a move
 * for a live attacker, and this guard just keeps the number finite. */
export function getBattlerSideSpeedAverage(state: BattleState, battlerId: number, deps: AiDamageDeps): number {
  let speed1 = 0
  let speed2 = 0
  let numBattlersAlive = 0
  if (isBattlerAlive(state, battlerId)) {
    speed1 = getBattlerTotalSpeedStat(state, battlerId, TOTAL_SPEED_FULL, null, deps.turnOrder, deps.statStageRatios)
    numBattlersAlive++
  }
  const partnerId = battlePartner(battlerId)
  if (isDoubleBattle(state) && isBattlerAlive(state, partnerId)) {
    speed2 = getBattlerTotalSpeedStat(state, partnerId, TOTAL_SPEED_FULL, null, deps.turnOrder, deps.statStageRatios)
    numBattlersAlive++
  }
  if (numBattlersAlive === 0) return 0
  return Math.trunc((speed1 + speed2) / numBattlersAlive)
}

/** CanBattlerGetOrLoseItem, battle_util.c:8250-8270. The species-locked-item
 * exclusions (Enigma Berry, Primal Orb, Mega Stone, and the three
 * species+hold-effect pairs) ARE ported since they are three cheap direct
 * comparisons, not a scan. `IsItemNegated` is checked by the caller. */
export function canBattlerGetOrLoseItemApprox(battler: BattlerState, itemId: string, deps: AiDamageDeps): boolean {
  if (itemId === 'ITEM_ENIGMA_BERRY') return false
  const holdEffect = deps.dataContext.item(itemId)?.resolvedHoldEffect ?? null
  if (holdEffect === 'HOLD_EFFECT_PRIMAL_ORB' || holdEffect === 'HOLD_EFFECT_MEGA_STONE') return false
  const species = battler.mon.speciesId
  if (species.startsWith('SPECIES_GENESECT') && holdEffect === 'HOLD_EFFECT_DRIVE') return false
  if (species.startsWith('SPECIES_SILVALLY') && holdEffect === 'HOLD_EFFECT_MEMORY') return false
  if (species.startsWith('SPECIES_ARCEUS') && holdEffect === 'HOLD_EFFECT_PLATE') return false
  return true
}
/** CanFling, battle_util.c:8414-8420. Order matches the C's short-circuit:
 * no item, then `IsItemNegated` (:6520-6524 -- Embargo flag or Klutz, with
 * no Magic Room clause), then `CanBattlerGetOrLoseItem`. Klutz is checked
 * with `checkMoldBreaker = FALSE`, so ability suppression (Gastro Acid,
 * Neutralizing Gas) is honoured. */
function canFling(state: BattleState, attacker: BattlerState, deps: AiDamageDeps): boolean {
  const itemId = attacker.mon.itemId
  if (!itemId) return false
  const negated =
    hasFlag(attacker.statuses3, STATUS3_EMBARGO) ||
    battlerHasSimAbility(state, attacker, 'ABILITY_KLUTZ', false, attacker.id, false, deps.dataContext)
  if (negated) return false
  return canBattlerGetOrLoseItemApprox(attacker, itemId, deps)
}

/** CanCamouflage, battle_script_commands.c:12313-12316 -- `sTerrainToType[gBattleTerrain]`
 * is the SAME overworld-map-location concept GetNaturePowerMove's fallback
 * needs and this sim has no port for; approximated as "always able to
 * Camouflage" (the C's own default when no terrain-changing type applies),
 * gapped by name. */
function canCamouflage(unmodelled: string[]): boolean {
  unmodelled.push("CanCamouflage: sTerrainToType[gBattleTerrain] (overworld-map-location type) has no port; treated as the map's type never matching the attacker's own, i.e. Camouflage is always usable")
  return true
}

/** CanUseLastResort, battle_script_commands.c:6481-6489 -- `usedMoves` is a
 * per-slot reveal BITMASK on `gVolatileStructs`, distinct from
 * BattleHistoryState's own `usedMoves` (see state.ts's own doc). Checked via
 * `battler.volatiles.usedMoves` bit `1 << i`. */
function canUseLastResort(battler: BattlerState): boolean {
  for (let i = 0; i < battler.mon.moves.length; i++) {
    const moveId = battler.mon.moves[i]
    if (!moveId) continue
    if (moveId === 'MOVE_LAST_RESORT') continue
    if (hasFlag(battler.volatiles.usedMoves, 1 << i)) continue
    return false
  }
  return true
}

/** IsTelekinesisBannedSpecies, battle_script_commands.c:13007-13022
 * (`sTelekinesisBanList`), restricted to the base-game entries -- the
 * `#ifdef POKEMON_EXPANSION` entries (Alolan Diglett/Dugtrio, Sandygast/
 * Palossand, Mega Gengar) are compiled in on this build (Elite Redux is a
 * post-Gen-7-content hack), so all eight are included. */
const TELEKINESIS_BANNED_SPECIES = new Set([
  'SPECIES_DIGLETT', 'SPECIES_DUGTRIO', 'SPECIES_DIGLETT_ALOLAN', 'SPECIES_DUGTRIO_ALOLAN', 'SPECIES_SANDYGAST', 'SPECIES_PALOSSAND', 'SPECIES_GENGAR_MEGA',
])
function isTelekinesisBannedSpecies(speciesId: string): boolean {
  return TELEKINESIS_BANNED_SPECIES.has(speciesId)
}

/** Every ability whose abilityHooks.json marks `noRecoil` -- BlocksRecoil,
 * battle_ai_main.c:476-479 (`RETURN_ABILITY_IF_FLAG(battler, FALSE, noRecoil)`,
 * checkMoldBreaker=FALSE, so `selfAbility` -- never suppressed). Pinned by an
 * oracle test. Extraction: same query as PERSISTENT_OR_UNSUPPRESSABLE_ABILITIES
 * with `bitfields.noRecoil` -- 3 entries. */
export const NO_RECOIL_ABILITIES: readonly string[] = ['ABILITY_BRUTEFORCE', 'ABILITY_ROCK_HEAD', 'ABILITY_STEEL_BARREL']
/** Every ability whose abilityHooks.json marks `halfRecoil` -- ReducesRecoil,
 * battle_ai_main.c:481-484. Extraction: `bitfields.halfRecoil` -- 2 entries. */
export const HALF_RECOIL_ABILITIES: readonly string[] = ['ABILITY_DAREDEVIL', 'ABILITY_LIMBER']
function blocksRecoil(state: BattleState, deps: AiDamageDeps, battler: BattlerState): boolean {
  return NO_RECOIL_ABILITIES.some((id) => selfAbility(state, deps, battler, id))
}
function reducesRecoil(state: BattleState, deps: AiDamageDeps, battler: BattlerState): boolean {
  return HALF_RECOIL_ABILITIES.some((id) => selfAbility(state, deps, battler, id))
}

/** CanAIFaintTarget, battle_ai_util.c:972-989, called with numHits=0 at this
 * batch's one call site (the recoil tail). `AI_DATA->moveLimitations` is not
 * read here (nothing is limited), same precedent aiScorers.ts's own
 * `canTargetFaintAi` doc already establishes for the identical dependency --
 * this is the mirror-image helper (the AI's OWN moves against the target,
 * where canTargetFaintAi checks the target's moves against the AI). */
function canAiFaintTargetOwnMoves(state: BattleState, battlerAtk: number, battlerDef: number, deps: AiDamageDeps): { canFaint: boolean; unmodelled: string[] } {
  const attackerMon = state.battlers[battlerAtk]?.mon
  const defenderMon = state.battlers[battlerDef]?.mon
  if (!attackerMon || !defenderMon) return { canFaint: false, unmodelled: [] }
  const unmodelled: string[] = []
  for (const moveId of attackerMon.moves) {
    if (!moveId) continue
    const { dmg, unmodelled: u } = aiCalcDamage(state, moveId, battlerAtk, battlerDef, deps)
    unmodelled.push(...u)
    if (defenderMon.hp <= dmg) return { canFaint: true, unmodelled }
  }
  return { canFaint: false, unmodelled }
}
/** ShouldUseRecoilMove, battle_ai_util.c:2199-2210. */
function shouldUseRecoilMove(state: BattleState, battlerAtk: number, battlerDef: number, recoilDmg: number, deps: AiDamageDeps): { should: boolean; unmodelled: string[] } {
  const atkHp = state.battlers[battlerAtk]?.mon.hp ?? 0
  const defHp = state.battlers[battlerDef]?.mon.hp ?? 0
  if (recoilDmg >= atkHp && countUsablePartyMons(state, battlerDef) !== 0) {
    if (recoilDmg >= defHp) {
      // If this recoil move is the only way to KO the target, use it anyway.
      const faintCheck = canAiFaintTargetOwnMoves(state, battlerAtk, battlerDef, deps)
      if (!faintCheck.canFaint) return { should: true, unmodelled: faintCheck.unmodelled }
      return { should: false, unmodelled: faintCheck.unmodelled } // a non-recoil move can already win -- prefer it
    }
    return { should: false, unmodelled: [] } // will faint and not win -- not worth it
  }
  return { should: true, unmodelled: [] }
}

/** `ItemId_GetPocket(item) != POCKET_BERRIES`, reused from part 1's
 * EFFECT_STUFF_CHEEKS approximation (a berry-name substring check, not a
 * real pocket lookup) for EFFECT_NATURAL_GIFT and EFFECT_BELCH. */
function looksLikeBerry(itemId: string | null): boolean {
  return !!itemId && itemId.includes('BERRY')
}

/** AtMaxHp, battle_ai_util.c:561-563. */
export function atMaxHp(battler: BattlerState): boolean {
  return battler.mon.hp === battler.mon.maxHp
}

/** C `u8` truncation, for locals the C declares `u8` (Power/Guard Split). */
export function u8(value: number): number {
  return value & 0xff
}

/** Every ability whose abilityHooks.json marks `chloroplast` -- HasChloroplast,
 * battle_util.c:9340-9343 (`RETURN_ABILITY_IF_FLAG(battler, FALSE, chloroplast)`).
 * Extraction: same query as PERSISTENT_OR_UNSUPPRESSABLE_ABILITIES with
 * `bitfields.chloroplast` -- 3 entries. The list itself lives in multiHit.ts
 * (one copy shared with the damage calculator and the sim's move handler); this
 * re-export keeps aiCheckBadMove.test.ts's data check pointed at it. */
export { CHLOROPLAST_ABILITIES }

/**
 * AI_CheckBadMove, battle_ai_main.c:488-2164 (the full function, part 1 +
 * part 2). See this module's header for scope and approximations. Neither
 * part ever needs the caller's own move-slot index: no EFFECT_HIDDEN_POWER
 * case label exists anywhere in this switch (Hidden Power's variable type is
 * handled once, generically, by `moveType`/`VARIABLE_TYPE_EFFECTS` above),
 * so there is nothing for a `moveIndex` parameter to do here.
 */
export function aiCheckBadMove(state: BattleState, battlerAtk: number, battlerDef: number, moveId: string, score: number, deps: AiDamageDeps): Result {
  const unmodelled: string[] = []
  const attacker = state.battlers[battlerAtk]
  const defender = state.battlers[battlerDef]
  if (!attacker || !defender) return { score, unmodelled }

  // :499 -- `u16 predictedMove = AI_DATA->predictedMoves[battlerDef]`, which is
  // `gLastMoves[battlerDef]` (:218). Sim equivalent: `defender.lastMove`.
  // `null` is the C's 0 (MOVE_NONE); `MOVE_UNSET` is the C's 0xFFFF (which is
  // NOT MOVE_NONE); anything else is a move id.
  const predictedMove = defender.lastMove

  const move = deps.moveData(moveId)
  const effect = move?.effect ?? null
  const atkMoldBreaker = deps.grounding.attackerHasMoldBreaker
  // `AI_DATA->partnerMove = GetAllyChosenMove()` (battle_ai_main.c:368's
  // plumbing, battle_ai_util.c:2277-2287), read on demand: null (MOVE_NONE)
  // for a dead, non-AI or higher-id partner, and always null in singles.
  const partnerMove = getAllyChosenMove(state, battlerAtk)

  // :507 -- IsTargetingPartner.
  if (isTargetingPartner(battlerAtk, battlerDef)) return { score, unmodelled }

  // :509 -- disabled move. `disabledMove` has no writer in this sim
  // (Disable's own move effect is not ported, attackCanceller.ts's own
  // CANCELLER_DISABLED note), so this is dead code here, not a gap.
  if (attacker.volatiles.disabledMove === moveId && attacker.volatiles.disableTimer !== 0) return { score: score - 20, unmodelled }

  // :511 -- Truant + non-status move.
  if (move?.split !== 'STATUS' && selfAbility(state, deps, attacker, 'ABILITY_TRUANT')) return { score: score - 20, unmodelled }

  const resolvedType = moveType(moveId, deps, unmodelled)

  // :516-766 -- checks that only apply when the move does NOT target the user.
  if (!moveTargetsUser(move)) {
    if (hasMoveFlag(move, 'powderAffected') && isPowderImmune(state, defender, atkMoldBreaker, deps)) return { score: score - 20, unmodelled }
    if (resolvedType === 'FLYING' && defAbility(state, deps, defender, 'ABILITY_AERODYNAMICS', atkMoldBreaker)) return { score: score - 30, unmodelled }
    if (resolvedType === 'POISON' && defAbility(state, deps, defender, 'ABILITY_POISON_ABSORB', atkMoldBreaker)) return { score: score - 30, unmodelled }
    if ((resolvedType === 'FLYING' || resolvedType === 'FIRE') && defAbility(state, deps, defender, 'ABILITY_INFLATABLE', atkMoldBreaker)) return { score: score - 20, unmodelled }
    if (resolvedType === 'ROCK' && defAbility(state, deps, defender, 'ABILITY_MOUNTAINEER', atkMoldBreaker) && !doesBattlerIgnoreAbilityOrInnateChecks(state, battlerAtk, deps)) return { score: score - 20, unmodelled }
    if (resolvedType === 'DARK' && isAbilityOnField(state, deps, 'ABILITY_RADIANCE', battlerAtk) && !doesBattlerIgnoreAbilityOrInnateChecks(state, battlerAtk, deps)) return { score: score - 20, unmodelled }
    if (resolvedType === 'ICE' && defAbility(state, deps, defender, 'ABILITY_ICE_DEW', atkMoldBreaker)) return { score: score - 20, unmodelled }
    // :547-551 -- Lightning Rod on the defender OR its (always-absent-in-singles) partner.
    if (resolvedType === 'ELECTRIC' && defAbility(state, deps, defender, 'ABILITY_LIGHTNING_ROD', atkMoldBreaker)) return { score: score - 20, unmodelled }
    if (resolvedType === 'ELECTRIC' && defAbility(state, deps, defender, 'ABILITY_VOLT_ABSORB', atkMoldBreaker)) return { score: score - 20, unmodelled }
    if (resolvedType === 'GROUND' && defAbility(state, deps, defender, 'ABILITY_EARTH_EATER', atkMoldBreaker)) return { score: score - 20, unmodelled }
    if (moveId === 'MOVE_LEECH_SEED' && isMagicGuardProtected(state, defender, deps.dataContext)) return { score: score - 20, unmodelled }

    if (resolvedType === 'FIRE' && isBattlerOfType(defender, 'GRASS') && defAbility(state, deps, defender, 'ABILITY_SEAWEED', atkMoldBreaker)) score += 2
    if (hasMoveFlag(move, 'boneBased') && defAbility(state, deps, defender, 'ABILITY_BONE_ZONE', atkMoldBreaker)) score += 2
    if (resolvedType === 'GRASS' && isBattlerOfType(defender, 'FIRE') && selfAbility(state, deps, attacker, 'ABILITY_SEAWEED')) score += 2
    if (resolvedType === 'ELECTRIC' && isBattlerOfType(defender, 'GROUND') && selfAbility(state, deps, attacker, 'ABILITY_GROUND_SHOCK')) score += 2
    if (resolvedType === 'ELECTRIC' && isBattlerOfType(defender, 'ELECTRIC') && selfAbility(state, deps, attacker, 'ABILITY_OVERCHARGE')) score += 2
    if (resolvedType === 'FIRE' && isBattlerOfType(defender, 'ROCK') && selfAbility(state, deps, attacker, 'ABILITY_MOLTEN_DOWN')) score += 2
    if (resolvedType === 'DRAGON' && isBattlerOfType(defender, 'FAIRY') && selfAbility(state, deps, attacker, 'ABILITY_OVERWHELM')) score += 2

    // :596 -- semi-invulnerable target, effect isn't the semi-invulnerable
    // charge move itself, and the AI goes first.
    if (isSemiInvulnerable(defender, move) && effect !== 'EFFECT_SEMI_INVULNERABLE' && getWhoStrikesFirst(state, battlerAtk, battlerDef, [null, null, null, null], true, deps.turnOrder, deps.statStageRatios) !== 1) {
      return { score: score - 20, unmodelled }
    }

    // :600-607 -- AI_GetEffectiveness enum.
    const effResult = aiGetMoveEffectiveness(state, moveId, battlerAtk, battlerDef, deps)
    unmodelled.push(...effResult.unmodelled)
    if (effResult.effectiveness === 0) return { score: score - 20, unmodelled } // AI_EFFECTIVENESS_x0
    if (effResult.effectiveness === 2) return { score: score - 10, unmodelled } // AI_EFFECTIVENESS_x0_25

    // :610-707 -- target (and, in doubles, target-partner) ability checks.
    if (!doesBattlerIgnoreAbilityChecks(state, battlerAtk, battlerDef, moveId, deps)) {
      const built = move
        ? {
            moveType: resolvedType ?? 'NORMAL',
            declaredMoveType: move.type ?? 'NORMAL',
            moveFlags: built_flags(move),
          }
        : null
      if (built) {
        if (computeIsAbsorbed(defender.mon.abilities, built, atkMoldBreaker)) return { score: score - 20, unmodelled } // TestAbsorbingAbilitiesOnly
        const weather = buildFieldFacts(state, deps).weather
        // TestImmunityAbilitiesOnly -> GetMovePriority(attacker, move, target),
        // battle_main.c:4257-4292; Queenly Majesty reads it at abilities.cc:2981-2991.
        const movePriority = move
          ? effectiveMovePriority(state, battlerAtk, battlerDef, moveId, resolvedType ?? 'NORMAL', deps)
          : 0
        // TestImmunityAbilities scans the other battlers too (battle_util.c:8953-8964):
        // the target's partner, and every living battler on the target's opposite side
        // except the attacker. The side test is IsTargetingPartner's own
        // `(battlerAtk & 1) === (battlerDef & 1)`; the :507 early return above already
        // excludes that case, so the target is never the attacker's partner and the
        // attacker's partner is the ONLY target's foe.
        const targetAllyId = battlerDef ^ 2
        const attackerPartnerId = battlerAtk ^ 2
        const attackerPartnerSlots = attackerPartnerId !== battlerDef ? partnerImmunitySlots(state, attackerPartnerId, battlerAtk, deps) : null
        const immunityOthers = {
          targetAlly: targetAllyId !== battlerAtk ? partnerImmunitySlots(state, targetAllyId, battlerAtk, deps) : null,
          targetFoes: attackerPartnerSlots ? [attackerPartnerSlots] : [],
        }
        if (
          computeIsImmune(
            defender.mon.abilities,
            attacker.mon.abilities,
            {
              moveType: built.moveType,
              declaredMoveType: built.declaredMoveType,
              moveFlags: built.moveFlags,
              moveSplit: (move?.split ?? 'STATUS') as 'PHYSICAL' | 'SPECIAL' | 'STATUS',
              weather,
              movePriority,
              attackerOnTargetSide: (battlerAtk & 1) === (battlerDef & 1),
            },
            atkMoldBreaker,
            immunityOthers,
          )
        ) {
          return { score: score - 20, unmodelled } // TestImmunityAbilitiesOnly
        }
      }

      // :615-671 -- the per-ability-slot switch. `GetNumPossibleAbilitiesForBattler`
      // is the fixed slot count (ability + innates); every slot on `defender.mon.abilities`.
      // GetBattlerAbilityInSlot (pokemon.c:6414) is a raw slot read with no IsSuppressed (battle_ai_main.c:616).
      const defSlots = [defender.mon.abilities.ability, ...defender.mon.abilities.innates].filter((x): x is string => !!x)
      for (const abilityToCheck of defSlots) {
        switch (abilityToCheck) {
          case 'ABILITY_GIFTED_MIND':
            if (resolvedType === 'DARK' || resolvedType === 'GHOST' || resolvedType === 'BUG') return { score: score - 20, unmodelled }
            break
          case 'ABILITY_RATTLED':
            if (move?.split !== 'STATUS' && (resolvedType === 'DARK' || resolvedType === 'GHOST' || resolvedType === 'BUG')) return { score: score - 10, unmodelled }
            break
          case 'ABILITY_FLOWER_VEIL':
            if (isBattlerOfType(defender, 'GRASS') && (isNonVolatileStatusMoveEffect(effect) || isStatLoweringMoveEffect(effect))) return { score: score - 10, unmodelled }
            break
          case 'ABILITY_MAGIC_BOUNCE':
            if (hasMoveFlag(move, 'magicCoatAffected')) return { score: score - 20, unmodelled }
            break
          case 'ABILITY_CONTRARY':
            if (isStatLoweringMoveEffect(effect)) return { score: score - 20, unmodelled }
            break
          case 'ABILITY_CLEAR_BODY':
          case 'ABILITY_FULL_METAL_BODY':
            if (isStatLoweringMoveEffect(effect)) return { score: score - 10, unmodelled }
            break
          case 'ABILITY_HYPER_CUTTER':
            if ((effect === 'EFFECT_ATTACK_DOWN' || effect === 'EFFECT_ATTACK_DOWN_2') && !['MOVE_PLAY_NICE', 'MOVE_NOBLE_ROAR', 'MOVE_TEARFUL_LOOK', 'MOVE_VENOM_DRENCH'].includes(moveId)) {
              return { score: score - 10, unmodelled }
            }
            break
          case 'ABILITY_KEEN_EYE':
            if (effect === 'EFFECT_ACCURACY_DOWN' || effect === 'EFFECT_ACCURACY_DOWN_2') return { score: score - 10, unmodelled }
            break
          case 'ABILITY_BIG_PECKS':
            if (effect === 'EFFECT_DEFENSE_DOWN' || effect === 'EFFECT_DEFENSE_DOWN_2') return { score: score - 10, unmodelled }
            break
          case 'ABILITY_CONTEMPT':
          case 'ABILITY_DEFIANT':
          case 'ABILITY_COMPETITIVE':
            if (isStatLoweringMoveEffect(effect) && !isTargetingPartner(battlerAtk, battlerDef)) return { score: score - 8, unmodelled }
            break
          case 'ABILITY_BLOOD_STAIN':
          case 'ABILITY_COMATOSE':
          case 'ABILITY_DREAMSCAPE':
            if (isNonVolatileStatusMoveEffect(effect)) return { score: score - 10, unmodelled }
            break
          case 'ABILITY_SHIELDS_DOWN':
            // :660 -- IsShieldsDownProtected(battlerAtk) && IsNonVolatileStatusMoveEffect(moveEffect).
            // IsShieldsDownProtected (battle_script_commands.c:6563-6576) requires BOTH a meteor-form
            // species and BATTLER_HAS_ABILITY(battlerAtk, SHIELDS_DOWN). The case is reached through
            // the DEFENDER's slot loop (:616-618), not the attacker's, so the ability half is checked
            // here as well, via the AI's attacker-side policy helper.
            if (
              SHIELDS_DOWN_PROTECTED_SPECIES.includes(attacker.mon.speciesId as (typeof SHIELDS_DOWN_PROTECTED_SPECIES)[number]) &&
              selfAbility(state, deps, attacker, 'ABILITY_SHIELDS_DOWN') &&
              isNonVolatileStatusMoveEffect(effect)
            ) {
              return { score: score - 10, unmodelled }
            }
            break
          case 'ABILITY_WONDER_SKIN':
            // Accuracy override to 50 for status moves -- has no effect on
            // score here (the C stores it in a local the rest of the
            // function never rereads for a score delta), so nothing to port.
            break
          case 'ABILITY_LEAF_GUARD':
            if (weatherHasEffect(state, deps.grounding) && hasFlag(state.field.weather, WEATHER_SUN_ANY) && !aiHoldEffectIs(defender, 'HOLD_EFFECT_UTILITY_UMBRELLA', deps) && isNonVolatileStatusMoveEffect(effect)) {
              return { score: score - 10, unmodelled }
            }
            break
        }
      }
      // :674-706 -- def-PARTNER ability checks, doubles only. `isDoubleBattle`
      // here is IsValidDoubleBattle(battlerAtk) (:497), so in singles the whole
      // block is skipped (and in a double it is skipped when both foes are dead
      // and the attacker's own partner is dead too). BATTLE_PARTNER(battlerDef)
      // is battlePartner(battlerDef).
      if (isValidDoubleBattle(state, battlerAtk)) {
        const defPartnerId = battlePartner(battlerDef)
        const defPartner = state.battlers[defPartnerId]
        if (defPartner) {
          // :676-681 -- Magic Bounce for the partner. BATTLER_HAS_ABILITY_AND_ALIVE
          // (include/battle_util.h:74) is `IsBattlerAlive(b) && BattlerHasAbility(b, a, TRUE)`.
          if (
            isBattlerAlive(state, defPartnerId) &&
            defAbility(state, deps, defPartner, 'ABILITY_MAGIC_BOUNCE', atkMoldBreaker) &&
            hasMoveFlag(move, 'magicCoatAffected') &&
            (move?.target === 'BOTH' || move?.target === 'FOES_AND_ALLY' || move?.target === 'OPPONENTS_FIELD')
          ) {
            return { score: score - 20, unmodelled }
          }

          // :683-686 -- Sweet Veil for the partner.
          if (
            isBattlerAlive(state, defPartnerId) &&
            defAbility(state, deps, defPartner, 'ABILITY_SWEET_VEIL', atkMoldBreaker) &&
            (effect === 'EFFECT_SLEEP' || effect === 'EFFECT_YAWN')
          ) {
            return { score: score - 10, unmodelled }
          }

          // :688-705 -- the partner's own slot list (GetBattlerAbilityInSlot is a
          // raw slot read, no suppression -- same as the defender loop above).
          const partnerSlots = [defPartner.mon.abilities.ability, ...defPartner.mon.abilities.innates].filter((x): x is string => !!x)
          for (const abilityToCheck of partnerSlots) {
            switch (abilityToCheck) {
              case 'ABILITY_LIGHTNING_ROD':
                if (resolvedType === 'ELECTRIC' && !isMoveRedirectionPrevented(state, deps, moveId, defPartnerId, atkMoldBreaker)) return { score: score - 20, unmodelled }
                break
              case 'ABILITY_RESERVOIR':
              case 'ABILITY_STORM_DRAIN':
                if (resolvedType === 'WATER' && !isMoveRedirectionPrevented(state, deps, moveId, defPartnerId, atkMoldBreaker)) return { score: score - 20, unmodelled }
                break
              case 'ABILITY_FLOWER_VEIL':
                // :700 -- the DEFENDER's type, not the partner's (as written).
                if (isBattlerOfType(defender, 'GRASS') && (isNonVolatileStatusMoveEffect(effect) || isStatLoweringMoveEffect(effect))) return { score: score - 10, unmodelled }
                break
            }
          }
        }
      }
    }

    // :710-725 -- Magic Guard.
    if (isMagicGuardProtected(state, defender, deps.dataContext)) {
      switch (effect) {
        case 'EFFECT_POISON':
        case 'EFFECT_WILL_O_WISP':
        case 'EFFECT_TOXIC':
        case 'EFFECT_LEECH_SEED':
          score -= 5
          break
        case 'EFFECT_CURSE':
          if (isBattlerOfType(attacker, 'GHOST')) score -= 5
          else if (isBattlerWeatherAffected(state, WEATHER_FOG_ANY, deps)) score -= 5
          break
      }
    }

    // :727-730 -- Anticipation. The defender's single-use counter starts at 0
    // (SetSingleUseAbilityCounter has not fired), so an incoming move that would
    // land at UQ_4_12(2.0) or better is scored -5: Anticipation will "dodge" it.
    // The C compares the RAW multiplier
    // (`CalcTypeEffectivenessMultiplier(...) >= UQ_4_12(2.0)`, :729), not the
    // collapsed AI_EFFECTIVENESS enum: aiGetEffectivenessEnum (aiScorers.ts:79)
    // maps every multiplier that is not exactly 0/0.25/0.5/1/2/4 to x1, so a
    // 3x/6x/8x hit would never be penalised by an enum `>= 5` test even though
    // the C penalises it. `effResult` above stays the enum (its other checks
    // need it); the raw UQ_4_12 value comes from AI_GetTypeEffectiveness.
    // CalcTypeEffectivenessMultiplier flattens SPLIT_STATUS to UQ_4_12(1.0)
    // (battle_util.c:7992), which can never reach 2.0, so status moves skip the
    // raw call outright.
    // GetTotalAccuracy is called with `attackerActsAfterDefender = false`: the
    // AI scores BEFORE any action, so "the target already moved" is unknowable,
    // and it only feeds Zoom Lens (accuracy.ts:788). Passing false also keeps
    // this scoring pass from drawing RNG (getWhoStrikesFirst breaks speed ties
    // with Random()), which a pure score must never do.
    if (defAbility(state, deps, defender, 'ABILITY_ANTICIPATION', atkMoldBreaker) &&
        getSingleUseAbilityCounter(state, battlerDef, 'ABILITY_ANTICIPATION', deps.dataContext) === 0 &&
        move?.split !== 'STATUS') {
      const anticipationEff = aiGetTypeEffectivenessRaw(state, moveId, battlerAtk, battlerDef, deps)
      unmodelled.push(...anticipationEff.unmodelled)
      if (anticipationEff.effectiveness >= SUPER_EFFECTIVE_MULTIPLIER) {
        const anticipationAcc = buildAccuracyInputs(state, battlerAtk, battlerDef, moveId, false, deps)
        unmodelled.push(...gapsToUnmodelled(anticipationAcc.gaps))
        const anticipationAccResult = getTotalAccuracy(anticipationAcc.inputs)
        unmodelled.push(...gapsToUnmodelled(anticipationAccResult.gaps))
        if (anticipationAccResult.accuracy <= 100) return { score: score - 5, unmodelled }
      }
    }

    // :733-735 -- Wonder Guard.
    if (defAbility(state, deps, defender, 'ABILITY_WONDER_GUARD', atkMoldBreaker)) {
      const effResult2 = aiGetMoveEffectiveness(state, moveId, battlerAtk, battlerDef, deps)
      unmodelled.push(...effResult2.unmodelled)
      if (effResult2.effectiveness > 5 && (move?.power ?? 0) > 0) return { score: score - 20, unmodelled } // > AI_EFFECTIVENESS_x2
    }

    // :738 -- Aroma Veil.
    if (defAbility(state, deps, defender, 'ABILITY_AROMA_VEIL', atkMoldBreaker) && isAromaVeilProtectedMove(moveId)) return { score: score - 20, unmodelled }
    // :741 -- Sweet Veil.
    if (defAbility(state, deps, defender, 'ABILITY_SWEET_VEIL', atkMoldBreaker) && (effect === 'EFFECT_SLEEP' || effect === 'EFFECT_YAWN')) return { score: score - 10, unmodelled }
    // :744 -- Magic Bounce.
    if (defAbility(state, deps, defender, 'ABILITY_MAGIC_BOUNCE', atkMoldBreaker) && hasMoveFlag(move, 'magicCoatAffected')) return { score: score - 20, unmodelled }
    // :746 -- Clear Amulet.
    if (getBattlerHoldEffect(defender, deps) === 'HOLD_EFFECT_CLEAR_AMULET' && isStatLoweringMoveEffect(effect)) return { score: score - 10, unmodelled }

    // :749-752 -- Prankster + Dark-type immunity to status-priority moves.
    if (selfAbility(state, deps, attacker, 'ABILITY_PRANKSTER') && isBattlerOfType(defender, 'DARK') && move?.split === 'STATUS' && move?.target !== 'OPPONENTS_FIELD' && move?.target !== 'USER') {
      return { score: score - 10, unmodelled }
    }

    // :755-765 -- terrain.
    if (hasFlag(state.field.statuses, STATUS_FIELD_ELECTRIC_TERRAIN) && (effect === 'EFFECT_SLEEP' || effect === 'EFFECT_YAWN')) return { score: score - 20, unmodelled }
    if (hasFlag(state.field.statuses, STATUS_FIELD_MISTY_TERRAIN) && (isNonVolatileStatusMoveEffect(effect) || effect === 'EFFECT_SWAGGER' || effect === 'EFFECT_FLATTER' || effect === 'EFFECT_TEETER_DANCE')) {
      return { score: score - 20, unmodelled } // IsConfusionMoveEffect transcribed inline
    }
    if (hasFlag(state.field.statuses, STATUS_FIELD_PSYCHIC_TERRAIN) && aiMovePriority(state, battlerAtk, battlerDef, moveId, deps) !== 0 && move?.target !== 'USER') return { score: score - 20, unmodelled }
  } // end !moveTargetsUser(move)

  // :770-794 -- any-target checks.
  if (attacker.volatiles.throatChopTimer && hasMoveFlag(move, 'sound')) return { score: 0, unmodelled }
  if (attacker.volatiles.healBlockTimer && (move?.effect === 'EFFECT_RESTORE_HP' || move?.effect === 'EFFECT_REST')) {
    unmodelled.push('AI_CheckBadMove: IsHealBlockPreventingMove is narrowed to EFFECT_RESTORE_HP/EFFECT_REST; other healing-adjacent effects it covers (Wish, Rest-family, Pain Split heal half, ...) are not enumerated')
    return { score: 0, unmodelled }
  }
  // A heal-blocked part-2 healing effect this narrowing doesn't name (EFFECT_
  // WISH, EFFECT_PAIN_SPLIT, ...) is NOT caught here -- it falls through and
  // is instead caught by the PART2_EFFECTS gap below, which returns the
  // UNMODIFIED `score`, not the C's real hard `0`. This is a genuine behavior
  // difference in that specific interaction (heal-blocked + part-2 healing
  // effect), not just a granularity-of-disclosure difference, though the move
  // is still gapped (never silently mis-scored with no signal at all).
  if (weatherHasEffect(state, deps.grounding)) {
    if (hasFlag(state.field.weather, WEATHER_PRIMAL_ANY)) {
      if (['MOVE_SUNNY_DAY', 'MOVE_RAIN_DANCE', 'MOVE_HAIL', 'MOVE_SANDSTORM', 'MOVE_EERIE_FOG'].includes(moveId)) return { score: score - 30, unmodelled }
    }
    if (move?.split !== 'STATUS') {
      if (hasFlag(state.field.weather, WEATHER_SUN_PRIMAL) && resolvedType === 'WATER') return { score: score - 30, unmodelled }
      if (hasFlag(state.field.weather, WEATHER_RAIN_PRIMAL) && resolvedType === 'FIRE') return { score: score - 30, unmodelled }
    }
  }

  // :797-2149 -- move effects.
  switch (effect) {
    case 'EFFECT_SLEEP': {
      const r = canSleep(state, defender, deps)
      unmodelled.push(...r.unmodelled)
      if (!r.canSleep) score -= 10
      break
    }
    case 'EFFECT_EXPLOSION': {
      const willSuicide = hasFlag(state.aiFlags, AI_FLAG_WILL_SUICIDE)
      if (!willSuicide) score -= 2
      const effResult3 = aiGetMoveEffectiveness(state, moveId, battlerAtk, battlerDef, deps)
      unmodelled.push(...effResult3.unmodelled)
      if (effResult3.effectiveness === 0) {
        score -= 10
      } else if (isAbilityOnField(state, deps, 'ABILITY_DAMP', battlerAtk) && !doesBattlerIgnoreAbilityChecks(state, battlerAtk, battlerDef, moveId, deps)) {
        score -= 10
      } else if (countUsablePartyMons(state, battlerAtk) === 0) {
        if (countUsablePartyMons(state, battlerDef) !== 0) score -= 10
        else score -= 1
      }
      break
    }
    case 'EFFECT_DREAM_EATER': {
      const asleep = hasFlag(defender.mon.status1, STATUS1_SLEEP)
      const comatose = ALWAYS_SLEEPING_ABILITIES.some((id) => selfAbility(state, deps, defender, id))
      if (!asleep || comatose) {
        score -= 8
      } else {
        const effResult4 = aiGetMoveEffectiveness(state, moveId, battlerAtk, battlerDef, deps)
        unmodelled.push(...effResult4.unmodelled)
        if (effResult4.effectiveness === 0) score -= 10
      }
      break
    }
    case 'EFFECT_ATTACK_UP':
    case 'EFFECT_ATTACK_UP_2':
      if (!battlerStatCanRise(state, attacker, 1 /* STAT_ATK */, deps) || !hasMoveWithSplit(attacker, 'PHYSICAL', deps)) score -= 10
      break
    case 'EFFECT_STUFF_CHEEKS': {
      const pocket = attacker.mon.itemId ? deps.dataContext.item(attacker.mon.itemId) : undefined
      unmodelled.push('AI_CheckBadMove: ItemId_GetPocket(item) != POCKET_BERRIES is approximated via a berry-name check, not a real pocket lookup')
      if (!attacker.mon.itemId || !attacker.mon.itemId.includes('BERRY')) return { score: 0, unmodelled }
      if (!battlerStatCanRise(state, attacker, 2 /* STAT_DEF */, deps)) score -= 10
      void pocket
      break
    }
    case 'EFFECT_DEFENSE_UP':
    case 'EFFECT_DEFENSE_UP_2':
    case 'EFFECT_DEFENSE_UP_3':
    case 'EFFECT_DEFENSE_CURL':
      if (!battlerStatCanRise(state, attacker, 2 /* STAT_DEF */, deps)) score -= 10
      break
    case 'EFFECT_SPECIAL_ATTACK_UP':
    case 'EFFECT_SPECIAL_ATTACK_UP_2':
    case 'EFFECT_SPECIAL_ATTACK_UP_3':
      if (!battlerStatCanRise(state, attacker, 4 /* STAT_SPATK */, deps) || !hasMoveWithSplit(attacker, 'SPECIAL', deps)) score -= 10
      break
    case 'EFFECT_SPECIAL_DEFENSE_UP':
    case 'EFFECT_SPECIAL_DEFENSE_UP_2':
      if (!battlerStatCanRise(state, attacker, 5 /* STAT_SPDEF */, deps)) score -= 10
      break
    case 'EFFECT_ACCURACY_UP':
    case 'EFFECT_ACCURACY_UP_2':
      if (!battlerStatCanRise(state, attacker, 6 /* STAT_ACC */, deps)) score -= 10
      break
    case 'EFFECT_EVASION_UP':
    case 'EFFECT_EVASION_UP_2':
    case 'EFFECT_MINIMIZE':
      if (!battlerStatCanRise(state, attacker, 7 /* STAT_EVASION */, deps)) score -= 10
      break
    case 'EFFECT_COSMIC_POWER':
      if (!battlerStatCanRise(state, attacker, 2, deps)) score -= 10
      else if (!battlerStatCanRise(state, attacker, 5, deps)) score -= 8
      break
    case 'EFFECT_BULK_UP':
      if (!battlerStatCanRise(state, attacker, 1, deps) || !hasMoveWithSplit(attacker, 'PHYSICAL', deps)) score -= 10
      else if (!battlerStatCanRise(state, attacker, 2, deps)) score -= 8
      break
    case 'EFFECT_CALM_MIND':
      if (!battlerStatCanRise(state, attacker, 4, deps)) score -= 10
      else if (!battlerStatCanRise(state, attacker, 5, deps)) score -= 8
      break
    case 'EFFECT_DRAGON_DANCE':
      if (!battlerStatCanRise(state, attacker, 1, deps) || !hasMoveWithSplit(attacker, 'PHYSICAL', deps)) score -= 10
      else if (!battlerStatCanRise(state, attacker, 3 /* STAT_SPEED */, deps)) score -= 8
      break
    case 'EFFECT_COIL':
      if (!battlerStatCanRise(state, attacker, 6, deps)) score -= 10
      else if (!battlerStatCanRise(state, attacker, 1, deps) || !hasMoveWithSplit(attacker, 'PHYSICAL', deps)) score -= 8
      else if (!battlerStatCanRise(state, attacker, 2, deps)) score -= 6
      break
    case 'EFFECT_ATTACK_ACCURACY_UP':
      if (!selfAbility(state, deps, attacker, 'ABILITY_CONTRARY')) {
        if (attacker.mon.statStages[1] >= MAX_STAT_STAGE && (attacker.mon.statStages[6] >= MAX_STAT_STAGE || !hasMoveWithSplit(attacker, 'PHYSICAL', deps))) score -= 10
      } else {
        score -= 10
      }
      break
    case 'EFFECT_CHARGE':
      if (hasFlag(attacker.statuses3, STATUS3_CHARGED_UP)) score -= 20
      else if (!hasMoveWithType(attacker, 'ELECTRIC', deps)) score -= 10
      else if (!battlerStatCanRise(state, attacker, 5, deps)) score -= 5
      break
    case 'EFFECT_QUIVER_DANCE':
    case 'EFFECT_GEOMANCY':
      if (attacker.mon.statStages[4] >= MAX_STAT_STAGE || !hasMoveWithSplit(attacker, 'SPECIAL', deps)) score -= 10
      else if (!battlerStatCanRise(state, attacker, 3, deps)) score -= 8
      else if (!battlerStatCanRise(state, attacker, 5, deps)) score -= 6
      break
    case 'EFFECT_SHIFT_GEAR':
      if (!battlerStatCanRise(state, attacker, 1, deps) || !hasMoveWithSplit(attacker, 'PHYSICAL', deps)) score -= 10
      else if (!battlerStatCanRise(state, attacker, 3, deps)) score -= 8
      break
    case 'EFFECT_SHELL_SMASH':
      if (!selfAbility(state, deps, attacker, 'ABILITY_CONTRARY')) {
        if (!battlerStatCanRise(state, attacker, 2, deps)) score -= 10
        else if (!battlerStatCanRise(state, attacker, 5, deps)) score -= 8
      } else {
        if (!battlerStatCanRise(state, attacker, 1, deps) || !hasMoveWithSplit(attacker, 'PHYSICAL', deps)) score -= 10
        else if (!battlerStatCanRise(state, attacker, 4, deps) || !hasMoveWithSplit(attacker, 'SPECIAL', deps)) score -= 8
        else if (!battlerStatCanRise(state, attacker, 3, deps)) score -= 6
      }
      break
    case 'EFFECT_GROWTH':
    case 'EFFECT_ATTACK_SPATK_UP':
      if (!battlerStatCanRise(state, attacker, 1, deps) || !hasMoveWithSplit(attacker, 'PHYSICAL', deps)) score -= 10
      else if (!battlerStatCanRise(state, attacker, 4, deps) || !hasMoveWithSplit(attacker, 'SPECIAL', deps)) score -= 8
      break
    case 'EFFECT_ROTOTILLER': {
      // battle_ai_main.c:947-960. `isDoubleBattle` is IsValidDoubleBattle(battlerAtk)
      // (:497). AI_IsBattlerGrounded (battle_ai_util.c:1044) is IsBattlerGrounded.
      const rotPartnerId = battlePartner(battlerAtk)
      const rotPartner = state.battlers[rotPartnerId]
      if (isValidDoubleBattle(state, battlerAtk)) {
        if (
          !(isBattlerOfType(attacker, 'GRASS') &&
            isBattlerGrounded(state, battlerAtk, deps.grounding) &&
            (battlerStatCanRise(state, attacker, 1 /* STAT_ATK */, deps) || battlerStatCanRise(state, attacker, 4 /* STAT_SPATK */, deps))) &&
          !(!!rotPartner &&
            isBattlerOfType(rotPartner, 'GRASS') &&
            isBattlerGrounded(state, rotPartnerId, deps.grounding) &&
            !defAbility(state, deps, rotPartner, 'ABILITY_CONTRARY', atkMoldBreaker) &&
            (battlerStatCanRise(state, rotPartner, 1 /* STAT_ATK */, deps) || battlerStatCanRise(state, rotPartner, 4 /* STAT_SPATK */, deps)))
        ) {
          score -= 10
        }
      } else if (
        !(isBattlerOfType(attacker, 'GRASS') &&
          isBattlerGrounded(state, battlerAtk, deps.grounding) &&
          (battlerStatCanRise(state, attacker, 1 /* STAT_ATK */, deps) || battlerStatCanRise(state, attacker, 4 /* STAT_SPATK */, deps)))
      ) {
        score -= 10
      }
      break
    }
    case 'EFFECT_GEAR_UP': {
      // battle_ai_main.c:961-982. `isDoubleBattle` is IsValidDoubleBattle(battlerAtk) (:497).
      const plusMinus = selfAbility(state, deps, attacker, 'ABILITY_PLUS') || selfAbility(state, deps, attacker, 'ABILITY_MINUS')
      if (plusMinus) {
        if (!battlerStatCanRise(state, attacker, 1, deps) || !hasMoveWithSplit(attacker, 'PHYSICAL', deps)) score -= 10
        else if (!battlerStatCanRise(state, attacker, 4, deps) || !hasMoveWithSplit(attacker, 'SPECIAL', deps)) score -= 8
        break
      }
      const gearDouble = isValidDoubleBattle(state, battlerAtk)
      if (!gearDouble) score -= 10 // :969-971 -- "no partner and our stats wont rise, so don't use"
      if (gearDouble) {
        // :973-981. The `||` on the partner's PLUS/MINUS reads is transcribed as
        // written (:974), and both hasMoveWithSplit calls read the ATTACKER's moves.
        const gearPartner = state.battlers[battlePartner(battlerAtk)]
        if (gearPartner) {
          if (!defAbility(state, deps, gearPartner, 'ABILITY_PLUS', atkMoldBreaker) || !defAbility(state, deps, gearPartner, 'ABILITY_MINUS', atkMoldBreaker)) {
            if (
              (!battlerStatCanRise(state, gearPartner, 1 /* STAT_ATK */, deps) || !hasMoveWithSplit(attacker, 'PHYSICAL', deps)) &&
              (!battlerStatCanRise(state, gearPartner, 4 /* STAT_SPATK */, deps) || !hasMoveWithSplit(attacker, 'SPECIAL', deps))
            ) {
              score -= 10
            }
          } else if (!selfAbility(state, deps, attacker, 'ABILITY_PLUS') && !selfAbility(state, deps, attacker, 'ABILITY_MINUS')) {
            score -= 10 // :979 -- "nor our or our partner's ability is plus/minus"
          }
        }
      }
      break
    }
    case 'EFFECT_ACUPRESSURE': {
      const blocked = doesSubstituteBlockMove(state, deps, attacker, defender, move, unmodelled) || areBattlersStatsMaxed(defender)
      if (blocked) score -= 10
      break
    }
    case 'EFFECT_MAGNETIC_FLUX': {
      // battle_ai_main.c:986-1005. Same shape as Gear Up; `isDoubleBattle` is
      // IsValidDoubleBattle(battlerAtk) (:497).
      const plusMinus2 = selfAbility(state, deps, attacker, 'ABILITY_PLUS') || selfAbility(state, deps, attacker, 'ABILITY_MINUS')
      const fluxDouble = isValidDoubleBattle(state, battlerAtk)
      if (plusMinus2) {
        if (!battlerStatCanRise(state, attacker, 2, deps)) score -= 10
        else if (!battlerStatCanRise(state, attacker, 5, deps)) score -= 8
      } else if (!fluxDouble) {
        score -= 10
      }
      if (fluxDouble) {
        // :996-1004 -- the same `||` quirk on the partner's PLUS/MINUS as Gear Up.
        const fluxPartner = state.battlers[battlePartner(battlerAtk)]
        if (fluxPartner) {
          if (!defAbility(state, deps, fluxPartner, 'ABILITY_PLUS', atkMoldBreaker) || !defAbility(state, deps, fluxPartner, 'ABILITY_MINUS', atkMoldBreaker)) {
            if (!battlerStatCanRise(state, fluxPartner, 2 /* STAT_DEF */, deps)) score -= 10
            else if (!battlerStatCanRise(state, fluxPartner, 5 /* STAT_SPDEF */, deps)) score -= 8
          } else if (!selfAbility(state, deps, attacker, 'ABILITY_PLUS') && !selfAbility(state, deps, attacker, 'ABILITY_MINUS')) {
            score -= 10
          }
        }
      }
      break
    }
    case 'EFFECT_ATTACK_DOWN':
    case 'EFFECT_ATTACK_DOWN_2':
      if (!shouldLowerStat(state, deps, defender, 1, atkMoldBreaker, unmodelled)) score -= 10
      break
    case 'EFFECT_DEFENSE_DOWN':
    case 'EFFECT_DEFENSE_DOWN_2':
      if (!shouldLowerStat(state, deps, defender, 2, atkMoldBreaker, unmodelled)) score -= 10
      break
    case 'EFFECT_SPEED_DOWN':
    case 'EFFECT_SPEED_DOWN_2':
      if (!shouldLowerStat(state, deps, defender, 3, atkMoldBreaker, unmodelled)) score -= 10
      else if (defAbility(state, deps, defender, 'ABILITY_SPEED_BOOST', atkMoldBreaker)) score -= 10
      break
    case 'EFFECT_SPECIAL_ATTACK_DOWN':
    case 'EFFECT_SPECIAL_ATTACK_DOWN_2':
      if (!shouldLowerStat(state, deps, defender, 4, atkMoldBreaker, unmodelled)) score -= 10
      break
    case 'EFFECT_SPECIAL_DEFENSE_DOWN':
    case 'EFFECT_SPECIAL_DEFENSE_DOWN_2':
      if (!shouldLowerStat(state, deps, defender, 5, atkMoldBreaker, unmodelled)) score -= 10
      break
    case 'EFFECT_ACCURACY_DOWN':
    case 'EFFECT_ACCURACY_DOWN_2':
      if (!shouldLowerStat(state, deps, defender, 6, atkMoldBreaker, unmodelled)) score -= 10
      break
    case 'EFFECT_EVASION_DOWN':
    case 'EFFECT_EVASION_DOWN_2':
      if (!shouldLowerStat(state, deps, defender, 7, atkMoldBreaker, unmodelled)) score -= 10
      break
    case 'EFFECT_TICKLE':
      if (!shouldLowerStat(state, deps, defender, 1, atkMoldBreaker, unmodelled)) score -= 10
      else if (!shouldLowerStat(state, deps, defender, 2, atkMoldBreaker, unmodelled)) score -= 8
      break
    case 'EFFECT_VENOM_DRENCH':
      if (!hasFlag(defender.mon.status1, STATUS1_POISON_ANY)) {
        score -= 10
      } else {
        if (!shouldLowerStat(state, deps, defender, 3, atkMoldBreaker, unmodelled)) score -= 10
        else if (!shouldLowerStat(state, deps, defender, 4, atkMoldBreaker, unmodelled)) score -= 8
        else if (!shouldLowerStat(state, deps, defender, 1, atkMoldBreaker, unmodelled)) score -= 6
      }
      break
    case 'EFFECT_NOBLE_ROAR':
      if (!shouldLowerStat(state, deps, defender, 4, atkMoldBreaker, unmodelled)) score -= 10
      else if (!shouldLowerStat(state, deps, defender, 1, atkMoldBreaker, unmodelled)) score -= 8
      break
    case 'EFFECT_CAPTIVATE': {
      const atkGender = attacker.mon.gender
      const defGender = defender.mon.gender
      if (atkGender === 'GENDERLESS' || defGender === 'GENDERLESS' || atkGender === defGender) score -= 10
      break
    }
    case 'EFFECT_HAZE': {
      if (partnerHasSameMoveEffectWithoutTarget(state, deps, moveId, partnerMove)) {
        score -= 10
      } else {
        score += hazePsychUpStatPenalty(state, attacker, defender)
      }
      break
    }
    case 'EFFECT_LEVEL_DAMAGE':
    case 'EFFECT_PSYWAVE':
    case 'EFFECT_SKULL_BASH':
    case 'EFFECT_SUPERPOWER':
    case 'EFFECT_LOW_KICK': {
      const effResult5 = aiGetMoveEffectiveness(state, moveId, battlerAtk, battlerDef, deps)
      unmodelled.push(...effResult5.unmodelled)
      if (defAbility(state, deps, defender, 'ABILITY_WONDER_GUARD', atkMoldBreaker) && effResult5.effectiveness > 5) score -= 10
      break
    }
    case 'EFFECT_FOCUS_PUNCH':
      if (!hasFlag(attacker.mon.status2, STATUS2_SUBSTITUTE)) score += 5
      else score -= 10
      break
    case 'EFFECT_COUNTER':
    case 'EFFECT_MIRROR_COAT': {
      // :1108-1114 (Counter) / :1115-1121 (Mirror Coat).
      const incapacitated = isBattlerIncapacitated(defender, deps) || hasFlag(defender.mon.status2, STATUS2_CONFUSION)
      if (incapacitated) score -= 1 // `score--`
      // `predictedMove == MOVE_NONE || GetBattleMoveSplit(predictedMove) ==
      // SPLIT_STATUS || (GetBattleMoveSplit(predictedMove) == SPLIT_SPECIAL &&
      // B_USE_COUNTER_MIRROR_COAT_RIGHT) || DoesSubstituteBlockMove(battlerAtk,
      // BATTLE_PARTNER(battlerDef), predictedMove, moveType)`.
      // B_USE_COUNTER_MIRROR_COAT_RIGHT is TRUE (battle_config.h:184), so
      // Counter punishes a predicted SPECIAL move and Mirror Coat a PHYSICAL one.
      // The substitute tested is the DEFENDER'S PARTNER's.
      if (predictedMove === null) {
        score -= 10
      } else {
        let splitBlocks: boolean
        if (predictedMove === MOVE_UNSET) {
          // Measured on the built ROMs (patched and unpatched, struct stride 24, 2026-12-04):
          // gBattleMoves[0xFFFF] reads effect 0, power 0, split 0xF0 -- neither STATUS nor the countered split.
          splitBlocks = false
        } else {
          const predictedSplit = deps.moveData(predictedMove)?.split ?? null
          splitBlocks = predictedSplit === 'STATUS'
            || (effect === 'EFFECT_COUNTER' ? predictedSplit === 'SPECIAL' : predictedSplit === 'PHYSICAL')
        }
        const defPartner = state.battlers[battlePartner(battlerDef)]
        const subBlocks = !splitBlocks
          && !!defPartner
          && doesSubstituteBlockMove(state, deps, attacker, defPartner, predictedMove === MOVE_UNSET ? undefined : deps.moveData(predictedMove), unmodelled)
        if (splitBlocks || subBlocks) score -= 10
      }
      break
    }
    case 'EFFECT_ROAR':
      if (countUsablePartyMons(state, battlerDef) === 0) score -= 10
      else if (hasFlag(defender.statuses4, STATUS4_COMMANDED)) score -= 10
      else if (SUCTION_CUPS_ABILITIES.some((id) => defAbility(state, deps, defender, id, atkMoldBreaker))) {
        score -= 10
      }
      break
    case 'EFFECT_TOXIC_THREAD':
    case 'EFFECT_POISON':
    case 'EFFECT_TOXIC': {
      if (effect === 'EFFECT_TOXIC_THREAD' && !shouldLowerStat(state, deps, defender, 3, atkMoldBreaker, unmodelled)) score -= 1
      const r = canBePoisoned(state, attacker, defender, deps)
      unmodelled.push(...r.unmodelled)
      if (!r.canPoison) score -= 10
      break
    }
    case 'EFFECT_LIGHT_SCREEN':
      if (hasFlag(state.sides[battlerAtk & 1].statuses, SIDE_STATUS_LIGHTSCREEN) || partnerHasSameMoveEffectWithoutTarget(state, deps, moveId, partnerMove)) score -= 10
      break
    case 'EFFECT_REFLECT':
      if (hasFlag(state.sides[battlerAtk & 1].statuses, SIDE_STATUS_REFLECT) || partnerHasSameMoveEffectWithoutTarget(state, deps, moveId, partnerMove)) score -= 10
      break
    case 'EFFECT_AURORA_VEIL':
      if (hasFlag(state.sides[battlerAtk & 1].statuses, SIDE_STATUS_AURORA_VEIL) || partnerHasSameMoveEffectWithoutTarget(state, deps, moveId, partnerMove) || !hasFlag(state.field.weather, WEATHER_HAIL_ANY)) {
        score -= 10
      }
      break
    case 'EFFECT_OHKO':
      score -= 10 // OHKO moves were removed from this game.
      break
    case 'EFFECT_MIST':
      if (hasFlag(state.sides[battlerAtk & 1].statuses, SIDE_STATUS_MIST) || partnerHasSameMoveEffectWithoutTarget(state, deps, moveId, partnerMove)) score -= 10
      break
    case 'EFFECT_FOCUS_ENERGY':
      if (attacker.volatiles.critBoost > 1) score -= 10
      break
    case 'EFFECT_DRAGON_CHEER': {
      const partner = state.battlers[battlePartner(battlerAtk)]
      if (attacker.volatiles.critBoost > 1 || (partner && partner.volatiles.critBoost > 1)) score -= 10
      break
    }
    case 'EFFECT_CONFUSE':
    case 'EFFECT_SWAGGER':
    case 'EFFECT_FLATTER': {
      // battle_ai_main.c:1166-1169: the second operand is
      // IsConfusionMoveEffect(gBattleMoves[AI_DATA->partnerMove].effect)
      // (battle_ai_util.c:1084-1094: EFFECT_SWAGGER / EFFECT_FLATTER /
      // EFFECT_TEETER_DANCE). A MOVE_NONE partner move has effect 0 in the C,
      // which is why the helper takes `null` and returns false for it.
      const partnerMoveIsConfusion = !!partnerMove && isConfusionMoveEffect(deps.moveData(partnerMove)?.effect ?? null)
      if (!canBeConfused(defender, unmodelled) || partnerMoveIsConfusion) score -= 20
      break
    }
    case 'EFFECT_PARALYZE': {
      const r = aiCanParalyze(state, attacker, defender, moveId, deps)
      unmodelled.push(...r.unmodelled)
      if (!r.canParalyze) score -= 20
      break
    }
    case 'EFFECT_SUBSTITUTE':
      if (hasFlag(attacker.mon.status2, STATUS2_SUBSTITUTE) || defAbility(state, deps, defender, 'ABILITY_INFILTRATOR', atkMoldBreaker) || defAbility(state, deps, defender, 'ABILITY_MARINE_APEX', atkMoldBreaker)) {
        score -= 10
      } else if (getHealthPercentage(state, battlerAtk) <= 25) {
        score -= 10
      } else if (defender.mon.moves.some((m) => m && deps.moveData(m)?.flags?.sound)) {
        // B_SOUND_SUBSTITUTE is GEN_7 (battle_config.h:73), so the >= GEN_6 guard is true
        score -= 8
      }
      break
    case 'EFFECT_LEECH_SEED':
      if (hasFlag(defender.statuses3, STATUS3_LEECHSEED) || isBattlerOfType(defender, 'GRASS') || doesPartnerHaveSameMoveEffect(state, deps, battlerAtk, battlerDef, moveId)) {
        score -= 20
      } else if (defAbility(state, deps, defender, 'ABILITY_LIQUID_OOZE', atkMoldBreaker)) {
        score -= 3
      }
      break
    case 'EFFECT_DISABLE':
    case 'EFFECT_ENCORE': {
      const timer = effect === 'EFFECT_DISABLE' ? defender.volatiles.disableTimer : defender.volatiles.encoreTimer
      const mentalHerbBlocks = aiHoldEffectIs(defender, 'HOLD_EFFECT_MENTAL_HERB', deps)
      // B_MENTAL_HERB is GEN_5 (battle_config.h:102), so the >= GEN_5 guard is true.
      // The C's two cases use different helpers: EFFECT_DISABLE tests
      // PartnerHasSameMoveEffectWithoutTarget (battle_ai_main.c:1191-1192),
      // EFFECT_ENCORE tests DoesPartnerHaveSameMoveEffect (:1204-1205).
      const partnerRepeats = effect === 'EFFECT_DISABLE'
        ? partnerHasSameMoveEffectWithoutTarget(state, deps, moveId, partnerMove)
        : doesPartnerHaveSameMoveEffect(state, deps, battlerAtk, battlerDef, moveId)
      if (timer === 0 && !mentalHerbBlocks && !partnerRepeats) {
        const goesFirst = getWhoStrikesFirst(state, battlerAtk, battlerDef, [null, null, null, null], true, deps.turnOrder, deps.statStageRatios) === 0
        if (goesFirst) {
          // :1195 / :1208 -- `gLastMoves[battlerDef] == MOVE_NONE || gLastMoves[battlerDef] == 0xFFFF`.
          if (defender.lastMove === null || defender.lastMove === MOVE_UNSET) score -= 10
        } else if (predictedMove === null) {
          // :1196 / :1209 -- `else if (predictedMove == MOVE_NONE)`.
          score -= 10
        }
      } else {
        score -= 10
      }
      break
    }
    case 'EFFECT_SNORE':
    case 'EFFECT_SLEEP_TALK': {
      const asleep = hasFlag(attacker.mon.status1, STATUS1_SLEEP)
      const comatose = ALWAYS_SLEEPING_ABILITIES.some((id) => selfAbility(state, deps, attacker, id))
      unmodelled.push("AI_CheckBadMove: IsWakeupTurn is not modelled (no move-history-by-turn tracking exists in this sim -- FindMoveUsedXTurnsAgo has no port); treated as false")
      const isWakeupTurn = false
      if (isWakeupTurn || !asleep || !comatose) score -= 10
      break
    }
    case 'EFFECT_MEAN_LOOK': {
      const trapResult = isBattlerTrapped(state, defender, true, deps)
      unmodelled.push(...trapResult.unmodelled)
      if (trapResult.trapped || doesPartnerHaveSameMoveEffect(state, deps, battlerAtk, battlerDef, moveId)) score -= 10
      break
    }
    case 'EFFECT_NIGHTMARE':
      if (hasFlag(defender.mon.status2, STATUS2_NIGHTMARE)) {
        score -= 10
      } else if (!hasFlag(defender.mon.status1, STATUS1_SLEEP) || ALWAYS_SLEEPING_ABILITIES.some((id) => selfAbility(state, deps, defender, id))) {
        score -= 8
      } else if (doesPartnerHaveSameMoveEffect(state, deps, battlerAtk, battlerDef, moveId)) {
        score -= 10
      }
      break
    case 'EFFECT_CURSE':
      if (isBattlerOfType(attacker, 'GHOST') || isBattlerWeatherAffected(state, WEATHER_FOG_ANY, deps)) {
        if (hasFlag(defender.mon.status2, STATUS2_CURSED) || doesPartnerHaveSameMoveEffect(state, deps, battlerAtk, battlerDef, moveId)) {
          score -= 10
        } else if (getHealthPercentage(state, battlerAtk) <= 50) {
          score -= 6
        }
      } else {
        if (!battlerStatCanRise(state, attacker, 1, deps) || !hasMoveWithSplit(attacker, 'PHYSICAL', deps)) score -= 10
        else if (!battlerStatCanRise(state, attacker, 2, deps)) score -= 8
      }
      break
    case 'EFFECT_SPIKES': {
      const layers = state.sides[battlerDef & 1].timers.spikesAmount
      if (layers >= 3) score -= 10
      else if (partnerMoveIsSameNoTarget(state, moveId, partnerMove) && layers === 2) score -= 10
      break
    }
    case 'EFFECT_STEALTH_ROCK':
      if (hasFlag(state.sides[battlerDef & 1].statuses, SIDE_STATUS_STEALTH_ROCK) || partnerMoveIsSameNoTarget(state, moveId, partnerMove)) score -= 10
      break
    case 'EFFECT_TOXIC_SPIKES': {
      const layers = state.sides[battlerDef & 1].timers.toxicSpikesAmount
      if (layers >= 2) score -= 10
      else if (partnerMoveIsSameNoTarget(state, moveId, partnerMove) && layers === 1) score -= 10
      break
    }
    case 'EFFECT_STICKY_WEB':
      // Quirk, reproduced not fixed: the C's own :1268-1272 tests the SAME
      // SIDE_STATUS_STICKY_WEB flag in both branches (unlike Spikes/Toxic
      // Spikes/Stealth Rock, whose second branch checks a DIFFERENT
      // condition) -- the `else if` can only ever be reached when the first
      // branch was already false, making it permanently dead.
      if (hasFlag(state.sides[battlerDef & 1].statuses, SIDE_STATUS_STICKY_WEB)) score -= 10
      else if (partnerMoveIsSameNoTarget(state, moveId, partnerMove) && hasFlag(state.sides[battlerDef & 1].statuses, SIDE_STATUS_STICKY_WEB)) score -= 10
      break
    case 'EFFECT_FORESIGHT':
      if (hasFlag(defender.statuses4, STATUS4_FORESIGHT)) score -= 10
      else if (defender.mon.statStages[7] /* STAT_EVASION */ <= 4 || !isBattlerOfType(defender, 'GHOST') || doesPartnerHaveSameMoveEffect(state, deps, battlerAtk, battlerDef, moveId)) score -= 9
      break
    case 'EFFECT_PERISH_SONG': {
      // battle_ai_main.c:1281-1298. `isDoubleBattle` is IsValidDoubleBattle(battlerAtk)
      // (:497). IsSoundproof (battle_util.c:8864-8866) is ON_ABILITY(battler, TRUE,
      // isSoundproof) -- every isSoundproof ability read with checkMoldBreaker TRUE.
      // The attacker and its own partner follow this file's attacker-side policy
      // (`selfAbility`, no Mold Breaker: the AI never writes gBattlerAttacker); the
      // foe and the foe's partner are defender-side reads (`defAbility`).
      const foe = foeOf(battlerAtk)
      const foePartner = battlePartner(foe)
      const atkSoundproof = (b: BattlerState) => SOUNDPROOF_ABILITIES.some((id) => selfAbility(state, deps, b, id))
      const defSoundproof = (b: BattlerState) => SOUNDPROOF_ABILITIES.some((id) => defAbility(state, deps, b, id, atkMoldBreaker))
      const attackerSongable = state.battlers[battlerAtk]
      const attackerPartnerSongable = state.battlers[battlePartner(battlerAtk)]
      const perishFoe = state.battlers[foe]
      const perishFoePartner = state.battlers[foePartner]
      if (isValidDoubleBattle(state, battlerAtk)) {
        // :1283-1292.
        if (
          countUsablePartyMons(state, battlerAtk) === 0 &&
          !!attackerSongable && !atkSoundproof(attackerSongable) &&
          !!attackerPartnerSongable && !atkSoundproof(attackerPartnerSongable) &&
          countUsablePartyMons(state, foe) >= 1
        ) {
          score -= 10 // Don't wipe your team if you're going to lose
        } else if (
          (!perishFoe || !isBattlerAlive(state, foe) || defSoundproof(perishFoe) || hasFlag(perishFoe.statuses3, STATUS3_PERISH_SONG)) &&
          (!perishFoePartner || !isBattlerAlive(state, foePartner) || defSoundproof(perishFoePartner) || hasFlag(perishFoePartner.statuses3, STATUS3_PERISH_SONG))
        ) {
          score -= 10 // Both enemies are perish songed
        } else if (doesPartnerHaveSameMoveEffect(state, deps, battlerAtk, battlerDef, moveId)) {
          score -= 10
        }
      } else {
        if (countUsablePartyMons(state, battlerAtk) === 0 && !SOUNDPROOF_ABILITIES.some((id) => selfAbility(state, deps, attacker, id)) && countUsablePartyMons(state, battlerDef) >= 1) {
          score -= 10
        }
        const foeBattler = state.battlers[foe]
        if ((foeBattler && hasFlag(foeBattler.statuses3, STATUS3_PERISH_SONG)) || SOUNDPROOF_ABILITIES.some((id) => defAbility(state, deps, defender, id, atkMoldBreaker))) score -= 10
      }
      break
    }
    // -------------------------------------------------------------------
    // Part 2 (cycle17), battle_ai_main.c:1299-2149.
    // -------------------------------------------------------------------
    case 'EFFECT_SANDSTORM':
      if (hasFlag(state.field.weather, WEATHER_SANDSTORM_ANY | WEATHER_PRIMAL_ANY) || partnerMoveEffectIsWeather(state, deps, partnerMove)) score -= 8
      break
    case 'EFFECT_SUNNY_DAY':
      if (hasFlag(state.field.weather, WEATHER_SUN_ANY | WEATHER_PRIMAL_ANY) || partnerMoveEffectIsWeather(state, deps, partnerMove)) score -= 8
      break
    case 'EFFECT_RAIN_DANCE':
      if (hasFlag(state.field.weather, WEATHER_RAIN_ANY | WEATHER_PRIMAL_ANY) || partnerMoveEffectIsWeather(state, deps, partnerMove)) score -= 8
      break
    case 'EFFECT_HAIL':
      if (hasFlag(state.field.weather, WEATHER_HAIL_ANY | WEATHER_PRIMAL_ANY) || partnerMoveEffectIsWeather(state, deps, partnerMove)) score -= 8
      break
    case 'EFFECT_ATTRACT':
      if (!canInfatuate(attacker, defender, unmodelled)) score -= 10
      break
    case 'EFFECT_SAFEGUARD':
      if (hasFlag(state.sides[battlerAtk & 1].statuses, SIDE_STATUS_SAFEGUARD) || partnerHasSameMoveEffectWithoutTarget(state, deps, moveId, partnerMove)) score -= 10
      break
    case 'EFFECT_PARTING_SHOT':
      if (countUsablePartyMons(state, battlerAtk) === 0) score -= 10
      break
    case 'EFFECT_BATON_PASS':
      if (countUsablePartyMons(state, battlerAtk) === 0) {
        score -= 10
      } else if (
        hasFlag(attacker.mon.status2, STATUS2_SUBSTITUTE) ||
        hasFlag(attacker.statuses3, STATUS3_ROOTED | STATUS3_AQUA_RING | STATUS3_MAGNET_RISE | STATUS3_POWER_TRICK) ||
        anyStatIsRaised(attacker)
      ) {
        // no score change -- matches the C's bare `break` here.
      } else {
        score -= 6
      }
      break
    case 'EFFECT_HIT_ESCAPE':
      break
    case 'EFFECT_RAPID_SPIN':
      if (hasFlag(attacker.mon.status2, STATUS2_WRAPPED) || hasFlag(attacker.statuses3, STATUS3_LEECHSEED)) {
        // check damage/accuracy -- break, no change.
      } else if (!hasFlag(state.sides[battlerAtk & 1].statuses, SIDE_STATUS_HAZARDS_ANY)) {
        score -= 6
      }
      break
    case 'EFFECT_BELLY_DRUM':
      if (selfAbility(state, deps, attacker, 'ABILITY_CONTRARY')) score -= 10
      else if (getHealthPercentage(state, battlerAtk) <= 60) score -= 10
      break
    case 'EFFECT_FUTURE_SIGHT':
      if (hasFlag(state.sides[battlerDef & 1].statuses, SIDE_STATUS_FUTUREATTACK) || hasFlag(state.sides[battlerAtk & 1].statuses, SIDE_STATUS_FUTUREATTACK)) {
        score -= 12
      } else {
        score += 5
      }
      break
    case 'EFFECT_SWITCH_ARGUMENT':
      score -= 10
      break
    case 'EFFECT_FAKE_OUT': {
      if (!attacker.volatiles.isFirstTurn) {
        score -= 30
      } else if (moveId === 'MOVE_FAKE_OUT') {
        // filter out First Impression, which shares this effect.
        if (aiHoldEffectIs(attacker, 'HOLD_EFFECT_CHOICE_BAND', deps) || selfAbility(state, deps, attacker, 'ABILITY_GORILLA_TACTICS')) {
          const faintCheck = canIndexMoveFaintTarget(state, battlerAtk, battlerDef, moveId, 0, deps)
          unmodelled.push(...faintCheck.unmodelled)
          if (countUsablePartyMons(state, battlerDef) > 0 || !faintCheck.faints) {
            if (countUsablePartyMons(state, battlerAtk) === 0) score -= 10
          }
        }
      }
      break
    }
    case 'EFFECT_STOCKPILE':
      if (attacker.volatiles.stockpileCounter >= 3) score -= 10
      break
    case 'EFFECT_SWALLOW':
      if (attacker.volatiles.stockpileCounter === 0) {
        score -= 10
      } else if (atMaxHp(attacker)) {
        score -= 10
      } else if (getHealthPercentage(state, battlerAtk) >= 80) {
        score -= 5 // do it if nothing better
      }
      break
    case 'EFFECT_TORMENT': {
      if (hasFlag(defender.mon.status2, STATUS2_TORMENT) || doesPartnerHaveSameMoveEffect(state, deps, battlerAtk, battlerDef, moveId)) {
        score -= 10
        break
      }
      if (aiHoldEffectIs(defender, 'HOLD_EFFECT_MENTAL_HERB', deps)) {
        // B_MENTAL_HERB is GEN_5 (battle_config.h:102), so the >= GEN_5 guard is true
        score -= 6
      }
      break
    }
    case 'EFFECT_WILL_O_WISP':
      // battle_ai_main.c:1395 -- `AI_CanBurn(battlerAtk, battlerDef, AI_DATA->partnerMove)`.
      if (!aiCanBurn(defender, unmodelled, partnerMove, deps) || isMagicGuardProtected(state, defender, deps.dataContext)) score -= 10
      break
    case 'EFFECT_MEMENTO':
      if (countUsablePartyMons(state, battlerAtk) === 0 || doesPartnerHaveSameMoveEffect(state, deps, battlerAtk, battlerDef, moveId)) {
        score -= 10
      } else if (!shouldLowerStat(state, deps, defender, 1 /* STAT_ATK */, atkMoldBreaker, unmodelled) || !shouldLowerStat(state, deps, defender, 4 /* STAT_SPATK */, atkMoldBreaker, unmodelled)) {
        score -= 10
      }
      break
    case 'EFFECT_FOLLOW_ME':
    case 'EFFECT_HELPING_HAND': {
      // battle_ai_main.c:1402-1410. `!isDoubleBattle` is the C's first OR
      // operand and is true in singles, so singles keeps scoring -10. Every
      // other operand reads the attacker's partner and is therefore
      // doubles-only:
      //   PartnerHasSameMoveEffectWithoutTarget (helper above),
      //   `AI_DATA->partnerMove != MOVE_NONE && IS_MOVE_STATUS(...)` ->
      //   `split === 'STATUS'` (moveData's own SPLIT_STATUS), and
      //   `monToSwitchIntoId[partner] != PARTY_SIZE` ("Partner is switching
      //   out") -- BattlerState.monToSwitchIntoId is that very field, set by
      //   aiShouldSwitch's AI_TrySwitchOrUseItem before move selection.
      const partner = battlePartner(battlerAtk)
      if (
        !isDoubleBattle(state) ||
        !isBattlerAlive(state, partner) ||
        partnerHasSameMoveEffectWithoutTarget(state, deps, moveId, partnerMove) ||
        (partnerMove !== null && deps.moveData(partnerMove)?.split === 'STATUS') ||
        (state.battlers[partner]?.monToSwitchIntoId ?? PARTY_SIZE) !== PARTY_SIZE // Partner is switching out.
      ) {
        score -= 10
      }
      break
    }
    case 'EFFECT_TRICK':
    case 'EFFECT_KNOCK_OFF':
      if (isStickyHold(state, deps, defender, atkMoldBreaker)) score -= 10
      break
    case 'EFFECT_POLTERGEIST':
      if (!defender.mon.itemId) score -= 20
      break
    case 'EFFECT_INGRAIN':
      if (hasFlag(attacker.statuses3, STATUS3_ROOTED)) score -= 10
      break
    case 'EFFECT_AQUA_RING':
      if (hasFlag(attacker.statuses3, STATUS3_AQUA_RING)) score -= 10
      break
    case 'EFFECT_RECYCLE':
      unmodelled.push('AI_CheckBadMove: GetUsedHeldItem has no consumed-item tracking anywhere in state.ts; treated as ITEM_NONE, so this condition is always true regardless of the attacker\'s current item')
      score -= 10
      break
    case 'EFFECT_IMPRISON':
      if (hasFlag(attacker.statuses3, STATUS3_IMPRISONED_OTHERS)) score -= 10
      break
    case 'EFFECT_REFRESH':
      if (!hasFlag(defender.mon.status1, STATUS1_POISON_ANY | STATUS1_BURN | STATUS1_PARALYSIS | STATUS1_FROSTBITE | STATUS1_BLEED)) score -= 10
      break
    case 'EFFECT_PSYCHO_SHIFT': {
      if (hasFlag(attacker.mon.status1, STATUS1_POISON_ANY)) {
        const r = canBePoisoned(state, attacker, defender, deps)
        unmodelled.push(...r.unmodelled)
        if (!r.canPoison) score -= 10
      } else if (hasFlag(attacker.mon.status1, STATUS1_BURN)) {
        // battle_ai_main.c:1436 -- `AI_CanBurn(battlerAtk, battlerDef, AI_DATA->partnerMove)`.
        if (!aiCanBurn(defender, unmodelled, partnerMove, deps)) score -= 10
      } else if (hasFlag(attacker.mon.status1, STATUS1_FROSTBITE)) {
        const r = aiCanGiveFrostbite(state, attacker, defender, moveId, deps)
        unmodelled.push(...r.unmodelled)
        if (!r.can) score -= 10
      } else if (hasFlag(attacker.mon.status1, STATUS1_PARALYSIS)) {
        const r = aiCanParalyze(state, attacker, defender, moveId, deps)
        unmodelled.push(...r.unmodelled)
        if (!r.canParalyze) score -= 10
      } else if (hasFlag(attacker.mon.status1, STATUS1_SLEEP)) {
        const r = canSleep(state, defender, deps)
        unmodelled.push(...r.unmodelled)
        if (!r.canSleep) score -= 10
      } else if (hasFlag(attacker.mon.status1, STATUS1_BLEED)) {
        const r = aiCanCauseBleed(state, attacker, defender, moveId, deps)
        unmodelled.push(...r.unmodelled)
        if (!r.can) score -= 10
      } else {
        score -= 10 // attacker has no status to transmit
      }
      break
    }
    case 'EFFECT_MUD_SPORT':
      if (hasFlag(state.field.statuses, STATUS_FIELD_MUDSPORT) || partnerHasSameMoveEffectWithoutTarget(state, deps, moveId, partnerMove)) score -= 10
      break
    case 'EFFECT_WATER_SPORT':
      if (hasFlag(state.field.statuses, STATUS_FIELD_WATERSPORT) || partnerHasSameMoveEffectWithoutTarget(state, deps, moveId, partnerMove)) score -= 10
      break
    case 'EFFECT_ABSORB':
      if (defAbility(state, deps, defender, 'ABILITY_LIQUID_OOZE', atkMoldBreaker)) score -= 6
      break
    case 'EFFECT_STRENGTH_SAP':
      if (defAbility(state, deps, defender, 'ABILITY_CONTRARY', atkMoldBreaker)) score -= 10
      else if (!shouldLowerStat(state, deps, defender, 1 /* STAT_ATK */, atkMoldBreaker, unmodelled)) score -= 10
      break
    case 'EFFECT_COPYCAT':
    case 'EFFECT_MIRROR_MOVE': {
      // :1469-1470 -- `return AI_CheckBadMove(battlerAtk, battlerDef, predictedMove, score);`.
      // A predicted Copycat/Mirror Move would recurse forever (as the C does); refuse instead.
      // A predicted EFFECT_ME_FIRST is NOT refused here: the inner ME_FIRST case (:1862-1873) returns
      // -10 when the target strikes first and refuses the self-recursion when the attacker strikes first,
      // so one level of recursion is safe and matches the C.
      const predictedEffect = predictedMove === null || predictedMove === MOVE_UNSET ? null : deps.moveData(predictedMove)?.effect ?? null
      if (predictedEffect === 'EFFECT_COPYCAT' || predictedEffect === 'EFFECT_MIRROR_MOVE') {
        unmodelled.push(`EFFECT_COPYCAT/EFFECT_MIRROR_MOVE (battle_ai_main.c:1470): predictedMove (${predictedMove}) is itself ${predictedEffect}; recursing into AI_CheckBadMove would never terminate (a real infinite loop in the C too)`)
        break
      }
      const r = aiCheckBadMove(state, battlerAtk, battlerDef, predictedMove ?? 'MOVE_NONE', score, deps)
      unmodelled.push(...r.unmodelled)
      return { score: r.score, unmodelled }
    }
    case 'EFFECT_FLOWER_SHIELD': {
      // battle_ai_main.c:1471-1473. `isDoubleBattle` is IsValidDoubleBattle(battlerAtk) (:497).
      const flowerPartner = state.battlers[battlePartner(battlerAtk)]
      if (!isBattlerOfType(attacker, 'GRASS') && !(isValidDoubleBattle(state, battlerAtk) && !!flowerPartner && isBattlerOfType(flowerPartner, 'GRASS'))) score -= 10
      break
    }
    case 'EFFECT_AROMATIC_MIST': {
      // battle_ai_main.c:1474-1476. A dead (or absent) partner reads as the C's `hp == 0`.
      const mistPartner = state.battlers[battlePartner(battlerAtk)]
      if (!isValidDoubleBattle(state, battlerAtk) || !mistPartner || mistPartner.mon.hp === 0 || !battlerStatCanRise(state, mistPartner, 5 /* STAT_SPDEF */, deps)) {
        score -= 10
      }
      break
    }
    case 'EFFECT_BIDE': {
      const defHasDamagingMove = defender.mon.moves.some((m) => m && (deps.moveData(m)?.power ?? 0) !== 0)
      if (!defHasDamagingMove || getHealthPercentage(state, battlerAtk) < 30 || hasFlag(defender.mon.status1, STATUS1_SLEEP | STATUS1_FREEZE)) score -= 10
      break
    }
    case 'EFFECT_HIT_SWITCH_TARGET': {
      if (doesPartnerHaveSameMoveEffect(state, deps, battlerAtk, battlerDef, moveId)) {
        score -= 10 // don't scare away pokemon twice
      } else {
        if (getHealthPercentage(state, battlerDef) < 10) {
          unmodelled.push("AI_CheckBadMove: GetBattlerSecondaryDamage(battlerDef) has no port; treated as 0 (falsy), so the \"target about to faint from secondary damage\" branch never fires even when the target is below 10% HP")
        }
        if (hasFlag(defender.statuses3, STATUS3_PERISH_SONG)) score -= 10
      }
      break
    }
    case 'EFFECT_CONVERSION': {
      // Check first move type.
      const firstMove = attacker.mon.moves[0]
      const firstMoveType = firstMove ? (deps.moveData(firstMove)?.type ?? null) : null
      if (firstMoveType && isBattlerOfType(attacker, firstMoveType)) score -= 10
      break
    }
    case 'EFFECT_REST':
    case 'EFFECT_RESTORE_HP':
    case 'EFFECT_SOFTBOILED':
    case 'EFFECT_ROOST': {
      // EFFECT_REST additionally checks AI_CanSleep first (the C's own
      // FALLTHROUGH into this shared healing-move body); the other three
      // skip straight to the shared body, matching the C's own case grouping.
      if (effect === 'EFFECT_REST') {
        const r = canSleep(state, attacker, deps)
        unmodelled.push(...r.unmodelled)
        if (!r.canSleep) score -= 10
      }
      if (atMaxHp(attacker)) score -= 10
      else if (getHealthPercentage(state, battlerAtk) >= 90) score -= 9 // no point healing, but do it if nothing better
      break
    }
    case 'EFFECT_MORNING_SUN':
    case 'EFFECT_SYNTHESIS':
    case 'EFFECT_MOONLIGHT':
      if (weatherHasEffect(state, deps.grounding) && hasFlag(state.field.weather, WEATHER_RAIN_ANY | WEATHER_SANDSTORM_ANY | WEATHER_HAIL_ANY)) {
        score -= 3
      } else if (atMaxHp(attacker)) {
        score -= 10
      } else if (getHealthPercentage(state, battlerAtk) >= 90) {
        score -= 9
      }
      break
    case 'EFFECT_PURIFY':
      if (!hasFlag(defender.mon.status1, STATUS1_ANY)) {
        score -= 10
      } else if (battlerDef === battlePartner(battlerAtk)) {
        // Always heal your ally.
      } else if (atMaxHp(attacker)) {
        score -= 10
      } else if (getHealthPercentage(state, battlerAtk) >= 90) {
        score -= 8
      }
      break
    case 'EFFECT_SUPER_FANG':
      if (getHealthPercentage(state, battlerDef) < 50) score -= 4
      break
    case 'EFFECT_RECOIL_IF_MISS': {
      unmodelled.push("AI_CheckBadMove: AI_GetMoveAccuracy(battlerAtk, battlerDef, move) is approximated by the move's own declared accuracy (dataContext.move's raw accuracy field, no stat-stage/weather/ability adjustment) -- reusing accuracy.ts's full pipeline was out of scope for this one case")
      const acc = deps.dataContext.move(moveId)?.accuracy ?? 100
      if (!isMagicGuardProtected(state, attacker, deps.dataContext) && acc < 75) score -= 6
      break
    }
    case 'EFFECT_TEETER_DANCE': {
      unmodelled.push("AI_CheckBadMove: EFFECT_TEETER_DANCE's partner-of-target half (:1537-1541) is NOT gated on IsDoubleBattle in the C; approximated as vacuously true (an absent partner slot never blocks) since this sim's battler slots 2/3 are always null in singles -- matching this move's real singles behavior of only the lone target mattering")
      const ignoresAbility = doesBattlerIgnoreAbilityChecks(state, battlerAtk, battlerDef, moveId, deps)
      const groundedInMistyTerrain = deps.turnOrder.isBattlerGrounded(battlerDef) && getCurrentTerrain(state, deps) === STATUS_FIELD_MISTY_TERRAIN
      const targetBlocked =
        hasFlag(defender.mon.status2, STATUS2_CONFUSION) ||
        (!ignoresAbility && defAbility(state, deps, defender, 'ABILITY_OWN_TEMPO', atkMoldBreaker)) ||
        (!ignoresAbility && defAbility(state, deps, defender, 'ABILITY_DISCIPLINE', atkMoldBreaker)) ||
        groundedInMistyTerrain ||
        doesSubstituteBlockMove(state, deps, attacker, defender, move, unmodelled)
      if (targetBlocked) score -= 10
      break
    }
    case 'EFFECT_TRANSFORM':
      if (hasFlag(attacker.mon.status2, STATUS2_TRANSFORMED) || hasFlag(defender.mon.status2, STATUS2_TRANSFORMED | STATUS2_SUBSTITUTE)) score -= 10
      break
    case 'EFFECT_TWO_TURNS_ATTACK': {
      const faintCheck = canTargetFaintAi(state, battlerDef, battlerAtk, deps)
      unmodelled.push(...faintCheck.unmodelled)
      if (!aiHoldEffectIs(attacker, 'HOLD_EFFECT_POWER_HERB', deps) && faintCheck.canFaint) score -= 6
      break
    }
    case 'EFFECT_RECHARGE': {
      const effResult = aiGetMoveEffectiveness(state, moveId, battlerAtk, battlerDef, deps)
      unmodelled.push(...effResult.unmodelled)
      if (defAbility(state, deps, defender, 'ABILITY_WONDER_GUARD', atkMoldBreaker) && effResult.effectiveness > 5) {
        score -= 10
      } else if (!selfAbility(state, deps, attacker, 'ABILITY_TRUANT')) {
        const faintCheck = canIndexMoveFaintTarget(state, battlerAtk, battlerDef, moveId, 0, deps)
        unmodelled.push(...faintCheck.unmodelled)
        if (!faintCheck.faints) score -= 2
      }
      break
    }
    case 'EFFECT_SPITE':
    case 'EFFECT_MIMIC': {
      // :1561-1569 -- `GetWhoStrikesFirst(...) == 0` -> `gLastMoves[battlerDef] ==
      // MOVE_NONE || == 0xFFFF`; else `predictedMove == MOVE_NONE` (same value).
      const attackerGoesFirst = getWhoStrikesFirst(state, battlerAtk, battlerDef, [null, null, null, null], true, deps.turnOrder, deps.statStageRatios) === 0
      if (attackerGoesFirst) {
        if (defender.lastMove === null || defender.lastMove === MOVE_UNSET) score -= 10
      } else if (predictedMove === null) {
        score -= 10
      }
      break
    }
    case 'EFFECT_METRONOME':
      break
    case 'EFFECT_ENDEAVOR':
    case 'EFFECT_PAIN_SPLIT':
      if (attacker.mon.hp > idiv(attacker.mon.hp + defender.mon.hp, 2)) score -= 10
      break
    case 'EFFECT_LOCK_ON':
      if (
        hasFlag(defender.statuses3, STATUS3_ALWAYS_HITS) ||
        selfAbility(state, deps, attacker, 'ABILITY_NO_GUARD') ||
        defAbility(state, deps, defender, 'ABILITY_NO_GUARD', atkMoldBreaker) ||
        doesPartnerHaveSameMoveEffect(state, deps, battlerAtk, battlerDef, moveId)
      ) {
        score -= 10
      }
      break
    case 'EFFECT_LASER_FOCUS':
      if (hasFlag(attacker.statuses3, STATUS3_LASER_FOCUS)) score -= 10
      else if (defAbility(state, deps, defender, 'ABILITY_SHELL_ARMOR', atkMoldBreaker) || defAbility(state, deps, defender, 'ABILITY_BATTLE_ARMOR', atkMoldBreaker)) score -= 8
      break
    case 'EFFECT_SKETCH':
      if (defender.lastMove === null) score -= 10
      break
    case 'EFFECT_DESTINY_BOND':
      if (hasFlag(defender.mon.status2, STATUS2_DESTINY_BOND)) score -= 10
      break
    case 'EFFECT_FALSE_SWIPE':
      // TODO in the C itself -- no scoring exists for this case there either.
      break
    case 'EFFECT_HEAL_BELL':
      unmodelled.push('AI_CheckBadMove: AnyPartyMemberStatused has no party-wide status scan anywhere in this sim (only active battlers are modelled, not the full reserve party); treated as false (no party member statused), so this always scores -10')
      score -= 10
      break
    case 'EFFECT_HIT_PREVENT_ESCAPE':
      break
    case 'EFFECT_ENDURE':
      unmodelled.push('AI_CheckBadMove: GetBattlerSecondaryDamage(battlerAtk) has no port; treated as 0 (falsy)')
      if (attacker.mon.hp === 1) score -= 10
      break
    case 'EFFECT_PROTECT': {
      let decreased = false
      if (moveId === 'MOVE_QUICK_GUARD' || moveId === 'MOVE_WIDE_GUARD' || moveId === 'MOVE_CRAFTY_SHIELD') {
        // battle_ai_main.c:1608-1620 -- only penalised outside a doubles battle;
        // in doubles these fall through to the incapacitated-defender check and
        // skip the protectUses block ("These moves have infinite usage", :1630).
        if (!isValidDoubleBattle(state, battlerAtk)) {
          score -= 10
          decreased = true
        }
      } else if (moveId === 'MOVE_MAT_BLOCK' && !attacker.volatiles.isFirstTurn) {
        score -= 10
        decreased = true
      }

      if (!decreased) {
        if (isBattlerIncapacitated(defender, deps)) {
          score -= 10
        } else if (moveId !== 'MOVE_QUICK_GUARD' && moveId !== 'MOVE_WIDE_GUARD' && moveId !== 'MOVE_CRAFTY_SHIELD') {
          unmodelled.push("AI_CheckBadMove: GetBattlerSecondaryDamage(battlerAtk) has no port; treated as 0, so the \"will faint after protecting\" branch (>= the attacker's own HP) never fires")
          if (attacker.volatiles.protectUses === 1 && state.rng.random16() % 100 < 50) {
            // battle_ai_main.c:1637-1645 -- the draw is only made when
            // protectUses == 1, then doubles is -10 and singles -6.
            score -= isValidDoubleBattle(state, battlerAtk) ? 10 : 6
          } else if (attacker.volatiles.protectUses >= 2) {
            score -= 10
          }
        }
      }
      break
    }
    case 'EFFECT_BURN_UP':
      if (!isBattlerOfType(attacker, resolvedType ?? 'NORMAL')) score -= 10
      break
    case 'EFFECT_DEFOG': {
      const defSide = state.sides[battlerDef & 1]
      const atkSide = state.sides[battlerAtk & 1]
      const defHasScreensOrHazards =
        hasFlag(defSide.statuses, SIDE_STATUS_REFLECT | SIDE_STATUS_LIGHTSCREEN | SIDE_STATUS_AURORA_VEIL | SIDE_STATUS_SAFEGUARD | SIDE_STATUS_MIST) ||
        defSide.timers.auroraVeilTimer !== 0 ||
        hasFlag(atkSide.statuses, SIDE_STATUS_HAZARDS_ANY)
      let handled = false
      if (defHasScreensOrHazards && partnerHasSameMoveEffectWithoutTarget(state, deps, moveId, partnerMove)) {
        score -= 10 // Only need one hazards removal.
        handled = true
      }
      if (!handled && hasFlag(defSide.statuses, SIDE_STATUS_HAZARDS_ANY)) {
        score -= 10 // Don't blow away opposing hazards.
        handled = true
      }
      // battle_ai_main.c:1676-1683 -- in doubles, -10 when the partner's chosen
      // move is a hazard move AND GetWhoStrikesFirst(PARTNER, battlerAtk, FALSE)
      // is truthy. That function returns non-zero when its SECOND argument is
      // faster (battle_main.c:4391-4396: 1 if battler1Speed < battler2Speed,
      // 0 if it is greater), so the C's truthy result is the sim's `=== 1`,
      // i.e. the Defog user strikes before its partner -- despite the C's own
      // inline comment saying the reverse. Ported as the code reads; the C
      // passes ignoreChosenMoves FALSE, matched here with `false` and no
      // staged actions (this caller is scoring a hypothetical move).
      if (!handled && isValidDoubleBattle(state, battlerAtk)) {
        const partnerEffect = partnerMove ? (deps.moveData(partnerMove)?.effect ?? null) : null
        if (isHazardMoveEffect(partnerEffect) && getWhoStrikesFirst(state, battlePartner(battlerAtk), battlerAtk, [null, null, null, null], false, deps.turnOrder, deps.statStageRatios) === 1) {
          score -= 10
          handled = true
        }
      }
      if (!handled) {
        if (defender.mon.statStages[7] /* STAT_EVASION */ === MIN_STAT_STAGE || (defAbility(state, deps, defender, 'ABILITY_CONTRARY', atkMoldBreaker) && !isTargetingPartner(battlerAtk, battlerDef))) {
          score -= 10
        }
      }
      break
    }
    case 'EFFECT_PSYCH_UP': {
      score += hazePsychUpStatPenalty(state, attacker, defender)
      break
    }
    case 'EFFECT_SPECTRAL_THIEF':
      break
    case 'EFFECT_SOLARBEAM': {
      const sunActive = weatherHasEffect(state, deps.grounding) && hasFlag(state.field.weather, WEATHER_SUN_ANY) && !aiHoldEffectIs(attacker, 'HOLD_EFFECT_UTILITY_UMBRELLA', deps)
      const hasChloroplast = CHLOROPLAST_ABILITIES.some((id) => selfAbility(state, deps, attacker, id))
      if (aiHoldEffectIs(attacker, 'HOLD_EFFECT_POWER_HERB', deps) || sunActive || hasChloroplast) {
        // no-op.
      } else {
        const faintCheck = canTargetFaintAi(state, battlerDef, battlerAtk, deps)
        unmodelled.push(...faintCheck.unmodelled)
        if (faintCheck.canFaint) score -= 4 // attacker can be knocked out
        score -= 10
      }
      break
    }
    case 'EFFECT_SEMI_INVULNERABLE':
      // :1714-1717 -- `predictedMove != MOVE_NONE && GetWhoStrikesFirst(...) == 1 &&
      // gBattleMoves[predictedMove].effect == EFFECT_SEMI_INVULNERABLE`.
      // The strikes-first call is second, so it draws RNG on a speed tie before
      // the effect read.
      if (predictedMove !== null && getWhoStrikesFirst(state, battlerAtk, battlerDef, [null, null, null, null], true, deps.turnOrder, deps.statStageRatios) === 1) {
        if (predictedMove === MOVE_UNSET) {
          // Measured on the built ROMs (struct stride 24, 2026-12-04): gBattleMoves[0xFFFF] reads
          // effect 0, so it is not EFFECT_SEMI_INVULNERABLE.
          // no-op: fall through without a penalty.
        } else if (deps.moveData(predictedMove)?.effect === 'EFFECT_SEMI_INVULNERABLE') {
          score -= 10 // Don't Fly/Dig/etc if opponent is going to Fly/Dig/etc after you.
        }
      }
      if (moveId === 'MOVE_FLY' || moveId === 'MOVE_BOUNCE') {
        unmodelled.push('AI_CheckBadMove: BattlerWillFaintFromWeather has no port (BattlerAffectedBySandstorm/Hail are not ported); treated as false')
      }
      break
    case 'EFFECT_HEALING_WISH': // healing wish, lunar dance
      if (countUsablePartyMons(state, battlerAtk) === 0 || doesPartnerHaveSameMoveEffect(state, deps, battlerAtk, battlerDef, moveId)) {
        score -= 10
      } else {
        unmodelled.push('AI_CheckBadMove: IsPartyFullyHealedExceptBattler has no party-wide scan anywhere in this sim (only active battlers are modelled); treated as false')
      }
      break
    case 'EFFECT_FINAL_GAMBIT':
      if (countUsablePartyMons(state, battlerAtk) === 0 || doesPartnerHaveSameMoveEffect(state, deps, battlerAtk, battlerDef, moveId)) score -= 10
      break
    case 'EFFECT_NATURE_POWER': {
      const naturePowerMove = getNaturePowerMove(state, deps, unmodelled)
      const r = aiCheckBadMove(state, battlerAtk, battlerDef, naturePowerMove, score, deps)
      return { score: r.score, unmodelled: [...unmodelled, ...r.unmodelled] }
    }
    case 'EFFECT_TAUNT':
      if (defender.volatiles.tauntTimer > 0 || doesPartnerHaveSameMoveEffect(state, deps, battlerAtk, battlerDef, moveId)) score -= 1
      if (defender.volatiles.tauntTimer !== 0) score -= 10
      break
    case 'EFFECT_BESTOW':
      if (aiHoldEffectIs(attacker, 'HOLD_EFFECT_NONE', deps) || !canBattlerGetOrLoseItemApprox(attacker, attacker.mon.itemId as string, deps)) score -= 10 // AI knows its own item
      break
    case 'EFFECT_ROLE_PLAY': {
      const atkAbility = battlerAbility(attacker)
      const defAbilityId = battlerAbility(defender)
      if (atkAbility === defAbilityId || defAbilityId === 'ABILITY_NONE' || isRolePlayBannedAbilityAtk(atkAbility) || isRolePlayBannedAbility(defAbilityId)) {
        score -= 10
      } else {
        unmodelled.push('AI_CheckBadMove: IsAbilityOfRating(ability, 5) has no port (sAiAbilityRatings has no JSON export anywhere in this data pipeline); treated as below the rating-5 threshold, so this -4 penalty never applies')
      }
      break
    }
    case 'EFFECT_WISH':
      unmodelled.push("AI_CheckBadMove: gWishFutureKnock.wishCounter has no state anywhere in this sim (FieldState's own doc: Wish/Future Sight not modelled yet); treated as 0 (no Wish pending)")
      break
    case 'EFFECT_ASSIST':
      if (countUsablePartyMons(state, battlerAtk) === 0) score -= 10 // no teammates to assist from
      break
    case 'EFFECT_MAGIC_COAT': {
      const hasMagicCoatAffectedMove = defender.mon.moves.some((m) => m && hasMoveFlag(deps.moveData(m), 'magicCoatAffected'))
      if (!hasMagicCoatAffectedMove) score -= 10
      break
    }
    case 'EFFECT_BELCH':
      unmodelled.push('AI_CheckBadMove: GetUsedHeldItem has no consumed-item tracking; treated as ITEM_NONE, whose pocket is never POCKET_BERRIES, so this always scores -10')
      score -= 10 // attacker has not consumed a berry
      break
    case 'EFFECT_YAWN': {
      if (hasFlag(defender.statuses3, STATUS3_YAWN)) {
        score -= 10
      } else {
        const r = canSleep(state, defender, deps)
        unmodelled.push(...r.unmodelled)
        if (!r.canSleep) score -= 10
      }
      break
    }
    case 'EFFECT_SKILL_SWAP': {
      const atkAbility = battlerAbility(attacker)
      const defAbilityId = battlerAbility(defender)
      if (atkAbility === defAbilityId || defAbilityId === 'ABILITY_NONE' || isRolePlayBannedAbility(defAbilityId)) score -= 10
      break
    }
    case 'EFFECT_WORRY_SEED':
      if (defAbility(state, deps, defender, 'ABILITY_INSOMNIA', atkMoldBreaker) || isWorrySeedBannedAbility(battlerAbility(defender))) score -= 10
      break
    case 'EFFECT_GASTRO_ACID':
      if (hasFlag(defender.statuses3, STATUS3_GASTRO_ACID) || doesBattlerHaveAbilityShield(defender, deps)) score -= 10
      break
    case 'EFFECT_ENTRAINMENT': {
      const atkAbility = battlerAbility(attacker)
      if (atkAbility === 'ABILITY_NONE' || isEntrainmentBannedAbilityAttacker(atkAbility) || isEntrainmentTargetOrSimpleBeamBannedAbility(battlerAbility(defender))) {
        score -= 10
      }
      break
    }
    case 'EFFECT_CORE_ENFORCER':
      break
    case 'EFFECT_SIMPLE_BEAM':
      if (battlerAbility(attacker) === 'ABILITY_SIMPLE' || isEntrainmentTargetOrSimpleBeamBannedAbility(battlerAbility(defender))) score -= 10
      break
    case 'EFFECT_SNATCH': {
      const hasSnatchAffectedMove = defender.mon.moves.some((m) => m && hasMoveFlag(deps.moveData(m), 'snatchAffected'))
      if (!hasSnatchAffectedMove || partnerHasSameMoveEffectWithoutTarget(state, deps, moveId, partnerMove)) score -= 10
      break
    }
    case 'EFFECT_POWER_TRICK': {
      if (isTargetingPartner(battlerAtk, battlerDef)) {
        score -= 10
      } else {
        // :1798 reads gBattleMons[].defense/.attack -- the raw battle stats
        // (GetMonData(MON_DATA_ATK), battle_script_commands.c:6627), stage-blind.
        if (attacker.mon.rawStats.def >= attacker.mon.rawStats.atk && !hasMoveWithSplit(attacker, 'PHYSICAL', deps)) score -= 10
      }
      break
    }
    case 'EFFECT_POWER_SWAP': // don't use if attacker's stat stages are higher than the target's
      if (isTargetingPartner(battlerAtk, battlerDef)) {
        score -= 10
      } else if (attacker.mon.statStages[1] >= defender.mon.statStages[1] && attacker.mon.statStages[4] >= defender.mon.statStages[4]) {
        score -= 10
      }
      break
    case 'EFFECT_GUARD_SWAP':
      if (isTargetingPartner(battlerAtk, battlerDef)) {
        score -= 10
      } else if (attacker.mon.statStages[2] >= defender.mon.statStages[2] && attacker.mon.statStages[5] >= defender.mon.statStages[5]) {
        score -= 10
      }
      break
    case 'EFFECT_SPEED_SWAP': {
      if (isTargetingPartner(battlerAtk, battlerDef)) {
        score -= 10
      } else {
        const atkSpeed = getBattlerTotalSpeedStat(state, battlerAtk, TOTAL_SPEED_FULL, null, deps.turnOrder, deps.statStageRatios)
        const defSpeed = getBattlerTotalSpeedStat(state, battlerDef, TOTAL_SPEED_FULL, null, deps.turnOrder, deps.statStageRatios)
        if (isTrickRoomActive(state, deps) && atkSpeed <= defSpeed) score -= 10
        else if (atkSpeed >= defSpeed) score -= 10
      }
      break
    }
    case 'EFFECT_HEART_SWAP': {
      if (isTargetingPartner(battlerAtk, battlerDef)) {
        score -= 10
      } else {
        const atkPos = countPositiveStatStages(attacker)
        const atkNeg = countNegativeStatStages(attacker)
        const defPos = countPositiveStatStages(defender)
        const defNeg = countNegativeStatStages(defender)
        if (atkPos >= defPos && atkNeg <= defNeg) score -= 10
      }
      break
    }
    case 'EFFECT_POWER_SPLIT': {
      if (isTargetingPartner(battlerAtk, battlerDef)) {
        score -= 10
      } else {
        // :1842-1845 copies the raw, stage-blind battle stats into u8 locals, so
        // a stat above 255 wraps before the sums are compared. Reproduced.
        const atkAtk = u8(attacker.mon.rawStats.atk)
        const defAtk = u8(defender.mon.rawStats.atk)
        const atkSpa = u8(attacker.mon.rawStats.spatk)
        const defSpa = u8(defender.mon.rawStats.spatk)
        if (atkAtk + atkSpa >= defAtk + defSpa) score -= 10 // combined attacker stats are >= combined target stats
      }
      break
    }
    case 'EFFECT_GUARD_SPLIT': {
      if (isTargetingPartner(battlerAtk, battlerDef)) {
        score -= 10
      } else {
        // :1856-1859 -- same u8 truncation of raw stats as Power Split.
        const atkDef = u8(attacker.mon.rawStats.def)
        const defDef = u8(defender.mon.rawStats.def)
        const atkSpd = u8(attacker.mon.rawStats.spdef)
        const defSpd = u8(defender.mon.rawStats.spdef)
        if (atkDef + atkSpd >= defDef + defSpd) score -= 10
      }
      break
    }
    case 'EFFECT_ME_FIRST': {
      // :1865-1874 -- predictedMove != MOVE_NONE: strikes-first 1 -> -10, else
      // recurse into AI_CheckBadMove on the predicted move. NONE -> -10.
      if (predictedMove !== null) {
        if (getWhoStrikesFirst(state, battlerAtk, battlerDef, [null, null, null, null], true, deps.turnOrder, deps.statStageRatios) === 1) {
          score -= 10 // Target is predicted to go first, Me First will fail.
        } else {
          const predictedEffect = predictedMove === MOVE_UNSET ? null : deps.moveData(predictedMove)?.effect ?? null
          if (predictedEffect === 'EFFECT_COPYCAT' || predictedEffect === 'EFFECT_MIRROR_MOVE' || predictedEffect === 'EFFECT_ME_FIRST') {
            unmodelled.push(`EFFECT_ME_FIRST (battle_ai_main.c:1870): predictedMove (${predictedMove}) is itself ${predictedEffect}; recursing into AI_CheckBadMove would never terminate (a real infinite loop in the C too)`)
            break
          }
          const r = aiCheckBadMove(state, battlerAtk, battlerDef, predictedMove, score, deps)
          unmodelled.push(...r.unmodelled)
          return { score: r.score, unmodelled }
        }
      } else {
        score -= 10 // Target is predicted to switch most likely.
      }
      break
    }
    case 'EFFECT_NATURAL_GIFT':
      unmodelled.push("AI_CheckBadMove: ItemId_GetPocket is approximated via a berry-name substring check (same as part 1's EFFECT_STUFF_CHEEKS), not a real pocket lookup")
      if (selfAbility(state, deps, attacker, 'ABILITY_KLUTZ') || !looksLikeBerry(attacker.mon.itemId)) score -= 10
      break
    case 'EFFECT_GRASSY_TERRAIN':
      if (partnerMoveEffectIsTerrain(state, deps, partnerMove) || getCurrentTerrain(state, deps) === STATUS_FIELD_GRASSY_TERRAIN) score -= 20
      if (!terrainHasEffect(state, deps)) score -= 20
      break
    case 'EFFECT_ELECTRIC_TERRAIN':
      if (partnerMoveEffectIsTerrain(state, deps, partnerMove) || getCurrentTerrain(state, deps) === STATUS_FIELD_ELECTRIC_TERRAIN) score -= 20
      if (!terrainHasEffect(state, deps)) score -= 20
      break
    case 'EFFECT_PSYCHIC_TERRAIN':
      if (partnerMoveEffectIsTerrain(state, deps, partnerMove) || getCurrentTerrain(state, deps) === STATUS_FIELD_PSYCHIC_TERRAIN) score -= 20
      if (!terrainHasEffect(state, deps)) score -= 20
      break
    case 'EFFECT_MISTY_TERRAIN':
      if (partnerMoveEffectIsTerrain(state, deps, partnerMove) || getCurrentTerrain(state, deps) === STATUS_FIELD_MISTY_TERRAIN) score -= 20
      if (!terrainHasEffect(state, deps)) score -= 20
      break
    case 'EFFECT_TOXIC_TERRAIN':
      if (partnerMoveEffectIsTerrain(state, deps, partnerMove) || getCurrentTerrain(state, deps) === STATUS_FIELD_TOXIC_TERRAIN) score -= 20
      if (!terrainHasEffect(state, deps)) score -= 20
      break
    case 'EFFECT_PLEDGE': {
      // battle_ai_main.c:1901-1910. The whole body is gated on the local
      // isDoubleBattle (IsValidDoubleBattle, :497) and a living partner; the
      // combos are only "different pledge moves", and a sleeping/frozen
      // partner will cause the combo to fail.
      const pledgePartner = state.battlers[battlePartner(battlerAtk)]
      if (isValidDoubleBattle(state, battlerAtk) && pledgePartner && pledgePartner.mon.hp > 0) {
        if (partnerMove !== null && deps.moveData(partnerMove)?.effect === 'EFFECT_PLEDGE' && moveId !== partnerMove) {
          if (hasFlag(pledgePartner.mon.status1, STATUS1_SLEEP | STATUS1_FREEZE)) score -= 10
        }
      }
      break
    }
    case 'EFFECT_TRICK_ROOM':
      if (isAbilityOnField(state, deps, 'ABILITY_CLUELESS', battlerAtk)) {
        score -= 10
      } else if (partnerMoveIs(state, partnerMove, 'MOVE_TRICK_ROOM')) {
        score -= 10
      } else if (isTrickRoomActive(state, deps)) {
        if (getBattlerSideSpeedAverage(state, battlerAtk, deps) < getBattlerSideSpeedAverage(state, battlerDef, deps)) score -= 10 // keep Trick Room up
      } else {
        if (getBattlerSideSpeedAverage(state, battlerAtk, deps) >= getBattlerSideSpeedAverage(state, battlerDef, deps)) score -= 10 // keep Trick Room down
      }
      break
    case 'EFFECT_MAGIC_ROOM':
      if (isAbilityOnField(state, deps, 'ABILITY_CLUELESS', battlerAtk)) score -= 10
      else if (isMagicRoomActive(state, deps) || partnerMoveIsSameNoTarget(state, moveId, partnerMove)) score -= 10
      break
    case 'EFFECT_WONDER_ROOM':
      if (isAbilityOnField(state, deps, 'ABILITY_CLUELESS', battlerAtk)) score -= 10
      else if (hasFlag(state.field.statuses, STATUS_FIELD_WONDER_ROOM) || partnerMoveIsSameNoTarget(state, moveId, partnerMove)) score -= 10
      break
    case 'EFFECT_GRAVITY': {
      if ((isGravityActive(state, deps) && !isBattlerOfType(attacker, 'FLYING') && !aiHoldEffectIs(attacker, 'HOLD_EFFECT_AIR_BALLOON', deps)) || partnerMoveIsSameNoTarget(state, moveId, partnerMove)) {
        score -= 10 // should revert Gravity in the air-balloon case
      }
      break
    }
    case 'EFFECT_ION_DELUGE':
      if (hasFlag(state.field.statuses, STATUS_FIELD_ION_DELUGE) || partnerMoveIsSameNoTarget(state, moveId, partnerMove)) score -= 10
      break
    case 'EFFECT_FLING':
      if (!canFling(state, attacker, deps)) score -= 10 // no item to fling
      break
    case 'EFFECT_EMBARGO':
      if (defAbility(state, deps, defender, 'ABILITY_KLUTZ', atkMoldBreaker) || defender.volatiles.embargoTimer !== 0 || partnerMoveIsSameAsAttacker(state, battlerAtk, battlerDef, moveId)) score -= 10
      break
    case 'EFFECT_POWDER':
      if (!hasMoveWithType(defender, 'FIRE', deps) || partnerMoveIsSameAsAttacker(state, battlerAtk, battlerDef, moveId)) score -= 10
      break
    case 'EFFECT_TELEKINESIS': {
      if (
        hasFlag(defender.statuses3, STATUS3_TELEKINESIS | STATUS3_ROOTED | STATUS3_SMACKED_DOWN) ||
        isGravityActive(state, deps) ||
        aiHoldEffectIs(defender, 'HOLD_EFFECT_IRON_BALL', deps) ||
        isTelekinesisBannedSpecies(defender.mon.speciesId) ||
        partnerMoveIsSameAsAttacker(state, battlerAtk, battlerDef, moveId)
      ) {
        score -= 10
      }
      break
    }
    case 'EFFECT_THROAT_CHOP':
      break
    case 'EFFECT_HEAL_BLOCK':
      if (defender.volatiles.healBlockTimer !== 0 || partnerMoveIsSameAsAttacker(state, battlerAtk, battlerDef, moveId)) score -= 10
      break
    case 'EFFECT_SOAK':
      // The C's own IS_BATTLER_OF_TYPE-style all-three-types comparison means
      // a target whose type3 is TYPE_MYSTERY (no third type) matches the
      // "type3 == TYPE_MYSTERY" leg of this check the same way a genuine
      // Water/Water/(none) target would -- reproduced as-is via `.types.includes`.
      if (
        partnerMoveIsSameAsAttacker(state, battlerAtk, battlerDef, moveId) ||
        (defender.mon.types[0] === 'WATER' && defender.mon.types[1] === 'WATER' && defender.mon.types[2] === 'MYSTERY')
      ) {
        score -= 10 // target is already water-only
      }
      break
    case 'EFFECT_THIRD_TYPE':
      if (moveId === 'MOVE_TRICK_OR_TREAT') {
        if (isBattlerOfType(defender, 'GHOST') || partnerMoveIsSameAsAttacker(state, battlerAtk, battlerDef, moveId)) score -= 10
      } else if (moveId === 'MOVE_FORESTS_CURSE') {
        if (isBattlerOfType(defender, 'GRASS') || partnerMoveIsSameAsAttacker(state, battlerAtk, battlerDef, moveId)) score -= 10
      }
      break
    case 'EFFECT_HIT_ENEMY_HEAL_ALLY': // pollen puff
      // isTargetingPartner is always false in singles -- FALLTHROUGH into the
      // shared EFFECT_HEAL_PULSE body below, exactly as the C's own
      // FALLTHROUGH does when the (unreachable-here) partner branch is skipped.
      // eslint-disable-next-line no-fallthrough
    case 'EFFECT_HEAL_PULSE': // and Floral Healing
      // !IsTargetingPartner is always true in singles -- always "don't heal enemies".
      score -= 10
      break
    case 'EFFECT_ELECTRIFY':
      if (
        getWhoStrikesFirst(state, battlerAtk, battlerDef, [null, null, null, null], true, deps.turnOrder, deps.statStageRatios) === 0 ||
        partnerMoveIsSameAsAttacker(state, battlerAtk, battlerDef, moveId)
      ) {
        score -= 10
      }
      break
    case 'EFFECT_TOPSY_TURVY': {
      if (!isTargetingPartner(battlerAtk, battlerDef)) {
        const defPos = countPositiveStatStages(defender)
        const defNeg = countNegativeStatStages(defender)
        if (defPos === 0 || partnerMoveIsSameAsAttacker(state, battlerAtk, battlerDef, moveId)) {
          score -= 10 // no good stat changes to make bad
        } else if (defNeg < defPos) {
          score -= 5 // more stages would be made positive than negative
        }
      }
      break
    }
    case 'EFFECT_FAIRY_LOCK':
      if (hasFlag(state.field.statuses, STATUS_FIELD_FAIRY_LOCK) || partnerMoveIsSameNoTarget(state, moveId, partnerMove)) score -= 10
      break
    case 'EFFECT_DO_NOTHING':
      score -= 10
      break
    case 'EFFECT_INSTRUCT': {
      const opponentGoesFirst = getWhoStrikesFirst(state, battlerAtk, battlerDef, [null, null, null, null], true, deps.turnOrder, deps.statStageRatios) === 1
      // :2038-2041 -- both branches read defender.lastMove; keep the call ahead (RNG on a tie).
      const instructedMove: string | null = opponentGoesFirst ? predictedMove : defender.lastMove

      if (
        instructedMove === null ||
        isInstructBannedMove(instructedMove) ||
        moveRequiresRecharging(instructedMove) ||
        moveCallsOtherMove(instructedMove) ||
        partnerMoveIsSameAsAttacker(state, battlerAtk, battlerDef, moveId)
      ) {
        unmodelled.push('AI_CheckBadMove: gLockedMoves[battlerDef] and STATUS2_MULTIPLETURNS are not checked here (no port for either); this is a widening-safe omission since both would only ADD more -10 triggers to an already-true OR chain')
        score -= 10
      } else if (isValidDoubleBattle(state, battlerAtk)) {
        if (!isTargetingPartner(battlerAtk, battlerDef)) score -= 10 // :2051-2052
      } else {
        const instructedMoveData = deps.moveData(instructedMove)
        const wideTarget = instructedMoveData?.target && ['SELECTED', 'DEPENDS', 'RANDOM', 'BOTH', 'FOES_AND_ALLY', 'OPPONENTS_FIELD'].includes(instructedMoveData.target)
        if (wideTarget && instructedMove !== 'MOVE_MIND_BLOWN' && instructedMove !== 'MOVE_STEEL_BEAM') {
          score -= 10 // don't force the enemy to attack you again unless it can kill itself
        } else if (instructedMove !== 'MOVE_MIND_BLOWN') {
          score -= 5 // do something better
        }
      }
      break
    }
    case 'EFFECT_QUASH': // :2062-2065
      if (!isValidDoubleBattle(state, battlerAtk) || getWhoStrikesFirst(state, battlerAtk, battlerDef, [null, null, null, null], true, deps.turnOrder, deps.statStageRatios) === 1 || partnerMoveIsSameAsAttacker(state, battlerAtk, battlerDef, moveId)) score -= 10
      break
    case 'EFFECT_AFTER_YOU': // :2067-2070
      if (!isTargetingPartner(battlerAtk, battlerDef) || !isValidDoubleBattle(state, battlerAtk) || getWhoStrikesFirst(state, battlerAtk, battlerDef, [null, null, null, null], true, deps.turnOrder, deps.statStageRatios) === 1 || partnerMoveIsSameAsAttacker(state, battlerAtk, battlerDef, moveId)) score -= 10
      break
    case 'EFFECT_SUCKER_PUNCH':
      // :2072-2079 -- only when predictedMove != MOVE_NONE.
      if (predictedMove !== null) {
        // `if (Random() % 100 < 50) score -= 5;`
        if (state.rng.random16() % 100 < 50) score -= 5
        // `if (IS_MOVE_STATUS(predictedMove) || GetWhoStrikesFirst(...) == 1) score -= 10;`
        // A status predicted move short-circuits the strikes-first call.
        let isStatus: boolean
        if (predictedMove === MOVE_UNSET) {
          // Measured on the built ROMs (struct stride 24, 2026-12-04): gBattleMoves[0xFFFF] reads
          // split 0xF0, so it is not STATUS.
          isStatus = false
        } else {
          isStatus = deps.moveData(predictedMove)?.split === 'STATUS'
        }
        if (isStatus || getWhoStrikesFirst(state, battlerAtk, battlerDef, [null, null, null, null], true, deps.turnOrder, deps.statStageRatios) === 1) score -= 10
      }
      break
    case 'EFFECT_TAILWIND':
      if (
        state.sides[battlerAtk & 1].timers.tailwindTimer !== 0 ||
        partnerMoveIs(state, partnerMove, 'MOVE_TAILWIND') ||
        (isTrickRoomActive(state, deps) && state.field.timers.trickRoomTimer > 1)
      ) {
        score -= 10
      }
      break
    case 'EFFECT_LUCKY_CHANT':
      if (state.sides[battlerAtk & 1].timers.luckyChantTimer !== 0 || partnerMoveIsSameNoTarget(state, moveId, partnerMove)) score -= 10
      break
    case 'EFFECT_MAGNET_RISE': {
      const grounded = deps.turnOrder.isBattlerGrounded(battlerAtk)
      if (
        isGravityActive(state, deps) ||
        attacker.volatiles.magnetRiseTimer !== 0 ||
        aiHoldEffectIs(attacker, 'HOLD_EFFECT_IRON_BALL', deps) ||
        hasFlag(attacker.statuses3, STATUS3_ROOTED | STATUS3_MAGNET_RISE | STATUS3_SMACKED_DOWN) ||
        !grounded
      ) {
        score -= 10
      }
      break
    }
    case 'EFFECT_CAMOUFLAGE':
      if (!canCamouflage(unmodelled)) score -= 10
      break
    case 'EFFECT_LAST_RESORT':
      if (!canUseLastResort(attacker)) score -= 10
      break
    case 'EFFECT_SYNCHRONOISE': {
      // Check holding Ring Target or is of same type.
      const sameType = attacker.mon.types.some((t) => defender.mon.types.includes(t))
      if (!(aiHoldEffectIs(defender, 'HOLD_EFFECT_RING_TARGET', deps) || sameType)) score -= 10
      break
    }
    case 'EFFECT_ERUPTION': {
      const effResult = aiGetMoveEffectiveness(state, moveId, battlerAtk, battlerDef, deps)
      unmodelled.push(...effResult.unmodelled)
      if (effResult.effectiveness <= 3 /* AI_EFFECTIVENESS_x0_5 */) score--
      if (getHealthPercentage(state, battlerDef) < 50) score--
      break
    }
    case 'EFFECT_VITAL_THROW':
      if (isAiFaster(state, battlerAtk, battlerDef, moveId, deps) && getHealthPercentage(state, battlerAtk) < 40) score--
      break
    case 'EFFECT_FLAIL':
      if (
        getWhoStrikesFirst(state, battlerAtk, battlerDef, [null, null, null, null], true, deps.turnOrder, deps.statStageRatios) === 1 || // opponent should go first
        getHealthPercentage(state, battlerAtk) > 50
      ) {
        score -= 4
      }
      break
    default:
      // EFFECT_HIT/EFFECT_POISON_HIT/EFFECT_BURN_HIT/EFFECT_PARALYZE_HIT/
      // EFFECT_CONFUSE_HIT and any other unlisted effect -- :798-804, the
      // damage path. Nothing to score here. This also covers the seven
      // case labels that exist only in commented-out code at :2121-2148
      // (EFFECT_PLASMA_FISTS, EFFECT_SHELL_TRAP, EFFECT_BEAK_BLAST, EFFECT_
      // SKY_DROP, EFFECT_NO_RETREAT, EFFECT_EXTREME_EVOBOOST, EFFECT_
      // CLANGOROUS_SOUL) -- see this module's header.
      break
  }

  // :2151-2158 -- recoil discouragement, applies regardless of which case
  // above fired (every branch either falls through to here via `break` or
  // `return`s earlier, matching the C's own control flow into this shared tail).
  // GetRecoilFraction reads gBattleMoves[move].effect, which the codegen sets to
  // CUSTOM_BEHAVIORS[move.customBehavior] when the move has one (BattleMovesGenerator.kt:44);
  // the sim's getRecoilFraction applies the custom behavior first for that reason.
  const recoilFraction = getRecoilFraction(effect, deps.moveBehaviors, move?.customBehavior as MoveBehaviorEntry | null | undefined)
  if (recoilFraction) {
    if (!isMagicGuardProtected(state, attacker, deps.dataContext) && !blocksRecoil(state, deps, attacker)) {
      let frac = recoilFraction
      if (reducesRecoil(state, deps, attacker)) frac *= 2
      const simDmg = aiCalcDamage(state, moveId, battlerAtk, battlerDef, deps)
      unmodelled.push(...simDmg.unmodelled)
      const recoilDmg = Math.max(1, idiv(simDmg.dmg, frac))
      const recoilCheck = shouldUseRecoilMove(state, battlerAtk, battlerDef, recoilDmg, deps)
      unmodelled.push(...recoilCheck.unmodelled)
      if (!recoilCheck.should) score -= 10
    }
  }

  // :2160 -- score floor.
  if (score < 0) score = 0

  return { score, unmodelled }
}

/** OnAbsorbContext/OnImmuneContext's shared `moveType`/`moveFlags` half --
 * factored out since both computeIsAbsorbed and computeIsImmune need it. */
function built_flags(move: NonNullable<ReturnType<AiDamageDeps['moveData']>>): Record<string, true> {
  return move.flags ?? {}
}

/** A living partner's ability slots with Gastro Acid / Neutralizing Gas
 * suppression applied per holder -- what TestImmunityAbilities' other-battler
 * scan reads (battle_util.c:8953-8964 via GetAbilityAtIndex). `checkMoldBreaker`
 * stays FALSE: computeIsImmune applies Mold Breaker to these slots itself, same
 * convention as the damage resolvers' ally slots. `null` when the battler is
 * absent or fainted (IsBattlerAlive, :6685-6694). */
function partnerImmunitySlots(state: BattleState, battlerId: number, attackerId: number, deps: AiDamageDeps): AbilitySlots | null {
  if (!isBattlerAlive(state, battlerId)) return null
  const partner = state.battlers[battlerId]
  if (!partner) return null
  const live = (id: string | null): string | null =>
    id && !isSimAbilitySuppressed(state, partner, id, false, attackerId, false, deps.dataContext) ? id : null
  return {
    ability: live(partner.mon.abilities.ability),
    innates: [live(partner.mon.abilities.innates[0]), live(partner.mon.abilities.innates[1]), live(partner.mon.abilities.innates[2])],
  }
}
