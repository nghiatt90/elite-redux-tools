// DoBattlerEndTurnEffects, src/battle_util.c:2398-2992 -- the per-battler
// end-of-turn residual ladder BattleTurnPassed (battle_main.c:3465-3481) runs
// AFTER the action loop and TurnValuesCleanUp(TRUE), BEFORE
// HandleFaintedMonActions/HandleWishPerishSongOnTurnEnd and the
// gBattleResults.battleTurnCounter increment (:3508-3511) -- see turn.ts's own
// citation at the call site, which places this phase in that exact slot.
// DoFieldEndTurnEffects (weather/terrain/field timers, battle_util.c:1730-2318)
// runs BEFORE this -- see fieldEndTurn.ts, ported in cycle 9. Its own
// ENDTURN_ORDER case re-sorts gBattlerByTurnOrder (SortBattlersBySpeed), and
// that re-sorted order -- not the action loop's own order -- is what this
// ladder receives from turn.ts, matching the C's single shared array.
//
// LOOP STRUCTURE (read, not assumed): the C is one big while loop keyed on TWO
// trackers on gBattleStruct, turnEffectsBattlerId (which battler) and
// turnEffectsTracker (which ENDTURN_* case), both PERSISTED ACROSS CALLS
// because BattleScriptExecute suspends control back to the caller mid-ladder.
// Only ENDTURN_BATTLER_COUNT (:2981-2985) resets turnEffectsTracker to 0 and
// advances turnEffectsBattlerId -- every other case leaves the battler id
// alone, so ALL entries for one battler run (in enum order) before the next
// battler is even looked at. The outer battler order is
// gBattlerByTurnOrder[turnEffectsBattlerId] (:2408) -- the SAME order this
// turn's action loop already established (turn.ts's TurnOutcome.order), not a
// fresh sort. Absent battlers (gAbsentBattlerFlags, :2409-2412) are skipped
// without consuming any tracker entries; ported below via
// state.absentBattlerFlags, the same bit turn.ts's isBattlerAlive already
// reads.
//
// FAINT HANDLING: a fainted battler takes no further residual damage. BURN's
// own case checks `hp != 0` directly (:2574), and POISON/BAD_POISON both
// REQUIRE(IsBattlerAlive) (:2495, :2520) -- ALL THREE gate on liveness checked
// FRESH at the top of their own case, so a battler that faints from an
// earlier entry in the SAME ladder pass (its own poison damage, or an
// unported earlier entry like Leech Seed) takes no further damage from a
// later entry. This port re-checks liveness the same way, per effect, rather
// than short-circuiting the whole battler once fainted, to match exactly.
//
// RNG: none of POISON, BAD_POISON or BURN calls Random() in this C. Checked
// every branch below by name; if a future batch ports a case that does draw,
// it must draw from state.rng at the C's position, matching every other
// module in sim/.
//
// ---------------------------------------------------------------------------
// ENDTURN_* enum, battle_util.c:2320-2365, and what this batch does with each.
// "Reachable" below means: some OTHER production file in web/src/engine/sim
// already reads the exact field this case depends on as real, externally
// settable input (not merely declared in constants.ts/state.ts, and not just
// named in a comment -- checked with grep, not assumed). That is exactly
// attackCanceller.ts's own standard: compare CANCELLER_DISABLED/TAUNTED/
// HEAL_BLOCKED/THROAT_CHOP there (all "Unreachable -- has no writer" despite
// being plain constructible fields) against CANCELLER_ASLEEP/TRUANT (ported,
// because sleep/abilityState are read for real elsewhere). A "gapped" case
// below computes its REAL C condition from that same reachable state and
// pushes an unmodelled line ONLY when the condition is actually true, never
// unconditionally -- the same discipline attackCanceller.ts's own POWDER
// gaps use.
//
//   ENDTURN_SKY_DROP        Ported (:2415-2425) -- clears skyDropped and shouldClearSkyDrop when shouldClearSkyDrop is true.
//   ENDTURN_INGRAIN         Ported (:2426-2434) -- heals maxHP/8 at end of turn
//                           with Big Root / Absorbant bonus.
//   ENDTURN_AQUA_RING       Ported (:2435-2443) -- heals maxHP/16 at end of turn
//                           with Big Root / Absorbant bonus.
//   ENDTURN_SYRUP           Ported (:2444-2450) plus BattleScript_SyrupDropsSpeed
//                           (Speed -1 stage, gates, syrupTimer decrement).
//   ENDTURN_ABILITIES       PORTED (subset) / Gapped -- AbilityBattleEffects(
//                           ENDTURN,...) (:4397-4399) runs HandleEndTurnAbility
//                           (:9213-9239) walking slots from GetNumPossibleAbilitiesForBattler()
//                           down to 0 (innates[2], innates[1], innates[0], ability).
//                           Skips fainted (hp===0, :9217) and suppressed abilities
//                           (isSimAbilitySuppressed, :9233). Ported hooks:
//                           Speed Boost (and Maximum Acceleration), Rain Dish,
//                           Ice Body (and Sundae), Dry Skin, Hydration (and
//                           Purifying Waters), Shed Skin (and Pattern Change,
//                           Wonder Scale), Self-Sufficient (and Self-Repair,
//                           Apple Pie, Dune Veil), Poison Absorb, Acid Reflux,
//                           Blood Price, Chokehold (and Tentalock, Serpent Bind),
//                           Flame Coat, Funeral Pyre, Home Run, Honey Gather,
//                           Life Steal, Soul Tap, Moody, Truant, Peaceful Slumber,
//                           Sap Trap, Soothsayer, Talon Trap, Sumo Wrestler,
//                           Strikeout, Winter Throne, Christmas Nightmare,
//                           Color Spectrum, Cud Chew, Craving. Unported
//                           hooks remain conditionally gapped (ENDTURN_ABILITY_IDS).
//   ENDTURN_ITEMS1          PORTED (subset) / Gapped -- the nine simple case-1
//   ENDTURN_ITEMS2          effects (RESTORE_HP, RESTORE_PCT_HP, RESTORE_STATS,
//                           CURE_PAR/PSN/BRN/FRZ/SLP/CONFUSION) are ported in
//                           endTurnItems.ts. Remaining ITEMS_1_2_HOLD_EFFECTS
//                           (battle_util.c:5622-5855's own case-1 switch) are
//                           gapped by name below; this port does not distinguish
//                           which of ITEMS1 (moveTurn=FALSE) vs ITEMS2
//                           (moveTurn=TRUE) would actually fire for a hold
//                           effect -- both are gapped by the same set, which is
//                           honest-but-coarse: it may gap ITEMS2 for an effect
//                           that only fires on ITEMS1's pass, but never fails to
//                           gap one that fires on either).
//   ENDTURN_ORBS            Gapped -- gapped when the battler's item's
//                           resolvedHoldEffect is one of HOLD_EFFECT_TOXIC_ORB
//                           / HOLD_EFFECT_FLAME_ORB / HOLD_EFFECT_FROST_ORB /
//                           HOLD_EFFECT_STICKY_BARB (battle_util.c:6252-6288).
//   ENDTURN_LEECH_SEED      PORTED.
//   ENDTURN_TOXIC_WASTE_DAMAGE Unported -- the C runs Toxic Spill's onEndTurn
//                           once with ability=ABILITY_NONE and battler=
//                           MAX_BATTLERS_COUNT when getMonotypeChampType() is
//                           TYPE_POISON (battle_util.c:2487-2491). The ability
//                           hook itself is ported (the TOXIC_SPILL / TRASH_HEAP
//                           case reads GroundingContext.monotypeChampType); only
//                           this holder-less extra call is not run.
//   ENDTURN_POISON          PORTED.
//   ENDTURN_BAD_POISON      PORTED.
//   ENDTURN_SEA_OF_FIRE_DAMAGE Ported (:2545-2562) -- maxHP/8 damage to non-Fire
//                           battlers without Magic Guard / Flare Boost on the side with fireSeaTimer.
//   ENDTURN_PARASITIC_SPORES_DAMAGE Ported (:2561-2570) -- maxHP/8 to non-Ghost
//                           battlers without Magic Guard when volatiles.parasiticSpores is set.
//   ENDTURN_BURN            PORTED.
//   ENDTURN_FROSTBITE       Gapped -- STATUS1_FROSTBITE is read for real by
//                           attackCanceller.ts (thaw). Gapped when set and
//                           hp!=0 (:2585) -- same shape as BURN, out of this
//                           batch's requested scope.
//   ENDTURN_BLEED           Gapped -- STATUS1_BLEED is read for real by
//                           turnOrder.ts. The C's OTHER trigger,
//                           IsBloodStainAffected (own types + own ability, both
//                           always-real state), is computed for real below
//                           (isBloodStainAffected) rather than gapped, since
//                           nothing about it is missing. Gapped (damage not
//                           applied) when either is true and hp!=0.
//   ENDTURN_NIGHTMARES      Gapped -- STATUS2_NIGHTMARE is read for real by
//                           attackCanceller.ts (cleared on natural wake).
//                           Gapped when set, hp!=0 and STATUS1_SLEEP is also
//                           set (the C's own damage sub-branch, :2613-2617).
//   ENDTURN_CURSE           Unreachable -- STATUS2_CURSED has no reader
//                           outside constants.ts, and IsBattlerCursed (a
//                           separate ghost-curse condition) has no port.
//   ENDTURN_SALT_CURE       Ported (:2634-2648) -- STATUS4_SALT_CURE damage (1/4 for
//                           Water/Steel else 1/8, Magic Guard); monotype-champion
//                           Rock condition is unmodelled external fact.
//   ENDTURN_WRAP            Ported (:2663-2705, runWrap) -- decrements wrapTurns;
//                           while nonzero the wrapped battler takes maxHP/6
//                           (grappler wrapper or Binding Band) else maxHP/8,
//                           and at 0 the status clears. The monotype-champion
//                           (Bug) sub-condition has no port.
//   ENDTURN_OCTOLOCK        Ported (:2708-2716) plus BattleScript_OctolockEndTurn
//                           (Def and SpDef -1, gates IsStatDropBlocked, Clear Amulet).
//   ENDTURN_UPROAR          Unreachable -- STATUS2_UPROAR has no reader
//                           outside constants.ts; the case also needs
//                           CancelMultiTurnMoves/IsSoundproof, neither ported.
//   ENDTURN_THRASH          Unreachable -- STATUS2_LOCK_CONFUSE has no reader
//                           outside constants.ts; the case also needs
//                           SetMoveEffect/CancelMultiTurnMoves, neither ported.
//   ENDTURN_FLINCH          Ported -- battle_util.c:2770-2772: unconditionally
//                           clears STATUS2_FLINCHED every end of turn.
//   ENDTURN_DISABLE         Ported (:2774-2791) -- decrements disableTimer;
//                           clears disabledMove when timer reaches 0 or move is
//                           forgotten.
//   ENDTURN_ENCORE          Ported (:2792-2808) -- decrements encoreTimer;
//                           clears encoredMove when timer reaches 0, PP is 0,
//                           or move is forgotten.
//   ENDTURN_LOCK_ON         Ported (:2809-2812) -- decrements STATUS3_ALWAYS_HITS
//                           counter by STATUS3_ALWAYS_HITS_TURN(1).
//   ENDTURN_GHASTLY_ECHO    Ported (:2813-2816) -- ghastlyEchoTimer (written by
//                           turn.ts when Ghastly Echo's switch-in sets the status)
//                           counts down and clears STATUS4_GHASTLY_ECHO at 0.
//   ENDTURN_COILED_UP       Ported (:2818-2829) -- clears STATUS4_COILED when
//                           the battler's last move was a Strong Jaw (bite)
//                           move and Sidewinder's ability state is 0; otherwise
//                           resets Sidewinder's state to 0. Clears
//                           STATUS4_CUTTHROAT when the last move is a Keen Edge
//                           (slice) move.
//   ENDTURN_TAUNT           Ported (:2831-2838) -- decrements tauntTimer until 0.
//   ENDTURN_YAWN            Ported (:2839-2854) -- drowsiness countdown and
//                           sleep on 0 turns remaining if CanSleep is true.
//   ENDTURN_LASER_FOCUS     Ported (:2855-2861) -- decrements laserFocusTimer;
//                           clears STATUS3_LASER_FOCUS at 0.
//   ENDTURN_EMBARGO         Ported (:2862-2874) -- decrements embargoTimer,
//                           clears STATUS3_EMBARGO at 0, clears
//                           substituteDestroyedThisTurn.
//   ENDTURN_MAGNET_RISE     Ported (:2875-2884) -- decrements magnetRiseTimer;
//                           clears STATUS3_MAGNET_RISE at 0.
//   ENDTURN_TELEKINESIS     Ported (:2886-2894) -- decrements telekinesisTimer;
//                           clears STATUS3_TELEKINESIS at 0.
//   ENDTURN_HEALBLOCK       Ported (:2896-2906) -- decrements healBlockTimer,
//                           clears STATUS3_HEAL_BLOCK when timer reaches 0.
//   ENDTURN_ROOST           PORTED -- clears RESOURCE_FLAG_ROOST and restores
//                           original types from battler.roostTypes (:2907-2914).
//   ENDTURN_ELECTRIFY       Ported (:2915-2918) -- clears STATUS4_ELECTRIFIED at end of turn.
//   ENDTURN_POWDER          Ported (:2919-2921) -- unconditionally clears
//                           STATUS2_POWDER every end of turn.
//   ENDTURN_THROAT_CHOP     Ported (:2923-2929) -- decrements volatiles.throatChopTimer.
//   ENDTURN_SLOW_START      Ported (:2930-2952) -- decrements
//                           volatiles.slowStartTimer when > 0, then the
//                           Discipline sub-branch: decrements
//                           volatiles.disciplineCounter and clears
//                           battler.choicedMove at 0, unless a Choice item,
//                           Gorilla Tactics or Sage Power holds the lock.
//                           BattleScript_DisciplineLockEnds only prints.
//   ENDTURN_PLASMA_FISTS    Ported (:2956-2959) -- clears STATUS4_PLASMA_FISTS; the
//                           reader is calculate.ts's attackerPlasmaFists.
//   ENDTURN_GENERIC_BATTLER_TIMERS Ported (:2960-2979) -- fear (STATUS4_FEAR /
//                           volatiles.fear) cleared when !started.fear; the five
//                           one-turn volatiles (rapidResponse, readiedAction,
//                           showdownMode, violentRush, onTheProwl) cleared when
//                           not started this turn; dazed/trepidation/drenched
//                           timers decremented when not started this turn.
//   ENDTURN_BATTLER_COUNT   The ladder's own terminal case (:2981-2985) --
//                           not a residual effect; ported as the loop's own
//                           per-battler advance, see runEndTurnEffects below.
//
// The pre-loop check at :2401, `AbilityBattleEffects(ABILITYEFFECT_REACTIVE,
// ...)` (Grudge's own reactive-ability trigger before the ladder even starts),
// is Unreachable: no AbilityBattleEffects/ABILITYEFFECT_REACTIVE port exists
// anywhere in this codebase.

import type { BattleState, BattlerState } from './state'
import type { SimDataContext } from './dataContext'
import type { GroundingContext } from './grounding'
import { isBattlerGrounded } from './grounding'
import { battlerSide } from './turnOrder'
import type { StatusDeps } from './statusEffects'
import { canBeBurned, canBeConfused, canBePoisoned, canGetFrostbite, canSleep, cancelMultiTurnMoves, clearFaintedBattlerCrossLinks, findAbilitySlot, isBattlerTerrainAffected, isKeenEdgeMove } from './statusEffects'
import { isAbilityAliveOnOpposingSide, isBattlerAlive } from './turn'
import type { StatChangeOutcome } from './turn'
import {
  apeShiftHandler,
  hungerSwitchHandler,
  powerConstructHandler,
  tryTransformAttacker,
  undoFormChange,
  undoMegaEvolution,
} from './formChange'
import { isHailImmune, weatherHasEffect } from './fieldEndTurn'
import { tryEndNeutralizingGas } from './switchInAbility'
import { computeBattleOutcome, syncPartyHp } from './outcome'
import { applyEndTurnBerry } from './endTurnItems'
import { battlerHasAbility } from '../abilities/dispatch'
import { hasFlag as abilitySlotsHaveFlag } from '../abilities/dispatchCalc'
import {
  B_MSG_DEFENDER_STAT_FELL,
  battlerHasSimAbility,
  canLowerStat,
  canLowerStatOrMirrorArmor,
  canRaiseStat,
  changeStatBuffs,
  changeStatBuffsImplicit,
  dispatchOnStatLowered,
  hasClearAmulet,
  hasMirrorArmor,
  isBattlerWeatherAffected,
  isSimAbilitySuppressed,
  isStatDropBlocked,
  isUnnerveAbilityOnOpposingSide,
  MOVE_EFFECT_AFFECTS_USER,
  MOVE_EFFECT_CERTAIN,
  runReactiveAbilityEffects,
  STAT_BUFF_ALLOW_PTR,
  STAT_BUFF_NOT_PROTECT_AFFECTED,
  STAT_BUFF_UPDATE_MOVE_EFFECT,
} from './statBuffs'
import {
  B_SIDE_PLAYER,
  CHOICE_HOLD_EFFECTS,
  MOVE_UNSET,
  NUM_STATS,
  STAT_ATK,
  STAT_DEF,
  STAT_SPDEF,
  STAT_SPEED,
  STATUS1_ANY,
  STATUS1_BLEED,
  STATUS1_BURN,
  STATUS1_FROSTBITE,
  STATUS1_TOXIC_COUNTER,
  STATUS1_TOXIC_POISON,
  STATUS1_POISON,
  STATUS1_SLEEP,
  STATUS2_FLINCHED,
  STATUS2_CURSED,
  STATUS2_CONFUSION,
  STATUS2_LOCK_CONFUSE,
  STATUS2_MULTIPLETURNS,
  STATUS2_NIGHTMARE,
  STATUS2_SUBSTITUTE,
  STATUS2_WRAPPED,
  STATUS2_POWDER,
  STATUS3_ALWAYS_HITS,
  STATUS3_ALWAYS_HITS_TURN,
  STATUS3_AQUA_RING,
  STATUS3_EMBARGO,
  STATUS3_HEAL_BLOCK,
  STATUS3_LASER_FOCUS,
  STATUS3_LEECHSEED,
  STATUS3_LEECHSEED_BATTLER,
  RESOURCE_FLAG_ROOST,
  STATUS3_MAGNET_RISE,
  STATUS3_ROOTED,
  STATUS3_SEMI_INVULNERABLE,
  STATUS3_TELEKINESIS,
  STATUS3_YAWN,
  STATUS4_COILED,
  STATUS4_CUTTHROAT,
  STATUS4_ELECTRIFIED,
  STATUS4_PLASMA_FISTS,
  STATUS4_FEAR,
  STATUS4_GHASTLY_ECHO,
  STATUS4_SALT_CURE,
  STATUS_FIELD_MAGIC_ROOM,
  STATUS_FIELD_MISTY_TERRAIN,
  STATUS_FIELD_TOXIC_TERRAIN,
  WEATHER_HAIL_ANY,
  WEATHER_RAIN_ANY,
  WEATHER_FOG_ANY,
  WEATHER_SUN_ANY,
  clearFlag,
  getCounter,
  hasFlag,
  setCounter,
} from './constants'

/** ItemBattleEffects's `case 1:` body (ENDTURN_ITEMS1/ENDTURN_ITEMS2, both call
 * sites), battle_util.c:5622-5855 -- the unported HOLD_EFFECT_* names switched
 * on there, transcribed by name (used only to decide when to emit the gap line,
 * never to apply a value -- same precedent as attackCanceller.ts's
 * HIT_COUNT_OVERRIDE_MOVES). The nine simple effects live in endTurnItems.ts. */
const ITEMS_1_2_HOLD_EFFECTS = new Set([
  'HOLD_EFFECT_HONEY',
  'HOLD_EFFECT_RESTORE_PP',
  'HOLD_EFFECT_CONFUSE_SPICY',
  'HOLD_EFFECT_CONFUSE_DRY',
  'HOLD_EFFECT_CONFUSE_SWEET',
  'HOLD_EFFECT_CONFUSE_BITTER',
  'HOLD_EFFECT_CONFUSE_SOUR',
  'HOLD_EFFECT_ATTACK_UP',
  'HOLD_EFFECT_DEFENSE_UP',
  'HOLD_EFFECT_SPEED_UP',
  'HOLD_EFFECT_SP_ATTACK_UP',
  'HOLD_EFFECT_SP_DEFENSE_UP',
  'HOLD_EFFECT_CRITICAL_UP',
  'HOLD_EFFECT_RANDOM_STAT_UP',
  'HOLD_EFFECT_CURE_STATUS',
  'HOLD_EFFECT_MENTAL_HERB',
  'HOLD_EFFECT_MICLE_BERRY',
])

/** abilityHooks.json (data/v2.65beta, pinned SHA) -- unported ability ids whose
 * `hooks.onEndTurn` is present, read once during porting rather than looked up
 * at runtime (same precedent as HIT_COUNT_OVERRIDE_MOVES above). Used only to
 * decide when ENDTURN_ABILITIES's gap line fires for unported hooks. */
export const ENDTURN_ABILITY_IDS = new Set([
  'ABILITY_ACID_REFLUX',
  'ABILITY_BAD_DREAMS',
  'ABILITY_BIG_LEAVES',
  'ABILITY_BLOOD_PRICE',
  'ABILITY_CARETAKER',
  'ABILITY_CELESTIAL_BLESSING',
  'ABILITY_CHOKEHOLD',
  'ABILITY_CHRISTMAS_NIGHTMARE',
  'ABILITY_COLOR_SPECTRUM',
  'ABILITY_COOL_EXIT',
  'ABILITY_CRYO_ARCHITECT',
  'ABILITY_ETERNAL_BLESSING',
  'ABILITY_FLAME_COAT',
  'ABILITY_FUNERAL_PYRE',
  'ABILITY_HARVEST',
  'ABILITY_HEALER',
  'ABILITY_HOME_RUN',
  'ABILITY_HONEY_GATHER',
  'ABILITY_LEAF_GUARD',
  'ABILITY_LIFE_STEAL',
  'ABILITY_LOCUST_SWARM',
  'ABILITY_MOODY',
  'ABILITY_PEACEFUL_REST',
  'ABILITY_PEACEFUL_SLUMBER',
  'ABILITY_REVELATION',
  'ABILITY_SAP_TRAP',
  'ABILITY_SERPENT_BIND',
  'ABILITY_SHIELDS_DOWN',
  'ABILITY_SOOTHSAYER',
  'ABILITY_SOUL_TAP',
  'ABILITY_STRIKEOUT',
  'ABILITY_SUMO_WRESTLER',
  'ABILITY_SUNS_BOUNTY',
  'ABILITY_SWEET_DREAMS',
  'ABILITY_TALON_TRAP',
  'ABILITY_TENTALOCK',
  'ABILITY_TRUANT',
  'ABILITY_WHITE_NOISE',
  'ABILITY_WINTER_THRONE',
  'ABILITY_ZEN_MODE',
])

const NO_SUPPRESSION = () => false

/** IsMagicGuardProtected, battle_util.c:8923-8928. The `magicGuard` ability
 * flag is the same one dispatchCalc.ts's hasFlag already serves elsewhere
 * (Magic Guard, Chestnut Shield, ...); this reuses it rather than duplicating
 * a lookup, per this batch's own instruction to check for an existing
 * predicate first. `isMagicRoomActive()`'s own gFieldStatuses bit is real,
 * externally-settable state (STATUS_FIELD_MAGIC_ROOM lives in the same
 * `field.statuses` word grounding.ts already reads for STATUS_FIELD_GRAVITY),
 * so it is applied for real below -- MINUS isMagicRoomActive's own
 * IsAbilityOnField(ABILITY_CLUELESS) exemption, which needs a whole-field
 * ability scan this codebase has no shared helper for yet (grounding.ts's own
 * isCluelessOnField is a caller-supplied fact for exactly this reason, not
 * computed in sim/). A Clueless-on-field battle where Magic Room is up will
 * therefore incorrectly treat every battler as Magic-Guard-protected here. */
export function isMagicGuardProtected(state: BattleState, battler: BattlerState, dataContext: SimDataContext): boolean {
  const live = (id: string | null): string | null =>
    id && !isSimAbilitySuppressed(state, battler, id, false, battler.id, false, dataContext) ? id : null
  if (
    abilitySlotsHaveFlag(
      {
        ability: live(battler.mon.abilities.ability),
        innates: [
          live(battler.mon.abilities.innates[0]),
          live(battler.mon.abilities.innates[1]),
          live(battler.mon.abilities.innates[2]),
        ],
      },
      'magicGuard',
    )
  ) {
    return true
  }
  return hasFlag(state.field.statuses, STATUS_FIELD_MAGIC_ROOM)
}

/** TakesNoBurnDamage, battle_util.c:2374-2377 -- RETURN_ABILITY_IF_FLAG(battler,
 * FALSE, noBurnDamage). The five abilities carrying this bitfield in
 * abilityHooks.json (Heatproof, Flare Boost, Droideka, Iron Giant, Thermal
 * Entropy) had the field declared in AbilityFlags but never set on any
 * registry entry until this batch -- see this batch's edits to
 * 02-defensive-multiplier-a.ts, 14-on-stat-a.ts, 10-aliases.ts and
 * 13-defensive-multiplier-c.ts. */
function takesNoBurnDamage(battler: BattlerState): boolean {
  return abilitySlotsHaveFlag(battler.mon.abilities, 'noBurnDamage')
}

/** IsBloodStainAffected, battle_util.c:9000-9004 -- own types, own ability,
 * both always-real state, so computed for real rather than gapped. */
function isBloodStainAffected(battler: BattlerState): boolean {
  if (battler.mon.types.includes('GHOST')) return false
  if (battler.mon.types.includes('ROCK')) return false
  return battlerHasAbility(battler.mon.abilities, 'ABILITY_BLOOD_STAIN', NO_SUPPRESSION)
}

/** CanBattlerHeal, battle_util.c:8979-8986 -- every clause is real state:
 * STATUS3_HEAL_BLOCK (packed statuses3 bit), STATUS1_BLEED, IsBloodStainAffected
 * (above) and IsAbilityOnOpposingSide (turn.ts's isAbilityAliveOnOpposingSide,
 * exported for this reuse) for Permanence/Hemolysis. IsAbilityOnOpposingSide is
 * `BATTLER_HAS_ABILITY_AND_ALIVE(battlerId, ability, TRUE)` (battle_util.c:
 * 4792-4799, include/battle_util.h:74), so it routes through BattlerHasAbility ->
 * IsSuppressed (:9255-9260): Neutralizing Gas, or Gastro Acid unless the holder
 * has an ability shield, turns the block off. `dataContext` supplies those
 * inputs; a caller without one keeps the raw lookup.
 * Mold Breaker never bypasses these two: Permanence has no `.breakable`
 * (abilities.cc:6745-6747) and Hemolysis has no Impl, so IsSuppressed's
 * breakable-gated mold-breaker clause (:9255) does not fire (and
 * isSimAbilitySuppressed ignores non-breakable ids). */
/** The `jumpifhealingblocked` macro (asm/macros/battle_script.inc:2493-2510):
 * CanBattlerHeal (battle_util.c:8979-8986) minus its STATUS1_BLEED clause. */
export function isHealingBlocked(
  state: BattleState,
  battlerId: number,
  battler: BattlerState,
  unmodelled: string[],
  dataContext?: SimDataContext,
): boolean {
  const status1 = battler.mon.status1
  battler.mon.status1 = clearFlag(status1, STATUS1_BLEED)
  const blocked = !canBattlerHeal(state, battlerId, battler, unmodelled, dataContext)
  battler.mon.status1 = status1
  return blocked
}

export function canBattlerHeal(
  state: BattleState,
  battlerId: number,
  battler: BattlerState,
  unmodelled: string[],
  dataContext?: SimDataContext,
): boolean {
  // Kept for call-site compatibility (every caller passes it); the two
  // mold-breaker notes that used it were deleted -- see the doc comment above.
  void unmodelled
  if (hasFlag(battler.statuses3, STATUS3_HEAL_BLOCK)) return false
  if (hasFlag(battler.mon.status1, STATUS1_BLEED)) return false
  if (isBloodStainAffected(battler)) return false
  if (isAbilityAliveOnOpposingSide(state, battlerId, 'ABILITY_PERMANENCE', dataContext)) return false
  if (hasFlag(battler.mon.status1, STATUS1_POISON) || hasFlag(battler.mon.status1, STATUS1_TOXIC_POISON)) {
    if (isAbilityAliveOnOpposingSide(state, battlerId, 'ABILITY_HEMOLYSIS', dataContext)) return false
  }
  return true
}

/** One residual HP effect from the end-of-turn ladder. Separate from turn.ts's
 * ActionOutcome[] -- see turn.ts's own executeTurn for where this is folded
 * into TurnOutcome. */
export interface EndTurnEffectResult {
  battlerId: number
  /** 'SANDSTORM'/'HAIL'/'GRASSY_TERRAIN'/'TOXIC_TERRAIN' are the field
   * ladder's own entries (fieldEndTurn.ts) -- reusing this same shape rather
   * than a parallel one, since all are "one residual HP effect for one
   * battler". 'ABILITY' is the ENDTURN_ABILITIES ladder case (battle_util.c:2452-2459). */
  effect: 'POISON' | 'TOXIC' | 'BURN' | 'FROSTBITE' | 'BLEED' | 'NIGHTMARE' | 'CURSE' | 'WRAP' | 'SANDSTORM' | 'HAIL' | 'GRASSY_TERRAIN' | 'TOXIC_TERRAIN' | 'LEECH_SEED' | 'ABILITY' | 'INGRAIN' | 'AQUA_RING' | 'WISH' | 'ITEM' | 'SEA_OF_FIRE' | 'SALT_CURE' | 'PARASITIC_SPORES'
  /** HP change applied to the battler: negative is damage, positive is a heal
   * (Poison Heal). Already floored/capped against 0..maxHp by the caller. */
  hpChange: number
  /** True when this effect brought the battler to 0 HP. */
  fainted: boolean
}

/** Applies `hpChange` to a battler, floors at 0 and caps at maxHp (Poison
 * Heal's own heal branch never overheals -- CanBattlerHeal / BATTLER_MAX_HP
 * already gate it in the caller, but this stays defensive rather than trusting
 * that gate never changes). Mirrors turn.ts's own applyDamage/fainted
 * bookkeeping (state.sides[..].faintedCount). */
function applyEndTurnHp(
  state: BattleState,
  battlerId: number,
  battler: BattlerState,
  hpChange: number,
  dataContext?: SimDataContext,
  grounding?: GroundingContext,
  unmodelled?: string[],
): boolean {
  const next = Math.max(0, Math.min(battler.mon.maxHp, battler.mon.hp + hpChange))
  battler.mon.hp = next
  syncPartyHp(state, battlerId)
  if (next === 0) {
    state.sides[battlerId & 1].faintedCount++
    if (dataContext) {
      // tryendneutralizinggas runs inside the faint script (BattleScript_FaintAttacker/
      // FaintTarget, data/battle_scripts_1.s:6890,6909). `grounding` feeds the switch-in
      // re-trigger (SortBattlersExcept + BattleScript_DoSingleSwitchIn,
      // battle_script_commands.c:7989-7994); without it the shared helper records a note.
      tryEndNeutralizingGas(
        state,
        battlerId,
        { dataContext, grounding },
        unmodelled,
      )
    }
    // FaintClearSetData, battle_main.c:2957-2962 (wrap) and :3009-3017 (Sky Drop).
    // This is one of several non-applyDamage faint sites (fieldEndTurn.ts's weather
    // and Toxic Terrain ticks and moveEffects.ts's Flame Burst splash are the others);
    // each calls the shared helper because the C runs FaintClearSetData for every faint.
    clearFaintedBattlerCrossLinks(state, battlerId, dataContext)
    if (dataContext) {
      undoFormChange(state, battlerId & 1, battler.partyIndex, false, dataContext)
      if ((battlerId & 1) === B_SIDE_PLAYER) {
        undoMegaEvolution(state, B_SIDE_PLAYER, battler.partyIndex, dataContext)
      }
    }
    return true
  }
  return false
}

/** ENDTURN_POISON / ENDTURN_BAD_POISON's shared Poison Heal branch,
 * battle_util.c:2497-2505 / :2522-2530 -- identical in both cases. Returns
 * null when Poison Heal's own REQUIRE guards (not at max HP, CanBattlerHeal)
 * fail, matching the C's `break` (tracker already advanced by the caller;
 * nothing happens this case). */
function poisonHealBranch(
  state: BattleState,
  battlerId: number,
  battler: BattlerState,
  unmodelled: string[],
  dataContext?: SimDataContext,
): number | null {
  if (battler.mon.hp === battler.mon.maxHp) return null // BATTLER_MAX_HP, :2498/:2523
  if (!canBattlerHeal(state, battlerId, battler, unmodelled, dataContext)) return null
  const heal = Math.max(1, Math.trunc(battler.mon.maxHp / 8))
  return heal // positive: a heal
}

/** ENDTURN_POISON, battle_util.c:2492-2515. */
function runPoison(
  state: BattleState,
  battlerId: number,
  battler: BattlerState,
  unmodelled: string[],
  dataContext: SimDataContext,
  grounding?: GroundingContext,
): EndTurnEffectResult | null {
  if (!hasFlag(battler.mon.status1, STATUS1_POISON)) return null // REQUIRE, :2494
  if (battler.mon.hp === 0) return null // REQUIRE(IsBattlerAlive), :2495

  let hpChange: number
  if (battlerHasAbility(battler.mon.abilities, 'ABILITY_POISON_HEAL', NO_SUPPRESSION)) {
    const heal = poisonHealBranch(state, battlerId, battler, unmodelled, dataContext)
    if (heal === null) return null
    hpChange = heal
  } else {
    if (isMagicGuardProtected(state, battler, dataContext)) return null // REQUIRE_NOT, :2507
    if (battlerHasAbility(battler.mon.abilities, 'ABILITY_TOXIC_BOOST', NO_SUPPRESSION)) return null // REQUIRE_NOT, :2508
    hpChange = -Math.max(1, Math.trunc(battler.mon.maxHp / 8)) // :2510-2511
  }

  const fainted = applyEndTurnHp(state, battlerId, battler, hpChange, dataContext, grounding, unmodelled)
  return { battlerId, effect: 'POISON', hpChange, fainted }
}

/** ENDTURN_BAD_POISON, battle_util.c:2516-2544. The toxic counter increment
 * (:2532-2533) happens ONLY in the non-Poison-Heal branch, and BEFORE the
 * damage read (:2540 reads status1 AFTER the increment) -- both ported
 * exactly in that order. */
function runBadPoison(
  state: BattleState,
  battlerId: number,
  battler: BattlerState,
  unmodelled: string[],
  dataContext: SimDataContext,
  grounding?: GroundingContext,
): EndTurnEffectResult | null {
  if (!hasFlag(battler.mon.status1, STATUS1_TOXIC_POISON)) return null // REQUIRE, :2519
  if (battler.mon.hp === 0) return null // REQUIRE(IsBattlerAlive), :2520

  let hpChange: number
  if (battlerHasAbility(battler.mon.abilities, 'ABILITY_POISON_HEAL', NO_SUPPRESSION)) {
    const heal = poisonHealBranch(state, battlerId, battler, unmodelled, dataContext)
    if (heal === null) return null
    hpChange = heal
  } else {
    // :2532-2533 -- counter caps at 15 (STATUS1_TOXIC_TURN(15)); increments by
    // 1 otherwise. Applied to status1 before the damage read below.
    const counter = getCounter(battler.mon.status1, STATUS1_TOXIC_COUNTER)
    if (counter !== 15) {
      battler.mon.status1 = setCounter(battler.mon.status1, STATUS1_TOXIC_COUNTER, counter + 1)
    }

    if (isMagicGuardProtected(state, battler, dataContext)) return null // REQUIRE_NOT, :2535
    if (battlerHasAbility(battler.mon.abilities, 'ABILITY_TOXIC_BOOST', NO_SUPPRESSION)) return null // REQUIRE_NOT, :2536

    // :2538-2540. `(status1 & MASK) * dmgPerTurn >> 8` with MASK already
    // positioned at bit 8 is exactly `counter * dmgPerTurn` -- see this
    // module's header on getCounter/setCounter for why the raw C bit
    // arithmetic and the decoded counter agree.
    const dmgPerTurn = Math.max(1, Math.trunc(battler.mon.maxHp / 16))
    const newCounter = getCounter(battler.mon.status1, STATUS1_TOXIC_COUNTER)
    hpChange = -(newCounter * dmgPerTurn)
  }

  const fainted = applyEndTurnHp(state, battlerId, battler, hpChange, dataContext, grounding, unmodelled)
  return { battlerId, effect: 'TOXIC', hpChange, fainted }
}

/** ENDTURN_BURN, battle_util.c:2573-2582. B_BURN_DAMAGE is pinned to GEN_7 in
 * this C (include/constants/battle_config.h:36), so the ternary always takes
 * the /16 branch -- there is no separate Elite Redux burn-fraction override to
 * port; transcribed as the one live branch rather than as a dead ternary. */
function runBurn(state: BattleState, battlerId: number, battler: BattlerState, dataContext: SimDataContext, grounding?: GroundingContext, unmodelled?: string[]): EndTurnEffectResult | null {
  if (!hasFlag(battler.mon.status1, STATUS1_BURN)) return null
  if (battler.mon.hp === 0) return null
  if (takesNoBurnDamage(battler)) return null
  if (isMagicGuardProtected(state, battler, dataContext)) return null // MAGIC_GUARD_CHECK, :2575

  const hpChange = -Math.max(1, Math.trunc(battler.mon.maxHp / 16)) // :2577-2578
  const fainted = applyEndTurnHp(state, battlerId, battler, hpChange, dataContext, grounding, unmodelled)
  return { battlerId, effect: 'BURN', hpChange, fainted }
}

/** ENDTURN_FROSTBITE, battle_util.c:2584-2596 (B_BURN_DAMAGE >= GEN_7: maxHP / 16). */
function runFrostbite(state: BattleState, battlerId: number, battler: BattlerState, dataContext: SimDataContext, grounding?: GroundingContext, unmodelled?: string[]): EndTurnEffectResult | null {
  if (!hasFlag(battler.mon.status1, STATUS1_FROSTBITE)) return null
  if (battler.mon.hp === 0) return null
  if (isMagicGuardProtected(state, battler, dataContext)) return null // MAGIC_GUARD_CHECK

  const hpChange = -Math.max(1, Math.trunc(battler.mon.maxHp / 16))
  const fainted = applyEndTurnHp(state, battlerId, battler, hpChange, dataContext, grounding, unmodelled)
  return { battlerId, effect: 'FROSTBITE', hpChange, fainted }
}

/** ENDTURN_BLEED, battle_util.c:2598-2607 (BLEED_DAMAGE(hp) = hp / 16, include/constants/battle.h:142). */
/** WasUnableToUseMove, battle_util.c:1181-1190. */
function wasUnableToUseMove(battler: BattlerState): boolean {
  const r = battler.round
  return (
    r.prlzImmobility || r.usedImprisonedMove || r.loveImmobility || r.usedDisabledMove || r.usedTauntedMove ||
    r.usedGravityPreventedMove || r.usedHealBlockedMove || r.flag2Unknown || r.flinchImmobility || r.powderSelfDmg ||
    r.usedThroatChopPreventedMove
  )
}

const GRAPPLER_ABILITIES = ['ABILITY_GRAPPLER', 'ABILITY_TANGLED_TAILS', 'ABILITY_TENTALOCK']

/** ENDTURN_CURSE, battle_util.c:2624-2633: maxHP / 4. The IsBattlerCursed alternative (Ghost monotype champion) has no port. */
function runCurse(state: BattleState, battlerId: number, battler: BattlerState, dataContext: SimDataContext, grounding?: GroundingContext, unmodelled?: string[]): EndTurnEffectResult | null {
  if (!hasFlag(battler.mon.status2, STATUS2_CURSED)) return null
  if (battler.mon.hp === 0) return null
  if (isMagicGuardProtected(state, battler, dataContext)) return null // MAGIC_GUARD_CHECK

  const hpChange = -Math.max(1, Math.trunc(battler.mon.maxHp / 4))
  const fainted = applyEndTurnHp(state, battlerId, battler, hpChange, dataContext, grounding, unmodelled)
  return { battlerId, effect: 'CURSE', hpChange, fainted }
}

/**
 * ENDTURN_WRAP, battle_util.c:2646-2711, the STATUS2_WRAPPED branch (the Bug monotype champion branch has no port):
 * --wrapTurns; while it is nonzero the battler takes maxHP / 6 (the wrapper has a grappler ability or Binding Band)
 * or maxHP / 8, otherwise the status ends.
 */
function runWrap(state: BattleState, battlerId: number, battler: BattlerState, dataContext: SimDataContext, grounding: GroundingContext | undefined, unmodelled?: string[]): EndTurnEffectResult | null {
  if (!hasFlag(battler.mon.status2, STATUS2_WRAPPED)) return null
  if (battler.mon.hp === 0) return null

  battler.volatiles.wrapTurns--
  if (battler.volatiles.wrapTurns === 0) {
    battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_WRAPPED)
    battler.volatiles.wrapAbility = null
    return null
  }
  if (isMagicGuardProtected(state, battler, dataContext)) return null // MAGIC_GUARD_CHECK

  const wrapper = state.battlers[state.wrappedBy[battlerId]]
  // HasGrappler = the `grappler` ability flag (abilityHooks.json: Grappler, Tangled Tails, Tentalock).
  const hasGrappler =
    !!wrapper && GRAPPLER_ABILITIES.some((ab) => battlerHasAbility(wrapper.mon.abilities, ab, NO_SUPPRESSION))
  const hasBindingBand = grounding?.holdEffectOf(state.wrappedBy[battlerId]) === 'HOLD_EFFECT_BINDING_BAND'
  const divisor = hasGrappler || hasBindingBand ? 6 : 8
  const hpChange = -Math.max(1, Math.trunc(battler.mon.maxHp / divisor))
  const fainted = applyEndTurnHp(state, battlerId, battler, hpChange, dataContext, grounding, unmodelled)
  return { battlerId, effect: 'WRAP', hpChange, fainted }
}

function runBleed(state: BattleState, battlerId: number, battler: BattlerState, dataContext: SimDataContext, grounding?: GroundingContext, unmodelled?: string[]): EndTurnEffectResult | null {
  if (!hasFlag(battler.mon.status1, STATUS1_BLEED) && !isBloodStainAffected(battler)) return null
  if (battler.mon.hp === 0) return null
  if (isMagicGuardProtected(state, battler, dataContext)) return null // MAGIC_GUARD_CHECK

  const hpChange = -Math.max(1, Math.trunc(battler.mon.maxHp / 16))
  const fainted = applyEndTurnHp(state, battlerId, battler, hpChange, dataContext, grounding, unmodelled)
  return { battlerId, effect: 'BLEED', hpChange, fainted }
}

/** ENDTURN_NIGHTMARES, battle_util.c:2608-2622: maxHP / 4 while asleep, otherwise the flag is silently cleared. */
function runNightmare(state: BattleState, battlerId: number, battler: BattlerState, dataContext: SimDataContext, grounding?: GroundingContext, unmodelled?: string[]): EndTurnEffectResult | null {
  if (!hasFlag(battler.mon.status2, STATUS2_NIGHTMARE)) return null
  if (battler.mon.hp === 0) return null
  if (isMagicGuardProtected(state, battler, dataContext)) return null // MAGIC_GUARD_CHECK precedes the sleep check
  if (!hasFlag(battler.mon.status1, STATUS1_SLEEP)) {
    battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_NIGHTMARE)
    return null
  }

  const hpChange = -Math.max(1, Math.trunc(battler.mon.maxHp / 4))
  const fainted = applyEndTurnHp(state, battlerId, battler, hpChange, dataContext, grounding, unmodelled)
  return { battlerId, effect: 'NIGHTMARE', hpChange, fainted }
}

/**
 * ENDTURN_LEECH_SEED, src/battle_util.c:2472-2486 and BattleScript_LeechSeedTurnDrain
 * (data/battle_scripts_1.s:7482-7509).
 */
export function runLeechSeed(
  state: BattleState,
  battlerId: number,
  battler: BattlerState,
  dataContext: SimDataContext,
  unmodelled: string[],
  grounding?: GroundingContext,
): EndTurnEffectResult[] {
  if (!hasFlag(battler.statuses3, STATUS3_LEECHSEED)) return []
  if (battler.mon.hp === 0) return []
  const seederId = battler.statuses3 & STATUS3_LEECHSEED_BATTLER
  const seeder = state.battlers[seederId]
  if (!seeder || seeder.mon.hp === 0) return []
  if (isMagicGuardProtected(state, battler, dataContext)) return [] // REQUIRE_NOT(IsMagicGuardProtected), :2477

  const rawDmg = Math.trunc(battler.mon.maxHp / 8) // :2480
  const dmg = rawDmg === 0 ? 1 : rawDmg // :2481
  const hpDealt = Math.min(battler.mon.hp, dmg) // datahpupdate BS_ATTACKER, :7486-7487

  const seededFainted = applyEndTurnHp(state, battlerId, battler, -hpDealt, dataContext, grounding, unmodelled)
  const results: EndTurnEffectResult[] = [
    {
      battlerId,
      effect: 'LEECH_SEED',
      hpChange: -hpDealt,
      fainted: seededFainted,
    },
  ]

  // BattleScript_LeechSeedTurnDrain:7488: jumpifability BS_ATTACKER, ABILITY_LIQUID_OOZE
  const hasLiquidOoze = battlerHasAbility(battler.mon.abilities, 'ABILITY_LIQUID_OOZE', NO_SUPPRESSION)
  if (hasLiquidOoze) {
    const oozeFainted = applyEndTurnHp(state, seederId, seeder, -hpDealt, dataContext, grounding, unmodelled)
    results.push({
      battlerId: seederId,
      effect: 'LEECH_SEED',
      hpChange: -hpDealt,
      fainted: oozeFainted,
    })
  } else {
    // BattleScript_LeechSeedTurnDrain:7490-7491:
    // jumpifhealingblocked BS_TARGET, BattleScript_LeechSeedHealBlock
    // jumpifstatus BS_TARGET, STATUS1_BLEED, BattleScript_LeechSeedHealBlock
    if (canBattlerHeal(state, seederId, seeder, unmodelled, dataContext)) {
      let healAmount = hpDealt
      // manipulatedamage DMG_BIG_ROOT (battle_script_commands.c:9384-9386, battle_util.c:2369-2376)
      const seederItem = seeder.mon.itemId ? dataContext.item(seeder.mon.itemId) : null
      if (seederItem?.resolvedHoldEffect === 'HOLD_EFFECT_BIG_ROOT') {
        healAmount = Math.trunc((healAmount * 3) / 2)
      }
      if (battlerHasAbility(seeder.mon.abilities, 'ABILITY_ABSORBANT', NO_SUPPRESSION)) {
        healAmount = Math.trunc((healAmount * 3) / 2)
      }
      const prevHp = seeder.mon.hp
      applyEndTurnHp(state, seederId, seeder, healAmount)
      const actualHeal = seeder.mon.hp - prevHp
      if (actualHeal > 0) {
        results.push({
          battlerId: seederId,
          effect: 'LEECH_SEED',
          hpChange: actualHeal,
          fainted: false,
        })
      }
    }
  }

  return results
}

/** Pushes an unmodelled line for a "gapped at runtime" case, but only when its
 * real C condition is actually true for this battler -- see this module's
 * header table. Kept as one small helper so every gap call site reads the
 * same way. */
function gapIf(condition: boolean, unmodelled: string[], message: string): void {
  if (condition) unmodelled.push(message)
}

/**
 * IsBattlerTerrainAffected(battlerId, STATUS_FIELD_TOXIC_TERRAIN), battle_util.c:4901-4925.
 * Checks whether Toxic Terrain is active, the battler is not semi-invulnerable,
 * and either grounded or carries allowTerrainIfAirborne (Toxic Surge).
 */
function isBattlerTerrainAffectedByToxicTerrain(
  state: BattleState,
  battlerId: number,
  battler: BattlerState,
  grounding?: GroundingContext,
): boolean {
  if (!hasFlag(state.field.statuses, STATUS_FIELD_TOXIC_TERRAIN)) return false
  if (grounding?.isCluelessOnField) return false
  if (hasFlag(battler.statuses3, STATUS3_SEMI_INVULNERABLE)) return false
  const gCtx: GroundingContext = grounding ?? {
    holdEffectOf: () => null,
    monotypeChampType: null,
    isCluelessOnField: false,
    attackerHasMoldBreaker: false,
  }
  if (isBattlerGrounded(state, battlerId, { ...gCtx, attackerHasMoldBreaker: false })) return true
  return battlerHasAbility(battler.mon.abilities, 'ABILITY_TOXIC_SURGE', NO_SUPPRESSION)
}

export const NO_GROUNDING: GroundingContext = { holdEffectOf: () => null, monotypeChampType: null, isCluelessOnField: false, attackerHasMoldBreaker: false }

export interface EndTurnDeps {
  grounding?: GroundingContext
  statStageRatios?: [number, number][]
  /** `gChosenMoveByBattler[]` (battle_main.c:218), indexed by battler id: the move each battler chose this turn, null when it chose
   * no move (a switch, or no action). The C clears it only after the end-turn phase (battle_main.c:3517-3520), so it is still set
   * here; the sim has no such field, so the turn loop supplies it. Absent means "no battler chose a move". */
  chosenMoveByBattler?: readonly (string | null)[]
  /** moveEffects.ts's `consumeBerryWithOverride`, injected by the turn loop instead of
   * imported: moveEffects already imports this module (canBattlerHeal), so importing it
   * back would close an import cycle. Cud Chew and Craving both run BattleScript_CudChew,
   * whose `consumeberry BS_ATTACKER, TRUE` is that function with restoreItem = TRUE.
   * When absent, the two abilities still set their state and temporary item (as the C
   * does before the script runs) but report the consumeberry itself as unapplied. */
  consumeBerryWithOverride?: (
    state: BattleState,
    attackerId: number,
    battlerId: number,
    moveId: string,
    unmodelled: string[],
    statChanges: StatChangeOutcome[],
    restoreItem: boolean,
  ) => void
}

/** An ability heal at end of turn: the shared tail of the ported abilities below. */
function healEndTurn(state: BattleState, battlerId: number, battler: BattlerState, amount: number, results: EndTurnEffectResult[]): void {
  const prevHp = battler.mon.hp
  applyEndTurnHp(state, battlerId, battler, amount)
  const actualHeal = battler.mon.hp - prevHp
  if (actualHeal > 0) {
    results.push({ battlerId, effect: 'ABILITY', hpChange: actualHeal, fainted: false })
  }
}

/** AbilityHealMonStatus, battle_util.c:4036-4057: clears every primary status and Nightmare. */
function healMonStatus(state: BattleState, battlerId: number, battler: BattlerState): boolean {
  if (!hasFlag(battler.mon.status1, STATUS1_ANY)) return false
  battler.mon.status1 = 0
  battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_NIGHTMARE)
  const partySlot = state.sides[battlerId & 1].party[battler.partyIndex]
  if (partySlot) partySlot.status1 = 0
  return true
}

/** GetAbilityState, battle_util.c:3974-3980: gVolatileStructs[battler].abilityState[GetAbilityIndex(battler, ability)] (0 when the battler lacks the ability). */
export function getAbilityStateOf(battler: BattlerState, abilityId: string): number {
  const slot = findAbilitySlot(battler.mon.abilities, abilityId)
  return slot === -1 ? 0 : (battler.volatiles.abilityState[slot] ?? 0)
}

/** SetAbilityState, battle_util.c:3984-3990. */
export function setAbilityStateOf(battler: BattlerState, abilityId: string, value: number): void {
  const slot = findAbilitySlot(battler.mon.abilities, abilityId)
  if (slot !== -1) battler.volatiles.abilityState[slot] = value
}

/** `CudChewState` (include/battle_util.h:125-131) is `{ itemId, setThisTurn:1, activating:1 }`.
 * The sim keeps `itemId` in `battler.cudChewItem` (a stable item id, since abilityState is a
 * number) and the two flags in the Cud Chew ability slot: bit0 setThisTurn, bit1 activating --
 * exactly the C bit order. moveEffects.ts's setCudChew reads and writes these too. */
export const CUD_CHEW_SET_THIS_TURN = 1 << 0
export const CUD_CHEW_ACTIVATING = 1 << 1

/** SetOncePerTurnAbilityCounter, battle_util.c:1709-1715 (switchInAbility.ts has the same write, but imports this module). */
function setOncePerTurnTrigger(battler: BattlerState, abilityId: string, value: number): void {
  const slot = findAbilitySlot(battler.mon.abilities, abilityId)
  if (slot !== -1) battler.turn.turnAbilityTriggers[slot] = value
}

/** `Type` enum order, include/constants/pokemon.h:30-52 (NUMBER_OF_MON_TYPES is its length). */
const TYPE_NAMES_BY_ID = [
  'NORMAL', 'FIGHTING', 'FLYING', 'POISON', 'GROUND', 'ROCK', 'BUG', 'GHOST', 'STEEL', 'MYSTERY',
  'FIRE', 'WATER', 'GRASS', 'ELECTRIC', 'PSYCHIC', 'ICE', 'DRAGON', 'DARK', 'FAIRY', 'STELLAR',
] as const

/** `sCravingBerryTable` (src/abilities.cc:7213-7224), index = `Random() % 10`. */
export const CRAVING_BERRY_TABLE = [
  'ITEM_LUM_BERRY', 'ITEM_SITRUS_BERRY', 'ITEM_FIGY_BERRY', 'ITEM_LIECHI_BERRY', 'ITEM_GANLON_BERRY',
  'ITEM_SALAC_BERRY', 'ITEM_PETAYA_BERRY', 'ITEM_APICOT_BERRY', 'ITEM_LANSAT_BERRY', 'ITEM_STARF_BERRY',
] as const

/** `figyAlternatives` (src/abilities.cc:7226-7227), index = `Random() % 5`, drawn only for Figy. */
export const FIGY_ALTERNATIVES = [
  'ITEM_FIGY_BERRY', 'ITEM_WIKI_BERRY', 'ITEM_MAGO_BERRY', 'ITEM_AGUAV_BERRY', 'ITEM_IAPAPA_BERRY',
] as const

/** StrikeoutState (include/battle_util.h:139-144): four u8s, counter1 / counter2 / damagedBy1 / damagedBy2, packed low byte first into the slot's abilityState. */
export interface StrikeoutState {
  counter1: number
  counter2: number
  damagedBy1: number
  damagedBy2: number
}

export function unpackStrikeoutState(packed: number): StrikeoutState {
  return { counter1: packed & 0xff, counter2: (packed >>> 8) & 0xff, damagedBy1: (packed >>> 16) & 0xff, damagedBy2: (packed >>> 24) & 0xff }
}

export function packStrikeoutState(s: StrikeoutState): number {
  return (s.counter1 | (s.counter2 << 8) | (s.damagedBy1 << 16) | (s.damagedBy2 << 24)) >>> 0
}

/** StrikeoutClearFlags, src/abilities.cc:11082-11095: `clearFor` is a battler id; 0 and 1 map to the "1" half, anything else to the "2" half. */
export function strikeoutClearFlags(battler: BattlerState, abilityId: string, clearFor: number): void {
  const s = unpackStrikeoutState(getAbilityStateOf(battler, abilityId))
  if (clearFor === 0 || clearFor === 1) {
    s.damagedBy1 = 0
    s.counter1 = 0
  } else {
    s.damagedBy2 = 0
    s.counter2 = 0
  }
  setAbilityStateOf(battler, abilityId, packStrikeoutState(s))
}

/** Strikeout's onDefender (src/abilities.cc:11143-11155, `attacker == 0 || attacker == 1` selects damagedBy1), after its own side checks. */
export function strikeoutMarkDamagedBy(battler: BattlerState, abilityId: string, attackerId: number): void {
  const s = unpackStrikeoutState(getAbilityStateOf(battler, abilityId))
  if (attackerId === 0 || attackerId === 1) s.damagedBy1 = 1
  else s.damagedBy2 = 1
  setAbilityStateOf(battler, abilityId, packStrikeoutState(s))
}

/** `IsAbilityOnField(ability) - 1`, battle_util.c:4803-4811: the lowest-numbered alive holder, or -1. */
function firstFieldHolder(state: BattleState, abilityId: string, dataContext: SimDataContext): number {
  for (let i = 0; i < state.battlersCount; i++) {
    const holder = state.battlers[i]
    if (!holder || holder.mon.hp === 0) continue
    if (battlerHasSimAbility(state, holder, abilityId, true, i, false, dataContext)) return i
  }
  return -1
}

/** VARIOUS_HP_FRACTION_TO_DAMAGE, battle_script_commands.c:9017-9022: maxHP / fraction, capped at the current hp, minimum 1. */
function hpFractionToDamage(battler: BattlerState, fraction: number): number {
  let damage = Math.trunc(battler.mon.maxHp / fraction)
  if (damage > battler.mon.hp) damage = battler.mon.hp
  return damage === 0 ? 1 : damage
}

/**
 * Life Steal / Soul Tap's shared body (src/abilities.cc:9101-9114, :9959-9973): every alive, non-Magic-Guard opposing battler runs
 * BattleScript_AbilityDrainsHp (data/battle_scripts_1.s:3257-3266) with the holder as gStackBattler1 and the foe as gStackBattler2 --
 * the foe loses maxHP / 10, then BattleScript_AbsorbLeech (:3293-3335) heals the holder by that amount (or damages it, under Liquid Ooze).
 */
function abilityDrainsHp(
  state: BattleState,
  holderId: number,
  holder: BattlerState,
  unmodelled: string[],
  results: EndTurnEffectResult[],
  dataContext: SimDataContext,
  grounding?: GroundingContext,
): void {
  for (let targetId = (holderId & 1) ^ 1; targetId < state.battlersCount; targetId += 2) {
    const target = state.battlers[targetId]
    if (!target || target.mon.hp === 0) continue // FILTER(IsBattlerAlive(target))
    if (isMagicGuardProtected(state, target, dataContext)) continue // FILTER_NOT(IsMagicGuardProtected(target))

    const damage = hpFractionToDamage(target, 10) // hpfractiontodamage BS_STACK_2, 10
    const targetFainted = applyEndTurnHp(state, targetId, target, -damage, dataContext, grounding, unmodelled) // datahpupdate BS_TARGET
    results.push({ battlerId: targetId, effect: 'ABILITY', hpChange: -damage, fainted: targetFainted })

    // BattleScript_AbsorbLeech_Test (:3298-3308), BattleScript_AbsorbLiquidOoze (:3318-3323), BattleScript_AbsorbUpdateHp (:3324-3329)
    if (battlerHasAbility(target.mon.abilities, 'ABILITY_LIQUID_OOZE', NO_SUPPRESSION)) {
      const prevHp = holder.mon.hp
      const holderFainted = applyEndTurnHp(state, holderId, holder, -damage, dataContext, grounding, unmodelled)
      results.push({ battlerId: holderId, effect: 'ABILITY', hpChange: holder.mon.hp - prevHp, fainted: holderFainted })
      continue
    }
    if (!canBattlerHeal(state, holderId, holder, unmodelled, dataContext)) continue // jumpifhealingblocked + jumpifstatus STATUS1_BLEED

    // BattleScript_AbsorbLeech_Test's Soul Linker jumps (:3304-3305) land on
    // BattleScript_AbsorbSoulLinker (:3309-3317): call BattleScript_AbsorbUpdateHp (the holder heals
    // `damage`), then `healthbarupdate BS_TARGET; datahpupdate BS_TARGET` with the same still-negative
    // gBattleMoveDamage (Cmd_datahpupdate, battle_script_commands.c:1908-1911: hp goes up, clamped to
    // maxHP), so the target heals the identical amount. Big Root / Absorbant are NOT re-applied -- the C
    // reuses the stored value. Step 5 `jumpifabsent BS_TARGET` (:3303; VARIOUS_JUMP_IF_ABSENT ->
    // !IsBattlerAlive, battle_script_commands.c:6769-6772) skips the branch for a target this tick just
    // fainted, and jumps to BattleScript_AbsorbLeech_SkipSoulLinker, which still heals the holder.
    // The trailing `manipulatedamage DMG_CHANGE_SIGN` (:3317) has no consumer: there is no MOVEEND at
    // end of turn, so no further hit lands on the holder.
    const soulLinkerActive =
      isBattlerAlive(state, targetId) &&
      (battlerHasAbility(holder.mon.abilities, 'ABILITY_SOUL_LINKER', NO_SUPPRESSION) ||
        battlerHasAbility(target.mon.abilities, 'ABILITY_SOUL_LINKER', NO_SUPPRESSION))
    if (holder.mon.hp > 0) healEndTurn(state, holderId, holder, damage, results)
    if (soulLinkerActive) {
      const prevHp = target.mon.hp
      applyEndTurnHp(state, targetId, target, damage)
      const actualHeal = target.mon.hp - prevHp
      if (actualHeal > 0) {
        results.push({ battlerId: targetId, effect: 'ABILITY', hpChange: actualHeal, fainted: false })
      }
    }
  }
}

/**
 * ENDTURN_ABILITIES, battle_util.c:2452-2459 -> AbilityBattleEffects(ABILITYEFFECT_ENDTURN, ...)
 * (:4397-4399) -> HandleEndTurnAbility (:9213-9239).
 * Slot order: walks numPossibleAbilities down to 0, visiting slot 3 (innates[2]),
 * slot 2 (innates[1]), slot 1 (innates[0]), then slot 0 (chosen ability).
 * Skips fainted battlers (IsBattlerAlive, :9217) and suppressed abilities (IsSuppressed, :9233).
 */
function runEndTurnAbilities(
  state: BattleState,
  battlerId: number,
  battler: BattlerState,
  dataContext: SimDataContext,
  deps: EndTurnDeps | undefined,
  unmodelled: string[],
): EndTurnEffectResult[] {
  const results: EndTurnEffectResult[] = []

  /** BattleScript_CudChew (data/battle_scripts_1.s:1016-1021): sBERRY_OVERRIDE on,
   * `consumeberry BS_ATTACKER, TRUE`, override off. VARIOUS_CONSUME_BERRY (:8024-8041)
   * with restoreItem = TRUE hands the parked item back only when the berry effect did
   * not fire, so a fired effect leaves changedItems set for the next MOVEEND_CHANGED_ITEMS
   * (:4656-4665); the end-turn phase runs no MOVEEND, and the sim has no equivalent, so
   * that deferred restore is reported rather than invented. */
  const cudChewScript = (abilityId: string): void => {
    const statChanges: StatChangeOutcome[] = []
    const prevHp = battler.mon.hp
    if (deps?.consumeBerryWithOverride) {
      // gCurrentMove is not kept across the end-turn phase (same note as the Chokehold family
      // below), so MOVE_UNSET -- the 0xFFFF "no move" sentinel -- is the only honest value.
      deps.consumeBerryWithOverride(state, battlerId, battlerId, MOVE_UNSET, unmodelled, statChanges, true)
    } else {
      unmodelled.push(
        `battler ${battlerId}: ${abilityId}'s consumeberry (VARIOUS_CONSUME_BERRY, battle_script_commands.c:8024-8041) is not applied -- no consumeBerryWithOverride was injected`,
      )
    }
    if (battler.mon.hp !== prevHp) {
      results.push({ battlerId, effect: 'ABILITY', hpChange: battler.mon.hp - prevHp, fainted: battler.mon.hp === 0 })
    }
    gapIf(
      battler.changedItem != null,
      unmodelled,
      `battler ${battlerId}: ${abilityId}'s consumeberry restore is deferred to MOVEEND_CHANGED_ITEMS (battle_script_commands.c:4656-4665), which the sim does not run at end of turn; changedItems stays set`,
    )
  }

  const { ability, innates } = battler.mon.abilities
  const slots: readonly (string | null)[] = [
    innates[2] ?? null,
    innates[1] ?? null,
    innates[0] ?? null,
    ability,
  ]

  for (const slotAbility of slots) {
    if (slotAbility === null) continue
    if (battler.mon.hp === 0) break // IsBattlerAlive check, :9217
    if (isSimAbilitySuppressed(state, battler, slotAbility, false, battlerId, false, dataContext)) continue // IsSuppressed check, :9233

    switch (slotAbility) {
      case 'ABILITY_SPEED_BOOST':
      case 'ABILITY_MAXIMUM_ACCELERATION': {
        // src/abilities.cc:515-524, 8419
        if (battler.volatiles.isFirstTurn !== 2) {
          changeStatBuffs(
            state,
            battlerId,
            battlerId,
            battlerId,
            1,
            STAT_SPEED,
            MOVE_EFFECT_AFFECTS_USER,
            false,
            { dataContext, grounding: deps?.grounding },
            unmodelled,
          )
        }
        break
      }

      case 'ABILITY_RAIN_DISH': {
        // src/abilities.cc:1063-1074
        if (
          battler.mon.hp !== battler.mon.maxHp &&
          canBattlerHeal(state, battlerId, battler, unmodelled, dataContext) &&
          battler.volatiles.isFirstTurn !== 2 &&
          isBattlerWeatherAffected(state, battlerId, WEATHER_RAIN_ANY, { dataContext, grounding: deps?.grounding })
        ) {
          const heal = Math.max(1, Math.trunc(battler.mon.maxHp / 8))
          const prevHp = battler.mon.hp
          applyEndTurnHp(state, battlerId, battler, heal)
          const actualHeal = battler.mon.hp - prevHp
          if (actualHeal > 0) {
            results.push({ battlerId, effect: 'ABILITY', hpChange: actualHeal, fainted: false })
          }
        }
        break
      }

      case 'ABILITY_ICE_BODY':
      case 'ABILITY_SUNDAE': {
        // src/abilities.cc:1778-1789, 11284
        if (
          battler.mon.hp !== battler.mon.maxHp &&
          canBattlerHeal(state, battlerId, battler, unmodelled, dataContext) &&
          battler.volatiles.isFirstTurn !== 2 &&
          isBattlerWeatherAffected(state, battlerId, WEATHER_HAIL_ANY, { dataContext, grounding: deps?.grounding })
        ) {
          const heal = Math.max(1, Math.trunc(battler.mon.maxHp / 8))
          const prevHp = battler.mon.hp
          applyEndTurnHp(state, battlerId, battler, heal)
          const actualHeal = battler.mon.hp - prevHp
          if (actualHeal > 0) {
            results.push({ battlerId, effect: 'ABILITY', hpChange: actualHeal, fainted: false })
          }
        }
        break
      }

      case 'ABILITY_DRY_SKIN': {
        // src/abilities.cc:1498-1510
        if (
          isBattlerWeatherAffected(state, battlerId, WEATHER_SUN_ANY, { dataContext, grounding: deps?.grounding }) &&
          !isMagicGuardProtected(state, battler, dataContext)
        ) {
          const dmg = Math.max(1, Math.trunc(battler.mon.maxHp / 8))
          const prevHp = battler.mon.hp
          const fainted = applyEndTurnHp(state, battlerId, battler, -dmg, dataContext, deps?.grounding, unmodelled)
          results.push({ battlerId, effect: 'ABILITY', hpChange: battler.mon.hp - prevHp, fainted })
        } else if (
          battler.mon.hp !== battler.mon.maxHp &&
          canBattlerHeal(state, battlerId, battler, unmodelled, dataContext) &&
          battler.volatiles.isFirstTurn !== 2 &&
          isBattlerWeatherAffected(state, battlerId, WEATHER_RAIN_ANY, { dataContext, grounding: deps?.grounding })
        ) {
          const heal = Math.max(1, Math.trunc(battler.mon.maxHp / 8))
          const prevHp = battler.mon.hp
          applyEndTurnHp(state, battlerId, battler, heal)
          const actualHeal = battler.mon.hp - prevHp
          if (actualHeal > 0) {
            results.push({ battlerId, effect: 'ABILITY', hpChange: actualHeal, fainted: false })
          }
        }
        break
      }

      case 'ABILITY_HYDRATION':
      case 'ABILITY_PURIFYING_WATERS': {
        // src/abilities.cc:1549-1558, 6459
        if (
          isBattlerWeatherAffected(state, battlerId, WEATHER_RAIN_ANY, { dataContext, grounding: deps?.grounding }) &&
          hasFlag(battler.mon.status1, STATUS1_ANY)
        ) {
          battler.mon.status1 = 0
          battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_NIGHTMARE)
          const partySlot = state.sides[battlerId & 1].party[battler.partyIndex]
          if (partySlot) partySlot.status1 = 0
        }
        break
      }

      case 'ABILITY_SHED_SKIN':
      case 'ABILITY_PATTERN_CHANGE':
      case 'ABILITY_WONDER_SCALE': {
        // src/abilities.cc:1278-1287, 8301, 10024
        // RNG: Random() % 100 < 30 drawn first in exact C order
        const roll = state.rng.random16()
        if (roll % 100 < 30) {
          if (hasFlag(battler.mon.status1, STATUS1_ANY)) {
            battler.mon.status1 = 0
            battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_NIGHTMARE)
            const partySlot = state.sides[battlerId & 1].party[battler.partyIndex]
            if (partySlot) partySlot.status1 = 0
          }
        }
        break
      }

      case 'ABILITY_SELF_SUFFICIENT':
      case 'ABILITY_SELF_REPAIR':
      case 'ABILITY_APPLE_PIE':
      case 'ABILITY_DUNE_VEIL': {
        // src/abilities.cc:4041-4054, 5294, 8878, 10960
        if (
          battler.mon.hp !== battler.mon.maxHp &&
          canBattlerHeal(state, battlerId, battler, unmodelled, dataContext) &&
          battler.volatiles.isFirstTurn !== 2
        ) {
          const heal = Math.max(1, Math.trunc(battler.mon.maxHp / 16))
          const prevHp = battler.mon.hp
          applyEndTurnHp(state, battlerId, battler, heal)
          const actualHeal = battler.mon.hp - prevHp
          if (actualHeal > 0) {
            results.push({ battlerId, effect: 'ABILITY', hpChange: actualHeal, fainted: false })
          }
        }
        break
      }

      case 'ABILITY_POISON_ABSORB': {
        // src/abilities.cc:4438-4449
        if (
          battler.mon.hp !== battler.mon.maxHp &&
          canBattlerHeal(state, battlerId, battler, unmodelled, dataContext) &&
          battler.volatiles.isFirstTurn !== 2 &&
          isBattlerTerrainAffectedByToxicTerrain(state, battlerId, battler, deps?.grounding)
        ) {
          const heal = Math.max(1, Math.trunc(battler.mon.maxHp / 8))
          const prevHp = battler.mon.hp
          applyEndTurnHp(state, battlerId, battler, heal)
          const actualHeal = battler.mon.hp - prevHp
          if (actualHeal > 0) {
            results.push({ battlerId, effect: 'ABILITY', hpChange: actualHeal, fainted: false })
          }
        }
        break
      }

      case 'ABILITY_SWEET_DREAMS': {
        // src/abilities.cc:4288-4300: maxHP / 8 while asleep or Comatose
        const asleep = hasFlag(battler.mon.status1, STATUS1_SLEEP) || battlerHasAbility(battler.mon.abilities, 'ABILITY_COMATOSE', NO_SUPPRESSION)
        if (battler.mon.hp !== battler.mon.maxHp && canBattlerHeal(state, battlerId, battler, unmodelled, dataContext) && asleep) {
          healEndTurn(state, battlerId, battler, Math.max(1, Math.trunc(battler.mon.maxHp / 8)), results)
        }
        break
      }

      case 'ABILITY_PEACEFUL_SLUMBER': {
        // src/abilities.cc:6341-6347: Sweet Dreams' hook (:4288-4300, maxHP / 8 while asleep or Comatose); when it declines, Self Sufficient's
        // (:4041-4054, maxHP / 16, not on the first turn). When Sweet Dreams ran, gBattleMoveDamage -= maxHP / 16 makes it an extra 1/16.
        if (battler.mon.hp === battler.mon.maxHp || !canBattlerHeal(state, battlerId, battler, unmodelled, dataContext)) break // both hooks open with these two CHECKs
        const asleep = hasFlag(battler.mon.status1, STATUS1_SLEEP) || battlerHasAbility(battler.mon.abilities, 'ABILITY_COMATOSE', NO_SUPPRESSION)
        if (asleep) {
          const sweetDreams = Math.max(1, Math.trunc(battler.mon.maxHp / 8))
          healEndTurn(state, battlerId, battler, sweetDreams + Math.trunc(battler.mon.maxHp / 16), results)
        } else if (battler.volatiles.isFirstTurn !== 2) {
          healEndTurn(state, battlerId, battler, Math.max(1, Math.trunc(battler.mon.maxHp / 16)), results)
        }
        break
      }

      case 'ABILITY_PEACEFUL_REST':
      case 'ABILITY_WHITE_NOISE': {
        // src/abilities.cc (Impl<PEACEFUL_REST>.onEndTurn), BattleScript_RainDishActivates: maxHP / 8 in fog
        if (
          battler.mon.hp !== battler.mon.maxHp &&
          canBattlerHeal(state, battlerId, battler, unmodelled, dataContext) &&
          battler.volatiles.isFirstTurn !== 2 &&
          isBattlerWeatherAffected(state, battlerId, WEATHER_FOG_ANY, { dataContext, grounding: deps?.grounding })
        ) {
          healEndTurn(state, battlerId, battler, Math.max(1, Math.trunc(battler.mon.maxHp / 8)), results)
        }
        break
      }

      case 'ABILITY_CELESTIAL_BLESSING':
      case 'ABILITY_ETERNAL_BLESSING': {
        // Impl<CELESTIAL_BLESSING>.onEndTurn, BattleScript_SelfSufficientActivates: maxHP / 12 on Misty Terrain
        if (
          battler.mon.hp !== battler.mon.maxHp &&
          canBattlerHeal(state, battlerId, battler, unmodelled, dataContext) &&
          battler.volatiles.isFirstTurn !== 2 &&
          isBattlerTerrainAffected(state, battlerId, STATUS_FIELD_MISTY_TERRAIN, { dataContext, grounding: deps?.grounding ?? NO_GROUNDING })
        ) {
          healEndTurn(state, battlerId, battler, Math.max(1, Math.trunc(battler.mon.maxHp / 12)), results)
        }
        break
      }

      case 'ABILITY_LEAF_GUARD': {
        // Impl<LEAF_GUARD>.onEndTurn: sun -> AbilityHealMonStatus (battle_util.c:4036-4057)
        if (isBattlerWeatherAffected(state, battlerId, WEATHER_SUN_ANY, { dataContext, grounding: deps?.grounding })) {
          healMonStatus(state, battlerId, battler)
        }
        break
      }

      case 'ABILITY_HEALER':
      case 'ABILITY_CARETAKER': {
        // Impl<HEALER>.onEndTurn: Random() % 100 < 30, then the partner (none in singles) or the battler itself
        if (state.rng.random16() % 100 < 30) healMonStatus(state, battlerId, battler)
        break
      }

      case 'ABILITY_HARVEST':
      case 'ABILITY_SUNS_BOUNTY':
      case 'ABILITY_BIG_LEAVES': {
        // Impl<HARVEST>.onEndTurn (abilities.cc:2029-2036) (Sun's Bounty / Big Leaves are Harvest | Leaf Guard):
        // CHECK_NOT(item), CHECK_NOT(changedItems[battler]), CHECK(berry), CHECK(sun || Random() % 2).
        // A parked changedItem means the berry effect is still waiting on MOVEEND_CHANGED_ITEMS, so no restore
        // and no 50% draw.
        const used = battler.usedHeldItem
        if (!battler.mon.itemId && !battler.changedItem && used && dataContext.item(used)?.grouping === 'POCKET_BERRIES') {
          if (isBattlerWeatherAffected(state, battlerId, WEATHER_SUN_ANY, { dataContext, grounding: deps?.grounding }) || state.rng.random16() % 2) {
            battler.mon.itemId = used
            battler.usedHeldItem = null
          }
        }
        if (slotAbility !== 'ABILITY_HARVEST' && isBattlerWeatherAffected(state, battlerId, WEATHER_SUN_ANY, { dataContext, grounding: deps?.grounding })) {
          healMonStatus(state, battlerId, battler)
        }
        break
      }

      case 'ABILITY_BAD_DREAMS': {
        // BattleScript_BadDreamsActivates / Cmd_trygetbaddreamstarget (battle_script_commands.c:13072-13089): every sleeping or Comatose
        // foe loses maxHP / 4 unless it has Sweet Dreams or Peaceful Slumber; Magic Guard skips the damage.
        for (const target of state.battlers) {
          if (!target || (target.id & 1) === (battlerId & 1) || target.mon.hp === 0) continue
          const dreaming = hasFlag(target.mon.status1, STATUS1_SLEEP) || battlerHasAbility(target.mon.abilities, 'ABILITY_COMATOSE', NO_SUPPRESSION)
          if (!dreaming) continue
          if (
            battlerHasAbility(target.mon.abilities, 'ABILITY_SWEET_DREAMS', NO_SUPPRESSION) ||
            battlerHasAbility(target.mon.abilities, 'ABILITY_PEACEFUL_SLUMBER', NO_SUPPRESSION)
          ) {
            continue
          }
          if (isMagicGuardProtected(state, target, dataContext)) continue
          const dmg = Math.max(1, Math.trunc(target.mon.maxHp / 4))
          const fainted = applyEndTurnHp(state, target.id, target, -dmg, dataContext, deps?.grounding, unmodelled)
          results.push({ battlerId: target.id, effect: 'ABILITY', hpChange: -dmg, fainted })
        }
        break
      }

      case 'ABILITY_ACID_REFLUX': {
        // src/abilities.cc:12253-12258: the once-per-turn counter takes over the live state so a second attack queued later in the
        // end-turn phase is still suppressed. The state was set by Acid Reflux's onReactive (statBuffs.ts, :12260-12276), and
        // `turnAbilityTriggers` is rebuilt from scratch every turn by createTurnState (turn.ts), so the counter only lasts
        // this turn -- exactly the C's `gTurnStructs[battler].turnAbilityTriggers[]` lifetime.
        setOncePerTurnTrigger(battler, slotAbility, getAbilityStateOf(battler, slotAbility))
        setAbilityStateOf(battler, slotAbility, 0)
        break
      }

      case 'ABILITY_BLOOD_PRICE': {
        // src/abilities.cc:6783-6794, BattleScript_AbilitySelfDamage (data/battle_scripts_1.s:9597-9604)
        const lastMove = battler.lastResultingMove
        if (!lastMove || lastMove === MOVE_UNSET) break // CHECK(gLastResultingMoves[battler]), CHECK(!= 0xFFFF)
        const lastMoveData = dataContext.move(lastMove)
        if (!lastMoveData) {
          unmodelled.push(`battler ${battlerId}: Blood Price's IS_MOVE_STATUS(${lastMove}) (abilities.cc:6786) could not be evaluated: move data is unavailable`)
          break
        }
        if (lastMoveData.split === 'STATUS') break // CHECK_NOT(IS_MOVE_STATUS(...))
        if (isMagicGuardProtected(state, battler, dataContext)) break
        const dmg = Math.max(1, Math.trunc(battler.mon.maxHp / 10)) // :6790-6791
        const prevHp = battler.mon.hp
        const fainted = applyEndTurnHp(state, battlerId, battler, -dmg, dataContext, deps?.grounding, unmodelled)
        results.push({ battlerId, effect: 'ABILITY', hpChange: battler.mon.hp - prevHp, fainted })
        break
      }

      case 'ABILITY_SERPENT_BIND':
      case 'ABILITY_TENTALOCK':
      case 'ABILITY_CHOKEHOLD': {
        // Impl<ABILITY_SERPENT_BIND>.onEndTurn, src/abilities.cc:12008-12024 (Tentalock :12080, Chokehold :12087 alias it).
        for (let i = state.battlersCount - 1; i >= 0; i--) {
          const wrapped = state.battlers[i]
          if (!wrapped) continue
          if (!hasFlag(wrapped.mon.status2, STATUS2_WRAPPED)) continue
          if (state.wrappedBy[i] !== battlerId) continue
          if (!canLowerStatOrMirrorArmor(state, i, STAT_SPEED, dataContext)) continue
          // AbilityStatusEffectSafe(MOVE_EFFECT_SPD_MINUS_1, battler, i) (:277-284) -> SetMoveEffect (battle_script_commands.c:2765-2781):
          // ChangeStatBuffsImplicit(-1, STAT_SPEED, affectsUser(0) | STAT_BUFF_UPDATE_MOVE_EFFECT |
          // (mirrorArmorReflected ? STAT_BUFF_ALLOW_PTR : 0), gBattlescriptCurrInstr), where mirrorArmorReflected is
          // HasMirrorArmor(gBattlerTarget) at SetMoveEffect's entry (:2314). ChangeStatBuffs now reflects through its
          // Mirror-Armor branch (:9811-9826) instead of gapping it; ALLOW_PTR picks the unconditional call shape.
          // Shield Dust is skipped because HITMARKER_IGNORE_SAFEGUARD is set (:2348). The Sheer Force / substitute (:2388)
          // / Mist / Protect checks there read gCurrentMove, which the sim does not keep across the end-turn phase.
          gapIf(
            hasFlag(wrapped.mon.status2, STATUS2_SUBSTITUTE),
            unmodelled,
            `battler ${battlerId}: ${slotAbility}'s Speed drop on battler ${i} is applied without SetMoveEffect's DoesSubstituteBlockMove(gCurrentMove) (battle_script_commands.c:2388); gCurrentMove is not kept across the end-turn phase`,
          )
          const wrappedHasMirrorArmor = hasMirrorArmor(state, wrapped, battlerId, false, dataContext)
          const res = changeStatBuffsImplicit(
            state,
            battlerId,
            i,
            -1,
            STAT_SPEED,
            STAT_BUFF_UPDATE_MOVE_EFFECT | (wrappedHasMirrorArmor ? STAT_BUFF_ALLOW_PTR : 0),
            true,
            { dataContext, grounding: deps?.grounding },
            unmodelled,
          )
          // BattleScript_StatDown prints gStatDownStringIds[B_MSG_DEFENDER_STAT_FELL] = STRINGID_DEFENDERSSTATFELL
          // (data/battle_scripts_1.s:3717-3721, src/battle_message.c:2260-2266); PrepareStringBattle runs the
          // onStatLowered dispatch for that string when changedStatsBattlerId is on the other side
          // (src/battle_util.c:1222-1255). changedStatsBattlerId is gBattlerAttacker, which
          // BattleScript_AbilityStatusEffectSafe copies from gStackBattler1 = the ability holder
          // (abilities.cc:12004-12026, data/battle_scripts_1.s:10588-10594).
          if (res.multistringChooser === B_MSG_DEFENDER_STAT_FELL && (battlerId & 1) !== (i & 1)) {
            dispatchOnStatLowered(state, i, battlerId, { dataContext, grounding: deps?.grounding }, unmodelled)
          }
        }
        break
      }

      case 'ABILITY_SAP_TRAP': {
        // src/abilities.cc:11390-11411: Speed -1 on BATTLE_OPPOSITE(battler), then on its partner, each only if alive and CanLowerStat.
        // AbilityStatusEffectSafe(MOVE_EFFECT_SPD_MINUS_1, battler, target) (:277-284) is applied as in the Chokehold family above.
        for (const targetId of [battlerId ^ 1, battlerId ^ 3]) {
          const target = state.battlers[targetId]
          if (!target || target.mon.hp === 0) continue // IsBattlerAlive(target)
          if (!canLowerStat(state, targetId, STAT_SPEED, dataContext)) continue
          gapIf(
            hasFlag(target.mon.status2, STATUS2_SUBSTITUTE),
            unmodelled,
            `battler ${battlerId}: ${slotAbility}'s Speed drop on battler ${targetId} is applied without SetMoveEffect's DoesSubstituteBlockMove(gCurrentMove) (battle_script_commands.c:2388); gCurrentMove is not kept across the end-turn phase`,
          )
          // Same SetMoveEffect flag shape as Serpent Bind above (:2773-2776): UPDATE_MOVE_EFFECT plus
          // ALLOW_PTR when the target holds Mirror Armor, so ChangeStatBuffs reflects the drop.
          const res = changeStatBuffsImplicit(
            state,
            battlerId,
            targetId,
            -1,
            STAT_SPEED,
            STAT_BUFF_UPDATE_MOVE_EFFECT | (hasMirrorArmor(state, target, battlerId, false, dataContext) ? STAT_BUFF_ALLOW_PTR : 0),
            true,
            { dataContext, grounding: deps?.grounding },
            unmodelled,
          )
          // Same DEFENDERSSTATFELL path as Serpent Bind above: AbilityStatusEffectSafe(MOVE_EFFECT_SPD_MINUS_1,
          // battler, target) at abilities.cc:11390-11411 makes the holder gBattlerAttacker and the target
          // gBattlerTarget (data/battle_scripts_1.s:10588-10594).
          if (res.multistringChooser === B_MSG_DEFENDER_STAT_FELL && (battlerId & 1) !== (targetId & 1)) {
            dispatchOnStatLowered(state, targetId, battlerId, { dataContext, grounding: deps?.grounding }, unmodelled)
          }
        }
        break
      }

      case 'ABILITY_FLAME_COAT':
      case 'ABILITY_FUNERAL_PYRE': {
        // src/abilities.cc:9480-9495 (Flame Coat) / :8260-8274 (Funeral Pyre); BattleScript_FireCoatDamage (maxHP / 8) and
        // BattleScript_FuneralPyreDamage (maxHP / 4), data/battle_scripts_1.s:8629-8651, both ending in BattleScript_DoTurnDmg.
        // CHECK(IsAbilityOnField(ability) - 1 == battler): only the lowest-numbered alive holder runs the hook (battle_util.c:4803-4811).
        let firstHolder = -1
        for (let i = 0; i < state.battlersCount; i++) {
          const holder = state.battlers[i]
          if (!holder || holder.mon.hp === 0) continue
          if (battlerHasSimAbility(state, holder, slotAbility, true, i, false, dataContext)) {
            firstHolder = i
            break
          }
        }
        if (firstHolder !== battlerId) break
        const flameCoat = slotAbility === 'ABILITY_FLAME_COAT'
        for (let targetId = 0; targetId < state.battlersCount; targetId++) {
          const target = state.battlers[targetId]
          if (!target || target.mon.hp === 0) continue // FILTER(IsBattlerAlive(target))
          if (flameCoat ? target.mon.types.includes('FIRE') : target.mon.types.includes('GHOST') || target.mon.types.includes('DARK')) continue
          if (isMagicGuardProtected(state, target, dataContext)) continue
          if (flameCoat && battlerHasSimAbility(state, target, 'ABILITY_FLARE_BOOST', true, targetId, false, dataContext)) continue
          const dmg = hpFractionToDamage(target, flameCoat ? 8 : 4)
          const fainted = applyEndTurnHp(state, targetId, target, -dmg, dataContext, deps?.grounding, unmodelled)
          results.push({ battlerId: targetId, effect: 'ABILITY', hpChange: -dmg, fainted })
        }
        break
      }

      case 'ABILITY_TOXIC_SPILL':
      case 'ABILITY_TRASH_HEAP': {
        // src/abilities.cc:5199-5250 (Trash Heap aliases it at :8975-8982); the two scripts are
        // BattleScript_ToxicWasteTurnDmg and BattleScript_ToxicWasteHeal (data/battle_scripts_1.s:8653-8665),
        // both `hpfractiontodamage ..., 8`.
        // `if (ability)`: this ladder always supplies the slot's ability, so the holder-selection
        // block runs. (ABILITY_NONE comes only from ENDTURN_TOXIC_WASTE_DAMAGE's monotype-champ
        // call, battle_util.c:2487-2491, which this module does not run -- see this file's header.)
        if ((deps?.grounding?.monotypeChampType ?? null) === 'POISON') break // CHECK_NOT(getMonotypeChampType() == TYPE_POISON)
        let holderActs = true
        for (const sourceAbility of ['ABILITY_TOXIC_SPILL', 'ABILITY_TRASH_HEAP']) {
          const source = firstFieldHolder(state, sourceAbility, dataContext) // IsAbilityOnField, battle_util.c:4803-4811
          if (source === -1) continue // FILTER(source)
          holderActs = sourceAbility === slotAbility && source === battlerId // CHECK(sourceAbility == ability); CHECK(source - 1 == battler)
          break
        }
        if (!holderActs) break

        for (let targetId = 0; targetId < state.battlersCount; targetId++) {
          const target = state.battlers[targetId]
          if (!target || target.mon.hp === 0) continue // FILTER(IsBattlerAlive(target))
          if (battlerHasSimAbility(state, target, 'ABILITY_POISON_HEAL', true, targetId, false, dataContext)) {
            // Poison Heal heals instead; its FILTERs also skip the damage below.
            if (target.mon.hp === target.mon.maxHp) continue // FILTER_NOT(BATTLER_MAX_HP(target))
            if (!canBattlerHeal(state, targetId, target, unmodelled, dataContext)) continue // FILTER(CanBattlerHeal(target))
            healEndTurn(state, targetId, target, hpFractionToDamage(target, 8), results)
            continue
          }
          if (target.mon.types.includes('POISON')) continue // FILTER_NOT(IS_BATTLER_OF_TYPE(target, TYPE_POISON))
          if (isMagicGuardProtected(state, target, dataContext)) continue // FILTER_NOT(IsMagicGuardProtected(target))
          // The C tests Toxic Boost on the hook's HOLDER (`battler`), not on the target (:5229).
          if (battlerHasSimAbility(state, battler, 'ABILITY_TOXIC_BOOST', true, battlerId, false, dataContext)) continue
          const dmg = hpFractionToDamage(target, 8)
          const fainted = applyEndTurnHp(state, targetId, target, -dmg, dataContext, deps?.grounding, unmodelled)
          results.push({ battlerId: targetId, effect: 'ABILITY', hpChange: -dmg, fainted })
        }
        break
      }

      case 'ABILITY_FORECAST':
      case 'ABILITY_FLOWER_GIFT':
      case 'ABILITY_SCHOOLING':
      case 'ABILITY_REVELATION':
      case 'ABILITY_LOCUST_SWARM':
      case 'ABILITY_SHIELDS_DOWN':
      case 'ABILITY_ZEN_MODE': {
        // Impl<ABILITY_FORECAST>.onEndTurn (abilities.cc:1250; Flower Gift aliases it at :1860;
        // Shields Down aliases it at :2682; Zen Mode aliases it at :2269),
        // Impl<ABILITY_LOCUST_SWARM>.onEndTurn (:10772-10773), Impl<ABILITY_REVELATION>.onEndTurn (:10780-10781),
        // and Impl<ABILITY_SCHOOLING>.onEndTurn (:2839-2842) -> TryTransformAttacker (:245-252).
        if (slotAbility === 'ABILITY_SCHOOLING' && battler.mon.level < 20) break
        tryTransformAttacker(state, battlerId, { dataContext, grounding: deps?.grounding ?? NO_GROUNDING }, unmodelled)
        break
      }

      case 'ABILITY_APE_SHIFT': {
        // Impl<ABILITY_APE_SHIFT>.onEndTurn (abilities.cc:9062) -> ApeShiftHandler (:9047-9059).
        // On end turn gBattlerAttacker is the holder (HandleEndTurnAbility), so the status half
        // of BattleScript_ApeShift targets the holder.
        apeShiftHandler(state, battlerId, { dataContext, grounding: deps?.grounding ?? NO_GROUNDING }, unmodelled)
        break
      }

      case 'ABILITY_POWER_CONSTRUCT': {
        // Impl<ABILITY_POWER_CONSTRUCT>.onEndTurn (abilities.cc:2924-2945).
        powerConstructHandler(state, battlerId, { dataContext, grounding: deps?.grounding ?? NO_GROUNDING }, unmodelled)
        break
      }

      case 'ABILITY_HUNGER_SWITCH':
      case 'ABILITY_DUAL_SHADOW': {
        // Impl<ABILITY_HUNGER_SWITCH>.onEndTurn (abilities.cc:3546-3573); Dual Shadow aliases it
        // at :9567. The handler toggles Morpeko forms and no-ops for other holders.
        hungerSwitchHandler(state, battlerId, { dataContext, grounding: deps?.grounding ?? NO_GROUNDING }, unmodelled)
        break
      }

      case 'ABILITY_HOME_RUN': {
        // src/abilities.cc:11927-11931. The onAttacker half (:11932-11984) is ported in moveEnd.ts (Cycle 106b).
        if (getAbilityStateOf(battler, slotAbility)) setAbilityStateOf(battler, slotAbility, 0)
        break
      }

      case 'ABILITY_HONEY_GATHER': {
        // src/abilities.cc:1813-1822, BattleScript_HoneyGatherActivates (message only)
        if (battler.mon.itemId) break // CHECK_NOT(gBattleMons[battler].item)
        if (!(state.rng.random16() % 2)) break // CHECK(Random() % 2)
        // UpdateBattlerItem(battler, ITEM_HONEY), battle_script_commands.c:2194-2204: the battler held nothing, so Unburden and Sugar Rush reset.
        setAbilityStateOf(battler, 'ABILITY_UNBURDEN', 0)
        setAbilityStateOf(battler, 'ABILITY_SUGAR_RUSH', 0)
        battler.mon.itemId = 'ITEM_HONEY'
        break
      }

      case 'ABILITY_LIFE_STEAL': {
        // src/abilities.cc:9101-9114
        abilityDrainsHp(state, battlerId, battler, unmodelled, results, dataContext, deps?.grounding)
        break
      }

      case 'ABILITY_SOUL_TAP': {
        // src/abilities.cc:9959-9973: Life Steal's drain, but only in fog
        if (isBattlerWeatherAffected(state, battlerId, WEATHER_FOG_ANY, { dataContext, grounding: deps?.grounding })) {
          abilityDrainsHp(state, battlerId, battler, unmodelled, results, dataContext, deps?.grounding)
        }
        break
      }

      case 'ABILITY_MOODY': {
        // src/abilities.cc:2053-2083, BattleScript_MoodyActivates (data/battle_scripts_1.s:9459-9477)
        if (battler.volatiles.isFirstTurn === 2) break
        let validToRaise = 0
        let validToLower = 0
        for (let i = STAT_ATK; i < NUM_STATS; i++) {
          if (canLowerStat(state, battlerId, i, dataContext)) validToLower |= 1 << i
          if (canRaiseStat(state, battlerId, i, dataContext)) validToRaise |= 1 << i
        }
        if (!validToLower && !validToRaise) break
        // `(Random() % NUM_STATS - STAT_ATK) + STAT_ATK` is Random() % NUM_STATS: it can land on 0 (HP), which is never a valid bit, so the
        // loop re-rolls.
        let raiseStat = 0
        let lowerStat = 0
        if (validToRaise) {
          do {
            raiseStat = state.rng.random16() % NUM_STATS
          } while (!(validToRaise & (1 << raiseStat)))
          validToLower &= ~(1 << raiseStat)
        }
        if (validToLower) {
          do {
            lowerStat = state.rng.random16() % NUM_STATS
          } while (!(validToLower & (1 << lowerStat)))
        }
        battler.round.disableEjectPack = true
        // The script gates each statbuffchange on sSTATCHANGER / sSAVED_STAT_CHANGER being non-zero; the C leaves those stale from an
        // earlier stat change when its side had no valid stat, which the sim cannot reproduce, so an empty side is treated as zero.
        const moodyFlags = MOVE_EFFECT_AFFECTS_USER | MOVE_EFFECT_CERTAIN | STAT_BUFF_NOT_PROTECT_AFFECTED
        const moodyDeps = { dataContext, grounding: deps?.grounding }
        if (raiseStat !== 0) {
          changeStatBuffsImplicit(state, battlerId, battlerId, 2, raiseStat, moodyFlags, true, moodyDeps, unmodelled)
        }
        if (lowerStat !== 0) {
          changeStatBuffsImplicit(state, battlerId, battlerId, -1, lowerStat, moodyFlags, true, moodyDeps, unmodelled)
        }
        break
      }

      case 'ABILITY_TRUANT': {
        // src/abilities.cc:1189-1195; the flag is read by CANCELLER_TRUANT (attackCanceller.ts)
        if (getAbilityStateOf(battler, slotAbility)) {
          setAbilityStateOf(battler, slotAbility, 0)
        } else {
          const chosenMove = deps?.chosenMoveByBattler?.[battlerId] ?? null
          if (chosenMove) {
            const chosenMoveData = dataContext.move(chosenMove)
            if (!chosenMoveData) {
              unmodelled.push(`battler ${battlerId}: Truant's IS_MOVE_STATUS(${chosenMove}) (abilities.cc:1192) could not be evaluated: move data is unavailable`)
            } else if (chosenMoveData.split !== 'STATUS') {
              setAbilityStateOf(battler, slotAbility, 1)
            }
          }
        }
        break
      }

      case 'ABILITY_CRYO_ARCHITECT': {
        // src/abilities.cc:9592-9601: `abilityState = GetAbilityState; CHECK(abilityState); activate =
        // abilityState & 1; SetAbilityState(abilityState >> 1); CHECK(activate); CHECK(Def < MAX);
        // SetStatChanger(STAT_DEF, 1); BattleScriptPushCursorAndCallback(AttackerAbilityStatRaiseEnd3)`.
        // The shift is the point: a Water hit (moveEnd.ts, :9612-9615) arms bit 1 (value 2), so the FIRST
        // end turn shifts 2 -> 1 (activate == 0, nothing happens) and the NEXT shifts 1 -> 0 and raises Def.
        // The state is consumed before the Def check, so a maxed Def still spends the armed bit.
        // As written the pushed script only animates (BattleScript_AttackerAbilityStatRaiseEnd3 ->
        // BattleScript_AttackerAbilityStatRaiseNoPopup, data/battle_scripts_1.s:10346-10370, has no
        // statbuffchange), so the raise is applied here the way every other End3 user applies it before
        // pushing the script (Speed Boost, src/abilities.cc:517-523: ChangeStatBuffs(..., AFFECTS_USER)).
        const abilityState = getAbilityStateOf(battler, slotAbility)
        if (abilityState) {
          const activate = abilityState & 1
          setAbilityStateOf(battler, slotAbility, abilityState >> 1)
          if (activate) {
            changeStatBuffs(
              state,
              battlerId,
              battlerId,
              battlerId,
              1,
              STAT_DEF,
              MOVE_EFFECT_AFFECTS_USER,
              false,
              { dataContext, grounding: deps?.grounding },
              unmodelled,
            )
          }
        }
        break
      }

      case 'ABILITY_SOOTHSAYER': {
        // src/abilities.cc:9442-9448 (the counter is set to 4 by its onEntry, switchInAbility.ts). The
        // type-effectiveness half (:9449-9453) reads this same ability state: bridge.ts's abilityOn closure
        // now feeds the raw `GetAbilityState(target, ability) != 0` into `defender.abilityOn`, which
        // 16-type-effectiveness.ts reads as ctx.defenderAbilityOn.
        const counter = getAbilityStateOf(battler, slotAbility)
        if (counter) setAbilityStateOf(battler, slotAbility, counter - 1)
        break
      }

      case 'ABILITY_TALON_TRAP': {
        // src/abilities.cc:4738-4741: onEndTurn unconditionally clears the state its onEntry may have set
        // (the on-either wrap half is ported in moveEnd.ts, :4713-4730).
        setAbilityStateOf(battler, slotAbility, 0)
        break
      }

      case 'ABILITY_SUMO_WRESTLER': {
        // src/abilities.cc:12098-12115: every other turn, queue Circle Throw at power 20. GetOppositeSide(battler) is the side index
        // (0 or 1) used as the target battler id, exactly as written.
        if (battler.volatiles.isFirstTurn === 2) break
        if (getAbilityStateOf(battler, slotAbility)) {
          state.queuedExtraAttacks.push({
            ability: slotAbility,
            move: 'MOVE_CIRCLE_THROW',
            movePower: 20,
            attacker: battlerId,
            target: (battlerId & 1) ^ 1,
          })
          setAbilityStateOf(battler, slotAbility, 0)
        } else {
          setAbilityStateOf(battler, slotAbility, 1)
        }
        break
      }

      case 'ABILITY_COOL_EXIT': {
        // src/abilities.cc:526-549: CHECK(gVolatileStructs[battler].isFirstTurn != 2);
        // switch (GetAbilityState(battler, ability)):
        //   case 0: SetAbilityState(battler, ability, 1); break;
        //   case 1: queue MOVE_CHILLY_RECEPTION (attacker = battler, target = battler, no movePower); SetAbilityState(battler, ability, 2); break;
        //   default: does nothing.
        if (battler.volatiles.isFirstTurn === 2) break
        const coolExitState = getAbilityStateOf(battler, slotAbility)
        if (coolExitState === 0) {
          setAbilityStateOf(battler, slotAbility, 1)
        } else if (coolExitState === 1) {
          state.queuedExtraAttacks.push({
            ability: slotAbility,
            move: 'MOVE_CHILLY_RECEPTION',
            attacker: battlerId,
            target: battlerId,
          })
          setAbilityStateOf(battler, slotAbility, 2)
        }
        break
      }

      case 'ABILITY_STRIKEOUT': {
        // src/abilities.cc:11099-11141. StrikeoutState (battle_util.h:139-144) is four u8s: counter1, counter2, damagedBy1, damagedBy2.
        const strikeout = unpackStrikeoutState(getAbilityStateOf(battler, slotAbility))
        let { counter1, counter2 } = strikeout
        if (battler.volatiles.isFirstTurn !== 2) {
          if (!strikeout.damagedBy1) counter1++
          if (!strikeout.damagedBy2) counter2++
        }
        const side = battlerId & 1
        const queueWhirlwind = (targetId: number) => {
          const target = state.battlers[targetId]
          if (target && target.mon.hp > 0) {
            state.queuedExtraAttacks.push({ ability: slotAbility, move: 'MOVE_WHIRLWIND', movePower: 20, attacker: battlerId, target: targetId })
          }
        }
        if (counter2 >= 3) {
          counter2 = 0
          queueWhirlwind((side ^ 1) ^ 2) // BATTLE_PARTNER(BATTLE_OPPOSITE(GetBattlerSide(battler)))
        }
        if (counter1 >= 3) {
          counter1 = 0
          queueWhirlwind(side ^ 1) // BATTLE_OPPOSITE(GetBattlerSide(battler))
        }
        setAbilityStateOf(battler, slotAbility, packStrikeoutState({ counter1, counter2, damagedBy1: 0, damagedBy2: 0 })) // damagedBy1/2 cleared (:11152-11153)
        break
      }

      case 'ABILITY_WINTER_THRONE': {
        // src/abilities.cc:10532-10555; BattleScript_WinterThroneDamage (battle_scripts_1.s:8637-8643, maxHP / 8) and
        // BattleScript_HealStack1HpOver8End3 (:9556-9561), both sizing the amount with hpfractiontodamage (battle_script_commands.c:9017-9022:
        // capped at the target's current hp, minimum 1 -- so a low-hp Ice-type heals at most its current hp).
        if (firstFieldHolder(state, slotAbility, dataContext) !== battlerId) break // CHECK(IsAbilityOnField(ability) - 1 == battler)
        for (let targetId = 0; targetId < state.battlersCount; targetId++) {
          const target = state.battlers[targetId]
          if (!target || target.mon.hp === 0) continue
          if (!target.mon.types.includes('ICE')) {
            if (isMagicGuardProtected(state, target, dataContext)) continue
            const dmg = hpFractionToDamage(target, 8)
            const fainted = applyEndTurnHp(state, targetId, target, -dmg, dataContext, deps?.grounding, unmodelled)
            results.push({ battlerId: targetId, effect: 'ABILITY', hpChange: -dmg, fainted })
          } else {
            if (target.mon.hp === target.mon.maxHp) continue
            if (!canBattlerHeal(state, targetId, target, unmodelled, dataContext)) continue
            healEndTurn(state, targetId, target, hpFractionToDamage(target, 8), results)
          }
        }
        break
      }

      case 'ABILITY_CHRISTMAS_NIGHTMARE': {
        // src/abilities.cc:10566-10594: IsAbilityOnSide(GetBattlerSide(battler), ability) passes the SIDE as a battler id, so it
        // finds the first alive holder among battlers `side` and `side ^ 2` (as onWeather.ts does for this ability's onWeather hook).
        const side = battlerId & 1
        const holdsAbility = (id: number) => {
          const b = state.battlers[id]
          return !!b && b.mon.hp > 0 && battlerHasSimAbility(state, b, slotAbility, true, id, false, dataContext)
        }
        const firstHolder = holdsAbility(side) ? side : holdsAbility(side ^ 2) ? side ^ 2 : -1
        if (firstHolder !== battlerId) break
        const grounding = deps?.grounding ?? NO_GROUNDING
        if (!hasFlag(state.field.weather, WEATHER_HAIL_ANY) || !weatherHasEffect(state, grounding)) break // IsWeatherActive(WEATHER_HAIL_ANY)
        for (let targetId = side ^ 1; targetId < state.battlersCount; targetId += 2) {
          const target = state.battlers[targetId]
          if (!target || target.mon.hp === 0) continue
          if (isHailImmune(state, target, dataContext)) continue
          const dmg = hpFractionToDamage(target, 8) // BattleScript_WinterThroneDamage
          const fainted = applyEndTurnHp(state, targetId, target, -dmg, dataContext, deps?.grounding, unmodelled)
          results.push({ battlerId: targetId, effect: 'ABILITY', hpChange: -dmg, fainted })
        }
        break
      }

      case 'ABILITY_COLOR_SPECTRUM': {
        // src/abilities.cc:8736-8754: re-roll Random() % NUMBER_OF_MON_TYPES until it is not Mystery, Stellar or a type the battler has
        let newType: string
        do {
          newType = TYPE_NAMES_BY_ID[state.rng.random16() % TYPE_NAMES_BY_ID.length]!
        } while (newType === 'MYSTERY' || newType === 'STELLAR' || battler.mon.types.includes(newType))
        battler.mon.types = [newType, newType, 'MYSTERY']
        break
      }

      case 'ABILITY_CUD_CHEW': {
        // src/abilities.cc:7194-7210
        const stateBits = getAbilityStateOf(battler, 'ABILITY_CUD_CHEW')
        if (stateBits & CUD_CHEW_SET_THIS_TURN) {
          // SetAbilityStateAs({.cudChewState = {.itemId = state.itemId}}): setThisTurn and
          // activating cleared, itemId kept. The berry is NOT eaten on the turn it was set.
          setAbilityStateOf(battler, 'ABILITY_CUD_CHEW', 0)
        } else if (battler.cudChewItem) {
          // "attacker temporarily gains their item": changedItems[battler] = current item; item = state.itemId;
          // state = {.activating = TRUE} (itemId cleared); then BattleScript_CudChew (:7198-7206).
          battler.changedItem = battler.mon.itemId
          battler.mon.itemId = battler.cudChewItem
          battler.cudChewItem = null
          setAbilityStateOf(battler, 'ABILITY_CUD_CHEW', CUD_CHEW_ACTIVATING)
          cudChewScript('ABILITY_CUD_CHEW')
        }
        break
      }

      case 'ABILITY_CRAVING': {
        // src/abilities.cc:7238-7246, SetRandomTempBerry :7226-7236
        if (battler.volatiles.isFirstTurn === 2) break // CHECK(gVolatileStructs[battler].isFirstTurn != 2)
        if (isUnnerveAbilityOnOpposingSide(state, battlerId, dataContext)) break // CHECK(!IsUnnerveAbilityOnOpposingSide(battler))
        // sCravingBerryTable[Random() % 10]; a second Random() % 5 draw ONLY when the first lands on Figy.
        let berry: string = CRAVING_BERRY_TABLE[state.rng.random16() % CRAVING_BERRY_TABLE.length]!
        if (berry === 'ITEM_FIGY_BERRY') berry = FIGY_ALTERNATIVES[state.rng.random16() % FIGY_ALTERNATIVES.length]!
        battler.changedItem = battler.mon.itemId
        battler.mon.itemId = berry
        cudChewScript('ABILITY_CRAVING')
        break
      }

      default: {
        if (ENDTURN_ABILITY_IDS.has(slotAbility)) {
          gapIf(
            true,
            unmodelled,
            `battler ${battlerId}: ENDTURN_ABILITIES (battle_util.c:2452-2459) is not applied -- ${slotAbility}'s onEndTurn hook was not run`,
          )
        }
        break
      }
    }
  }

  return results
}

/**
 * Runs every ENDTURN_* case this batch supports, for every battler, in
 * `battlerOrder` (this turn's own gBattlerByTurnOrder -- see this module's
 * header). One battler completes its ENTIRE ladder pass before the next
 * battler is even looked at, matching the C's own turnEffectsBattlerId/
 * turnEffectsTracker nesting.
 */
export function runEndTurnEffects(
  state: BattleState,
  battlerOrder: readonly number[],
  dataContext: SimDataContext,
  deps?: EndTurnDeps,
): { results: EndTurnEffectResult[]; unmodelled: string[] } {
  const results: EndTurnEffectResult[] = []
  const unmodelled: string[] = []

  // battle_util.c:2401 -- AbilityBattleEffects(ABILITYEFFECT_REACTIVE, 0, 0, ABILITY_BS_EXECUTE, 0)
  runReactiveAbilityEffects(state, { dataContext, grounding: deps?.grounding }, unmodelled, undefined, battlerOrder)

  const statusDeps: StatusDeps = {
    dataContext,
    grounding: deps?.grounding ?? {
      holdEffectOf: () => null,
      monotypeChampType: null,
      isCluelessOnField: false,
      attackerHasMoldBreaker: false,
    },
  }

  for (const battlerId of battlerOrder) {
    if (hasFlag(state.absentBattlerFlags, 1 << battlerId)) continue // :2409-2412
    const battler = state.battlers[battlerId]
    if (!battler) continue

    // ENDTURN_SKY_DROP, battle_util.c:2415-2425.
    if (battler.volatiles.shouldClearSkyDrop) {
      battler.volatiles.skyDropped = false
      battler.volatiles.shouldClearSkyDrop = false
    }

    // ENDTURN_INGRAIN, battle_util.c:2426-2434.
    if (
      hasFlag(battler.statuses3, STATUS3_ROOTED) &&
      battler.mon.hp !== 0 &&
      battler.mon.hp !== battler.mon.maxHp &&
      canBattlerHeal(state, battlerId, battler, unmodelled, dataContext)
    ) {
      let healAmount = Math.max(1, Math.floor(battler.mon.maxHp / 8))
      const item = battler.mon.itemId ? dataContext.item(battler.mon.itemId) : null
      if (item?.resolvedHoldEffect === 'HOLD_EFFECT_BIG_ROOT') {
        healAmount = Math.trunc((healAmount * 3) / 2)
      }
      if (battlerHasAbility(battler.mon.abilities, 'ABILITY_ABSORBANT', NO_SUPPRESSION)) {
        healAmount = Math.trunc((healAmount * 3) / 2)
      }
      const prevHp = battler.mon.hp
      applyEndTurnHp(state, battlerId, battler, healAmount)
      const actualHeal = battler.mon.hp - prevHp
      if (actualHeal > 0) {
        results.push({
          battlerId,
          effect: 'INGRAIN',
          hpChange: actualHeal,
          fainted: false,
        })
      }
    }

    // ENDTURN_AQUA_RING, battle_util.c:2435-2443.
    if (
      hasFlag(battler.statuses3, STATUS3_AQUA_RING) &&
      battler.mon.hp !== 0 &&
      battler.mon.hp !== battler.mon.maxHp &&
      canBattlerHeal(state, battlerId, battler, unmodelled, dataContext)
    ) {
      let healAmount = Math.max(1, Math.floor(battler.mon.maxHp / 16))
      const item = battler.mon.itemId ? dataContext.item(battler.mon.itemId) : null
      if (item?.resolvedHoldEffect === 'HOLD_EFFECT_BIG_ROOT') {
        healAmount = Math.trunc((healAmount * 3) / 2)
      }
      if (battlerHasAbility(battler.mon.abilities, 'ABILITY_ABSORBANT', NO_SUPPRESSION)) {
        healAmount = Math.trunc((healAmount * 3) / 2)
      }
      const prevHp = battler.mon.hp
      applyEndTurnHp(state, battlerId, battler, healAmount)
      const actualHeal = battler.mon.hp - prevHp
      if (actualHeal > 0) {
        results.push({
          battlerId,
          effect: 'AQUA_RING',
          hpChange: actualHeal,
          fainted: false,
        })
      }
    }

    // ENDTURN_SYRUP, battle_util.c:2444-2450, BattleScript_SyrupDropsSpeed (data/battle_scripts_1.s:8224-8231).
    if (battler.volatiles.syrupTimer > 0) {
      battler.volatiles.syrupTimer--
      changeStatBuffsImplicit(
        state,
        battlerId,
        battlerId,
        -1,
        STAT_SPEED,
        MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_ALLOW_PTR,
        true,
        { dataContext, grounding: statusDeps.grounding },
        unmodelled,
      )
    }

    // ENDTURN_ABILITIES, :2452-2459 -- AbilityBattleEffects(ABILITYEFFECT_ENDTURN)
    // runs HandleEndTurnAbility over EVERY ability slot in descending order (:4397-4399, :9213).
    const abilityResults = runEndTurnAbilities(state, battlerId, battler, dataContext, deps, unmodelled)
    results.push(...abilityResults)

    // ENDTURN_ITEMS1 / ENDTURN_ITEMS2, :2460-2467 (battle_util.c:5622-5855).
    const holdEffect = statusDeps.grounding.holdEffectOf(battlerId)
    if (holdEffect === 'HOLD_EFFECT_LEFTOVERS') {
      if (battler.mon.hp > 0 && battler.mon.hp < battler.mon.maxHp && canBattlerHeal(state, battlerId, battler, unmodelled, dataContext)) {
        const heal = Math.max(1, Math.floor(battler.mon.maxHp / 16))
        const prevHp = battler.mon.hp
        applyEndTurnHp(state, battlerId, battler, heal)
        const actualHeal = battler.mon.hp - prevHp
        if (actualHeal > 0) {
          results.push({ battlerId, effect: 'ITEM', hpChange: actualHeal, fainted: false })
        }
      }
    } else if (holdEffect === 'HOLD_EFFECT_BLACK_SLUDGE') {
      if (battler.mon.hp > 0) {
        if (battler.mon.types.includes('POISON')) {
          if (battler.mon.hp < battler.mon.maxHp && canBattlerHeal(state, battlerId, battler, unmodelled, dataContext)) {
            const heal = Math.max(1, Math.floor(battler.mon.maxHp / 16))
            const prevHp = battler.mon.hp
            applyEndTurnHp(state, battlerId, battler, heal)
            const actualHeal = battler.mon.hp - prevHp
            if (actualHeal > 0) {
              results.push({ battlerId, effect: 'ITEM', hpChange: actualHeal, fainted: false })
            }
          }
        } else if (!isMagicGuardProtected(state, battler, dataContext)) {
          const dmg = Math.max(1, Math.floor(battler.mon.maxHp / 8))
          const fainted = applyEndTurnHp(state, battlerId, battler, -dmg, dataContext, deps?.grounding, unmodelled)
          results.push({ battlerId, effect: 'ITEM', hpChange: -dmg, fainted })
        }
      }
    } else if (holdEffect === 'HOLD_EFFECT_CURE_STATUS') {
      // ENDTURN_ITEMS1/ITEMS2's HOLD_EFFECT_CURE_STATUS case, battle_util.c:5802-5845. It is NOT
      // gated on `!moveTurn`, so it runs on both passes (ITEMS1 :2461, ITEMS2 :2465); the first
      // pass removes the berry so the second finds no hold effect. The C tests `status1 &
      // STATUS1_ANY` (:5803, excluding STATUS1_TOXIC_COUNTER), clears STATUS2_NIGHTMARE only in
      // its SLEEP branch (:5810-5812), then zeroes status1 and clears CONFUSION (:5839-5840) and
      // writes the party mon's status1 (EmitSetMonData, :5861). The end-turn result channel only
      // carries HP changes, so the cure is applied silently.
      if (
        battler.mon.hp > 0 &&
        (hasFlag(battler.mon.status1, STATUS1_ANY) || hasFlag(battler.mon.status2, STATUS2_CONFUSION)) &&
        !isUnnerveAbilityOnOpposingSide(state, battlerId, dataContext)
      ) {
        if (hasFlag(battler.mon.status1, STATUS1_SLEEP)) {
          battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_NIGHTMARE)
        }
        battler.mon.status1 = 0
        battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_CONFUSION)
        battler.mon.itemId = null
        const partySlot = state.sides[battlerId & 1].party[battler.partyIndex]
        if (partySlot) partySlot.status1 = 0
      }
    } else if (!applyEndTurnBerry(state, battlerId, holdEffect, dataContext, unmodelled)) {
      gapIf(
        holdEffect !== null && ITEMS_1_2_HOLD_EFFECTS.has(holdEffect),
        unmodelled,
        `battler ${battlerId}: ENDTURN_ITEMS1/ENDTURN_ITEMS2 (battle_util.c:5622-5855) are not applied -- ${battler.mon.itemId}'s end-of-turn hold effect (${holdEffect}) was not run`,
      )
    }

    // ENDTURN_ORBS, :2468-2471 (battle_util.c:6252-6288).
    if (battler.mon.hp > 0) {
      if (holdEffect === 'HOLD_EFFECT_TOXIC_ORB') {
        if (canBePoisoned(state, battlerId, battlerId, null, statusDeps)) {
          battler.mon.status1 = STATUS1_TOXIC_POISON
        }
      } else if (holdEffect === 'HOLD_EFFECT_FLAME_ORB') {
        if (canBeBurned(state, battlerId, battlerId, statusDeps)) {
          battler.mon.status1 = STATUS1_BURN
        }
      } else if (holdEffect === 'HOLD_EFFECT_FROST_ORB') {
        if (canGetFrostbite(state, battlerId, battlerId, statusDeps)) {
          battler.mon.status1 = STATUS1_FROSTBITE
        }
      } else if (holdEffect === 'HOLD_EFFECT_STICKY_BARB') {
        if (!isMagicGuardProtected(state, battler, dataContext)) {
          const dmg = Math.max(1, Math.floor(battler.mon.maxHp / 8))
          const fainted = applyEndTurnHp(state, battlerId, battler, -dmg, dataContext, deps?.grounding, unmodelled)
          results.push({ battlerId, effect: 'ITEM', hpChange: -dmg, fainted })
        }
      }
    }

    // ENDTURN_LEECH_SEED, :2472-2486.
    const leechResults = runLeechSeed(state, battlerId, battler, dataContext, unmodelled, deps?.grounding)
    results.push(...leechResults)

    const poison = runPoison(state, battlerId, battler, unmodelled, dataContext, deps?.grounding)
    if (poison) results.push(poison)
    const badPoison = poison ? null : runBadPoison(state, battlerId, battler, unmodelled, dataContext, deps?.grounding)
    if (badPoison) results.push(badPoison)

    // ENDTURN_SEA_OF_FIRE_DAMAGE, battle_util.c:2545-2562.
    // maxHP/8 to non-Fire battlers without Magic Guard / Flare Boost on the side with fireSeaTimer.
    if (
      !hasFlag(state.absentBattlerFlags, 1 << battlerId) &&
      battler.mon.hp > 0 &&
      !battler.mon.types.includes('FIRE') &&
      (state.sides[battlerSide(battlerId)]?.timers.fireSeaTimer ?? 0) > 0 &&
      !isMagicGuardProtected(state, battler, dataContext) &&
      !battlerHasAbility(battler.mon.abilities, 'ABILITY_FLARE_BOOST', NO_SUPPRESSION)
    ) {
      const dmg = Math.max(1, Math.floor(battler.mon.maxHp / 8))
      const fainted = applyEndTurnHp(state, battlerId, battler, -dmg, dataContext, deps?.grounding, unmodelled)
      results.push({ battlerId, effect: 'SEA_OF_FIRE', hpChange: -dmg, fainted })
    }

    // ENDTURN_PARASITIC_SPORES_DAMAGE, battle_util.c:2561-2570.
    // maxHP/8 to non-Ghost battlers with parasiticSpores without Magic Guard.
    if (
      !hasFlag(state.absentBattlerFlags, 1 << battlerId) &&
      battler.mon.hp > 0 &&
      battler.volatiles.parasiticSpores &&
      !battler.mon.types.includes('GHOST') &&
      !isMagicGuardProtected(state, battler, dataContext)
    ) {
      const dmg = Math.max(1, Math.floor(battler.mon.maxHp / 8))
      const fainted = applyEndTurnHp(state, battlerId, battler, -dmg, dataContext, deps?.grounding, unmodelled)
      results.push({ battlerId, effect: 'PARASITIC_SPORES', hpChange: -dmg, fainted })
    }

    const frostbite = runFrostbite(state, battlerId, battler, dataContext, deps?.grounding, unmodelled)
    if (frostbite) results.push(frostbite)

    const bleed = runBleed(state, battlerId, battler, dataContext, deps?.grounding, unmodelled)
    if (bleed) results.push(bleed)

    const nightmare = runNightmare(state, battlerId, battler, dataContext, deps?.grounding, unmodelled)
    if (nightmare) results.push(nightmare)

    const curse = runCurse(state, battlerId, battler, dataContext, deps?.grounding, unmodelled)
    if (curse) results.push(curse)

    // ENDTURN_SALT_CURE, battle_util.c:2634-2648.
    // STATUS4_SALT_CURE damage (1/4 for Water/Steel else 1/8, Magic Guard).
    // getMonotypeChampType() == TYPE_ROCK half is not modelled (external fact, see header).
    if (hasFlag(battler.statuses4, STATUS4_SALT_CURE) && battler.mon.hp !== 0) {
      if (!isMagicGuardProtected(state, battler, dataContext)) {
        const isWaterOrSteel = battler.mon.types.includes('WATER') || battler.mon.types.includes('STEEL')
        const fraction = isWaterOrSteel ? 4 : 8
        const dmg = Math.max(1, Math.floor(battler.mon.maxHp / fraction))
        const fainted = applyEndTurnHp(state, battlerId, battler, -dmg, dataContext, deps?.grounding, unmodelled)
        results.push({ battlerId, effect: 'SALT_CURE', hpChange: -dmg, fainted })
      }
    }

    const wrap = runWrap(state, battlerId, battler, dataContext, deps?.grounding, unmodelled)
    if (wrap) results.push(wrap)

    // ENDTURN_OCTOLOCK, battle_util.c:2708-2716, BattleScript_OctolockEndTurn (data/battle_scripts_1.s:282-305).
    if (
      battler.volatiles.octolock &&
      !isStatDropBlocked(state, battler, STAT_DEF, false, { dataContext, grounding: statusDeps.grounding }, unmodelled) &&
      !isStatDropBlocked(state, battler, STAT_SPDEF, false, { dataContext, grounding: statusDeps.grounding }, unmodelled) &&
      !hasClearAmulet(battler, dataContext)
    ) {
      changeStatBuffsImplicit(
        state,
        battlerId,
        battlerId,
        -1,
        STAT_DEF,
        STAT_BUFF_ALLOW_PTR,
        true,
        { dataContext, grounding: statusDeps.grounding },
        unmodelled,
      )
      changeStatBuffsImplicit(
        state,
        battlerId,
        battlerId,
        -1,
        STAT_SPDEF,
        STAT_BUFF_ALLOW_PTR,
        true,
        { dataContext, grounding: statusDeps.grounding },
        unmodelled,
      )
    }

    const burn = runBurn(state, battlerId, battler, dataContext)
    if (burn) results.push(burn)

    // ENDTURN_THRASH, :2753-2768: count the Outrage / Thrash / Petal Dance lock down; an interrupted lock is cancelled, and a lock
    // that runs out confuses the user (MOVE_EFFECT_CONFUSION | MOVE_EFFECT_AFFECTS_USER through SetMoveEffect).
    if (hasFlag(battler.mon.status2, STATUS2_LOCK_CONFUSE)) {
      const remaining = getCounter(battler.mon.status2, STATUS2_LOCK_CONFUSE) - 1
      battler.mon.status2 = setCounter(battler.mon.status2, STATUS2_LOCK_CONFUSE, remaining)
      if (wasUnableToUseMove(battler)) {
        cancelMultiTurnMoves(battler)
      } else if (remaining === 0 && hasFlag(battler.mon.status2, STATUS2_MULTIPLETURNS)) {
        battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_MULTIPLETURNS)
        if (!hasFlag(battler.mon.status2, STATUS2_CONFUSION) && canBeConfused(state, battlerId, battlerId, statusDeps)) {
          battler.mon.status2 = setCounter(battler.mon.status2, STATUS2_CONFUSION, (state.rng.random16() % 2) + 3)
        }
      }
    }

    // ENDTURN_FLINCH, :2770-2772 -- the C clears STATUS2_FLINCHED
    // unconditionally every end of turn.
    battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_FLINCHED)

    // ENDTURN_DISABLE, :2774-2791.
    if (battler.volatiles.disableTimer !== 0) {
      const moveIdx = battler.volatiles.disabledMove
        ? battler.mon.moves.indexOf(battler.volatiles.disabledMove)
        : -1
      if (moveIdx === -1) {
        battler.volatiles.disabledMove = null
        battler.volatiles.disableTimer = 0
      } else if (--battler.volatiles.disableTimer === 0) {
        battler.volatiles.disabledMove = null
      }
    }

    // ENDTURN_ENCORE, :2792-2808.
    if (battler.volatiles.encoreTimer !== 0) {
      const pos = battler.volatiles.encoredMovePos
      if (battler.mon.moves[pos] !== battler.volatiles.encoredMove) {
        battler.volatiles.encoredMove = null
        battler.volatiles.encoreTimer = 0
      } else if (
        --battler.volatiles.encoreTimer === 0 ||
        (battler.mon.pp[pos] ?? 0) === 0
      ) {
        battler.volatiles.encoredMove = null
        battler.volatiles.encoreTimer = 0
      }
    }

    // ENDTURN_LOCK_ON, battle_util.c:2809-2812.
    if (hasFlag(battler.statuses3, STATUS3_ALWAYS_HITS)) {
      battler.statuses3 -= STATUS3_ALWAYS_HITS_TURN(1)
    }

    // ENDTURN_GHASTLY_ECHO, :2813-2816.
    if (battler.volatiles.ghastlyEchoTimer && --battler.volatiles.ghastlyEchoTimer === 0) {
      battler.statuses4 = clearFlag(battler.statuses4, STATUS4_GHASTLY_ECHO)
    }

    // ENDTURN_COILED_UP, :2818-2829.
    const coiledLastMove = battler.lastMove ? dataContext.move(battler.lastMove) : undefined
    if (
      hasFlag(battler.statuses4, STATUS4_COILED) &&
      Boolean(coiledLastMove?.flags?.biteBased) && // FLAG_STRONG_JAW_BOOST; MOVE_NONE has none
      getAbilityStateOf(battler, 'ABILITY_SIDEWINDER') === 0
    ) {
      battler.statuses4 = clearFlag(battler.statuses4, STATUS4_COILED)
    } else {
      // The C's else runs whenever the if does not, including when COILED is clear: it only
      // spends Sidewinder's state, so a nonzero state shields COILED for exactly one end turn.
      setAbilityStateOf(battler, 'ABILITY_SIDEWINDER', 0)
    }
    if (
      hasFlag(battler.statuses4, STATUS4_CUTTHROAT) &&
      isKeenEdgeMove(state, battlerId, battler.lastMove, statusDeps, unmodelled)
    ) {
      battler.statuses4 = clearFlag(battler.statuses4, STATUS4_CUTTHROAT)
    }

    // ENDTURN_TAUNT, :2831-2838.
    if (battler.volatiles.tauntTimer > 0) {
      battler.volatiles.tauntTimer--
    }

    // ENDTURN_YAWN, :2839-2854.
    if (hasFlag(battler.statuses3, STATUS3_YAWN)) {
      const counter = getCounter(battler.statuses3, STATUS3_YAWN)
      const newCounter = counter > 0 ? counter - 1 : 0
      battler.statuses3 = setCounter(battler.statuses3, STATUS3_YAWN, newCounter)
      if (!hasFlag(battler.statuses3, STATUS3_YAWN) && canSleep(state, battlerId, undefined, statusDeps)) {
        cancelMultiTurnMoves(battler)
        const sleepTurns = (state.rng.random16() & 3) + 2
        battler.mon.status1 = setCounter(battler.mon.status1, STATUS1_SLEEP, sleepTurns)
      }
    }

    // ENDTURN_LASER_FOCUS, battle_util.c:2855-2861.
    if (hasFlag(battler.statuses3, STATUS3_LASER_FOCUS)) {
      if (battler.volatiles.laserFocusTimer === 0 || --battler.volatiles.laserFocusTimer === 0) {
        battler.statuses3 = clearFlag(battler.statuses3, STATUS3_LASER_FOCUS)
      }
    }

    // ENDTURN_EMBARGO, :2862-2874.
    if (hasFlag(battler.statuses3, STATUS3_EMBARGO)) {
      if (battler.volatiles.embargoTimer === 0 || --battler.volatiles.embargoTimer === 0) {
        battler.statuses3 = clearFlag(battler.statuses3, STATUS3_EMBARGO)
      }
    }
    battler.volatiles.substituteDestroyedThisTurn = false

    // ENDTURN_MAGNET_RISE, battle_util.c:2875-2884.
    if (hasFlag(battler.statuses3, STATUS3_MAGNET_RISE)) {
      if (battler.volatiles.magnetRiseTimer === 0 || --battler.volatiles.magnetRiseTimer === 0) {
        battler.statuses3 = clearFlag(battler.statuses3, STATUS3_MAGNET_RISE)
      }
    }

    // ENDTURN_TELEKINESIS, :2886-2894.
    if (hasFlag(battler.statuses3, STATUS3_TELEKINESIS)) {
      if (battler.volatiles.telekinesisTimer === 0 || --battler.volatiles.telekinesisTimer === 0) {
        battler.statuses3 = clearFlag(battler.statuses3, STATUS3_TELEKINESIS)
      }
    }

    // ENDTURN_HEALBLOCK, :2896-2906.
    if (hasFlag(battler.statuses3, STATUS3_HEAL_BLOCK)) {
      if (battler.volatiles.healBlockTimer === 0 || --battler.volatiles.healBlockTimer === 0) {
        battler.statuses3 = clearFlag(battler.statuses3, STATUS3_HEAL_BLOCK)
      }
    }

    // ENDTURN_ROOST, :2907-2914.
    if (hasFlag(battler.resourceFlags ?? 0, RESOURCE_FLAG_ROOST)) {
      battler.resourceFlags = clearFlag(battler.resourceFlags ?? 0, RESOURCE_FLAG_ROOST)
      const [r1, r2] = battler.roostTypes ?? ['NORMAL', 'NORMAL']
      battler.mon.types = [r1, r2, battler.mon.types[2]]
    }

    // ENDTURN_ELECTRIFY, :2915-2918 -- clears STATUS4_ELECTRIFIED at end of turn.
    battler.statuses4 = clearFlag(battler.statuses4, STATUS4_ELECTRIFIED)

    // ENDTURN_POWDER, :2919-2921 -- unconditional.
    battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_POWDER)

    // ENDTURN_THROAT_CHOP, battle_util.c:2923-2929 -- timer decrement.
    if (battler.volatiles.throatChopTimer > 0) {
      battler.volatiles.throatChopTimer--
    }

    // ENDTURN_SLOW_START, :2930-2941 -- timer decrement.
    if (battler.volatiles.slowStartTimer > 0) {
      battler.volatiles.slowStartTimer--
    }

    // ENDTURN_SLOW_START's Discipline sub-branch, :2943-2952. GetBattlerHoldEffect(b, FALSE) does NOT go
    // through IsItemNegated (:6526-6527, Klutz/Embargo), so the raw item hold effect is read directly --
    // the same FALSE-mode read accuracyBridge.ts uses for the Ability Shield.
    const rawHoldEffect = battler.mon.itemId ? (dataContext.item(battler.mon.itemId)?.resolvedHoldEffect ?? null) : null
    if (
      battlerHasSimAbility(state, battler, 'ABILITY_DISCIPLINE', true, battlerId, false, dataContext) &&
      !battlerHasSimAbility(state, battler, 'ABILITY_GORILLA_TACTICS', true, battlerId, false, dataContext) &&
      !battlerHasSimAbility(state, battler, 'ABILITY_SAGE_POWER', true, battlerId, false, dataContext) &&
      !CHOICE_HOLD_EFFECTS.includes(rawHoldEffect ?? '') &&
      battler.volatiles.disciplineCounter !== 0
    ) {
      battler.volatiles.disciplineCounter--
      if (battler.volatiles.disciplineCounter === 0) {
        // BattleScript_DisciplineLockEnds (data/battle_scripts_1.s:8119) only prints and ends.
        battler.choicedMove = null
      }
    }

    // ENDTURN_PLASMA_FISTS, :2956-2959 -- clears STATUS4_PLASMA_FISTS (its reader is calculate.ts's attackerPlasmaFists).
    battler.statuses4 = clearFlag(battler.statuses4, STATUS4_PLASMA_FISTS)

    // ENDTURN_GENERIC_BATTLER_TIMERS, :2960-2979.
    // fear (:2961-2964), then CLEAR_ONE_TURN in the C's order (:2966-2970).
    if (!battler.volatiles.started.fear) {
      battler.statuses4 = clearFlag(battler.statuses4, STATUS4_FEAR)
      battler.volatiles.fear = false
    }
    if (!battler.volatiles.started.rapidResponse) {
      battler.volatiles.rapidResponse = false
    }
    if (!battler.volatiles.started.readiedAction) {
      battler.volatiles.readiedAction = false
    }
    if (!battler.volatiles.started.showdownMode) {
      battler.volatiles.showdownMode = false
    }
    if (!battler.volatiles.started.violentRush) {
      battler.volatiles.violentRush = false
    }
    if (!battler.volatiles.started.onTheProwl) {
      battler.volatiles.onTheProwl = false
    }
    // SUBTRACT_VOLATILE_TIMER, in the C's order: dazed, trepidation, drenched (:2975-2977).
    if (battler.volatiles.dazed > 0 && !battler.volatiles.started.dazed) {
      battler.volatiles.dazed--
    }
    if (battler.volatiles.trepidation > 0 && !battler.volatiles.started.trepidation) {
      battler.volatiles.trepidation--
    }
    if (battler.volatiles.drenched > 0 && !battler.volatiles.started.drenched) {
      battler.volatiles.drenched--
    }

    // ENDTURN_BATTLER_COUNT, battle_util.c:2981-2985: record this turn's chosen
    // move into gLastChosenMove before the next turn clears gChosenMoveByBattler.
    battler.lastChosenMove = deps?.chosenMoveByBattler?.[battlerId] ?? null

    // battle-over short-circuit (faint-replacement batch). The C does NOT
    // finish this battler's case list first: DoBattlerEndTurnEffects returns
    // the moment any case fires an effect, and the next BattleTurnPassed call
    // sees gBattleOutcome != 0 (battle_main.c:3479) and never re-enters it, so
    // the state machine is abandoned mid-list. Checking here, after the
    // battler's cases, gives the same observable result: the case that
    // decided the outcome fainted a battler, and a fainted battler's own
    // remaining cases are skipped anyway. Later battlers get nothing either way.
    state.battleOutcome = computeBattleOutcome(state)
    if (state.battleOutcome) break
  }

  return { results, unmodelled }
}
