// Switch-in ability dispatcher and battle-start pass.
//
// Ported from upstream C sources at pinned SHA:
//
// 1. Switch-in ability dispatch (HandleSwitchInAbility, battle_util.c:9103-9204):
//    Invoked during switch-in (Cmd_switchineffects, battle_script_commands.c:5520-5525)
//    and battle start (TryDoEventsBeforeFirstTurn, battle_main.c:3354-3382).
//    - Slot iteration order: walks GetNumPossibleAbilitiesForBattler slots in reverse:
//      abilityNumber = numPossibleAbilities - i (battle_util.c:9108).
//      i = 0 is extra switch-in effects (Commander / Dragon Monotype / Totem, :9113-9176).
//      i = 1 is slot 3 (innates[2], :9108, :9183).
//      i = 2 is slot 2 (innates[1]).
//      i = 3 is slot 1 (innates[0]).
//      i = 4 is slot 0 (ability).
//    - gAbilities[ability].onEntry check (:9184): only abilities with an onEntry hook fire.
//    - IsSuppressed(battler, ability, FALSE) (:9187): suppressed abilities (Neutralizing Gas,
//      Gastro Acid) do not activate.
//    - CheckAndSetSwitchInAbility (:9193, :3929-3942): tracks single activation per slot via
//      gVolatileStructs[battlerId].switchInAbilityDone[GetAbilityIndex(battlerId, ability, FALSE)].
//
// 2. Weather setters (TryChangeBattleWeather, battle_util.c:3721-3743):
//    - Drizzle (abilities.cc:501-514), Drought (:1332-1345), Sand Stream (:1076-1089),
//      Snow Warning (:1798-1811) and their onEntry aliases:
//      - Seaborne (abilities.cc:6467 -> Drizzle)
//      - Storm Cloud (abilities.cc:11903 -> Drizzle)
//      - Orichalcum Pulse (abilities.cc:7437 -> Drought)
//      - Desert Spirit (abilities.cc:7666 -> Sand Stream)
//      - Sand Bender (abilities.cc:9178 -> Sand Stream)
//      - Snowy Wrath (abilities.cc:8295 -> Snow Warning)
//      - Sundae (abilities.cc:11283 -> Snow Warning)
//    - TryChangeBattleWeather rules:
//      - Blocked if WEATHER_PRIMAL_ANY is active (:3725-3727).
//      - Blocked if !WEATHER_HAS_EFFECT (:3728-3730, include/battle_util.h:45-46, fieldEndTurn.ts).
//      - Blocked if matching weather is already active (:3731) -- does not reset duration.
//      - Duration: WEATHER_DURATION (8), extended to WEATHER_DURATION_EXTENDED (12)
//        if battler holds the matching rock (Damp Rock, Heat Rock, Smooth Rock, Icy Rock)
//        per GetBattlerHoldEffect(battler, TRUE) == sWeatherFlagsInfo[weatherEnumId][2] (:3734-3737).
//
// 3. Battle-start pass for leads (TryDoEventsBeforeFirstTurn, battle_main.c:3354-3382):
//    - Runs before turn actions begin (when gBattleResults.battleTurnCounter == 0).
//    - Orders leads by speed (gBattlerByTurnOrder via RecalculateMoveOrder(counter, TRUE), :3356).
//    - Evaluates each live lead mon from fastest to slowest; later weather setters override
//      earlier ones.

import {
  DEFAULT_STAT_STAGE,
  DEFAULT_STAT_STAGE_RATIOS,
  ENUM_WEATHER_FOG,
  ENUM_WEATHER_HAIL,
  ENUM_WEATHER_RAIN,
  ENUM_WEATHER_RAIN_PRIMAL,
  ENUM_WEATHER_SANDSTORM,
  ENUM_WEATHER_STRONG_WINDS,
  ENUM_WEATHER_SUN,
  ENUM_WEATHER_SUN_PRIMAL,
  GRAVITY_DURATION,
  GRAVITY_DURATION_EXTENDED,
  INVERSE_ROOM_DURATION_SHORT,
  MAX_STAT_STAGE,
  MIN_STAT_STAGE,
  NUM_BATTLE_STATS,
  PARTY_SIZE,
  PLEDGE_DURATION,
  QUASH_DURATION,
  SCREEN_DURATION,
  SCREEN_DURATION_SHORT,
  SIDE_STATUS_AURORA_VEIL,
  SIDE_STATUS_FUTUREATTACK,
  SIDE_STATUS_HAZARDS_ANY,
  SIDE_STATUS_LIGHTSCREEN,
  SIDE_STATUS_MIST,
  SIDE_STATUS_REFLECT,
  SIDE_STATUS_SAFEGUARD,
  SIDE_STATUS_SMOKESCREEN,
  SIDE_STATUS_SPIKES,
  SIDE_STATUS_STEALTH_ROCK,
  SIDE_STATUS_STICKY_WEB,
  SIDE_STATUS_TAILWIND,
  SIDE_STATUS_TOXIC_SPIKES,
  STAT_ATK,
  STAT_DEF,
  STAT_SPEED,
  STAT_SPATK,
  STAT_SPDEF,
  STATUS1_ANY,
  STATUS1_BLEED,
  STATUS2_DEFENSE_CURL,
  STATUS2_ENRAGED,
  STATUS2_ESCAPE_PREVENTION,
  STATUS2_NIGHTMARE,
  STATUS2_SUBSTITUTE,
  STATUS2_TRANSFORMED,
  STATUS3_AQUA_RING,
  STATUS3_CHARGED_UP,
  STATUS3_EMBARGO,
  STATUS3_HEAL_BLOCK,
  STATUS3_SEMI_INVULNERABLE,
  STATUS4_COILED,
  STATUS4_CUTTHROAT,
  STATUS_FIELD_ELECTRIC_TERRAIN,
  STATUS_FIELD_GRASSY_TERRAIN,
  STATUS_FIELD_GRAVITY,
  STATUS_FIELD_INVERSE_ROOM,
  STATUS_FIELD_MISTY_TERRAIN,
  STATUS_FIELD_PSYCHIC_TERRAIN,
  STATUS_FIELD_TERRAIN_ANY,
  STATUS_FIELD_TERRAIN_PERMANENT,
  STATUS_FIELD_TOXIC_TERRAIN,
  STATUS_FIELD_TRICK_ROOM,
  TAILWIND_DURATION_SHORT,
  TERRAIN_DURATION,
  TERRAIN_DURATION_EXTENDED,
  TRICK_ROOM_DURATION_SHORT,
  WEATHER_DURATION,
  WEATHER_ANY,
  WEATHER_DURATION_EXTENDED,
  WEATHER_FOG_ANY,
  WEATHER_FOG_PERMANENT,
  WEATHER_FOG_TEMPORARY,
  WEATHER_HAIL_PERMANENT,
  WEATHER_HAIL_TEMPORARY,
  WEATHER_PRIMAL_ANY,
  WEATHER_RAIN_ANY,
  WEATHER_RAIN_PERMANENT,
  WEATHER_RAIN_PRIMAL,
  WEATHER_RAIN_TEMPORARY,
  WEATHER_SANDSTORM_PERMANENT,
  WEATHER_SANDSTORM_TEMPORARY,
  WEATHER_STRONG_WINDS,
  WEATHER_SUN_ANY,
  WEATHER_SUN_PERMANENT,
  WEATHER_SUN_PRIMAL,
  WEATHER_SUN_TEMPORARY,
  clearFlag,
  hasFlag,
  setFlag,
} from './constants'
import type { BattleState, BattlerState, SimPartyMon } from './state'
import type { SimDataContext } from './dataContext'
import type { GroundingContext } from './grounding'
import { isBattlerGrounded } from './grounding'
import { weatherHasEffect } from './fieldEndTurn'
import { canBattlerHeal } from './endTurn'
import { findAbilitySlot, isTerrainActive } from './statusEffects'
import {
  dispatchOnTerrainChange,
  dispatchOnWeatherChange,
  flareBoostHandler,
  handleMimicry,
  protosynthesisHandler,
  quarkDriveHandler,
  toxicBoostHandler,
} from './onWeather'
import {
  B_MSG_DEFENDER_STAT_FELL,
  B_MSG_STAT_WONT_DECREASE,
  battlerHasSimAbility,
  changeStatBuffs,
  dispatchOnStatLowered,
  getHighestAttackingStatId,
  getHighestDefendingStatId,
  getHighestStatId,
  hasAbilityShieldItem,
  isBattlerWeatherAffected,
  isSimAbilitySuppressed,
  MOVE_EFFECT_AFFECTS_USER,
  MOVE_EFFECT_CERTAIN,
  RESET_ALL_STATS,
  RESET_STAT_BUFFS,
  RESET_STAT_DROPS,
  STAT_BUFF_NOT_PROTECT_AFFECTED,
  STAT_BUFF_UPDATE_MOVE_EFFECT,
  runReactiveAbilityEffects,
  tryResetBattlerStatChanges,
} from './statBuffs'
import type { ChosenAction, TurnOrder, TurnOrderContext } from './turnOrder'
import { getFastestBattler, NEUTRAL_TURN_ORDER_CONTEXT, recalculateMoveOrder } from './turnOrder'
import type { HazardDeps } from './hazards'
import { TYPE_ROCK_ID } from './hazards'
import { isBattlerAlive } from './turn'
import { abilitySlotIds, applyTransformCopy, hasAbilityIgnoringSuppression, runOnTailwindStart, updateAbilityStateForNewAbilities } from './moveEffects'
// IsRolePlayBannedAbility (battle_util.c:8428-8436) lives with the other role-play/resuppression
// predicates already extracted for the AI; reuse it rather than duplicating the four-entry table.
import { isRolePlayBannedAbility, PERSISTENT_OR_UNSUPPRESSABLE_ABILITIES } from './ai/aiAbilityHelpers'

const PERSISTENT_OR_UNSUPPRESSABLE_SET = new Set(PERSISTENT_OR_UNSUPPRESSABLE_ABILITIES)
import {
  apeShiftHandler,
  disguiseReformHandler,
  drakelpHeadReformHandler,
  iceFaceReformHandler,
  tryPrimalReversion,
  tryTransformAttacker,
  zeroToHeroHandler,
} from './formChange'

/** abilityHooks.json (data/v2.65beta, pinned SHA) -- every ability id whose
 * `hooks.onEntry` is present. */
export const SWITCH_IN_ABILITY_IDS: ReadonlySet<string> = new Set([
  'ABILITY_AIR_BLOWER', 'ABILITY_AIR_LOCK', 'ABILITY_ANTICIPATION', 'ABILITY_APE_SHIFT', 'ABILITY_AQUATIC',
  'ABILITY_AS_ONE_ICE_RIDER', 'ABILITY_AS_ONE_SHADOW_RIDER', 'ABILITY_ATLAS', 'ABILITY_AURA_BREAK', 'ABILITY_AURORAS_GALE',
  'ABILITY_BARK_SKIN', 'ABILITY_BERSERK_DNA', 'ABILITY_BLIND_RAGE', 'ABILITY_BLISTERING_SUN', 'ABILITY_BLOOD_STAIN',
  'ABILITY_BRUISER', 'ABILITY_BUTTER_UP', 'ABILITY_CHAMPIONS_ENTRANCE', 'ABILITY_CHANGE_OF_HEART', 'ABILITY_CHEAP_TACTICS',
  'ABILITY_CHEATING_DEATH', 'ABILITY_CHILLING_PRESENCE', 'ABILITY_CHRISTMAS_NIGHTMARE', 'ABILITY_CLOUD_NINE', 'ABILITY_CLUELESS',
  'ABILITY_COIL_UP', 'ABILITY_COMATOSE', 'ABILITY_COSTAR', 'ABILITY_COWARD', 'ABILITY_CROWNED_KING',
  'ABILITY_CROWNED_SHIELD', 'ABILITY_CROWNED_SWORD', 'ABILITY_CURIOUS_MEDICINE', 'ABILITY_CURLIPEDE', 'ABILITY_CURSE_OF_FAMINE',
  'ABILITY_CUTTHROAT', 'ABILITY_DARK_AURA', 'ABILITY_DAUNTLESS_SHIELD', 'ABILITY_DEEP_FRIED', 'ABILITY_DELTA_STREAM',
  'ABILITY_DEMOLITIONIST', 'ABILITY_DESERT_SPIRIT', 'ABILITY_DESOLATE_LAND', 'ABILITY_DISGUISE', 'ABILITY_DOOMBRINGER',
  'ABILITY_DOWNLOAD', 'ABILITY_DRACONIC_MIGHT', 'ABILITY_DRACO_MORALE', 'ABILITY_DRAGONFLY', 'ABILITY_DRAGONFRUIT',
  'ABILITY_DRAKELP_HEAD', 'ABILITY_DREAMSCAPE', 'ABILITY_DREAM_WHIMSY', 'ABILITY_DRIZZLE', 'ABILITY_DROUGHT',
  'ABILITY_DUST_CLOUD', 'ABILITY_EDGELORD', 'ABILITY_ELECTRIC_SURGE', 'ABILITY_ELECTRO_BOOSTER', 'ABILITY_EMBODY_ASPECT',
  'ABILITY_EMBODY_ASPECT_CORNERSTONE', 'ABILITY_EMBODY_ASPECT_HEARTHFLAME', 'ABILITY_EMBODY_ASPECT_WELLSPRING', 'ABILITY_ENERGIZED', 'ABILITY_FAIRY_AURA',
  'ABILITY_FAIRY_TALE', 'ABILITY_FEARMONGER', 'ABILITY_FEY_FLIGHT', 'ABILITY_FIRES_WRATH', 'ABILITY_FLAME_COAT',
  'ABILITY_FLARE_BOOST', 'ABILITY_FLOWER_GIFT', 'ABILITY_FOAMY_WEB', 'ABILITY_FOOD_LOVERS', 'ABILITY_FORECAST',
  'ABILITY_FOREWARN', 'ABILITY_FRISK', 'ABILITY_FROSTY_PRESCENCE', 'ABILITY_FUNERAL_PYRE', 'ABILITY_FURNACE',
  'ABILITY_GALLANTRY', 'ABILITY_GENERATOR', 'ABILITY_GLEAM_EYES', 'ABILITY_GRASSY_SURGE', 'ABILITY_GRAVITY_WELL',
  'ABILITY_GREATER_SPIRIT', 'ABILITY_GROUNDED', 'ABILITY_HADRON_ENGINE', 'ABILITY_HALF_DRAKE', 'ABILITY_HEADSTRONG',
  'ABILITY_HOSPITALITY', 'ABILITY_HOT_COALS', 'ABILITY_HOVER', 'ABILITY_ICE_AGE', 'ABILITY_ICE_FACE',
  'ABILITY_IMPOSTER', 'ABILITY_INTIMIDATE', 'ABILITY_INTREPID_SWORD', 'ABILITY_INVERSE_ROOM', 'ABILITY_I_AM_STEVE',
  'ABILITY_JUMP_SCARE', 'ABILITY_KING_OF_THE_JUNGLE', 'ABILITY_KOMODO', 'ABILITY_LAWNMOWER', 'ABILITY_LETHARGY',
  'ABILITY_LETS_DANCE', 'ABILITY_LETS_ROLL', 'ABILITY_LIGHTNING_BORN', 'ABILITY_LIGHT_SABER', 'ABILITY_LOCUST_SWARM',
  'ABILITY_LOW_BLOW', 'ABILITY_LOW_VISIBILITY', 'ABILITY_MADNESS_ENHANCEMENT', 'ABILITY_MAJESTIC_MOTH', 'ABILITY_MALICIOUS',
  'ABILITY_MASHED_POTATO', 'ABILITY_METALLIC', 'ABILITY_METALLIC_JAWS', 'ABILITY_MIMICRY', 'ABILITY_MISTY_SURGE',
  'ABILITY_MOB_BOSS', 'ABILITY_MOLD_BREAKER', 'ABILITY_MOLTEN_CORE', 'ABILITY_MONKEY_BUSINESS', 'ABILITY_MONSTER_MASH',
  'ABILITY_NEUTRALIZING_FOG', 'ABILITY_NIHIL_BLASTER', 'ABILITY_NORTH_WIND', 'ABILITY_OMINOUS_SHROUD', 'ABILITY_ON_THE_PROWL',
  'ABILITY_ORICHALCUM_PULSE', 'ABILITY_OVERCAST', 'ABILITY_OVERWATCH', 'ABILITY_PARASITIC_SPORES', 'ABILITY_PASTEL_VEIL',
  'ABILITY_PATCHWORK', 'ABILITY_PERMANENCE', 'ABILITY_PETAL_SHIELD', 'ABILITY_PETRIFY', 'ABILITY_PHANTOM',
  'ABILITY_PHANTOM_THIEF', 'ABILITY_PICKUP', 'ABILITY_PIXIE_POWER', 'ABILITY_POSEIDONS_DOMINION', 'ABILITY_POWDER_BURST',
  'ABILITY_POWER_OF_ALCHEMY', 'ABILITY_POWER_OUTAGE', 'ABILITY_PRESSURE', 'ABILITY_PRIMORDIAL_SEA', 'ABILITY_PROTOSYNTHESIS',
  'ABILITY_PSYCHIC_SURGE', 'ABILITY_PURIFYING_WATERS', 'ABILITY_QUARK_DRIVE', 'ABILITY_RAINBOW_SCALES', 'ABILITY_RAPID_RESPONSE',
  'ABILITY_READIED_ACTION', 'ABILITY_REJECTION', 'ABILITY_REVELATION', 'ABILITY_ROCKY_EXTERIOR', 'ABILITY_ROCK_ARMOR',
  'ABILITY_ROSE_GARDEN', 'ABILITY_ROYAL_DECREE', 'ABILITY_SALT_CIRCLE', 'ABILITY_SAND_BENDER', 'ABILITY_SAND_PIT',
  'ABILITY_SAND_STREAM', 'ABILITY_SCARE', 'ABILITY_SCARECROW', 'ABILITY_SCHOOLING', 'ABILITY_SCREEN_CLEANER',
  'ABILITY_SEABORNE', 'ABILITY_SEA_GUARDIAN', 'ABILITY_SHIELDS_DOWN', 'ABILITY_SHOWDOWN_MODE', 'ABILITY_SIDEWINDER',
  'ABILITY_SLOW_START', 'ABILITY_SNOWY_WRATH', 'ABILITY_SNOW_WARNING', 'ABILITY_SOOTHING_AROMA', 'ABILITY_SOOTHSAYER',
  'ABILITY_SPIDER_LAIR', 'ABILITY_SPIDER_LAIR_UPGRADE', 'ABILITY_SPYWARE', 'ABILITY_STORM_CLOUD', 'ABILITY_SUNDAE',
  'ABILITY_SUN_WORSHIP', 'ABILITY_SUPERCELL', 'ABILITY_SUPPRESS', 'ABILITY_SUPREME_OVERLORD', 'ABILITY_SWAMP_THING',
  'ABILITY_TALON_TRAP', 'ABILITY_TAR_TOSS', 'ABILITY_TASTE_THE_RAINBOW', 'ABILITY_TELEKINETIC', 'ABILITY_TERAFORM_ZERO',
  'ABILITY_TERAVOLT', 'ABILITY_TERRIFY', 'ABILITY_TOXIC_BOOST', 'ABILITY_TOXIC_SPILL', 'ABILITY_TOXIC_SURGE',
  'ABILITY_TRACE', 'ABILITY_TRASH_HEAP', 'ABILITY_TRICKSTER', 'ABILITY_TURBOBLAZE', 'ABILITY_TURF_WAR',
  'ABILITY_TWISTED_DIMENSION', 'ABILITY_UNNERVE', 'ABILITY_VIOLENT_RUSH', 'ABILITY_VOLTRON', 'ABILITY_WATCH_YOUR_STEP',
  'ABILITY_WATERBORNE', 'ABILITY_WATER_VEIL', 'ABILITY_WEB_SPINNER', 'ABILITY_WHITE_SMOKE', 'ABILITY_WILDFIRE',
  'ABILITY_WIND_RAGE', 'ABILITY_WIND_RIDER', 'ABILITY_WINTER_THRONE', 'ABILITY_WISHMAKER', 'ABILITY_WITCH_BROOM',
  'ABILITY_WOODLAND_CURSE', 'ABILITY_YUKI_ONNA', 'ABILITY_ZEN_GARDEN', 'ABILITY_ZEN_MODE', 'ABILITY_ZERO_TO_HERO',
])

/**
 * Ported weather setters and their onEntry aliases:
 * - ABILITY_DRIZZLE (abilities.cc:501-514)
 * - ABILITY_SEABORNE (abilities.cc:6467, alias Impl<ABILITY_DRIZZLE>.onEntry)
 * - ABILITY_STORM_CLOUD (abilities.cc:11903, alias Impl<ABILITY_DRIZZLE>.onEntry)
 * - ABILITY_DROUGHT (abilities.cc:1332-1345)
 * - ABILITY_ORICHALCUM_PULSE (abilities.cc:7437, alias Impl<ABILITY_DROUGHT>.onEntry)
 * - ABILITY_SAND_STREAM (abilities.cc:1076-1089)
 * - ABILITY_DESERT_SPIRIT (abilities.cc:7666, alias Impl<ABILITY_SAND_STREAM>.onEntry)
 * - ABILITY_SAND_BENDER (abilities.cc:9178, alias Impl<ABILITY_SAND_STREAM>.onEntry)
 * - ABILITY_SNOW_WARNING (abilities.cc:1798-1811)
 * - ABILITY_SNOWY_WRATH (abilities.cc:8295, alias Impl<ABILITY_SNOW_WARNING>.onEntry)
 * - ABILITY_SUNDAE (abilities.cc:11283, alias Impl<ABILITY_SNOW_WARNING>.onEntry)
 */
export const WEATHER_SETTER_MAP: Readonly<Record<string, number>> = {
  ABILITY_DRIZZLE: ENUM_WEATHER_RAIN,
  ABILITY_SEABORNE: ENUM_WEATHER_RAIN,
  ABILITY_STORM_CLOUD: ENUM_WEATHER_RAIN,
  ABILITY_DROUGHT: ENUM_WEATHER_SUN,
  ABILITY_ORICHALCUM_PULSE: ENUM_WEATHER_SUN,
  ABILITY_SAND_STREAM: ENUM_WEATHER_SANDSTORM,
  ABILITY_DESERT_SPIRIT: ENUM_WEATHER_SANDSTORM,
  ABILITY_SAND_BENDER: ENUM_WEATHER_SANDSTORM,
  ABILITY_SNOW_WARNING: ENUM_WEATHER_HAIL,
  ABILITY_SNOWY_WRATH: ENUM_WEATHER_HAIL,
  ABILITY_SUNDAE: ENUM_WEATHER_HAIL,
  ABILITY_DESOLATE_LAND: ENUM_WEATHER_SUN_PRIMAL,
  ABILITY_PRIMORDIAL_SEA: ENUM_WEATHER_RAIN_PRIMAL,
  ABILITY_DELTA_STREAM: ENUM_WEATHER_STRONG_WINDS,
  ABILITY_LOW_VISIBILITY: ENUM_WEATHER_FOG,
}

/**
 * Ported terrain setters and their onEntry aliases:
 * - ABILITY_ELECTRIC_SURGE (abilities.cc:3144-3155)
 * - ABILITY_HADRON_ENGINE (abilities.cc:7467-7468, alias Impl<ABILITY_ELECTRIC_SURGE>.onEntry)
 * - ABILITY_PSYCHIC_SURGE (abilities.cc:3160-3167)
 * - ABILITY_MISTY_SURGE (abilities.cc:3172-3179)
 * - ABILITY_GRASSY_SURGE (abilities.cc:3184-3191)
 * - ABILITY_KING_OF_THE_JUNGLE (abilities.cc:12580-12581, alias Impl<ABILITY_GRASSY_SURGE>.onEntry)
 * - ABILITY_TOXIC_SURGE (abilities.cc:10134-10141)
 */
export const TERRAIN_SETTER_MAP: Readonly<Record<string, number>> = {
  ABILITY_ELECTRIC_SURGE: STATUS_FIELD_ELECTRIC_TERRAIN,
  ABILITY_HADRON_ENGINE: STATUS_FIELD_ELECTRIC_TERRAIN,
  ABILITY_PSYCHIC_SURGE: STATUS_FIELD_PSYCHIC_TERRAIN,
  ABILITY_MISTY_SURGE: STATUS_FIELD_MISTY_TERRAIN,
  ABILITY_GRASSY_SURGE: STATUS_FIELD_GRASSY_TERRAIN,
  ABILITY_KING_OF_THE_JUNGLE: STATUS_FIELD_GRASSY_TERRAIN,
  ABILITY_TOXIC_SURGE: STATUS_FIELD_TOXIC_TERRAIN,
}

/**
 * Cycles 148 / 148b / 148c: 31 UseEntryMove abilities (battle_util.c:3994-4019, abilities.cc).
 * Queues an out-of-turn attack via gQueuedExtraAttackData with falseSwipe: true.
 */
export const PORTED_ENTRY_MOVE_MAP: Readonly<Record<string, { move: string; movePower: number }>> = {
  ABILITY_LOW_BLOW: { move: 'MOVE_FEINT_ATTACK', movePower: 40 },
  ABILITY_CHEAP_TACTICS: { move: 'MOVE_SCRATCH', movePower: 40 },
  ABILITY_MONKEY_BUSINESS: { move: 'MOVE_TICKLE', movePower: 0 },
  ABILITY_DUST_CLOUD: { move: 'MOVE_SAND_ATTACK', movePower: 0 },
  ABILITY_TRICKSTER: { move: 'MOVE_DISABLE', movePower: 0 },
  ABILITY_SUPPRESS: { move: 'MOVE_TORMENT', movePower: 0 },
  ABILITY_TELEKINETIC: { move: 'MOVE_TELEKINESIS', movePower: 0 },
  ABILITY_POWDER_BURST: { move: 'MOVE_POWDER', movePower: 0 },
  ABILITY_MONSTER_MASH: { move: 'MOVE_TRICK_OR_TREAT', movePower: 0 },
  ABILITY_PHANTOM_THIEF: { move: 'MOVE_SPECTRAL_THIEF', movePower: 40 },
  ABILITY_SAND_PIT: { move: 'MOVE_SAND_TOMB', movePower: 20 },
  ABILITY_CHILLING_PRESENCE: { move: 'MOVE_ICY_WIND', movePower: 10 },
  ABILITY_DOOMBRINGER: { move: 'MOVE_DOOM_DESIRE', movePower: 0 },
  ABILITY_WISHMAKER: { move: 'MOVE_WISH', movePower: 0 },
  ABILITY_CHANGE_OF_HEART: { move: 'MOVE_HEART_SWAP', movePower: 0 },
  ABILITY_WEB_SPINNER: { move: 'MOVE_STRING_SHOT', movePower: 0 },
  ABILITY_DRACO_MORALE: { move: 'MOVE_DRAGON_CHEER', movePower: 0 },
  ABILITY_DREAM_WHIMSY: { move: 'MOVE_YAWN', movePower: 0 },
  ABILITY_WILDFIRE: { move: 'MOVE_FIRE_SPIN', movePower: 0 },
  ABILITY_JUMP_SCARE: { move: 'MOVE_ASTONISH', movePower: 0 },
  ABILITY_TAR_TOSS: { move: 'MOVE_TAR_SHOT', movePower: 0 },
  ABILITY_WIND_RAGE: { move: 'MOVE_DEFOG', movePower: 0 },
  ABILITY_POSEIDONS_DOMINION: { move: 'MOVE_WHIRLPOOL', movePower: 0 },
  ABILITY_WOODLAND_CURSE: { move: 'MOVE_FORESTS_CURSE', movePower: 0 },
  // Cycle 148c -- the last 7.
  ABILITY_NEUTRALIZING_FOG: { move: 'MOVE_DEFOG', movePower: 0 },
  ABILITY_ROYAL_DECREE: { move: 'MOVE_GLARE', movePower: 0 },
  ABILITY_FROSTY_PRESCENCE: { move: 'MOVE_MIST', movePower: 0 },
  ABILITY_LETS_DANCE: { move: 'MOVE_TEETER_DANCE', movePower: 0 },
  ABILITY_I_AM_STEVE: { move: 'MOVE_NO_RETREAT', movePower: 0 },
  ABILITY_MASHED_POTATO: { move: 'MOVE_SYRUP_BOMB', movePower: 0 },
  ABILITY_ELECTRO_BOOSTER: { move: 'MOVE_MAGNET_RISE', movePower: 0 },
}

interface WeatherFlagInfo {
  tempFlag: number
  permFlag: number
  extendingHoldEffect: string | null
}

/** sWeatherFlagsInfo, battle_util.c:3710-3719. */
const WEATHER_FLAGS_INFO: Record<number, WeatherFlagInfo> = {
  [ENUM_WEATHER_RAIN]: {
    tempFlag: WEATHER_RAIN_TEMPORARY,
    permFlag: WEATHER_RAIN_PERMANENT,
    extendingHoldEffect: 'HOLD_EFFECT_DAMP_ROCK',
  },
  [ENUM_WEATHER_RAIN_PRIMAL]: {
    tempFlag: WEATHER_RAIN_PRIMAL,
    permFlag: WEATHER_RAIN_PRIMAL,
    extendingHoldEffect: 'HOLD_EFFECT_DAMP_ROCK',
  },
  [ENUM_WEATHER_SUN]: {
    tempFlag: WEATHER_SUN_TEMPORARY,
    permFlag: WEATHER_SUN_PERMANENT,
    extendingHoldEffect: 'HOLD_EFFECT_HEAT_ROCK',
  },
  [ENUM_WEATHER_SUN_PRIMAL]: {
    tempFlag: WEATHER_SUN_PRIMAL,
    permFlag: WEATHER_SUN_PRIMAL,
    extendingHoldEffect: 'HOLD_EFFECT_HEAT_ROCK',
  },
  [ENUM_WEATHER_SANDSTORM]: {
    tempFlag: WEATHER_SANDSTORM_TEMPORARY,
    permFlag: WEATHER_SANDSTORM_PERMANENT,
    extendingHoldEffect: 'HOLD_EFFECT_SMOOTH_ROCK',
  },
  [ENUM_WEATHER_HAIL]: {
    tempFlag: WEATHER_HAIL_TEMPORARY,
    permFlag: WEATHER_HAIL_PERMANENT,
    extendingHoldEffect: 'HOLD_EFFECT_ICY_ROCK',
  },
  [ENUM_WEATHER_STRONG_WINDS]: {
    tempFlag: WEATHER_STRONG_WINDS,
    permFlag: WEATHER_STRONG_WINDS,
    extendingHoldEffect: null,
  },
  [ENUM_WEATHER_FOG]: {
    tempFlag: WEATHER_FOG_TEMPORARY,
    permFlag: WEATHER_FOG_PERMANENT,
    extendingHoldEffect: 'HOLD_EFFECT_SMOKE_BALL',
  },
}

/**
 * TryChangeBattleWeather, battle_util.c:3721-3743.
 *
 * - FLAG_PERMANENT_UNCHANGEABLE_WEATHER (:3722) is an overworld flag the sim does not model.
 * - Fails if WEATHER_PRIMAL_ANY is active, unless the battler has Desolate Land / Primordial Sea /
 *   Delta Stream (BATTLER_HAS_ABILITY, :3725-3727). viaAbility is unused in the C body.
 * - Fails if !WEATHER_HAS_EFFECT (:3728-3730, include/battle_util.h:45-46, fieldEndTurn.ts:390-396).
 * - Fails if already active (gBattleWeather & (sWeatherFlagsInfo[weather][0] | sWeatherFlagsInfo[weather][1])) (:3731).
 * - Sets gBattleWeather = sWeatherFlagsInfo[weather][0] (:3732).
 * - Sets gFieldTimers.started.weather = TRUE (:3733).
 * - Sets gWishFutureKnock.weatherDuration to WEATHER_DURATION_EXTENDED (12) if GetBattlerHoldEffect matches,
 *   else WEATHER_DURATION (8) (:3734-3737, include/battle_util.h:50-51).
 */
export function tryChangeBattleWeather(
  state: BattleState,
  battlerId: number,
  weatherEnum: number,
  _viaAbility: boolean,
  deps: { grounding: GroundingContext; dataContext: SimDataContext },
): boolean {
  if (hasFlag(state.field.weather, WEATHER_PRIMAL_ANY)) {
    const battler = state.battlers[battlerId]
    const hasPrimalAbility =
      !!battler &&
      ['ABILITY_DESOLATE_LAND', 'ABILITY_PRIMORDIAL_SEA', 'ABILITY_DELTA_STREAM'].some((ab) =>
        battlerHasSimAbility(state, battler, ab, false, battlerId, false, deps.dataContext),
      )
    if (!hasPrimalAbility) return false
  }

  if (
    weatherEnum !== ENUM_WEATHER_SUN_PRIMAL &&
    weatherEnum !== ENUM_WEATHER_RAIN_PRIMAL &&
    weatherEnum !== ENUM_WEATHER_STRONG_WINDS &&
    !weatherHasEffect(state, deps.grounding)
  ) {
    return false
  }

  const info = WEATHER_FLAGS_INFO[weatherEnum]
  if (!info) return false

  if (hasFlag(state.field.weather, info.tempFlag | info.permFlag)) {
    return false
  }

  state.field.weather = info.tempFlag
  state.field.timers.started.weather = true

  const isPrimal =
    weatherEnum === ENUM_WEATHER_SUN_PRIMAL ||
    weatherEnum === ENUM_WEATHER_RAIN_PRIMAL ||
    weatherEnum === ENUM_WEATHER_STRONG_WINDS

  if (isPrimal) {
    // SetPermanentWeather, battle_util.c:3750: gWishFutureKnock.weatherDuration = 255;
    state.field.weatherDuration = 255
  } else {
    const heldEffect = deps.grounding.holdEffectOf(battlerId)
    const isExtended = info.extendingHoldEffect !== null && heldEffect === info.extendingHoldEffect
    state.field.weatherDuration = isExtended ? WEATHER_DURATION_EXTENDED : WEATHER_DURATION
  }

  return true
}

/**
 * SetPermanentWeather, battle_util.c:3745-3757.
 * Sets permanent weather (e.g. ENUM_WEATHER_SUN_PRIMAL) and duration to 255.
 */
export function setPermanentWeather(state: BattleState, weatherEnum: number): boolean {
  const info = WEATHER_FLAGS_INFO[weatherEnum]
  if (!info) return false
  state.field.weather = info.tempFlag
  state.field.timers.started.weather = true
  state.field.weatherDuration = 255
  return true
}

/**
 * TryChangeBattleTerrain, battle_util.c:3778-3795.
 *
 * - Fails if matching terrain is already active (gFieldStatuses & statusFlag).
 * - Fails if STATUS_FIELD_TERRAIN_PERMANENT is active.
 * - Clears STATUS_FIELD_TERRAIN_ANY from gFieldStatuses.
 * - Sets statusFlag on gFieldStatuses.
 * - Sets gFieldTimers.started.terrain = TRUE.
 * - Sets gFieldTimers.terrainBattlerId = battler.
 * - Sets gFieldTimers.terrainTimer to TERRAIN_DURATION_EXTENDED (12) if battler holds
 *   Terrain Extender (HOLD_EFFECT_TERRAIN_EXTENDER), else TERRAIN_DURATION (8).
 */
export function tryChangeBattleTerrain(
  state: BattleState,
  battlerId: number,
  terrainFlag: number,
  deps: { grounding: GroundingContext },
): boolean {
  if (
    hasFlag(state.field.statuses, terrainFlag) ||
    hasFlag(state.field.statuses, STATUS_FIELD_TERRAIN_PERMANENT)
  ) {
    return false
  }

  state.field.statuses = clearFlag(state.field.statuses, STATUS_FIELD_TERRAIN_ANY)
  state.field.statuses = setFlag(state.field.statuses, terrainFlag)
  state.field.timers.started.terrain = true
  state.field.timers.terrainBattlerId = battlerId

  const heldEffect = deps.grounding.holdEffectOf(battlerId)
  state.field.timers.terrainTimer =
    heldEffect === 'HOLD_EFFECT_TERRAIN_EXTENDER' ? TERRAIN_DURATION_EXTENDED : TERRAIN_DURATION

  return true
}

/**
 * Sets Tailwind on the specified side.
 * - Cmd_settailwind (battle_script_commands.c:10961-10973)
 * - Impl<ABILITY_AIR_BLOWER>.onEntry (abilities.cc:1388-1402)
 */
export function trySetTailwind(
  state: BattleState,
  side: number,
  battlerId: number,
  duration: number = TAILWIND_DURATION_SHORT,
): boolean {
  const sideState = state.sides[side]
  if (!sideState) return false
  if (hasFlag(sideState.statuses, SIDE_STATUS_TAILWIND)) {
    return false
  }

  sideState.timers.started.tailwind = true
  sideState.statuses = setFlag(sideState.statuses, SIDE_STATUS_TAILWIND)
  sideState.timers.tailwindBattlerId = battlerId
  sideState.timers.tailwindTimer = duration
  return true
}

/**
 * Sets Sticky Web on the specified side.
 * - Cmd_setstickyweb (battle_script_commands.c:11462-11472)
 * - Impl<ABILITY_SPIDER_LAIR>.onEntry (abilities.cc:4383-4393)
 * - Impl<ABILITY_SPIDER_LAIR_UPGRADE>.onEntry (abilities.cc:9253-9263)
 */
export function trySetStickyWeb(
  state: BattleState,
  side: number,
  timer: number = 0,
  startedSpiderWeb: boolean = false,
): boolean {
  const sideState = state.sides[side]
  if (!sideState) return false
  if (hasFlag(sideState.statuses, SIDE_STATUS_STICKY_WEB)) {
    return false
  }

  sideState.statuses = setFlag(sideState.statuses, SIDE_STATUS_STICKY_WEB)
  sideState.timers.stickyWebTimer = timer
  if (startedSpiderWeb) {
    sideState.timers.started.spiderWeb = true
  }
  return true
}

/**
 * Sets Aurora Veil on the specified side.
 * - Impl<ABILITY_NORTH_WIND>.onEntry (abilities.cc:4482-4495)
 */
export function trySetAuroraVeil(
  state: BattleState,
  side: number,
  battlerId: number,
  deps: { grounding: GroundingContext; dataContext: SimDataContext },
): boolean {
  const sideState = state.sides[side]
  const battler = state.battlers[battlerId]
  if (!sideState || !battler) return false

  const hasScreenCleaner = battlerHasSimAbility(
    state,
    battler,
    'ABILITY_SCREEN_CLEANER',
    false,
    battlerId,
    false,
    deps.dataContext,
  )
  if (hasFlag(sideState.statuses, SIDE_STATUS_AURORA_VEIL) && !hasScreenCleaner) {
    return false
  }

  sideState.timers.started.auroraVeil = true
  sideState.statuses = setFlag(sideState.statuses, SIDE_STATUS_AURORA_VEIL)
  const isLightClay = deps.grounding.holdEffectOf(battlerId) === 'HOLD_EFFECT_LIGHT_CLAY'
  sideState.timers.auroraVeilTimer = isLightClay ? SCREEN_DURATION : SCREEN_DURATION_SHORT
  return true
}

/**
 * Impl<ABILITY_WHITE_SMOKE>.onEntry (abilities.cc:1367-1376). It sets only the timer, not SIDE_STATUS_SMOKESCREEN,
 * and its Light Clay test compares GetBattlerHoldEffect() to ITEM_LIGHT_CLAY (an item id, 294), not to
 * HOLD_EFFECT_LIGHT_CLAY -- read here as never matching, so the duration is always SCREEN_DURATION_SHORT.
 */
export function trySetSmokescreen(state: BattleState, side: number, battlerId: number): boolean {
  const sideState = state.sides[side]
  if (!sideState) return false
  if (sideState.timers.smokescreenTimer > 0) {
    return false
  }

  sideState.timers.smokescreenTimer = SCREEN_DURATION_SHORT
  sideState.timers.started.smokescreen = true
  sideState.timers.smokescreenBattler = battlerId
  return true
}

/**
 * TryRemoveScreens, battle_util.c:8359-8385.
 * Removes screens (Reflect, Light Screen, Aurora Veil, Smokescreen) from both sides.
 */
export function tryRemoveScreens(state: BattleState): boolean {
  let removed = false
  const screenMask =
    SIDE_STATUS_REFLECT | SIDE_STATUS_LIGHTSCREEN | SIDE_STATUS_AURORA_VEIL | SIDE_STATUS_SMOKESCREEN
  for (let side = 0; side < state.sides.length; side++) {
    const sideState = state.sides[side]
    if (!sideState) continue
    if (hasFlag(sideState.statuses, screenMask)) {
      sideState.statuses = clearFlag(sideState.statuses, screenMask)
      sideState.timers.reflectTimer = 0
      sideState.timers.lightscreenTimer = 0
      sideState.timers.auroraVeilTimer = 0
      sideState.timers.smokescreenTimer = 0
      removed = true
    }
  }
  return removed
}

/**
 * Sets Gravity on the field.
 * - Impl<ABILITY_ATLAS>.onEntry (abilities.cc:5530-5541) -> GRAVITY_DURATION_EXTENDED (8)
 * - Impl<ABILITY_GRAVITY_WELL>.onEntry (abilities.cc:5741-5746) -> GRAVITY_DURATION (5)
 */
export function trySetGravity(state: BattleState, duration: number): boolean {
  if (hasFlag(state.field.statuses, STATUS_FIELD_GRAVITY)) {
    return false
  }
  state.field.timers.started.gravity = true
  state.field.timers.gravityTimer = duration
  state.field.statuses = setFlag(state.field.statuses, STATUS_FIELD_GRAVITY)
  return true
}

/**
 * Sets Trick Room on the field.
 * - Impl<ABILITY_TWISTED_DIMENSION>.onEntry (abilities.cc:4458-4468) -> TRICK_ROOM_DURATION_SHORT (3)
 */
export function trySetTrickRoom(state: BattleState, duration: number = TRICK_ROOM_DURATION_SHORT): boolean {
  if (hasFlag(state.field.statuses, STATUS_FIELD_TRICK_ROOM)) {
    return false
  }
  state.field.timers.started.trickRoom = true
  state.field.statuses = setFlag(state.field.statuses, STATUS_FIELD_TRICK_ROOM)
  state.field.timers.trickRoomTimer = duration
  return true
}

/**
 * Sets Inverse Room on the field.
 * - Impl<ABILITY_INVERSE_ROOM>.onEntry (abilities.cc:6131-6141) -> INVERSE_ROOM_DURATION_SHORT (3)
 */
export function trySetInverseRoom(state: BattleState, duration: number = INVERSE_ROOM_DURATION_SHORT): boolean {
  if (hasFlag(state.field.statuses, STATUS_FIELD_INVERSE_ROOM)) {
    return false
  }
  state.field.timers.started.inverseRoom = true
  state.field.statuses = setFlag(state.field.statuses, STATUS_FIELD_INVERSE_ROOM)
  state.field.timers.inverseRoomTimer = duration
  return true
}

/**
 * Sets Toxic Spikes on the specified side.
 * - Impl<ABILITY_ROSE_GARDEN>.onEntry (abilities.cc:9338-9349) -> 2 layers
 */
export function trySetToxicSpikes(state: BattleState, side: number, amount: number = 2): boolean {
  const sideState = state.sides[side]
  if (!sideState) return false
  if (sideState.timers.toxicSpikesAmount >= 2) return false

  sideState.timers.toxicSpikesAmount = Math.min(amount, 2)
  sideState.statuses = setFlag(sideState.statuses, SIDE_STATUS_TOXIC_SPIKES)
  return true
}

/**
 * Sets Spikes on the specified side.
 * - Impl<ABILITY_WATCH_YOUR_STEP>.onEntry (abilities.cc:7302-7313) -> +2 layers up to 3
 */
export function trySetSpikes(state: BattleState, side: number, addLayers: number = 2): boolean {
  const sideState = state.sides[side]
  if (!sideState) return false
  if (sideState.timers.spikesAmount >= 3) return false

  sideState.timers.spikesAmount = Math.min(sideState.timers.spikesAmount + addLayers, 3)
  sideState.statuses = setFlag(sideState.statuses, SIDE_STATUS_SPIKES)
  return true
}

/**
 * Sets Swamp on the specified side.
 * - Impl<ABILITY_SWAMP_THING>.onEntry (abilities.cc:10684-10692) -> PLEDGE_DURATION (3)
 */
export function trySetSwamp(state: BattleState, side: number, duration: number = PLEDGE_DURATION): boolean {
  const sideState = state.sides[side]
  if (!sideState) return false
  if (sideState.timers.swampTimer > 0) return false

  sideState.timers.started.swamp = true
  sideState.timers.swampTimer = duration
  return true
}

/**
 * GetAbilityIndex, battle_util.c:9299-9313.
 * Returns the first slot index (0..3) with the given ability that is not suppressed.
 */
function getAbilityIndex(
  state: BattleState,
  battler: BattlerState,
  abilityId: string,
  dataContext: SimDataContext,
): number {
  const slots = [
    battler.mon.abilities.ability,
    battler.mon.abilities.innates[0],
    battler.mon.abilities.innates[1],
    battler.mon.abilities.innates[2],
  ]
  for (let i = 0; i < slots.length; i++) {
    if (slots[i] === abilityId) {
      if (!isSimAbilitySuppressed(state, battler, abilityId, false, battler.id, false, dataContext)) {
        return i
      } else {
        return slots.length
      }
    }
  }
  return slots.length
}

/**
 * CheckAndSetSwitchInAbility, battle_util.c:3929-3942.
 * Ensures each switch-in ability fires at most once per switch-in.
 */
function checkAndSetSwitchInAbility(
  state: BattleState,
  battler: BattlerState,
  abilityId: string,
  dataContext: SimDataContext,
): boolean {
  const index = getAbilityIndex(state, battler, abilityId, dataContext)
  if (index >= 4) return false
  if (!battler.volatiles.switchInAbilityDone[index]) {
    battler.volatiles.switchInAbilityDone[index] = true
    return true
  }
  return false
}

/**
 * DisableSwitchInAbility, battle_util.c:3922-3927.
 * Marks the given ability slot on the battler as switchInAbilityDone.
 */
export function disableSwitchInAbility(
  state: BattleState,
  battlerId: number,
  abilityId: string,
  dataContext: SimDataContext,
): void {
  const battler = state.battlers[battlerId]
  if (!battler) return
  const index = getAbilityIndex(state, battler, abilityId, dataContext)
  if (index < 4) {
    battler.volatiles.switchInAbilityDone[index] = true
  }
}

/**
 * GetSingleUseAbilityCounter, battle_util.c:3954-3958.
 * Reads gBattleStruct->singleuseability[gBattlerPartyIndexes[battler]][index][GetBattlerSide(battler)].
 */
export function getSingleUseAbilityCounter(
  state: BattleState,
  battlerId: number,
  abilityId: string,
  dataContext: SimDataContext,
): number {
  const battler = state.battlers[battlerId]
  if (!battler) return -1
  const index = getAbilityIndex(state, battler, abilityId, dataContext)
  if (index >= 4) return -1
  const partyIndex = battler.partyIndex
  const side = battlerId & 1
  return state.singleUseAbility?.[partyIndex]?.[index]?.[side] ?? 0
}

/**
 * SetSingleUseAbilityCounter, battle_util.c:3960-3965.
 * Writes gBattleStruct->singleuseability[gBattlerPartyIndexes[battler]][index][GetBattlerSide(battler)].
 */
export function setSingleUseAbilityCounter(
  state: BattleState,
  battlerId: number,
  abilityId: string,
  value: number,
  dataContext: SimDataContext,
): void {
  const battler = state.battlers[battlerId]
  if (!battler) return
  const index = getAbilityIndex(state, battler, abilityId, dataContext)
  if (index >= 4) return
  const partyIndex = battler.partyIndex
  const side = battlerId & 1
  if (state.singleUseAbility?.[partyIndex]?.[index]) {
    state.singleUseAbility[partyIndex][index][side] = value
  }
}

/**
 * GetOncePerTurnAbilityCounter, battle_util.c:1701-1707.
 * Reads gTurnStructs[battler].turnAbilityTriggers[index].
 */
export function getOncePerTurnAbilityCounter(
  state: BattleState,
  battlerId: number,
  abilityId: string,
  dataContext: SimDataContext,
): number {
  const battler = state.battlers[battlerId]
  if (!battler) return 0
  const index = getAbilityIndex(state, battler, abilityId, dataContext)
  if (index >= 4) return 0
  return battler.turn.turnAbilityTriggers[index] ?? 0
}

/**
 * SetOncePerTurnAbilityCounter, battle_util.c:1709-1715.
 * Writes gTurnStructs[battler].turnAbilityTriggers[index].
 */
export function setOncePerTurnAbilityCounter(
  state: BattleState,
  battlerId: number,
  abilityId: string,
  value: number,
  dataContext: SimDataContext,
): void {
  const battler = state.battlers[battlerId]
  if (!battler) return
  const index = getAbilityIndex(state, battler, abilityId, dataContext)
  if (index >= 4) return
  battler.turn.turnAbilityTriggers[index] = value
}

/**
 * CheckAndSetOncePerTurnAbility, battle_util.c:1717-1728.
 * Checks if the turnAbilityTriggers counter is 0, increments it, and returns true.
 */
export function checkAndSetOncePerTurnAbility(
  state: BattleState,
  battlerId: number,
  abilityId: string,
  dataContext: SimDataContext,
): boolean {
  const battler = state.battlers[battlerId]
  if (!battler) return false
  const index = getAbilityIndex(state, battler, abilityId, dataContext)
  if (index >= 4) return false
  if (!battler.turn.turnAbilityTriggers[index]) {
    battler.turn.turnAbilityTriggers[index]++
    return true
  }
  return false
}

/**
 * The 12 abilities with tauntImmune = TRUE (abilities.cc).
 * IsBattlerImmuneToLowerStatsFromIntimidateClone (battle_script_commands.c:10275-10281).
 */
export const TAUNT_IMMUNE_ABILITIES: ReadonlySet<string> = new Set([
  'ABILITY_OBLIVIOUS',
  'ABILITY_OWN_TEMPO',
  'ABILITY_INNER_FOCUS',
  'ABILITY_VITAL_SPIRIT',
  'ABILITY_SCRAPPY',
  'ABILITY_OVERWHELM',
  'ABILITY_DISCIPLINE',
  'ABILITY_ENLIGHTENED',
  'ABILITY_UNLOCKED_POTENTIAL',
  'ABILITY_WAY_OF_PRECISION',
  'ABILITY_BLIND_RAGE',
  'ABILITY_BIRD_OF_PREY',
])

/**
 * IsBattlerImmuneToLowerStatsFromIntimidateClone, battle_script_commands.c:10275-10281.
 * Guard Dog is NOT immune (it converts the drop into a raise in VARIOUS_DO_INTIMIDATE).
 * Checks tauntImmune with checkMoldBreaker = FALSE.
 */
export function isBattlerImmuneToLowerStatsFromIntimidateClone(
  state: BattleState,
  target: BattlerState,
  dataContext: SimDataContext,
): boolean {
  if (battlerHasSimAbility(state, target, 'ABILITY_GUARD_DOG', false, target.id, false, dataContext)) {
    return false
  }
  for (const abilityId of TAUNT_IMMUNE_ABILITIES) {
    if (battlerHasSimAbility(state, target, abilityId, false, target.id, false, dataContext)) {
      return true
    }
  }
  return false
}

export interface IntimidateCloneInfo {
  stats: readonly ('DEFENDING' | 'ATTACKING' | number)[]
  amount: number
  resetsOppBuffs?: boolean
  setsViolentRush?: boolean
}

/**
 * Intimidate family data from GetIntimidateData / Intimidate<ABILITY_*> (abilities.cc).
 * Loop order in C runs `numStatsLowered - 1` down to 0, reflected in the `stats` array order.
 */
export const INTIMIDATE_CLONE_MAP: Readonly<Record<string, IntimidateCloneInfo>> = {
  ABILITY_INTIMIDATE: { stats: [STAT_ATK], amount: 1 },
  ABILITY_SCARE: { stats: [STAT_SPATK], amount: 1 },
  // C loops numStatsLowered - 1 down to 0: statsLowered = {STAT_ATK, STAT_SPATK, 0} -> SPATK then ATK
  ABILITY_FEARMONGER: { stats: [STAT_SPATK, STAT_ATK], amount: 1 },
  ABILITY_FIRES_WRATH: { stats: [STAT_SPATK, STAT_ATK], amount: 1 },
  ABILITY_YUKI_ONNA: { stats: [STAT_SPATK, STAT_ATK], amount: 1 },
  // Malicious: statsLowered = {STAT_HIGHEST_ATTACKING, STAT_HIGHEST_DEFENDING, 0} -> DEFENDING then ATTACKING
  ABILITY_MALICIOUS: { stats: ['DEFENDING', 'ATTACKING'], amount: 1 },
  ABILITY_TERRIFY: { stats: [STAT_SPATK], amount: 2 },
  ABILITY_PETRIFY: { stats: [STAT_SPEED], amount: 1, resetsOppBuffs: true },
  ABILITY_GLEAM_EYES: { stats: [STAT_SPATK], amount: 1 },
  ABILITY_CHAMPIONS_ENTRANCE: { stats: [STAT_ATK], amount: 1, setsViolentRush: true },
  ABILITY_SCARECROW: { stats: [STAT_SPATK], amount: 1 },
  ABILITY_MOB_BOSS: { stats: [STAT_SPATK], amount: 2 },
}

export interface SwitchInAbilityDeps extends HazardDeps {
  statStageRatios?: [number, number][]
}

/**
 * UseIntimidateClone (battle_util.c:4064-4072) and VARIOUS_DO_INTIMIDATE (battle_script_commands.c:8969-9016).
 */
function applyIntimidateClone(
  state: BattleState,
  battlerId: number,
  info: IntimidateCloneInfo,
  deps: SwitchInAbilityDeps,
  unmodelled: string[],
): void {
  const battler = state.battlers[battlerId]
  if (!battler) return
  const statStageRatios = deps.statStageRatios ?? DEFAULT_STAT_STAGE_RATIOS

  if (info.setsViolentRush) {
    battler.volatiles.violentRush = true
    battler.volatiles.started.violentRush = true
  }

  // Impl<ABILITY_PETRIFY>.onEntry (abilities.cc:8446-8452): the reset loop runs inside onEntry, before the
  // pushed BattleScript_IntimidateActivatedNew executes.
  if (info.resetsOppBuffs) {
    for (let i = (battlerId & 1) ^ 1; i < state.battlersCount; i += 2) {
      if ((state.battlers[i]?.mon.hp ?? 0) === 0) continue
      tryResetBattlerStatChanges(state, i, RESET_STAT_BUFFS)
    }
  }

  // BattleScript_IntimidateActivatedNew: dointimidate BS_TARGET, then BS_TARGET_PARTNER, with
  // gBattlerTarget = BATTLE_OPPOSITE(battler) (battle_util.c:4067).
  const firstTarget = battlerId ^ 1
  for (const targetId of [firstTarget, firstTarget ^ 2]) {
    const target = state.battlers[targetId]
    if (!target || target.mon.hp === 0) continue

    // VARIOUS_DO_INTIMIDATE reads the ability from gBattleScripting.abilityPopupOverwrite (:8970). An
    // immunity popup (:8979) or Guard Dog popup (:9011) on the first target overwrites it, so the
    // partner's GetIntimidateData returns NULL and REQUIRE skips it.
    if (isBattlerImmuneToLowerStatsFromIntimidateClone(state, target, deps.dataContext)) {
      break
    }

    // SetMoveEffect's DoesSubstituteBlockMove (:2388) uses the stale gBattlerAttacker / gCurrentMove;
    // the intimidator stands in for gBattlerAttacker here.
    const hasSub = hasFlag(target.mon.status2, STATUS2_SUBSTITUTE)
    const infiltrates = battlerHasSimAbility(
      state,
      battler,
      'ABILITY_INFILTRATOR',
      false,
      battlerId,
      false,
      deps.dataContext,
    )
    if (hasSub && !infiltrates) {
      continue
    }

    const hasGuardDog = battlerHasSimAbility(
      state,
      target,
      'ABILITY_GUARD_DOG',
      true,
      battlerId,
      false,
      deps.dataContext,
    )

    let blocked = false
    for (const statKey of info.stats) {
      let statId: number
      if (statKey === 'DEFENDING') {
        statId = getHighestDefendingStatId(state, targetId, statStageRatios)
      } else if (statKey === 'ATTACKING') {
        statId = getHighestAttackingStatId(state, targetId, statStageRatios)
      } else {
        statId = statKey
      }

      const stageBefore = target.mon.statStages[statId] ?? DEFAULT_STAT_STAGE
      const delta = hasGuardDog ? info.amount : -info.amount
      const res = changeStatBuffs(
        state,
        targetId,
        battlerId,
        targetId,
        delta,
        statId,
        STAT_BUFF_UPDATE_MOVE_EFFECT,
        true,
        deps,
        unmodelled,
      )
      if (!hasGuardDog && res.multistringChooser === B_MSG_STAT_WONT_DECREASE && stageBefore !== MIN_STAT_STAGE) {
        blocked = true
      }
      if (res.multistringChooser === B_MSG_DEFENDER_STAT_FELL && (battlerId & 1) !== (targetId & 1)) {
        dispatchOnStatLowered(state, targetId, battlerId, deps, unmodelled)
      }
    }

    if (hasGuardDog) break
    if (blocked && targetId === firstTarget && state.battlers[firstTarget ^ 2]) {
      unmodelled.push(
        `battler ${battlerId}: a stat-drop block on battler ${targetId} may overwrite abilityPopupOverwrite (battle_script_commands.c:9797-9820) and skip the partner's dointimidate; the partner is still processed`,
      )
    }
  }
}

/** CanRaiseStat, battle_util.c:9364 -> CompareStat (:8545-8561), which flips the test under Contrary. */
function canRaiseStat(state: BattleState, battler: BattlerState, statId: number, dataContext: SimDataContext): boolean {
  const stage = battler.mon.statStages[statId] ?? DEFAULT_STAT_STAGE
  if (battlerHasSimAbility(state, battler, 'ABILITY_CONTRARY', true, battler.id, false, dataContext)) {
    return stage > MIN_STAT_STAGE
  }
  return stage < MAX_STAT_STAGE
}

/**
 * Impl<ABILITY_DOWNLOAD>.onEntry (abilities.cc:1517-1528).
 */
function applyDownload(
  state: BattleState,
  battlerId: number,
  deps: SwitchInAbilityDeps,
  unmodelled: string[],
): void {
  // gBattlerTarget = BATTLE_OPPOSITE(battler); the partner fallback tests IsBattlerAlive(battler), not the
  // target, so a fainted opposite battler is still the one read.
  const oppId = battlerId ^ 1
  if (!state.battlers[oppId]) return

  const statStageRatios = deps.statStageRatios ?? DEFAULT_STAT_STAGE_RATIOS
  const highestDefending = getHighestDefendingStatId(state, oppId, statStageRatios)
  const statToRaise = highestDefending === STAT_DEF ? STAT_SPATK : STAT_ATK

  changeStatBuffs(
    state,
    battlerId,
    battlerId,
    battlerId,
    1,
    statToRaise,
    MOVE_EFFECT_AFFECTS_USER,
    false,
    deps,
    unmodelled,
  )
}

/** BATTLE_PARTNER(battler) as a live battler: `battler ^ 2`, present only in a double battle. */
function livePartner(state: BattleState, battlerId: number): BattlerState | undefined {
  if (state.battlersCount <= 2) return undefined
  const partner = state.battlers[battlerId ^ 2]
  return partner && partner.mon.hp > 0 ? partner : undefined
}

/**
 * SetIllusionMon, src/battle_util.c:8296-8330. Scans the side's party from
 * PARTY_SIZE-1 down to 0 and disguises the holder as the LAST slot that has a
 * species, HP > 0, is not the active mon and is not a live partner's mon. The
 * C's MON_DATA_IS_EGG test is omitted: eggs are not modelled by this sim
 * (state.ts's SimPartyMon note). `hasAbilityIgnoringSuppression` stands in for
 * `ability != ABILITY_ILLUSION && !MonHasInnate(mon, ABILITY_ILLUSION, ...)`
 * (:8302-8305) -- it tests all four resolved ability slots.
 *
 * `set` is written even when the holder lacks Illusion or no candidate exists,
 * exactly like the C (:8304 runs before either failure path).
 */
export function setIllusionMon(state: BattleState, battlerId: number): boolean {
  const battler = state.battlers[battlerId]
  if (!battler) return false

  battler.illusion.set = true
  if (!hasAbilityIgnoringSuppression(battler, 'ABILITY_ILLUSION')) return false

  const party = state.sides[battlerId & 1].party
  const partner = livePartner(state, battlerId)
  for (let i = PARTY_SIZE - 1; i >= 0; i--) {
    const mon = party[i]
    // MON_DATA_SANITY_HAS_SPECIES / MON_DATA_HP (:8318-8319).
    if (!mon || mon.speciesId === null || mon.hp <= 0) continue
    // `&party[id] != mon` (:8319) -- the current battler's own party slot.
    if (i === battler.partyIndex) continue
    // `&party[id] != partnerMon` (:8319); when no partner is alive the C aliases
    // partnerMon to mon itself, already excluded above.
    if (partner && i === partner.partyIndex) continue

    battler.illusion.on = true
    battler.illusion.broken = false
    battler.illusion.partyId = i
    return true
  }
  return false
}

/**
 * GetIllusionMonPtr, src/battle_util.c:8281-8292: `broken` short-circuits, a
 * still-unset state triggers SetIllusionMon lazily, and `!on` then reads as
 * "no disguise". The C returns a pointer into the side's party; the sim returns
 * that party entry, or null.
 */
export function getIllusionMonPtr(state: BattleState, battlerId: number): SimPartyMon | null {
  const battler = state.battlers[battlerId]
  if (!battler) return null
  if (battler.illusion.broken) return null
  if (!battler.illusion.set) setIllusionMon(state, battlerId)
  if (!battler.illusion.on) return null
  return state.sides[battlerId & 1].party[battler.illusion.partyId] ?? null
}

/**
 * Impl<ABILITY_HOSPITALITY>.onEntry (abilities.cc:8526-8537) with BattleScript_Hospitality_AfterPopup
 * (data/battle_scripts_1.s:3921-3934): the partner heals maxHP / 4 (min 1; `-maxHP / 4` truncates toward zero) unless
 * healing-blocked or bleeding, via datahpupdate's heal branch (battle_script_commands.c:1912-1916), capped at maxHP.
 */
function applyHospitality(state: BattleState, battlerId: number): void {
  const partner = livePartner(state, battlerId)
  if (!partner || partner.mon.hp >= partner.mon.maxHp) return
  if (hasFlag(partner.statuses3, STATUS3_HEAL_BLOCK) || hasFlag(partner.mon.status1, STATUS1_BLEED)) return
  const heal = Math.max(1, Math.trunc(partner.mon.maxHp / 4))
  partner.mon.hp = Math.min(partner.mon.maxHp, partner.mon.hp + heal)
}

/**
 * Impl<ABILITY_SOOTHING_AROMA>.onEntry (abilities.cc:6284-6307) with BattleScript_EffectSoothingAroma ->
 * BattleScript_HealAllPartyStatus (battle_scripts_1.s:4870-4886), which zeroes gCurrentMove, so Cmd_healpartystatus takes its
 * Aromatherapy branch (battle_script_commands.c:11079-11092): the holder and its (present) partner lose status1 and
 * STATUS2_NIGHTMARE, and every party slot loses status1. The gate is any party mon with status1 (the active mon's live
 * status1 lives on its BattlerState, the C's single copy being the party slot).
 */
function applySoothingAroma(state: BattleState, battlerId: number): void {
  const side = state.sides[battlerId & 1]
  if (!side) return
  const active = state.battlers.filter((b): b is BattlerState => !!b && (b.id & 1) === (battlerId & 1))
  const activeFor = (partyIndex: number): BattlerState | undefined => active.find((b) => b.partyIndex === partyIndex)
  // A side may carry no roster at all (state.ts "no roster data"), so the active mons are read directly as well.
  const anyStatus =
    active.some((b) => hasFlag(b.mon.status1, STATUS1_ANY)) ||
    side.party.some((mon, i) => !activeFor(i) && hasFlag(mon.status1, STATUS1_ANY))
  if (!anyStatus) return

  const holder = state.battlers[battlerId]!
  holder.mon.status1 = 0
  holder.mon.status2 = clearFlag(holder.mon.status2, STATUS2_NIGHTMARE)
  if (state.battlersCount > 2) {
    const partner = state.battlers[battlerId ^ 2]
    if (partner) {
      partner.mon.status1 = 0
      partner.mon.status2 = clearFlag(partner.mon.status2, STATUS2_NIGHTMARE)
    }
  }
  for (const mon of side.party) mon.status1 = 0
}

/**
 * Impl<ABILITY_FURNACE>.onEntry (abilities.cc:5787-5794): own side has Stealth Rock set as Rock-typed -> Speed +2.
 * Impl<ABILITY_MOLTEN_CORE>.onEntry runs it first (abilities.cc:10637-10640).
 */
function applyFurnace(state: BattleState, battlerId: number, deps: SwitchInAbilityDeps, unmodelled: string[]): void {
  const side = battlerId & 1
  if (
    hasFlag(state.sides[side]?.statuses ?? 0, SIDE_STATUS_STEALTH_ROCK) &&
    state.sides[side]?.timers.stealthRockType === TYPE_ROCK_ID
  ) {
    changeStatBuffs(state, battlerId, battlerId, battlerId, 2, STAT_SPEED, MOVE_EFFECT_AFFECTS_USER, false, deps, unmodelled)
  }
}

/** VARIOUS_REMOVE_WEATHER (battle_script_commands.c:7938-7959): primal weather and Delta Stream's winds cannot be ended;
 * anything else (fog and the permanent bits included) is cleared. Same body as hitScripts.ts's private copy. */
function removeBattleWeather(state: BattleState): void {
  const field = state.field
  if (hasFlag(field.weather, WEATHER_SUN_PRIMAL) || hasFlag(field.weather, WEATHER_RAIN_PRIMAL) || hasFlag(field.weather, WEATHER_STRONG_WINDS)) return
  field.weatherDuration = 0
  field.weather = 0
}

/**
 * Impl<ABILITY_FRISK>.onEntry (abilities.cc:1826-1840) with BattleScript_FriskActivates -> VARIOUS_TRY_FRISK
 * (battle_script_commands.c:6817-6832): every live opposing battler holding an item gets Embargo for 2 turns (unless it
 * already has it). The hook's own CHECK(any) is the same predicate. The C also RecordItemEffectBattle()s the item for the AI,
 * which the sim does not track.
 */
function applyFrisk(state: BattleState, battlerId: number): void {
  for (let i = 0; i < state.battlersCount; i++) {
    const target = state.battlers[i]
    if (!target || (i & 1) === (battlerId & 1) || target.mon.hp <= 0 || !target.mon.itemId) continue
    if (!hasFlag(target.statuses3, STATUS3_EMBARGO)) {
      target.statuses3 = setFlag(target.statuses3, STATUS3_EMBARGO)
      target.volatiles.embargoTimer = 2
    }
  }
}

/** abilities.cc AddBattlerType users: ability -> type, including the abilities whose onEntry is Impl<BASE>.onEntry. */
export const ADD_TYPE_ON_ENTRY: Record<string, string> = {
  ABILITY_PHANTOM: 'GHOST',
  ABILITY_OMINOUS_SHROUD: 'GHOST',
  ABILITY_BARK_SKIN: 'GHOST',
  ABILITY_TURBOBLAZE: 'FIRE',
  ABILITY_LIGHT_SABER: 'FIRE',
  ABILITY_GROUNDED: 'GROUND',
  ABILITY_TERAVOLT: 'ELECTRIC',
  ABILITY_LIGHTNING_BORN: 'ELECTRIC',
  ABILITY_HALF_DRAKE: 'DRAGON',
  ABILITY_DRAGONFLY: 'DRAGON',
  ABILITY_DRAGONFRUIT: 'DRAGON',
  ABILITY_DRACONIC_MIGHT: 'DRAGON',
  ABILITY_KOMODO: 'DRAGON',
  ABILITY_METALLIC: 'STEEL',
  ABILITY_METALLIC_JAWS: 'STEEL',
  ABILITY_VOLTRON: 'STEEL',
  ABILITY_AQUATIC: 'WATER',
  ABILITY_WATERBORNE: 'WATER',
  ABILITY_ICE_AGE: 'ICE',
  ABILITY_BRUISER: 'FIGHTING',
  ABILITY_FAIRY_TALE: 'FAIRY',
  ABILITY_FEY_FLIGHT: 'FAIRY',
  ABILITY_HOVER: 'PSYCHIC',
  ABILITY_WITCH_BROOM: 'PSYCHIC',
  ABILITY_ROCKY_EXTERIOR: 'ROCK',
  ABILITY_ROCK_ARMOR: 'ROCK',
}

/** onEntry == `return SwitchInAnnounce(...)` and nothing else (abilityHooks.json), plus the aliases that delegate to those. */
export const ANNOUNCE_ONLY_ON_ENTRY: ReadonlySet<string> = new Set([
  'ABILITY_MOLD_BREAKER',
  'ABILITY_BLIND_RAGE',
  'ABILITY_UNNERVE',
  'ABILITY_FAIRY_AURA',
  'ABILITY_PIXIE_POWER',
  'ABILITY_DARK_AURA',
  'ABILITY_AS_ONE_ICE_RIDER',
  'ABILITY_AS_ONE_SHADOW_RIDER',
  'ABILITY_PERMANENCE',
  'ABILITY_AURA_BREAK',
  'ABILITY_NIHIL_BLASTER',
  'ABILITY_BLOOD_STAIN',
  'ABILITY_CROWNED_KING',
  'ABILITY_POWER_OUTAGE',
  // Flame Coat (abilities.cc:9476-9479) and Funeral Pyre (:8255-8259): onEntry is CHECK_NOT(CheckAbilityWasAnnounced) + SwitchInAnnounce;
  // CheckAbilityWasAnnounced (:227-235) can only set another holder's switchInAbilityDone flag (via CheckAndSetSwitchInAbility), which
  // nothing but this same announcement gate reads for these two. Their damage is in endTurn.ts.
  'ABILITY_FLAME_COAT',
  'ABILITY_FUNERAL_PYRE',
  // Winter Throne (abilities.cc:10530-10532) and Christmas Nightmare (:10559-10564): onEntry is only CHECKs (hail active /
  // CheckAbilityWasAnnounced[By], whose sole side effect is the same done-flag as above) plus SwitchInAnnounce. Their damage is in endTurn.ts.
  'ABILITY_WINTER_THRONE',
  'ABILITY_CHRISTMAS_NIGHTMARE',
])

/**
 * CanUseExtraMove (src/battle_util.c:8716-8722).
 */
function canUseExtraMove(state: BattleState, attackerId: number, targetId: number): boolean {
  const attacker = state.battlers[attackerId]
  if (!attacker) return false
  return (
    attackerId !== targetId &&
    isBattlerAlive(state, attackerId) &&
    isBattlerAlive(state, targetId) &&
    !attacker.round.attackCancelled
  )
}

/**
 * UseEntryMove (src/battle_util.c:3994-4019).
 * Targets BATTLE_OPPOSITE(battler) then its flank partner (^ 2), first alive.
 * If CanUseExtraMove passes, pushes to state.queuedExtraAttacks with falseSwipe: true.
 * Always returns false in C.
 */
function applyUseEntryMove(
  state: BattleState,
  battlerId: number,
  abilityId: string,
  move: string,
  movePower: number,
): void {
  let target = state.battlersCount
  let opposingBattler = battlerId ^ 1
  for (let i = 0; i < 2; i++) {
    if (isBattlerAlive(state, opposingBattler)) {
      target = opposingBattler
      break
    }
    opposingBattler ^= 2
  }
  if (target < state.battlersCount && canUseExtraMove(state, battlerId, target)) {
    state.queuedExtraAttacks.push({
      ability: abilityId,
      attacker: battlerId,
      move,
      movePower,
      target,
      falseSwipe: true,
    })
  }
}

/**
 * Dispatches switch-in abilities for a single battler.
 * Ported from HandleSwitchInAbility (battle_util.c:9103-9204) and
 * Cmd_switchineffects (battle_script_commands.c:5520-5525).
 *
 * Walks the battler's slots in the C's order:
 *   numPossibleAbilities = 4 (GetNumPossibleAbilitiesForBattler, pokemon.c:6423)
 *   i = 0 -> slot 4 (Extra switch-in effects: Commander / Dragon Monotype / Totem, battle_util.c:9113-9176)
 *   i = 1 -> slot 3 (innates[2], battle_util.c:9108, :9183)
 *   i = 2 -> slot 2 (innates[1])
 *   i = 3 -> slot 1 (innates[0])
 *   i = 4 -> slot 0 (ability)
 */
export function applySwitchInAbilities(
  state: BattleState,
  battlerId: number,
  deps: SwitchInAbilityDeps,
  unmodelled: string[],
): void {
  const battler = state.battlers[battlerId]
  if (!battler || battler.mon.hp === 0) return

  const statStageRatios = deps.statStageRatios ?? DEFAULT_STAT_STAGE_RATIOS

  const slotEntries: Array<{ slotIndex: number; abilityId: string | null }> = [
    { slotIndex: 3, abilityId: battler.mon.abilities.innates[2] },
    { slotIndex: 2, abilityId: battler.mon.abilities.innates[1] },
    { slotIndex: 1, abilityId: battler.mon.abilities.innates[0] },
    { slotIndex: 0, abilityId: battler.mon.abilities.ability },
  ]

  for (const { abilityId, slotIndex } of slotEntries) {
    if (!abilityId) continue
    if (!SWITCH_IN_ABILITY_IDS.has(abilityId)) continue
    if (isSimAbilitySuppressed(state, battler, abilityId, false, battler.id, false, deps.dataContext)) {
      continue
    }
    // CheckAndSetSwitchInAbility runs for every entry ability except Trace (battle_util.c:9189-9194:
    // `switch (ability) { case ABILITY_TRACE: break; default: if (!CheckAndSetSwitchInAbility(...)) return FALSE; }`).
    // Trace therefore sets no switchInAbilityDone flag on entry: a Trace that fails (nothing to copy, or the
    // `CHECK_NOT(HasAbilityIgnoringSuppression(battler, newAbility))` at abilities.cc:962) simply stays Trace and
    // is retried on a later switch-in pass. Only a SUCCESSFUL Trace writes
    // `gVolatileStructs[battler].switchInAbilityDone[index] = FALSE` (abilities.cc:968), and that clears the flag
    // of the slot the new ability was written into, so the copied ability can run its own onEntry pass.
    if (abilityId !== 'ABILITY_TRACE' && !checkAndSetSwitchInAbility(state, battler, abilityId, deps.dataContext)) {
      continue
    }

    // 1. Weather setters (Cycle 36)
    const weatherEnum = WEATHER_SETTER_MAP[abilityId]
    if (weatherEnum !== undefined) {
      if (tryChangeBattleWeather(state, battlerId, weatherEnum, true, deps)) {
        dispatchOnWeatherChange(state, deps, unmodelled)
      }
      continue
    }

    // 2. Terrain setters (Cycle 45)
    const terrainFlag = TERRAIN_SETTER_MAP[abilityId]
    if (terrainFlag !== undefined) {
      const success = tryChangeBattleTerrain(state, battlerId, terrainFlag, deps)
      if (success) {
        dispatchOnTerrainChange(state, deps, unmodelled)
        if (terrainFlag === STATUS_FIELD_ELECTRIC_TERRAIN) {
          for (let i = 0; i < state.battlersCount; i++) {
            disableSwitchInAbility(state, i, 'ABILITY_GENERATOR', deps.dataContext)
            disableSwitchInAbility(state, i, 'ABILITY_ENERGIZED', deps.dataContext)
          }
        }
      }
      continue
    }

    if (abilityId === 'ABILITY_SUPERCELL') {
      // Impl<ABILITY_ELECTRIC_SURGE>.onEntry | Impl<ABILITY_DRIZZLE>.onEntry (abilities.cc:10485)
      const success = tryChangeBattleTerrain(state, battlerId, STATUS_FIELD_ELECTRIC_TERRAIN, deps)
      if (success) {
        dispatchOnTerrainChange(state, deps, unmodelled)
        for (let i = 0; i < state.battlersCount; i++) {
          disableSwitchInAbility(state, i, 'ABILITY_GENERATOR', deps.dataContext)
          disableSwitchInAbility(state, i, 'ABILITY_ENERGIZED', deps.dataContext)
        }
      }
      if (tryChangeBattleWeather(state, battlerId, ENUM_WEATHER_RAIN, true, deps)) {
        dispatchOnWeatherChange(state, deps, unmodelled)
      }
      continue
    }

    if (abilityId === 'ABILITY_ZEN_GARDEN') {
      // abilities.cc:11318-11340: Seeds hold effect or 50/50 RNG
      // GetBattlerHoldEffect(battler, TRUE) == HOLD_EFFECT_SEEDS, then the seed's terrain param
      const hasSeeds = deps.grounding.holdEffectOf(battlerId) === 'HOLD_EFFECT_SEEDS'
      let flag: number
      if (hasSeeds && battler.mon.itemId === 'ITEM_GRASSY_SEED') {
        flag = STATUS_FIELD_GRASSY_TERRAIN
      } else if (hasSeeds && battler.mon.itemId === 'ITEM_PSYCHIC_SEED') {
        flag = STATUS_FIELD_PSYCHIC_TERRAIN
      } else {
        flag = state.rng.random16() % 2 === 0 ? STATUS_FIELD_GRASSY_TERRAIN : STATUS_FIELD_PSYCHIC_TERRAIN
      }
      if (tryChangeBattleTerrain(state, battlerId, flag, deps)) {
        dispatchOnTerrainChange(state, deps, unmodelled)
      }
      continue
    }

    // 3. Side and field setters (Cycle 45)
    if (
      abilityId === 'ABILITY_AIR_BLOWER' ||
      abilityId === 'ABILITY_AIR_LOCK' ||
      abilityId === 'ABILITY_BLISTERING_SUN'
    ) {
      // Air Blower onEntry (abilities.cc:1388-1402; the Tailwind writes are :1390-1394):
      // CHECK_NOT(Tailwind already up); set Tailwind with TAILWIND_DURATION_SHORT, the side status
      // and tailwindBattlerId; DisableSwitchInAbility on the holder and BATTLE_PARTNER
      // (`battler ^ 2`, include/constants/battle.h:37); then push BattleScript_AirBlowerActivated
      // (data/battle_scripts_1.s:9255-9259), whose `call BattleScript_OnTailwindStart` (:9258,
      // script at :9267-9272) is the Wind Rider / Wind Power loop.
      // Air Lock chains Cloud Nine's onEntry and then Air Blower's (abilities.cc:1405-1407).
      // Cloud Nine only *pushes* BattleScript_AnnounceAirLockCloudNine (abilities.cc:652-657, the
      // push is :655-657), so its `removeweather` (:11194-11205) is not synchronous. The callback
      // stack is LIFO (BattleScriptCall/BattleScriptPushCursor, battle_util.c:1322-1325;
      // BattleScriptPushCursorAndCallback, :4871-4875; popped by Cmd_end3,
      // battle_script_commands.c:4013-4018), so Air Blower's script -- the Tailwind message and the
      // Wind Rider / Wind Power calls -- runs BEFORE Cloud Nine's weather clear. The synchronous
      // order is therefore: Tailwind, then the on-Tailwind-start reactions, then the weather clear
      // and its onWeather dispatch. Air Blower and Blistering Sun do not clear weather.
      const side = battlerId & 1
      if (trySetTailwind(state, side, battlerId, TAILWIND_DURATION_SHORT)) {
        disableSwitchInAbility(state, battlerId, 'ABILITY_WIND_RIDER', deps.dataContext)
        disableSwitchInAbility(state, battlerId ^ 2, 'ABILITY_WIND_RIDER', deps.dataContext)
        // BattleScript_AirBlowerActivated -> BattleScript_OnTailwindStart: BS_ATTACKER is the
        // entering battler (battle_main.c:3362/:3375 set it before HandleSwitchInAbility, which
        // never touches it), BS_ATTACKER_PARTNER is `battler ^ 2`. The CHECK_NOT above skips the
        // whole Air Blower script, so this only runs when Tailwind actually went up.
        runOnTailwindStart(state, battlerId, undefined, deps, unmodelled)
      }
      if (abilityId === 'ABILITY_AIR_LOCK') {
        // Cloud Nine's pushed script clears the weather when it finally runs. The CHECK_NOT only
        // guards the Tailwind half, so this runs even when Tailwind was already up.
        removeBattleWeather(state)
        dispatchOnWeatherChange(state, deps, unmodelled)
      }
      if (abilityId === 'ABILITY_BLISTERING_SUN') {
        // Impl<ABILITY_BLISTERING_SUN> (abilities.cc:10517-10519) is Desolate Land's onEntry
        // (:2566-2571: TryChangeBattleWeather synchronously, then push its activation script) |
        // Air Blower's. The weather write happens first; its pushed script runs after Air Blower's.
        if (tryChangeBattleWeather(state, battlerId, ENUM_WEATHER_SUN_PRIMAL, true, deps)) {
          dispatchOnWeatherChange(state, deps, unmodelled)
        }
      }
      continue
    }

    if (
      abilityId === 'ABILITY_SPIDER_LAIR' ||
      abilityId === 'ABILITY_SPIDER_LAIR_UPGRADE' ||
      abilityId === 'ABILITY_FOAMY_WEB'
    ) {
      const targetSide = (battlerId & 1) ^ 1
      const timer = abilityId === 'ABILITY_SPIDER_LAIR_UPGRADE' ? 7 : 5
      const success = trySetStickyWeb(state, targetSide, timer, true)
      if (abilityId === 'ABILITY_FOAMY_WEB' && success) {
        const ownSide = battlerId & 1
        if (state.sides[ownSide]) {
          state.sides[ownSide].timers.foamyWeb = true
        }
      }
      continue
    }

    if (abilityId === 'ABILITY_NORTH_WIND' || abilityId === 'ABILITY_AURORAS_GALE') {
      const side = battlerId & 1
      trySetAuroraVeil(state, side, battlerId, deps)
      continue
    }

    if (abilityId === 'ABILITY_WHITE_SMOKE') {
      const side = battlerId & 1
      trySetSmokescreen(state, side, battlerId)
      continue
    }

    if (abilityId === 'ABILITY_SCREEN_CLEANER') {
      tryRemoveScreens(state)
      continue
    }

    if (abilityId === 'ABILITY_ATLAS') {
      trySetGravity(state, GRAVITY_DURATION_EXTENDED)
      continue
    }

    if (abilityId === 'ABILITY_GRAVITY_WELL') {
      trySetGravity(state, GRAVITY_DURATION)
      continue
    }

    if (abilityId === 'ABILITY_TWISTED_DIMENSION') {
      trySetTrickRoom(state, TRICK_ROOM_DURATION_SHORT)
      continue
    }

    if (abilityId === 'ABILITY_INVERSE_ROOM') {
      trySetInverseRoom(state, INVERSE_ROOM_DURATION_SHORT)
      continue
    }

    if (abilityId === 'ABILITY_ROSE_GARDEN') {
      const targetSide = (battlerId & 1) ^ 1
      trySetToxicSpikes(state, targetSide, 2)
      continue
    }

    if (abilityId === 'ABILITY_WATCH_YOUR_STEP') {
      const targetSide = (battlerId & 1) ^ 1
      trySetSpikes(state, targetSide, 2)
      continue
    }

    if (abilityId === 'ABILITY_SWAMP_THING') {
      const targetSide = (battlerId & 1) ^ 1
      trySetSwamp(state, targetSide, PLEDGE_DURATION)
      continue
    }

    if (abilityId === 'ABILITY_REJECTION') {
      // abilities.cc:7741-7749
      if (state.field.timers.quashTimer === 0) {
        state.field.timers.quashTimer = QUASH_DURATION
        state.field.timers.started.quash = true
      }
      continue
    }

    if (abilityId === 'ABILITY_PASTEL_VEIL') {
      // abilities.cc:3531-3543
      const side = battlerId & 1
      const sideState = state.sides[side]
      if (sideState && !hasFlag(sideState.statuses, SIDE_STATUS_SAFEGUARD)) {
        sideState.statuses = setFlag(sideState.statuses, SIDE_STATUS_SAFEGUARD)
        sideState.timers.started.safeguard = true
        sideState.timers.safeguardBattlerId = battlerId
        sideState.timers.safeguardTimer = SCREEN_DURATION
      }
      continue
    }

    if (abilityId === 'ABILITY_HOT_COALS') {
      // abilities.cc:8802-8809
      const oppSide = (battlerId & 1) ^ 1
      const targetSide = state.sides[oppSide]
      if (targetSide && !targetSide.timers.hotCoals) {
        targetSide.timers.hotCoals = true
      }
      continue
    }

    if (abilityId === 'ABILITY_PICKUP') {
      // abilities.cc:1171-1185
      const side = battlerId & 1
      const sideState = state.sides[side]
      if (sideState) {
        let hazardBits = SIDE_STATUS_HAZARDS_ANY
        if (sideState.timers.foamyWeb) {
          hazardBits &= ~SIDE_STATUS_STICKY_WEB
        }
        if (
          hasFlag(sideState.statuses, hazardBits) ||
          sideState.timers.hotCoals ||
          sideState.timers.caltrops
        ) {
          sideState.statuses = clearFlag(sideState.statuses, hazardBits)
          sideState.timers.spikesAmount = 0
          sideState.timers.toxicSpikesAmount = 0
          sideState.timers.hotCoals = false
          sideState.timers.caltrops = false
        }
      }
      continue
    }

    // 4. Entry moves via UseEntryMove (battle_util.c:3994-4019, abilities.cc)
    const portedEntry = PORTED_ENTRY_MOVE_MAP[abilityId]
    if (portedEntry !== undefined) {
      if (abilityId === 'ABILITY_JUMP_SCARE' || abilityId === 'ABILITY_ROYAL_DECREE') {
        // Jump Scare, abilities.cc:8905-8908: CHECK_NOT(GetSingleUseAbilityCounter(battler, ability))
        // SetSingleUseAbilityCounter(battler, ability, TRUE); return UseEntryMove(battler, ability, MOVE_ASTONISH, 0);
        // Royal Decree, abilities.cc:10327-10332: same guard, then
        // return UseEntryMove(battler, ability, MOVE_GLARE, 0);
        // Counter is set to 1 on first entry even if no valid target exists.
        if (getSingleUseAbilityCounter(state, battlerId, abilityId, deps.dataContext) > 0) {
          continue
        }
        setSingleUseAbilityCounter(state, battlerId, abilityId, 1, deps.dataContext)
      } else if (abilityId === 'ABILITY_WISHMAKER') {
        // abilities.cc:6411-6417: int counter = GetSingleUseAbilityCounter(battler, ability);
        // CHECK(counter < 3); CHECK(UseEntryMove(battler, ability, MOVE_WISH, 0));
        // SetSingleUseAbilityCounter(battler, ability, counter + 1); return TRUE;
        // In C, UseEntryMove (battle_util.c:4018) always returns FALSE, so the counter increment
        // line is unreachable. Wish is queued whenever counter < 3, but the counter is never incremented.
        const counter = getSingleUseAbilityCounter(state, battlerId, abilityId, deps.dataContext)
        if (counter >= 3) {
          continue
        }
      }

      applyUseEntryMove(state, battlerId, abilityId, portedEntry.move, portedEntry.movePower)
      continue
    }

    // 2. Intimidate family via UseIntimidateClone
    const intimidateInfo = INTIMIDATE_CLONE_MAP[abilityId]
    if (intimidateInfo !== undefined) {
      applyIntimidateClone(state, battlerId, intimidateInfo, deps, unmodelled)
      if (abilityId === 'ABILITY_GLEAM_EYES') {
        // abilities.cc:8832: UseIntimidateClone(...) | Impl<ABILITY_FRISK>.onEntry
        applyFrisk(state, battlerId)
      }
      continue
    }

    // 3. Download
    if (abilityId === 'ABILITY_DOWNLOAD') {
      applyDownload(state, battlerId, deps, unmodelled)
      continue
    }

    // 4. Plain stat raises
    if (
      abilityId === 'ABILITY_INTREPID_SWORD' ||
      abilityId === 'ABILITY_CROWNED_SWORD' ||
      abilityId === 'ABILITY_EMBODY_ASPECT_HEARTHFLAME'
    ) {
      if (canRaiseStat(state, battler, STAT_ATK, deps.dataContext)) {
        changeStatBuffs(
          state,
          battlerId,
          battlerId,
          battlerId,
          1,
          STAT_ATK,
          MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
          false,
          deps,
          unmodelled,
        )
      }
      continue
    }

    if (
      abilityId === 'ABILITY_DAUNTLESS_SHIELD' ||
      abilityId === 'ABILITY_CROWNED_SHIELD' ||
      abilityId === 'ABILITY_EMBODY_ASPECT_CORNERSTONE'
    ) {
      if (canRaiseStat(state, battler, STAT_DEF, deps.dataContext)) {
        changeStatBuffs(
          state,
          battlerId,
          battlerId,
          battlerId,
          1,
          STAT_DEF,
          MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
          false,
          deps,
          unmodelled,
        )
      }
      continue
    }

    if (abilityId === 'ABILITY_EMBODY_ASPECT') {
      if (canRaiseStat(state, battler, STAT_SPEED, deps.dataContext)) {
        changeStatBuffs(
          state,
          battlerId,
          battlerId,
          battlerId,
          1,
          STAT_SPEED,
          MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
          false,
          deps,
          unmodelled,
        )
      }
      continue
    }

    if (
      abilityId === 'ABILITY_EMBODY_ASPECT_WELLSPRING' ||
      abilityId === 'ABILITY_HEADSTRONG'
    ) {
      // abilities.cc:9790-9799 (Headstrong)
      if (canRaiseStat(state, battler, STAT_SPDEF, deps.dataContext)) {
        changeStatBuffs(
          state,
          battlerId,
          battlerId,
          battlerId,
          1,
          STAT_SPDEF,
          MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
          false,
          deps,
          unmodelled,
        )
      }
      continue
    }

    if (abilityId === 'ABILITY_WIND_RIDER') {
      // abilities.cc:6267-6281
      const side = battlerId & 1
      if (hasFlag(state.sides[side]?.statuses ?? 0, SIDE_STATUS_TAILWIND)) {
        const statId = getHighestAttackingStatId(state, battlerId, statStageRatios)
        if (canRaiseStat(state, battler, statId, deps.dataContext)) {
          changeStatBuffs(
            state,
            battlerId,
            battlerId,
            battlerId,
            1,
            statId,
            MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
            false,
            deps,
            unmodelled,
          )
        }
      }
      continue
    }

    if (abilityId === 'ABILITY_LAWNMOWER') {
      // abilities.cc:7636-7654
      if (hasFlag(state.field.statuses, STATUS_FIELD_TERRAIN_ANY)) {
        const currentTerrain = state.field.statuses & STATUS_FIELD_TERRAIN_ANY
        const statId =
          currentTerrain === STATUS_FIELD_TOXIC_TERRAIN ||
          currentTerrain === STATUS_FIELD_PSYCHIC_TERRAIN ||
          currentTerrain === STATUS_FIELD_MISTY_TERRAIN
            ? STAT_SPDEF
            : STAT_DEF
        state.field.statuses = clearFlag(state.field.statuses, STATUS_FIELD_TERRAIN_ANY)
        dispatchOnTerrainChange(state, deps, unmodelled)
        changeStatBuffs(
          state,
          battlerId,
          battlerId,
          battlerId,
          1,
          statId,
          MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
          false,
          deps,
          unmodelled,
        )
      }
      continue
    }

    if (abilityId === 'ABILITY_TURF_WAR') {
      // abilities.cc:11054-11063
      if (hasFlag(state.field.statuses, STATUS_FIELD_TERRAIN_ANY)) {
        const statId = getHighestStatId(state, battlerId, statStageRatios)
        state.field.statuses = clearFlag(state.field.statuses, STATUS_FIELD_TERRAIN_ANY)
        dispatchOnTerrainChange(state, deps, unmodelled)
        changeStatBuffs(
          state,
          battlerId,
          battlerId,
          battlerId,
          1,
          statId,
          MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
          false,
          deps,
          unmodelled,
        )
      }
      continue
    }

    if (abilityId === 'ABILITY_CURSE_OF_FAMINE') {
      // abilities.cc:10786-10793, BattleScript_CurseOfFamine
      if (hasFlag(state.field.statuses, STATUS_FIELD_TERRAIN_ANY)) {
        const currentTerrain = state.field.statuses & STATUS_FIELD_TERRAIN_ANY
        const statId =
          currentTerrain === STATUS_FIELD_TOXIC_TERRAIN ||
          currentTerrain === STATUS_FIELD_PSYCHIC_TERRAIN ||
          currentTerrain === STATUS_FIELD_MISTY_TERRAIN
            ? STAT_SPDEF
            : STAT_DEF
        state.field.statuses = clearFlag(state.field.statuses, STATUS_FIELD_TERRAIN_ANY)
        dispatchOnTerrainChange(state, deps, unmodelled)
        changeStatBuffs(
          state,
          battlerId,
          battlerId,
          battlerId,
          1,
          statId,
          MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
          false,
          deps,
          unmodelled,
        )
        if (
          battler.mon.hp > 0 &&
          battler.mon.hp < battler.mon.maxHp &&
          canBattlerHeal(state, battlerId, battler, unmodelled, deps.dataContext)
        ) {
          const heal = Math.max(1, Math.floor(battler.mon.maxHp / 4))
          battler.mon.hp = Math.min(battler.mon.maxHp, battler.mon.hp + heal)
        }
      }
      continue
    }

    if (abilityId === 'ABILITY_LETS_ROLL' || abilityId === 'ABILITY_CURLIPEDE') {
      if (canRaiseStat(state, battler, STAT_DEF, deps.dataContext)) {
        // The C assigns rather than ORs, clearing every other status2 bit.
        battler.mon.status2 = STATUS2_DEFENSE_CURL
        changeStatBuffs(
          state,
          battlerId,
          battlerId,
          battlerId,
          1,
          STAT_DEF,
          MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
          false,
          deps,
          unmodelled,
        )
      }
      if (abilityId === 'ABILITY_CURLIPEDE') {
        if (!hasFlag(battler.statuses4, STATUS4_COILED)) {
          battler.statuses4 |= STATUS4_COILED
        }
      }
      continue
    }

    if (abilityId === 'ABILITY_MAJESTIC_MOTH') {
      const statId = getHighestStatId(state, battlerId, statStageRatios)
      changeStatBuffs(
        state,
        battlerId,
        battlerId,
        battlerId,
        1,
        statId,
        MOVE_EFFECT_AFFECTS_USER,
        false,
        deps,
        unmodelled,
      )
      continue
    }

    if (abilityId === 'ABILITY_SEA_GUARDIAN') {
      if (isBattlerWeatherAffected(state, battlerId, WEATHER_RAIN_ANY, deps)) {
        const statId = getHighestStatId(state, battlerId, statStageRatios)
        changeStatBuffs(
          state,
          battlerId,
          battlerId,
          battlerId,
          1,
          statId,
          MOVE_EFFECT_AFFECTS_USER,
          false,
          deps,
          unmodelled,
        )
      }
      continue
    }

    if (abilityId === 'ABILITY_SUN_WORSHIP') {
      if (isBattlerWeatherAffected(state, battlerId, WEATHER_SUN_ANY, deps)) {
        const statId = getHighestStatId(state, battlerId, statStageRatios)
        changeStatBuffs(
          state,
          battlerId,
          battlerId,
          battlerId,
          1,
          statId,
          MOVE_EFFECT_AFFECTS_USER,
          false,
          deps,
          unmodelled,
        )
      }
      continue
    }

    if (abilityId === 'ABILITY_GREATER_SPIRIT') {
      if (isBattlerWeatherAffected(state, battlerId, WEATHER_FOG_ANY, deps)) {
        const statId = getHighestStatId(state, battlerId, statStageRatios)
        changeStatBuffs(
          state,
          battlerId,
          battlerId,
          battlerId,
          1,
          statId,
          MOVE_EFFECT_AFFECTS_USER,
          false,
          deps,
          unmodelled,
        )
      }
      continue
    }

    if (abilityId === 'ABILITY_FURNACE') {
      applyFurnace(state, battlerId, deps, unmodelled)
      continue
    }

    if (abilityId === 'ABILITY_BERSERK_DNA') {
      const atkStat = getHighestAttackingStatId(state, battlerId, statStageRatios)
      if (canRaiseStat(state, battler, atkStat, deps.dataContext)) {
        battler.mon.status2 |= STATUS2_ENRAGED
        changeStatBuffs(
          state,
          battlerId,
          battlerId,
          battlerId,
          2,
          atkStat,
          MOVE_EFFECT_AFFECTS_USER,
          false,
          deps,
          unmodelled,
        )
      }
      continue
    }

    // 5. Flag setters
    if (abilityId === 'ABILITY_VIOLENT_RUSH') {
      battler.volatiles.violentRush = true
      battler.volatiles.started.violentRush = true
      continue
    }

    if (abilityId === 'ABILITY_SHOWDOWN_MODE') {
      battler.volatiles.showdownMode = true
      battler.volatiles.started.showdownMode = true
      continue
    }

    if (abilityId === 'ABILITY_RAPID_RESPONSE') {
      battler.volatiles.rapidResponse = true
      battler.volatiles.started.rapidResponse = true
      continue
    }

    if (abilityId === 'ABILITY_ON_THE_PROWL' || abilityId === 'ABILITY_OVERWATCH') {
      battler.volatiles.onTheProwl = true
      battler.volatiles.started.onTheProwl = true
      continue
    }

    if (abilityId === 'ABILITY_COIL_UP' || abilityId === 'ABILITY_SIDEWINDER') {
      if (!hasFlag(battler.statuses4, STATUS4_COILED)) {
        battler.statuses4 |= STATUS4_COILED
      }
      continue
    }

    if (abilityId === 'ABILITY_CUTTHROAT' || abilityId === 'ABILITY_EDGELORD') {
      if (!hasFlag(battler.statuses4, STATUS4_CUTTHROAT)) {
        battler.statuses4 |= STATUS4_CUTTHROAT
      }
      continue
    }

    if (abilityId === 'ABILITY_WATER_VEIL' || abilityId === 'ABILITY_PURIFYING_WATERS') {
      // abilities.cc:1030-1044 / 6457-6463
      if (!hasFlag(battler.statuses3, STATUS3_AQUA_RING)) {
        battler.statuses3 = setFlag(battler.statuses3, STATUS3_AQUA_RING)
      }
      continue
    }

    if (abilityId === 'ABILITY_COWARD') {
      // abilities.cc:5441-5451
      if (!getSingleUseAbilityCounter(state, battlerId, abilityId, deps.dataContext)) {
        setSingleUseAbilityCounter(state, battlerId, abilityId, 1, deps.dataContext)
        battler.round.protectMove = 'MOVE_PROTECT'
      }
      continue
    }

    if (abilityId === 'ABILITY_PARASITIC_SPORES') {
      // abilities.cc:7709-7716
      if (!battler.volatiles.parasiticSpores) {
        battler.volatiles.parasiticSpores = true
      }
      continue
    }

    if (abilityId === 'ABILITY_READIED_ACTION' || abilityId === 'ABILITY_DEMOLITIONIST') {
      // abilities.cc:7095-7100 / 7771-7785
      battler.volatiles.readiedAction = true
      battler.volatiles.started.readiedAction = true
      continue
    }

    if (abilityId === 'ABILITY_SALT_CIRCLE') {
      // abilities.cc:6890-6911
      const oppId = battlerId ^ 1
      const targets = [oppId, ...(state.battlersCount > 2 ? [oppId ^ 2] : [])]
      for (const tid of targets) {
        const target = state.battlers[tid]
        if (target && target.mon.hp > 0 && !hasFlag(target.mon.status2, STATUS2_ESCAPE_PREVENTION)) {
          target.mon.status2 = setFlag(target.mon.status2, STATUS2_ESCAPE_PREVENTION)
          target.volatiles.battlerPreventingEscape = battlerId
        }
      }
      continue
    }

    if (abilityId === 'ABILITY_GENERATOR' || abilityId === 'ABILITY_ENERGIZED') {
      // abilities.cc:6174-6206 / 8721-8733
      if (!hasFlag(battler.statuses3, STATUS3_CHARGED_UP)) {
        let any = false
        if (hasFlag(state.field.statuses, STATUS_FIELD_ELECTRIC_TERRAIN)) {
          any = true
        } else if (!getSingleUseAbilityCounter(state, battlerId, abilityId, deps.dataContext)) {
          setSingleUseAbilityCounter(state, battlerId, abilityId, 1, deps.dataContext)
          any = true
        }
        if (any) {
          battler.statuses3 = setFlag(battler.statuses3, STATUS3_CHARGED_UP)
        }
      }
      continue
    }

    if (abilityId === 'ABILITY_TOXIC_BOOST') {
      // abilities.cc:1981-2001
      toxicBoostHandler(state, battlerId, deps)
      continue
    }

    if (abilityId === 'ABILITY_FLARE_BOOST') {
      // abilities.cc:2003-2026
      flareBoostHandler(state, battlerId, deps)
      continue
    }

    if (abilityId === 'ABILITY_GALLANTRY') {
      // abilities.cc:7423-7433: CHECK_NOT(GetSingleUseAbilityCounter(battler, ability));
      // pushes BattleScript_BattlerHasASingleNoDamageHit (printstring only; no state change onEntry).
      continue
    }

    if (abilityId === 'ABILITY_CHEATING_DEATH') {
      // abilities.cc:5418-5433: onEntry only computes `2 - counter` and pushes BattleScript_BattlerHasASingleNoDamageHit /
      // BattleScript_BattlerHasNoDamageHits (battle_scripts_1.s:9350-9353, :9365-9368), both printstring-only: no state
      // change on entry. The hits themselves are .noDamageHits = 2 (damage path), which the sim does not read yet.
      continue
    }

    if (abilityId === 'ABILITY_CLOUD_NINE' || abilityId === 'ABILITY_CLUELESS') {
      // abilities.cc:654-659 (Clueless :5412-5415 -> Cloud Nine) -> BattleScript_AnnounceAirLockCloudNine
      // (battle_scripts_1.s:11194-11205): `removeweather`, then BattleScript_OnWeatherChange on every branch (the primal branches
      // only change which message prints).
      removeBattleWeather(state)
      dispatchOnWeatherChange(state, deps, unmodelled)
      continue
    }

    if (abilityId === 'ABILITY_FRISK') {
      applyFrisk(state, battlerId)
      continue
    }

    if (abilityId === 'ABILITY_COMATOSE' || abilityId === 'ABILITY_DREAMSCAPE') {
      // abilities.cc:2966-2979 (Dreamscape :10395-10407 -> Comatose): BattleScript_AnnounceStatusAbility
      // (battle_scripts_1.s:10403-10407) is printfromtable + updatestatusicon (Cmd_updatestatusicon, battle_script_commands.c:10431-10438,
      // only emits a UI controller command): no game-state change. The sleep itself is .alwaysSleeping, read on the status paths.
      continue
    }

    if (abilityId === 'ABILITY_SUPREME_OVERLORD' || abilityId === 'ABILITY_ANTICIPATION') {
      // Supreme Overlord abilities.cc:7265-7275 (CHECK fainted-count, then SwitchInAnnounce; the stat boost is in its onStat) and
      // Anticipation :1673-1697 (CalcTypeEffectivenessMultiplier scan, then SwitchInAnnounce). SwitchInAnnounce ->
      // BattleScript_SwitchInAbilityMsg (battle_scripts_1.s:10409-10413) is printfromtable only: no state change.
      continue
    }

    if (abilityId === 'ABILITY_MADNESS_ENHANCEMENT') {
      // abilities.cc:9934-9955 MadnessEnhancementHandler: fog-affected and not already enraged -> STATUS2_ENRAGED
      // (BattleScript_MadnessEnhancementRet is animation + message). onWeather.ts already runs the same handler on weather change.
      if (isBattlerWeatherAffected(state, battlerId, WEATHER_FOG_ANY, deps) && !hasFlag(battler.mon.status2, STATUS2_ENRAGED)) {
        battler.mon.status2 = setFlag(battler.mon.status2, STATUS2_ENRAGED)
      }
      continue
    }

    if (abilityId === 'ABILITY_SPYWARE') {
      // abilities.cc:10872-10904: target = BATTLE_OPPOSITE(battler) (the `!IsBattlerAlive(battler)` partner fallback tests the
      // holder, who is alive here, so it never applies); the stat that counters the target's highest is raised by 2 (Speed
      // for Speed or any unlisted result)
      const target = state.battlers[battlerId ^ 1]
      if (target) {
        let statId: number
        switch (getHighestStatId(state, battlerId ^ 1, statStageRatios)) {
          case STAT_ATK:
            statId = STAT_DEF
            break
          case STAT_DEF:
            statId = STAT_ATK
            break
          case STAT_SPATK:
            statId = STAT_SPDEF
            break
          case STAT_SPDEF:
            statId = STAT_SPATK
            break
          default:
            statId = STAT_SPEED
            break
        }
        changeStatBuffs(state, battlerId, battlerId, battlerId, 2, statId, MOVE_EFFECT_AFFECTS_USER, false, deps, unmodelled)
      }
      continue
    }

    if (abilityId === 'ABILITY_POWER_OF_ALCHEMY') {
      // abilities.cc:3077-3091: every live opposing battler holding a berry has it replaced by Black Sludge via UpdateBattlerItem
      // (battle_script_commands.c:2194-2222; berry -> sludge touches neither the Unburden/Sugar Rush nor Greedy nor
      // choicedMove branches, all of which need an ITEM_NONE side)
      for (let i = (battlerId & 1) ^ 1; i < state.battlersCount; i += 2) {
        const target = state.battlers[i]
        if (!target || target.mon.hp <= 0 || !target.mon.itemId) continue
        if (deps.dataContext.item(target.mon.itemId)?.grouping === 'POCKET_BERRIES') {
          target.mon.itemId = 'ITEM_BLACK_SLUDGE'
        }
      }
      continue
    }

    if (abilityId === 'ABILITY_TERAFORM_ZERO') {
      // abilities.cc:9128-9139 + BattleScript_TeraformZero (battle_scripts_1.s:8486-8499): once per battle (the counter is
      // spent even when nothing is on the field), removeweather, then removeterrain (+ BattleScript_OnTerrainChanged when a
      // terrain was removed). The script does not call BattleScript_OnWeatherChange.
      if (!getSingleUseAbilityCounter(state, battlerId, abilityId, deps.dataContext)) {
        setSingleUseAbilityCounter(state, battlerId, abilityId, 1, deps.dataContext)
        if (
          (hasFlag(state.field.weather, WEATHER_ANY) && weatherHasEffect(state, deps.grounding)) ||
          isTerrainActive(state, STATUS_FIELD_TERRAIN_ANY, deps)
        ) {
          removeBattleWeather(state)
          if ((state.field.statuses & STATUS_FIELD_TERRAIN_PERMANENT) !== STATUS_FIELD_TERRAIN_PERMANENT) {
            state.field.timers.terrainTimer = 0
            const hadTerrain = hasFlag(state.field.statuses, STATUS_FIELD_TERRAIN_ANY)
            state.field.statuses = clearFlag(state.field.statuses, STATUS_FIELD_TERRAIN_ANY)
            if (hadTerrain) dispatchOnTerrainChange(state, deps, unmodelled)
          }
        }
      }
      continue
    }

    if (abilityId === 'ABILITY_COSTAR') {
      // abilities.cc:7145-7160: copy every stat stage ATK..EVASION from the live partner
      const partner = livePartner(state, battlerId)
      if (partner) {
        for (let i = STAT_ATK; i < NUM_BATTLE_STATS; i++) {
          if (battler.mon.statStages[i] !== partner.mon.statStages[i]) {
            battler.mon.statStages[i] = partner.mon.statStages[i] ?? DEFAULT_STAT_STAGE
          }
        }
      }
      continue
    }

    if (abilityId === 'ABILITY_CURIOUS_MEDICINE') {
      // abilities.cc:3578-3589: double battle, live partner, TryResetBattlerStatChanges(partner, RESET_ALL_STATS)
      if (livePartner(state, battlerId)) {
        tryResetBattlerStatChanges(state, battlerId ^ 2, RESET_ALL_STATS)
      }
      continue
    }

    if (
      abilityId === 'ABILITY_HOSPITALITY' ||
      abilityId === 'ABILITY_FOOD_LOVERS' ||
      abilityId === 'ABILITY_SOOTHING_AROMA' ||
      abilityId === 'ABILITY_BUTTER_UP'
    ) {
      // Hospitality abilities.cc:8526-8537, Food Lovers :10856-10859 (-> Hospitality), Soothing Aroma :6284-6307,
      // Butter Up :8540-8542 (Hospitality | Soothing Aroma, both always evaluated, in that order)
      if (abilityId !== 'ABILITY_SOOTHING_AROMA') applyHospitality(state, battlerId)
      if (abilityId === 'ABILITY_SOOTHING_AROMA' || abilityId === 'ABILITY_BUTTER_UP') applySoothingAroma(state, battlerId)
      continue
    }

    if (abilityId === 'ABILITY_MOLTEN_CORE') {
      // abilities.cc:10637-10653: Furnace's onEntry first, then Stealth Rock on the own side is removed
      applyFurnace(state, battlerId, deps, unmodelled)
      const sideState = state.sides[battlerId & 1]
      if (sideState && hasFlag(sideState.statuses, SIDE_STATUS_STEALTH_ROCK)) {
        sideState.statuses = clearFlag(sideState.statuses, SIDE_STATUS_STEALTH_ROCK)
      }
      continue
    }

    if (abilityId === 'ABILITY_OVERCAST') {
      // abilities.cc:11727-11742. The C tests `gSideStatuses[battler]` -- indexed by the BATTLER id, not the side (ported as
      // written): battlers 0 and 1 read their own side, battlers 2 and 3 read past the 2-entry array (undefined in the C;
      // treated here as "no Mist bit").
      const mistSide = state.sides[battlerId]
      const mistAlreadySet = battlerId < 2 && !!mistSide && hasFlag(mistSide.statuses, SIDE_STATUS_MIST)
      if (!mistAlreadySet) {
        const ownSide = state.sides[battlerId & 1]
        if (ownSide) {
          ownSide.statuses = setFlag(ownSide.statuses, SIDE_STATUS_MIST)
          ownSide.timers.started.mist = true
          ownSide.timers.mistTimer = SCREEN_DURATION
          ownSide.timers.mistBattlerId = battlerId
        }
      }
      // `| Impl<ABILITY_LOW_VISIBILITY>.onEntry` (:7807-7818): fog; the else-branch (blocked by primal weather) only prints
      if (tryChangeBattleWeather(state, battlerId, ENUM_WEATHER_FOG, true, deps)) {
        dispatchOnWeatherChange(state, deps, unmodelled)
      }
      continue
    }

    if (abilityId === 'ABILITY_DEEP_FRIED') {
      // abilities.cc:10845-10853 -> MOVE_EFFECT_FIRE_SEA on the opposing side (battle_script_commands.c:2650-2656).
      // AbilityStatusEffectSafe passes GetOppositeSide() (0 or 1) as the target battler id; gEffectBattler = that id and
      // GET_BATTLER_SIDE of 0/1 is the same value, so the sea still lands on the opposing side.
      const oppSide = state.sides[(battlerId & 1) ^ 1]
      if (oppSide && !oppSide.timers.fireSeaTimer) {
        oppSide.timers.started.fireSea = true
        oppSide.timers.fireSeaTimer = PLEDGE_DURATION
      }
      continue
    }

    if (abilityId === 'ABILITY_TASTE_THE_RAINBOW' || abilityId === 'ABILITY_RAINBOW_SCALES') {
      // abilities.cc:11908-11916 (Rainbow Scales :11919-11923 -> same onEntry): MOVE_EFFECT_RAINBOW | AFFECTS_USER, so
      // gEffectBattler is the holder (battle_script_commands.c:2636-2642)
      const ownSide = state.sides[battlerId & 1]
      if (ownSide && !ownSide.timers.rainbowTimer) {
        ownSide.timers.started.rainbow = true
        ownSide.timers.rainbowTimer = PLEDGE_DURATION
      }
      continue
    }

    if (abilityId === 'ABILITY_SOOTHSAYER') {
      // abilities.cc:9436-9441: once per battle, the state becomes 4 (endTurn.ts counts it down); the rest is the announcement
      if (!getSingleUseAbilityCounter(state, battlerId, abilityId, deps.dataContext)) {
        setSingleUseAbilityCounter(state, battlerId, abilityId, 1, deps.dataContext)
        battler.volatiles.abilityState[slotIndex] = 4
      }
      continue
    }

    if (abilityId === 'ABILITY_TALON_TRAP') {
      // abilities.cc:4733-4737 (its on-either wrap half, :4713-4730, is ported in moveEnd.ts)
      if (battler.volatiles.isFirstTurn !== 2) battler.volatiles.abilityState[slotIndex] = 1
      continue
    }

    if (abilityId === 'ABILITY_TOXIC_SPILL' || abilityId === 'ABILITY_TRASH_HEAP') {
      // abilities.cc:5199-5250: onEntry pushes BattleScript_BattlerAnnouncedToxicSpill
      // (printstring only). State effect is onEndTurn (:5208-5242).
      continue
    }

    if (
      abilityId === 'ABILITY_FORECAST' ||
      abilityId === 'ABILITY_FLOWER_GIFT' ||
      abilityId === 'ABILITY_SCHOOLING' ||
      abilityId === 'ABILITY_REVELATION' ||
      abilityId === 'ABILITY_LOCUST_SWARM' ||
      abilityId === 'ABILITY_SHIELDS_DOWN' ||
      abilityId === 'ABILITY_ZEN_MODE'
    ) {
      // Impl<ABILITY_FORECAST>.onEntry (abilities.cc:1248; Flower Gift aliases it at :1858;
      // Shields Down aliases it at :2681; Zen Mode aliases it at :2268),
      // Impl<ABILITY_LOCUST_SWARM>.onEntry (:10770-10772), Impl<ABILITY_REVELATION>.onEntry (:10778-10780),
      // and Impl<ABILITY_SCHOOLING>.onEntry (:2834-2837) -> TryTransformAttacker (:245-252), whose
      // BattleScript_AttackerFormChange ends in `switchinabilities BS_ATTACKER`
      // (data/battle_scripts_1.s:8454-8462) -- the recursive applySwitchInAbilities below.
      if (abilityId === 'ABILITY_SCHOOLING' && battler.mon.level < 20) continue
      tryTransformAttacker(state, battlerId, deps, unmodelled)
      continue
    }

    // Form-change onEntry hooks. Each one's BattleScript_AttackerFormChange ends in
    // `switchinabilities BS_ATTACKER` (data/battle_scripts_1.s:8454-8462), which is the recursive
    // applySwitchInAbilities call inside the handlers; `continue` keeps the generic
    // "onEntry hook was not run" note from firing for them.
    if (abilityId === 'ABILITY_DISGUISE' || abilityId === 'ABILITY_PATCHWORK') {
      // Impl<ABILITY_DISGUISE>.onEntry (abilities.cc:2868) and Patchwork's alias (:8637).
      // Patchwork's onDefender curse half IS ported (moveEnd.ts:3275-3290); only the
      // onDisguise counter write (abilities.cc:8638-8644) is missing.
      disguiseReformHandler(state, battlerId, deps, unmodelled)
      continue
    }

    if (abilityId === 'ABILITY_ICE_FACE') {
      // Impl<ABILITY_ICE_FACE>.onEntry (abilities.cc:3363).
      iceFaceReformHandler(state, battlerId, deps, unmodelled)
      continue
    }

    if (abilityId === 'ABILITY_APE_SHIFT') {
      // Impl<ABILITY_APE_SHIFT>.onEntry (abilities.cc:9061): ApeShiftHandler (:9047-9059).
      apeShiftHandler(state, battlerId, deps, unmodelled)
      continue
    }

    if (abilityId === 'ABILITY_ZERO_TO_HERO') {
      // Impl<ABILITY_ZERO_TO_HERO>.onEntry (abilities.cc:7125-7135).
      zeroToHeroHandler(state, battlerId, deps, unmodelled)
      continue
    }

    if (abilityId === 'ABILITY_DRAKELP_HEAD') {
      // Impl<ABILITY_DRAKELP_HEAD>.onEntry (abilities.cc:12056): DrakelpHeadReformHandler (:12044-12053).
      drakelpHeadReformHandler(state, battlerId, deps, unmodelled)
      continue
    }

    // 5b. Copy-on-entry abilities (Cycle 108b): Trace, Imposter, Mimicry, Petal Shield.
    if (abilityId === 'ABILITY_TRACE') {
      // Impl<ABILITY_TRACE>.onEntry (src/abilities.cc:951-974); BattleScript_TraceActivatesEnd3
      // (data/battle_scripts_1.s:9514-9527) runs switchinabilities BS_STACK_1, the recursive
      // applySwitchInAbilities below, so the copied ability's own onEntry fires for the tracer.
      const opposite = battlerId ^ 1 // BATTLE_OPPOSITE(battler)
      let target = opposite
      // GetBattlerAbility(target): the sim has no single effective-ability helper, so slot 0 is
      // what "the battler's ability" means here (the same reading as moveEnd.ts's Mummy port).
      let newAbility = state.battlers[opposite]?.mon.abilities.ability ?? null
      if (!isBattlerAlive(state, target) || isRolePlayBannedAbility(newAbility)) {
        target = opposite ^ 2 // BATTLE_PARTNER(target)
        if (!isBattlerAlive(state, target)) continue // CHECK(IsBattlerAlive(target)) -- singles: partner empty
        newAbility = state.battlers[target]?.mon.abilities.ability ?? null
        if (isRolePlayBannedAbility(newAbility)) continue // CHECK_NOT(IsRolePlayBannedAbility(newAbility))
      }
      // CHECK_NOT(HasAbilityIgnoringSuppression(battler, newAbility))
      if (hasAbilityIgnoringSuppression(battler, newAbility ?? 'ABILITY_NONE')) continue

      // int index = GetAbilityIndex(battler, ability, FALSE); CHECK(index < TOTAL_ABILITY_COUNT)
      const index = getAbilityIndex(state, battler, abilityId, deps.dataContext)
      if (index >= 4) continue
      // gBattleMons[battler].abilities[index] = newAbility; switchInAbilityDone[index] = FALSE
      if (index === 0) battler.mon.abilities.ability = newAbility
      else if (index <= 3) battler.mon.abilities.innates[index - 1] = newAbility
      battler.volatiles.switchInAbilityDone[index] = false

      applySwitchInAbilities(state, battlerId, deps, unmodelled)
      continue
    }

    if (abilityId === 'ABILITY_IMPOSTER') {
      // Impl<ABILITY_IMPOSTER>.onEntry (src/abilities.cc:2161-2175). BattleScript_ImposterActivates
      // (data/battle_scripts_1.s:10469-10477) runs transformdataexecution on gBattlerTarget (the
      // copy extracted to moveEffects.ts), then switchinabilities BS_ATTACKER.
      let target = battlerId ^ 1 // gBattlerTarget = BATTLE_OPPOSITE(battler)
      if (!isBattlerAlive(state, target)) target = (battlerId ^ 1) ^ 2 // BATTLE_PARTNER(gBattlerTarget)
      if (!isBattlerAlive(state, target)) continue // CHECK(IsBattlerAlive(gBattlerTarget))
      const transformTarget = state.battlers[target]
      if (!transformTarget) continue
      if (hasFlag(transformTarget.mon.status2, STATUS2_TRANSFORMED | STATUS2_SUBSTITUTE)) continue
      if (hasFlag(battler.mon.status2, STATUS2_TRANSFORMED)) continue
      // CHECK_NOT(gBattleStruct->illusion[gBattlerTarget].on) (abilities.cc:2165). The C's
      // display code has already run GetIllusionMonPtr by switch-in time; this call is the
      // sim's equivalent lazy set (battle_util.c:8281-8292).
      getIllusionMonPtr(state, target)
      if (transformTarget.illusion.on) continue
      if (hasFlag(transformTarget.statuses3, STATUS3_SEMI_INVULNERABLE)) continue

      applyTransformCopy(state, battlerId, target, deps)
      applySwitchInAbilities(state, battlerId, deps, unmodelled) // switchinabilities BS_ATTACKER
      continue
    }

    if (abilityId === 'ABILITY_MIMICRY') {
      // Impl<ABILITY_MIMICRY>.onEntry (src/abilities.cc:3444-3448): CHECK(IsBattlerAlive(battler))
      // then HandleMimicry (:3378-3440). State lives in battler.volatiles.mimicryState.
      if (isBattlerAlive(state, battlerId)) handleMimicry(state, battlerId)
      continue
    }

    if (abilityId === 'ABILITY_PETAL_SHIELD') {
      // Impl<ABILITY_PETAL_SHIELD>.onEntry (src/abilities.cc:12432-12437): stage below MAX only
      // (the CHECK fails at +6); SwitchInAnnounce is message-only, no state.
      if ((battler.mon.statStages[STAT_DEF] ?? DEFAULT_STAT_STAGE) < MAX_STAT_STAGE) {
        battler.mon.statStages[STAT_DEF] = MAX_STAT_STAGE
      }
      continue
    }

    if (abilityId === 'ABILITY_FOREWARN') {
      // Impl<ABILITY_FOREWARN>.onEntry (src/abilities.cc:1700-1715). The target starts as
      // BATTLE_OPPOSITE(battler) and is switched to BATTLE_PARTNER of that when the opposite
      // is dead OR already has a pending Future Sight; then both CHECKs fail the hook silently.
      let target = battlerId ^ 1
      if (!isBattlerAlive(state, target) || state.field.futureSightCounter[target]) target = target ^ 2
      if (!isBattlerAlive(state, target)) continue
      if (state.field.futureSightCounter[target]) continue

      // gSideStatuses[GET_BATTLER_SIDE(target)] |= SIDE_STATUS_FUTUREATTACK, then the four
      // arrays; the power is 80 here, not the move table's 120 (:1708-1712).
      // BattleScript_ForewarnReworkActivates (battle_scripts_1.s:9344) is message-only.
      state.sides[target & 1].statuses = setFlag(state.sides[target & 1].statuses, SIDE_STATUS_FUTUREATTACK)
      state.field.futureSightMove[target] = 'MOVE_FUTURE_SIGHT'
      state.field.futureSightPower[target] = 80
      state.field.futureSightAttacker[target] = battlerId
      state.field.futureSightCounter[target] = 3
      continue
    }

    // 6. Pressure onEntry stat reset
    if (abilityId === 'ABILITY_PRESSURE') {
      for (let i = 0; i < state.battlersCount; i++) {
        const b = state.battlers[i]
        if (!b || b.mon.hp === 0) continue
        tryResetBattlerStatChanges(state, i, i === battlerId ? RESET_STAT_DROPS : RESET_STAT_BUFFS)
      }
      continue
    }

    if (abilityId === 'ABILITY_SLOW_START' || abilityId === 'ABILITY_LETHARGY') {
      // abilities.cc:1744 (Impl<ABILITY_SLOW_START>.onEntry) / 4964 (Impl<ABILITY_LETHARGY>.onEntry)
      battler.volatiles.slowStartTimer = 5
      continue
    }

    // 7. Paradox abilities onEntry (src/abilities.cc:6970, 7026)
    if (abilityId === 'ABILITY_PROTOSYNTHESIS') {
      protosynthesisHandler(state, battlerId, slotIndex, deps, unmodelled)
      continue
    }

    if (abilityId === 'ABILITY_QUARK_DRIVE') {
      quarkDriveHandler(state, battlerId, slotIndex, deps, unmodelled)
      continue
    }

    // AddBattlerType (src/abilities.cc:254-261): CHECK_NOT(IS_BATTLER_OF_TYPE), then type3 = type. Aliases delegate to the base
    // ability's onEntry (Impl<ABILITY_X>.onEntry).
    const addedType = ADD_TYPE_ON_ENTRY[abilityId]
    if (addedType !== undefined) {
      if (!battler.mon.types.includes(addedType)) {
        battler.mon.types = [battler.mon.types[0], battler.mon.types[1], addedType]
      }
      continue
    }

    // SwitchInAnnounce (src/abilities.cc:239-243) only sets the message and BattleScript_SwitchInAbilityMsg: no game state. The
    // abilities listed here have no other onEntry work (Mold Breaker, Unnerve, the auras, Aura Break...); their effects live in the
    // damage and move paths that read the ability.
    if (ANNOUNCE_ONLY_ON_ENTRY.has(abilityId)) continue

    unmodelled.push(
      `battler ${battlerId}: HandleSwitchInAbility (battle_util.c:9103-9204) is not applied -- ${abilityId}'s onEntry hook was not run`,
    )
  }

  // battle_script_commands.c:5517 -- ABILITYEFFECT_REACTIVE in Cmd_switchineffects
  runReactiveAbilityEffects(state, deps, unmodelled)
}

export interface BattleStartDeps {
  grounding: GroundingContext
  dataContext: SimDataContext
  turnOrder?: Omit<TurnOrderContext, 'isBattlerGrounded'>
  statStageRatios?: [number, number][]
  /** Empties the queued out-of-turn ATTACKS after a lead's abilities.
   *
   * TryDoEventsBeforeFirstTurn returns after each lead's abilities whenever
   * gQueuedAttackCount is non-zero (battle_main.c:3380); the next re-entry
   * dispatches B_ACTION_TRY_FINISH (:3320-3322), which runs TryPerformExtraAction's
   * attack half (battle_util.c:771-783) before the next lead's abilities -- and all
   * of it before turn 1's action setup (:3399-3417). Queued SWITCHES are NOT part of
   * this: canProcessSwitches stays FALSE until :3392, so battle_util.c:785 filters
   * them out. Callers that don't model the queue omit the callback.
   *
   * The callback receives the live `order`, whose prefix has been speed-sorted so
   * far. gCurrentTurnActionNumber is 0 during battle start only on the first battle
   * since power-on (EWRAM_DATA, battle_main.c:176: it is first written at :3413 and
   * reset to 0 for turn 1 at :4637); the steady-state value is gBattlersCount, which
   * is not modelled. Either way the drain uses index 0: nothing has acted in this
   * battle. See docs/battle-sim/battle-start-turn-action-number.md. */
  drainQueuedExtraAttacks?: (order: TurnOrder) => void
}

/**
 * Shared Neutralizing Gas activation body: sets `gFieldTimers.neutralizingGas = TRUE`
 * and clears `switchInAbilityDone`, `turnAbilityTriggers`, and `abilityState` via
 * `UpdateAbilityStateIndices` for every non-persistent/non-unsuppressable slot on
 * every battler without Ability Shield.
 *
 * C sources:
 * - ABILITYEFFECT_NEUTRALIZINGGAS (src/battle_util.c:4695-4721)
 * - Cmd_switchineffects (src/battle_script_commands.c:5491-5510)
 */
function activateNeutralizingGas(state: BattleState, dataContext: SimDataContext): void {
  state.field.timers.neutralizingGas = true
  for (let i = 0; i < state.battlersCount; i++) {
    const target = state.battlers[i]
    if (!target) continue
    if (hasAbilityShieldItem(target, dataContext)) continue
    const abilities = abilitySlotIds(target).map((id) =>
      PERSISTENT_OR_UNSUPPRESSABLE_SET.has(id) ? id : 'ABILITY_NONE',
    )
    updateAbilityStateForNewAbilities(target, abilities)
  }
}

/**
 * ABILITYEFFECT_NEUTRALIZINGGAS at battle start (src/battle_main.c:3354,
 * src/battle_util.c:4695-4721). Scans battlers in index order; the first live
 * holder of ABILITY_NEUTRALIZING_GAS activates the field flag before reactive
 * and per-battler switch-in abilities run.
 */
export function tryActivateNeutralizingGasOnBattleStart(
  state: BattleState,
  dataContext: SimDataContext,
): void {
  if (state.field.timers.neutralizingGas) return
  for (let i = 0; i < state.battlersCount; i++) {
    const battler = state.battlers[i]
    if (!battler || battler.mon.hp === 0) continue
    if (battlerHasSimAbility(state, battler, 'ABILITY_NEUTRALIZING_GAS', false, i, false, dataContext)) {
      activateNeutralizingGas(state, dataContext)
      break
    }
  }
}

/**
 * Neutralizing Gas activation on mid-battle switch-in (src/battle_script_commands.c:5490-5510).
 * Runs before entry hazards and switch-in abilities.
 */
export function tryActivateNeutralizingGasForBattler(
  state: BattleState,
  battlerId: number,
  dataContext: SimDataContext,
): void {
  if (state.field.timers.neutralizingGas) return
  const battler = state.battlers[battlerId]
  if (!battler || battler.mon.hp === 0) return
  if (battlerHasSimAbility(state, battler, 'ABILITY_NEUTRALIZING_GAS', false, battlerId, false, dataContext)) {
    activateNeutralizingGas(state, dataContext)
  }
}

/**
 * VARIOUS_TRY_END_NEUTRALIZING_GAS (src/battle_script_commands.c:7982-7996).
 *
 * Its ONLY callers are the faint scripts: `tryendneutralizinggas BS_ATTACKER` in
 * BattleScript_FaintAttacker (data/battle_scripts_1.s:6890) and `tryendneutralizinggas
 * BS_TARGET` in BattleScript_FaintTarget (:6909). No other code writes
 * `gFieldTimers.neutralizingGas = FALSE`, so switching the holder out never ends it
 * (the flag stays TRUE for the rest of the battle unless a holder later faints with
 * no other holder on the field -- a C quirk, ported as-is; the only writes are
 * battle_util.c:4699 and battle_script_commands.c:5505 setting TRUE, and :7986 here).
 *
 * Clears `state.field.timers.neutralizingGas`, writes `'ABILITY_NONE'` into the
 * fainted battler's Neutralizing Gas slot (cloning `mon.abilities` so the party
 * record is untouched), and re-runs `applySwitchInAbilities` on the remaining live
 * battlers in speed order (SortBattlersExcept + BattleScript_DoSingleSwitchIn).
 *
 * `deps.grounding` is required for that re-trigger (it feeds applySwitchInAbilities'
 * weather/terrain/grounded lookups). A caller that cannot supply it still clears the
 * flag as the C does but records an unmodelled note instead of silently skipping the
 * re-trigger.
 */
export function tryEndNeutralizingGas(
  state: BattleState,
  battlerId: number,
  deps: { dataContext: SimDataContext; grounding?: GroundingContext; statStageRatios?: [number, number][] },
  unmodelled: string[] = [],
): void {
  if (!state.field.timers.neutralizingGas) return
  const battler = state.battlers[battlerId]
  if (!battler) return
  if (!battlerHasSimAbility(state, battler, 'ABILITY_NEUTRALIZING_GAS', false, battlerId, false, deps.dataContext)) {
    return
  }
  // IsAbilityOnFieldExcept(gActiveBattler, ABILITY_NEUTRALIZING_GAS), battle_util.c:4814-4824
  for (let i = 0; i < state.battlersCount; i++) {
    if (i === battlerId) continue
    const other = state.battlers[i]
    if (!other || other.mon.hp === 0) continue
    if (battlerHasSimAbility(state, other, 'ABILITY_NEUTRALIZING_GAS', true, battlerId, false, deps.dataContext)) {
      return
    }
  }

  state.field.timers.neutralizingGas = false

  // gBattleMons[gActiveBattler].abilities[GetAbilityIndex(...)] = ABILITY_NONE (battle_script_commands.c:7987)
  const ngSlot = findAbilitySlot(battler.mon.abilities, 'ABILITY_NEUTRALIZING_GAS')
  if (ngSlot !== -1) {
    battler.mon.abilities = {
      ability: battler.mon.abilities.ability,
      innates: [...battler.mon.abilities.innates],
    }
    if (ngSlot === 0) {
      battler.mon.abilities.ability = 'ABILITY_NONE'
    } else {
      battler.mon.abilities.innates[ngSlot - 1] = 'ABILITY_NONE'
    }
  }

  if (!deps.grounding) {
    // The flag is already cleared exactly as the C does; only the re-trigger cannot
    // run. Never skip that silently -- acceptance criterion 2 requires a note.
    unmodelled.push(
      `battler ${battlerId}: Neutralizing Gas ended (battle_script_commands.c:7986) but the switch-in re-trigger (SortBattlersExcept + BattleScript_DoSingleSwitchIn, :7989-7994) was skipped -- no grounding context was supplied`,
    )
    return
  }

  const statStageRatios = deps.statStageRatios ?? DEFAULT_STAT_STAGE_RATIOS
  const turnOrderCtx: TurnOrderContext = {
    ...NEUTRAL_TURN_ORDER_CONTEXT,
    isBattlerGrounded: (id) => isBattlerGrounded(state, id, deps.grounding!),
  }

  let exclude = 1 << battlerId
  let liveCount = 0
  for (let i = 0; i < state.battlersCount; i++) {
    if (i === battlerId) continue
    const b = state.battlers[i]
    if (!b || b.mon.hp === 0) {
      exclude |= 1 << i
    } else {
      liveCount++
    }
  }
  const switchDeps: SwitchInAbilityDeps = {
    dataContext: deps.dataContext,
    grounding: deps.grounding,
    statStageRatios,
  }
  for (let k = 0; k < liveCount; k++) {
    const fastest = getFastestBattler(state, [], true, exclude, turnOrderCtx, statStageRatios)
    if (exclude & (1 << fastest)) break
    exclude |= 1 << fastest
    applySwitchInAbilities(state, fastest, switchDeps, unmodelled)
  }
}

/**
 * TryDoEventsBeforeFirstTurn switch-in abilities pass (battle_main.c:3354-3382).
 * Resolves switch-in abilities for all live leads in speed order (gBattlerByTurnOrder)
 * before the first turn actions begin. When a lead queues an entry move (UseEntryMove)
 * and the caller supplied `deps.drainQueuedExtraAttacks`, that move runs before the
 * NEXT lead's switch-in abilities, as the C's repeated TryDoEventsBeforeFirstTurn
 * re-entries do (:3380, :3320-3322).
 *
 * Returns the shared `order`, speed-sorted through the last lead, so the caller can
 * pass it to the queued-switch drain that the C only unblocks after this loop
 * (battle_main.c:3392-3397).
 */
export function applyBattleStartPass(
  state: BattleState,
  deps: BattleStartDeps,
  unmodelled: string[],
): TurnOrder {
  const statStageRatios = deps.statStageRatios ?? DEFAULT_STAT_STAGE_RATIOS
  const turnOrderCtx: TurnOrderContext = {
    isBattlerGrounded: (battlerId) => isBattlerGrounded(state, battlerId, deps.grounding),
    ...(deps.turnOrder ?? NEUTRAL_TURN_ORDER_CONTEXT),
  }

  const order: TurnOrder = {
    battlerByTurnOrder: Array.from({ length: state.battlersCount }, (_, i) => i),
    actionsByTurnOrder: new Array<ChosenAction['action']>(state.battlersCount).fill('USE_MOVE'),
  }

  // A TryDoEventsBeforeFirstTurn re-entry first drains the attack queue (the
  // gQueuedAttackCount branch at battle_main.c:3325-3328, which runs before :3356)
  // and only then runs ABILITYEFFECT_REACTIVE. The check may itself queue another
  // attack (e.g. Acid Reflux), which the next re-entry drains the same way.
  const reenter = () => {
    while (state.queuedExtraAttacks.length > 0 && deps.drainQueuedExtraAttacks) {
      deps.drainQueuedExtraAttacks(order)
      runReactiveAbilityEffects(state, deps, unmodelled)
    }
  }

  // battle_main.c:3354 -- ABILITYEFFECT_NEUTRALIZINGGAS runs before ABILITYEFFECT_REACTIVE
  // and before the per-battler switch-in ability loop.
  tryActivateNeutralizingGasOnBattleStart(state, deps.dataContext)

  // battle_main.c:3356 -- ABILITYEFFECT_REACTIVE at the top of the function body,
  // so it runs on the first entry and on every empty-queue re-entry (before the
  // switch-in ability loop, and again after each queued-attack drain).
  runReactiveAbilityEffects(state, deps, unmodelled)
  reenter()

  for (let i = 0; i < state.battlersCount; i++) {
    // battle_main.c:3359-3380 -- the `while` advances switchInAbilitiesCounter at
    // :3378, but a successful TryPrimalReversion at :3371 returns first, so the next
    // entry re-runs RecalculateMoveOrder (:3361) for the SAME index and may pick a
    // different battler before any switch-in ability runs.
    for (;;) {
      recalculateMoveOrder(order, state, [], i, true, turnOrderCtx, statStageRatios)
      const battlerId = order.battlerByTurnOrder[i]
      if (battlerId === undefined) break
      const battler = state.battlers[battlerId]
      // battle_main.c:3363-3367 -- a dead attacker advances the counter with no
      // reversion and no switch-in abilities.
      if (!battler || battler.mon.hp === 0) break

      // battle_main.c:3370-3372: TryPrimalReversion(gBattlerAttacker, FALSE). On
      // success the function returns without advancing the counter; the re-entry
      // first drains gQueuedAttackCount (:3325-3328), then repeats
      // ABILITYEFFECT_REACTIVE (:3356), then reaches the recalc above.
      if (tryPrimalReversion(state, battlerId, deps as SwitchInAbilityDeps, unmodelled)) {
        runReactiveAbilityEffects(state, deps, unmodelled)
        reenter()
        continue
      }

      applySwitchInAbilities(state, battlerId, deps as SwitchInAbilityDeps, unmodelled)

      // battle_main.c:3380 -- return once this lead queued an attack; the next
      // re-entry runs it (:3320-3322) before the next lead's abilities. Attacks only:
      // queued switches wait for canProcessSwitches (:3392).
      reenter()
      break
    }
  }

  return order
}
