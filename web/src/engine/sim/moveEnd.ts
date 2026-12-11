// Cmd_moveend ladder skeleton, recoil, Life Orb, Rocky Helmet, last-move bookkeeping.
// Source: src/battle_script_commands.c:4309-4968 and include/constants/battle_script_commands.h:337-368.
//
// The Cmd_moveend state machine executes sequentially from MOVEEND_SUM_DAMAGE (0)
// through MOVEEND_CLEAR_BITS (30) up to MOVEEND_COUNT (31).
//
// Enum-ordered classification table (all 31 cases, 0 to 30):
// --------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Step | Enum Constant                   | C Lines    | Classification | Rationale / Behavior
// -----+---------------------------------+------------+----------------+----------------------------------------------------------------------------------------------
//  0   | MOVEEND_SUM_DAMAGE              | 4334-4342  | Unreachable    | Multi-strike damage summing; sim damage resolver returns final totalDamage already.
//  1   | MOVEEND_PROTECT_LIKE_EFFECT     | 4343-4433  | Delegated      | Already ported in turn.ts (handleProtectLikeMoveEnd); called here in enum order.
//  2   | MOVEEND_RAGE                    | 4434-4443  | Gapped (cond.) | Target Rage attack raise; STATUS2_RAGE is not in state.ts.
//  3   | MOVEEND_SYNCHRONIZE_TARGET      | 4523-4526  | Gapped (cond.) | Target Synchronize on status application; gapped if target has ABILITY_SYNCHRONIZE & status.
//  4   | MOVEEND_DANCER                  | 4854-4879  | Ported         | Dancer/Samba (dance), Parroting (sound), Lunar Affinity (lunar) copy the resolved move via UseOutOfTurnAttack, fastest first.
//  5   | MOVEEND_ABILITIES               | 4527-4531  | Ported / Gap   | Target contact abilities (Rough Skin, Static, Flame Body, Poison Point, Effect Spore, Gooey). Other defender abilities gapped.
//  6   | MOVEEND_ABILITIES_ATTACKER      | 4532-4536  | Ported / Gap   | Attacker contact abilities (Static, Flame Body, Poison Point/Touch). Other attacker abilities gapped.
//  7   | MOVEEND_STATUS_IMMUNITY_ABILITIES 4537-4542  | Ported         | Re-checks every battler's status after the move; a removesStatusOnImmunity onStatusImmune ability cures it (battle_util.c:4505-4609), re-entering until a full pass cures nothing.
//  8   | MOVEEND_SYNCHRONIZE_ATTACKER    | 4543-4546  | Gapped (cond.) | Attacker Synchronize.
//  9   | MOVEEND_CHOICE_MOVE             | 4547-4568  | Ported         | Choice item / Discipline-rampage / Gorilla Tactics / Sage Power move lock (choicedMove), incl. the clear-if-not-in-moveset tail; run from runMoveEndBookkeeping (see applyMoveEndChoiceMove).
// 10   | MOVEEND_ATTACKER_INVISIBLE      | 4677-4686  | Unreachable    | Semi-invulnerable sprite invisibility; visual only.
// 11   | MOVEEND_ATTACKER_VISIBLE        | 4687-4701  | Unreachable    | Semi-invulnerable sprite visibility; visual only.
// 12   | MOVEEND_TARGET_VISIBLE          | 4702-4713  | Unreachable    | Target sprite visibility; visual only.
// 13   | MOVEEND_ITEM_EFFECTS_TARGET     | 4569-4572  | Ported / Gap   | Ported: Rocky Helmet, Air Balloon, Weakness Policy. Other target items gapped.
// 14   | MOVEEND_ITEM_EFFECTS_ALL        | 4666-4671  | Ported         | Ported: White Herb, Lum/status berries, Sitrus, Oran, pinch stat/confuse berries.
// 15   | MOVEEND_KINGSROCK               | 4672-4676  | Ported / Gap   | Ported: King's Rock / Razor Fang flinch (battle_util.c:6034-6052) and Blunder Policy (:6055-6062, fired from runMoveEndBookkeeping). Multi-hit moves gapped.
// 16   | MOVEEND_SUBSTITUTE              | 4714-4722  | Ported         | Clears STATUS2_SUBSTITUTE and sets substituteDestroyedThisTurn if substituteHp is 0.
// 17   | MOVEEND_UPDATE_LAST_MOVES       | 4723-4772  | Ported         | Updates lastMove, lastResultingMove, lastPrintedMove, lastUsedMove, lastHitBy, lastLandedMove, lastHitByType (:4735-4772).
// 18   | MOVEEND_MIRROR_MOVE             | 4773-4781  | Ported         | Updates lastTakenMove, lastTakenMoveFrom (:4773-4781).
// 19   | MOVEEND_MULTIHIT_MOVE           | 4880-4921  | Unreachable    | Multi-hit loop; resolved upstream in calculateMoveDamage / attackCanceller.
// 20   | MOVEEND_MOVE_EFFECTS2_ON_EACH   | 4573-4632  | Ported / Gap   | Ported: Knock Off (:4268-4288), Thief (:4579-4593), Bug Bite (:4595-4597, EatTargetBerry :13221) minus the berry's own effect (gapped), Smack Down (:4598-4606).
// 21   | MOVEEND_NEXT_TARGET             | 4782-4822  | Ported (turn.ts) | BOTH/FOES_AND_ALLY second-target loop lives in executeAction around runMovePipeline (turn.ts, "MOVEEND_NEXT_TARGET" block); because it re-enters the whole effect script, cases 22-30 of that ladder run ONCE after the last pass, in the 'SPREAD_TAIL' call. The RecordLastUsedMoveBy tail (:4820) is ported in this file, after the SPREAD_PASS return.
// 22   | MOVEEND_MOVE_EFFECTS2           | 4633-4655  | Gapped (cond.) | Post-target-item move effects (Make It Rain, Burn Up, Scale Shot, Wyrm Wind).
// 23   | MOVEEND_RECOIL                  | 4457-4517  | Ported         | Recoil self-damage; Magic Guard, noRecoil (Rock Head/Steel Barrel/Bruteforce), halfRecoil.
// 24   | MOVEEND_CHARGE                  | 4922-4933  | Ported         | Clears STATUS3_CHARGED_UP on Electric damaging move.
// 25   | MOVEEND_ABILITIES_AFTER_RECOIL  | 4518-4522  | Gapped (cond.) | ABILITYEFFECT_AFTER_RECOIL hook.
// 26   | MOVEEND_LIFEORB_SHELLBELL       | 4823-4827  | Ported         | Life Orb (floor(maxHp/10) self-damage, Sheer Force/Magic Guard checks), Shell Bell (savedDmg/4, min 1), and Throat Spray (+1 SpAtk on sound move).
// 27   | MOVEEND_CHANGED_ITEMS           | 4656-4665  | Ported         | Assigns the stolen item Thief parked in changedItems at Case 20.
// 28   | MOVEEND_DEFROST                 | 4444-4456  | Unreachable    | Frostbite cured by fire move on target.
// 29   | MOVEEND_PICKPOCKET              | 4828-4853  | Gapped (cond.) | Pickpocket item theft; gapped if target has ABILITY_PICKPOCKET.
// 30   | MOVEEND_CLEAR_BITS              | 4934-4957  | Ported         | Clears rolloutCounter (if not Rollout), targetAffected, gemBoost, berryReduced.
// --------------------------------------------------------------------------------------------------------------------------------------------------------------------

import type { MoveBehaviorEntry, MoveBehaviors } from '../basePower'
import type { BattleState, BattlerState } from './state'
import {
  BATTLE_TYPE_ARENA,
  BATTLE_TYPE_TRAINER,
  CHOICE_HOLD_EFFECTS,
  DEFAULT_STAT_STAGE,
  ENUM_WEATHER_FOG,
  ENUM_WEATHER_HAIL,
  ENUM_WEATHER_SANDSTORM,
  MAX_STAT_STAGE,
  MIN_STAT_STAGE,
  MOVE_UNSET,
  NUM_STATS,
  SIDE_STATUS_CRAFTY_SHIELD,
  SIDE_STATUS_MAT_BLOCK,
  SIDE_STATUS_HAZARDS_ANY,
  SIDE_STATUS_SCREEN_ANY,
  SIDE_STATUS_SMOKESCREEN,
  SIDE_STATUS_SPIKES,
  SIDE_STATUS_STEALTH_ROCK,
  SIDE_STATUS_STICKY_WEB,
  SIDE_STATUS_TOXIC_SPIKES,
  SIDE_STATUS_WIDE_GUARD,
  STATUS1_BLEED,
  STATUS1_BURN,
  STATUS1_FREEZE,
  STATUS1_FROSTBITE,
  STATUS1_PARALYSIS,
  STATUS1_POISON_ANY,
  STATUS1_SLEEP,
  STATUS2_CONFUSION,
  STATUS2_NIGHTMARE,
  STATUS2_CURSED,
  STATUS2_ENRAGED,
  STATUS2_ESCAPE_PREVENTION,
  STATUS2_FLINCHED,
  STATUS2_INFATUATION,
  STATUS2_MULTIPLETURNS,
  STATUS2_SUBSTITUTE,
  STATUS2_TORMENT,
  STATUS2_TRANSFORMED,
  STATUS2_WRAPPED,
  STATUS3_CHARGED_UP,
  STATUS3_EMBARGO,
  STATUS3_GASTRO_ACID,
  STATUS3_LEECHSEED,
  STATUS3_MAGNET_RISE,
  STATUS3_ME_FIRST,
  STATUS3_ON_AIR,
  STATUS3_PERISH_SONG,
  STATUS3_SMACKED_DOWN,
  STATUS3_TELEKINESIS,
  STATUS3_UNDERWATER,
  STATUS_FIELD_ELECTRIC_TERRAIN,
  STATUS_FIELD_GRASSY_TERRAIN,
  STATUS_FIELD_MISTY_TERRAIN,
  STATUS_FIELD_PSYCHIC_TERRAIN,
  STAT_ATK,
  STAT_DEF,
  STAT_SPATK,
  STAT_SPDEF,
  STAT_SPEED,
  WEATHER_FOG_ANY,
  WEATHER_HAIL_ANY,
  WEATHER_PRIMAL_ANY,
  WEATHER_SANDSTORM_ANY,
  MOVE_EFFECT_WRAP,
  // Status MoveEffectEnum values: from the leaf ./constants module, not re-exported
  // through ./statusEffects, because ON_EITHER_CONTACT_STATUS and ATE_ON_HIT_STATUS
  // below are built at module load and a re-export read during the import cycle is
  // undefined. pipeline/.upstream/er-config/MoveEffect.proto:11-22, 46, 108
  MOVE_EFFECT_SLEEP,
  MOVE_EFFECT_POISON,
  MOVE_EFFECT_BURN,
  MOVE_EFFECT_PARALYSIS,
  MOVE_EFFECT_TOXIC,
  MOVE_EFFECT_FROSTBITE,
  MOVE_EFFECT_BLEED,
  MOVE_EFFECT_CONFUSION,
  MOVE_EFFECT_FLINCH,
  MOVE_EFFECT_ENRAGE,
  STATUS1_ANY,
  STATUS4_FEAR,
  clearFlag,
  hasFlag,
  setFlag,
  statusInfatuatedWith,
  STATUS2_LOCK_CONFUSE,
  getCounter,
} from './constants'
import { hasFlag as abilitySlotsHaveFlag, isIronFistBoosted, resolveEffectiveMoveType } from '../abilities/dispatchCalc'
import { battlerHasAbility } from '../abilities/dispatch'
import { cancelMultiTurnMoves, findAbilitySlot } from './statusEffects'
import type { AbilitySlots } from '../abilities/dispatch'
import { canBattlerHeal, getAbilityStateOf, isMagicGuardProtected, setAbilityStateOf, strikeoutClearFlags, strikeoutMarkDamagedBy } from './endTurn'
import { isBattlerGrounded } from './grounding'
import type { GroundingContext } from './grounding'
import { syncPartyHp } from './outcome'
import { resolveMultihitType } from './attackCanceller'
import { recordLastUsedMoveBy } from './ai/aiHistory'
import {
  CHECK_BLEED,
  CHECK_BURN,
  CHECK_CONFUSION,
  CHECK_FLINCH,
  CHECK_FROSTBITE,
  CHECK_INFATUATE,
  CHECK_NONE,
  CHECK_PARALYSIS,
  CHECK_POISON,
  CHECK_RESTRICTING,
  CHECK_SLEEP,
  SET_STATE_ON_EFFECT_ABILITIES,
  applyAttractEffect,
  applyDrenchEffect,
  applyFearEffect,
  applyPrimaryStatusEffect,
  canBeBurned,
  canBeConfused,
  canBeDrenched,
  canBeParalyzed,
  canBePoisoned,
  canBleed,
  canGetFrostbite,
  canInfatuate,
  canSleep,
  doesSubstituteBlockMove,
  findCureOnImmunityAbility,
  isAbilityStatusProtected,
  isKeenEdgeMove,
  isPowderImmune,
  isPreventableSecondaryEffect,
  isSoundMove,
  isStrikerMove,
  setOnMoveEffectReactionFlags,
  testSheerForceFlag,
} from './statusEffects'
import type { StatusDeps } from './statusEffects'
// Both moved to moveTargetFlags.ts so accuracyBridge.ts can reach
// getBattlerBattleMoveTargetFlags without closing an
// accuracyBridge -> moveEnd -> turn -> accuracyBridge runtime cycle. Re-exported
// below the import block so preempt.ts and cycle92FollowUps.test.ts keep their
// import paths.
import { getBattlerBattleMoveTargetFlags, isMegaLauncherBoostedMove } from './moveTargetFlags'
import {
  B_MSG_DEFENDER_STAT_FELL,
  MOVE_EFFECT_AFFECTS_USER,
  MOVE_EFFECT_CERTAIN,
  STAT_BUFF_ALLOW_PTR,
  STAT_BUFF_DONT_SET_BUFFERS,
  STAT_BUFF_NOT_PROTECT_AFFECTED,
  STAT_BUFF_UPDATE_MOVE_EFFECT,
  attackerHasMoldBreakerActive,
  battlerHasSimAbility,
  changeStatBuffs,
  changeStatBuffsImplicit,
  consumeHeldItem,
  dispatchOnStatLowered,
  getHighestAttackingStatId,
  isSimAbilitySuppressed,
  isUnnerveAbilityOnOpposingSide,
  runReactiveAbilityEffects,
} from './statBuffs'
import { benefitsFromStatBuffs, isBattlerWeatherAffected } from './statBuffs'
import type { StatChangeOutcome, StatusAppliedOutcome, TurnLoopDeps } from './turn'
import { ProtectType, applyDamage, buildTurnOrderContext, getMoveTarget, handleProtectLikeMoveEnd, isAbilityAliveOnOpposingSide, isBattlerAlive, isBattlerProtected } from './turn'
import type { SimDataContext, SimMoveData } from './dataContext'
import { CONFUSE_BERRY_FLAVORS, flavorRelationByNature } from './dataContext'
import {
  applySwitchInAbilities,
  checkAndSetOncePerTurnAbility,
  disableSwitchInAbility,
  getOncePerTurnAbilityCounter,
  getSingleUseAbilityCounter,
  setOncePerTurnAbilityCounter,
  setSingleUseAbilityCounter,
  tryChangeBattleTerrain,
  tryChangeBattleWeather,
} from './switchInAbility'
import { dispatchOnTerrainChange, dispatchOnWeatherChange } from './onWeather'
import { HP_TRANSFORMATIONS, apeShiftHandler, changeBattlerForm } from './formChange'
import { TOTAL_SPEED_PRIMARY, getBattlerTotalSpeedStat, getFastestBattler } from './turnOrder'
import { attackPreModify, calculateBattleStat, defensePreModify, spAttackPreModify, spDefensePreModify } from '../battleStat'
import { TYPE_NAME_BY_ID, TYPE_ROCK_ID } from './hazards'
import {
  canBattlerSwitch,
  consumeBerryWithOverride,
  doesBattlerHaveAbilityShield,
  hasAbilityIgnoringSuppression,
  tryScheduleSwitch,
  updateAbilityStateForNewAbility,
} from './moveEffects'
import { countUsablePartyMons, PERSISTENT_OR_UNSUPPRESSABLE_ABILITIES } from './ai/aiAbilityHelpers'

export { getBattlerBattleMoveTargetFlags, isMegaLauncherBoostedMove }

// ---------------------------------------------------------------------------
// Pinned Ability Lists (derived strictly from abilityHooks.json)
// ---------------------------------------------------------------------------

// Quoted grep: grep -o '.\{1,50\}"noRecoil".\{1,50\}' data/v2.65beta/abilityHooks.json
// Matches ABILITY_BRUTEFORCE, ABILITY_ROCK_HEAD, ABILITY_STEEL_BARREL
export const NO_RECOIL_ABILITIES = new Set([
  'ABILITY_BRUTEFORCE',
  'ABILITY_ROCK_HEAD',
  'ABILITY_STEEL_BARREL',
])

// Quoted grep: grep -o '.\{1,50\}"halfRecoil".\{1,50\}' data/v2.65beta/abilityHooks.json
// Matches ABILITY_DAREDEVIL, ABILITY_LIMBER
export const HALF_RECOIL_ABILITIES = new Set([
  'ABILITY_DAREDEVIL',
  'ABILITY_LIMBER',
])

// Quoted grep: grep -oP '"onDefender".+?"id":"\KABILITY_[A-Z0-9_]+' data/v2.65beta/abilityHooks.json
export const ON_DEFENDER_ABILITIES = new Set([
  'ABILITY_AFTERMATH',
  'ABILITY_ANGER_POINT',
  'ABILITY_ANGER_SHELL',
  'ABILITY_APE_SHIFT',
  'ABILITY_ARC_FLASH',
  'ABILITY_ATOMIC_BURST',
  'ABILITY_BALLOON_BLITZ',
  'ABILITY_BALLOON_BOMBER',
  'ABILITY_BERSERK',
  'ABILITY_BERSERKER_RAGE',
  'ABILITY_BLIGHT_SCALE',
  'ABILITY_BLOOD_STAIN',
  'ABILITY_BRAIN_OVERLOAD',
  'ABILITY_CHILLING_PELLETS',
  'ABILITY_CHUCKSTER',
  'ABILITY_COLD_REBOUND',
  'ABILITY_COTTON_DOWN',
  'ABILITY_CRISPY_CREAM',
  'ABILITY_CROWNED_SHIELD',
  'ABILITY_CROWNED_SWORD',
  'ABILITY_CRYO_ARCHITECT',
  'ABILITY_CRYO_PROFICIENCY',
  'ABILITY_CURSED_BODY',
  'ABILITY_CUTE_CHARM',
  'ABILITY_DAMP',
  'ABILITY_DAYBREAK',
  'ABILITY_DEFLECT',
  'ABILITY_DOUBLE_IRON_BARBS',
  'ABILITY_DRAGONFRUIT',
  'ABILITY_DRAKELP_HEAD',
  'ABILITY_DROP_BLOCKS',
  'ABILITY_EFFECT_SPORE',
  'ABILITY_ELECTROMORPHOSIS',
  'ABILITY_EMERGENCY_EXIT',
  'ABILITY_FARADAY_CAGE',
  'ABILITY_FLAME_BODY',
  'ABILITY_FLAMMABLE_COAT',
  'ABILITY_FOG_MACHINE',
  'ABILITY_FORTITUDE',
  'ABILITY_FRAGRANT_DAZE',
  'ABILITY_FREEZING_POINT',
  'ABILITY_FURNACE',
  'ABILITY_GOING_BERSERK',
  'ABILITY_GOOEY',
  'ABILITY_GUILT_TRIP',
  'ABILITY_GULP_MISSILE',
  'ABILITY_HAUNTED_SPIRIT',
  'ABILITY_HYPNOTIC_TOUCH',
  'ABILITY_ICE_DOWNFALL',
  'ABILITY_ILLUSION',
  'ABILITY_ILL_WILL',
  'ABILITY_INFLATABLE',
  'ABILITY_INNARDS_OUT',
  'ABILITY_IRON_BARBS',
  'ABILITY_ITCHY_DEFENSE',
  'ABILITY_LINGERING_AROMA',
  'ABILITY_LOOSE_QUILLS',
  'ABILITY_LOOSE_ROCKS',
  'ABILITY_LOOSE_THORNS',
  'ABILITY_MAGICAL_DUST',
  'ABILITY_MALODOR',
  'ABILITY_MASSIVE_PELT',
  'ABILITY_MENACING_SITUATION',
  'ABILITY_MOUSTACHE',
  'ABILITY_MUCUS_MEMBRANE',
  'ABILITY_MUMMY',
  'ABILITY_NO_TURNING_BACK',
  'ABILITY_PARRY',
  'ABILITY_PATCHWORK',
  'ABILITY_PERISH_BODY',
  'ABILITY_PETAL_SHIELD',
  'ABILITY_POISON_POINT',
  'ABILITY_POISON_QUILLS',
  'ABILITY_POISON_TOUCH',
  'ABILITY_POWER_LEAK',
  'ABILITY_PRIM_AND_PROPER',
  'ABILITY_PURE_LOVE',
  'ABILITY_RAGE_POINT',
  'ABILITY_RATTLED',
  'ABILITY_RESILIENCE',
  'ABILITY_RESTRAINING_ORDER',
  'ABILITY_ROUGH_SKIN',
  'ABILITY_SAND_SPIT',
  'ABILITY_SCARECROW',
  'ABILITY_SCRAPYARD',
  'ABILITY_SEED_SOWER',
  'ABILITY_SHATTERED_ARMOR',
  'ABILITY_SLIME_MOLD',
  'ABILITY_SMOLDERING_WOOD',
  'ABILITY_SNAP_TRAP_WHEN_HIT',
  'ABILITY_SOUL_LINKER',
  'ABILITY_SPIKE_ARMOR',
  'ABILITY_SPITEFUL',
  'ABILITY_STAMINA',
  'ABILITY_STATIC',
  'ABILITY_STEAM_ENGINE',
  'ABILITY_STRIKEOUT',
  'ABILITY_SUPERSWEET_SYRUP',
  'ABILITY_SUPER_HOT_GOO',
  'ABILITY_TALON_TRAP',
  'ABILITY_TANGLING_HAIR',
  'ABILITY_TENDER_AFFECTION',
  'ABILITY_THERMAL_ENTROPY',
  'ABILITY_THERMAL_EXCHANGE',
  'ABILITY_TIPPING_POINT',
  'ABILITY_TOXIC_DEBRIS',
  'ABILITY_TOXIC_SHELL',
  'ABILITY_ULTRA_INSTINCT',
  'ABILITY_UNLOCKED_POTENTIAL',
  'ABILITY_UNSTABLE_CORE',
  'ABILITY_VENGEFUL_SPIRIT',
  'ABILITY_VENOM_CROWN',
  'ABILITY_VICTORY_BOMB',
  'ABILITY_VOODOO_POWER',
  'ABILITY_WANDERING_SPIRIT',
  'ABILITY_WATER_COMPACTION',
  'ABILITY_WEAK_ARMOR',
  'ABILITY_WHITE_NOISE',
  'ABILITY_WIMP_OUT',
  'ABILITY_WIND_CHIMES',
  'ABILITY_WIND_POWER',
  'ABILITY_WOODLAND_CURSE',
])

// Quoted grep: grep -oP '"onAttacker".+?"id":"\KABILITY_[A-Z0-9_]+' data/v2.65beta/abilityHooks.json
export const ON_ATTACKER_ABILITIES = new Set([
  'ABILITY_ABSORBANT',
  'ABILITY_AFTERMATH',
  'ABILITY_AFTERSHOCK',
  'ABILITY_ANGELS_WRATH',
  'ABILITY_ARCHMAGE',
  'ABILITY_ARC_FLASH',
  'ABILITY_ASSASSINS_TOOLS',
  'ABILITY_ATOMIC_BURST',
  'ABILITY_BACKFLIP',
  'ABILITY_BEAUTIFUL_MUSIC',
  'ABILITY_BLADE_DANCE',
  'ABILITY_BLIGHT_SCALE',
  'ABILITY_BLOOD_STAIN',
  'ABILITY_BREAK_IT_DOWN',
  'ABILITY_CHAINSAW',
  'ABILITY_CHUNKY_BASS_LINE',
  'ABILITY_CRUSHING_JAW',
  'ABILITY_CRYO_PROFICIENCY',
  'ABILITY_CURRENT_CRASH',
  'ABILITY_CUTE_CHARM',
  'ABILITY_DAMP',
  'ABILITY_DAREDEVIL',
  'ABILITY_DAYBREAK',
  'ABILITY_DEAD_POWER',
  'ABILITY_DEEP_CUTS',
  'ABILITY_DEMOLITIONIST',
  'ABILITY_DENTING_BLOWS',
  'ABILITY_DEVIATE',
  'ABILITY_ELEMENTAL_CHARGE',
  'ABILITY_EMANATE',
  'ABILITY_ENERGY_SIPHON',
  'ABILITY_ENERGY_TAP',
  'ABILITY_ENLIGHTENED',
  'ABILITY_ENVENOM',
  'ABILITY_FEARMONGER',
  'ABILITY_FERTILIZE',
  'ABILITY_FIRES_WRATH',
  'ABILITY_FIRE_ASPECT',
  'ABILITY_FLAME_BODY',
  'ABILITY_FLAMING_JAWS',
  'ABILITY_FLAMING_MAW',
  'ABILITY_FORECAST',
  'ABILITY_FRAGRANT_DAZE',
  'ABILITY_FREEZING_POINT',
  'ABILITY_FROM_THE_SHADOWS',
  'ABILITY_FROSTMAW',
  'ABILITY_FROST_BURN',
  'ABILITY_FROST_DRAGON',
  'ABILITY_FUNGAL_INFECTION',
  'ABILITY_GALVANIZE',
  'ABILITY_GHOST_PEPPER',
  'ABILITY_GLACIAL_RAGE',
  'ABILITY_GRASS_FLUTE',
  'ABILITY_GRIP_PINCER',
  'ABILITY_GROWING_TOOTH',
  'ABILITY_GULP_MISSILE',
  'ABILITY_HARDENED_SHEATH',
  'ABILITY_HAUNTING_FRENZY',
  'ABILITY_HIGH_TIDE',
  'ABILITY_HOLLOW_ICE_ZONE',
  'ABILITY_HOME_RUN',
  'ABILITY_HYDRATE',
  'ABILITY_HYDRO_CIRCUIT',
  'ABILITY_HYPNOTIC_TOUCH',
  'ABILITY_HYPNOTIC_TRANCE',
  'ABILITY_ICICLE_FIST',
  'ABILITY_ILLUMINATE',
  'ABILITY_IMMOLATE',
  'ABILITY_IMPALER',
  'ABILITY_INTOXICATE',
  'ABILITY_KNOW_YOUR_PLACE',
  'ABILITY_KOMODO',
  'ABILITY_LASER_DRILL',
  'ABILITY_LEAD_CLAWS',
  'ABILITY_LIGHT_SABER',
  'ABILITY_LOUD_BANG',
  'ABILITY_LUNAR_WRATH',
  'ABILITY_MAGICAL_DUST',
  'ABILITY_MENACING_SITUATION',
  'ABILITY_MINERALIZE',
  'ABILITY_MOB_BOSS',
  'ABILITY_MOLTEN_BLADES',
  'ABILITY_MOLTEN_COAT',
  'ABILITY_PAINT_SHOT',
  'ABILITY_PIERCING_SOLO',
  'ABILITY_PINNACLE_BLADE',
  'ABILITY_PIXILATE',
  'ABILITY_POISON_POINT',
  'ABILITY_POISON_QUILLS',
  'ABILITY_POISON_TOUCH',
  'ABILITY_POWER_OUTAGE',
  'ABILITY_PURE_LOVE',
  'ABILITY_PURPLE_HAZE',
  'ABILITY_PYRO_SHELLS',
  'ABILITY_RADIO_JAM',
  'ABILITY_RAZOR_SHARP',
  'ABILITY_REFRIGERATE',
  'ABILITY_RESONANCE',
  'ABILITY_SERPENT_BIND',
  'ABILITY_SHARP_TALONS',
  'ABILITY_SHIELDS_DOWN',
  'ABILITY_SHOCKING_JAWS',
  'ABILITY_SHOCKING_MAW',
  'ABILITY_SINISTER_CLAWS',
  'ABILITY_SLUDGE_SPIT',
  'ABILITY_SLUDGY_MIX',
  'ABILITY_SMOLDERING_WOOD',
  'ABILITY_SOLAR_FLARE',
  'ABILITY_SOLENOGLYPHS',
  'ABILITY_SOUL_LINKER',
  'ABILITY_SPECTRALIZE',
  'ABILITY_SPECTRAL_SHROUD',
  'ABILITY_SPIKE_ARMOR',
  'ABILITY_SPINNING_TOP',
  'ABILITY_STATIC',
  'ABILITY_STENCH',
  'ABILITY_STRIKER_PIXILATE',
  'ABILITY_STUN_SHOCK',
  'ABILITY_SUPER_HOT_GOO',
  'ABILITY_TALON_TRAP',
  'ABILITY_TANGLED_TAILS',
  'ABILITY_TEMPORAL_RUPTURE',
  'ABILITY_TENDER_AFFECTION',
  'ABILITY_TENTALOCK',
  'ABILITY_THUNDERCALL',
  'ABILITY_THUNDER_CLOUDS',
  'ABILITY_TOXIC_CHAIN',
  'ABILITY_TOXIC_SHELL',
  'ABILITY_TO_THE_BONE',
  'ABILITY_TWO_STEP',
  'ABILITY_UNICORN',
  'ABILITY_VENOBLAZE_PINCERS',
  'ABILITY_VENOM_CROWN',
  'ABILITY_VIRUS',
  'ABILITY_VITALITY_STRIKE',
  'ABILITY_VITAL_SPIRIT',
  'ABILITY_VOLCANO_RAGE',
  'ABILITY_WHIPLASH',
  'ABILITY_WHITE_NOISE',
  'ABILITY_WINGS_OF_PESTILENCE',
  'ABILITY_WOODLAND_CURSE',
  'ABILITY_WORLD_SERPENT',
  'ABILITY_WRESTLE_SHOWMAN',
  'ABILITY_YUKI_ONNA',
])

// Quoted grep: grep -oP '"onBattlerFaints".+?"id":"\KABILITY_[A-Z0-9_]+' data/v2.65beta/abilityHooks.json
// Dispatched by dispatchOnBattlerFaints; the stat-raise subset (KO_STAT_RAISES), Soul Eater / Predator (KO_SOUL_EATER_ABILITIES),
// Jaws of Carnage (KO_JAWS_OF_CARNAGE_ABILITIES), and Pretentious (KO_CRIT_BOOST_ABILITIES) are ported; the rest gap when applicable.
export const ON_BATTLER_FAINTS_ABILITIES = new Set([
  'ABILITY_ADRENALINE_RUSH',
  'ABILITY_APEX_PREDATOR',
  'ABILITY_AS_ONE_ICE_RIDER',
  'ABILITY_AS_ONE_SHADOW_RIDER',
  'ABILITY_BANDIT',
  'ABILITY_BATTLE_BOND',
  'ABILITY_BEAST_BOOST',
  'ABILITY_BERSERKER_RAGE',
  'ABILITY_BLOODLUST',
  'ABILITY_BLOOD_BATH',
  'ABILITY_BREEZY_NEIGH',
  'ABILITY_CHILLING_NEIGH',
  'ABILITY_CHOKEHOLD',
  'ABILITY_COMMANDER',
  'ABILITY_CROWNED_KING',
  'ABILITY_CRYOSTASIS',
  'ABILITY_DRAGONS_RITUAL',
  'ABILITY_DRAKE_OF_RAGE',
  'ABILITY_EDGELORD',
  'ABILITY_ENERGIZED',
  'ABILITY_ENTRANCE',
  'ABILITY_FORSAKEN_HEART',
  'ABILITY_FROSTBIND',
  'ABILITY_GHOST_FRENZY',
  'ABILITY_GOING_BERSERK',
  'ABILITY_GRIM_NEIGH',
  'ABILITY_HAUNTING_FRENZY',
  'ABILITY_HEMOTOXIN',
  'ABILITY_HUBRIS',
  'ABILITY_HUNGRY_MAWS',
  'ABILITY_HUNTERS_HORN',
  'ABILITY_HYDRA',
  'ABILITY_JAWS_OF_CARNAGE',
  'ABILITY_LOOTER',
  'ABILITY_MAGMA_EATER',
  'ABILITY_MASTER_HAND',
  'ABILITY_MOXIE',
  'ABILITY_NEUROTOXIN',
  'ABILITY_POISON_PUPPETEER',
  'ABILITY_POWER_OF_ALCHEMY',
  'ABILITY_PREDATOR',
  'ABILITY_PRETENTIOUS',
  'ABILITY_QIGONG',
  'ABILITY_RAGING_GODDESS',
  'ABILITY_RAMPAGE',
  'ABILITY_RECEIVER',
  'ABILITY_SCAVENGER',
  'ABILITY_SET_ABLAZE',
  'ABILITY_SIDEWINDER',
  'ABILITY_SOUL_DEVOURER',
  'ABILITY_SOUL_EATER',
  'ABILITY_SOUL_HEART',
  'ABILITY_STRIKEOUT',
  'ABILITY_SUPER_STRAIN',
  'ABILITY_WAY_OF_SWIFTNESS',
])

// ---------------------------------------------------------------------------
// Pinned Move Behavior Recoil Fractions
// ---------------------------------------------------------------------------

// Quoted grep: grep -o '.\{1,40\}"recoilFraction":[1-9].\{1,40\}' data/v2.65beta/moveBehaviors.json
// Matches EFFECT_RECOIL_25: 4, EFFECT_RECOIL_33: 3, EFFECT_RECOIL_50: 2, EFFECT_FLINCH_RECOIL_33: 3, EFFECT_FLINCH_RECOIL_50: 2
export const RECOIL_FRACTIONS: Record<string, number> = {
  EFFECT_RECOIL_25: 4,
  EFFECT_RECOIL_33: 3,
  EFFECT_RECOIL_50: 2,
  EFFECT_FLINCH_RECOIL_33: 3,
  EFFECT_FLINCH_RECOIL_50: 2,
}

// grep onRecoil hooks in data/v2.65beta/abilityHooks.json (MOVEEND_RECOIL's ON_ABILITY onRecoil, :4483-4490)
export const ON_RECOIL_ABILITIES = [
  'ABILITY_DOOM_BLAST',
  'ABILITY_DUAL_SHADOW',
  'ABILITY_ELECTRIC_BURST',
  'ABILITY_INFERNAL_RAGE',
  'ABILITY_SUPER_STRAIN',
]

// The move types each ON_RECOIL ability's onRecoil(100, battler, moveType) answers non-zero for; null = every type.
// Read by IsRecklessBoosted (src/abilities.cc:463-470) and by MOVEEND_RECOIL's onRecoil block
// (battle_script_commands.c:4482-4490). Doom Blast :9297, Dual Shadow :9569, Electric Burst :4337, Infernal Rage :5474, Super Strain :6317.
const ON_RECOIL_TYPES: Record<string, readonly string[] | null> = {
  ABILITY_DOOM_BLAST: ['DARK'],
  ABILITY_DUAL_SHADOW: ['ELECTRIC', 'DARK'],
  ABILITY_ELECTRIC_BURST: ['ELECTRIC'],
  ABILITY_INFERNAL_RAGE: ['FIRE'],
  ABILITY_SUPER_STRAIN: null,
}

// Each ON_RECOIL ability's damage divisor: the hook returns max(floor(damage / divisor), 1).
// Same C lines as ON_RECOIL_TYPES (Doom Blast :9297, Dual Shadow :9569, Electric Burst :4337, Infernal Rage :5474, Super Strain :6317).
const ON_RECOIL_DIVISORS: Record<string, number> = {
  ABILITY_DOOM_BLAST: 20,
  ABILITY_DUAL_SHADOW: 10,
  ABILITY_ELECTRIC_BURST: 20,
  ABILITY_INFERNAL_RAGE: 20,
  ABILITY_SUPER_STRAIN: 4,
}

// Target items in ITEMEFFECT_TARGET (battle_util.c:6126-6250) other than Rocky Helmet
const TARGET_ITEM_EFFECTS = new Set([
  'HOLD_EFFECT_RED_CARD',
  'HOLD_EFFECT_EJECT_BUTTON',
  'HOLD_EFFECT_SNOWBALL',
  'HOLD_EFFECT_LUMINOUS_MOSS',
  'HOLD_EFFECT_CELL_BATTERY',
  'HOLD_EFFECT_ABSORB_BULB',
  'HOLD_EFFECT_KEE_BERRY',
  'HOLD_EFFECT_MARANGA_BERRY',
  'HOLD_EFFECT_JABOCA_BERRY',
  'HOLD_EFFECT_ROWAP_BERRY',
])

// Move effects handled in MOVEEND_MOVE_EFFECTS2 (battle_script_commands.c:4633-4655)
const MOVE_EFFECTS2 = new Set([
  'EFFECT_MAKE_IT_RAIN',
  'EFFECT_BURN_UP',
  'EFFECT_SCALE_SHOT',
  'EFFECT_WYRM_WIND',
])

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * IsMoveMakingContact, src/battle_util.c:6554-6569. The Shell Side Arm swapped-category
 * branch (:6556) is not modelled; Shell Side Arm only counts as contact via its own flag.
 */
export function isMoveMakingContact(
  moveData: SimMoveData | undefined,
  attacker: BattlerState,
  attackerHoldEffect: string | null,
): boolean {
  if (!moveData?.flags?.contact) {
    return false
  }
  if (battlerHasAbility(attacker.mon.abilities, 'ABILITY_LONG_REACH', () => false)) {
    return false
  }
  if (attackerHoldEffect === 'HOLD_EFFECT_PROTECTIVE_PADS') {
    return false
  }
  if (attackerHoldEffect === 'HOLD_EFFECT_PUNCHING_GLOVE') {
    // The full grant scan needs the move's real types, not just the caller's
    // TYPE_NORMAL dummy: MMA/Reverbate read the declared type and Brawling Wyvern
    // the resolved one (src/abilities.cc:9901/10657/7607).
    const declaredMoveType = moveData.type ? moveData.type.replace(/^TYPE_/, '') : 'NORMAL'
    const resolvedMoveType = resolveEffectiveMoveType(attacker.mon.abilities, moveData.id, declaredMoveType, moveData.flags ?? {}).moveType
    if (isIronFistBoosted(attacker.mon.abilities, moveData.flags, moveData.split ?? 'STATUS', declaredMoveType, resolvedMoveType)) {
      return false
    }
  }
  return true
}

/**
 * GetRecoilFraction, MoveRecoilGenerator.kt:14-20 / battle_script_commands.c:4474.
 * Returns denominator of damage (e.g. 4 for 1/4 recoil, 3 for 1/3, 2 for 1/2),
 * or 0 if move has no recoil.
 */
export function getRecoilFraction(
  effect: string | null | undefined,
  moveBehaviors?: MoveBehaviors,
  customBehavior?: MoveBehaviorEntry | null,
): number {
  if (typeof customBehavior?.attack?.recoilFraction === 'number' && customBehavior.attack.recoilFraction > 0) {
    return customBehavior.attack.recoilFraction
  }
  if (!effect) return 0
  const fromBehavior = moveBehaviors?.[effect]?.attack?.recoilFraction
  if (typeof fromBehavior === 'number' && fromBehavior > 0) {
    return fromBehavior
  }
  return RECOIL_FRACTIONS[effect] ?? 0
}

/**
 * GET_MOVE_TYPE(gCurrentMove, moveType) as Cmd_moveend reads it
 * (src/battle_script_commands.c:4328): include/battle.h:735-741 returns the RESOLVED
 * type held in gBattleStruct->dynamicMoveType, which SetTypeBeforeUsingMove wrote from
 * GetMoveTypeInternal's full switch (src/battle_main.c:5093-5204, :5231-5253) --
 * Weather Ball, Hidden Power, Terrain Pulse, Judgment/Plate, Natural Gift, Fling gem,
 * Revelation Dance/Spit Up, Synchronoise/Ivy Cudgel, Ion Deluge/Electrify/Plasma Fists
 * and the onMoveType ("-ate") abilities. The damage resolver's `moveType` is that same
 * resolution; `resolveEffectiveMoveType` (onMoveType only) is the fallback for a
 * resolver with no type engine behind it (test doubles and stubs).
 */
function resolveMoveEndEffectiveType(
  state: BattleState,
  attackerId: number,
  targetId: number,
  moveId: string,
  moveData: SimMoveData | undefined,
  deps: TurnLoopDeps,
  unmodelled: string[],
  capturedType?: string | null,
): string | null {
  // The damage step already reported the type Cmd_damagecalc wrote into
  // gBattleStruct->dynamicMoveType (battle_script_commands.c:1606-1612); that stored value is
  // what Cmd_moveend's GET_MOVE_TYPE (:4328) reads. Use it rather than resolving again from
  // post-hit state (the berry is spent, an on-hit ability may have changed the weather or the
  // ability slots, and a type2 move's pick is not what resolveMoveType alone returns).
  if (capturedType != null && capturedType !== '') {
    return capturedType.replace(/^TYPE_/, '')
  }
  // No damage step reported a type (an absorb or miss skips Cmd_damagecalc): the C leaves
  // dynamicMoveType at its pre-move value, which deps.damage.moveType approximates.
  if (deps.damage.moveType) {
    const resolved = deps.damage.moveType(state, attackerId, targetId, moveId)
    unmodelled.push(...resolved.unmodelled)
    return resolved.moveType === null ? null : resolved.moveType.replace(/^TYPE_/, '')
  }
  const attacker = state.battlers[attackerId]
  const rawType = moveData?.type ? (moveData.type.startsWith('TYPE_') ? moveData.type.slice(5) : moveData.type) : null
  if (!attacker || !rawType) return null
  return resolveEffectiveMoveType(attacker.mon.abilities, moveId, rawType, moveData?.flags ?? {}).moveType
}

function battlerHasNoRecoil(battler: BattlerState): boolean {
  if (abilitySlotsHaveFlag(battler.mon.abilities, 'noRecoil')) return true
  for (const ab of NO_RECOIL_ABILITIES) {
    if (battlerHasAbility(battler.mon.abilities, ab, () => false)) return true
  }
  return false
}

function battlerHasHalfRecoil(battler: BattlerState): boolean {
  if (abilitySlotsHaveFlag(battler.mon.abilities, 'halfRecoil')) return true
  for (const ab of HALF_RECOIL_ABILITIES) {
    if (battlerHasAbility(battler.mon.abilities, ab, () => false)) return true
  }
  return false
}

// ---------------------------------------------------------------------------
// MOVEEND_ABILITIES & MOVEEND_ABILITIES_ATTACKER Hook Implementations
// ---------------------------------------------------------------------------

// Quoted grep: grep -rn 'Impl<ABILITY_ROUGH_SKIN>' pipeline/.upstream/eliteredux-source/src/abilities.cc
// Matches: ABILITY_ROUGH_SKIN (:783), ABILITY_IRON_BARBS (:2263), ABILITY_DRAGONFRUIT (:11224), ABILITY_POISON_QUILLS (:10149)
// Plus ABILITY_DOUBLE_IRON_BARBS (:7324)
// Plus Static family: ABILITY_STATIC (:620), ABILITY_WHITE_NOISE (:8180)
// Plus Flame Body family: ABILITY_FLAME_BODY (:1136), ABILITY_SMOLDERING_WOOD (:4362), ABILITY_SUPER_HOT_GOO (:6103)
// Plus Poison Point family: ABILITY_POISON_POINT (:997), ABILITY_POISON_TOUCH (:2099), ABILITY_TOXIC_SHELL (:11534), ABILITY_VENOM_CROWN (:9518), ABILITY_BLIGHT_SCALE (:9525)
// Plus Effect Spore: ABILITY_EFFECT_SPORE (:818)
// Plus Gooey family: ABILITY_GOOEY (:2482), ABILITY_SLIME_MOLD (:2495), ABILITY_TANGLING_HAIR (:3053), ABILITY_MASSIVE_PELT (:11357), ABILITY_MUCUS_MEMBRANE (:11628)
// Plus Cycle 42 onDefender batch:
// - Stamina family: ABILITY_STAMINA (:2598), ABILITY_CROWNED_SHIELD (:6701), ABILITY_MOUSTACHE (:10949)
// - Weak Armor: ABILITY_WEAK_ARMOR (:1950)
// - Anger Point family: ABILITY_ANGER_POINT (:1461), ABILITY_CROWNED_SWORD (:6695), ABILITY_TIPPING_POINT (:6219), ABILITY_BERSERKER_RAGE (:6237), ABILITY_FORTITUDE (:6623), ABILITY_RAGE_POINT (:8784)
// - Berserk family: ABILITY_BERSERK (:2758), ABILITY_UNLOCKED_POTENTIAL (:8239), ABILITY_GOING_BERSERK (:12144)
// - Anger Shell: ABILITY_ANGER_SHELL (:7061)
// - Inflatable family: ABILITY_INFLATABLE (:3860), ABILITY_BALLOON_BLITZ (:9282), ABILITY_BALLOON_BOMBER (:7761)
// - Toxic Debris: ABILITY_TOXIC_DEBRIS (:5060)
// - Scrapyard family: ABILITY_SCRAPYARD (:5043), ABILITY_LOOSE_QUILLS (:5056), ABILITY_SHATTERED_ARMOR (:12285), ABILITY_LOOSE_ROCKS (:5104)
// - Cute Charm family: ABILITY_CUTE_CHARM (:1217), ABILITY_TENDER_AFFECTION (:10008), ABILITY_PRIM_AND_PROPER (:6311), ABILITY_PURE_LOVE (:6537)
// - Damp: ABILITY_DAMP (:578)
// - Furnace: ABILITY_FURNACE (:5797)
// - Guilt Trip: ABILITY_GUILT_TRIP (:7108)
// - Haunted Spirit family: ABILITY_HAUNTED_SPIRIT (:4321), ABILITY_VENGEFUL_SPIRIT (:7189)
// - Ill Will: ABILITY_ILL_WILL (:7278)
// - Itchy Defense: ABILITY_ITCHY_DEFENSE (:6154)
// - Sand Spit: ABILITY_SAND_SPIT (:3317)
// - Seed Sower: ABILITY_SEED_SOWER (:6859)
// - Wind Power: ABILITY_WIND_POWER (:7032)
// - Cotton Down family: ABILITY_COTTON_DOWN (:3242), ABILITY_SCARECROW (:9982)
// - Cursed Body: ABILITY_CURSED_BODY (:1910)
// - Justified-style defender stat raises: ABILITY_RATTLED (:2213), ABILITY_WATER_COMPACTION (:2650), ABILITY_STEAM_ENGINE (:3291), ABILITY_THERMAL_EXCHANGE (:7339), ABILITY_THERMAL_ENTROPY (:12404)
// - Electromorphosis family: ABILITY_ELECTROMORPHOSIS (:5299), ABILITY_ATOMIC_BURST (:5313)
// - Cycle 88a: ABILITY_INNARDS_OUT (:2995), ABILITY_SPITEFUL (:6610), ABILITY_COLD_REBOUND (:4850), ABILITY_ICE_DOWNFALL (:7944),
//   ABILITY_SNAP_TRAP_WHEN_HIT (:6734), ABILITY_SUPERSWEET_SYRUP (:8957), ABILITY_DROP_BLOCKS (:10996), ABILITY_LOOSE_THORNS (:11042),
//   ABILITY_VOODOO_POWER (:6813), ABILITY_MUMMY (:2182), ABILITY_FLAMMABLE_COAT (:8320)
// - Cycle 88b: ABILITY_BRAIN_OVERLOAD (:11645), ABILITY_POWER_LEAK (:10916), ABILITY_CHILLING_PELLETS (:10700), ABILITY_FARADAY_CAGE (:9316),
//   ABILITY_PARRY (:5031), ABILITY_DEFLECT (:12536), ABILITY_FOG_MACHINE (:10979), ABILITY_CRISPY_CREAM (:10838), ABILITY_LINGERING_AROMA (:5826),
//   ABILITY_MALODOR (:9853), ABILITY_NO_TURNING_BACK (:8307), ABILITY_PERISH_BODY (:3469)
export const PORTED_DEFENDER_ABILITIES = new Set([
  'ABILITY_ROUGH_SKIN',
  'ABILITY_IRON_BARBS',
  'ABILITY_DRAGONFRUIT',
  'ABILITY_DRAKELP_HEAD', // Cycle 98 (:12055-12079)
  'ABILITY_DOUBLE_IRON_BARBS',
  'ABILITY_POISON_QUILLS',
  'ABILITY_STATIC',
  'ABILITY_WHITE_NOISE',
  'ABILITY_FLAME_BODY',
  'ABILITY_SMOLDERING_WOOD',
  'ABILITY_SUPER_HOT_GOO',
  'ABILITY_POISON_POINT',
  'ABILITY_POISON_TOUCH',
  'ABILITY_TOXIC_SHELL',
  'ABILITY_VENOM_CROWN',
  'ABILITY_BLIGHT_SCALE',
  'ABILITY_EFFECT_SPORE',
  'ABILITY_GOOEY',
  'ABILITY_SLIME_MOLD',
  'ABILITY_TANGLING_HAIR',
  'ABILITY_MASSIVE_PELT',
  'ABILITY_MUCUS_MEMBRANE',
  'ABILITY_STAMINA',
  'ABILITY_CROWNED_SHIELD',
  'ABILITY_MOUSTACHE',
  'ABILITY_WEAK_ARMOR',
  'ABILITY_ANGER_POINT',
  'ABILITY_CROWNED_SWORD',
  'ABILITY_TIPPING_POINT',
  'ABILITY_BERSERKER_RAGE',
  'ABILITY_FORTITUDE',
  'ABILITY_RAGE_POINT',
  'ABILITY_BERSERK',
  'ABILITY_UNLOCKED_POTENTIAL',
  'ABILITY_GOING_BERSERK',
  'ABILITY_ANGER_SHELL',
  'ABILITY_APE_SHIFT', // Cycle 108 (onDefender :9063; onEntry/onEndTurn are form-change hooks)
  'ABILITY_INFLATABLE',
  'ABILITY_BALLOON_BLITZ',
  'ABILITY_BALLOON_BOMBER',
  'ABILITY_TOXIC_DEBRIS',
  'ABILITY_SCRAPYARD',
  'ABILITY_LOOSE_QUILLS',
  'ABILITY_SHATTERED_ARMOR',
  'ABILITY_LOOSE_ROCKS',
  'ABILITY_CUTE_CHARM',
  'ABILITY_TENDER_AFFECTION',
  'ABILITY_PRIM_AND_PROPER',
  'ABILITY_PURE_LOVE',
  'ABILITY_DAMP',
  'ABILITY_FURNACE',
  'ABILITY_GUILT_TRIP',
  'ABILITY_HAUNTED_SPIRIT',
  'ABILITY_VENGEFUL_SPIRIT',
  'ABILITY_ILLUSION',
  'ABILITY_ILL_WILL',
  'ABILITY_ITCHY_DEFENSE',
  'ABILITY_SAND_SPIT',
  'ABILITY_SEED_SOWER',
  'ABILITY_WIND_POWER',
  'ABILITY_COTTON_DOWN',
  'ABILITY_SCARECROW',
  'ABILITY_CURSED_BODY',
  'ABILITY_RATTLED',
  'ABILITY_WATER_COMPACTION',
  'ABILITY_STEAM_ENGINE',
  'ABILITY_THERMAL_EXCHANGE',
  'ABILITY_THERMAL_ENTROPY',
  'ABILITY_ELECTROMORPHOSIS',
  'ABILITY_ATOMIC_BURST',
  'ABILITY_INNARDS_OUT',
  'ABILITY_SPITEFUL',
  'ABILITY_COLD_REBOUND',
  'ABILITY_ICE_DOWNFALL',
  'ABILITY_SNAP_TRAP_WHEN_HIT',
  'ABILITY_SUPERSWEET_SYRUP',
  'ABILITY_DROP_BLOCKS',
  'ABILITY_LOOSE_THORNS',
  'ABILITY_VOODOO_POWER',
  'ABILITY_MUMMY',
  'ABILITY_FLAMMABLE_COAT',
  'ABILITY_BRAIN_OVERLOAD',
  'ABILITY_POWER_LEAK',
  'ABILITY_CHILLING_PELLETS',
  'ABILITY_FARADAY_CAGE',
  'ABILITY_PARRY',
  'ABILITY_DEFLECT',
  'ABILITY_FOG_MACHINE',
  'ABILITY_CRISPY_CREAM',
  'ABILITY_LINGERING_AROMA',
  'ABILITY_MALODOR',
  'ABILITY_NO_TURNING_BACK',
  'ABILITY_PERISH_BODY',
  'ABILITY_FREEZING_POINT',
  'ABILITY_CRYO_PROFICIENCY',
  'ABILITY_RESILIENCE',
  'ABILITY_ULTRA_INSTINCT',
  'ABILITY_UNSTABLE_CORE',
  'ABILITY_VICTORY_BOMB',
  'ABILITY_WANDERING_SPIRIT',
  'ABILITY_WIND_CHIMES',
  'ABILITY_SPIKE_ARMOR',
  'ABILITY_MAGICAL_DUST',
  'ABILITY_FRAGRANT_DAZE',
  'ABILITY_HYPNOTIC_TOUCH',
  'ABILITY_STRIKEOUT', // Cycle 89b (:11143-11155)
  'ABILITY_SOUL_LINKER', // Cycle 96 onDefender half (abilities.cc:4273-4285)
  'ABILITY_CHUCKSTER', // Cycle 98b (:10438-10463, schedules the attacker's switch)
  'ABILITY_RESTRAINING_ORDER', // Cycle 98b (:8579-8597, drain sets the state and switches the attacker)
  'ABILITY_PETAL_SHIELD', // Cycle 108b (:12438-12446, own Defense -1 on every hit that passes the checks)
  // Cycle 109 defender halves
  'ABILITY_CRYO_ARCHITECT', // (:9602-9633, Water arms bit 1 / Ice raises Def, Atk +1 either way)
  'ABILITY_AFTERMATH', // (:1663-1670, UseOutOfTurnAttack Explosion/Outburst after the holder faints)
  'ABILITY_GULP_MISSILE', // (:3289-3301, revert form, attacker loses maxHP/4 + paralysis or Def -1)
  'ABILITY_TALON_TRAP', // ON_EITHER (:4713-4730), wraps the attacker on contact
  // Cycle 145 defender halves
  'ABILITY_ARC_FLASH', // (:8090-8098, 50% burn on the move's attacker via MOVE_EFFECT_AFFECTS_USER)
  'ABILITY_BLOOD_STAIN', // ON_EITHER (:8372-8385), replaces the contact attacker's ability
  'ABILITY_DAYBREAK', // ON_EITHER (:9193-9200), AbilityStatusEffectSafe burn on the attacker
  'ABILITY_EMERGENCY_EXIT', // (:2645-2647, reuses Wimp Out's onDefender)
  'ABILITY_MENACING_SITUATION', // ON_EITHER (:7904-7919), 30% Fear on the contact attacker
  'ABILITY_PATCHWORK', // (:8645-8655, curses the attacker the once-per-turn counter names)
  'ABILITY_WIMP_OUT', // (:2616-2643, schedules a self-switch once the holder crosses half HP)
  'ABILITY_WOODLAND_CURSE', // ON_EITHER (:9835-9846), adds TYPE_GRASS as the attacker's type3
])

// Quoted grep: ON_EITHER_ABILITY in pipeline/.upstream/eliteredux-source/src/abilities.cc
// and onAttacker hooks in pipeline/.upstream/eliteredux-source/src/abilities.cc & battle_script_commands.c:4828-4853
// Matches:
// - Static family: ABILITY_STATIC (:621), ABILITY_WHITE_NOISE (:8182)
// - Flame Body family: ABILITY_FLAME_BODY (:1137), ABILITY_SMOLDERING_WOOD (:4363), ABILITY_SUPER_HOT_GOO (:6104)
// - Poison Point family: ABILITY_POISON_POINT (:998), ABILITY_POISON_TOUCH (:2100), ABILITY_TOXIC_SHELL (:11535), ABILITY_VENOM_CROWN (:9519), ABILITY_BLIGHT_SCALE (:9526), ABILITY_POISON_QUILLS (:10147)
// - Cycle 43 onAttacker batch:
//   - Absorbant: ABILITY_ABSORBANT (:5397)
//   - Aftershock: ABILITY_AFTERSHOCK (:6350)
//   - Blade Dance: ABILITY_BLADE_DANCE (:9038)
//   - Cute Charm family: ABILITY_CUTE_CHARM (:1207), ABILITY_TENDER_AFFECTION (:10009), ABILITY_PURE_LOVE (:6536)
//   - Damp: ABILITY_DAMP (:564)
//   - Elemental Charge: ABILITY_ELEMENTAL_CHARGE (:5494)
//   - Envenom: ABILITY_ENVENOM (:10269)
//   - Flaming Jaws family: ABILITY_FLAMING_JAWS (:6668), ABILITY_FLAMING_MAW (:7766)
//   - Grip Pincer family: ABILITY_GRIP_PINCER (:4689), ABILITY_WORLD_SERPENT (:10250), ABILITY_SERPENT_BIND (:12007), ABILITY_TENTALOCK (:12080)
//   - Growing Tooth: ABILITY_GROWING_TOOTH (:3847)
//   - High Tide: ABILITY_HIGH_TIDE (:6472)
//   - Illuminate: ABILITY_ILLUMINATE (:912)
//   - Loud Bang: ABILITY_LOUD_BANG (:3898)
//   - Purple Haze: ABILITY_PURPLE_HAZE (:10280)
//   - Stench: ABILITY_STENCH (:484)
//   - Volcano Rage: ABILITY_VOLCANO_RAGE (:4840)
//   - Pickpocket: ABILITY_PICKPOCKET (battle_script_commands.c:4294, :4828-4853)
export const PORTED_ATTACKER_ABILITIES = new Set([
  'ABILITY_ABSORBANT',
  'ABILITY_AFTERMATH',
  'ABILITY_AFTERSHOCK',
  'ABILITY_ATOMIC_BURST',
  'ABILITY_BLADE_DANCE',
  'ABILITY_BLIGHT_SCALE',
  'ABILITY_CUTE_CHARM',
  'ABILITY_DAMP',
  'ABILITY_DEVIATE',
  'ABILITY_ELEMENTAL_CHARGE',
  'ABILITY_EMANATE',
  'ABILITY_ENERGY_TAP',
  'ABILITY_ENLIGHTENED',
  'ABILITY_ENVENOM',
  'ABILITY_FEARMONGER',
  'ABILITY_FERTILIZE',
  'ABILITY_FLAME_BODY',
  'ABILITY_FLAMING_JAWS',
  'ABILITY_FLAMING_MAW',
  'ABILITY_FREEZING_POINT',
  'ABILITY_GALVANIZE',
  'ABILITY_GRIP_PINCER',
  'ABILITY_GROWING_TOOTH',
  'ABILITY_HIGH_TIDE',
  'ABILITY_HYDRATE',
  'ABILITY_ILLUMINATE',
  'ABILITY_IMMOLATE',
  'ABILITY_INTOXICATE',
  'ABILITY_LEAD_CLAWS',
  'ABILITY_LOUD_BANG',
  'ABILITY_MENACING_SITUATION',
  'ABILITY_MINERALIZE',
  'ABILITY_MOB_BOSS',
  'ABILITY_MOLTEN_COAT',
  'ABILITY_PICKPOCKET',
  'ABILITY_PIXILATE',
  'ABILITY_POISON_POINT',
  'ABILITY_POISON_QUILLS',
  'ABILITY_POISON_TOUCH',
  'ABILITY_POWER_OUTAGE', // Cycle 98 (:12352-12371)
  'ABILITY_PURE_LOVE',
  'ABILITY_PURPLE_HAZE',
  'ABILITY_RAZOR_SHARP',
  'ABILITY_REFRIGERATE',
  'ABILITY_RESONANCE',
  'ABILITY_SERPENT_BIND',
  'ABILITY_SLUDGY_MIX',
  'ABILITY_SMOLDERING_WOOD',
  'ABILITY_SOLAR_FLARE',
  'ABILITY_SOLENOGLYPHS',
  'ABILITY_SPECTRALIZE',
  'ABILITY_STATIC',
  'ABILITY_STENCH',
  'ABILITY_STRIKER_PIXILATE',
  'ABILITY_SUPER_HOT_GOO',
  'ABILITY_TENDER_AFFECTION',
  'ABILITY_TENTALOCK',
  'ABILITY_TOXIC_SHELL',
  'ABILITY_TO_THE_BONE',
  'ABILITY_UNICORN',
  'ABILITY_VENOM_CROWN',
  'ABILITY_VITAL_SPIRIT',
  'ABILITY_VOLCANO_RAGE',
  'ABILITY_WHIPLASH',
  'ABILITY_WHITE_NOISE',
  'ABILITY_WORLD_SERPENT',
  'ABILITY_CRYO_PROFICIENCY',
  'ABILITY_SPIKE_ARMOR',
  'ABILITY_FRAGRANT_DAZE',
  'ABILITY_HYPNOTIC_TOUCH',
  'ABILITY_MAGICAL_DUST',
  'ABILITY_DEEP_CUTS',
  'ABILITY_BEAUTIFUL_MUSIC',
  'ABILITY_DEAD_POWER',
  'ABILITY_ASSASSINS_TOOLS',
  'ABILITY_CRUSHING_JAW',
  'ABILITY_CHAINSAW',
  'ABILITY_DENTING_BLOWS',
  'ABILITY_DAREDEVIL',
  'ABILITY_ARCHMAGE',
  'ABILITY_ANGELS_WRATH',
  'ABILITY_ENERGY_SIPHON',
  'ABILITY_FIRE_ASPECT',
  'ABILITY_FIRES_WRATH',
  'ABILITY_FROM_THE_SHADOWS',
  'ABILITY_FROSTMAW',
  'ABILITY_FUNGAL_INFECTION',
  'ABILITY_GHOST_PEPPER',
  'ABILITY_GRASS_FLUTE',
  'ABILITY_HARDENED_SHEATH',
  'ABILITY_HAUNTING_FRENZY',
  'ABILITY_BACKFLIP',
  'ABILITY_BREAK_IT_DOWN',
  'ABILITY_CHUNKY_BASS_LINE',
  'ABILITY_CURRENT_CRASH',
  'ABILITY_FORECAST',
  'ABILITY_FROST_BURN',
  'ABILITY_FROST_DRAGON',
  'ABILITY_GLACIAL_RAGE',
  'ABILITY_LUNAR_WRATH',
  'ABILITY_PYRO_SHELLS',
  'ABILITY_SLUDGE_SPIT',
  'ABILITY_THUNDERCALL',
  'ABILITY_THUNDER_CLOUDS',
  'ABILITY_TWO_STEP',
  // Cycle 95: Impaler (:10222-10232), Molten Blades (:7510-7520), Toxic Chain (:7698-7706), Komodo (:10262-10267, = Toxic Chain),
  // Pinnacle Blade (:8687-8720)
  'ABILITY_IMPALER',
  'ABILITY_MOLTEN_BLADES',
  'ABILITY_TOXIC_CHAIN',
  'ABILITY_KOMODO',
  'ABILITY_PINNACLE_BLADE',
  // Cycle 96: Soul Linker's onAttacker half (abilities.cc:4273-4285), Temporal Rupture (:10043-10067)
  'ABILITY_SOUL_LINKER',
  'ABILITY_TEMPORAL_RUPTURE',
  // Cycle 106: on-hit attacker status/heal batch -- Arc Flash (:8082-8090), Hypnotic Trance (:12593-12601),
  // Icicle Fist (:12500-12508), Laser Drill (:11007-11015), Piercing Solo (:8011-8019), Radio Jam (:7544-7552),
  // Sharp Talons (:11345-11353), Shocking Jaws (:5716-5724), Shocking Maw (:8822-8823), Stun Shock (:8917-8933),
  // Light Saber (:11021-11038), Hydro Circuit (:5368-5380).
  'ABILITY_ARC_FLASH',
  'ABILITY_HYPNOTIC_TRANCE',
  'ABILITY_ICICLE_FIST',
  'ABILITY_LASER_DRILL',
  'ABILITY_PIERCING_SOLO',
  'ABILITY_RADIO_JAM',
  'ABILITY_SHARP_TALONS',
  'ABILITY_SHOCKING_JAWS',
  'ABILITY_SHOCKING_MAW',
  'ABILITY_STUN_SHOCK',
  'ABILITY_LIGHT_SABER',
  'ABILITY_HYDRO_CIRCUIT',
  // Cycle 106b: second on-hit attacker batch -- Blood Stain (:8372-8386), Daybreak (:9193-9205),
  // Demolitionist (:7771-7785), Gulp Missile, onAttacker half (:3262-3288), Hollow Ice Zone (:12178-12198),
  // Home Run, onAttacker half (:11926-11985), Know Your Place (:9074-9085), Paint Shot (:10711-10725),
  // Shields Down, onAttacker half (:2680-2720), Sinister Claws (:12415-12429),
  // Spectral Shroud (:4883-4901, Spectralize's own onAttacker at :4866-4879), Spinning Top (:5116-5142).
  'ABILITY_BLOOD_STAIN',
  'ABILITY_DAYBREAK',
  'ABILITY_DEMOLITIONIST',
  'ABILITY_GULP_MISSILE',
  'ABILITY_HOLLOW_ICE_ZONE',
  'ABILITY_HOME_RUN',
  'ABILITY_KNOW_YOUR_PLACE',
  'ABILITY_PAINT_SHOT',
  'ABILITY_SHIELDS_DOWN',
  'ABILITY_SINISTER_CLAWS',
  'ABILITY_SPECTRAL_SHROUD',
  'ABILITY_SPINNING_TOP',
  // Cycle 106c: third on-hit attacker batch -- Tangled Tails, onAttacker half (= Know Your Place's lambda, :12001-12004),
  // Venoblaze Pincers (:8129-8146), Virus (:10907-10913), Vitality Strike (:8545-8556),
  // Wings of Pestilence (:11297-11313), Woodland Curse onAttacker (:9835-9845, ON_EITHER),
  // Wrestle Showman (:11716-11725), Yuki Onna onAttacker (:6425-6433).
  'ABILITY_TANGLED_TAILS',
  'ABILITY_VENOBLAZE_PINCERS',
  'ABILITY_VIRUS',
  'ABILITY_VITALITY_STRIKE',
  'ABILITY_WINGS_OF_PESTILENCE',
  'ABILITY_WOODLAND_CURSE',
  'ABILITY_WRESTLE_SHOWMAN',
  'ABILITY_YUKI_ONNA',
  // Cycle 109: Talon Trap, onAttacker half (ON_EITHER_ABILITY, abilities.cc:4713-4730, :54)
  'ABILITY_TALON_TRAP',
])

/** Cycle 92 attacker abilities whose onAttacker is AdjustFollowupMoveTarget + UseAttackerFollowUpMove. */
export const ATTACKER_FOLLOWUP_ABILITIES = new Set([
  'ABILITY_BACKFLIP',
  'ABILITY_BREAK_IT_DOWN',
  'ABILITY_CHUNKY_BASS_LINE',
  'ABILITY_CURRENT_CRASH',
  'ABILITY_FORECAST',
  'ABILITY_FROST_BURN',
  'ABILITY_FROST_DRAGON',
  'ABILITY_GLACIAL_RAGE',
  'ABILITY_LUNAR_WRATH',
  'ABILITY_PYRO_SHELLS',
  'ABILITY_SLUDGE_SPIT',
  'ABILITY_THUNDERCALL',
  'ABILITY_THUNDER_CLOUDS',
  'ABILITY_TWO_STEP',
])

/**
 * Extracts a battler's ability slots in reverse order (slot 3 -> 2 -> 1 -> 0),
 * matching HandleDefenderAbility / HandleAttackerAbility in src/battle_util.c:9018, 9059:
 * `abilityNumber = numPossibleAbilities - abilityNumber`.
 */
export function getBattlerAbilitySlotsReverse(slots: AbilitySlots): { abilityId: string; slotIndex: number }[] {
  const result: { abilityId: string; slotIndex: number }[] = []
  if (slots.innates[2]) result.push({ abilityId: slots.innates[2], slotIndex: 3 })
  if (slots.innates[1]) result.push({ abilityId: slots.innates[1], slotIndex: 2 })
  if (slots.innates[0]) result.push({ abilityId: slots.innates[0], slotIndex: 1 })
  if (slots.ability) result.push({ abilityId: slots.ability, slotIndex: 0 })
  return result
}

/**
 * StatLowerableOrMirrorArmor, src/battle_util.c:8538-8542.
 */
function canLowerStatOrMirrorArmor(
  state: BattleState,
  battlerId: number,
  statId: number,
  dataContext: SimDataContext,
): boolean {
  const battler = state.battlers[battlerId]
  if (!battler) return false
  const stage = battler.mon.statStages[statId] ?? DEFAULT_STAT_STAGE
  const contrary = battlerHasSimAbility(state, battler, 'ABILITY_CONTRARY', true, battlerId, false, dataContext)
  const canLower = contrary ? stage < MAX_STAT_STAGE : stage > MIN_STAT_STAGE
  if (canLower) return true
  return (
    battlerHasSimAbility(state, battler, 'ABILITY_MIRROR_ARMOR', true, battlerId, false, dataContext) ||
    battlerHasSimAbility(state, battler, 'ABILITY_CRYSTALLINE_ARMOR', true, battlerId, false, dataContext)
  )
}

/**
 * CanRaiseStat, src/battle_util.c:9364 -> CompareStat (:8545-8561), which flips under Contrary.
 */
function canRaiseStat(
  state: BattleState,
  battlerId: number,
  statId: number,
  dataContext: SimDataContext,
): boolean {
  const battler = state.battlers[battlerId]
  if (!battler) return false
  const stage = battler.mon.statStages[statId] ?? DEFAULT_STAT_STAGE
  const contrary = battlerHasSimAbility(state, battler, 'ABILITY_CONTRARY', true, battlerId, false, dataContext)
  return contrary ? stage > MIN_STAT_STAGE : stage < MAX_STAT_STAGE
}

/**
 * CanLowerStat, src/battle_util.c:9363 -> CompareStat (:8545-8561), which flips under Contrary.
 */
function canLowerStat(
  state: BattleState,
  battlerId: number,
  statId: number,
  dataContext: SimDataContext,
): boolean {
  const battler = state.battlers[battlerId]
  if (!battler) return false
  const stage = battler.mon.statStages[statId] ?? DEFAULT_STAT_STAGE
  const contrary = battlerHasSimAbility(state, battler, 'ABILITY_CONTRARY', true, battlerId, false, dataContext)
  return contrary ? stage < MAX_STAT_STAGE : stage > MIN_STAT_STAGE
}

/**
 * CheckHalfHpAbility, src/battle_util.c:9043-9048.
 * Returns true if defender was above half HP before the hit, is at or below half HP after, and is still alive.
 */
function checkHalfHpAbility(target: BattlerState, hpDealt: number): boolean {
  if (target.mon.hp <= 0) return false
  const hpBefore = target.mon.hp + hpDealt
  const halfHp = Math.floor(target.mon.maxHp / 2)
  return hpBefore > halfHp && target.mon.hp <= halfHp
}

/**
 * HandleDefenderAbility's GET_MOVE_TYPE (battle_util.c:9061) -- read as the declared type, like MOVEEND_CHARGE;
 * dynamic type changes (-ate abilities, Weather Ball) are not applied.
 */
function moveTypeMatches(moveData: SimMoveData | undefined, ...types: string[]): boolean {
  if (!moveData || !moveData.type) return false
  const clean = moveData.type.startsWith('TYPE_') ? moveData.type.slice(5) : moveData.type
  return types.includes(clean)
}

/**
 * `losetype BS_ATTACKER, TYPE_CURRENT_MOVE` (data/battle_scripts_1.s:873-877,
 * BattleScript_BurnUpRemoveType -> battle_script_commands.c:7620-7639
 * VARIOUS_LOSE_TYPE): replaces every copy of the current move's type on the
 * battler with TYPE_MYSTERY. TYPE_CURRENT_MOVE is the effective (ate-adjusted)
 * move type, so callers pass `moveTypeName()`.
 */
function loseCurrentMoveType(
  battler: { mon: { types: [string, string, string] } },
  moveType: string | null,
): void {
  if (!moveType) return
  battler.mon.types = battler.mon.types.map((t) => (t === moveType ? 'MYSTERY' : t)) as [string, string, string]
}

/**
 * UseOutOfTurnAttack (src/battle_util.c:3759-3777): queue `moveId` as an extra attack from `battlerId` at `targetId`.
 * `movePower` 0 means "the move's own power" (CalcMoveBasePowerAfterModifiers `fixedPower ? fixedPower : basePower`, :6969).
 */
function queueOutOfTurnAttack(
  state: BattleState,
  deps: TurnLoopDeps,
  battlerId: number,
  targetId: number,
  abilityId: string,
  moveId: string,
  movePower: number,
): boolean {
  const battler = state.battlers[battlerId]
  if (!battler) return false
  if (battler.turn.dancerUsedMove) return false
  if (hasFlag(battler.mon.status1, STATUS1_SLEEP | STATUS1_FREEZE)) return false
  if (!isBattlerAlive(state, battlerId) && !(abilityId && deps.dataContext.move(moveId)?.effect === 'EFFECT_EXPLOSION')) return false

  battler.turn.dancerUsedMove = true
  state.queuedExtraAttacks.push({ ability: abilityId, move: moveId, attacker: battlerId, target: targetId, movePower })
  return true
}

/** FollowupType constants (src/abilities.cc:201-205), passed to AdjustFollowupMoveTarget. */
export const FOLLOWUP_STANDARD = 0
export const FOLLOWUP_ALLOW_FAILED = 1 << 0
export const FOLLOWUP_ALLOW_SELF = 1 << 1

/**
 * IsDance (src/battle_util.c:9245) / DoesMoveMatchFlag(battler, move, moveType, MOVE_FLAG_DANCE) (src/abilities.cc:358-388):
 * static FLAG_DANCE (`dance` in moves.json), else onModifyMoveFlags abilities granting MOVE_FLAG_DANCE:
 * Festivities (:10194-10203, sound moves), Taekkyeon (:10666-10671, non-status moves), Backstreet Boy (:11570-11583, kick moves).
 */
export function isDanceMove(
  state: BattleState,
  battlerId: number,
  moveData: SimMoveData | undefined,
  deps: TurnLoopDeps,
): boolean {
  if (!moveData) return false
  if (moveData.flags?.dance) return true
  const battler = state.battlers[battlerId]
  if (!battler) return false
  if (moveData.flags?.sound && battlerHasSimAbility(state, battler, 'ABILITY_FESTIVITIES', false, battlerId, false, deps.dataContext)) {
    return true
  }
  if (moveData.split !== 'STATUS' && battlerHasSimAbility(state, battler, 'ABILITY_TAEKKYEON', false, battlerId, false, deps.dataContext)) {
    return true
  }
  if (moveData.flags?.kickBased && battlerHasSimAbility(state, battler, 'ABILITY_BACKSTREET_BOY', false, battlerId, false, deps.dataContext)) {
    return true
  }
  return false
}

/**
 * AbilityBattleEffects(ABILITYEFFECT_MOVE_END_OTHER, battler, ...), src/battle_util.c:4496-4503:
 * `ON_ABILITY(battler, FALSE, gAbilities[ability].onCopyMove, REQUIRE_NOT(onCopyMove(ability, battler,
 * gBattlerAttacker, target, gCurrentMove)))` (:269-275) scans the dancer's slots high to low and stops at
 * the first hook that returns nonzero. Only four abilities define `onCopyMove`
 * (`data/v2.65beta/abilityHooks.json`): Dancer/Samba (src/abilities.cc:3008-3013, :9406-9409), Parroting
 * (:6880-6887, `CHECK(IsSoundMove(attacker, move))`) and Lunar Affinity (:8855-8860, `CHECK(gBattleMoves[move].lunar)`).
 * Each qualified slot calls UseOutOfTurnAttack (:3759-3777) through queueOutOfTurnAttack.
 */
function runCopyMoveHook(
  state: BattleState,
  deps: TurnLoopDeps,
  dancerId: number,
  attackerId: number,
  targetId: number,
  moveId: string,
  moveData: SimMoveData | undefined,
  unmodelled: string[],
): boolean {
  const dancer = state.battlers[dancerId]
  if (!dancer) return false
  const statusDeps: StatusDeps = { dataContext: deps.dataContext, grounding: deps.grounding }

  for (const { abilityId } of getBattlerAbilitySlotsReverse(dancer.mon.abilities)) {
    // ON_ABILITY's FILTER_NOT(IsSuppressed(battler, ability, FALSE)) -- checkMoldBreaker is FALSE.
    if (isSimAbilitySuppressed(state, dancer, abilityId, false, attackerId, false, deps.dataContext)) continue

    let queued = false
    if (abilityId === 'ABILITY_DANCER' || abilityId === 'ABILITY_SAMBA') {
      // Impl<ABILITY_SAMBA>.onCopyMove is Impl<ABILITY_DANCER>.onCopyMove (:9406-9409).
      if (isDanceMove(state, attackerId, moveData, deps)) {
        queued = queueOutOfTurnAttack(state, deps, dancerId, targetId, abilityId, moveId, 0)
      }
    } else if (abilityId === 'ABILITY_PARROTING') {
      if (isSoundMove(state, attackerId, moveId, statusDeps, unmodelled)) {
        queued = queueOutOfTurnAttack(state, deps, dancerId, targetId, abilityId, moveId, 0)
      }
    } else if (abilityId === 'ABILITY_LUNAR_AFFINITY') {
      if (moveData?.flags?.lunarBased) {
        queued = queueOutOfTurnAttack(state, deps, dancerId, targetId, abilityId, moveId, 0)
      }
    }
    // REQUIRE_NOT(onCopyMove(...)): a hook returning 0 lets the next slot run; one that queues stops the scan.
    if (queued) return true
  }
  return false
}

/**
 * MOVEEND_DANCER, src/battle_script_commands.c:4854-4879. Every battler other than the move's user that
 * is alive and has not yet used an out-of-turn copy this turn is a candidate; SortBattlersExcept
 * (battle_main.c:4349-4385) orders them fastest first, and the C walks that list in reverse so the
 * slowest queues first. `queueOutOfTurnAttack` pushes and the drain pops LIFO (turn.ts:4483-4491), so
 * the fastest dancer's copy resolves first. The speed sort reuses the repeated-getFastestBattler
 * approximation documented in fieldEndTurn.ts:448: same tie distribution, different RNG call sequence
 * than the C bubble sort.
 */
export function runMoveEndDancer(
  state: BattleState,
  attackerId: number,
  targetId: number,
  moveId: string,
  moveData: SimMoveData | undefined,
  noEffect: boolean,
  deps: TurnLoopDeps,
  unmodelled: string[],
): void {
  if (noEffect) return
  const candidates: number[] = []
  let include = 0
  for (let i = 0; i < state.battlersCount; i++) {
    const b = state.battlers[i]
    if (!b || i === attackerId) continue
    if (b.turn.dancerUsedMove) continue
    if (!isBattlerAlive(state, i)) continue
    candidates.push(i)
    include |= 1 << i
  }
  if (candidates.length === 0) return

  const ctx = buildTurnOrderContext(state, deps)
  let exclude = ((1 << state.battlersCount) - 1) & ~include
  const sorted: number[] = []
  for (let k = 0; k < candidates.length; k++) {
    const fastest = getFastestBattler(state, [], true, exclude, ctx, deps.statStageRatios)
    sorted.push(fastest)
    exclude |= 1 << fastest
  }

  // Reverse order so faster battlers resolve first (the drain pops LIFO).
  for (let k = sorted.length - 1; k >= 0; k--) {
    const dancerId = sorted[k]
    // `target = GetBattlerSide(gBattlerTarget) == GetBattlerSide(gBattlerAttacker) ? gBattlerTarget
    // : BATTLE_OPPOSITE(battler)` (:4497).
    const copyTarget = (targetId & 1) === (attackerId & 1) ? targetId : dancerId ^ 1
    runCopyMoveHook(state, deps, dancerId, attackerId, copyTarget, moveId, moveData, unmodelled)
  }
}

/**
 * AdjustFollowupMoveTarget (src/abilities.cc:207-225). Returns the adjusted target battler id, or null if the check fails.
 */
export function adjustFollowupMoveTarget(
  state: BattleState,
  battlerId: number,
  targetId: number,
  moveId: string,
  moveData: SimMoveData | undefined,
  type: number,
  noEffect: boolean,
  deps: TurnLoopDeps,
  statusDeps: StatusDeps,
): number | null {
  if (noEffect && !(type & FOLLOWUP_ALLOW_FAILED)) return null

  const targetFlag = getBattlerBattleMoveTargetFlags(state, battlerId, moveId, moveData, deps, statusDeps)
  if (targetFlag === 'BOTH' || targetFlag === 'FOES_AND_ALLY') {
    const adjusted = getMoveTarget(state, battlerId, 'MOVE_POUND', deps, 1)
    return isBattlerAlive(state, adjusted) ? adjusted : null
  }

  let adjusted = targetId
  if (adjusted === battlerId || adjusted === (battlerId ^ 2)) {
    if (type & FOLLOWUP_ALLOW_SELF) {
      adjusted = getMoveTarget(state, battlerId, 'MOVE_POUND', deps, 1)
    } else {
      return null
    }
  }

  return battlerId !== adjusted && isBattlerAlive(state, adjusted) ? adjusted : null
}

/**
 * CanUseExtraMove (src/battle_util.c:8716-8722).
 */
export function canUseExtraMove(state: BattleState, attackerId: number, targetId: number): boolean {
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
 * UseAttackerFollowUpMove (src/battle_util.c:4021-4033): checks CanUseExtraMove and CheckAndSetOncePerTurnAbility,
 * then pushes `{ ability, move: extraMove, attacker: battlerId, target: targetId, movePower }` onto `state.queuedExtraAttacks`.
 */
export function queueAttackerFollowUpMove(
  state: BattleState,
  battlerId: number,
  targetId: number,
  abilityId: string,
  extraMove: string,
  movePower: number,
  deps: TurnLoopDeps,
): boolean {
  if (!canUseExtraMove(state, battlerId, targetId)) return false
  if (!checkAndSetOncePerTurnAbility(state, battlerId, abilityId, deps.dataContext)) return false

  state.queuedExtraAttacks.push({
    ability: abilityId,
    attacker: battlerId,
    target: targetId,
    move: extraMove,
    movePower,
  })
  return false
}

/** The contact counterattack abilities: [move, movePower] passed to UseOutOfTurnAttack(battler, attacker, ability, move, movePower). */
const CONTACT_COUNTERATTACKS: Record<string, readonly [string, number]> = {
  ABILITY_COLD_REBOUND: ['MOVE_ICY_WIND', 0], // src/abilities.cc:4850-4858
  ABILITY_ICE_DOWNFALL: ['MOVE_ICICLE_CRASH', 60], // src/abilities.cc:7944-7952
  ABILITY_SNAP_TRAP_WHEN_HIT: ['MOVE_SNAP_TRAP', 50], // src/abilities.cc:6734-6742
  ABILITY_CHILLING_PELLETS: ['MOVE_ICICLE_SPEAR', 13], // src/abilities.cc:10700-10708
  ABILITY_FARADAY_CAGE: ['MOVE_THUNDER_CAGE', 50], // src/abilities.cc:9316-9328
  ABILITY_PARRY: ['MOVE_MACH_PUNCH', 0], // src/abilities.cc:5031-5040
  ABILITY_ULTRA_INSTINCT: ['MOVE_VACUUM_WAVE', 20], // src/abilities.cc:8226-8235
}

/**
 * ON_EITHER abilities that run on both sides of a contact hit (abilities.cc ON_EITHER_ABILITY, :54): `can` is the CanX predicate on the victim, `chance` the
 * Random() % 100 bound. Defender and attacker halves share the table; AbilityStatusEffectSafe(effect, battler, opponent) makes the holder the inflicter.
 */
export const ON_EITHER_CONTACT_STATUS: Record<
  string,
  { effect: number; can: (state: BattleState, victimId: number, sourceId: number, deps: StatusDeps) => boolean; chance: number }
> = {
  // The predicates live in statusEffects.ts, which the import cycle can enter before
  // this table is built; a bare function reference captured at module load would be
  // the undefined one, so each entry reads the import at call time. Argument order is
  // the predicates' own: (state, battlerId, attackerId, deps).
  ABILITY_SPIKE_ARMOR: { effect: MOVE_EFFECT_BLEED, can: (st, victim, source, deps) => canBleed(st, victim, source, deps), chance: 30 }, // src/abilities.cc:6798-6806
  ABILITY_FRAGRANT_DAZE: { effect: MOVE_EFFECT_CONFUSION, can: (st, victim, source, deps) => canBeConfused(st, victim, source, deps), chance: 30 }, // src/abilities.cc:7792-7800
  ABILITY_HYPNOTIC_TOUCH: { effect: MOVE_EFFECT_SLEEP, can: (st, victim, source, deps) => canSleep(st, victim, source, deps), chance: 20 }, // src/abilities.cc:11267-11275
}

export interface MoveEndAbilitiesContext {
  state: BattleState
  attackerId: number
  targetId: number
  moveId: string
  /** gChosenMove (:4321) -- defaults to moveId when not a called move. */
  chosenMoveId?: string
  moveData: SimMoveData | undefined
  targetDamage: number
  hpDealt?: number
  /** gBattleMoveDamage as it stands when MOVEEND_ABILITIES runs. BattleScript_AttackerSoulLinker
   * (data/battle_scripts_1.s:11467-11472) applies this value, and a draining move's absorb script has
   * already flipped it back to a positive heal amount (data/battle_scripts_1.s:3317), so it is the drain,
   * not the hit's damage. Undefined = no stored value was supplied; hooks fall back to targetDamage. */
  storedBattleMoveDamage?: number
  isCriticalHit?: boolean
  /** The turn loop's "target's slot was already reached" (turn.ts targetHasActedThisTurn); the negation of
   * `GetBattlerTurnOrderNum(target) >= gCurrentTurnActionNumber`, read by From the Shadows. Undefined = not supplied. */
  targetHasActedThisTurn?: boolean
  /** `Boolean(gMoveResultFlags & MOVE_RESULT_NO_EFFECT)` (include/constants/battle.h:389), read by AdjustFollowupMoveTarget. */
  noEffect?: boolean
  /** The type the damage step reported (MoveEndContext.resolvedMoveType); Daredevil's
   * IsRecklessBoosted reads the stored dynamicMoveType through GET_MOVE_TYPE (:4328). */
  resolvedMoveType?: string | null
  /** When true, only evaluate abilities in `ATTACKER_FOLLOWUP_ABILITIES` (used by the status-move path in `turn.ts`). */
  onlyFollowupAbilities?: boolean
  deps: TurnLoopDeps
  unmodelled: string[]
  fainted: number[]
}

export interface MoveEndAbilitiesResult {
  attackerDamage: number
  statChanges: StatChangeOutcome[]
  statusApplied: StatusAppliedOutcome | null
}

/**
 * TARGET_TURN_DAMAGED, include/battle.h:750:
 * `gTurnStructs[gBattlerTarget].physicalDmg != 0 || gTurnStructs[gBattlerTarget].specialDmg != 0`.
 * Those two fields are written only by Cmd_datahpupdate after HP is actually removed from the
 * battler (src/battle_script_commands.c:1937 physical, :1948 special). The substitute branch just
 * above those writes (:1877-1893) only sets `dmg` and gHpDealt, so a Substitute that absorbed the
 * hit leaves physicalDmg/specialDmg at zero and TARGET_TURN_DAMAGED false. `hpDealt` is this hit's
 * removed HP; the turn-struct term additionally carries an earlier hit of the same multi-hit move
 * (the struct is zeroed after every action, battle_main.c:234 / TurnStructsClear :4511).
 */
export function targetTurnDamaged(state: BattleState, targetId: number, hpDealt: number): boolean {
  const target = state.battlers[targetId]
  if (!target) return hpDealt > 0
  return hpDealt > 0 || target.turn.physicalDmg !== 0 || target.turn.specialDmg !== 0
}

/**
 * ON_EITHER(TalonTrap), src/abilities.cc:4713-4730. ON_EITHER's signature is
 * `(ability, battler, opponent, move, moveType)` (:53) and
 * HandleAttackerAbility/HandleDefenderAbility (:9034 / :9075) pass
 * `(battler = holder, opponent = target | attacker)`, so `battler`/`holderId` is
 * always the Talon Trap holder and `opponentId` the battler it wraps:
 *  - onAttacker: holder = attacker, opponent = target;
 *  - onDefender: holder = defender, opponent = attacker.
 * Body, as written: ShouldApplyOnHitEffect(opponent) (DidMoveHit && the opponent
 * alive, battle_util.c:4062), IsBattlerAlive(holder), contact, opponent not
 * already wrapped, then `isFirstTurn == 2 || GetAbilityState(holder) ||
 * Random() % 100 < 50` (the Random draw is short-circuited away by the first two
 * operands). The five writes are the Grip Pincer branch's (abilities.cc:4697-4704):
 * SetOnMoveEffectReactionFlags(holder, opponent, MOVE_EFFECT_WRAP), STATUS2_WRAPPED,
 * wrapTurns = WrapDuration(holder) (battle_script_commands.c:2300-2309),
 * wrapAbility = the ability, wrappedMove/wrappedBy.
 * Returns true when the wrap was applied.
 */
function tryTalonTrapWrap(
  state: BattleState,
  deps: TurnLoopDeps,
  holderId: number,
  opponentId: number,
  attackerId: number,
  /** gBattlerTarget: the battler whose turn struct TARGET_TURN_DAMAGED reads. */
  targetId: number,
  moveData: SimMoveData | undefined,
  targetDamage: number,
  hpDealt: number,
  attackerHoldEffect: string | null,
): boolean {
  const holder = state.battlers[holderId]
  const opponent = state.battlers[opponentId]
  if (!holder || !opponent) return false
  if (!(targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && opponent.mon.hp > 0)) return false // ShouldApplyOnHitEffect(opponent)
  if (holder.mon.hp === 0) return false // IsBattlerAlive(battler)
  // IsMoveMakingContact(move, gBattlerAttacker): the MOVE USER's Long Reach /
  // Protective Pads / Punching Glove, not the holder's -- they are the same
  // battler only in the onAttacker half.
  const moveUser = state.battlers[attackerId]
  if (!moveUser || !isMoveMakingContact(moveData, moveUser, attackerHoldEffect)) return false
  if (hasFlag(opponent.mon.status2, STATUS2_WRAPPED)) return false // CHECK_NOT(... STATUS2_WRAPPED)

  // CHECK(isFirstTurn == 2 || GetAbilityState(battler, ability) || Random() % 100 < 50)
  if (holder.volatiles.isFirstTurn !== 2 && !getAbilityStateOf(holder, 'ABILITY_TALON_TRAP')) {
    if (state.rng.random16() % 100 >= 50) return false
  }

  // SetOnMoveEffectReactionFlags(battler, opponent, MOVE_EFFECT_WRAP) (:4722)
  setOnMoveEffectReactionFlags(state, holderId, opponentId, MOVE_EFFECT_WRAP, { dataContext: deps.dataContext, grounding: deps.grounding })
  // gBattleMons[opponent].status2 |= STATUS2_WRAPPED (:4723)
  opponent.mon.status2 = setFlag(opponent.mon.status2, STATUS2_WRAPPED)
  // gVolatileStructs[opponent].wrapTurns = WrapDuration(battler) (:4724, battle_script_commands.c:2300-2309)
  const hasGrappler = ['ABILITY_GRAPPLER', 'ABILITY_TANGLED_TAILS', 'ABILITY_TENTALOCK'].some((ab) =>
    battlerHasSimAbility(state, holder, ab, false, holderId, false, deps.dataContext),
  )
  const hasGripClaw = deps.grounding.holdEffectOf(holderId) === 'HOLD_EFFECT_GRIP_CLAW'
  opponent.volatiles.wrapTurns =
    hasGrappler || hasGripClaw ? 5 + (hasGrappler ? 1 : 0) + (hasGripClaw ? 2 : 0) : (state.rng.random16() % 2) + 4
  opponent.volatiles.wrapAbility = 'ABILITY_TALON_TRAP' // (:4725)
  state.wrappedMove[opponentId] = 'MOVE_SNAP_TRAP' // (:4727)
  state.wrappedBy[opponentId] = holderId // (:4728)
  return true
}

function handleDefenderMoveEndAbility(
  state: BattleState,
  abilityId: string,
  slotIndex: number,
  targetId: number,
  attackerId: number,
  moveData: SimMoveData | undefined,
  moveId: string,
  chosenMoveId: string,
  targetDamage: number,
  hpDealt: number,
  isCriticalHit: boolean,
  attackerHoldEffect: string | null,
  deps: TurnLoopDeps,
  statusDeps: StatusDeps,
  unmodelled: string[],
  fainted: number[],
  storedBattleMoveDamage?: number,
  pendingMoveEffect?: { apply: ((statChanges: StatChangeOutcome[]) => StatusAppliedOutcome | null) | null },
): { attackerDamage: number; statusApplied: StatusAppliedOutcome | null; statChanges: StatChangeOutcome[] } {
  const result: { attackerDamage: number; statusApplied: StatusAppliedOutcome | null; statChanges: StatChangeOutcome[] } = {
    attackerDamage: 0,
    statusApplied: null,
    statChanges: [],
  }

  const attacker = state.battlers[attackerId]
  const target = state.battlers[targetId]
  if (!attacker || !target) return result

  // AbilityStatusEffect / AbilityStatusEffectSafe defer to the dispatcher's post-loop flush
  // (abilities.cc:263-284; battle_util.c:4485-4489; battle_scripts_1.s:10588-10598). Each closure
  // re-runs the same applyPrimaryStatusEffect call and reports the StatusAppliedOutcome; a later
  // writer overwrites the earlier one. The same single gBattleScripting.moveEffect slot also carries
  // the stat-change effects, so a queued drop competes with a queued status: whichever hook fires
  // last decides. The closure receives the output statChanges array (the dispatcher's own result at
  // flush, this hook's result on the fallback path) so a deferred push is not lost.
  const queueOrApplyStatus = (apply: (statChanges: StatChangeOutcome[]) => StatusAppliedOutcome | null): void => {
    if (pendingMoveEffect) {
      pendingMoveEffect.apply = apply
    } else {
      const outcome = apply(result.statChanges)
      if (outcome) result.statusApplied = outcome
    }
  }

  // Sibling for stat-change effects: same slot, no StatusAppliedOutcome to report.
  const queueOrApplyStatChanges = (apply: (statChanges: StatChangeOutcome[]) => void): void => {
    if (pendingMoveEffect) {
      pendingMoveEffect.apply = (statChanges) => {
        apply(statChanges)
        return null
      }
    } else {
      apply(result.statChanges)
    }
  }

  // Soul Linker (src/abilities.cc:4273-4285, ON_EITHER_ABILITY at :4282-4285). This is the defender
  // half: holder = target, opponent = attacker. BattleScript_AttackerSoulLinker
  // (data/battle_scripts_1.s:11467-11472) runs `healthbarupdate BS_ATTACKER; datahpupdate BS_ATTACKER;
  // tryfaintmon BS_ATTACKER` with gBattleMoveDamage -- so the move's attacker takes that stored amount.
  // For most moves it is the damage just dealt (passed as targetDamage), but a draining move rewrites
  // it: DMG_CHANGE_SIGN at :3317 leaves the positive drain amount, which is why the stored value wins
  // when the caller supplies one. DidMoveHit/ShouldApplyOnHitEffect (:4060-4062) are read as
  // "the move dealt damage", the same reading as Strikeout below.
  if (abilityId === 'ABILITY_SOUL_LINKER') {
    const linkDamage = storedBattleMoveDamage ?? targetDamage
    if (
      targetDamage > 0 &&
      linkDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // DidMoveHit (battle_util.c:4060) -- TARGET_TURN_DAMAGED (battle.h:750)
      target.mon.hp > 0 && // CHECK(IsBattlerAlive(battler))
      attacker.mon.hp > 0 && // ShouldApplyOnHitEffect(opponent)
      moveId !== 'MOVE_PAIN_SPLIT' &&
      !battlerHasSimAbility(state, attacker, 'ABILITY_SOUL_LINKER', false, attackerId, false, deps.dataContext)
    ) {
      applyDamage(state, attackerId, linkDamage, fainted, deps, undefined, false, false, unmodelled)
      result.attackerDamage += linkDamage
    }
    return result
  }

  // Illusion (src/abilities.cc:2145-2150): CHECK(DidMoveHit()), CHECK(illusion.on),
  // CHECK_NOT(illusion.broken), then BattleScriptCall(BattleScript_IllusionOff). DidMoveHit
  // (:4060) is `WasMoveSuccessful() && TARGET_TURN_DAMAGED`, read here as "the move dealt
  // damage", the same reading as Strikeout below. BattleScript_IllusionOff itself is message
  // and animation only (data/battle_scripts_1.s:8542-8551); the state change lives in
  // battle_gfx_sfx_util.c:405-406 (`broken = 1; on = 0`), run when that animation launches --
  // so the break happens here, where the hook fires.
  if (abilityId === 'ABILITY_ILLUSION') {
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && target.illusion.on && !target.illusion.broken) {
      target.illusion.broken = true
      target.illusion.on = false
    }
    return result
  }

  // Ape Shift onDefender (src/abilities.cc:9065 -> ApeShiftHandler :9047-9060). The hook itself
  // does not gate on damage: ShouldChangeFormHpBased (battle_util.c:3812-3906; the Ape Shift row is
  // :3807) only needs the HP threshold and the ability, and HandleDefenderAbility
  // (battle_util.c:9050-9084) calls onDefender
  // on every move-end pass. During onDefender gBattlerAttacker is still the move's attacker, so
  // BattleScript_ApeShift's status half targets the ATTACKER (see apeShiftHandler's scriptAttackerId).
  if (abilityId === 'ABILITY_APE_SHIFT') {
    apeShiftHandler(state, targetId, deps, unmodelled, attackerId)
    return result
  }

  // Strikeout (src/abilities.cc:11143-11155): CHECK(DidMoveHit()), CHECK(GetBattlerSide(attacker) != GetBattlerSide(battler)); DidMoveHit is
  // read as "the move dealt damage", like the other ports here. Unlike most defender hooks it does not require the holder to be alive.
  if (abilityId === 'ABILITY_STRIKEOUT') {
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && (attackerId & 1) !== (targetId & 1)) strikeoutMarkDamagedBy(target, abilityId, attackerId)
    return result
  }

  // 1. Rough Skin family (src/abilities.cc:784-793, 2262, 7325, 10149, 11224)
  if (
    abilityId === 'ABILITY_ROUGH_SKIN' ||
    abilityId === 'ABILITY_IRON_BARBS' ||
    abilityId === 'ABILITY_DRAGONFRUIT' ||
    abilityId === 'ABILITY_DOUBLE_IRON_BARBS' ||
    abilityId === 'ABILITY_POISON_QUILLS'
  ) {
    // CHECK(ShouldApplyOnHitEffect(attacker)) -- the hit dealt damage and the attacker is alive.
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !isMagicGuardProtected(state, attacker, deps.dataContext)
    ) {
      const denom = abilityId === 'ABILITY_DOUBLE_IRON_BARBS' ? 6 : 8
      const dmg = Math.max(1, Math.floor(attacker.mon.maxHp / denom))
      applyDamage(state, attackerId, dmg, fainted, deps, undefined, false, false, unmodelled)
      result.attackerDamage += dmg
    }
  }

  // 2. Poison Point on defender (src/abilities.cc:987-995, 2101, 9519, 9526, 10149, 11536)
  if (
    abilityId === 'ABILITY_POISON_POINT' ||
    abilityId === 'ABILITY_POISON_TOUCH' ||
    abilityId === 'ABILITY_TOXIC_SHELL' ||
    abilityId === 'ABILITY_VENOM_CROWN' ||
    abilityId === 'ABILITY_BLIGHT_SCALE' ||
    abilityId === 'ABILITY_POISON_QUILLS'
  ) {
    // ON_EITHER(PoisonPoint) (src/abilities.cc:987-995): CHECK(ShouldApplyOnHitEffect(opponent)).
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && attacker.mon.hp > 0 && canBePoisoned(state, targetId, attackerId, 'MOVE_NONE', statusDeps)) {
      if (isMoveMakingContact(moveData, attacker, attackerHoldEffect)) {
        if (state.rng.random16() % 100 < 30) {
          queueOrApplyStatus(() => {
            const res = applyPrimaryStatusEffect(state, targetId, attackerId, MOVE_EFFECT_POISON, moveId, statusDeps, unmodelled, false, false, true)
            return res.applied && res.status ? { battlerId: attackerId, status: res.status } : null
          })
        }
      }
    }
  }

  // 3. Static on defender (src/abilities.cc:610-618, 8183)
  if (abilityId === 'ABILITY_STATIC' || abilityId === 'ABILITY_WHITE_NOISE') {
    // ON_EITHER(Static) (src/abilities.cc:610-618): CHECK(ShouldApplyOnHitEffect(opponent)).
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && attacker.mon.hp > 0 && canBeParalyzed(state, targetId, attackerId, statusDeps)) {
      const chance = isMoveMakingContact(moveData, attacker, attackerHoldEffect) ? 30 : 10
      if (state.rng.random16() % 100 < chance) {
        queueOrApplyStatus(() => {
          const res = applyPrimaryStatusEffect(state, targetId, attackerId, MOVE_EFFECT_PARALYSIS, moveId, statusDeps, unmodelled, false, false, true)
          return res.applied && res.status ? { battlerId: attackerId, status: res.status } : null
        })
      }
    }
  }

  // 4. Flame Body on defender (src/abilities.cc:1126-1134, 4364, 6106)
  if (abilityId === 'ABILITY_FLAME_BODY' || abilityId === 'ABILITY_SMOLDERING_WOOD' || abilityId === 'ABILITY_SUPER_HOT_GOO') {
    // ON_EITHER(FlameBody) (src/abilities.cc:1126-1134): CHECK(ShouldApplyOnHitEffect(opponent)).
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && attacker.mon.hp > 0 && canBeBurned(state, attackerId, targetId, statusDeps)) {
      const chance = isMoveMakingContact(moveData, attacker, attackerHoldEffect) ? 30 : 20
      if (state.rng.random16() % 100 < chance) {
        queueOrApplyStatus(() => {
          const res = applyPrimaryStatusEffect(state, targetId, attackerId, MOVE_EFFECT_BURN, moveId, statusDeps, unmodelled, false, false, true)
          return res.applied && res.status ? { battlerId: attackerId, status: res.status } : null
        })
      }
    }
  }

  // 5. Effect Spore on defender (src/abilities.cc:818-845)
  if (abilityId === 'ABILITY_EFFECT_SPORE') {
    // CHECK(ShouldApplyOnHitEffect(attacker)) (src/abilities.cc:818-819).
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !isPowderImmune(state, targetId, attackerId, statusDeps)
    ) {
      if (state.rng.random16() % 100 < 30) {
        const roll = state.rng.random16() % 3
        if (roll === 0) {
          if (canBePoisoned(state, targetId, attackerId, 'MOVE_NONE', statusDeps)) {
            queueOrApplyStatus(() => {
              const res = applyPrimaryStatusEffect(state, attackerId, targetId, MOVE_EFFECT_POISON | MOVE_EFFECT_AFFECTS_USER, moveId, statusDeps, unmodelled, false, false, true)
              return res.applied && res.status ? { battlerId: attackerId, status: res.status } : null
            })
          }
        } else if (roll === 1) {
          if (canBeParalyzed(state, targetId, attackerId, statusDeps)) {
            queueOrApplyStatus(() => {
              const res = applyPrimaryStatusEffect(state, attackerId, targetId, MOVE_EFFECT_PARALYSIS | MOVE_EFFECT_AFFECTS_USER, moveId, statusDeps, unmodelled, false, false, true)
              return res.applied && res.status ? { battlerId: attackerId, status: res.status } : null
            })
          }
        } else if (roll === 2) {
          if (canSleep(state, attackerId, targetId, statusDeps)) {
            queueOrApplyStatus(() => {
              const res = applyPrimaryStatusEffect(state, attackerId, targetId, MOVE_EFFECT_SLEEP | MOVE_EFFECT_AFFECTS_USER, moveId, statusDeps, unmodelled, false, false, true)
              return res.applied && res.status ? { battlerId: attackerId, status: res.status } : null
            })
          }
        }
      }
    }
  }

  // Every CHECK(ShouldApplyOnHitEffect(...)) / CHECK(DidMoveHit()) from here to Cotton Down reads
  // DidMoveHit, battle_util.c:4058-4062: `TARGET_TURN_DAMAGED` is gTurnStructs[gBattlerTarget]'s
  // physicalDmg/specialDmg (include/battle.h:750), written only when HP is actually removed
  // (battle_script_commands.c:1935-1959) -- never when a Substitute absorbs the hit. A bare
  // `targetDamage > 0` also fires behind a Substitute, so each gate carries targetTurnDamaged too.

  // 6. Gooey family on defender (src/abilities.cc:2482-2492, 2496, 3054, 6106, 10949, 11358, 11629)
  if (
    abilityId === 'ABILITY_GOOEY' ||
    abilityId === 'ABILITY_SLIME_MOLD' ||
    abilityId === 'ABILITY_TANGLING_HAIR' ||
    abilityId === 'ABILITY_MASSIVE_PELT' ||
    abilityId === 'ABILITY_MUCUS_MEMBRANE' ||
    abilityId === 'ABILITY_SUPER_HOT_GOO' ||
    abilityId === 'ABILITY_MOUSTACHE'
  ) {
    // CHECK(ShouldApplyOnHitEffect(attacker)) (src/abilities.cc:2482-2484).
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      canLowerStatOrMirrorArmor(state, attackerId, STAT_SPEED, deps.dataContext) &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !testSheerForceFlag(state, targetId, moveId, statusDeps) &&
      !doesSubstituteBlockMove(state, targetId, attackerId, moveId, statusDeps, unmodelled)
    ) {
      const dropRes = changeStatBuffsImplicit(
        state,
        targetId,
        attackerId,
        -1,
        STAT_SPEED,
        STAT_BUFF_UPDATE_MOVE_EFFECT,
        true,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (dropRes.delta !== 0) {
        result.statChanges.push({ battlerId: attackerId, stat: STAT_SPEED, change: dropRes.delta })
      }
      if (dropRes.multistringChooser === B_MSG_DEFENDER_STAT_FELL && (targetId & 1) !== (attackerId & 1)) {
        dispatchOnStatLowered(state, attackerId, targetId, { dataContext: deps.dataContext, grounding: deps.grounding }, unmodelled, result.statChanges)
      }
    }
  }

  // 8b. Petal Shield (src/abilities.cc:12438-12446). AbilityStatusEffectSafe(MOVE_EFFECT_DEF_MINUS_1 |
  // MOVE_EFFECT_AFFECTS_USER, battler, attacker) (data/battle_scripts_1.s:10588-10594) makes the
  // holder gBattlerAttacker, so SetMoveEffect's stat-drop path (battle_script_commands.c:2765-2776)
  // lowers the HOLDER's own Defense; ChangeStatBuffsImplicit gets `affectsUser | STAT_BUFF_UPDATE_
  // MOVE_EFFECT`, i.e. MOVE_EFFECT_AFFECTS_USER here, with a non-null BS pointer. CHECK(ShouldApply
  // OnHitEffect(battler)) is read as "the move dealt damage and the holder is alive", the same
  // reading as Weak Armor above; CHECK(CanLowerStat(battler, STAT_DEF)) is the shared helper
  // (Contrary-aware) so Clear Body/White Smoke reach the stat-drop block below.
  // The write to gBattleScripting.moveEffect and the script call are deferred (abilities.cc:277-284;
  // battle_script_commands.c:2361-2388): Sheer Force (asked about gBattlerAttacker, i.e. the holder)
  // and the effect battler's HP 0 gate run at the post-loop flush. The affects-user flag skips the
  // Substitute gate (:2388) and there is no onStatLowered for a self-drop.
  if (abilityId === 'ABILITY_PETAL_SHIELD') {
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && target.mon.hp > 0 && canLowerStat(state, targetId, STAT_DEF, deps.dataContext)) {
      target.round.disableEjectPack = true // gRoundStructs[battler].disableEjectPack = TRUE
      queueOrApplyStatChanges((statChanges) => {
        if (target.mon.hp === 0) return // battle_script_commands.c:2363-2385
        if (testSheerForceFlag(state, targetId, moveId, statusDeps)) return // :2361, gBattlerAttacker is the holder
        const defRes = changeStatBuffsImplicit(
          state,
          targetId,
          attackerId,
          -1,
          STAT_DEF,
          MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_UPDATE_MOVE_EFFECT,
          true,
          { dataContext: deps.dataContext, grounding: deps.grounding },
          unmodelled,
          moveId,
        )
        if (defRes.delta !== 0) {
          statChanges.push({ battlerId: targetId, stat: STAT_DEF, change: defRes.delta })
        }
      })
    }
  }

  // 7. Stamina family (src/abilities.cc:2598-2604, 6701, 10949)
  if (
    abilityId === 'ABILITY_STAMINA' ||
    abilityId === 'ABILITY_CROWNED_SHIELD' ||
    abilityId === 'ABILITY_MOUSTACHE'
  ) {
    // CHECK(ShouldApplyOnHitEffect(battler)) (src/abilities.cc:2592-2594).
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && target.mon.hp > 0 && canRaiseStat(state, targetId, STAT_DEF, deps.dataContext)) {
      const stages = isCriticalHit ? 12 : 1
      const res = changeStatBuffs(
        state,
        targetId,
        attackerId,
        targetId,
        stages,
        STAT_DEF,
        STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
        false,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (res.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_DEF, change: res.delta })
      }
    }
  }

  // 8. Weak Armor (src/abilities.cc:1950-1961, data/battle_scripts_1.s:10300-10324)
  if (abilityId === 'ABILITY_WEAK_ARMOR') {
    // CHECK(ShouldApplyOnHitEffect(battler)) (src/abilities.cc:1950-1952).
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      target.mon.hp > 0 &&
      moveData?.split === 'PHYSICAL' &&
      (canRaiseStat(state, targetId, STAT_SPEED, deps.dataContext) || canLowerStat(state, targetId, STAT_DEF, deps.dataContext))
    ) {
      if (moveData?.effect === 'EFFECT_HIT_ESCAPE') {
        target.round.disableEjectPack = true
      }
      const defRes = changeStatBuffs(
        state,
        targetId,
        attackerId,
        targetId,
        -1,
        STAT_DEF,
        STAT_BUFF_ALLOW_PTR,
        true,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (defRes.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_DEF, change: defRes.delta })
      }
      // No onStatLowered dispatch for this drop: BattleScript_WeakArmorActivates' Defense half does
      // not print from gStatDownStringIds when the drop succeeds. ChangeStatBuffs leaves the chooser
      // at B_MSG_DEFENDER_STAT_FELL (:9736, 1), which is < B_MSG_STAT_WONT_DECREASE (2), so :10303
      // jumps to BattleScript_WeakArmorDefAnim and that prints STRINGID_TARGETABILITYSTATLOWER
      // (data/battle_scripts_1.s:10309-10313). PrepareStringBattle's onStatLowered block runs only
      // for STRINGID_DEFENDERSSTATFELL (src/battle_util.c:1222-1255), so the holder's own Defiant
      // does not react to Weak Armor.
      const speRes = changeStatBuffs(
        state,
        targetId,
        attackerId,
        targetId,
        2,
        STAT_SPEED,
        STAT_BUFF_ALLOW_PTR,
        true,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (speRes.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_SPEED, change: speRes.delta })
      }
    }
  }

  // 9. Anger Point family (src/abilities.cc:1461-1473, 6220-6232, 6237, 6624-6636, 6695, 8785-8792)
  if (abilityId === 'ABILITY_ANGER_POINT' || abilityId === 'ABILITY_CROWNED_SWORD') {
    // CHECK(ShouldApplyOnHitEffect(battler)) (src/abilities.cc:1461-1463).
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && target.mon.hp > 0 && canRaiseStat(state, targetId, STAT_ATK, deps.dataContext)) {
      const stages = isCriticalHit ? 12 : 1
      const res = changeStatBuffs(
        state,
        targetId,
        attackerId,
        targetId,
        stages,
        STAT_ATK,
        STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
        false,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (res.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_ATK, change: res.delta })
      }
    }
  }
  if (abilityId === 'ABILITY_TIPPING_POINT' || abilityId === 'ABILITY_BERSERKER_RAGE') {
    // CHECK(ShouldApplyOnHitEffect(battler)) (src/abilities.cc:6219-6221).
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && target.mon.hp > 0 && canRaiseStat(state, targetId, STAT_SPATK, deps.dataContext)) {
      const stages = isCriticalHit ? 12 : 1
      const res = changeStatBuffs(
        state,
        targetId,
        attackerId,
        targetId,
        stages,
        STAT_SPATK,
        STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
        false,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (res.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_SPATK, change: res.delta })
      }
    }
  }
  if (abilityId === 'ABILITY_FORTITUDE') {
    // CHECK(ShouldApplyOnHitEffect(battler)) (src/abilities.cc:6623-6625).
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && target.mon.hp > 0 && canRaiseStat(state, targetId, STAT_SPDEF, deps.dataContext)) {
      const stages = isCriticalHit ? 12 : 1
      const res = changeStatBuffs(
        state,
        targetId,
        attackerId,
        targetId,
        stages,
        STAT_SPDEF,
        STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
        false,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (res.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_SPDEF, change: res.delta })
      }
    }
  }
  if (abilityId === 'ABILITY_RAGE_POINT') {
    // CHECK(ShouldApplyOnHitEffect(battler)) (src/abilities.cc:8784-8786).
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      target.mon.hp > 0 &&
      isCriticalHit &&
      (canRaiseStat(state, targetId, STAT_ATK, deps.dataContext) || canRaiseStat(state, targetId, STAT_SPATK, deps.dataContext))
    ) {
      const atkRes = changeStatBuffs(
        state,
        targetId,
        targetId,
        attackerId,
        1,
        STAT_ATK,
        MOVE_EFFECT_AFFECTS_USER,
        false,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (atkRes.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_ATK, change: atkRes.delta })
      }
      const spAtkRes = changeStatBuffs(
        state,
        targetId,
        targetId,
        attackerId,
        1,
        STAT_SPATK,
        MOVE_EFFECT_AFFECTS_USER,
        false,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (spAtkRes.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_SPATK, change: spAtkRes.delta })
      }
    }
  }

  // 10. Berserk family (src/abilities.cc:2759-2769, 8239, 12144)
  if (
    abilityId === 'ABILITY_BERSERK' ||
    abilityId === 'ABILITY_UNLOCKED_POTENTIAL' ||
    abilityId === 'ABILITY_GOING_BERSERK'
  ) {
    if (checkHalfHpAbility(target, hpDealt) && !target.volatiles.abilityState[slotIndex]) {
      const highestStat = getHighestAttackingStatId(state, targetId, deps.statStageRatios)
      if (canRaiseStat(state, targetId, highestStat, deps.dataContext)) {
        target.volatiles.abilityState[slotIndex] = 1
        const res = changeStatBuffs(
          state,
          targetId,
          attackerId,
          targetId,
          1,
          highestStat,
          STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
          false,
          { dataContext: deps.dataContext, grounding: deps.grounding },
          unmodelled,
          moveId,
        )
        if (res.delta !== 0) {
          result.statChanges.push({ battlerId: targetId, stat: highestStat, change: res.delta })
        }
      }
    }
  }

  // 11. Anger Shell (src/abilities.cc:7062-7070, data/battle_scripts_1.s:1848-1893)
  if (abilityId === 'ABILITY_ANGER_SHELL') {
    if (
      checkHalfHpAbility(target, hpDealt) &&
      !target.volatiles.abilityState[slotIndex] &&
      (canRaiseStat(state, targetId, STAT_ATK, deps.dataContext) ||
        canRaiseStat(state, targetId, STAT_SPATK, deps.dataContext) ||
        canRaiseStat(state, targetId, STAT_SPEED, deps.dataContext))
    ) {
      target.volatiles.abilityState[slotIndex] = 1
      const defRes = changeStatBuffs(
        state,
        targetId,
        targetId,
        attackerId,
        -1,
        STAT_DEF,
        MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_ALLOW_PTR | MOVE_EFFECT_CERTAIN,
        true,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (defRes.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_DEF, change: defRes.delta })
      }
      const spDefRes = changeStatBuffs(
        state,
        targetId,
        targetId,
        attackerId,
        -1,
        STAT_SPDEF,
        MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_ALLOW_PTR | MOVE_EFFECT_CERTAIN,
        true,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (spDefRes.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_SPDEF, change: spDefRes.delta })
      }
      const atkRes = changeStatBuffs(
        state,
        targetId,
        targetId,
        attackerId,
        2,
        STAT_ATK,
        MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_ALLOW_PTR,
        true,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (atkRes.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_ATK, change: atkRes.delta })
      }
      const spAtkRes = changeStatBuffs(
        state,
        targetId,
        targetId,
        attackerId,
        2,
        STAT_SPATK,
        MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_ALLOW_PTR,
        true,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (spAtkRes.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_SPATK, change: spAtkRes.delta })
      }
      const speRes = changeStatBuffs(
        state,
        targetId,
        targetId,
        attackerId,
        2,
        STAT_SPEED,
        MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_ALLOW_PTR,
        true,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (speRes.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_SPEED, change: speRes.delta })
      }
    }
  }

  // Balloon Bomber (src/abilities.cc:7759-7762) is Aftermath.onDefender || Inflatable.onDefender.
  // Aftermath's body returns FALSE unconditionally, so `||` never short-circuits the Inflatable half
  // below: both always run, in that order. This is the Aftermath half (use the Balloon Bomber id in
  // the queued action, because that is the `ability` the C's hook was called with). Aftermath's own
  // onDefender (:1662-1669) is CHECK_NOT(IsBattlerAlive(battler)) and nothing else: no damage gate,
  // exactly like the plain ABILITY_AFTERMATH branch below (:1662-1669 aliased by :12524-12528).
  if (abilityId === 'ABILITY_BALLOON_BOMBER') {
    if (!isBattlerAlive(state, targetId)) {
      const highestStat = getHighestAttackingStatId(state, targetId, deps.statStageRatios)
      queueOutOfTurnAttack(state, deps, targetId, attackerId, abilityId, highestStat === STAT_SPATK ? 'MOVE_OUTBURST' : 'MOVE_EXPLOSION', 100)
    }
  }

  // 12. Inflatable family (src/abilities.cc:3861-3868, 7761, 9282, data/battle_scripts_1.s:9075-9096)
  if (
    abilityId === 'ABILITY_INFLATABLE' ||
    abilityId === 'ABILITY_BALLOON_BLITZ' ||
    abilityId === 'ABILITY_BALLOON_BOMBER'
  ) {
    // CHECK(ShouldApplyOnHitEffect(battler)) (src/abilities.cc:3860-3862). Balloon Blitz and Balloon
    // Bomber delegate to Impl<ABILITY_INFLATABLE>.onDefender, so all three ids are gated.
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      target.mon.hp > 0 &&
      moveTypeMatches(moveData, 'FIRE', 'FLYING') &&
      (canRaiseStat(state, targetId, STAT_DEF, deps.dataContext) || canRaiseStat(state, targetId, STAT_SPDEF, deps.dataContext))
    ) {
      const defRes = changeStatBuffs(
        state,
        targetId,
        targetId,
        attackerId,
        1,
        STAT_DEF,
        MOVE_EFFECT_AFFECTS_USER,
        false,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (defRes.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_DEF, change: defRes.delta })
      }
      const spDefRes = changeStatBuffs(
        state,
        targetId,
        targetId,
        attackerId,
        1,
        STAT_SPDEF,
        MOVE_EFFECT_AFFECTS_USER,
        false,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (spDefRes.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_SPDEF, change: spDefRes.delta })
      }
    }
  }

  // 13. Toxic Debris (src/abilities.cc:5061-5068)
  if (abilityId === 'ABILITY_TOXIC_DEBRIS') {
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && isMoveMakingContact(moveData, attacker, attackerHoldEffect)) {
      const oppSide = (targetId & 1) ^ 1
      const sideState = state.sides[oppSide]!
      if (sideState.timers.toxicSpikesAmount < 2) {
        sideState.timers.toxicSpikesAmount++
        sideState.statuses = setFlag(sideState.statuses, SIDE_STATUS_TOXIC_SPIKES)
      }
    }
  }

  // 14. Scrapyard / Loose Quills / Loose Rocks (src/abilities.cc:5044-5051, 5056, 5105-5112, 12285)
  if (
    abilityId === 'ABILITY_SCRAPYARD' ||
    abilityId === 'ABILITY_LOOSE_QUILLS' ||
    abilityId === 'ABILITY_SHATTERED_ARMOR'
  ) {
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && isMoveMakingContact(moveData, attacker, attackerHoldEffect)) {
      const oppSide = (targetId & 1) ^ 1
      const sideState = state.sides[oppSide]!
      if (sideState.timers.spikesAmount < 3) {
        sideState.timers.spikesAmount++
        sideState.statuses = setFlag(sideState.statuses, SIDE_STATUS_SPIKES)
      }
    }
  }
  if (abilityId === 'ABILITY_LOOSE_ROCKS') {
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && isMoveMakingContact(moveData, attacker, attackerHoldEffect)) {
      const oppSide = (targetId & 1) ^ 1
      const sideState = state.sides[oppSide]!
      if (!hasFlag(sideState.statuses, SIDE_STATUS_STEALTH_ROCK)) {
        sideState.statuses = setFlag(sideState.statuses, SIDE_STATUS_STEALTH_ROCK)
        sideState.timers.stealthRockType = 5 // TYPE_ROCK
      }
    }
  }

  // 15. Cute Charm family (src/abilities.cc:1207-1215, 6311, 6537, 10009)
  if (
    abilityId === 'ABILITY_CUTE_CHARM' ||
    abilityId === 'ABILITY_TENDER_AFFECTION' ||
    abilityId === 'ABILITY_PRIM_AND_PROPER' ||
    abilityId === 'ABILITY_PURE_LOVE'
  ) {
    // ON_EITHER(CuteCharm) (src/abilities.cc:1207-1209): CHECK(ShouldApplyOnHitEffect(opponent)).
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      canInfatuate(state, targetId, attackerId, statusDeps)
    ) {
      if (state.rng.random16() % 100 < 50) {
        // CuteCharm (abilities.cc:1207-1215) ends in AbilityStatusEffectSafe(MOVE_EFFECT_ATTRACT,
        // battler, opponent): holder inflicts, the move's attacker receives, so it queues.
        queueOrApplyStatus(() => {
          attacker.mon.status2 = setFlag(attacker.mon.status2, statusInfatuatedWith(targetId))
          return { battlerId: attackerId, status: 'INFATUATION' }
        })
      }
    }
  }

  // 16. Damp (src/abilities.cc:564-576)
  if (abilityId === 'ABILITY_DAMP') {
    // ON_EITHER(Damp) (src/abilities.cc:564-566): CHECK(ShouldApplyOnHitEffect(opponent)).
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !attacker.mon.types.includes('WATER')
    ) {
      attacker.mon.types = ['WATER', 'WATER', 'MYSTERY']
    }
  }

  // 17. Furnace (src/abilities.cc:5798-5805)
  if (abilityId === 'ABILITY_FURNACE') {
    // CHECK(ShouldApplyOnHitEffect(battler)) (src/abilities.cc:5787-5789).
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      target.mon.hp > 0 &&
      moveTypeMatches(moveData, 'ROCK') &&
      canRaiseStat(state, targetId, STAT_SPEED, deps.dataContext)
    ) {
      const res = changeStatBuffs(
        state,
        targetId,
        attackerId,
        targetId,
        2,
        STAT_SPEED,
        STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
        false,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (res.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_SPEED, change: res.delta })
      }
    }
  }

  // 18. Guilt Trip (src/abilities.cc:7109-7116, data/battle_scripts_1.s:6158-6175)
  if (abilityId === 'ABILITY_GUILT_TRIP') {
    // CHECK(ShouldApplyOnHitEffect(attacker)) (src/abilities.cc:7109-7111).
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      target.mon.hp <= 0 &&
      (canLowerStat(state, attackerId, STAT_ATK, deps.dataContext) || canLowerStat(state, attackerId, STAT_SPATK, deps.dataContext))
    ) {
      const atkRes = changeStatBuffs(
        state,
        attackerId,
        attackerId,
        targetId,
        -2,
        STAT_ATK,
        STAT_BUFF_ALLOW_PTR | MOVE_EFFECT_AFFECTS_USER,
        true,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (atkRes.delta !== 0) {
        result.statChanges.push({ battlerId: attackerId, stat: STAT_ATK, change: atkRes.delta })
      }
      const spAtkRes = changeStatBuffs(
        state,
        attackerId,
        attackerId,
        targetId,
        -2,
        STAT_SPATK,
        STAT_BUFF_ALLOW_PTR | MOVE_EFFECT_AFFECTS_USER,
        true,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (spAtkRes.delta !== 0) {
        result.statChanges.push({ battlerId: attackerId, stat: STAT_SPATK, change: spAtkRes.delta })
      }
    }
  }

  // 19. Haunted Spirit family (src/abilities.cc:4321-4332, 7189)
  if (abilityId === 'ABILITY_HAUNTED_SPIRIT' || abilityId === 'ABILITY_VENGEFUL_SPIRIT') {
    // CHECK(ShouldApplyOnHitEffect(attacker)) (src/abilities.cc:4321-4323).
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      target.mon.hp <= 0 &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !attacker.mon.types.includes('GHOST') &&
      !hasFlag(attacker.mon.status2, STATUS2_CURSED)
    ) {
      attacker.mon.status2 = setFlag(attacker.mon.status2, STATUS2_CURSED)
    }
  }

  // 20. Ill Will (src/abilities.cc:7278-7292)
  if (abilityId === 'ABILITY_ILL_WILL') {
    // CHECK(ShouldApplyOnHitEffect(attacker)) (src/abilities.cc:7278-7280).
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      target.mon.hp <= 0 &&
      moveId !== 'MOVE_STRUGGLE' &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect)
    ) {
      // gChosenMovePos: the slot of the move being used; a called move (Metronome etc.) has no slot of its own.
      const slot = attacker.mon.moves.indexOf(moveId)
      if (slot === -1) {
        unmodelled.push(`Ill Will: ${moveId} is not in the attacker's move slots, so gChosenMovePos is unknown`)
      } else if (attacker.mon.pp[slot]! > 0) {
        attacker.mon.pp[slot] = 0
      }
    }
  }

  // 21. Itchy Defense (src/abilities.cc:6154-6170, battle_script_commands.c:2300-2309)
  if (abilityId === 'ABILITY_ITCHY_DEFENSE') {
    // CHECK(ShouldApplyOnHitEffect(attacker)) (src/abilities.cc:6154-6156).
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !hasFlag(attacker.mon.status2, STATUS2_WRAPPED)
    ) {
      // SetOnMoveEffectReactionFlags(battler, attacker, MOVE_EFFECT_WRAP) (src/abilities.cc:6160)
      setOnMoveEffectReactionFlags(
        state,
        targetId,
        attackerId,
        MOVE_EFFECT_WRAP,
        { dataContext: deps.dataContext, grounding: deps.grounding },
      )
      attacker.mon.status2 = setFlag(attacker.mon.status2, STATUS2_WRAPPED)
      // HasGrappler: bitfields.grappler (grep '"grappler"' abilityHooks.json -> Grappler, Tangled Tails, Tentalock)
      const hasGrappler = ['ABILITY_GRAPPLER', 'ABILITY_TANGLED_TAILS', 'ABILITY_TENTALOCK'].some((ab) =>
        battlerHasSimAbility(state, target, ab, false, targetId, false, deps.dataContext),
      )
      const hasGripClaw = deps.grounding.holdEffectOf(targetId) === 'HOLD_EFFECT_GRIP_CLAW'
      attacker.volatiles.wrapTurns =
        hasGrappler || hasGripClaw ? 5 + (hasGrappler ? 1 : 0) + (hasGripClaw ? 2 : 0) : (state.rng.random16() % 2) + 4
      attacker.volatiles.wrapAbility = abilityId
      // gBattleStruct->wrappedMove[attacker] = MOVE_INFESTATION; wrappedBy[attacker] = battler
      // (src/abilities.cc:6165-6166) -- `battler` is the holder (this sim's defender/target),
      // `attacker` is the mon that gets wrapped.
      state.wrappedMove[attackerId] = 'MOVE_INFESTATION'
      state.wrappedBy[attackerId] = targetId
    }
  }

  // 22. Sand Spit (src/abilities.cc:3317-3337)
  if (abilityId === 'ABILITY_SAND_SPIT') {
    // CHECK(ShouldApplyOnHitEffect(battler)) (src/abilities.cc:3317-3319).
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      target.mon.hp > 0 &&
      !hasFlag(state.field.weather, WEATHER_SANDSTORM_ANY) &&
      !hasFlag(state.field.weather, WEATHER_PRIMAL_ANY)
    ) {
      const changed = tryChangeBattleWeather(state, targetId, ENUM_WEATHER_SANDSTORM, true, deps)
      if (changed) {
        if (!isBattlerGrounded(state, attackerId, deps.grounding) && attacker.mon.hp > 0) {
          attacker.statuses3 = setFlag(attacker.statuses3, STATUS3_SMACKED_DOWN)
          attacker.statuses3 = clearFlag(attacker.statuses3, STATUS3_MAGNET_RISE | STATUS3_TELEKINESIS | STATUS3_ON_AIR)
        }
        dispatchOnWeatherChange(state, deps, unmodelled) // BattleScript_SandSpitActivates, battle_scripts_1.s:9622-9627
      }
    }
  }

  // 23. Seed Sower (src/abilities.cc:6859-6866, battle_util.c:3778-3795)
  if (abilityId === 'ABILITY_SEED_SOWER') {
    // CHECK(ShouldApplyOnHitEffect(battler)) (src/abilities.cc:6859-6861).
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && target.mon.hp > 0) {
      if (tryChangeBattleTerrain(state, targetId, STATUS_FIELD_GRASSY_TERRAIN, deps)) {
        dispatchOnTerrainChange(state, deps, unmodelled)
      }
    }
  }

  // 24. Wind Power (src/abilities.cc:7032-7041)
  if (abilityId === 'ABILITY_WIND_POWER') {
    // CHECK(ShouldApplyOnHitEffect(battler)) (src/abilities.cc:7032-7034).
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && target.mon.hp > 0 && !!moveData?.flags?.airBased && !hasFlag(target.statuses3, STATUS3_CHARGED_UP)) {
      target.statuses3 = setFlag(target.statuses3, STATUS3_CHARGED_UP)
    }
  }

  // 25. Cotton Down family (src/abilities.cc:3242-3252, 9982, data/battle_scripts_1.s:8553-8575)
  // DidMoveHit, then BATTLE_OPPOSITE(battler) or its partner alive; the script walks gBattlerTarget from
  // GetOppositeSide(battler) in steps of 2, skipping absent battlers, with the holder as gBattlerAttacker.
  if (abilityId === 'ABILITY_COTTON_DOWN' || abilityId === 'ABILITY_SCARECROW') {
    const opposite = targetId ^ 1
    const anyAlive = (state.battlers[opposite]?.mon.hp ?? 0) > 0 || (state.battlers[opposite ^ 2]?.mon.hp ?? 0) > 0
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && anyAlive) {
      for (let foeId = (targetId & 1) ^ 1; foeId < state.battlersCount; foeId += 2) {
        if ((state.battlers[foeId]?.mon.hp ?? 0) <= 0) continue
        const res = changeStatBuffs(
          state,
          foeId,
          targetId,
          foeId,
          -1,
          STAT_SPEED,
          STAT_BUFF_NOT_PROTECT_AFFECTED,
          true,
          { dataContext: deps.dataContext, grounding: deps.grounding },
          unmodelled,
          moveId,
        )
        if (res.delta !== 0) {
          result.statChanges.push({ battlerId: foeId, stat: STAT_SPEED, change: res.delta })
        }
        if (res.multistringChooser === B_MSG_DEFENDER_STAT_FELL && (targetId & 1) !== (foeId & 1)) {
          dispatchOnStatLowered(state, foeId, targetId, { dataContext: deps.dataContext, grounding: deps.grounding }, unmodelled, result.statChanges)
        }
      }
    }
  }

  // 26. Cursed Body (src/abilities.cc:1910-1924)
  // CHECK(ShouldApplyOnHitEffect(attacker)) :1912; CHECK(gBattleMons[attacker].pp[gChosenMovePos])
  // :1916. gChosenMovePos comes from gBattleStruct->chosenMovePositions[gBattlerAttacker]
  // (battle_util.c:200) -- the SELECTED slot, not the slot of a called move (a queued extra attack
  // only moves gCurrMovePos, :205-209). The disabled move itself is gChosenMove (:1919), which stays
  // the selected move for `jumptocalledmove TRUE` (Cmd_jumptocalledmove :5908-5909; Copycat, Assist,
  // Dancer -- data/battle_scripts_1.s:1601, :6324, :10634) but is overwritten with the extra move when
  // a move is queued (`gCurrentMove = gChosenMove = gQueuedExtraAttackData[0].move`, battle_util.c:204),
  // e.g. Sleep Talk.
  if (abilityId === 'ABILITY_CURSED_BODY') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      !attacker.volatiles.disabledMove &&
      !isAbilityStatusProtected(state, attackerId, CHECK_RESTRICTING, targetId, statusDeps) &&
      (attacker.mon.pp[state.chosenMovePositions[attackerId] ?? 0] ?? 0) > 0
    ) {
      if (state.rng.random16() % 100 < 30) {
        attacker.volatiles.disabledMove = chosenMoveId
        // abilities.cc:1919-1920 sets only `gVolatileStructs[attacker].disabledMove = gChosenMove;` and
        // `disableTimer = 4`; there is no start-value write in the C.
        attacker.volatiles.disableTimer = 4
      }
    }
  }

  // 27. Justified-style defender stat raises
  if (abilityId === 'ABILITY_RATTLED') {
    // src/abilities.cc:2213-2224; CHECK(ShouldApplyOnHitEffect(battler)) at :2213.
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      target.mon.hp > 0 &&
      moveTypeMatches(moveData, 'DARK', 'BUG', 'GHOST') &&
      canRaiseStat(state, targetId, STAT_SPEED, deps.dataContext)
    ) {
      const res = changeStatBuffs(
        state,
        targetId,
        attackerId,
        targetId,
        1,
        STAT_SPEED,
        STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
        false,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (res.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_SPEED, change: res.delta })
      }
    }
  }
  if (abilityId === 'ABILITY_WATER_COMPACTION') {
    // src/abilities.cc:2650-2659; CHECK(ShouldApplyOnHitEffect(battler)) at :2650.
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      target.mon.hp > 0 &&
      moveTypeMatches(moveData, 'WATER') &&
      canRaiseStat(state, targetId, STAT_DEF, deps.dataContext)
    ) {
      const res = changeStatBuffs(
        state,
        targetId,
        attackerId,
        targetId,
        2,
        STAT_DEF,
        STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
        false,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (res.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_DEF, change: res.delta })
      }
    }
  }
  if (abilityId === 'ABILITY_STEAM_ENGINE') {
    // src/abilities.cc:3291-3300; CHECK(ShouldApplyOnHitEffect(battler)) at :3291.
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      target.mon.hp > 0 &&
      moveTypeMatches(moveData, 'FIRE', 'WATER') &&
      canRaiseStat(state, targetId, STAT_SPEED, deps.dataContext)
    ) {
      const res = changeStatBuffs(
        state,
        targetId,
        attackerId,
        targetId,
        12,
        STAT_SPEED,
        STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
        false,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (res.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_SPEED, change: res.delta })
      }
    }
  }
  if (abilityId === 'ABILITY_THERMAL_EXCHANGE' || abilityId === 'ABILITY_THERMAL_ENTROPY') {
    // src/abilities.cc:7339-7348, 12405; CHECK(ShouldApplyOnHitEffect(battler)) at :7339.
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      target.mon.hp > 0 &&
      moveTypeMatches(moveData, 'FIRE') &&
      canRaiseStat(state, targetId, STAT_ATK, deps.dataContext)
    ) {
      const res = changeStatBuffs(
        state,
        targetId,
        attackerId,
        targetId,
        1,
        STAT_ATK,
        STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
        false,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (res.delta !== 0) {
        result.statChanges.push({ battlerId: targetId, stat: STAT_ATK, change: res.delta })
      }
    }
  }

  // Cryo Architect onDefender (src/abilities.cc:9602-9633). CHECK(ShouldApplyOnHitEffect(battler)) ->
  // the holder is alive and TARGET_TURN_DAMAGED is set (the neighbouring defender reading); CHECK(moveType
  // == WATER || ICE). If Def can still rise (CanRaiseStat == CompareStat(..., CMP_LESS_THAN), :9610):
  // a Water move only arms bit 1 of the ability state (`state |= 1 << 1`, :9612-9615) -- the raise
  // happens two end turns later, see endTurn.ts -- while an Ice move raises Def by 1 at once (:9617-9620,
  // BattleScript_TargetAbilityStatRaiseOnMoveEnd == Steam Engine's script, so the same ChangeStatBuffs).
  // Independent of that branch, Atk rises by 1 whenever it can, for either type (:9624-9628).
  // SetStatChanger + BattleScriptCall(TargetAbilityStatRaiseOnMoveEnd) is transcribed as the
  // Steam Engine / Thermal Exchange changeStatBuffs calls just above.
  if (abilityId === 'ABILITY_CRYO_ARCHITECT') {
    if (target.mon.hp > 0 && targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && moveTypeMatches(moveData, 'WATER', 'ICE')) {
      const isWater = moveTypeMatches(moveData, 'WATER')
      if (canRaiseStat(state, targetId, STAT_DEF, deps.dataContext)) {
        if (isWater) {
          target.volatiles.abilityState[slotIndex] = (target.volatiles.abilityState[slotIndex] ?? 0) | (1 << 1)
        } else {
          const defRes = changeStatBuffs(
            state,
            targetId,
            attackerId,
            targetId,
            1,
            STAT_DEF,
            STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
            false,
            { dataContext: deps.dataContext, grounding: deps.grounding },
            unmodelled,
            moveId,
          )
          if (defRes.delta !== 0) {
            result.statChanges.push({ battlerId: targetId, stat: STAT_DEF, change: defRes.delta })
          }
        }
      }
      if (canRaiseStat(state, targetId, STAT_ATK, deps.dataContext)) {
        const atkRes = changeStatBuffs(
          state,
          targetId,
          attackerId,
          targetId,
          1,
          STAT_ATK,
          STAT_BUFF_NOT_PROTECT_AFFECTED | MOVE_EFFECT_CERTAIN,
          false,
          { dataContext: deps.dataContext, grounding: deps.grounding },
          unmodelled,
          moveId,
        )
        if (atkRes.delta !== 0) {
          result.statChanges.push({ battlerId: targetId, stat: STAT_ATK, change: atkRes.delta })
        }
      }
    }
  }

  // 28. Electromorphosis family (src/abilities.cc:5299-5308, 5313)
  if (abilityId === 'ABILITY_ELECTROMORPHOSIS' || abilityId === 'ABILITY_ATOMIC_BURST') {
    // CHECK(ShouldApplyOnHitEffect(battler)) (src/abilities.cc:5299-5301).
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && target.mon.hp > 0 && !hasFlag(target.statuses3, STATUS3_CHARGED_UP)) {
      target.statuses3 = setFlag(target.statuses3, STATUS3_CHARGED_UP)
    }
  }

  // 29. Innards Out (src/abilities.cc:2995-3005; BattleScript_AftermathDmg, data/battle_scripts_1.s:8585-8592)
  // gBattleMoveDamage = gTurnStructs[battler].dmg: the sim does not maintain TurnState.dmg (first damage taken this turn, :1933),
  // so the hit's own hp dealt stands in -- identical for a single-hit KO of a mon that was undamaged this turn.
  if (abilityId === 'ABILITY_INNARDS_OUT') {
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && attacker.mon.hp > 0 && target.mon.hp <= 0 && !isMagicGuardProtected(state, attacker, deps.dataContext)) {
      applyDamage(state, attackerId, hpDealt, fainted, deps, undefined, false, false, unmodelled)
      result.attackerDamage += hpDealt
    }
  }

  // 30. Spiteful (src/abilities.cc:6610-6620; BattleScript_AbilitySpiteful, data/battle_scripts_1.s:4833-4840;
  // Cmd_tryspiteppreduce, src/battle_script_commands.c:10975-11020). swapbattlerandtargetvia34 makes gBattlerTarget the attacker,
  // so Spite's PP cut lands on gLastMoves[attacker] -- the attacker's PREVIOUS move, since MOVEEND_UPDATE_LAST_MOVES (:4750)
  // runs after MOVEEND_ABILITIES. B_CAN_SPITE_FAIL / B_PP_REDUCED_BY_SPITE take the Gen 4+ branch, as handleSpite does.
  if (abilityId === 'ABILITY_SPITEFUL') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      moveId !== 'MOVE_STRUGGLE' &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      (attacker.mon.pp[state.chosenMovePositions[attackerId] ?? 0] ?? 0) > 0
    ) {
      const lastMove = attacker.lastMove
      const slot = lastMove && lastMove !== MOVE_UNSET ? attacker.mon.moves.indexOf(lastMove) : -1
      if (lastMove && lastMove !== 'MOVE_NONE' && slot !== -1 && (attacker.mon.pp[slot] ?? 0) !== 0) {
        const ppToDeduct = Math.min(4, attacker.mon.pp[slot] ?? 0)
        attacker.mon.pp[slot] = (attacker.mon.pp[slot] ?? 0) - ppToDeduct
        if (attacker.mon.pp[slot] === 0) cancelMultiTurnMoves(attacker)
      }
    }
  }

  // 31. Contact counterattacks: Cold Rebound, Ice Downfall, Snap Trap (ability) -- UseOutOfTurnAttack(battler, attacker, ability, move, power)
  const counterattack = CONTACT_COUNTERATTACKS[abilityId]
  if (counterattack) {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect)
    ) {
      queueOutOfTurnAttack(state, deps, targetId, attackerId, abilityId, counterattack[0], counterattack[1])
    }
  }

  // 32. Supersweet Syrup (src/abilities.cc:8957-8972; BattleScript_AnnounceAttackerItemDisabled, data/battle_scripts_1.s:12448-12451)
  if (abilityId === 'ABILITY_SUPERSWEET_SYRUP') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !hasFlag(attacker.statuses3, STATUS3_EMBARGO) &&
      attacker.mon.itemId !== null
    ) {
      attacker.volatiles.embargoTimer = 2
      attacker.statuses3 = setFlag(attacker.statuses3, STATUS3_EMBARGO)
    }
  }

  // 33. Drop Blocks (src/abilities.cc:10996-11004; BattleScript_DefenderSetsSpikeLayer_Scrapyard, data/battle_scripts_1.s:9390-9398).
  // Scrapyard's hook without the contact check. checkcondition CONDITION_SPIKES (battle_script_commands.c:9606-9611) layers the
  // attacker's side (gBattlerTarget after swapbattlerandtargetvia34).
  if (abilityId === 'ABILITY_DROP_BLOCKS') {
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt)) {
      const sideState = state.sides[(targetId & 1) ^ 1]!
      if (sideState.timers.spikesAmount < 3) {
        sideState.timers.spikesAmount++
        sideState.statuses = setFlag(sideState.statuses, SIDE_STATUS_SPIKES)
      }
    }
  }

  // 34. Loose Thorns (src/abilities.cc:11042-11051; BattleScript_DefenderSetsCreepingThorns, data/battle_scripts_1.s:9439-9447;
  // CONDITION_CREEPING_THORNS, battle_script_commands.c:9627-9633): Stealth Rock slot filled with TYPE_GRASS.
  if (abilityId === 'ABILITY_LOOSE_THORNS') {
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && isMoveMakingContact(moveData, attacker, attackerHoldEffect)) {
      const sideState = state.sides[(targetId & 1) ^ 1]!
      if (!hasFlag(sideState.statuses, SIDE_STATUS_STEALTH_ROCK)) {
        sideState.statuses = setFlag(sideState.statuses, SIDE_STATUS_STEALTH_ROCK)
        sideState.timers.stealthRockType = TYPE_NAME_BY_ID.indexOf('GRASS')
      }
    }
  }

  // 35. Voodoo Power (src/abilities.cc:6813-6823): AbilityStatusEffect(MOVE_EFFECT_AFFECTS_USER | MOVE_EFFECT_BLEED) bleeds the attacker.
  // IS_MOVE_SPECIAL reads GetBattleMoveSplit (battle_util.c:8348-8357), which gSwapDamageCategory can flip; the sim carries no such
  // flag past damage calculation, so the declared split is used.
  if (abilityId === 'ABILITY_VOODOO_POWER') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      moveData?.split === 'SPECIAL' &&
      canBleed(state, attackerId, attackerId, statusDeps) &&
      state.rng.random16() % 100 < 30
    ) {
      queueOrApplyStatus(() => {
        const res = applyPrimaryStatusEffect(state, attackerId, targetId, MOVE_EFFECT_BLEED | MOVE_EFFECT_AFFECTS_USER, moveId, statusDeps, unmodelled, false, false, true)
        return res.applied && res.status ? { battlerId: attackerId, status: res.status } : null
      })
    }
  }

  // 36. Mummy (src/abilities.cc:2182-2195; BattleScript_MummyActivates, data/battle_scripts_1.s:10226-10229)
  // ReplaceAbility (battle_util.c:9325) writes abilities[0]; IsPersistentOrUnsuppressableAbility (:4790) reads GetBattlerAbility (abilities[0]).
  // Lingering Aroma is `Impl<ABILITY_MUMMY>.onDefender` (abilities.cc:5826-5828): the hook's `ability` is the holder's own, so it spreads itself.
  if (abilityId === 'ABILITY_MUMMY' || abilityId === 'ABILITY_LINGERING_AROMA') {
    const attackerPrimary = attacker.mon.abilities.ability ?? 'ABILITY_NONE'
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      !hasAbilityIgnoringSuppression(attacker, abilityId) &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !PERSISTENT_OR_UNSUPPRESSABLE_ABILITIES.includes(attackerPrimary) &&
      !doesBattlerHaveAbilityShield(attacker, deps)
    ) {
      updateAbilityStateForNewAbility(attacker, abilityId)
      attacker.mon.abilities.ability = abilityId
    }
  }

  // 37. Flammable Coat (src/abilities.cc:8320-8344; BattleScript_TargetFormChange, data/battle_scripts_1.s:8532-8540)
  // Handle-form-change cases 0-2 (battle_script_commands.c:7491-7512) are changeBattlerForm; `switchinabilities BS_ATTACKER` runs after
  // swapbattlerandtargetvia34, i.e. for the holder. CHECK(ShouldApplyOnHitEffect(battler) || (gBattleResources->flags->flags[battler] &
  // RESOURCE_FLAG_FLASH_FIRE)) (:8321-8322): a damaging hit on a live holder, or a Fire hit while already Flash-Fire-boosted.
  if (abilityId === 'ABILITY_FLAMMABLE_COAT') {
    if (
      ((targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && target.mon.hp > 0) || target.volatiles.flashFire) &&
      moveTypeMatches(moveData, 'FIRE') &&
      target.mon.speciesId === 'SPECIES_LUMBERING_SLOTH' &&
      !hasFlag(target.mon.status2, STATUS2_TRANSFORMED)
    ) {
      changeBattlerForm(state, targetId, 'SPECIES_LUMBERING_SLOTH_ENGULFED', deps.dataContext)
      applySwitchInAbilities(state, targetId, deps, unmodelled)
    }
  }

  // 38. Brain Overload / Power Leak (src/abilities.cc:11645-11655 / 10916-10926): CHECK(DidMoveHit()), then TryChangeBattleTerrain
  // (battle_util.c:3778-3795) for the holder; BattleScript_SurgeActivatesRet (data/battle_scripts_1.s:9957-9962) runs OnTerrainChanged.
  if (abilityId === 'ABILITY_BRAIN_OVERLOAD' || abilityId === 'ABILITY_POWER_LEAK') {
    const terrainFlag = abilityId === 'ABILITY_BRAIN_OVERLOAD' ? STATUS_FIELD_PSYCHIC_TERRAIN : STATUS_FIELD_ELECTRIC_TERRAIN
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && tryChangeBattleTerrain(state, targetId, terrainFlag, deps)) {
      dispatchOnTerrainChange(state, deps, unmodelled)
    }
  }

  // 39. Deflect (src/abilities.cc:12536-12544): Parry's shape without the contact check -- UseOutOfTurnAttack(MOVE_VACUUM_WAVE, 20).
  if (abilityId === 'ABILITY_DEFLECT') {
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && attacker.mon.hp > 0) {
      queueOutOfTurnAttack(state, deps, targetId, attackerId, abilityId, 'MOVE_VACUUM_WAVE', 20)
    }
  }

  // 40. Fog Machine (src/abilities.cc:10979-10993): ShouldApplyOnHitEffect(battler), no Fog yet; under primal weather
  // BattleScript_BlockedByPrimalWeatherRet (bs1:5587-5590) only shows the popup; else TryChangeBattleWeather + BattleScript_FogStartsReturn (bs1:9880-9886).
  if (abilityId === 'ABILITY_FOG_MACHINE') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      target.mon.hp > 0 &&
      !hasFlag(state.field.weather, WEATHER_FOG_ANY) &&
      !hasFlag(state.field.weather, WEATHER_PRIMAL_ANY) &&
      tryChangeBattleWeather(state, targetId, ENUM_WEATHER_FOG, true, deps)
    ) {
      dispatchOnWeatherChange(state, deps, unmodelled)
    }
  }

  // 41. Crispy Cream (src/abilities.cc:10838-10842): `Random() % 2 ? Flame Body : Freezing Point` -- the coin is drawn before either hook's own checks.
  if (abilityId === 'ABILITY_CRISPY_CREAM') {
    const flameBody = state.rng.random16() % 2 !== 0
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && attacker.mon.hp > 0) {
      const contact = isMoveMakingContact(moveData, attacker, attackerHoldEffect)
      if (flameBody) {
        // Flame Body (abilities.cc:1126-1134): contact 30, otherwise 20
        if (canBeBurned(state, attackerId, targetId, statusDeps) && state.rng.random16() % 100 < (contact ? 30 : 20)) {
          queueOrApplyStatus(() => {
            const res = applyPrimaryStatusEffect(state, targetId, attackerId, MOVE_EFFECT_BURN, moveId, statusDeps, unmodelled, false, false, true)
            return res.applied && res.status ? { battlerId: attackerId, status: res.status } : null
          })
        }
      } else if (canGetFrostbite(state, attackerId, targetId, statusDeps) && state.rng.random16() % 100 < (contact ? 20 : 30)) {
        // Freezing Point (abilities.cc:6360-6367): contact 20, otherwise 30
        queueOrApplyStatus(() => {
          const res = applyPrimaryStatusEffect(state, targetId, attackerId, MOVE_EFFECT_FROSTBITE, moveId, statusDeps, unmodelled, false, false, true)
          return res.applied && res.status ? { battlerId: attackerId, status: res.status } : null
        })
      }
    }
  }

  // 42. Malodor (src/abilities.cc:9853-9864): contact Gastro Acid on the attacker (BattleScript_StackAbilitySuppressedMessage is message-only).
  if (abilityId === 'ABILITY_MALODOR') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !hasFlag(attacker.statuses3, STATUS3_GASTRO_ACID) &&
      !doesBattlerHaveAbilityShield(attacker, deps)
    ) {
      attacker.statuses3 = setFlag(attacker.statuses3, STATUS3_GASTRO_ACID)
    }
  }

  // 43. Perish Body (src/abilities.cc:3469-3487; BattleScript_PerishBodyActivates bs1:7793-7797 is message-only): both mons get a 3-turn
  // perish count, the holder keeping an existing one.
  if (abilityId === 'ABILITY_PERISH_BODY') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      target.mon.hp > 0 &&
      attacker.mon.hp > 0 &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !hasFlag(attacker.statuses3, STATUS3_PERISH_SONG)
    ) {
      if (!hasFlag(target.statuses3, STATUS3_PERISH_SONG)) {
        target.statuses3 = setFlag(target.statuses3, STATUS3_PERISH_SONG)
        target.volatiles.perishSongTimer = 3
        target.volatiles.perishSongTimerStartValue = 3
      }
      attacker.statuses3 = setFlag(attacker.statuses3, STATUS3_PERISH_SONG)
      attacker.volatiles.perishSongTimer = 3
      attacker.volatiles.perishSongTimerStartValue = 3
    }
  }

  // 44. No Turning Back (src/abilities.cc:8307-8317; BattleScript_NoTurningBack bs1:1895-1902): once per holder, when the hit drops it to half HP or
  // below. trynoretreat BS_TARGET = VARIOUS_TRY_NO_RETREAT (battle_script_commands.c:8126-8133) sets only volatiles.noRetreat (unlike the No Retreat
  // move, no STATUS2_ESCAPE_PREVENTION), then BattleScript_AllStatsUp (bs1:7891-7925) raises the holder's five stats by 1.
  if (abilityId === 'ABILITY_NO_TURNING_BACK') {
    if (
      checkHalfHpAbility(target, hpDealt) &&
      !target.volatiles.abilityState[slotIndex] &&
      !target.volatiles.noRetreat &&
      !hasFlag(target.mon.status2, STATUS2_ESCAPE_PREVENTION)
    ) {
      target.volatiles.abilityState[slotIndex] = 1
      target.volatiles.noRetreat = true
      for (const statId of [STAT_ATK, STAT_DEF, STAT_SPEED, STAT_SPATK, STAT_SPDEF]) {
        const res = changeStatBuffsImplicit(
          state,
          targetId,
          targetId,
          1,
          statId,
          MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_ALLOW_PTR,
          true,
          { dataContext: deps.dataContext, grounding: deps.grounding },
          unmodelled,
          moveId,
        )
        if (res.delta !== 0) {
          result.statChanges.push({ battlerId: targetId, stat: statId, change: res.delta })
        }
      }
    }
  }

  // 45. Freezing Point (src/abilities.cc:6359-6367 FreezingPointOnEither) and Cryo Proficiency (:6387-6391: `Impl<ABILITY_FREEZING_POINT>.onDefender(...) |
  // CryoProficiencyHail(battler)`, a non-short-circuit `|`, so the Frostbite roll is drawn before the Hail check). Frostbite: ShouldApplyOnHitEffect(opponent),
  // CanGetFrostbite, then Random() % 100 < (contact ? 20 : 30); AbilityStatusEffectSafe(MOVE_EFFECT_FROSTBITE, battler, opponent) = holder inflicts, attacker receives.
  if (abilityId === 'ABILITY_FREEZING_POINT' || abilityId === 'ABILITY_CRYO_PROFICIENCY') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      canGetFrostbite(state, attackerId, targetId, statusDeps)
    ) {
      const chance = isMoveMakingContact(moveData, attacker, attackerHoldEffect) ? 20 : 30
      if (state.rng.random16() % 100 < chance) {
        queueOrApplyStatus(() => {
          const res = applyPrimaryStatusEffect(state, targetId, attackerId, MOVE_EFFECT_FROSTBITE, moveId, statusDeps, unmodelled, false, false, true)
          return res.applied && res.status ? { battlerId: attackerId, status: res.status } : null
        })
      }
    }
  }

  // 46. CryoProficiencyHail (src/abilities.cc:6373-6385): ShouldApplyOnHitEffect(battler), no Hail up; under primal weather BattleScript_BlockedByPrimalWeatherRet
  // (bs1:5587-5590) only shows the popup; else TryChangeBattleWeather(battler, ENUM_WEATHER_HAIL, TRUE) + BattleScript_CryoProficiencyActivates (bs1:9629-9634,
  // ends in BattleScript_OnWeatherChange). Same shape as Fog Machine.
  if (abilityId === 'ABILITY_CRYO_PROFICIENCY') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      target.mon.hp > 0 &&
      !hasFlag(state.field.weather, WEATHER_HAIL_ANY) &&
      !hasFlag(state.field.weather, WEATHER_PRIMAL_ANY) &&
      tryChangeBattleWeather(state, targetId, ENUM_WEATHER_HAIL, true, deps)
    ) {
      dispatchOnWeatherChange(state, deps, unmodelled)
    }
  }

  // 51. Spike Armor / Fragrant Daze / Hypnotic Touch, defender half (ON_EITHER hooks, abilities.cc:6798-6806 / 7792-7800 / 11267-11275): ShouldApplyOnHitEffect(opponent),
  // CanX(opponent), IsMoveMakingContact, Random() % 100 < chance, AbilityStatusEffectSafe(effect, battler, opponent) = holder inflicts, the attacker receives.
  const contactStatus = ON_EITHER_CONTACT_STATUS[abilityId]
  if (contactStatus) {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      contactStatus.can(state, attackerId, targetId, statusDeps) &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      state.rng.random16() % 100 < contactStatus.chance
    ) {
      queueOrApplyStatus(() => {
        const res = applyPrimaryStatusEffect(state, targetId, attackerId, contactStatus.effect, moveId, statusDeps, unmodelled, false, false, true)
        return res.applied && res.status ? { battlerId: attackerId, status: res.status } : null
      })
    }
  }

  // 52. Magical Dust, defender half (src/abilities.cc:3990-4003 MagicalDustOnEither): ShouldApplyOnHitEffect(opponent), contact, opponent not already Psychic ->
  // type1 = type2 = Psychic, type3 = Mystery (BattleScript_StackBecameTheTypeFull is message-only).
  if (abilityId === 'ABILITY_MAGICAL_DUST') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !attacker.mon.types.includes('PSYCHIC')
    ) {
      attacker.mon.types = ['PSYCHIC', 'PSYCHIC', 'MYSTERY']
    }
  }

  // 47. Resilience (src/abilities.cc:12161-12175; BattleScript_ResilienceActivates bs1:12582-12589): once per holder, when the hit takes it from above half
  // HP to half or below (CheckHalfHpAbility, battle_util.c:9043-9048), CanBattlerHeal, and GetSingleUseAbilityCounter is 0 (-1, "no such ability slot", is
  // also non-zero and blocks). Heals maxHP / 4 (minimum 1) through the passive-damage path of datahpupdate (capped at max HP).
  if (abilityId === 'ABILITY_RESILIENCE') {
    if (
      checkHalfHpAbility(target, hpDealt) &&
      canBattlerHeal(state, targetId, target, unmodelled, deps.dataContext) &&
      getSingleUseAbilityCounter(state, targetId, abilityId, deps.dataContext) === 0
    ) {
      const heal = Math.max(1, Math.floor(target.mon.maxHp / 4))
      target.mon.hp = Math.min(target.mon.maxHp, target.mon.hp + heal)
      syncPartyHp(state, targetId)
      setSingleUseAbilityCounter(state, targetId, abilityId, 1, deps.dataContext)
    }
  }

  // 48. Wind Chimes (src/abilities.cc:12513-12522): Deflect's shape with Hyper Voice at power 30 -- ShouldApplyOnHitEffect(attacker), no contact check.
  if (abilityId === 'ABILITY_WIND_CHIMES') {
    if (targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt) && attacker.mon.hp > 0) {
      queueOutOfTurnAttack(state, deps, targetId, attackerId, abilityId, 'MOVE_HYPER_VOICE', 30)
    }
  }

  // 49. Victory Bomb (src/abilities.cc:9005-9012; the onDefender is :9007-9012) and Unstable Core (:12524-12528 = `Impl<ABILITY_AFTERMATH>.onDefender`, :1662-1669): CHECK_NOT(IsBattlerAlive(battler)),
  // then UseOutOfTurnAttack(battler, attacker, ability, move, 100). The fainted holder is allowed because the move is EFFECT_EXPLOSION (battle_util.c:3764).
  // Aftermath/Unstable Core pick Outburst over Explosion when GetHighestAttackingStatId(battler, TRUE) is Sp. Atk (ties go to Attack).
  if (abilityId === 'ABILITY_VICTORY_BOMB') {
    // CHECK_NOT(IsBattlerAlive(battler)) is the hook's only gate (:9008).
    if (!isBattlerAlive(state, targetId)) {
      queueOutOfTurnAttack(state, deps, targetId, attackerId, abilityId, 'MOVE_EXPLOSION', 100)
    }
  }
  if (abilityId === 'ABILITY_UNSTABLE_CORE') {
    // CHECK_NOT(IsBattlerAlive(battler)) is the hook's only gate (:1663, aliased at :12526).
    if (!isBattlerAlive(state, targetId)) {
      const highestStat = getHighestAttackingStatId(state, targetId, deps.statStageRatios)
      queueOutOfTurnAttack(state, deps, targetId, attackerId, abilityId, highestStat === STAT_SPATK ? 'MOVE_OUTBURST' : 'MOVE_EXPLOSION', 100)
    }
  }
  // Aftermath's own onDefender (src/abilities.cc:1662-1669): CHECK_NOT(IsBattlerAlive(battler)), then
  // UseOutOfTurnAttack(battler, attacker, ability, highestStat == STAT_SPATK ? MOVE_OUTBURST :
  // MOVE_EXPLOSION, 100) and return FALSE. Exactly the Unstable Core body above (:12525-12528 aliases
  // this hook); both moves are EFFECT_EXPLOSION, so queueOutOfTurnAttack permits the fainted holder
  // (battle_util.c:3764).
  if (abilityId === 'ABILITY_AFTERMATH') {
    // CHECK_NOT(IsBattlerAlive(battler)) is the hook's only gate (:1663).
    if (!isBattlerAlive(state, targetId)) {
      const highestStat = getHighestAttackingStatId(state, targetId, deps.statStageRatios)
      queueOutOfTurnAttack(state, deps, targetId, attackerId, abilityId, highestStat === STAT_SPATK ? 'MOVE_OUTBURST' : 'MOVE_EXPLOSION', 100)
    }
  }

  // 50. Wandering Spirit (src/abilities.cc:3490-3515; BattleScript_WanderingSpiritActivates bs1:10242-10248, ..._Swap :10231-10240 is popups only): swap slot-0
  // abilities with a contact attacker. GetBattlerAbility(battler) == ability means only the holder's slot 0 counts (an innate Wandering Spirit does nothing).
  // The two UpdateAbilityStateIndicesForNewAbility calls (battle_util.c:8819-8862) pass the attacker's and the holder's OWN current ability, so as written they
  // are identity remaps; ported as written, not "fixed" to pass the incoming ability. The script then runs `switchinabilities` for the attacker and the
  // holder (VARIOUS_SWITCHIN_ABILITIES, battle_script_commands.c:7090-7101; REQUIRE alive), which applySwitchInAbilities mirrors.
  if (abilityId === 'ABILITY_WANDERING_SPIRIT') {
    const attackerPrimary = attacker.mon.abilities.ability ?? 'ABILITY_NONE'
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      target.mon.abilities.ability === abilityId &&
      !hasAbilityIgnoringSuppression(attacker, abilityId) &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !PERSISTENT_OR_UNSUPPRESSABLE_ABILITIES.includes(attackerPrimary) &&
      !doesBattlerHaveAbilityShield(attacker, deps)
    ) {
      updateAbilityStateForNewAbility(attacker, attackerPrimary)
      updateAbilityStateForNewAbility(target, abilityId)
      target.mon.abilities.ability = attacker.mon.abilities.ability
      attacker.mon.abilities.ability = abilityId
      applySwitchInAbilities(state, attackerId, deps, unmodelled)
      applySwitchInAbilities(state, targetId, deps, unmodelled)
    }
  }

  // 51. Drakelp Head (src/abilities.cc:12055-12079). CHECK(DidMoveHit()) is read
  // as "the move dealt damage" like the other defender ports; the single-use
  // counter makes it one-shot and is set BEFORE the stat-drop gate
  // (:12060-12062), so a blocked drop still spends it. ShouldApplyOnHitEffect
  // (attacker) = DidMoveHit && IsBattlerAlive(attacker);
  // StatLowerableOrMirrorArmor(attacker, STAT_ATK) is
  // canLowerStatOrMirrorArmor. AbilityStatusEffectSafe(MOVE_EFFECT_ATK_MINUS_1,
  // battler, attacker) makes the HOLDER gBattlerAttacker and the attacker
  // gBattlerTarget (data/battle_scripts_1.s:10588-10594), so the attacker's
  // Attack is the stat that drops.
  // The reform handler (DrakelpHeadReformHandler, :12044-12053) is ported: formChange.ts's
  // drakelpHeadReformHandler runs from switchInAbility.ts's onEntry pass and onWeather.ts's
  // dispatchOnTerrainChange, so a toxic terrain or a repeated switch-in clears the counter.
  if (abilityId === 'ABILITY_DRAKELP_HEAD') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      getSingleUseAbilityCounter(state, targetId, abilityId, deps.dataContext) === 0
    ) {
      setSingleUseAbilityCounter(state, targetId, abilityId, 1, deps.dataContext)
      const canLowerStat = attacker.mon.hp > 0 && canLowerStatOrMirrorArmor(state, attackerId, STAT_ATK, deps.dataContext)
      if (canLowerStat) {
        // AbilityStatusEffectSafe's gBattleScripting.moveEffect write is deferred to the post-loop flush
        // (abilities.cc:277-284; battle_util.c:4485-4489; battle_scripts_1.s:10588-10598); the counter
        // write above stays at hook time even if a later slot overwrites the effect. The Safe script
        // copies the holder into gBattlerAttacker, so applyAbilityStatDrop keeps testing Sheer Force on
        // the holder and the Substitute gate against the move's attacker, as in the C.
        queueOrApplyStatChanges((statChanges) => {
          if (attacker.mon.hp === 0) return // gEffectBattler HP 0 gate, battle_script_commands.c:2363-2385
          applyAbilityStatDrop(state, targetId, attackerId, STAT_ATK, moveId, deps, statusDeps, unmodelled, { statChanges })
        })
      }
    }
  }

  // 53. Chuckster (src/abilities.cc:10438-10463): CHECK_NOT(GetAbilityState(battler, ability)),
  // CHECK(DidMoveHit()) (read as "the move dealt damage", like the other defender ports),
  // CHECK(IsMoveMakingContact(move, attacker)). The state is set HERE, at hook time, and the
  // scheduled entry carries no setAbilityState, so a drain that is later filtered (the attacker
  // cannot switch) still spends the ability. The 0.5x contact reduction (:10464-10469) reads the
  // same state on the damage side, which the sim's damage path does not derive from abilityState.
  if (abilityId === 'ABILITY_CHUCKSTER') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      !target.volatiles.abilityState[slotIndex] &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect)
    ) {
      target.volatiles.abilityState[slotIndex] = 1
      // battle_util.c:369-376, no `.setAbilityState`: this hook already spent it.
      tryScheduleSwitch(state, {
        ability: abilityId,
        setAbilityState: false,
        switchingBattler: attackerId,
        sourceBattler: targetId,
      })
    }
  }

  // 54. Restraining Order (src/abilities.cc:8579-8597): CHECK_NOT(GetAbilityState(battler, ability)),
  // CHECK(ShouldApplyOnHitEffect(attacker)) (DidMoveHit && IsBattlerAlive(attacker), battle_util.c:4062),
  // CHECK(CanBattlerBeForceSwitched(attacker)) (battle_util.c:2608-2616): alive, CanBattlerSwitch,
  // BATTLE_TYPE_TRAINER, not BATTLE_TYPE_ARENA, CountUsablePartyMons nonzero. Contact is NOT required.
  // `.setAbilityState` is TRUE, so the DRAIN sets the state after re-checking the ability is still
  // present; a schedule that the drain filters leaves the ability armed.
  if (abilityId === 'ABILITY_RESTRAINING_ORDER') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      !target.volatiles.abilityState[slotIndex] &&
      canBattlerSwitch(state, attackerId) &&
      hasFlag(state.battleTypeFlags, BATTLE_TYPE_TRAINER) &&
      !hasFlag(state.battleTypeFlags, BATTLE_TYPE_ARENA) &&
      countUsablePartyMons(state, attackerId) !== 0
    ) {
      tryScheduleSwitch(state, {
        ability: abilityId,
        setAbilityState: true,
        switchingBattler: attackerId,
        sourceBattler: targetId,
      })
    }
  }

  // Gulp Missile onDefender (src/abilities.cc:3289-3301; Gorging script data/battle_scripts_1.s:7799-7836,
  // Gulping :7837-7880). CHECK(ShouldApplyOnHitEffect(attacker)) -> the hit dealt damage and the attacker is
  // alive. The holder must still be Cramorant-Gorging or -Gulping. gBattleMoveDamage = attacker.maxHP / 4,
  // floored to a minimum of 1 (:3294-3295), dealt to the ATTACKER (healthbarupdate/datahpupdate BS_ATTACKER)
  // unless the attacker is Magic Guard protected (`jumpifmagicguard BS_ATTACKER`, :7806 / :7844). If that
  // damage faints the attacker, `getbattlerfainted BS_ATTACKER; jumpifbyte CMP_EQUAL, ..., NoSecondEffect...`
  // (:7810-7811 / :7849-7850) skips the secondary effect. The Gulping Clear Amulet jump (:7850) sits
  // AFTER the Magic Guard jump's landing label (:7851), so a Magic Guard attacker is never checked for
  // the amulet at the script level. Either way the holder reverts to SPECIES_CRAMORANT
  // (:3292-3293, the write after the script at :3296) and the script runs `switchinabilities BS_ATTACKER`
  // after swapbattlerandtargetvia34 (:7820 / :7859 -- after the swap BS_ATTACKER is the holder), which is
  // applySwitchInAbilities for the holder, exactly as the onAttacker half's BattleScript_AttackerFormChange.
  if (abilityId === 'ABILITY_GULP_MISSILE') {
    const species = target.mon.speciesId
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 && // ShouldApplyOnHitEffect(attacker)
      (species === 'SPECIES_CRAMORANT_GORGING' || species === 'SPECIES_CRAMORANT_GULPING')
    ) {
      const gorging = species === 'SPECIES_CRAMORANT_GORGING'
      let attackerFainted = false
      // `jumpifmagicguard BS_ATTACKER, BattleScript_GulpMissileNoDmgGulping` (:7844) jumps PAST the
      // healthbarupdate/datahpupdate/tryfaintmon AND the `jumpifholdeffect BS_ATTACKER,
      // HOLD_EFFECT_CLEAR_AMULET` line (:7850), landing on BattleScript_GulpMissileNoDmgGulping
      // (:7851), which falls through into BattleScript_GulpMissileDoDefense. So the amulet check is
      // reached only when the damage path ran: a Magic Guard attacker holding Clear Amulet still
      // reaches `statbuffchange` (ChangeStatBuffs itself re-checks HOLD_EFFECT_CLEAR_AMULET at
      // battle_script_commands.c:9827 and blocks the stage drop when !certain && !affectsUser).
      const magicGuardProtected = isMagicGuardProtected(state, attacker, deps.dataContext)
      if (!magicGuardProtected) {
        const dmg = Math.max(1, Math.trunc(attacker.mon.maxHp / 4))
        applyDamage(state, attackerId, dmg, fainted, deps, undefined, false, false, unmodelled)
        result.attackerDamage += dmg
        attackerFainted = attacker.mon.hp === 0
      }
      // UpdateAbilityStateIndicesForNewSpecies + the species write + the form-change animation is the
      // same changeBattlerForm call the onAttacker half makes; `switchinabilities` is applySwitchInAbilities.
      changeBattlerForm(state, targetId, 'SPECIES_CRAMORANT', deps.dataContext)
      applySwitchInAbilities(state, targetId, deps, unmodelled)
      if (!attackerFainted) {
        if (gorging) {
          // BattleScript_GulpMissileDoParalyze (data/battle_scripts_1.s:7821-7835): swapattackerwithtarget;
          // setmoveeffect MOVE_EFFECT_PARALYSIS; seteffectprimary; swap back. After the swap gBattlerAttacker
          // is the holder, so the holder is the effect's source and the attacker its recipient (Static's
          // argument order), and seteffectprimary is the sim's primary=true path.
          const res = applyPrimaryStatusEffect(state, targetId, attackerId, MOVE_EFFECT_PARALYSIS, moveId, statusDeps, unmodelled)
          if (res.applied && res.status) {
            result.statusApplied = { battlerId: attackerId, status: res.status }
          }
        } else if (magicGuardProtected || attackerHoldEffect !== 'HOLD_EFFECT_CLEAR_AMULET') {
          // BattleScript_GulpMissileDoDefense (data/battle_scripts_1.s:7860-7870). The Clear Amulet
          // jump is :7850 and is unreachable for a Magic Guard attacker: the :7844 jump lands on
          // :7851, one line past it. `statbuffchange STAT_BUFF_NOT_PROTECT_AFFECTED` targets
          // gBattlerAttacker after the script's swapattackerwithtarget, i.e. the move's attacker, and
          // its `changedStatsBattlerId` is also that same attacker, so no onStatLowered dispatch fires
          // (battle_util.c:1222-1255).
          const dropRes = changeStatBuffs(
            state,
            attackerId,
            attackerId,
            targetId,
            -1,
            STAT_DEF,
            STAT_BUFF_NOT_PROTECT_AFFECTED,
            true,
            { dataContext: deps.dataContext, grounding: deps.grounding },
            unmodelled,
            moveId,
          )
          if (dropRes.delta !== 0) {
            result.statChanges.push({ battlerId: attackerId, stat: STAT_DEF, change: dropRes.delta })
          }
        }
      }
    }
  }

  // ---- Cycle 145: the defender halves of eight ON_EITHER / onDefender abilities. On every path below
  // holder = target / targetId and the C's `opponent` / `attacker` = attacker / attackerId (the mon that
  // used the move). ShouldApplyOnHitEffect(x) is DidMoveHit() && IsBattlerAlive(x) (battle_util.c:4062),
  // read as `targetDamage > 0 && x alive` exactly as Soul Linker above (:1447-1449) and Talon Trap do.

  // Arc Flash onDefender (src/abilities.cc:8091-8098): CHECK(ShouldApplyOnHitEffect(attacker)),
  // CHECK(CanBeBurned(attacker)), CHECK(Random() % 2) -- the draw is taken only after the first two
  // checks, and the burn lands when it is non-zero -- then AbilityStatusEffect(MOVE_EFFECT_BURN |
  // MOVE_EFFECT_AFFECTS_USER) (:263-268). AFFECTS_USER flips SetMoveEffect's gEffectBattler to
  // gBattlerAttacker (battle_script_commands.c:2330-2343), i.e. the move's attacker. AbilityStatusEffect
  // sets HITMARKER_IGNORE_SAFEGUARD before seteffectsecondary, so pass ignoreSafeguard = true; the
  // AFFECTS_USER arm skips the Substitute gate itself, and the Sheer Force gate is still applied against
  // gBattlerAttacker by applyPrimaryStatusEffect :1633. The attacker half at :4370 is the same lambda's
  // ON_EITHER sibling (paralysis on the target).
  if (abilityId === 'ABILITY_ARC_FLASH') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 && // ShouldApplyOnHitEffect(attacker)
      canBeBurned(state, attackerId, targetId, statusDeps) &&
      state.rng.random16() % 2 !== 0
    ) {
      queueOrApplyStatus(() => {
        const res = applyPrimaryStatusEffect(
          state,
          attackerId,
          targetId,
          MOVE_EFFECT_BURN | MOVE_EFFECT_AFFECTS_USER,
          moveId,
          statusDeps,
          unmodelled,
          false,
          false,
          true,
        )
        return res.applied && res.status ? { battlerId: attackerId, status: res.status } : null
      })
    }
  }

  // Blood Stain onDefender (src/abilities.cc:8372-8385; ON_EITHER(BloodStain) assigned to both hooks by
  // ON_EITHER_ABILITY at :54). Holder = target, opponent = attacker, so the ATTACKER's ability is the one
  // replaced. Checks in C order: ShouldApplyOnHitEffect(opponent), IsMoveMakingContact(move, gBattlerAttacker),
  // !IsPersistentOrUnsuppressableAbility(GetBattlerAbility(opponent)), !HasAbilityIgnoringSuppression(opponent,
  // ability), !DoesBattlerHaveAbilityShield(opponent). Writes (:8382-8385): UpdateAbilityStateIndicesForNewAbility,
  // ReplaceAbility (abilities[0], battle_util.c:9325), then DisableSwitchInAbility (:3922-3927). No rng.
  // This is the attacker-half block at :4591-4610 with the roles swapped.
  if (abilityId === 'ABILITY_BLOOD_STAIN') {
    const attackerPrimary = attacker.mon.abilities.ability ?? 'ABILITY_NONE'
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 && // ShouldApplyOnHitEffect(opponent)
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !PERSISTENT_OR_UNSUPPRESSABLE_ABILITIES.includes(attackerPrimary) &&
      !hasAbilityIgnoringSuppression(attacker, abilityId) &&
      !doesBattlerHaveAbilityShield(attacker, deps)
    ) {
      updateAbilityStateForNewAbility(attacker, abilityId)
      attacker.mon.abilities.ability = abilityId
      disableSwitchInAbility(state, attackerId, abilityId, deps.dataContext)
    }
  }

  // Daybreak onDefender (src/abilities.cc:9193-9200; ON_EITHER(Daybreak) at :9201-9203). Checks in C
  // order: ShouldApplyOnHitEffect(opponent), CanBeBurned(opponent), IsMoveMakingContact(move,
  // gBattlerAttacker). Then AbilityStatusEffectSafe(MOVE_EFFECT_BURN, battler, opponent) (:277-283):
  // the Safe variant re-points gBattlerAttacker/gBattlerTarget at (battler = holder, opponent = attacker)
  // around seteffectsecondary, so the holder is the source and the move's attacker the recipient -- the
  // Flame Body argument order above (:1549-1556). No roll.
  if (abilityId === 'ABILITY_DAYBREAK') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 && // ShouldApplyOnHitEffect(opponent)
      canBeBurned(state, attackerId, targetId, statusDeps) &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect)
    ) {
      queueOrApplyStatus(() => {
        const res = applyPrimaryStatusEffect(state, targetId, attackerId, MOVE_EFFECT_BURN, moveId, statusDeps, unmodelled, false, false, true)
        return res.applied && res.status ? { battlerId: attackerId, status: res.status } : null
      })
    }
  }

  // Menacing Situation onDefender (src/abilities.cc:7904-7919 via ON_EITHER_ABILITY :54). Checks in C
  // order: ShouldApplyOnHitEffect(opponent), IsMoveMakingContact(move, gBattlerAttacker),
  // CHECK_NOT(gVolatileStructs[opponent].fear), CHECK(Random() % 100 < 30). Then
  // BattleScript_AbilitySetFear (data/battle_scripts_1.s:10600-10605) copies gStackBattler1 = battler
  // (the holder) into gBattlerAttacker and gStackBattler2 = opponent (the attacker) into gBattlerTarget,
  // then `setmoveeffect MOVE_EFFECT_FEAR; seteffectprimary`. So the Fear lands on the move's attacker
  // while the Sheer Force and Substitute gates inside SetMoveEffect are asked about the HOLDER as the
  // effect's source. applyAbilityOnHitStatus (the attacker-half helper at :3364-3377) is exactly that
  // shape when called with the two ids swapped: its first id is the effect's source and its second is
  // the recipient. HITMARKER_IGNORE_SAFEGUARD is already baked into that helper.
  if (abilityId === 'ABILITY_MENACING_SITUATION') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 && // ShouldApplyOnHitEffect(opponent)
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !attacker.volatiles.fear &&
      !hasFlag(attacker.statuses4, STATUS4_FEAR) &&
      state.rng.random16() % 100 < 30
    ) {
      applyAbilityOnHitStatus(state, 'FEAR', targetId, attackerId, moveId, statusDeps, unmodelled, result)
    }
  }

  // Woodland Curse onDefender (src/abilities.cc:9835-9846 via ON_EITHER_ABILITY :54). Checks:
  // ShouldApplyOnHitEffect(opponent), IsMoveMakingContact, CHECK_NOT(IS_BATTLER_OF_TYPE(opponent,
  // TYPE_GRASS)) -- IS_BATTLER_OF_TYPE reads type1/type2/type3, include/battle.h:753-754 -- then the single
  // write `gBattleMons[opponent].type3 = TYPE_GRASS` (:9842). type1/type2 are untouched. BattleScript_
  // StackAddedTheTypeRet (data/battle_scripts_1.s:9162) is the message alone. The attacker half at
  // :5098-5108 is the same lambda with the roles swapped.
  if (abilityId === 'ABILITY_WOODLAND_CURSE') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 && // ShouldApplyOnHitEffect(opponent)
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !attacker.mon.types.includes('GRASS')
    ) {
      attacker.mon.types = [attacker.mon.types[0], attacker.mon.types[1], 'GRASS']
    }
  }

  // Wimp Out / Emergency Exit onDefender (src/abilities.cc:2616-2643; Emergency Exit is
  // `Impl<ABILITY_WIMP_OUT>.onDefender` at :2645-2647, so both ids share this branch). Checks in C order:
  // CheckHalfHpAbility(battler, attacker) (battle_util.c:9043-9048 -- above half before the hit, at or
  // below half after, still alive; sim helper checkHalfHpAbility at :1140), CHECK_NOT(TestSheerForceFlag(
  // attacker, gCurrentMove)), CanBattlerBeForceSwitched(battler) (abilities.cc:2608-2616: alive,
  // CanBattlerSwitch, BATTLE_TYPE_TRAINER, not BATTLE_TYPE_ARENA, CountUsablePartyMons nonzero -- the
  // Restraining Order shape at :2893-2917). TryScheduleSwitch (:2632-2638) names the HOLDER as both
  // switchingBattler and sourceBattler, with no .setAbilityState (the hook itself spends nothing), and the
  // C returns FALSE. The wild/trainer script choice at :2626-2630 only picks a message; the trainer flag is
  // already required by CanBattlerBeForceSwitched, so the hook is unreachable in a wild battle. The drain
  // (turn.ts:4254 drainQueuedSwitches) runs a self-switch entry through the SWITCH_ABILITY filters
  // (battle_util.c:787-816) and then the Emergency Exit script's switch (no forced-switch blocks).
  if (abilityId === 'ABILITY_WIMP_OUT' || abilityId === 'ABILITY_EMERGENCY_EXIT') {
    if (
      checkHalfHpAbility(target, hpDealt) &&
      !testSheerForceFlag(state, attackerId, moveId, statusDeps) &&
      isBattlerAlive(state, targetId) &&
      canBattlerSwitch(state, targetId) &&
      hasFlag(state.battleTypeFlags, BATTLE_TYPE_TRAINER) &&
      !hasFlag(state.battleTypeFlags, BATTLE_TYPE_ARENA) &&
      countUsablePartyMons(state, targetId) !== 0
    ) {
      tryScheduleSwitch(state, {
        ability: abilityId,
        setAbilityState: false,
        switchingBattler: targetId,
        sourceBattler: targetId,
        script: 'EMERGENCY_EXIT',
      })
    }
  }

  // Patchwork onDefender (src/abilities.cc:8645-8655). `triggeringBattler =
  // GetOncePerTurnAbilityCounter(battler, ability) - 1`; CHECK(triggeringBattler == attacker); then
  // SetOncePerTurnAbilityCounter(battler, ability, 0) -- the reset happens whether or not the two checks
  // after it pass; CHECK(IsBattlerAlive(attacker)); CHECK_NOT(gBattleMons[attacker].status2 &
  // STATUS2_CURSED); then AbilityStatusEffect(MOVE_EFFECT_CURSE | MOVE_EFFECT_AFFECTS_USER), which flips
  // SetMoveEffect's gEffectBattler to the move's attacker (battle_script_commands.c:2330-2343, :2721-2726).
  // SetMoveEffect returns early when TestSheerForceFlag(gBattlerAttacker, gCurrentMove) (:2358-2362).
  // The counter is written by onDisguise (:8638-8644, write at :8641, `gBattlerAttacker + 1`) when Disguise busts;
  // Disguise busting has no damage-path hook in the sim, so the counter is never written, and the write is not invented
  // here. The status2 write is the one Haunted Spirit (:2165) and Wings of Pestilence (:3077) use.
  if (abilityId === 'ABILITY_PATCHWORK') {
    const note = 'move-end ABILITY_PATCHWORK onDisguise hook (pipeline/.upstream/eliteredux-source/src/abilities.cc:8638-8644) is not modelled yet'
    if (!unmodelled.includes(note)) {
      unmodelled.push(note)
    }
    const triggeringBattler = getOncePerTurnAbilityCounter(state, targetId, abilityId, deps.dataContext) - 1
    if (triggeringBattler === attackerId) {
      setOncePerTurnAbilityCounter(state, targetId, abilityId, 0, deps.dataContext)
      if (
        attacker.mon.hp > 0 &&
        !hasFlag(attacker.mon.status2, STATUS2_CURSED) &&
        !testSheerForceFlag(state, attackerId, moveId, statusDeps)
      ) {
        // The hook ends in AbilityStatusEffect(MOVE_EFFECT_CURSE | MOVE_EFFECT_AFFECTS_USER)
        // (abilities.cc:8653), so the curse is queued like every other AbilityStatusEffect.
        queueOrApplyStatus(() => {
          attacker.mon.status2 = setFlag(attacker.mon.status2, STATUS2_CURSED)
          return { battlerId: attackerId, status: 'CURSE' }
        })
      }
    }
  }

  // Talon Trap, onDefender half (src/abilities.cc:4713-4730 via ON_EITHER_ABILITY, :54). Holder =
  // target, opponent = attacker.
  if (abilityId === 'ABILITY_TALON_TRAP') {
    tryTalonTrapWrap(state, deps, targetId, attackerId, attackerId, targetId, moveData, targetDamage, hpDealt, attackerHoldEffect)
  }

  return result
}

type AteStatusSpec = {
  type: string
  effect: number | 'DRENCH' | 'ATTRACT' | 'FEAR'
  can: (state: BattleState, attackerId: number, targetId: number, deps: StatusDeps) => boolean
}

/** abilities.cc "-ate" status abilities: attacker type == move type -> 10% status on the target. */
export const ATE_ON_HIT_STATUS: Record<string, AteStatusSpec> = {
  ABILITY_HYDRATE: { type: 'WATER', effect: 'DRENCH', can: (st, a, t, d) => canBeDrenched(st, t, a, d) },
  ABILITY_PIXILATE: { type: 'FAIRY', effect: 'ATTRACT', can: (st, a, t, d) => canInfatuate(st, a, t, d) },
  ABILITY_STRIKER_PIXILATE: { type: 'FAIRY', effect: 'ATTRACT', can: (st, a, t, d) => canInfatuate(st, a, t, d) },
  ABILITY_UNICORN: { type: 'FAIRY', effect: 'ATTRACT', can: (st, a, t, d) => canInfatuate(st, a, t, d) },
  ABILITY_MINERALIZE: { type: 'ROCK', effect: MOVE_EFFECT_BLEED, can: (st, a, t, d) => canBleed(st, t, a, d) },
  ABILITY_LEAD_CLAWS: { type: 'ROCK', effect: MOVE_EFFECT_BLEED, can: (st, a, t, d) => canBleed(st, t, a, d) },
  ABILITY_GALVANIZE: { type: 'ELECTRIC', effect: MOVE_EFFECT_PARALYSIS, can: (st, a, t, d) => canBeParalyzed(st, a, t, d) },
  ABILITY_ATOMIC_BURST: { type: 'ELECTRIC', effect: MOVE_EFFECT_PARALYSIS, can: (st, a, t, d) => canBeParalyzed(st, a, t, d) },
  ABILITY_REFRIGERATE: { type: 'ICE', effect: MOVE_EFFECT_FROSTBITE, can: (st, a, t, d) => canGetFrostbite(st, t, a, d) },
  ABILITY_INTOXICATE: { type: 'POISON', effect: MOVE_EFFECT_TOXIC, can: (st, a, t, d) => canBePoisoned(st, a, t, 'MOVE_NONE', d) },
  ABILITY_SLUDGY_MIX: { type: 'POISON', effect: MOVE_EFFECT_TOXIC, can: (st, a, t, d) => canBePoisoned(st, a, t, 'MOVE_NONE', d) },
  ABILITY_EMANATE: { type: 'PSYCHIC', effect: MOVE_EFFECT_CONFUSION, can: (st, a, t, d) => canBeConfused(st, t, a, d) },
  ABILITY_ENLIGHTENED: { type: 'PSYCHIC', effect: MOVE_EFFECT_CONFUSION, can: (st, a, t, d) => canBeConfused(st, t, a, d) },
  ABILITY_IMMOLATE: { type: 'FIRE', effect: MOVE_EFFECT_BURN, can: (st, a, t, d) => canBeBurned(st, t, a, d) },
  ABILITY_SOLAR_FLARE: { type: 'FIRE', effect: MOVE_EFFECT_BURN, can: (st, a, t, d) => canBeBurned(st, t, a, d) },
  ABILITY_SPECTRALIZE: { type: 'GHOST', effect: 'FEAR', can: (st, _a, t, _d) => Boolean(st.battlers[t] && !st.battlers[t]!.volatiles.fear && !hasFlag(st.battlers[t]!.statuses4, STATUS4_FEAR)) },
  ABILITY_DEVIATE: { type: 'DARK', effect: MOVE_EFFECT_ENRAGE, can: (st, _a, t, _d) => Boolean(st.battlers[t] && !hasFlag(st.battlers[t]!.mon.status2, STATUS2_ENRAGED)) },
  ABILITY_MOB_BOSS: { type: 'DARK', effect: MOVE_EFFECT_ENRAGE, can: (st, _a, t, _d) => Boolean(st.battlers[t] && !hasFlag(st.battlers[t]!.mon.status2, STATUS2_ENRAGED)) },
}

/** CanBeDisabled (src/battle_util.c:5019-5022): no disabledMove yet and not ability-protected (CHECK_RESTRICTING). */
function canBeDisabled(state: BattleState, targetId: number, attackerId: number, statusDeps: StatusDeps): boolean {
  const target = state.battlers[targetId]
  if (!target) return false
  return target.volatiles.disabledMove === null && isAbilityStatusProtected(state, targetId, CHECK_RESTRICTING, attackerId, statusDeps) === null
}

/** AbilityStatusEffect (abilities.cc:263-268): sets gBattleScripting.moveEffect and runs BattleScript_AbilityStatusEffect, ignoring Safeguard. */
function applyAbilityOnHitStatus(
  state: BattleState,
  effect: number | 'DRENCH' | 'ATTRACT' | 'FEAR' | 'CURSE' | 'PREVENT_ESCAPE' | 'DISABLE',
  attackerId: number,
  targetId: number,
  moveId: string,
  statusDeps: StatusDeps,
  unmodelled: string[],
  result: { statusApplied: StatusAppliedOutcome | null },
): void {
  const target = state.battlers[targetId]
  if (!target || target.mon.hp === 0) return

  if (testSheerForceFlag(state, attackerId, moveId, statusDeps)) return
  if (doesSubstituteBlockMove(state, attackerId, targetId, moveId, statusDeps, unmodelled)) return

  if (effect === 'DRENCH') {
    if (applyDrenchEffect(state, targetId, attackerId, statusDeps)) {
      result.statusApplied = { battlerId: targetId, status: 'DRENCH' }
    }
    return
  }
  if (effect === 'ATTRACT') {
    if (applyAttractEffect(state, attackerId, targetId, statusDeps)) {
      result.statusApplied = { battlerId: targetId, status: 'INFATUATION' }
    }
    return
  }
  if (effect === 'FEAR') {
    if (applyFearEffect(state, targetId)) {
      result.statusApplied = { battlerId: targetId, status: 'FEAR' }
    }
    return
  }
  if (effect === 'CURSE') {
    // MOVE_EFFECT_CURSE (battle_script_commands.c:2721-2726)
    if (!hasFlag(target.mon.status2, STATUS2_CURSED)) {
      target.mon.status2 = setFlag(target.mon.status2, STATUS2_CURSED)
      result.statusApplied = { battlerId: targetId, status: 'CURSE' }
    }
    return
  }
  if (effect === 'PREVENT_ESCAPE') {
    // MOVE_EFFECT_PREVENT_ESCAPE (battle_script_commands.c:2823-2826): no already-set check in the case itself
    target.mon.status2 = setFlag(target.mon.status2, STATUS2_ESCAPE_PREVENTION)
    target.volatiles.battlerPreventingEscape = attackerId
    result.statusApplied = { battlerId: targetId, status: 'ESCAPE_PREVENTION' }
    return
  }
  if (effect === 'DISABLE') {
    // MOVE_EFFECT_DISABLE (battle_script_commands.c:2955-2959): CanBeDisabled, then DisableLastUsedMove (:10714-10737; B_DISABLE_TURNS GEN_7 -> 4)
    const lastMove = target.lastMove
    const moveIdx = lastMove ? target.mon.moves.indexOf(lastMove) : -1
    if (canBeDisabled(state, targetId, attackerId, statusDeps) && moveIdx !== -1 && (target.mon.pp[moveIdx] ?? 0) !== 0) {
      target.volatiles.disabledMove = lastMove
      target.volatiles.disableTimer = 4
      target.volatiles.disableTimerStartValue = 4
    }
    return
  }
  const res = applyPrimaryStatusEffect(state, attackerId, targetId, effect, moveId, statusDeps, unmodelled, false, false, true)
  if (res.applied && res.status) {
    result.statusApplied = { battlerId: targetId, status: res.status }
  }
}

/**
 * AbilityStatusEffect(MOVE_EFFECT_<STAT>_MINUS_1) on the target (abilities.cc:263-268; SetMoveEffect, battle_script_commands.c:2361, 2388, 2765-2781),
 * shaped exactly like Whiplash's: Sheer Force and Substitute gates, then a -1 stage change.
 */
function applyAbilityStatDrop(
  state: BattleState,
  attackerId: number,
  targetId: number,
  statId: number,
  moveId: string,
  deps: TurnLoopDeps,
  statusDeps: StatusDeps,
  unmodelled: string[],
  result: { statChanges: StatChangeOutcome[] },
): void {
  if (testSheerForceFlag(state, attackerId, moveId, statusDeps)) return
  if (doesSubstituteBlockMove(state, attackerId, targetId, moveId, statusDeps, unmodelled)) return
  const res = changeStatBuffs(
    state,
    targetId,
    attackerId,
    targetId,
    -1,
    statId,
    STAT_BUFF_ALLOW_PTR,
    false,
    { dataContext: deps.dataContext, grounding: deps.grounding },
    unmodelled,
    moveId,
  )
  if (res.delta !== 0) {
    result.statChanges.push({ battlerId: targetId, stat: statId, change: res.delta })
  }
  // BattleScript_AbilityStatusEffect -> seteffectsecondary -> SetMoveEffect's MOVE_EFFECT_*_MINUS_1 branch sets
  // BattleScript_StatDown (battle_script_commands.c:2765-2779), whose printfromtable gStatDownStringIds selects
  // STRINGID_DEFENDERSSTATFELL for B_MSG_DEFENDER_STAT_FELL (data/battle_scripts_1.s:3717-3721,
  // src/battle_message.c:2260-2266). PrepareStringBattle dispatches onStatLowered for that string when the
  // changed stat's source (gTurnStructs[gBattlerTarget].changedStatsBattlerId = gBattlerAttacker,
  // :9736) is on the other side (src/battle_util.c:1222-1255).
  if (res.multistringChooser === B_MSG_DEFENDER_STAT_FELL && (targetId & 1) !== (attackerId & 1)) {
    dispatchOnStatLowered(state, targetId, attackerId, { dataContext: deps.dataContext, grounding: deps.grounding }, unmodelled, result.statChanges)
  }
}

/**
 * AbilityStatusEffect(MOVE_EFFECT_<STAT>_PLUS_1 | MOVE_EFFECT_AFFECTS_USER) (abilities.cc:263-268; SetMoveEffect, battle_script_commands.c:2336-2339, 2361,
 * 2751-2764): the Sheer Force gate still applies (:2361), the Substitute gate does not for an affects-user effect (:2388).
 */
function applyAbilitySelfStatRaise(
  state: BattleState,
  attackerId: number,
  targetId: number,
  statId: number,
  moveId: string,
  deps: TurnLoopDeps,
  statusDeps: StatusDeps,
  unmodelled: string[],
  result: { statChanges: StatChangeOutcome[] },
): void {
  if (testSheerForceFlag(state, attackerId, moveId, statusDeps)) return
  const res = changeStatBuffsImplicit(
    state,
    attackerId,
    targetId,
    1,
    statId,
    MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_UPDATE_MOVE_EFFECT,
    false,
    { dataContext: deps.dataContext, grounding: deps.grounding },
    unmodelled,
    moveId,
  )
  if (res.delta !== 0) {
    result.statChanges.push({ battlerId: attackerId, stat: statId, change: res.delta })
  }
}

/**
 * A negative gBattleMoveDamage run through DMG_TO_HP_FROM_ABILITY (battle_script_commands.c:9395-9397) = GetDrainedBigRootHp
 * (battle_util.c:2369-2377: Big Root x3/2, then Absorbant x3/2, each truncating), then healed into the battler (capped at max HP).
 * `amount` is the positive size of the heal before the multipliers; callers guarantee it is nonzero.
 */
function healFromAbilityDrain(state: BattleState, battlerId: number, amount: number, deps: TurnLoopDeps): void {
  const battler = state.battlers[battlerId]
  if (!battler) return
  let heal = amount
  if (deps.grounding.holdEffectOf(battlerId) === 'HOLD_EFFECT_BIG_ROOT') heal = Math.trunc((heal * 3) / 2)
  if (battlerHasSimAbility(state, battler, 'ABILITY_ABSORBANT', false, battlerId, false, deps.dataContext)) heal = Math.trunc((heal * 3) / 2)
  battler.mon.hp = Math.min(battler.mon.maxHp, battler.mon.hp + heal)
  syncPartyHp(state, battlerId)
}

/**
 * AbilityStatusEffectDirect(MOVE_EFFECT_FLINCH) (abilities.cc:270-275): HITMARKER_IGNORE_SAFEGUARD is set BEFORE SetMoveEffect(FALSE, FALSE) runs, so
 * the Shield Dust / Covert Cloak gate (battle_script_commands.c:2348-2350, which requires `!(gHitMarker & HITMARKER_IGNORE_SAFEGUARD)`) is skipped, unlike
 * applyKingsRock's item path. What remains: the Sheer Force gate (:2361), the Substitute gate (:2388) and IsAbilityStatusProtected(CHECK_FLINCH) (:2665-2669).
 */
function applyAbilityDirectFlinch(
  state: BattleState,
  attackerId: number,
  targetId: number,
  moveId: string,
  statusDeps: StatusDeps,
  unmodelled: string[],
): void {
  const target = state.battlers[targetId]
  if (!target || target.mon.hp === 0) return
  if (testSheerForceFlag(state, attackerId, moveId, statusDeps)) return
  if (doesSubstituteBlockMove(state, attackerId, targetId, moveId, statusDeps, unmodelled)) return
  if (!isAbilityStatusProtected(state, targetId, CHECK_FLINCH, attackerId, statusDeps)) {
    target.mon.status2 = setFlag(target.mon.status2, STATUS2_FLINCHED)
  }
}

/**
 * The output object a queued move-end effect writes into. At flush time it is the dispatcher's own
 * result; on the fallback path (no pendingMoveEffect) it is the current hook's result. Taking it as a
 * parameter avoids the lost-push trap: the per-hook result is copied into the dispatcher's result
 * immediately after the hook returns, so a closure that pushes into its captured hook result is lost.
 */
type MoveEndEffectOutput = { statusApplied: StatusAppliedOutcome | null; statChanges: StatChangeOutcome[] }

function handleAttackerMoveEndAbility(
  state: BattleState,
  abilityId: string,
  attackerId: number,
  targetId: number,
  moveData: SimMoveData | undefined,
  moveId: string,
  targetDamage: number,
  hpDealt: number,
  attackerHoldEffect: string | null,
  deps: TurnLoopDeps,
  statusDeps: StatusDeps,
  unmodelled: string[],
  isCriticalHit = false,
  targetHasActedThisTurn?: boolean,
  noEffect?: boolean,
  fainted: number[] = [],
  /** Cmd_damagecalc's dynamicMoveType for this move use, forwarded by runMoveEnd
   * (MoveEndContext.resolvedMoveType). The onAttacker Keen Edge checks (Deep Cuts,
   * Chainsaw, Molten Blades, Light Saber, Pinnacle Blade, Sinister Claws) read
   * GET_MOVE_TYPE in the C, so they consume this rather than only the onMoveType
   * slice; IsKeenEdge's own signature is battle_util.c:9381 and each hook's
   * call is cited at its branch below. */
  resolvedMoveType?: string | null,
  storedBattleMoveDamage?: number,
  pendingMoveEffect?: { apply: ((out: MoveEndEffectOutput) => void) | null },
): { attackerDamage: number; statusApplied: StatusAppliedOutcome | null; statChanges: StatChangeOutcome[] } {
  const result: { attackerDamage: number; statusApplied: StatusAppliedOutcome | null; statChanges: StatChangeOutcome[] } = {
    attackerDamage: 0,
    statusApplied: null,
    statChanges: [],
  }

  const attacker = state.battlers[attackerId]
  const target = state.battlers[targetId]
  if (!attacker || !target) return result

  // Queues into pendingMoveEffect (abilities.cc:263-268 AbilityStatusEffect writes the single
  // global gBattleScripting.moveEffect; battle_util.c:9011-9042 runs slots high-to-low so only
  // the last firing hook's effect lands after the loop). Both a status and a stat change write that
  // same slot, so they share one queue and a later writer overwrites the earlier one.
  const queueOrApplyStatus = (effect: Parameters<typeof applyAbilityOnHitStatus>[1]): void => {
    const apply = (out: MoveEndEffectOutput): void =>
      applyAbilityOnHitStatus(state, effect, attackerId, targetId, moveId, statusDeps, unmodelled, out)
    if (pendingMoveEffect) {
      pendingMoveEffect.apply = apply
    } else {
      apply(result)
    }
  }

  // Sibling for a stat change: same single moveEffect slot.
  const queueOrApplyStatChange = (apply: (out: MoveEndEffectOutput) => void): void => {
    if (pendingMoveEffect) {
      pendingMoveEffect.apply = apply
    } else {
      apply(result)
    }
  }

  // Soul Linker (src/abilities.cc:4273-4285, ON_EITHER_ABILITY at :4282-4285). This is the attacker
  // half: holder = attacker, opponent = target. BattleScript_AttackerSoulLinker
  // (data/battle_scripts_1.s:11467-11472) damages BS_ATTACKER -- the holder -- by gBattleMoveDamage,
  // so a Soul Linker holder normally takes the same damage it inflicts. A draining move has already
  // sign-flipped that value back to the positive drain amount (:3317), and the stored value wins.
  if (abilityId === 'ABILITY_SOUL_LINKER') {
    const linkDamage = storedBattleMoveDamage ?? targetDamage
    if (
      targetDamage > 0 &&
      linkDamage > 0 &&
      attacker.mon.hp > 0 && // CHECK(IsBattlerAlive(battler))
      target.mon.hp > 0 && // ShouldApplyOnHitEffect(opponent)
      moveId !== 'MOVE_PAIN_SPLIT' &&
      !battlerHasSimAbility(state, target, 'ABILITY_SOUL_LINKER', false, attackerId, false, deps.dataContext)
    ) {
      applyDamage(state, attackerId, linkDamage, fainted, deps, undefined, false, false, unmodelled)
      result.attackerDamage += linkDamage
    }
    return result
  }

  // Temporal Rupture (src/abilities.cc:10043-10067). ReplaceAbility (battle_util.c:9325) writes
  // abilities[0]; IsPersistentOrUnsuppressableAbility (:4790) reads GetBattlerAbility (abilities[0]).
  if (abilityId === 'ABILITY_TEMPORAL_RUPTURE') {
    const targetPrimary = target.mon.abilities.ability ?? 'ABILITY_NONE'
    if (
      moveId === 'MOVE_ROAR_OF_TIME' &&
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      target.mon.hp > 0 &&
      !hasAbilityIgnoringSuppression(target, 'ABILITY_SLOW_START') &&
      !PERSISTENT_OR_UNSUPPRESSABLE_ABILITIES.includes(targetPrimary) &&
      !doesBattlerHaveAbilityShield(target, deps)
    ) {
      updateAbilityStateForNewAbility(target, 'ABILITY_SLOW_START')
      target.mon.abilities.ability = 'ABILITY_SLOW_START'
      target.volatiles.slowStartTimer = 5 // gVolatileStructs[target].slowStartTimer (:10056)
    }
  }

  // "-ate" abilities' 10% on-hit status (src/abilities.cc: Hydrate :4122, Pixilate :2468, Mineralize :5090, Galvanize :2811,
  // Refrigerate :2372, Intoxicate :4201, Emanate :6015, Immolate / Solar Flare :3742, :4638, Spectralize :4870, Deviate / Mob Boss :9760, :12453)
  // Spectral Shroud's onAttacker is `Impl<ABILITY_SPECTRALIZE>.onAttacker(...) | SpectralShroud(...)`, so it runs
  // Spectralize's own 10% Fear check too -- same table row, only the ability key differs.
  const ateStatus =
    ATE_ON_HIT_STATUS[abilityId] ??
    (abilityId === 'ABILITY_SPECTRAL_SHROUD' ? ATE_ON_HIT_STATUS.ABILITY_SPECTRALIZE : undefined)
  if (ateStatus) {
    const effectiveType = resolveMoveEndEffectiveType(state, attackerId, targetId, moveId, moveData, deps, unmodelled, resolvedMoveType)
    if (
      attacker.mon.types.includes(ateStatus.type) &&
      effectiveType === ateStatus.type &&
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      ateStatus.can(state, attackerId, targetId, statusDeps) &&
      state.rng.random16() % 10 === 0
    ) {
      if (ateStatus.effect === 'FEAR') {
        // Spectralize uses BattleScriptCall(BattleScript_AbilitySetFear), not AbilityStatusEffect
        applyAbilityOnHitStatus(state, ateStatus.effect, attackerId, targetId, moveId, statusDeps, unmodelled, result)
      } else {
        queueOrApplyStatus(ateStatus.effect)
      }
    }
  }

  // Resonance (src/abilities.cc:7871-7880): sound move bleeds target 50%.
  // Deferral (with Beautiful Music below): in C, AbilityStatusEffect (abilities.cc:263-268) writes the
  // single global gBattleScripting.moveEffect and BattleScriptCall(BattleScript_AbilityStatusEffect)
  // (battle_util.c:1322-1325, data/battle_scripts_1.s:10596-10598). HandleAttackerAbility runs slots
  // high to low (battle_util.c:4491-4494, :9011-9042), so both hooks run and draw RNG in slot order,
  // but only the LAST hook that passed all its checks decides the queued moveEffect.
  if (abilityId === 'ABILITY_RESONANCE') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      canBleed(state, targetId, attackerId, statusDeps) &&
      isSoundMove(state, attackerId, moveId, statusDeps, unmodelled) &&
      state.rng.random16() % 100 < 50
    ) {
      queueOrApplyStatus(MOVE_EFFECT_BLEED)
    }
  }

  // Solenoglyphs (src/abilities.cc:4371-4380): Strong Jaw / bite move toxic poisons target 50%
  if (abilityId === 'ABILITY_SOLENOGLYPHS') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      canBePoisoned(state, attackerId, targetId, 'MOVE_NONE', statusDeps) &&
      Boolean(moveData?.flags?.biteBased) &&
      state.rng.random16() % 2 !== 0
    ) {
      queueOrApplyStatus(MOVE_EFFECT_TOXIC)
    }
  }

  // Razor Sharp (src/abilities.cc:9021-9029) & To The Bone (:9032): critical hit bleeds target
  if (abilityId === 'ABILITY_RAZOR_SHARP' || abilityId === 'ABILITY_TO_THE_BONE') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      isCriticalHit === true &&
      canBleed(state, targetId, attackerId, statusDeps)
    ) {
      queueOrApplyStatus(MOVE_EFFECT_BLEED)
    }
  }

  // Fearmonger (src/abilities.cc:5170-5180): contact move inflicts Fear 10%
  if (abilityId === 'ABILITY_FEARMONGER') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      !target.volatiles.fear &&
      !hasFlag(target.statuses4, STATUS4_FEAR) &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      state.rng.random16() % 100 < 10
    ) {
      queueOrApplyStatus('FEAR')
    }
  }

  // Menacing Situation on attacker (src/abilities.cc:7905-7919): contact move inflicts Fear 30%
  if (abilityId === 'ABILITY_MENACING_SITUATION') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      !target.volatiles.fear &&
      !hasFlag(target.statuses4, STATUS4_FEAR) &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      state.rng.random16() % 100 < 30
    ) {
      applyAbilityOnHitStatus(state, 'FEAR', attackerId, targetId, moveId, statusDeps, unmodelled, result)
    }
  }

  // Freezing Point on attacker (src/abilities.cc:6360-6371): inflicts Frostbite (contact 20%, non-contact 30%)
  // Cryo Proficiency's onAttacker is `Impl<ABILITY_FREEZING_POINT>.onAttacker` (abilities.cc:6388)
  if (abilityId === 'ABILITY_FREEZING_POINT' || abilityId === 'ABILITY_CRYO_PROFICIENCY') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      canGetFrostbite(state, targetId, attackerId, statusDeps)
    ) {
      const chance = isMoveMakingContact(moveData, attacker, attackerHoldEffect) ? 20 : 30
      if (state.rng.random16() % 100 < chance) {
        queueOrApplyStatus(MOVE_EFFECT_FROSTBITE)
      }
    }
  }

  // Spike Armor / Fragrant Daze / Hypnotic Touch, attacker half (ON_EITHER hooks, abilities.cc:6798-6806 / 7792-7800 / 11267-11275):
  // ShouldApplyOnHitEffect(target), CanX(target), contact, Random() % 100 < chance, AbilityStatusEffectSafe(effect, battler, target).
  const contactStatus = ON_EITHER_CONTACT_STATUS[abilityId]
  if (contactStatus) {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      contactStatus.can(state, targetId, attackerId, statusDeps) &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      state.rng.random16() % 100 < contactStatus.chance
    ) {
      queueOrApplyStatus(contactStatus.effect)
    }
  }

  // Magical Dust, attacker half (abilities.cc:3990-4003 MagicalDustOnEither): contact hit turns the target Psychic (type3 Mystery).
  if (abilityId === 'ABILITY_MAGICAL_DUST') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !target.mon.types.includes('PSYCHIC')
    ) {
      target.mon.types = ['PSYCHIC', 'PSYCHIC', 'MYSTERY']
    }
  }

  // Vital Spirit (src/abilities.cc:1351-1364): using a Fighting move heals user's status1 (AbilityHealMonStatus)
  if (abilityId === 'ABILITY_VITAL_SPIRIT') {
    const effectiveType = resolveMoveEndEffectiveType(state, attackerId, targetId, moveId, moveData, deps, unmodelled, resolvedMoveType)
    if (effectiveType === 'FIGHTING' && hasFlag(attacker.mon.status1, STATUS1_ANY)) {
      attacker.mon.status1 = 0
      attacker.mon.status2 = clearFlag(attacker.mon.status2, STATUS2_NIGHTMARE)
      const partySlot = state.sides[attackerId & 1].party[attacker.partyIndex]
      if (partySlot) partySlot.status1 = 0
    }
  }

  // Whiplash (src/abilities.cc:8942-8954): physical move lowers target Defense by 1 stage, once per turn per target
  if (abilityId === 'ABILITY_WHIPLASH') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      moveData?.split === 'PHYSICAL' &&
      canLowerStatOrMirrorArmor(state, targetId, STAT_DEF, deps.dataContext)
    ) {
      const affected = getOncePerTurnAbilityCounter(state, attackerId, abilityId, deps.dataContext)
      if ((affected & (1 << targetId)) === 0) {
        // The counter is written at hook time; only the AbilityStatusEffect(MOVE_EFFECT_DEF_MINUS_1)
        // write to gBattleScripting.moveEffect is deferred to the post-loop flush (abilities.cc:263-268,
        // battle_util.c:4485-4489, battle_scripts_1.s:10588-10598). SetMoveEffect's own gates -- Sheer
        // Force (:2361), Substitute (:2388), the effect battler's HP (:2363-2385) and the stat change
        // (:2765-2781) -- therefore run in the closure. applyAbilityStatDrop is the same shape and also
        // carries the BattleScript_StatDown onStatLowered dispatch.
        setOncePerTurnAbilityCounter(state, attackerId, abilityId, affected | (1 << targetId), deps.dataContext)
        queueOrApplyStatChange((out) => {
          if (target.mon.hp === 0) return // battle_script_commands.c:2363-2385
          applyAbilityStatDrop(state, attackerId, targetId, STAT_DEF, moveId, deps, statusDeps, unmodelled, out)
        })
      }
    }
  }

  // Aftermath on attacker (src/abilities.cc:1655-1662): Explosion flinches target
  if (abilityId === 'ABILITY_AFTERMATH') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      moveData?.effect === 'EFFECT_EXPLOSION'
    ) {
      if (!isAbilityStatusProtected(state, targetId, CHECK_FLINCH, attackerId, statusDeps)) {
        target.mon.status2 = setFlag(target.mon.status2, STATUS2_FLINCHED)
      }
    }
  }

  // Energy Tap (src/abilities.cc:10623-10634): recovers 1/8 of hp dealt
  if (abilityId === 'ABILITY_ENERGY_TAP') {
    if (
      attacker.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(battler) (battle_util.c:4060)
      attacker.mon.hp < attacker.mon.maxHp &&
      canBattlerHeal(state, attackerId, attacker, unmodelled, deps.dataContext)
    ) {
      const heal = Math.max(1, Math.floor(hpDealt / 8))
      attacker.mon.hp = Math.min(attacker.mon.maxHp, attacker.mon.hp + heal)
      syncPartyHp(state, attackerId)
    }
  }

  // Fertilize (src/abilities.cc:6506-6520): Grass move by Grass attacker recovers 1/10 of hp dealt
  if (abilityId === 'ABILITY_FERTILIZE') {
    const effectiveType = resolveMoveEndEffectiveType(state, attackerId, targetId, moveId, moveData, deps, unmodelled, resolvedMoveType)
    if (
      attacker.mon.types.includes('GRASS') &&
      effectiveType === 'GRASS' &&
      attacker.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(battler) (battle_util.c:4060)
      attacker.mon.hp < attacker.mon.maxHp &&
      canBattlerHeal(state, attackerId, attacker, unmodelled, deps.dataContext)
    ) {
      const heal = Math.max(1, Math.floor(hpDealt / 10))
      attacker.mon.hp = Math.min(attacker.mon.maxHp, attacker.mon.hp + heal)
      syncPartyHp(state, attackerId)
    }
  }

  // Molten Coat (src/abilities.cc:10313-10324): Rock move burns target 50%
  if (abilityId === 'ABILITY_MOLTEN_COAT') {
    const effectiveType = resolveMoveEndEffectiveType(state, attackerId, targetId, moveId, moveData, deps, unmodelled, resolvedMoveType)
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      effectiveType === 'ROCK' &&
      canBeBurned(state, targetId, attackerId, statusDeps) &&
      state.rng.random16() % 2 !== 0
    ) {
      queueOrApplyStatus(MOVE_EFFECT_BURN)
    }
  }

  // Deep Cuts (src/abilities.cc:9088-9097): CanBleed, Keen Edge move, then the 50% roll (C's CHECK order -- the roll is drawn last)
  if (abilityId === 'ABILITY_DEEP_CUTS') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      canBleed(state, targetId, attackerId, statusDeps) &&
      isKeenEdgeMove(state, attackerId, moveId, statusDeps, unmodelled, resolvedMoveType) &&
      state.rng.random16() % 2 !== 0
    ) {
      queueOrApplyStatus(MOVE_EFFECT_BLEED)
    }
  }

  // Beautiful Music (src/abilities.cc:7838-7846): the 50% roll comes BEFORE IsSoundMove in the C, so it is drawn for every hit by the holder.
  // MOVE_EFFECT_ATTRACT runs CanInfatuate inside SetMoveEffect (battle_script_commands.c:2727-2732), i.e. in applyAttractEffect.
  // Queues into pendingMoveEffect like Resonance above (abilities.cc:263-268).
  if (abilityId === 'ABILITY_BEAUTIFUL_MUSIC') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      state.rng.random16() % 2 !== 0 &&
      isSoundMove(state, attackerId, moveId, statusDeps, unmodelled)
    ) {
      queueOrApplyStatus('ATTRACT')
    }
  }

  // Dead Power (src/abilities.cc:7585-7598): contact hit curses a target that is not already cursed, 20%
  if (abilityId === 'ABILITY_DEAD_POWER') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      !hasFlag(target.mon.status2, STATUS2_CURSED) &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      state.rng.random16() % 100 < 20
    ) {
      queueOrApplyStatus('CURSE')
    }
  }

  // Assassin's Tools (src/abilities.cc:8598-8621): contact hit, then Random() % 3 picks ONE branch (poison / paralysis / bleed); a branch whose
  // CanX fails does nothing (no reroll). MOVE_EFFECT_POISON, not Toxic.
  if (abilityId === 'ABILITY_ASSASSINS_TOOLS') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect)
    ) {
      const branch = state.rng.random16() % 3
      if (branch === 0 && canBePoisoned(state, attackerId, targetId, 'MOVE_NONE', statusDeps)) {
        queueOrApplyStatus(MOVE_EFFECT_POISON)
      } else if (branch === 1 && canBeParalyzed(state, attackerId, targetId, statusDeps)) {
        queueOrApplyStatus(MOVE_EFFECT_PARALYSIS)
      } else if (branch === 2 && canBleed(state, targetId, attackerId, statusDeps)) {
        queueOrApplyStatus(MOVE_EFFECT_BLEED)
      }
    }
  }

  // Crushing Jaw (src/abilities.cc:11597-11607): FLAG_STRONG_JAW_BOOST (= biteBased), 50% roll, then StatLowerableOrMirrorArmor(target, STAT_DEF)
  if (abilityId === 'ABILITY_CRUSHING_JAW') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      Boolean(moveData?.flags?.biteBased) &&
      state.rng.random16() % 2 !== 0 &&
      canLowerStatOrMirrorArmor(state, targetId, STAT_DEF, deps.dataContext)
    ) {
      // AbilityStatusEffect(MOVE_EFFECT_DEF_MINUS_1) is deferred to the post-loop flush (abilities.cc:263-268);
      // SetMoveEffect re-runs its gates there (battle_script_commands.c:2361-2388, 2765-2781).
      queueOrApplyStatChange((out) => {
        if (target.mon.hp === 0) return
        applyAbilityStatDrop(state, attackerId, targetId, STAT_DEF, moveId, deps, statusDeps, unmodelled, out)
      })
    }
  }

  // Chainsaw (src/abilities.cc:11236-11248) and Denting Blows (:8045-8057): Whiplash's once-per-turn-per-target Defense drop, gated on a
  // Keen Edge move / a hammer move (gBattleMoves[move].hammerBased). The target's bit is recorded before the effect is applied.
  if (abilityId === 'ABILITY_CHAINSAW' || abilityId === 'ABILITY_DENTING_BLOWS') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      (abilityId === 'ABILITY_CHAINSAW'
        ? isKeenEdgeMove(state, attackerId, moveId, statusDeps, unmodelled, resolvedMoveType)
        : Boolean(moveData?.flags?.hammerBased)) &&
      canLowerStatOrMirrorArmor(state, targetId, STAT_DEF, deps.dataContext)
    ) {
      const affected = getOncePerTurnAbilityCounter(state, attackerId, abilityId, deps.dataContext)
      if ((affected & (1 << targetId)) === 0) {
        // Counter at hook time; AbilityStatusEffect(MOVE_EFFECT_DEF_MINUS_1) at the post-loop flush.
        setOncePerTurnAbilityCounter(state, attackerId, abilityId, affected | (1 << targetId), deps.dataContext)
        queueOrApplyStatChange((out) => {
          if (target.mon.hp === 0) return
          applyAbilityStatDrop(state, attackerId, targetId, STAT_DEF, moveId, deps, statusDeps, unmodelled, out)
        })
      }
    }
  }

  // Daredevil (src/abilities.cc:12382-12391): ShouldApplyOnHitEffect(battler), IsRecklessBoosted (abilities.cc:463-470: FLAG_RECKLESS_BOOST,
  // STATUS2_ENRAGED, or power && an onRecoil ability that answers for this move type), CanRaiseStat, then
  // AbilityStatusEffect(MOVE_EFFECT_ATK_PLUS_1 | MOVE_EFFECT_AFFECTS_USER) -- SetMoveEffect still runs the Sheer Force gate (battle_script_commands.c:2361)
  // but skips the Substitute gate for an affects-user effect (:2388).
  if (abilityId === 'ABILITY_DAREDEVIL') {
    // CHECK(ShouldApplyOnHitEffect(battler)) precedes CHECK(IsRecklessBoosted(...))
    // (abilities.cc:12384-12385), so the type is only resolved once the hit gates pass.
    if (
      attacker.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(battler) (battle_util.c:4060)
      attackerId !== targetId
    ) {
      // IsRecklessBoosted (abilities.cc:463-470) short-circuits on the flag and STATUS2_ENRAGED;
      // only the third arm calls onRecoil(100, battler, moveType), so only that arm needs the type.
      let recklessBoosted = Boolean(moveData?.flags?.reckless) || hasFlag(attacker.mon.status2, STATUS2_ENRAGED)
      if (!recklessBoosted && moveData && moveData.power > 0) {
        const onRecoilHolders = Object.entries(ON_RECOIL_TYPES).filter(([ab]) =>
          battlerHasAbility(attacker.mon.abilities, ab, () => false),
        )
        if (onRecoilHolders.length > 0) {
          const effectiveType = resolveMoveEndEffectiveType(state, attackerId, targetId, moveId, moveData, deps, unmodelled, resolvedMoveType)
          recklessBoosted = onRecoilHolders.some(
            ([, types]) => types === null || (effectiveType !== null && types.includes(effectiveType)),
          )
        }
      }
      if (recklessBoosted && canRaiseStat(state, attackerId, STAT_ATK, deps.dataContext)) {
        // AbilityStatusEffect(MOVE_EFFECT_ATK_PLUS_1 | MOVE_EFFECT_AFFECTS_USER) writes the single
        // gBattleScripting.moveEffect slot and defers to the post-loop flush (abilities.cc:263-268;
        // battle_util.c:4485-4489). SetMoveEffect's affects-user path makes gEffectBattler the holder
        // and skips the Substitute gate (battle_script_commands.c:2336-2338, 2388); its HP 0 gate and
        // the Sheer Force gate (:2361, :2363-2385) run in the closure.
        queueOrApplyStatChange((out) => {
          if (attacker.mon.hp === 0) return
          applyAbilitySelfStatRaise(state, attackerId, targetId, STAT_ATK, moveId, deps, statusDeps, unmodelled, out)
        })
      }
    }
  }

  // Archmage (src/abilities.cc:5851-5988): DidMoveHit, not a status move, 30% roll (drawn for every damaging hit, before the type switch), then one
  // effect keyed on the move's type. Every case but Rock also needs the target alive (IsBattlerAlive(target)); Bug is a TODO in the C and does nothing.
  // AbilityStatusEffect cases go through applyAbilityOnHitStatus (Sheer Force / Substitute gates); the BattleScriptCall cases (terrains, Encore,
  // Stealth Rock) bypass SetMoveEffect, so they carry no such gates.
  if (abilityId === 'ABILITY_ARCHMAGE') {
    if (
      targetTurnDamaged(state, targetId, hpDealt) && // DidMoveHit (battle_util.c:4060)
      attackerId !== targetId &&
      moveData?.split !== 'STATUS' &&
      state.rng.random16() % 100 < 30
    ) {
      const effectiveType = resolveMoveEndEffectiveType(state, attackerId, targetId, moveId, moveData, deps, unmodelled, resolvedMoveType)
      const targetAlive = target.mon.hp > 0
      const sideOfTarget = state.sides[targetId & 1]!
      switch (effectiveType) {
        case 'POISON':
          if (targetAlive && canBePoisoned(state, attackerId, targetId, 'MOVE_NONE', statusDeps)) {
            queueOrApplyStatus(MOVE_EFFECT_TOXIC)
          }
          break
        case 'ICE':
          if (targetAlive && canGetFrostbite(state, targetId, attackerId, statusDeps)) {
            queueOrApplyStatus(MOVE_EFFECT_FROSTBITE)
          }
          break
        case 'WATER':
          if (targetAlive && canBeConfused(state, targetId, attackerId, statusDeps)) {
            queueOrApplyStatus(MOVE_EFFECT_CONFUSION)
          }
          break
        case 'FIRE':
          if (targetAlive && canBeBurned(state, targetId, attackerId, statusDeps)) {
            queueOrApplyStatus(MOVE_EFFECT_BURN)
          }
          break
        case 'ELECTRIC':
        case 'PSYCHIC':
        // Fairy AND Grass both set MISTY terrain in the C (abilities.cc:5901-5906 and :5908-5913: the Grass case passes STATUS_FIELD_MISTY_TERRAIN while its
        // script prints "grassy"). Ported as written, not "fixed" to Grassy.
        case 'FAIRY':
        case 'GRASS': {
          const terrainFlag =
            effectiveType === 'ELECTRIC'
              ? STATUS_FIELD_ELECTRIC_TERRAIN
              : effectiveType === 'PSYCHIC'
                ? STATUS_FIELD_PSYCHIC_TERRAIN
                : STATUS_FIELD_MISTY_TERRAIN
          if (targetAlive && tryChangeBattleTerrain(state, attackerId, terrainFlag, deps)) {
            dispatchOnTerrainChange(state, deps, unmodelled)
          }
          break
        }
        case 'NORMAL': {
          // SetEncore (battle_script_commands.c:10739-10758); the C moves[] search finds the slot holding gLastMoves[target]
          const lastMove = target.lastMove
          const moveIdx = lastMove ? target.mon.moves.indexOf(lastMove) : -1
          if (
            targetAlive &&
            target.volatiles.encoreTimer === 0 &&
            isAbilityStatusProtected(state, targetId, CHECK_RESTRICTING, attackerId, statusDeps) === null &&
            lastMove !== 'MOVE_STRUGGLE' &&
            lastMove !== 'MOVE_ENCORE' &&
            lastMove !== 'MOVE_MIRROR_MOVE' &&
            target.volatiles.encoredMove === null &&
            moveIdx !== -1 &&
            (target.mon.pp[moveIdx] ?? 0) !== 0
          ) {
            target.volatiles.encoredMove = lastMove
            target.volatiles.encoredMovePos = moveIdx
            target.volatiles.encoreTimer = 3
            target.volatiles.encoreTimerStartValue = 3
          }
          break
        }
        case 'ROCK':
          if (!hasFlag(sideOfTarget.statuses, SIDE_STATUS_STEALTH_ROCK)) {
            sideOfTarget.statuses = setFlag(sideOfTarget.statuses, SIDE_STATUS_STEALTH_ROCK)
            sideOfTarget.timers.stealthRockType = TYPE_NAME_BY_ID.indexOf('ROCK')
          }
          break
        case 'GHOST':
          if (targetAlive && canBeDisabled(state, targetId, attackerId, statusDeps)) {
            queueOrApplyStatus('DISABLE')
          }
          break
        case 'DARK':
          if (targetAlive && canBleed(state, targetId, attackerId, statusDeps)) {
            queueOrApplyStatus(MOVE_EFFECT_BLEED)
          }
          break
        case 'FIGHTING':
        case 'FLYING':
        case 'STEEL': {
          const statId = effectiveType === 'FIGHTING' ? STAT_SPATK : effectiveType === 'FLYING' ? STAT_SPEED : STAT_DEF
          if (targetAlive && canRaiseStat(state, attackerId, statId, deps.dataContext)) {
            // AbilityStatusEffect(MOVE_EFFECT_<STAT>_PLUS_1 | MOVE_EFFECT_AFFECTS_USER) is deferred to
            // the post-loop flush (abilities.cc:263-268), like Daredevil's raise above.
            queueOrApplyStatChange((out) => {
              if (attacker.mon.hp === 0) return
              applyAbilitySelfStatRaise(state, attackerId, targetId, statId, moveId, deps, statusDeps, unmodelled, out)
            })
          }
          break
        }
        case 'DRAGON':
          if (targetAlive && canLowerStatOrMirrorArmor(state, targetId, STAT_ATK, deps.dataContext)) {
            // AbilityStatusEffect(MOVE_EFFECT_ATK_MINUS_1) is deferred to the post-loop flush
            // (abilities.cc:263-268), like Crushing Jaw's drop above.
            queueOrApplyStatChange((out) => {
              if (target.mon.hp === 0) return
              applyAbilityStatDrop(state, attackerId, targetId, STAT_ATK, moveId, deps, statusDeps, unmodelled, out)
            })
          }
          break
        case 'GROUND':
          if (targetAlive && !hasFlag(target.mon.status2, STATUS2_ESCAPE_PREVENTION)) {
            queueOrApplyStatus('PREVENT_ESCAPE')
          }
          break
        default:
          break
      }
    }
  }

  // Angel's Wrath (src/abilities.cc:5570-5666): a `switch (move)` on the literal move used. Tackle (:5573), String Shot (:5592), Harden (:5617),
  // Iron Defense (:5635), Electroweb (:5643) and Bug Bite (:5654) are all ported. The WasMoveSuccessful / MOVE_RESULT_NO_EFFECT gates read the
  // dispatcher's `noEffect` (MoveEndAbilitiesContext.noEffect), as Hypnotic Trance does below. Its onAccuracy / onTypeEffectiveness /
  // onModifyEffectChance / onCanStatusType hooks are damage-path.
  if (abilityId === 'ABILITY_ANGELS_WRATH') {
    if (moveId === 'MOVE_TACKLE') {
      // CHECK(ShouldApplyOnHitEffect(target)), !IsAbilityStatusProtected(CHECK_RESTRICTING), not (encoreTimer AND disableTimer); each missing half is
      // set from the target's slot-0 move (gBattleMons[target].moves[0]); BattleScriptCall only prints.
      if (
        target.mon.hp > 0 &&
        targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
        attackerId !== targetId &&
        isAbilityStatusProtected(state, targetId, CHECK_RESTRICTING, attackerId, statusDeps) === null &&
        (target.volatiles.encoreTimer === 0 || target.volatiles.disableTimer === 0)
      ) {
        if (target.volatiles.encoreTimer === 0) {
          target.volatiles.encoreTimer = 2
          target.volatiles.encoredMove = target.mon.moves[0] ?? null
        }
        if (target.volatiles.disableTimer === 0) {
          target.volatiles.disableTimer = 2
          target.volatiles.disableTimerStartValue = 2
          target.volatiles.disabledMove = target.mon.moves[0] ?? null
        }
      }
    } else if (moveId === 'MOVE_ELECTROWEB') {
      // CHECK(ShouldApplyOnHitEffect(target)), not already trapped, Speed not already -6: Speed to -6 and STATUS2_ESCAPE_PREVENTION (no battlerPreventingEscape write in the C)
      const speedStage = target.mon.statStages[STAT_SPEED] ?? DEFAULT_STAT_STAGE
      if (
        target.mon.hp > 0 &&
        targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
        attackerId !== targetId &&
        !hasFlag(target.mon.status2, STATUS2_ESCAPE_PREVENTION) &&
        speedStage !== MIN_STAT_STAGE
      ) {
        target.mon.statStages[STAT_SPEED] = MIN_STAT_STAGE
        target.mon.status2 = setFlag(target.mon.status2, STATUS2_ESCAPE_PREVENTION)
        result.statChanges.push({ battlerId: targetId, stat: STAT_SPEED, change: MIN_STAT_STAGE - speedStage })
      }
    } else if (moveId === 'MOVE_BUG_BITE') {
      // CHECK(ShouldApplyOnHitEffect(battler)), not at max HP, CanBattlerHeal: gBattleMoveDamage = -gHpDealt, then BattleScript_AngelsWrath_Effect_Bug_Bite_2
      // runs manipulatedamage DMG_TO_HP_FROM_ABILITY = GetDrainedBigRootHp (battle_util.c:2369-2377: Big Root x3/2, Absorbant x3/2) and heals by it.
      if (
        attacker.mon.hp > 0 &&
        targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(battler) (battle_util.c:4060), battler = holder = attacker
        attackerId !== targetId &&
        attacker.mon.hp < attacker.mon.maxHp &&
        canBattlerHeal(state, attackerId, attacker, unmodelled, deps.dataContext)
      ) {
        // gBattleMoveDamage = -gHpDealt; if (!gBattleMoveDamage) gBattleMoveDamage = -1 (abilities.cc:5658)
        healFromAbilityDrain(state, attackerId, Math.max(1, hpDealt), deps)
      }
    } else if (moveId === 'MOVE_STRING_SHOT') {
      // CHECK(WasMoveSuccessful()) (battle_util.c:4058) = !(gMoveResultFlags & MOVE_RESULT_NO_EFFECT) && gBattlerAttacker != gBattlerTarget.
      // `noEffect` is that MOVE_RESULT_NO_EFFECT bit; undefined (test dispatch) is treated as success, as Hypnotic Trance does.
      if (!noEffect && attackerId !== targetId) {
        // int side = GetBattlerSide(target)
        const side = state.sides[targetId & 1]
        // All four hazards already on that side -> `break`: nothing is touched and the script call is skipped.
        // Otherwise every hazard is re-asserted and BOTH layer counters increment, every time the hook fires.
        if (
          !hasFlag(side.statuses, SIDE_STATUS_STEALTH_ROCK) ||
          !hasFlag(side.statuses, SIDE_STATUS_TOXIC_SPIKES) ||
          !hasFlag(side.statuses, SIDE_STATUS_SPIKES) ||
          !hasFlag(side.statuses, SIDE_STATUS_STICKY_WEB)
        ) {
          // gSideStatuses[side] |= SIDE_STATUS_STEALTH_ROCK; gSideTimers[side].stealthRockType = TYPE_ROCK (:5601-5602)
          side.statuses = setFlag(side.statuses, SIDE_STATUS_STEALTH_ROCK)
          side.timers.stealthRockType = TYPE_ROCK_ID
          // toxicSpikesAmount++ capped at 2 (:5604-5606)
          side.statuses = setFlag(side.statuses, SIDE_STATUS_TOXIC_SPIKES)
          side.timers.toxicSpikesAmount = Math.min(2, side.timers.toxicSpikesAmount + 1)
          // spikesAmount++ capped at 3 (:5608-5610)
          side.statuses = setFlag(side.statuses, SIDE_STATUS_SPIKES)
          side.timers.spikesAmount = Math.min(3, side.timers.spikesAmount + 1)
          // gSideStatuses[side] |= SIDE_STATUS_STICKY_WEB (:5612)
          side.statuses = setFlag(side.statuses, SIDE_STATUS_STICKY_WEB)
          // BattleScriptCall(BattleScript_AngelsWrath_Effect_String_Shot) (:5614) only prints.
        }
      }
    } else if (moveId === 'MOVE_HARDEN') {
      // CHECK_NOT(gMoveResultFlags & MOVE_RESULT_NO_EFFECT) (:5618) -- no attacker != target term.
      if (!noEffect) {
        // for (i = 1; i < NUM_STATS; i++) skip STAT_DEF; ChangeStatBuffs(battler, 1, i, MOVE_EFFECT_AFFECTS_USER, NULL) (:5621-5625).
        // NUM_STATS is 6 (include/constants/global.h:68), so i runs 1..5: ATK, SPEED, SPATK, SPDEF -- never Def, accuracy or evasion.
        // Each stat is its own ChangeStatBuffs call, so each may fail at +6 independently.
        for (let i = 1; i < NUM_STATS; i++) {
          if (i === STAT_DEF) continue
          const res = changeStatBuffs(
            state,
            attackerId, // battler = holder
            attackerId,
            targetId,
            1,
            i,
            MOVE_EFFECT_AFFECTS_USER,
            false, // hasBsPtr = false: the C passes NULL
            { dataContext: deps.dataContext, grounding: deps.grounding },
            unmodelled,
            moveId,
          )
          if (res.delta !== 0) result.statChanges.push({ battlerId: attackerId, stat: i, change: res.delta })
        }
        // BattleScriptCall(BattleScript_AngelsWrath_Effect_Harden) (:5628) only if at least one stat changed; print only.
      }
    } else if (moveId === 'MOVE_IRON_DEFENSE') {
      // CHECK_NOT(gMoveResultFlags & MOVE_RESULT_NO_EFFECT) (:5636); gRoundStructs[battler].protectMove = MOVE_IRON_DEFENSE (:5638)
      if (!noEffect) {
        attacker.round.protectMove = 'MOVE_IRON_DEFENSE'
      }
    }
  }

  // ---- Cycle 91b: third batch of onAttacker hooks. Shared conventions: ShouldApplyOnHitEffect(x) = DidMoveHit && IsBattlerAlive(x), read as
  // `hpDealt > 0` + the live battler (the 86/88/91a convention); `moveType` is GET_MOVE_TYPE's stored dynamic type (battle_util.c:9020), i.e.
  // the value resolveMoveEndEffectiveType reports, not merely the onMoveType ("-ate") slice.
  let cachedMoveType: string | null | undefined
  const moveTypeName = (): string | null => {
    // Compute once per handleAttackerMoveEndAbility call: the type cannot change between hooks of one move-end pass, because
    // resolvedMoveType was captured by the damage step. Caching also keeps resolveMoveEndEffectiveType's unmodelled notes from
    // being pushed once per consumer (about 16 call this closure).
    if (cachedMoveType === undefined) {
      cachedMoveType = resolveMoveEndEffectiveType(state, attackerId, targetId, moveId, moveData, deps, unmodelled, resolvedMoveType)
    }
    return cachedMoveType
  }

  // Energy Siphon (src/abilities.cc:9207-9218): ShouldApplyOnHitEffect(battler), not at max HP, CanBattlerHeal; gBattleMoveDamage = -gHpDealt / 4 (s32, so
  // truncating toward zero), -1 if that is 0; BattleScript_HydroCircuitAbsorbEffectActivated (battle_scripts_1.s:11563-11570) runs
  // DMG_TO_HP_FROM_ABILITY (GetDrainedBigRootHp) and heals the attacker.
  if (abilityId === 'ABILITY_ENERGY_SIPHON') {
    if (
      attacker.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(battler) (battle_util.c:4060), battler = holder = attacker
      attackerId !== targetId &&
      attacker.mon.hp < attacker.mon.maxHp &&
      canBattlerHeal(state, attackerId, attacker, unmodelled, deps.dataContext)
    ) {
      healFromAbilityDrain(state, attackerId, Math.max(1, Math.floor(hpDealt / 4)), deps)
    }
  }

  // Fire Aspect (src/abilities.cc:10500-10514): Fire move burns the target, no roll. AbilityStatusEffectSafe(MOVE_EFFECT_BURN, battler, target)
  // (abilities.cc:277-284) writes gBattleScripting.moveEffect and BattleScriptCall()s BattleScript_AbilityStatusEffectSafe, which re-points
  // gBattlerAttacker / gBattlerTarget at the holder and the hit target around the same seteffectsecondary -- so queue it like the plain hook.
  if (abilityId === 'ABILITY_FIRE_ASPECT') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      moveTypeName() === 'FIRE' &&
      canBeBurned(state, targetId, attackerId, statusDeps)
    ) {
      queueOrApplyStatus(MOVE_EFFECT_BURN)
    }
  }

  // Fire's Wrath (src/abilities.cc:5186-5196): CanBeBurned, a NON-contact move, then a 10% roll. (Its onEntry, UseIntimidateClone, is a separate hook.)
  if (abilityId === 'ABILITY_FIRES_WRATH') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      canBeBurned(state, targetId, attackerId, statusDeps) &&
      !isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      state.rng.random16() % 100 < 10
    ) {
      queueOrApplyStatus(MOVE_EFFECT_BURN)
    }
  }

  // From the Shadows (src/abilities.cc:8766-8781): only while the target has not yet acted (GetBattlerTurnOrderNum(target) >= gCurrentTurnActionNumber,
  // i.e. not turn.ts's targetHasActedThisTurn). CanMoveHaveExtraFlinchChance(move) && 20% roll -> AbilityStatusEffectDirect(MOVE_EFFECT_FLINCH); then,
  // independent of the flinch, STATUS2_ESCAPE_PREVENTION + battlerPreventingEscape = holder unless the target is already trapped.
  if (abilityId === 'ABILITY_FROM_THE_SHADOWS') {
    if (target.mon.hp > 0 && targetTurnDamaged(state, targetId, hpDealt) && attackerId !== targetId) {
      if (targetHasActedThisTurn === undefined) {
        const msg = "From the Shadows' turn-order check (abilities.cc:8769) needs the target's turn-order slot, which this move-end call was not given"
        if (!unmodelled.includes(msg)) unmodelled.push(msg)
      } else if (!targetHasActedThisTurn) {
        if (isKingsRockAffected(moveData, deps) && state.rng.random16() % 100 < 20) {
          applyAbilityDirectFlinch(state, attackerId, targetId, moveId, statusDeps, unmodelled)
        }
        if (!hasFlag(target.mon.status2, STATUS2_ESCAPE_PREVENTION)) {
          target.mon.status2 = setFlag(target.mon.status2, STATUS2_ESCAPE_PREVENTION)
          target.volatiles.battlerPreventingEscape = attackerId
          if (!result.statusApplied) result.statusApplied = { battlerId: targetId, status: 'ESCAPE_PREVENTION' }
        }
      }
    }
  }

  // Frostmaw (src/abilities.cc:8624-8633): CanGetFrostbite, FLAG_STRONG_JAW_BOOST (= biteBased, as Solenoglyphs / Crushing Jaw), then a 50% roll.
  if (abilityId === 'ABILITY_FROSTMAW') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      canGetFrostbite(state, targetId, attackerId, statusDeps) &&
      Boolean(moveData?.flags?.biteBased) &&
      state.rng.random16() % 2 !== 0
    ) {
      queueOrApplyStatus(MOVE_EFFECT_FROSTBITE)
    }
  }

  // Fungal Infection (src/abilities.cc:5016-5028): contact hit seeds a non-Grass target that is not already seeded, no roll. The script
  // (BattleScript_AbsorbantActivated, battle_scripts_1.s:11474-11477) only prints. Same bit layout as Absorbant: STATUS3_LEECHSEED_BY(battler) = battler << 0.
  if (abilityId === 'ABILITY_FUNGAL_INFECTION') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      !target.mon.types.includes('GRASS') &&
      !hasFlag(target.statuses3, STATUS3_LEECHSEED) &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect)
    ) {
      target.statuses3 |= attackerId | STATUS3_LEECHSEED
    }
  }

  // Ghost Pepper (src/abilities.cc:12459-12468): Grass move, CanBeBurned, then a 30% roll.
  if (abilityId === 'ABILITY_GHOST_PEPPER') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      moveTypeName() === 'GRASS' &&
      canBeBurned(state, targetId, attackerId, statusDeps) &&
      state.rng.random16() % 100 < 30
    ) {
      queueOrApplyStatus(MOVE_EFFECT_BURN)
    }
  }

  // Grass Flute (src/abilities.cc:10070-10078): sound move inflicts Fear on a target without gVolatileStructs.fear, no roll.
  if (abilityId === 'ABILITY_GRASS_FLUTE') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      isSoundMove(state, attackerId, moveId, statusDeps, unmodelled) &&
      !target.volatiles.fear
    ) {
      queueOrApplyStatus('FEAR')
    }
  }

  // Hardened Sheath (src/abilities.cc:4942-4952): ShouldApplyOnHitEffect(battler), horn move (gBattleMoves[move].hornBased), then a direct
  // ChangeStatBuffs(battler, 1, STAT_ATK, MOVE_EFFECT_AFFECTS_USER, NULL) -- not via SetMoveEffect, so no Sheer Force / Substitute gate.
  if (abilityId === 'ABILITY_HARDENED_SHEATH') {
    if (
      attacker.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(battler) (battle_util.c:4060)
      attackerId !== targetId &&
      Boolean(moveData?.flags?.hornBased)
    ) {
      const res = changeStatBuffs(
        state,
        attackerId,
        attackerId,
        targetId,
        1,
        STAT_ATK,
        MOVE_EFFECT_AFFECTS_USER,
        false,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (res.delta !== 0) {
        result.statChanges.push({ battlerId: attackerId, stat: STAT_ATK, change: res.delta })
      }
    }
  }

  // Haunting Frenzy (src/abilities.cc:7523-7533): CanMoveHaveExtraFlinchChance(move), 20% roll, AbilityStatusEffectDirect(MOVE_EFFECT_FLINCH).
  // (Its onBattlerFaints half is a separate hook.)
  if (abilityId === 'ABILITY_HAUNTING_FRENZY') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      isKingsRockAffected(moveData, deps) &&
      state.rng.random16() % 100 < 20
    ) {
      applyAbilityDirectFlinch(state, attackerId, targetId, moveId, statusDeps, unmodelled)
    }
  }

  // ---- Cycle 92: onAttacker abilities that run AdjustFollowupMoveTarget + UseAttackerFollowUpMove (src/abilities.cc:201-225, battle_util.c:4021-4033).
  // When noEffect is not supplied by the caller, a move blocked by isBattlerProtected (RoundState.protectMove, turn.ts:895-1045)
  // or a non-status move that dealt 0 damage is treated as MOVE_RESULT_NO_EFFECT.
  const moveHadNoEffect =
    Boolean(noEffect) ||
    (isBattlerProtected(state, attackerId, targetId, moveId, Boolean(targetHasActedThisTurn), deps, unmodelled) &
      ProtectType.PROTECT_BLOCK) !==
      0 ||
    (noEffect === undefined && moveData?.split !== 'STATUS' && !(hpDealt > 0 || targetDamage > 0))

  // Forecast (src/abilities.cc:1251-1266): Sunny Day / Rain Dance / Sandstorm / Hail / Eerie Fog -> FOLLOWUP_ALLOW_FAILED -> Weather Ball (power 0)
  if (abilityId === 'ABILITY_FORECAST') {
    if (
      moveId === 'MOVE_SUNNY_DAY' ||
      moveId === 'MOVE_RAIN_DANCE' ||
      moveId === 'MOVE_SANDSTORM' ||
      moveId === 'MOVE_HAIL' ||
      moveId === 'MOVE_EERIE_FOG'
    ) {
      const followupTarget = adjustFollowupMoveTarget(state, attackerId, targetId, moveId, moveData, FOLLOWUP_ALLOW_FAILED, moveHadNoEffect, deps, statusDeps)
      if (followupTarget !== null) {
        queueAttackerFollowUpMove(state, attackerId, followupTarget, abilityId, 'MOVE_WEATHER_BALL', 0, deps)
      }
    }
  }

  // Thundercall (src/abilities.cc:4915-4922) & Current Crash (:12376-12379, Impl<ABILITY_THUNDERCALL>.onAttacker):
  // Electric move -> FOLLOWUP_STANDARD -> Smite at .2 * gBattleMoves[MOVE_SMITE].power (trunc(0.2 * 120) = 24)
  if (abilityId === 'ABILITY_THUNDERCALL' || abilityId === 'ABILITY_CURRENT_CRASH') {
    if (moveTypeName() === 'ELECTRIC') {
      const followupTarget = adjustFollowupMoveTarget(state, attackerId, targetId, moveId, moveData, FOLLOWUP_STANDARD, moveHadNoEffect, deps, statusDeps)
      if (followupTarget !== null) {
        const smitePower = Math.trunc(0.2 * (deps.dataContext.move('MOVE_SMITE')?.power ?? 120))
        queueAttackerFollowUpMove(state, attackerId, followupTarget, abilityId, 'MOVE_SMITE', smitePower, deps)
      }
    }
  }

  // Pyro Shells (src/abilities.cc:5006-5013): IsMegaLauncherBoosted(battler, move) -> FOLLOWUP_STANDARD -> Outburst (power 50)
  if (abilityId === 'ABILITY_PYRO_SHELLS') {
    if (isMegaLauncherBoostedMove(state, attackerId, moveData, deps)) {
      const followupTarget = adjustFollowupMoveTarget(state, attackerId, targetId, moveId, moveData, FOLLOWUP_STANDARD, moveHadNoEffect, deps, statusDeps)
      if (followupTarget !== null) {
        queueAttackerFollowUpMove(state, attackerId, followupTarget, abilityId, 'MOVE_OUTBURST', 50, deps)
      }
    }
  }

  // Frost Burn (src/abilities.cc:6144-6151): Fire move -> FOLLOWUP_STANDARD -> Ice Beam (power 40)
  if (abilityId === 'ABILITY_FROST_BURN') {
    if (moveTypeName() === 'FIRE') {
      const followupTarget = adjustFollowupMoveTarget(state, attackerId, targetId, moveId, moveData, FOLLOWUP_STANDARD, moveHadNoEffect, deps, statusDeps)
      if (followupTarget !== null) {
        queueAttackerFollowUpMove(state, attackerId, followupTarget, abilityId, 'MOVE_ICE_BEAM', 40, deps)
      }
    }
  }

  // Two Step (src/abilities.cc:6600-6607): IsDance(battler, move) -> FOLLOWUP_ALLOW_SELF -> Revelation Dance (power 50)
  if (abilityId === 'ABILITY_TWO_STEP') {
    if (isDanceMove(state, attackerId, moveData, deps)) {
      const followupTarget = adjustFollowupMoveTarget(state, attackerId, targetId, moveId, moveData, FOLLOWUP_ALLOW_SELF, moveHadNoEffect, deps, statusDeps)
      if (followupTarget !== null) {
        queueAttackerFollowUpMove(state, attackerId, followupTarget, abilityId, 'MOVE_REVELATION_DANCE', 50, deps)
      }
    }
  }

  // Chunky Bass Line (src/abilities.cc:8027-8034): IsSoundMove(battler, move) -> FOLLOWUP_STANDARD -> Earthquake (power 40)
  if (abilityId === 'ABILITY_CHUNKY_BASS_LINE') {
    if (isSoundMove(state, attackerId, moveId, statusDeps, unmodelled)) {
      const followupTarget = adjustFollowupMoveTarget(state, attackerId, targetId, moveId, moveData, FOLLOWUP_STANDARD, moveHadNoEffect, deps, statusDeps)
      if (followupTarget !== null) {
        queueAttackerFollowUpMove(state, attackerId, followupTarget, abilityId, 'MOVE_EARTHQUAKE', 40, deps)
      }
    }
  }

  // Glacial Rage (src/abilities.cc:9635-9642): Ice move -> FOLLOWUP_STANDARD -> Blizzard (power 50)
  if (abilityId === 'ABILITY_GLACIAL_RAGE') {
    if (moveTypeName() === 'ICE') {
      const followupTarget = adjustFollowupMoveTarget(state, attackerId, targetId, moveId, moveData, FOLLOWUP_STANDARD, moveHadNoEffect, deps, statusDeps)
      if (followupTarget !== null) {
        queueAttackerFollowUpMove(state, attackerId, followupTarget, abilityId, 'MOVE_BLIZZARD', 50, deps)
      }
    }
  }

  // Sludge Spit (src/abilities.cc:10674-10681): gBattleMoves[move].power -> FOLLOWUP_STANDARD -> Venom Bolt (power 35)
  if (abilityId === 'ABILITY_SLUDGE_SPIT') {
    if (Boolean(moveData && moveData.power > 0)) {
      const followupTarget = adjustFollowupMoveTarget(state, attackerId, targetId, moveId, moveData, FOLLOWUP_STANDARD, moveHadNoEffect, deps, statusDeps)
      if (followupTarget !== null) {
        queueAttackerFollowUpMove(state, attackerId, followupTarget, abilityId, 'MOVE_VENOM_BOLT', 35, deps)
      }
    }
  }

  // Lunar Wrath (src/abilities.cc:10862-10869): Ghost move -> FOLLOWUP_STANDARD -> Moongeist Beam (power 50)
  if (abilityId === 'ABILITY_LUNAR_WRATH') {
    if (moveTypeName() === 'GHOST') {
      const followupTarget = adjustFollowupMoveTarget(state, attackerId, targetId, moveId, moveData, FOLLOWUP_STANDARD, moveHadNoEffect, deps, statusDeps)
      if (followupTarget !== null) {
        queueAttackerFollowUpMove(state, attackerId, followupTarget, abilityId, 'MOVE_MOONGEIST_BEAM', 50, deps)
      }
    }
  }

  // Break It Down (src/abilities.cc:11558-11565): gBattleMoves[move].power -> FOLLOWUP_STANDARD -> Rapid Spin (power 20)
  if (abilityId === 'ABILITY_BREAK_IT_DOWN') {
    if (Boolean(moveData && moveData.power > 0)) {
      const followupTarget = adjustFollowupMoveTarget(state, attackerId, targetId, moveId, moveData, FOLLOWUP_STANDARD, moveHadNoEffect, deps, statusDeps)
      if (followupTarget !== null) {
        queueAttackerFollowUpMove(state, attackerId, followupTarget, abilityId, 'MOVE_RAPID_SPIN', 20, deps)
      }
    }
  }

  // Backflip (src/abilities.cc:11587-11594): DoesMoveMatchFlag(battler, move, moveType, MOVE_FLAG_DANCE) -> FOLLOWUP_ALLOW_SELF -> Chip Away (power 50)
  if (abilityId === 'ABILITY_BACKFLIP') {
    if (isDanceMove(state, attackerId, moveData, deps)) {
      const followupTarget = adjustFollowupMoveTarget(state, attackerId, targetId, moveId, moveData, FOLLOWUP_ALLOW_SELF, moveHadNoEffect, deps, statusDeps)
      if (followupTarget !== null) {
        queueAttackerFollowUpMove(state, attackerId, followupTarget, abilityId, 'MOVE_CHIP_AWAY', 50, deps)
      }
    }
  }

  // Thunder Clouds (src/abilities.cc:12150-12158): gBattleMoves[move].power && IS_MOVE_SPECIAL(move) -> FOLLOWUP_STANDARD -> Thunderbolt (power 35)
  if (abilityId === 'ABILITY_THUNDER_CLOUDS') {
    if (Boolean(moveData && moveData.power > 0) && moveData?.split === 'SPECIAL') {
      const followupTarget = adjustFollowupMoveTarget(state, attackerId, targetId, moveId, moveData, FOLLOWUP_STANDARD, moveHadNoEffect, deps, statusDeps)
      if (followupTarget !== null) {
        queueAttackerFollowUpMove(state, attackerId, followupTarget, abilityId, 'MOVE_THUNDERBOLT', 35, deps)
      }
    }
  }

  // Frost Dragon (src/abilities.cc:12394-12401): Ice or Dragon move -> FOLLOWUP_STANDARD -> Blizzard (power 50)
  if (abilityId === 'ABILITY_FROST_DRAGON') {
    const mType = moveTypeName()
    if (mType === 'ICE' || mType === 'DRAGON') {
      const followupTarget = adjustFollowupMoveTarget(state, attackerId, targetId, moveId, moveData, FOLLOWUP_STANDARD, moveHadNoEffect, deps, statusDeps)
      if (followupTarget !== null) {
        queueAttackerFollowUpMove(state, attackerId, followupTarget, abilityId, 'MOVE_BLIZZARD', 50, deps)
      }
    }
  }

  // 1. Poison Point on attacker (src/abilities.cc:987-995, 2100, 9519, 9526, 10147, 11535)
  if (
    abilityId === 'ABILITY_POISON_POINT' ||
    abilityId === 'ABILITY_POISON_TOUCH' ||
    abilityId === 'ABILITY_TOXIC_SHELL' ||
    abilityId === 'ABILITY_VENOM_CROWN' ||
    abilityId === 'ABILITY_BLIGHT_SCALE' ||
    abilityId === 'ABILITY_POISON_QUILLS'
  ) {
    if (target.mon.hp > 0 && targetDamage > 0 && canBePoisoned(state, attackerId, targetId, 'MOVE_NONE', statusDeps)) {
      if (isMoveMakingContact(moveData, attacker, attackerHoldEffect)) {
        if (state.rng.random16() % 100 < 30) {
          // AbilityStatusEffectSafe(MOVE_EFFECT_POISON, battler, opponent) (abilities.cc:987-995, :277-284): the
          // effect runs at the post-loop script, and applyAbilityOnHitStatus's numeric branch forwards the same
          // (false, false, true) arguments to applyPrimaryStatusEffect.
          queueOrApplyStatus(MOVE_EFFECT_POISON)
        }
      }
    }
  }

  // 2. Static on attacker (src/abilities.cc:610-618, 8182)
  if (abilityId === 'ABILITY_STATIC' || abilityId === 'ABILITY_WHITE_NOISE') {
    if (target.mon.hp > 0 && targetDamage > 0 && canBeParalyzed(state, attackerId, targetId, statusDeps)) {
      const chance = isMoveMakingContact(moveData, attacker, attackerHoldEffect) ? 30 : 10
      if (state.rng.random16() % 100 < chance) {
        // AbilityStatusEffectSafe(MOVE_EFFECT_PARALYSIS, battler, opponent) (abilities.cc:610-618, :277-284):
        // the effect runs at the post-loop script, and applyAbilityOnHitStatus's numeric branch forwards the
        // same (false, false, true) arguments to applyPrimaryStatusEffect.
        queueOrApplyStatus(MOVE_EFFECT_PARALYSIS)
      }
    }
  }

  // 3. Flame Body on attacker (src/abilities.cc:1126-1134, 4363, 6104)
  if (abilityId === 'ABILITY_FLAME_BODY' || abilityId === 'ABILITY_SMOLDERING_WOOD' || abilityId === 'ABILITY_SUPER_HOT_GOO') {
    if (target.mon.hp > 0 && targetDamage > 0 && canBeBurned(state, targetId, attackerId, statusDeps)) {
      const chance = isMoveMakingContact(moveData, attacker, attackerHoldEffect) ? 30 : 20
      if (state.rng.random16() % 100 < chance) {
        // AbilityStatusEffectSafe(MOVE_EFFECT_BURN, battler, opponent) (abilities.cc:1126-1134, :277-284):
        // the effect runs at the post-loop script, and applyAbilityOnHitStatus's numeric branch forwards the
        // same (false, false, true) arguments to applyPrimaryStatusEffect.
        queueOrApplyStatus(MOVE_EFFECT_BURN)
      }
    }
  }

  // 4. Absorbant (src/abilities.cc:5397-5408)
  if (abilityId === 'ABILITY_ABSORBANT') {
    if (
      target.mon.hp > 0 &&
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      !target.mon.types.includes('GRASS') &&
      !hasFlag(target.statuses3, STATUS3_LEECHSEED) &&
      (moveData?.effect === 'EFFECT_ABSORB' || moveData?.effect === 'EFFECT_DREAM_EATER')
    ) {
      target.statuses3 |= attackerId | STATUS3_LEECHSEED
    }
  }

  // 5. Aftershock (src/abilities.cc:6350-6357)
  if (abilityId === 'ABILITY_AFTERSHOCK') {
    if (
      target.mon.hp > 0 &&
      targetDamage > 0 &&
      attackerId !== targetId &&
      Boolean(moveData && moveData.power > 0)
    ) {
      unmodelled.push("Aftershock's followup move (UseAttackerFollowUpMove MOVE_MAGNITUDE, abilities.cc:6355; ABILITY_AFTERSHOCK) is not modelled")
    }
  }

  // 6. Blade Dance (src/abilities.cc:9038-9045)
  if (abilityId === 'ABILITY_BLADE_DANCE') {
    if (
      isBattlerAlive(state, targetId) &&
      // IsDance(battler, move) (src/battle_util.c:9245) via DoesMoveMatchFlag,
      // not the static FLAG_DANCE alone: Festivities / Taekkyeon / Backstreet
      // Boy grant MOVE_FLAG_DANCE too (abilities.cc:10194, :10666, :11570).
      isDanceMove(state, attackerId, moveData, deps)
    ) {
      unmodelled.push("Blade Dance's followup move (UseAttackerFollowUpMove MOVE_LEAF_BLADE, abilities.cc:9043; ABILITY_BLADE_DANCE) is not modelled")
    }
  }

  // 7. Cute Charm family on attacker (src/abilities.cc:1207-1215, 6522-6536, 10009)
  if (
    abilityId === 'ABILITY_CUTE_CHARM' ||
    abilityId === 'ABILITY_TENDER_AFFECTION' ||
    abilityId === 'ABILITY_PURE_LOVE'
  ) {
    if (abilityId === 'ABILITY_PURE_LOVE') {
      if (
        targetDamage > 0 &&
        attacker.mon.hp < attacker.mon.maxHp &&
        canBattlerHeal(state, attackerId, attacker, unmodelled, deps.dataContext) &&
        hasFlag(target.mon.status2, STATUS2_INFATUATION)
      ) {
        const heal = Math.max(1, Math.floor(hpDealt / 4))
        attacker.mon.hp = Math.min(attacker.mon.maxHp, attacker.mon.hp + heal)
        syncPartyHp(state, attackerId)
      }
    }
    if (
      target.mon.hp > 0 &&
      targetDamage > 0 &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      canInfatuate(state, attackerId, targetId, statusDeps)
    ) {
      if (state.rng.random16() % 100 < 50) {
        // AbilityStatusEffectSafe(MOVE_EFFECT_ATTRACT, battler, opponent) (abilities.cc:1207-1215, :277-284) queues
        // like the plain hook; applyAttractEffect re-checks CanInfatuate with the holder as the source.
        queueOrApplyStatus('ATTRACT')
      }
    }
  }

  // 8. Damp on attacker (src/abilities.cc:564-576)
  if (abilityId === 'ABILITY_DAMP') {
    if (
      target.mon.hp > 0 &&
      targetDamage > 0 &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !target.mon.types.includes('WATER')
    ) {
      target.mon.types = ['WATER', 'WATER', 'MYSTERY']
    }
  }

  // 9. Elemental Charge (src/abilities.cc:5495-5519)
  if (abilityId === 'ABILITY_ELEMENTAL_CHARGE') {
    if (target.mon.hp > 0 && targetDamage > 0 && targetTurnDamaged(state, targetId, hpDealt)) {
      if (state.rng.random16() % 100 < 20) {
        if (moveTypeMatches(moveData, 'ELECTRIC')) {
          if (canBeParalyzed(state, attackerId, targetId, statusDeps)) {
            queueOrApplyStatus(MOVE_EFFECT_PARALYSIS)
          }
        } else if (moveTypeMatches(moveData, 'FIRE')) {
          if (canBeBurned(state, targetId, attackerId, statusDeps)) {
            queueOrApplyStatus(MOVE_EFFECT_BURN)
          }
        } else if (moveTypeMatches(moveData, 'ICE')) {
          if (canGetFrostbite(state, targetId, attackerId, statusDeps)) {
            queueOrApplyStatus(MOVE_EFFECT_FROSTBITE)
          }
        }
      }
    }
  }

  // 10. Envenom (src/abilities.cc:10270-10276)
  if (abilityId === 'ABILITY_ENVENOM') {
    if (
      target.mon.hp > 0 &&
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      canBePoisoned(state, attackerId, targetId, 'MOVE_NONE', statusDeps)
    ) {
      if (state.rng.random16() % 100 < 30) {
        queueOrApplyStatus(MOVE_EFFECT_POISON)
      }
    }
  }

  // Impaler (src/abilities.cc:10222-10232): ShouldApplyOnHitEffect(target), CanBleed(target), horn move, then the 30% roll (drawn last, after
  // the three checks pass), then AbilityStatusEffect(MOVE_EFFECT_BLEED). Its onOffensiveMultiplier is Mighty Horn's (impl/10-aliases.ts).
  if (abilityId === 'ABILITY_IMPALER') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      canBleed(state, targetId, attackerId, statusDeps) &&
      Boolean(moveData?.flags?.hornBased) &&
      state.rng.random16() % 100 < 30
    ) {
      queueOrApplyStatus(MOVE_EFFECT_BLEED)
    }
  }

  // Molten Blades (src/abilities.cc:7510-7520): CanBeBurned(target), Keen Edge move, then the 20% roll, then AbilityStatusEffect(MOVE_EFFECT_BURN).
  if (abilityId === 'ABILITY_MOLTEN_BLADES') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      canBeBurned(state, targetId, attackerId, statusDeps) &&
      isKeenEdgeMove(state, attackerId, moveId, statusDeps, unmodelled, resolvedMoveType) &&
      state.rng.random16() % 100 < 20
    ) {
      queueOrApplyStatus(MOVE_EFFECT_BURN)
    }
  }

  // Toxic Chain (src/abilities.cc:7698-7706): CanBePoisoned(battler, target, MOVE_NONE), 30% roll, AbilityStatusEffect(MOVE_EFFECT_TOXIC).
  // Komodo's onAttacker is `Impl<ABILITY_TOXIC_CHAIN>.onAttacker` (:10262-10267).
  if (abilityId === 'ABILITY_TOXIC_CHAIN' || abilityId === 'ABILITY_KOMODO') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      canBePoisoned(state, attackerId, targetId, 'MOVE_NONE', statusDeps) &&
      state.rng.random16() % 100 < 30
    ) {
      queueOrApplyStatus(MOVE_EFFECT_TOXIC)
    }
  }

  // ---- Cycle 106: on-hit attacker abilities. ShouldApplyOnHitEffect(target) == DidMoveHit() && IsBattlerAlive(target)
  // (src/battle_util.c:4058-4062: WasMoveSuccessful() = !(gMoveResultFlags & MOVE_RESULT_NO_EFFECT) && attacker != target,
  // DidMoveHit() = WasMoveSuccessful() && TARGET_TURN_DAMAGED), read with the same approximation the Impaler block uses
  // (target alive, TARGET_TURN_DAMAGED, attacker != target). The roll is always drawn last, after every earlier CHECK passes.

  // Arc Flash (src/abilities.cc:8082-8090): CanBeParalyzed(battler, target), then the 50% roll, then AbilityStatusEffect(MOVE_EFFECT_PARALYSIS).
  // Its onDefender half (:8091-8097) is separate and untouched.
  if (abilityId === 'ABILITY_ARC_FLASH') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      canBeParalyzed(state, attackerId, targetId, statusDeps) &&
      state.rng.random16() % 2 !== 0
    ) {
      queueOrApplyStatus(MOVE_EFFECT_PARALYSIS)
    }
  }

  // Hypnotic Trance (src/abilities.cc:12593-12601): move == MOVE_HYPNOSIS, WasMoveSuccessful(), CanBeConfused(target), no roll.
  // WasMoveSuccessful (src/battle_util.c:4058) = !(gMoveResultFlags & MOVE_RESULT_NO_EFFECT) && gBattlerAttacker != gBattlerTarget,
  // which the dispatcher supplies as `noEffect` (MoveEndAbilitiesContext.noEffect). Undefined (test dispatch) is treated as success.
  if (abilityId === 'ABILITY_HYPNOTIC_TRANCE') {
    if (
      moveId === 'MOVE_HYPNOSIS' &&
      !noEffect &&
      attackerId !== targetId &&
      canBeConfused(state, targetId, attackerId, statusDeps)
    ) {
      queueOrApplyStatus(MOVE_EFFECT_CONFUSION)
    }
  }

  // Icicle Fist (src/abilities.cc:12500-12508): IsIronFistBoosted(battler, move) (DoesMoveMatchFlag(... MOVE_FLAG_PUNCH),
  // battle_util.c:9375), CanGetFrostbite(target), then the 30% roll, then AbilityStatusEffect(MOVE_EFFECT_FROSTBITE).
  if (abilityId === 'ABILITY_ICICLE_FIST') {
    const fistDeclaredType = moveData?.type ? moveData.type.replace(/^TYPE_/, '') : 'NORMAL'
    const fistResolvedType = resolvedMoveType
      ? resolvedMoveType.replace(/^TYPE_/, '')
      : resolveEffectiveMoveType(attacker.mon.abilities, moveId, fistDeclaredType, moveData?.flags ?? {}).moveType
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      isIronFistBoosted(attacker.mon.abilities, moveData?.flags ?? {}, moveData?.split ?? 'STATUS', fistDeclaredType, fistResolvedType) &&
      canGetFrostbite(state, targetId, attackerId, statusDeps) &&
      state.rng.random16() % 100 < 30
    ) {
      queueOrApplyStatus(MOVE_EFFECT_FROSTBITE)
    }
  }

  // Laser Drill (src/abilities.cc:11007-11015): CanBeBurned(target), gBattleMoves[move].hornBased, then the 50% roll,
  // then AbilityStatusEffect(MOVE_EFFECT_BURN).
  if (abilityId === 'ABILITY_LASER_DRILL') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      canBeBurned(state, targetId, attackerId, statusDeps) &&
      Boolean(moveData?.flags?.hornBased) &&
      state.rng.random16() % 2 !== 0
    ) {
      queueOrApplyStatus(MOVE_EFFECT_BURN)
    }
  }

  // Piercing Solo (src/abilities.cc:8011-8019): CanBleed(target), IsSoundMove(battler, move), no roll,
  // then AbilityStatusEffect(MOVE_EFFECT_BLEED).
  if (abilityId === 'ABILITY_PIERCING_SOLO') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      canBleed(state, targetId, attackerId, statusDeps) &&
      isSoundMove(state, attackerId, moveId, statusDeps, unmodelled)
    ) {
      queueOrApplyStatus(MOVE_EFFECT_BLEED)
    }
  }

  // Radio Jam (src/abilities.cc:7544-7552): CanBeDisabled(target), IsSoundMove(battler, move), then the 20% roll,
  // then AbilityStatusEffect(MOVE_EFFECT_DISABLE). applyAbilityOnHitStatus's 'DISABLE' branch carries the script's own
  // CanBeDisabled + DisableLastUsedMove writes (battle_script_commands.c:2955-2959, :10714-10737).
  if (abilityId === 'ABILITY_RADIO_JAM') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      canBeDisabled(state, targetId, attackerId, statusDeps) &&
      isSoundMove(state, attackerId, moveId, statusDeps, unmodelled) &&
      state.rng.random16() % 100 < 20
    ) {
      queueOrApplyStatus('DISABLE')
    }
  }

  // Sharp Talons (src/abilities.cc:11345-11353): DoesMoveMatchFlag(battler, move, moveType, MOVE_FLAG_KICK) -- statusEffects.ts
  // isStrikerMove, the same helper IsStrikerBoosted uses (:9377) -- then CanBleed(target), then the 50% roll,
  // then AbilityStatusEffect(MOVE_EFFECT_BLEED).
  if (abilityId === 'ABILITY_SHARP_TALONS') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      isStrikerMove(state, attackerId, moveId, statusDeps) &&
      canBleed(state, targetId, attackerId, statusDeps) &&
      state.rng.random16() % 2 !== 0
    ) {
      queueOrApplyStatus(MOVE_EFFECT_BLEED)
    }
  }

  // Shocking Jaws (src/abilities.cc:5716-5724) / Shocking Maw (:8822-8823, `Impl<ABILITY_SHOCKING_JAWS>.onAttacker`):
  // CanBeParalyzed(battler, target), FLAG_STRONG_JAW_BOOST (= flags.biteBased), then the 50% roll,
  // then AbilityStatusEffect(MOVE_EFFECT_PARALYSIS).
  if (abilityId === 'ABILITY_SHOCKING_JAWS' || abilityId === 'ABILITY_SHOCKING_MAW') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      canBeParalyzed(state, attackerId, targetId, statusDeps) &&
      Boolean(moveData?.flags?.biteBased) &&
      state.rng.random16() % 2 !== 0
    ) {
      queueOrApplyStatus(MOVE_EFFECT_PARALYSIS)
    }
  }

  // Stun Shock (src/abilities.cc:8917-8933): the 60% roll, then switch (Random() % 2); both rolls are drawn after
  // ShouldApplyOnHitEffect passes, and the %2 roll is consumed even when the branch's own CHECK fails.
  // case 0: CanBePoisoned(battler, target, MOVE_NONE) then MOVE_EFFECT_POISON; case 1: CanBeParalyzed(battler, target)
  // then MOVE_EFFECT_PARALYSIS.
  if (abilityId === 'ABILITY_STUN_SHOCK') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      state.rng.random16() % 100 < 60
    ) {
      const branch = state.rng.random16() % 2
      if (branch === 0 && canBePoisoned(state, attackerId, targetId, 'MOVE_NONE', statusDeps)) {
        queueOrApplyStatus(MOVE_EFFECT_POISON)
      } else if (branch === 1 && canBeParalyzed(state, attackerId, targetId, statusDeps)) {
        queueOrApplyStatus(MOVE_EFFECT_PARALYSIS)
      }
    }
  }

  // Light Saber (src/abilities.cc:11021-11038): DoesMoveMatchFlag(... MOVE_FLAG_KEEN_EDGE) (isKeenEdgeMove), then the 50% roll,
  // then switch (Random() % 4): case 0 CanBeBurned(target) -> MOVE_EFFECT_BURN; case 1 CanBeParalyzed(battler, target) ->
  // MOVE_EFFECT_PARALYSIS; default nothing. Draw order is the %2 roll followed by the %4 roll.
  if (abilityId === 'ABILITY_LIGHT_SABER') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      isKeenEdgeMove(state, attackerId, moveId, statusDeps, unmodelled, resolvedMoveType) &&
      state.rng.random16() % 2 !== 0
    ) {
      const branch = state.rng.random16() % 4
      if (branch === 0 && canBeBurned(state, targetId, attackerId, statusDeps)) {
        queueOrApplyStatus(MOVE_EFFECT_BURN)
      } else if (branch === 1 && canBeParalyzed(state, attackerId, targetId, statusDeps)) {
        queueOrApplyStatus(MOVE_EFFECT_PARALYSIS)
      }
    }
  }

  // Hydro Circuit (src/abilities.cc:5368-5380): ShouldApplyOnHitEffect(battler) -- the ATTACKER, so attacker alive and the
  // move hit -- then not at max HP, CanBattlerHeal(battler), moveType == TYPE_WATER. gBattleMoveDamage = -gHpDealt / 4
  // (s32 division truncating toward zero), bumped to -1 when zero; BattleScript_HydroCircuitAbsorbEffectActivated
  // (battle_scripts_1.s:11563-11570) runs manipulatedamage DMG_TO_HP_FROM_ABILITY (GetDrainedBigRootHp, battle_util.c:2369-2377)
  // and heals BS_ATTACKER (healthbarupdate/datahpupdate BS_ATTACKER). moveType is GET_MOVE_TYPE's resolved type (battle_util.c:9019).
  if (abilityId === 'ABILITY_HYDRO_CIRCUIT') {
    if (
      attacker.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(battler) (battle_util.c:4060)
      attackerId !== targetId &&
      attacker.mon.hp < attacker.mon.maxHp &&
      canBattlerHeal(state, attackerId, attacker, unmodelled, deps.dataContext) &&
      moveTypeName() === 'WATER'
    ) {
      healFromAbilityDrain(state, attackerId, Math.max(1, Math.floor(hpDealt / 4)), deps)
    }
  }

  // Pinnacle Blade (src/abilities.cc:8687-8720; its onInfiltrate half is statusEffects.ts infiltratesSubstitute): DidMoveHit() only -- the
  // target may already have fainted -- then a Keen Edge move. A keen-edge move always infiltrates Substitute, so the hit landed on the mon.
  if (abilityId === 'ABILITY_PINNACLE_BLADE') {
    if (targetTurnDamaged(state, targetId, hpDealt) && attackerId !== targetId && isKeenEdgeMove(state, attackerId, moveId, statusDeps, unmodelled, resolvedMoveType)) { // DidMoveHit (battle_util.c:4060)
      // BattleScript_AttackerDestroysSubstitute (data/battle_scripts_1.s:10706-10710) only prints a message and plays the fade animation; the
      // state change is the C's `substituteHP = 0` (:8698-8700), which MOVEEND_SUBSTITUTE (case 16) turns into the cleared STATUS2_SUBSTITUTE.
      if (target.volatiles.substituteHp) {
        target.volatiles.substituteHp = 0
      }

      if (isBattlerAlive(state, targetId)) {
        const targetSide = state.sides[targetId & 1]
        // BattleScript_AttackerShattersScreens (data/battle_scripts_1.s:6374-6378) is `removelightscreenreflect`, i.e. Cmd_removelightscreenreflect
        // (battle_script_commands.c:12384-12416, side = GetBattlerSide(gBattlerTarget)); same writes as Brick Break (turn.ts).
        if (targetSide.timers.reflectTimer || targetSide.timers.lightscreenTimer || targetSide.timers.auroraVeilTimer) {
          if (hasFlag(targetSide.statuses, SIDE_STATUS_SCREEN_ANY | SIDE_STATUS_SMOKESCREEN)) {
            targetSide.statuses = clearFlag(targetSide.statuses, SIDE_STATUS_SCREEN_ANY | SIDE_STATUS_SMOKESCREEN)
            targetSide.timers.reflectTimer = 0
            targetSide.timers.lightscreenTimer = 0
            targetSide.timers.auroraVeilTimer = 0
            targetSide.timers.smokescreenTimer = 0
          }
        }

        // AbilityStatusEffectDirect(MOVE_EFFECT_FEINT) (abilities.cc:270-275 -> SetMoveEffect -> battle_script_commands.c:2879-2891), gated by
        // IS_BATTLER_PROTECTED (include/battle.h:762-764). SetMoveEffect's Sheer Force (:2361) and Substitute (:2388) gates still apply.
        const isProtected =
          Boolean(target.round.protectMove) ||
          hasFlag(targetSide.statuses, SIDE_STATUS_WIDE_GUARD | SIDE_STATUS_CRAFTY_SHIELD | SIDE_STATUS_MAT_BLOCK)
        if (
          isProtected &&
          !testSheerForceFlag(state, attackerId, moveId, statusDeps) &&
          !doesSubstituteBlockMove(state, attackerId, targetId, moveId, statusDeps, unmodelled)
        ) {
          target.round.protectMove = null
          targetSide.statuses = clearFlag(targetSide.statuses, SIDE_STATUS_WIDE_GUARD | SIDE_STATUS_CRAFTY_SHIELD | SIDE_STATUS_MAT_BLOCK)
        }
      }
    }
  }

  // ---- Cycle 106b: second batch of on-hit attacker abilities. Same ShouldApplyOnHitEffect(x) approximation as the
  // Cycle 106 block above (target alive, the hit's damage gate, attacker != target); `moveType` is the effective (ate-adjusted)
  // move type, via the `moveTypeName()` closure defined in Cycle 91b.

  // Blood Stain (src/abilities.cc:8372-8386; ON_EITHER(BloodStain), assigned to BOTH hooks by ON_EITHER_ABILITY
  // (:54) -- on the onAttacker path `battler` is the holder (the attacker) and `opponent` is gBattlerTarget, the mon
  // whose ability is replaced). ReplaceAbility (battle_util.c:9325) writes abilities[0]; the same writes Mummy's port
  // above makes, plus DisableSwitchInAbility (:3922-3927).
  if (abilityId === 'ABILITY_BLOOD_STAIN') {
    const targetPrimary = target.mon.abilities.ability ?? 'ABILITY_NONE'
    if (
      target.mon.hp > 0 && // ShouldApplyOnHitEffect(opponent)
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !PERSISTENT_OR_UNSUPPRESSABLE_ABILITIES.includes(targetPrimary) &&
      !hasAbilityIgnoringSuppression(target, abilityId) &&
      !doesBattlerHaveAbilityShield(target, deps)
    ) {
      updateAbilityStateForNewAbility(target, abilityId)
      target.mon.abilities.ability = abilityId
      disableSwitchInAbility(state, targetId, abilityId, deps.dataContext)
    }
  }

  // Daybreak (src/abilities.cc:9193-9205; ON_EITHER(Daybreak), :9206-9208): ShouldApplyOnHitEffect(opponent),
  // CanBeBurned(opponent), IsMoveMakingContact, then AbilityStatusEffectSafe(MOVE_EFFECT_BURN, battler, opponent) --
  // no roll. AbilityStatusEffectSafe (:277-284) only writes gBattleScripting.moveEffect and BattleScriptCalls the
  // safe script, and on the onAttacker path gStackBattler1/2 are the holder and the hit target, so it queues like the
  // plain hook.
  if (abilityId === 'ABILITY_DAYBREAK') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      canBeBurned(state, targetId, attackerId, statusDeps) &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect)
    ) {
      queueOrApplyStatus(MOVE_EFFECT_BURN)
    }
  }

  // Demolitionist (src/abilities.cc:7771-7785): DidMoveHit() -- which does NOT require the target alive, so a
  // lethal hit still shatters the screens -- then the holder's own readiedAction volatile, then the TARGET side's
  // reflect / light screen / aurora veil timers (GetBattlerSide(target)). BattleScript_AttackerShattersScreens
  // (data/battle_scripts_1.s:6374-6378) is `removelightscreenreflect`; the writes are the ones Pinnacle Blade
  // already carries (battle_script_commands.c:12384-12416).
  if (abilityId === 'ABILITY_DEMOLITIONIST') {
    const targetSide = state.sides[targetId & 1]
    if (
      targetTurnDamaged(state, targetId, hpDealt) && // DidMoveHit (battle_util.c:4060)
      attackerId !== targetId &&
      attacker.volatiles.readiedAction &&
      targetSide &&
      (targetSide.timers.reflectTimer || targetSide.timers.lightscreenTimer || targetSide.timers.auroraVeilTimer)
    ) {
      if (hasFlag(targetSide.statuses, SIDE_STATUS_SCREEN_ANY | SIDE_STATUS_SMOKESCREEN)) {
        targetSide.statuses = clearFlag(targetSide.statuses, SIDE_STATUS_SCREEN_ANY | SIDE_STATUS_SMOKESCREEN)
        targetSide.timers.reflectTimer = 0
        targetSide.timers.lightscreenTimer = 0
        targetSide.timers.auroraVeilTimer = 0
        targetSide.timers.smokescreenTimer = 0
      }
    }
  }

  // Gulp Missile, onAttacker (src/abilities.cc:3262-3288): not transformed, the holder IS SPECIES_CRAMORANT, then
  // `(Surf / Triple Dive && TARGET_TURN_DAMAGED) || holder is STATUS3_UNDERWATER || (Dive && acceleratedTwoTurn)`.
  // The third branch is dead code at this SHA: nothing anywhere in the tree ever writes
  // gBattleScripting.acceleratedTwoTurn = TRUE (battle_util.c:745 and battle_main.c:2738 only clear it), and the sim
  // has no such field, so it is modelled as always-false -- which is what the C does at runtime.
  // `hp <= maxHP / 2` picks GORGING else GULPING; UpdateAbilityStateIndicesForNewSpecies + the species write +
  // BattleScript_AttackerFormChange are changeBattlerForm + applySwitchInAbilities, exactly as in Shields Down below.
  // (This ability's onDefender half is a separate hook, ported in handleDefenderMoveEndAbility below;
  //  it is not touched here.)
  if (abilityId === 'ABILITY_GULP_MISSILE') {
    if (
      !hasFlag(attacker.mon.status2, STATUS2_TRANSFORMED) &&
      attacker.mon.speciesId === 'SPECIES_CRAMORANT' &&
      (((moveId === 'MOVE_SURF' || moveId === 'MOVE_TRIPLE_DIVE') && targetTurnDamaged(state, targetId, hpDealt)) ||
        hasFlag(attacker.statuses3, STATUS3_UNDERWATER))
    ) {
      const newSpecies =
        attacker.mon.hp <= Math.trunc(attacker.mon.maxHp / 2) ? 'SPECIES_CRAMORANT_GORGING' : 'SPECIES_CRAMORANT_GULPING'
      changeBattlerForm(state, attackerId, newSpecies, deps.dataContext)
      applySwitchInAbilities(state, attackerId, deps, unmodelled)
    }
  }

  // Hollow Ice Zone (src/abilities.cc:12178-12198): an Ice move, ShouldApplyOnHitEffect(target), the target is not
  // already an ice statue, and the target does not itself have the ability (BattlerHasAbility(..., FALSE): no Mold
  // Breaker, but Neutralizing Gas / Gastro Acid still suppress). BattleScript_IceStatue (data/battle_scripts_1.s:
  // 12597-12600) is the message alone. SET_BATTLER_TYPE (include/battle.h:755-760) writes all three type slots.
  // The scheduled entry is copied verbatim from the C's ExtraSwitchActionStruct: switchingBattler is `battler`, the
  // HOLDER (so Hollow Ice Zone switches the attacker out, not the frozen target), and sourceBattler is the holder.
  if (abilityId === 'ABILITY_HOLLOW_ICE_ZONE') {
    if (
      moveTypeName() === 'ICE' &&
      target.mon.hp > 0 && // ShouldApplyOnHitEffect(target)
      targetTurnDamaged(state, targetId, hpDealt) &&
      attackerId !== targetId &&
      !target.volatiles.iceStatue &&
      !battlerHasSimAbility(state, target, abilityId, false, attackerId, false, deps.dataContext)
    ) {
      target.volatiles.iceStatue = true
      target.mon.types = ['ICE', 'ICE', 'MYSTERY']
      tryScheduleSwitch(state, {
        ability: abilityId,
        setAbilityState: false,
        switchingBattler: attackerId,
        sourceBattler: attackerId,
        script: 'EMERGENCY_EXIT',
      })
    }
  }

  // Home Run (src/abilities.cc:11926-11985). gIsCriticalHit, ShouldApplyOnHitEffect(battler) -- the ATTACKER -- and the
  // ability state still clear. The five CalculateStat(..., FALSE x4) calls are battle_util.c:7105-7217 with
  // isAttack / isCrit / isUnaware all FALSE and a zeroed secondaryStat: the stat stage is left as it is (only
  // BenefitsFromStatBuffs can clamp it) and the tail is the stage ratio then extraStatLevel. STAT_SPEED delegates to
  // GetBattlerTotalSpeedStat(battler, TOTAL_SPEED_PRIMARY, move) (battle_main.c:4195-4210), i.e. the ability-adjusted
  // raw stat before stages.
  if (abilityId === 'ABILITY_HOME_RUN') {
    const slot = findAbilitySlot(attacker.mon.abilities, abilityId)
    if (
      isCriticalHit === true &&
      attacker.mon.hp > 0 && // ShouldApplyOnHitEffect(battler)
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(battler) (battle_util.c:4060)
      attackerId !== targetId &&
      slot !== -1 &&
      !attacker.volatiles.abilityState[slot] // CHECK_NOT(GetAbilityState(battler, ability))
    ) {
      // The same gaps Strength Sap's CalculateStat port carries (moveEffects.ts): no onStat ability hooks and no
      // Wonder Room swap, plus the burn / frostbite halving's IgnoresBurnAtkDrop / IgnoresFrostbiteSpatkDrop checks
      // (:7095-7103) when a relevant status is actually up.
      unmodelled.push("Home Run's CalculateStat (battle_util.c:7105-7217) applies no onStat ability hooks and ignores Wonder Room")

      const common = {
        isUnaware: false,
        isWonderRoomActive: false,
        isOffensiveStatForWonderRoom: false,
        isCrit: false,
        isAttackRole: false,
        benefitsFromStatBuffs: benefitsFromStatBuffs(state, attackerId),
        applyOnStatHooks: (s: number) => s, // no onStat registry in the sim
        secondaryStatPercent: 0,
        statStageRatios: deps.statStageRatios,
      }
      const isFacade = moveData?.effect === 'EFFECT_FACADE'
      const isBurned = hasFlag(attacker.mon.status1, STATUS1_BURN) && !isFacade
      const isFrostbitten = hasFlag(attacker.mon.status1, STATUS1_FROSTBITE) && !isFacade
      if (isBurned || isFrostbitten) {
        unmodelled.push(
          "Home Run's CalculateStat burn / frostbite halving does not check IgnoresBurnAtkDrop / IgnoresFrostbiteSpatkDrop (battle_util.c:7095-7103)",
        )
      }
      const isIceInHail =
        attacker.mon.types.includes('ICE') && isBattlerWeatherAffected(state, attackerId, WEATHER_HAIL_ANY, statusDeps)
      const isRockInSandstorm =
        attacker.mon.types.includes('ROCK') && isBattlerWeatherAffected(state, attackerId, WEATHER_SANDSTORM_ANY, statusDeps)
      // CalculateStat's STAT_SPEED case (:7179) is GetBattlerTotalSpeedStat(battler, TOTAL_SPEED_PRIMARY, move); the
      // stage and extra level are then applied by CalculateStat's own tail, which calculateBattleStat does below.
      const speedPrimary = getBattlerTotalSpeedStat(
        state,
        attackerId,
        TOTAL_SPEED_PRIMARY,
        moveId,
        { ...deps.turnOrder, isBattlerGrounded: (id: number) => isBattlerGrounded(state, id, deps.grounding) },
        deps.statStageRatios,
      )

      const stats: [number, number][] = [
        [
          STAT_ATK,
          calculateBattleStat({
            ...common,
            rawStat: attacker.mon.rawStats.atk,
            extraStatLevel: attacker.volatiles.extraAttackLevel ?? 0,
            statStage: attacker.mon.statStages[STAT_ATK] ?? DEFAULT_STAT_STAGE,
            preModify: attackPreModify({
              violentRush: !!attacker.volatiles.violentRush,
              showdownMode: !!attacker.volatiles.showdownMode,
              readiedAction: !!attacker.volatiles.readiedAction,
              isBurned,
            }),
          }),
        ],
        [
          STAT_DEF,
          calculateBattleStat({
            ...common,
            rawStat: attacker.mon.rawStats.def,
            extraStatLevel: attacker.volatiles.extraDefenseLevel ?? 0,
            statStage: attacker.mon.statStages[STAT_DEF] ?? DEFAULT_STAT_STAGE,
            preModify: defensePreModify({ isIceTypeInHail: isIceInHail }),
          }),
        ],
        [
          STAT_SPATK,
          calculateBattleStat({
            ...common,
            rawStat: attacker.mon.rawStats.spatk,
            extraStatLevel: attacker.volatiles.extraSpAttackLevel ?? 0,
            statStage: attacker.mon.statStages[STAT_SPATK] ?? DEFAULT_STAT_STAGE,
            preModify: spAttackPreModify({ rapidResponse: !!attacker.volatiles.rapidResponse, isFrostbitten }),
          }),
        ],
        [
          STAT_SPDEF,
          calculateBattleStat({
            ...common,
            rawStat: attacker.mon.rawStats.spdef,
            extraStatLevel: attacker.volatiles.extraSpDefenseLevel ?? 0,
            statStage: attacker.mon.statStages[STAT_SPDEF] ?? DEFAULT_STAT_STAGE,
            preModify: spDefensePreModify({ isRockTypeInSandstorm: isRockInSandstorm }),
          }),
        ],
        [
          STAT_SPEED,
          calculateBattleStat({
            ...common,
            rawStat: speedPrimary,
            extraStatLevel: attacker.volatiles.extraSpeedLevel ?? 0,
            statStage: attacker.mon.statStages[STAT_SPEED] ?? DEFAULT_STAT_STAGE,
            preModify: (s: number) => s,
          }),
        ],
      ]

      // "This is just a partial bubble sort" (:11952-11960): the tie-break `Random() % 2` is drawn only on equal
      // values, in loop order, and a nonzero result skips the swap.
      for (const maxValueIndex of [4, 3]) {
        for (let i = 0; i < maxValueIndex; i++) {
          if (stats[i][1] < stats[maxValueIndex][1]) continue
          if (stats[i][1] === stats[maxValueIndex][1] && state.rng.random16() % 2 !== 0) continue
          const tmp = stats[i]
          stats[i] = stats[maxValueIndex]
          stats[maxValueIndex] = tmp
        }
      }

      // "Sort stats by boost order. Read LIFO so in reverse order." (:11964-11974).
      const statsToBoost: number[] = []
      for (const statId of [STAT_SPEED, STAT_SPDEF, STAT_DEF, STAT_SPATK, STAT_ATK]) {
        for (let i = 0; i < 3; i++) {
          if (stats[i][0] === statId) {
            statsToBoost.push(statId)
            break
          }
        }
        if (statsToBoost.length >= 3) break
      }

      for (const stat of statsToBoost) {
        if (!canRaiseStat(state, attackerId, stat, deps.dataContext)) continue // FILTER(CanRaiseStat(battler, stat))
        attacker.volatiles.abilityState[slot] = 1 // SetAbilityState(battler, ability, 1)
        // SetStatChanger(stat, 1) + BattleScript_StackBattlerStatUp (data/battle_scripts_1.s:9028-9037), i.e.
        // `statbuffchange MOVE_EFFECT_AFFECTS_USER` with gBattlerAttacker = the holder.
        const res = changeStatBuffs(
          state,
          attackerId,
          attackerId,
          targetId,
          1,
          stat,
          MOVE_EFFECT_AFFECTS_USER,
          true,
          { dataContext: deps.dataContext, grounding: deps.grounding },
          unmodelled,
          moveId,
        )
        if (res.delta !== 0) {
          result.statChanges.push({ battlerId: attackerId, stat, change: res.delta })
        }
      }
    }
  }

  // Know Your Place (src/abilities.cc:9074-9085): ShouldApplyOnHitEffect(target), the target is not already dazed,
  // contact. Then `gVolatileStructs[target].dazed = 5` (a 3-bit field, `5` fits) and `started.dazed = TRUE`; the
  // timer itself is decremented by ENDTURN_GENERIC_BATTLER_TIMERS (battle_util.c:2960-2979, SUBTRACT_VOLATILE_TIMER),
  // which endTurn.ts still notes as unapplied. BattleScript_TargetDazed (data/battle_scripts_1.s:12469-12472) is the
  // message alone. No roll.
  // Tangled Tails (src/abilities.cc:12001-12004) is `.onAttacker = Impl<ABILITY_KNOW_YOUR_PLACE>.onAttacker`, so the
  // same lambda runs for it; its `.grappler = TRUE` is a damage-side flag (not this hook) and is not touched here.
  if (abilityId === 'ABILITY_KNOW_YOUR_PLACE' || abilityId === 'ABILITY_TANGLED_TAILS') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      !target.volatiles.dazed &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect)
    ) {
      target.volatiles.dazed = 5
      target.volatiles.started.dazed = true
    }
  }

  // Paint Shot (src/abilities.cc:10711-10725): ShouldApplyOnHitEffect(target), the target is not already of the
  // move's type, IsMegaLauncherBoosted(battler, move) (battle_util.c:9373 -> DoesMoveMatchFlag(... MOVE_FLAG_MEGA_LAUNCHER),
  // i.e. the bulletBased flag or Gunman). Then type1 = type2 = moveType and type3 = TYPE_MYSTERY (:10720-10722).
  if (abilityId === 'ABILITY_PAINT_SHOT') {
    const moveType = moveTypeName()
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      moveType !== null &&
      !target.mon.types.includes(moveType) &&
      isMegaLauncherBoostedMove(state, attackerId, moveData, deps)
    ) {
      target.mon.types = [moveType, moveType, 'MYSTERY']
    }
  }

  // Shields Down, onAttacker (src/abilities.cc:2680-2720): alive, not MOVE_RESULT_NO_EFFECT, the move's effect is
  // EFFECT_SHELL_SMASH, not transformed; then the gHpTransformations row (battle_util.c:3798-3810) whose ability is
  // this one and whose highHpSpecies is the battler's species. The C then runs UpdateAbilityStateIndicesForNewSpecies,
  // SetAbilityState(TRUE) and the species write before BattleScript_AttackerFormChange (data/battle_scripts_1.s:
  // 8454-8462), whose handleformchange cases 0-2 are changeBattlerForm (species + ability-slot remap + RecalcBattlerStats).
  if (abilityId === 'ABILITY_SHIELDS_DOWN') {
    if (
      attacker.mon.hp > 0 && // CHECK(IsBattlerAlive(battler))
      !noEffect && // CHECK_NOT(gMoveResultFlags & MOVE_RESULT_NO_EFFECT)
      moveData?.effect === 'EFFECT_SHELL_SMASH' && // CHECK(gBattleMoves[move].effect == EFFECT_SHELL_SMASH)
      !hasFlag(attacker.mon.status2, STATUS2_TRANSFORMED)
    ) {
      const row = HP_TRANSFORMATIONS.find((t) => t.ability === abilityId && t.highHpSpecies === attacker.mon.speciesId)
      if (row) {
        // UpdateAbilityStateIndicesForNewSpecies + the species write; BattleScript_AttackerFormChange's
        // handleformchange cases 0-2 are changeBattlerForm and its tail `switchinabilities BS_ATTACKER` is
        // applySwitchInAbilities (formChange.ts's tryTransformAttacker, same script).
        changeBattlerForm(state, attackerId, row.lowHpSpecies, deps.dataContext)
        // SetAbilityState(battler, ability, TRUE) after the remap, so the flag lands in the NEW slot for the ability.
        const slot = findAbilitySlot(attacker.mon.abilities, abilityId)
        if (slot !== -1) attacker.volatiles.abilityState[slot] = 1
        applySwitchInAbilities(state, attackerId, deps, unmodelled)
      }
    }
  }

  // Sinister Claws (src/abilities.cc:12415-12429): ShouldApplyOnHitEffect(target), a Keen Edge move,
  // StatLowerableOrMirrorArmor(target, STAT_SPDEF), then the once-per-turn-per-target counter (Get/Set once-per-turn
  // ability counter, battle_util.c -- the same pattern Whiplash and Chainsaw use), then
  // AbilityStatusEffect(MOVE_EFFECT_SP_DEF_MINUS_1).
  if (abilityId === 'ABILITY_SINISTER_CLAWS') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      isKeenEdgeMove(state, attackerId, moveId, statusDeps, unmodelled, resolvedMoveType) &&
      canLowerStatOrMirrorArmor(state, targetId, STAT_SPDEF, deps.dataContext)
    ) {
      const affected = getOncePerTurnAbilityCounter(state, attackerId, abilityId, deps.dataContext)
      if ((affected & (1 << targetId)) === 0) {
        // Counter at hook time; AbilityStatusEffect(MOVE_EFFECT_SP_DEF_MINUS_1) at the post-loop flush.
        setOncePerTurnAbilityCounter(state, attackerId, abilityId, affected | (1 << targetId), deps.dataContext)
        queueOrApplyStatChange((out) => {
          if (target.mon.hp === 0) return
          applyAbilityStatDrop(state, attackerId, targetId, STAT_SPDEF, moveId, deps, statusDeps, unmodelled, out)
        })
      }
    }
  }

  // Spectral Shroud (src/abilities.cc:4883-4901). Its onAttacker is `Impl<ABILITY_SPECTRALIZE>.onAttacker(...) |
  // SpectralShroud(...)` -- a bitwise OR, so BOTH halves run: the ATE half is handled by the ATE_ON_HIT_STATUS block
  // above (SPECTRALIZE's entry, reached for this ability too), and this half is SpectralShroud (:4883-4894). Its
  // onMoveType / onStab are SPECTRALIZE's (10-aliases.ts), already the damage side. Draw order: the ATE block's
  // `Random() % 10` (only when its own CHECKs pass) precedes this half's `Random() % 100`.
  // The status-move branch uses WasMoveSuccessful() + IsBattlerAlive(target) instead of ShouldApplyOnHitEffect; the
  // dispatcher carries the MOVE_RESULT_NO_EFFECT bit as `noEffect`. It has NO attacker != target guard, which the
  // C makes visible on a self-targeted status move (CanBePoisoned(battler, battler) then poisons the user) -- kept
  // as written rather than quietly tightened.
  if (abilityId === 'ABILITY_SPECTRAL_SHROUD') {
    const applies =
      moveData?.split === 'STATUS'
        ? !noEffect && target.mon.hp > 0
        : target.mon.hp > 0 && targetTurnDamaged(state, targetId, hpDealt) && attackerId !== targetId
    if (
      applies &&
      canBePoisoned(state, attackerId, targetId, 'MOVE_NONE', statusDeps) &&
      state.rng.random16() % 100 < 30
    ) {
      queueOrApplyStatus(MOVE_EFFECT_TOXIC)
    }
  }

  // Spinning Top (src/abilities.cc:5116-5142): ShouldApplyOnHitEffect(battler) -- the ATTACKER -- then a Fighting
  // move, then CheckAndSetOncePerTurnAbility (consumed even when neither part below happens). GetClearableHazardFlags
  // (:424-428) is SIDE_STATUS_HAZARDS_ANY minus Sticky Web while the side's Foamy Web is up; the C clears only the
  // flag bits and the two side timers (no spikesAmount / toxicSpikesAmount reset, unlike Pickup), which is why the
  // sim's Pickup block's extra two writes are NOT copied here. Then ChangeStatBuffs(battler, +1, STAT_SPEED,
  // MOVE_EFFECT_AFFECTS_USER, NULL) -- a direct call, not SetMoveEffect, so no Sheer Force / Substitute gate.
  if (abilityId === 'ABILITY_SPINNING_TOP') {
    if (
      attacker.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(battler) (battle_util.c:4060)
      attackerId !== targetId &&
      moveTypeName() === 'FIGHTING' &&
      checkAndSetOncePerTurnAbility(state, attackerId, abilityId, deps.dataContext)
    ) {
      const holderSide = state.sides[attackerId & 1]
      if (holderSide) {
        let hazardBits = SIDE_STATUS_HAZARDS_ANY
        if (holderSide.timers.foamyWeb) hazardBits &= ~SIDE_STATUS_STICKY_WEB
        if (hasFlag(holderSide.statuses, hazardBits) || holderSide.timers.hotCoals || holderSide.timers.caltrops) {
          holderSide.statuses = clearFlag(holderSide.statuses, hazardBits)
          holderSide.timers.hotCoals = false
          holderSide.timers.caltrops = false
        }
      }
      const res = changeStatBuffs(
        state,
        attackerId,
        attackerId,
        targetId,
        1,
        STAT_SPEED,
        MOVE_EFFECT_AFFECTS_USER,
        false,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (res.delta !== 0) {
        result.statChanges.push({ battlerId: attackerId, stat: STAT_SPEED, change: res.delta })
      }
    }
  }

  // ---- Cycle 106c: third batch of on-hit attacker abilities. Same ShouldApplyOnHitEffect(x) approximation as the
  // Cycle 106 / 106b blocks above (target alive, the hit's damage gate, attacker != target); `moveTypeName()` is the effective
  // (ate-adjusted) move type.

  // Venoblaze Pincers (src/abilities.cc:8129-8146): ShouldApplyOnHitEffect(target), a physical move, then the 20% roll,
  // then a SECOND draw switching on Random() % 2: case 0 CanBeBurned(target) -> MOVE_EFFECT_BURN, case 1
  // CanBePoisoned(battler, target, MOVE_NONE) -> MOVE_EFFECT_TOXIC. The %2 draw is consumed even when the branch's own
  // CHECK fails (a failing CanX does nothing, no reroll), and the switch has no default. Its onOffensiveMultiplier
  // (:8147-8150, physical moves MUL(1.2)) is the damage side and is not this hook.
  if (abilityId === 'ABILITY_VENOBLAZE_PINCERS') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      moveData?.split === 'PHYSICAL' &&
      state.rng.random16() % 100 < 20
    ) {
      const branch = state.rng.random16() % 2
      if (branch === 0 && canBeBurned(state, targetId, attackerId, statusDeps)) {
        queueOrApplyStatus(MOVE_EFFECT_BURN)
      } else if (branch === 1 && canBePoisoned(state, attackerId, targetId, 'MOVE_NONE', statusDeps)) {
        queueOrApplyStatus(MOVE_EFFECT_TOXIC)
      }
    }
  }

  // Virus (src/abilities.cc:10907-10913): ShouldApplyOnHitEffect(target), moveType == TYPE_ELECTRIC, then
  // CanBePoisoned(battler, target, move) -- the REAL move id, not MOVE_NONE: CanPoisonType (battle_script_commands.c:
  // 6462-6468) hands the move to each onCanStatusType hook, and the sim's canPoisonType only reads it for Poison Sting's
  // Angel's Wrath bypass -- then AbilityStatusEffect(MOVE_EFFECT_POISON). No roll.
  if (abilityId === 'ABILITY_VIRUS') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      moveTypeName() === 'ELECTRIC' &&
      canBePoisoned(state, attackerId, targetId, moveId, statusDeps)
    ) {
      queueOrApplyStatus(MOVE_EFFECT_POISON)
    }
  }

  // Vitality Strike (src/abilities.cc:8545-8556): ShouldApplyOnHitEffect(battler) -- the ATTACKER -- then not at max HP,
  // CanBattlerHeal(battler), IsIronFistBoosted(battler, move) (battle_util.c:9375 -> DoesMoveMatchFlag(... MOVE_FLAG_PUNCH)).
  // gBattleMoveDamage = -gHpDealt / 10 (s32, truncating toward zero), bumped to -1 when zero, then
  // BattleScript_HydroCircuitAbsorbEffectActivated (data/battle_scripts_1.s:11563-11570) -- the same script Hydro Circuit
  // uses: manipulatedamage DMG_TO_HP_FROM_ABILITY (GetDrainedBigRootHp, battle_util.c:2369-2377: Big Root and Absorbant
  // both multiply by 3/2), healthbarupdate/datahpupdate BS_ATTACKER. Nothing else follows.
  if (abilityId === 'ABILITY_VITALITY_STRIKE') {
    const fistDeclaredType = moveData?.type ? moveData.type.replace(/^TYPE_/, '') : 'NORMAL'
    const fistResolvedType = resolvedMoveType
      ? resolvedMoveType.replace(/^TYPE_/, '')
      : resolveEffectiveMoveType(attacker.mon.abilities, moveId, fistDeclaredType, moveData?.flags ?? {}).moveType
    if (
      attacker.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(battler) (battle_util.c:4060)
      attackerId !== targetId &&
      attacker.mon.hp < attacker.mon.maxHp &&
      canBattlerHeal(state, attackerId, attacker, unmodelled, deps.dataContext) &&
      isIronFistBoosted(attacker.mon.abilities, moveData?.flags ?? {}, moveData?.split ?? 'STATUS', fistDeclaredType, fistResolvedType)
    ) {
      healFromAbilityDrain(state, attackerId, Math.max(1, Math.floor(hpDealt / 10)), deps)
    }
  }

  // Wings of Pestilence (src/abilities.cc:11297-11313): ShouldApplyOnHitEffect(target), then TWO unconditional draws.
  // C `&&` order matters: the 10% curse roll is drawn FIRST and the STATUS2_CURSED test runs only after it (so the draw
  // happens even when the target is already cursed), and the 20% bleed roll is likewise drawn before CanBleed(target).
  // The curse is the C's own direct `gBattleMons[target].status2 |= STATUS2_CURSED` -- NOT AbilityStatusEffect, so
  // neither SetMoveEffect's Sheer Force gate (battle_script_commands.c:2361) nor its Substitute gate (:2388) applies;
  // BattleScript_MoveEffectCurse (data/battle_scripts_1.s:3378-3382) is statusanimation + message alone.
  if (abilityId === 'ABILITY_WINGS_OF_PESTILENCE') {
    if (target.mon.hp > 0 && targetTurnDamaged(state, targetId, hpDealt) && attackerId !== targetId) { // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      if (state.rng.random16() % 100 < 10 && !hasFlag(target.mon.status2, STATUS2_CURSED)) {
        target.mon.status2 = setFlag(target.mon.status2, STATUS2_CURSED)
        if (!result.statusApplied) result.statusApplied = { battlerId: targetId, status: 'CURSE' }
      }
      if (state.rng.random16() % 100 < 20 && canBleed(state, targetId, attackerId, statusDeps)) {
        queueOrApplyStatus(MOVE_EFFECT_BLEED)
      }
    }
  }

  // Woodland Curse onAttacker (src/abilities.cc:9835-9845). ON_EITHER_ABILITY (:54) assigns that lambda to BOTH hooks, so
  // on this path `battler` is the holder and `opponent` is the target. ShouldApplyOnHitEffect(opponent), IsMoveMakingContact, the target is not
  // already a Grass type (IS_BATTLER_OF_TYPE checks type1/type2/type3, include/battle.h:753-754), then the single write
  // `gBattleMons[opponent].type3 = TYPE_GRASS` -- type1 and type2 are left alone, unlike SET_BATTLER_TYPE.
  // BattleScript_StackAddedTheTypeRet (data/battle_scripts_1.s) is the message alone. Its onEntry (Forest's Curse) and
  // its onDefender half are separate hooks and are not touched here.
  if (abilityId === 'ABILITY_WOODLAND_CURSE') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !target.mon.types.includes('GRASS')
    ) {
      target.mon.types = [target.mon.types[0], target.mon.types[1], 'GRASS']
    }
  }

  // Wrestle Showman (src/abilities.cc:11716-11725): move == MOVE_FLYING_PRESS, ShouldApplyOnHitEffect(target),
  // IsBattlerAlive(target) (redundant with the hook above), !IsAbilityStatusProtected(target, CHECK_RESTRICTING), then
  // "not already taunted". BattleScript_WrestleShowman_Effect_FlyingPress (data/battle_scripts_1.s:12560-12565) re-runs
  // `jumpifabilitystatusimmunity BS_TARGET, MOVE_TAUNT` (the same CHECK_RESTRICTING gate) and then `settaunt`, i.e.
  // Cmd_settaunt (battle_script_commands.c:11678-11698): the Oblivious branch, then the tauntTimer == 0 branch, then
  // B_TAUNT_TURNS >= GEN_5's `turns = 4; if (GetBattlerTurnOrderNum(target) > GetBattlerTurnOrderNum(attacker))
  // turns--;` and `tauntTimer = tauntTimer2 = turns`. turn.ts supplies that ordering fact as `targetHasActedThisTurn`
  // (turn.ts:2572: target's slot index < the attacker's), so turns = 3 when the target has not moved yet, else 4. The
  // script has no ppreduce / accuracycheck of its own -- those belong to BattleScript_EffectTaunt, not here.
  if (abilityId === 'ABILITY_WRESTLE_SHOWMAN') {
    if (
      moveId === 'MOVE_FLYING_PRESS' &&
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      isAbilityStatusProtected(state, targetId, CHECK_RESTRICTING, attackerId, statusDeps) === null &&
      target.volatiles.tauntTimer === 0
    ) {
      if (targetHasActedThisTurn === undefined) {
        const msg = "Wrestle Showman's turn-order check (battle_script_commands.c:11684-11686) needs the target's turn-order slot, which this move-end call was not given"
        if (!unmodelled.includes(msg)) unmodelled.push(msg)
      } else {
        const attackerHasMB = attackerHasMoldBreakerActive(attacker, deps)
        if (!battlerHasSimAbility(state, target, 'ABILITY_OBLIVIOUS', true, attackerId, attackerHasMB, deps.dataContext)) {
          const turns = targetHasActedThisTurn ? 4 : 3
          target.volatiles.tauntTimer = turns
          target.volatiles.tauntTimer2 = turns
        }
      }
    }
  }

  // Yuki Onna onAttacker (src/abilities.cc:6425-6433): ShouldApplyOnHitEffect(target), CanInfatuate(battler, target)
  // -- the holder is the infatuating side, so the sim's canInfatuate(state, attackerId, targetId) argument order --
  // BEFORE the 30% roll, then AbilityStatusEffect(MOVE_EFFECT_ATTRACT). Its onEntry (UseIntimidateClone) is a separate
  // hook and is not touched here.
  if (abilityId === 'ABILITY_YUKI_ONNA') {
    if (
      target.mon.hp > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) && // ShouldApplyOnHitEffect(target) (battle_util.c:4060)
      attackerId !== targetId &&
      canInfatuate(state, attackerId, targetId, statusDeps) &&
      state.rng.random16() % 100 < 30
    ) {
      queueOrApplyStatus('ATTRACT')
    }
  }

  // 11. Flaming Jaws family (src/abilities.cc:6669-6676, 7766)
  if (abilityId === 'ABILITY_FLAMING_JAWS' || abilityId === 'ABILITY_FLAMING_MAW') {
    if (
      target.mon.hp > 0 &&
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      canBeBurned(state, targetId, attackerId, statusDeps) &&
      Boolean(moveData?.flags?.biteBased)
    ) {
      if (state.rng.random16() % 2 !== 0) {
        queueOrApplyStatus(MOVE_EFFECT_BURN)
      }
    }
  }

  // 12. Grip Pincer family (src/abilities.cc:4690-4705, 10250, 12025-12041, 12082)
  if (
    abilityId === 'ABILITY_GRIP_PINCER' ||
    abilityId === 'ABILITY_WORLD_SERPENT' ||
    abilityId === 'ABILITY_SERPENT_BIND' ||
    abilityId === 'ABILITY_TENTALOCK'
  ) {
    if (
      target.mon.hp > 0 &&
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      !hasFlag(target.mon.status2, STATUS2_WRAPPED)
    ) {
      if (state.rng.random16() % 2 !== 0) {
        // SetOnMoveEffectReactionFlags(battler, target, MOVE_EFFECT_WRAP) (src/abilities.cc:4697, 4720, 12032)
        setOnMoveEffectReactionFlags(
          state,
          attackerId,
          targetId,
          MOVE_EFFECT_WRAP,
          { dataContext: deps.dataContext, grounding: deps.grounding },
        )
        target.mon.status2 = setFlag(target.mon.status2, STATUS2_WRAPPED)
        const hasGrappler = ['ABILITY_GRAPPLER', 'ABILITY_TANGLED_TAILS', 'ABILITY_TENTALOCK'].some((ab) =>
          battlerHasSimAbility(state, attacker, ab, false, attackerId, false, deps.dataContext),
        )
        const hasGripClaw = deps.grounding.holdEffectOf(attackerId) === 'HOLD_EFFECT_GRIP_CLAW'
        target.volatiles.wrapTurns =
          hasGrappler || hasGripClaw ? 5 + (hasGrappler ? 1 : 0) + (hasGripClaw ? 2 : 0) : (state.rng.random16() % 2) + 4
        target.volatiles.wrapAbility = abilityId
        // gBattleStruct->wrappedMove[target] = move; wrappedBy[target] = battler
        // (src/abilities.cc:4702-4703, second copy :12037-12038) -- `battler` is the
        // holder (this sim's attacker), `target` the mon that gets wrapped.
        state.wrappedMove[targetId] = moveId
        state.wrappedBy[targetId] = attackerId
      }
    }
  }

  // Talon Trap, onAttacker half (src/abilities.cc:4713-4730 via ON_EITHER_ABILITY, :54). Holder =
  // attacker, opponent = target; see tryTalonTrapWrap.
  if (abilityId === 'ABILITY_TALON_TRAP') {
    tryTalonTrapWrap(state, deps, attackerId, targetId, attackerId, targetId, moveData, targetDamage, hpDealt, attackerHoldEffect)
  }

  // 13. Growing Tooth (src/abilities.cc:3848-3856)
  if (abilityId === 'ABILITY_GROWING_TOOTH') {
    if (
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      attacker.mon.hp > 0 &&
      Boolean(moveData?.flags?.biteBased) &&
      canRaiseStat(state, attackerId, STAT_ATK, deps.dataContext)
    ) {
      const atkRes = changeStatBuffs(
        state,
        attackerId,
        attackerId,
        attackerId,
        1,
        STAT_ATK,
        MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_ALLOW_PTR,
        false,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (atkRes.delta !== 0) {
        result.statChanges.push({ battlerId: attackerId, stat: STAT_ATK, change: atkRes.delta })
      }
    }
  }

  // 14. High Tide (src/abilities.cc:6473-6478)
  if (abilityId === 'ABILITY_HIGH_TIDE') {
    if (
      target.mon.hp > 0 &&
      targetDamage > 0 &&
      attackerId !== targetId &&
      moveTypeMatches(moveData, 'WATER')
    ) {
      unmodelled.push("High Tide's followup move (UseAttackerFollowUpMove MOVE_SURF, abilities.cc:6477; ABILITY_HIGH_TIDE) is not modelled")
    }
  }

  // 15. Illuminate (src/abilities.cc:913-942)
  if (abilityId === 'ABILITY_ILLUMINATE') {
    if (
      target.mon.hp > 0 &&
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      target.mon.types.includes('GHOST')
    ) {
      let type1 = target.mon.types[0] ?? 'MYSTERY'
      let type2 = target.mon.types[1] ?? type1
      let type3 = target.mon.types[2] ?? 'MYSTERY'

      if (type1 === 'GHOST') {
        if (type1 === type2) {
          if (type3 === 'GHOST') {
            type1 = 'MYSTERY'
            type2 = 'MYSTERY'
            type3 = 'MYSTERY'
          } else {
            type1 = type3
            type2 = type3
            type3 = 'MYSTERY'
          }
        } else {
          type1 = type2
        }
      } else if (type2 === 'GHOST') {
        type2 = type1
      }

      if (type3 === 'GHOST') {
        type3 = 'MYSTERY'
      }

      target.mon.types = [type1, type2, type3]
    }
  }

  // 16. Loud Bang (src/abilities.cc:3899-3906)
  if (abilityId === 'ABILITY_LOUD_BANG') {
    if (
      target.mon.hp > 0 &&
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      canBeConfused(state, targetId, attackerId, statusDeps) &&
      isSoundMove(state, attackerId, moveId, statusDeps, unmodelled)
    ) {
      if (state.rng.random16() % 2 !== 0) {
        queueOrApplyStatus(MOVE_EFFECT_CONFUSION)
      }
    }
  }

  // 17. Purple Haze (src/abilities.cc:10281-10285)
  if (abilityId === 'ABILITY_PURPLE_HAZE') {
    if (
      target.mon.hp > 0 &&
      targetDamage > 0 &&
      attackerId !== targetId
    ) {
      unmodelled.push("Purple Haze's followup move (UseAttackerFollowUpMove MOVE_POISON_GAS, abilities.cc:10284; ABILITY_PURPLE_HAZE) is not modelled")
    }
  }

  // 18. Stench (src/abilities.cc:485-491)
  if (abilityId === 'ABILITY_STENCH') {
    if (
      target.mon.hp > 0 &&
      targetDamage > 0 &&
      targetTurnDamaged(state, targetId, hpDealt) &&
      isKingsRockAffected(moveData, deps)
    ) {
      if (state.rng.random16() % 100 < 10) {
        // AbilityStatusEffectDirect (abilities.cc:270-275) sets HITMARKER_IGNORE_SAFEGUARD, so SetMoveEffect's
        // Shield Dust / Covert Cloak check (battle_script_commands.c:2350) is skipped.
        if (!testSheerForceFlag(state, attackerId, moveId, statusDeps)) {
          if (!doesSubstituteBlockMove(state, attackerId, targetId, moveId, statusDeps, unmodelled)) {
            if (!isAbilityStatusProtected(state, targetId, CHECK_FLINCH, attackerId, statusDeps)) {
              target.mon.status2 = setFlag(target.mon.status2, STATUS2_FLINCHED)
            }
          }
        }
      }
    }
  }

  // 19. Volcano Rage (src/abilities.cc:4841-4846)
  if (abilityId === 'ABILITY_VOLCANO_RAGE') {
    if (
      target.mon.hp > 0 &&
      targetDamage > 0 &&
      attackerId !== targetId &&
      moveTypeMatches(moveData, 'FIRE')
    ) {
      unmodelled.push("Volcano Rage's followup move (UseAttackerFollowUpMove MOVE_ERUPTION, abilities.cc:4845; ABILITY_VOLCANO_RAGE) is not modelled")
    }
  }

  // 20. Pickpocket (src/battle_script_commands.c:4290-4305, 4828-4853)
  if (abilityId === 'ABILITY_PICKPOCKET') {
    if (
      targetDamage > 0 &&
      attacker.mon.itemId === null &&
      isMoveMakingContact(moveData, attacker, attackerHoldEffect) &&
      target.mon.itemId !== null &&
      canBattlerGetOrLoseItem(target, target.mon.itemId, deps) &&
      canBattlerGetOrLoseItem(attacker, target.mon.itemId, deps)
    ) {
      const attackerHasMoldBreaker = attackerHasMoldBreakerActive(attacker, deps)
      const hasStickyHold =
        battlerHasSimAbility(state, target, 'ABILITY_STICKY_HOLD', true, attackerId, attackerHasMoldBreaker, deps.dataContext) ||
        battlerHasSimAbility(state, target, 'ABILITY_SUPERSWEET_SYRUP', true, attackerId, attackerHasMoldBreaker, deps.dataContext)
      if (
        !hasStickyHold &&
        !testSheerForceFlag(state, attackerId, moveId, statusDeps) &&
        !doesSubstituteBlockMove(state, attackerId, targetId, moveId, statusDeps, unmodelled)
      ) {
        unmodelled.push("Pickpocket's item theft (StealTargetItem, battle_script_commands.c:4848; ABILITY_PICKPOCKET) is not modelled")
      }
    }
  }

  // 21. Power Outage (src/abilities.cc:12352-12371). Electric move with the
  // ability state still clear: SetAbilityState(TRUE) runs BEFORE the type
  // check (:12355-12357), then only if the ATTACKER is itself Electric type
  // does BattleScript_BurnUpRemoveType (data/battle_scripts_1.s:873-877,
  // `losetype BS_ATTACKER, TYPE_CURRENT_MOVE`) drop the move's type from it.
  // The flag is one-shot: the ability's onOffensiveMultiplier (:12365-12368) is
  // the damage-path half and reads the same store.
  if (abilityId === 'ABILITY_POWER_OUTAGE') {
    const slot = findAbilitySlot(attacker.mon.abilities, 'ABILITY_POWER_OUTAGE')
    if (slot !== -1 && moveTypeName() === 'ELECTRIC' && !attacker.volatiles.abilityState[slot]) {
      attacker.volatiles.abilityState[slot] = 1
      if (attacker.mon.types.includes('ELECTRIC')) {
        loseCurrentMoveType(attacker, moveTypeName())
      }
    }
  }

  return result
}

/**
 * Port of AbilityBattleEffects(ABILITYEFFECT_MOVE_END, gBattlerTarget), src/battle_util.c:4485-4489.
 * Iterates target's ability slots in reverse order (slot 3 -> 2 -> 1 -> 0).
 */
export function dispatchMoveEndDefenderAbilities(ctx: MoveEndAbilitiesContext): MoveEndAbilitiesResult {
  const { state, attackerId, targetId, moveId, moveData, targetDamage, deps, unmodelled, fainted } = ctx
  const chosenMoveId = ctx.chosenMoveId ?? moveId
  const hpDealt = ctx.hpDealt ?? targetDamage
  const isCriticalHit = ctx.isCriticalHit ?? false
  const target = state.battlers[targetId]
  const result: MoveEndAbilitiesResult = {
    attackerDamage: 0,
    statChanges: [],
    statusApplied: null,
  }
  if (!target) return result

  const statusDeps: StatusDeps = { dataContext: deps.dataContext, grounding: deps.grounding }
  const attackerHoldEffect = deps.grounding.holdEffectOf(attackerId)
  const slots = getBattlerAbilitySlotsReverse(target.mon.abilities)
  // Queues AbilityStatusEffect / AbilityStatusEffectSafe effects. Each only writes the single global
  // gBattleScripting.moveEffect (plus gStackBattler1/2 for Safe) and BattleScriptCalls a script
  // (abilities.cc:263-284); ABILITYEFFECT_MOVE_END's loop finishes first (battle_util.c:4485-4489) and
  // the scripts run after it (battle_scripts_1.s:10588-10598), so only the last writer's effect -- the
  // lowest-index firing slot, since HandleDefenderAbility runs high-to-low (:9050-9084) -- lands. A
  // stat-change effect writes that same slot, so it shares this queue and competes with statuses. The
  // thunk defers the actual application; status closures return the StatusAppliedOutcome to report and
  // stat-change closures push into the statChanges array handed to them.
  const pendingMoveEffect: { apply: ((statChanges: StatChangeOutcome[]) => StatusAppliedOutcome | null) | null } = { apply: null }

  for (const { abilityId, slotIndex } of slots) {
    if (isSimAbilitySuppressed(state, target, abilityId, false, attackerId, false, deps.dataContext)) {
      continue
    }
    if (PORTED_DEFENDER_ABILITIES.has(abilityId)) {
      const abRes = handleDefenderMoveEndAbility(
        state,
        abilityId,
        slotIndex,
        targetId,
        attackerId,
        moveData,
        moveId,
        chosenMoveId,
        targetDamage,
        hpDealt,
        isCriticalHit,
        attackerHoldEffect,
        deps,
        statusDeps,
        unmodelled,
        fainted,
        ctx.storedBattleMoveDamage,
        pendingMoveEffect,
      )
      if (abRes.attackerDamage > 0) {
        result.attackerDamage += abRes.attackerDamage
      }
      if (abRes.statChanges.length > 0) {
        result.statChanges.push(...abRes.statChanges)
      }
      if (abRes.statusApplied && !result.statusApplied) {
        result.statusApplied = abRes.statusApplied
      }
    } else if (ON_DEFENDER_ABILITIES.has(abilityId)) {
      const msg = `move-end defender ability ${abilityId} is not modelled yet`
      if (!unmodelled.includes(msg)) {
        unmodelled.push(msg)
      }
    }
  }

  // The scripts run after the loop, so apply the last writer's queued effect now. applyPrimaryStatusEffect
  // already re-checks the target (fainted, immunity, Sheer Force), matching SetMoveEffect's own gates;
  // a queued stat change receives this dispatcher's own statChanges array so its push is not lost.
  if (pendingMoveEffect.apply) {
    const outcome = pendingMoveEffect.apply(result.statChanges)
    if (outcome) result.statusApplied = outcome
  }

  return result
}

/**
 * Port of AbilityBattleEffects(ABILITYEFFECT_MOVE_END_ATTACKER, gBattlerAttacker), src/battle_util.c:4491-4495.
 * Iterates attacker's ability slots in reverse order (slot 3 -> 2 -> 1 -> 0).
 */
export function dispatchMoveEndAttackerAbilities(ctx: MoveEndAbilitiesContext): MoveEndAbilitiesResult {
  const { state, attackerId, targetId, moveId, moveData, targetDamage, deps, unmodelled } = ctx
  const hpDealt = ctx.hpDealt ?? targetDamage
  const attacker = state.battlers[attackerId]
  const result: MoveEndAbilitiesResult = {
    attackerDamage: 0,
    statChanges: [],
    statusApplied: null,
  }
  if (!attacker) return result

  const statusDeps: StatusDeps = { dataContext: deps.dataContext, grounding: deps.grounding }
  const attackerHoldEffect = deps.grounding.holdEffectOf(attackerId)
  const slots = getBattlerAbilitySlotsReverse(attacker.mon.abilities)
  const pendingMoveEffect: { apply: ((out: MoveEndEffectOutput) => void) | null } = { apply: null }

  for (const { abilityId } of slots) {
    if (ctx.onlyFollowupAbilities && !ATTACKER_FOLLOWUP_ABILITIES.has(abilityId)) {
      continue
    }
    if (isSimAbilitySuppressed(state, attacker, abilityId, false, attackerId, false, deps.dataContext)) {
      continue
    }
    if (PORTED_ATTACKER_ABILITIES.has(abilityId)) {
      const abRes = handleAttackerMoveEndAbility(
        state,
        abilityId,
        attackerId,
        targetId,
        moveData,
        moveId,
        targetDamage,
        hpDealt,
        attackerHoldEffect,
        deps,
        statusDeps,
        unmodelled,
        ctx.isCriticalHit ?? false,
        ctx.targetHasActedThisTurn,
        ctx.noEffect,
        ctx.fainted,
        ctx.resolvedMoveType,
        ctx.storedBattleMoveDamage,
        pendingMoveEffect,
      )
      if (abRes.attackerDamage > 0) {
        result.attackerDamage += abRes.attackerDamage
      }
      if (abRes.statChanges.length > 0) {
        result.statChanges.push(...abRes.statChanges)
      }
      if (abRes.statusApplied && !result.statusApplied) {
        result.statusApplied = abRes.statusApplied
      }
    } else if (ON_ATTACKER_ABILITIES.has(abilityId)) {
      const msg = `move-end attacker ability ${abilityId} is not modelled yet`
      if (!unmodelled.includes(msg)) {
        unmodelled.push(msg)
      }
    }
  }

  // The script runs after the loop; hand it the dispatcher's own result so a queued stat change's
  // push is not lost (the per-hook result was already copied into it).
  if (pendingMoveEffect.apply) {
    pendingMoveEffect.apply(result)
  }

  return result
}

// ---------------------------------------------------------------------------
// onBattlerFaints dispatch (VARIOUS_ON_FAINTED_BY_ATTACKER / VARIOUS_ON_FAINTED_BY_OTHER)
// ---------------------------------------------------------------------------

type FaintApplyOn = 'ATTACKER' | 'ANY' | 'OTHER' | 'ALLY' | 'FOE'

// Each ability's onBattlerFaintsFor. Quoted grep:
//   grep -oP '"ABILITY_[A-Z0-9_]+":\{"applyOn":\{[^}]*"onBattlerFaintsFor":"[^"]*"' data/v2.65beta/abilityHooks.json
// Alias values resolved against their targets in src/abilities.cc: BANDIT -> Impl<SCAVENGER> (:4454, ATTACKER),
// GHOST_FRENZY and SOUL_DEVOURER -> Impl<SOUL_EATER> (:4270, ATTACKER), QIGONG -> Impl<RAMPAGE> (:3716, ATTACKER),
// CRYOSTASIS and HEMOTOXIN -> Impl<POISON_PUPPETEER> (:7728, OTHER).
export const ON_BATTLER_FAINTS_FOR: Record<string, FaintApplyOn> = {
  ABILITY_ADRENALINE_RUSH: 'ATTACKER',
  ABILITY_APEX_PREDATOR: 'ATTACKER',
  ABILITY_AS_ONE_ICE_RIDER: 'ATTACKER',
  ABILITY_AS_ONE_SHADOW_RIDER: 'ATTACKER',
  ABILITY_BANDIT: 'ATTACKER',
  ABILITY_BATTLE_BOND: 'ATTACKER',
  ABILITY_BEAST_BOOST: 'ATTACKER',
  ABILITY_BERSERKER_RAGE: 'ATTACKER',
  ABILITY_BLOODLUST: 'ANY',
  ABILITY_BLOOD_BATH: 'OTHER',
  ABILITY_BREEZY_NEIGH: 'ATTACKER',
  ABILITY_CHILLING_NEIGH: 'ATTACKER',
  ABILITY_CHOKEHOLD: 'OTHER',
  ABILITY_COMMANDER: 'ALLY',
  ABILITY_CROWNED_KING: 'ATTACKER',
  ABILITY_CRYOSTASIS: 'OTHER',
  ABILITY_DRAGONS_RITUAL: 'ATTACKER',
  ABILITY_DRAKE_OF_RAGE: 'ATTACKER',
  ABILITY_EDGELORD: 'ATTACKER',
  ABILITY_ENERGIZED: 'ATTACKER',
  ABILITY_ENTRANCE: 'OTHER',
  ABILITY_FORSAKEN_HEART: 'ANY',
  ABILITY_FROSTBIND: 'OTHER',
  ABILITY_GHOST_FRENZY: 'ATTACKER',
  ABILITY_GOING_BERSERK: 'ATTACKER',
  ABILITY_GRIM_NEIGH: 'ATTACKER',
  ABILITY_HAUNTING_FRENZY: 'ATTACKER',
  ABILITY_HEMOTOXIN: 'OTHER',
  ABILITY_HUBRIS: 'ATTACKER',
  ABILITY_HUNGRY_MAWS: 'ATTACKER',
  ABILITY_HUNTERS_HORN: 'ATTACKER',
  ABILITY_HYDRA: 'ATTACKER',
  ABILITY_JAWS_OF_CARNAGE: 'ATTACKER',
  ABILITY_LOOTER: 'ATTACKER',
  ABILITY_MAGMA_EATER: 'ATTACKER',
  ABILITY_MASTER_HAND: 'ATTACKER',
  ABILITY_MOXIE: 'ATTACKER',
  ABILITY_NEUROTOXIN: 'OTHER',
  ABILITY_POISON_PUPPETEER: 'OTHER',
  ABILITY_POWER_OF_ALCHEMY: 'OTHER',
  ABILITY_PREDATOR: 'ATTACKER',
  ABILITY_PRETENTIOUS: 'ATTACKER',
  ABILITY_QIGONG: 'ATTACKER',
  ABILITY_RAGING_GODDESS: 'ATTACKER',
  ABILITY_RAMPAGE: 'ATTACKER',
  ABILITY_RECEIVER: 'ALLY',
  ABILITY_SCAVENGER: 'ATTACKER',
  ABILITY_SET_ABLAZE: 'OTHER',
  ABILITY_SIDEWINDER: 'ATTACKER',
  ABILITY_SOUL_DEVOURER: 'ATTACKER',
  ABILITY_SOUL_EATER: 'ATTACKER',
  ABILITY_SOUL_HEART: 'ANY',
  ABILITY_STRIKEOUT: 'FOE',
  ABILITY_SUPER_STRAIN: 'ATTACKER',
  ABILITY_WAY_OF_SWIFTNESS: 'ATTACKER',
}

/**
 * Port of IsTargettedApplyOnFlagAppropriate (src/abilities.cc:175-188) / IsApplyOnFlagAppropriate (:190-198) for the
 * onBattlerFaintsFor flags, with contextBattler = the fainted battler and target = the fainted battler.
 * `attackerId` is gBattlerAttacker for VARIOUS_ON_FAINTED_BY_ATTACKER and null (MAX_BATTLERS_COUNT) for _BY_OTHER,
 * so APPLY_ON_ATTACKER can never match there (battle_script_commands.c:7140, :7167).
 */
function faintHookApplies(flag: FaintApplyOn, holderId: number, faintedId: number, attackerId: number | null): boolean {
  switch (flag) {
    case 'ATTACKER':
      return holderId === attackerId
    case 'ANY':
      return true // APPLY_ON_ALLY | APPLY_ON_FOE_OR_SELF: every side matches (the holder is alive, the fainted battler is not)
    case 'OTHER':
      return holderId !== faintedId // APPLY_ON_ANY | APPLY_IGNORE_SELF
    case 'ALLY':
      return (holderId & 1) === (faintedId & 1) // APPLY_ON_ALLY
    case 'FOE':
      return (holderId & 1) !== (faintedId & 1) // APPLY_ON_FOE
  }
}

/** GetHighestStatId(battler, FALSE), src/battle_util.c:8724-8746: raw in-battle stats in struct order (pokemon.h:167-171). */
function getHighestStatId(mon: BattlerState['mon']): number {
  const order: [number, keyof BattlerState['mon']['rawStats']][] = [
    [STAT_ATK, 'atk'],
    [STAT_DEF, 'def'],
    [STAT_SPEED, 'spe'],
    [STAT_SPATK, 'spatk'],
    [STAT_SPDEF, 'spdef'],
  ]
  let highestId = STAT_ATK
  let highestStat = 0
  for (const [id, key] of order) {
    const value = mon.rawStats[key]
    if (value > highestStat) {
      highestStat = value
      highestId = id
    }
  }
  return highestId
}

const HIGHEST = 'HIGHEST'

// onBattlerFaints hooks whose whole body is a +1 ChangeStatBuffs(battler, 1, stat,
// MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_DONT_SET_BUFFERS, NULL) followed by BattleScript_RaiseStatOnFaintingTarget
// (data/battle_scripts_1.s:10331-10337, text only). `moxieClone` hooks route through MoxieClone (src/abilities.cc:315-320),
// which first requires HasAttackerFaintedTarget(); Soul Heart / Forsaken Heart call ChangeStatBuffs directly.
// Sources (src/abilities.cc): MOXIE :2199 ATK; CHILLING_NEIGH :3609 = Moxie; GRIM_NEIGH :3615 SPATK; HUBRIS :6751 = Grim Neigh;
// HYDRA :11290 = Hubris; ADRENALINE_RUSH :5846 SPEED; HAUNTING_FRENZY :7531 and BREEZY_NEIGH :10390 = Adrenaline Rush;
// BEAST_BOOST :3130 GetHighestStatId(battler, FALSE); AS_ONE_ICE_RIDER :3622 = Chilling Neigh; AS_ONE_SHADOW_RIDER :3637 = Grim Neigh;
// CROWNED_KING :6723-6725 = Shadow Rider | Ice Rider (SPATK then ATK); SOUL_HEART :3043 SPATK; FORSAKEN_HEART :9418 ATK.
export const KO_STAT_RAISES: Record<string, { stats: readonly (number | typeof HIGHEST)[]; moxieClone: boolean }> = {
  ABILITY_MOXIE: { stats: [STAT_ATK], moxieClone: true },
  ABILITY_CHILLING_NEIGH: { stats: [STAT_ATK], moxieClone: true },
  ABILITY_GRIM_NEIGH: { stats: [STAT_SPATK], moxieClone: true },
  ABILITY_HUBRIS: { stats: [STAT_SPATK], moxieClone: true },
  ABILITY_HYDRA: { stats: [STAT_SPATK], moxieClone: true },
  ABILITY_ADRENALINE_RUSH: { stats: [STAT_SPEED], moxieClone: true },
  ABILITY_HAUNTING_FRENZY: { stats: [STAT_SPEED], moxieClone: true },
  ABILITY_BREEZY_NEIGH: { stats: [STAT_SPEED], moxieClone: true },
  ABILITY_BEAST_BOOST: { stats: [HIGHEST], moxieClone: true },
  ABILITY_AS_ONE_ICE_RIDER: { stats: [STAT_ATK], moxieClone: true },
  ABILITY_AS_ONE_SHADOW_RIDER: { stats: [STAT_SPATK], moxieClone: true },
  ABILITY_CROWNED_KING: { stats: [STAT_SPATK, STAT_ATK], moxieClone: true },
  ABILITY_SOUL_HEART: { stats: [STAT_SPATK], moxieClone: false },
  ABILITY_FORSAKEN_HEART: { stats: [STAT_ATK], moxieClone: false },
}

// Soul Eater and its aliases (src/abilities.cc: SOUL_EATER :4263, PREDATOR :4619, LOOTER :4625, SCAVENGER :4452,
// BANDIT :12300 via Scavenger, GHOST_FRENZY :12293, SOUL_DEVOURER :9382, HUNTERS_HORN :6065, MAGMA_EATER :6096,
// APEX_PREDATOR :8670). BattleScript_HandleSoulEaterEffect heals 25% max HP (battle_scripts_1.s:11454,
// tryhealpercenthealth BS_STACK_1 25, battle_script_commands.c:7899-7901 floor 1).
export const KO_SOUL_EATER_ABILITIES = new Set([
  'ABILITY_SOUL_EATER',
  'ABILITY_PREDATOR',
  'ABILITY_LOOTER',
  'ABILITY_SCAVENGER',
  'ABILITY_BANDIT',
  'ABILITY_GHOST_FRENZY',
  'ABILITY_SOUL_DEVOURER',
  'ABILITY_HUNTERS_HORN',
  'ABILITY_MAGMA_EATER',
  'ABILITY_APEX_PREDATOR',
])

// Jaws of Carnage and its alias Hungry Maws (src/abilities.cc: JAWS_OF_CARNAGE :5556, HUNGRY_MAWS :10418).
// Heals 50% max HP if move has FLAG_STRONG_JAW_BOOST (biteBased), else 25% (BattleScript_HandleJawsOfCarnageEffect :11464).
export const KO_JAWS_OF_CARNAGE_ABILITIES = new Set([
  'ABILITY_JAWS_OF_CARNAGE',
  'ABILITY_HUNGRY_MAWS',
])

// Pretentious and its alias Way of Swiftness (src/abilities.cc: PRETENTIOUS :8116, WAY_OF_SWIFTNESS :8482).
// Increments volatiles.critBoost if < 3 (BattleScript_AbilityBoostsCrit :8121).
export const KO_CRIT_BOOST_ABILITIES = new Set([
  'ABILITY_PRETENTIOUS',
  'ABILITY_WAY_OF_SWIFTNESS',
])

export interface FaintDispatchContext {
  state: BattleState
  faintedId: number
  attackerId: number
  targetId: number
  /** VARIOUS_ON_FAINTED_BY_ATTACKER (the target fainted to the attacker's move) vs VARIOUS_ON_FAINTED_BY_OTHER. */
  byAttacker: boolean
  moveId: string
  moveData: SimMoveData | undefined
  targetDamage: number
  deps: TurnLoopDeps
  unmodelled: string[]
}

/**
 * HasAttackerFaintedTarget, src/battle_script_commands.c:6394-6402. gLastHitBy / GetTurnBattler / the chosen-move
 * comparison are always satisfied for the move the sim is resolving (the attacker is acting and chose this move), so
 * they reduce to: a damaging move that did something, attacker != target.
 */
function hasAttackerFaintedTarget(ctx: FaintDispatchContext): boolean {
  return (ctx.moveData?.power ?? 0) !== 0 && ctx.targetDamage > 0 && ctx.attackerId !== ctx.targetId
}

/**
 * Port of VARIOUS_ON_FAINTED_BY_ATTACKER / VARIOUS_ON_FAINTED_BY_OTHER, src/battle_script_commands.c:7132-7148 and
 * :7159-7175, run from BattleScript_FaintTarget (data/battle_scripts_1.s:6897-6915, onfaintedbyattacker) and
 * BattleScript_FaintAttacker (:6892, onfaintedbyother), i.e. after seteffectwithchance / tryfaintmon and before moveend
 * for the target.
 *
 * REQUIRE_NOT(NoAliveMonsForEitherParty()), then every ALIVE battler i in index order, its ability slots in reverse
 * (ON_ABILITY, include/battle_util.h:269, checkMoldBreaker FALSE), for abilities with an onBattlerFaints hook whose
 * onBattlerFaintsFor matches (faintHookApplies). Returns the stat changes made.
 */
export function dispatchOnBattlerFaints(ctx: FaintDispatchContext): StatChangeOutcome[] {
  const { state, faintedId, attackerId, targetId, byAttacker, moveId, deps, unmodelled } = ctx
  const statChanges: StatChangeOutcome[] = []
  if (state.battleOutcome) return statChanges

  // VARIOUS_TRY_ACTIVATE_FELL_STINGER (battle_script_commands.c:7176-7189), `tryactivatefellstinger BS_ATTACKER` ahead of
  // onfaintedbyattacker in BattleScript_FaintTarget (data/battle_scripts_1.s:6911-6912): a Fell Stinger KO raises the user's Attack by
  // THREE stages (B_FELL_STINGER_STAT_RAISE >= GEN_7) unless it is already maxed. The NoAliveMonsForEitherParty break is the
  // battleOutcome return above. The same case runs MISC_EFFECT_TRANSMUTE's BattleScript_TryRecycle (:7185-7187, s:6356-6360), i.e.
  // Cmd_tryrecycleitem (:12296-12311): REQUIRE(IsBattlerAlive) and HasAttackerFaintedTarget gate it just as they gate Fell Stinger.
  // (Transmute's type change is not in this tree's scripts or commands: grep finds MISC_EFFECT_TRANSMUTE only at :7185.)
  if (
    byAttacker &&
    ctx.moveData?.effect === 'EFFECT_MISC_HIT' &&
    ctx.moveData.argument?.kind === 'misc' &&
    ctx.moveData.argument.misc === 'MISC_EFFECT_TRANSMUTE' &&
    hasAttackerFaintedTarget(ctx) &&
    isBattlerAlive(state, attackerId)
  ) {
    const recycler = state.battlers[attackerId]
    const used = recycler?.usedHeldItem
    if (recycler && used && used !== 'ITEM_NONE' && !recycler.mon.itemId) {
      recycler.mon.itemId = used
      recycler.usedHeldItem = null
      const slotU = findAbilitySlot(recycler.mon.abilities, 'ABILITY_UNBURDEN')
      if (slotU !== -1) recycler.volatiles.abilityState[slotU] = 0
      const slotS = findAbilitySlot(recycler.mon.abilities, 'ABILITY_SUGAR_RUSH')
      if (slotS !== -1) recycler.volatiles.abilityState[slotS] = 0
    }
  }
  if (byAttacker && ctx.moveData?.effect === 'EFFECT_FELL_STINGER' && hasAttackerFaintedTarget(ctx)) {
    const stinger = state.battlers[attackerId]
    if (stinger && isBattlerAlive(state, attackerId) && (stinger.mon.statStages[STAT_ATK] ?? DEFAULT_STAT_STAGE) < MAX_STAT_STAGE) {
      const res = changeStatBuffsImplicit(
        state,
        attackerId,
        targetId,
        3,
        STAT_ATK,
        MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_ALLOW_PTR,
        true,
        { dataContext: deps.dataContext, grounding: deps.grounding },
        unmodelled,
        moveId,
      )
      if (res.delta !== 0) statChanges.push({ battlerId: attackerId, stat: STAT_ATK, change: res.delta })
    }
  }

  for (let i = 0; i < state.battlersCount; i++) {
    const holder = state.battlers[i]
    if (!holder || !isBattlerAlive(state, i)) continue

    for (const { abilityId } of getBattlerAbilitySlotsReverse(holder.mon.abilities)) {
      const flag = ON_BATTLER_FAINTS_FOR[abilityId]
      if (!flag || !faintHookApplies(flag, i, faintedId, byAttacker ? attackerId : null)) continue
      if (isSimAbilitySuppressed(state, holder, abilityId, false, attackerId, false, deps.dataContext)) continue

      if (abilityId === 'ABILITY_STRIKEOUT') {
        // Impl<ABILITY_STRIKEOUT>.onBattlerFaints (src/abilities.cc:11157): StrikeoutClearFlags(battler, ability, fainted)
        strikeoutClearFlags(holder, abilityId, faintedId)
        continue
      }

      // Impl<ABILITY_POISON_PUPPETEER>.onBattlerFaints (src/abilities.cc:7722-7726, shared with
      // CHOKEHOLD / ENTRANCE / NEUROTOXIN / BLOOD_BATH / CRYOSTASIS / FROSTBIND / HEMOTOXIN / SET_ABLAZE):
      //   int state = GetAbilityState(battler, ability);
      //   if (state & (1 << fainted)) SetAbilityState(battler, ability, state ^ (1 << fainted));
      // i.e. clear only the fainted battler's armed bit, leaving the other targets' bits alone.
      if ((SET_STATE_ON_EFFECT_ABILITIES as readonly string[]).includes(abilityId)) {
        const slot = findAbilitySlot(holder.mon.abilities, abilityId)
        if (slot !== -1) {
          const armed = holder.volatiles.abilityState[slot] ?? 0
          if (armed & (1 << faintedId)) holder.volatiles.abilityState[slot] = armed ^ (1 << faintedId)
        }
        continue
      }

      const raise = KO_STAT_RAISES[abilityId]
      if (raise) {
        if (raise.moxieClone && !hasAttackerFaintedTarget(ctx)) continue

        for (const stat of raise.stats) {
          const statId = stat === HIGHEST ? getHighestStatId(holder.mon) : stat
          const res = changeStatBuffs(
            state,
            i,
            attackerId,
            targetId,
            1,
            statId,
            MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_DONT_SET_BUFFERS,
            false,
            { dataContext: deps.dataContext, grounding: deps.grounding },
            unmodelled,
            moveId,
          )
          if (res.delta !== 0) statChanges.push({ battlerId: i, stat: statId, change: res.delta })
        }
        continue
      }

      if (KO_SOUL_EATER_ABILITIES.has(abilityId)) {
        if (holder.mon.hp < holder.mon.maxHp && canBattlerHeal(state, i, holder, unmodelled, deps.dataContext)) {
          const heal = Math.max(1, Math.trunc((holder.mon.maxHp * 25) / 100))
          holder.mon.hp = Math.min(holder.mon.maxHp, holder.mon.hp + heal)
          syncPartyHp(state, i)
        }
        continue
      }

      if (KO_JAWS_OF_CARNAGE_ABILITIES.has(abilityId)) {
        if (holder.mon.hp < holder.mon.maxHp && canBattlerHeal(state, i, holder, unmodelled, deps.dataContext)) {
          const isBite = Boolean(ctx.moveData?.flags.biteBased)
          const percent = isBite ? 50 : 25
          const heal = Math.max(1, Math.trunc((holder.mon.maxHp * percent) / 100))
          holder.mon.hp = Math.min(holder.mon.maxHp, holder.mon.hp + heal)
          syncPartyHp(state, i)
        }
        continue
      }

      if (KO_CRIT_BOOST_ABILITIES.has(abilityId)) {
        if (holder.volatiles.critBoost < 3) {
          holder.volatiles.critBoost++
        }
        continue
      }

      const msg = `on-faint ability ${abilityId} is not modelled yet`
      if (!unmodelled.includes(msg)) unmodelled.push(msg)
    }
  }
  return statChanges
}

// ---------------------------------------------------------------------------
// MOVE_EFFECT_KNOCK_OFF (MOVEEND_MOVE_EFFECTS2_ON_EACH)
// ---------------------------------------------------------------------------

/** CanBattlerGetOrLoseItem, src/battle_util.c:8250-8273. GET_BASE_SPECIES_ID is approximated by the species id prefix
 * (the same approximation ai/aiCheckBadMove.ts uses); HOLD_EFFECT_Z_CRYSTAL is behind an #ifdef that is not defined. */
function canBattlerGetOrLoseItem(battler: BattlerState, itemId: string, deps: TurnLoopDeps): boolean {
  if (itemId === 'ITEM_ENIGMA_BERRY') return false
  const holdEffect = deps.dataContext.item(itemId)?.resolvedHoldEffect ?? null
  if (holdEffect === 'HOLD_EFFECT_PRIMAL_ORB' || holdEffect === 'HOLD_EFFECT_MEGA_STONE') return false
  const species = battler.mon.speciesId
  if (species.startsWith('SPECIES_GENESECT') && holdEffect === 'HOLD_EFFECT_DRIVE') return false
  if (species.startsWith('SPECIES_SILVALLY') && holdEffect === 'HOLD_EFFECT_MEMORY') return false
  if (species.startsWith('SPECIES_ARCEUS') && holdEffect === 'HOLD_EFFECT_PLATE') return false
  return true
}

/**
 * Port of TryKnockOffBattleScript, src/battle_script_commands.c:4268-4288, reached from MOVEEND_MOVE_EFFECTS2_ON_EACH
 * (:4573-4594) when seteffectwithchance stored MOVE_EFFECT_KNOCK_OFF in moveEffect2.
 * `targetDamaged` is TARGET_TURN_DAMAGED (battle.h:750): HP actually removed from the target, which a Substitute that
 * absorbed the hit leaves at zero (Cmd_datahpupdate :1877-1892 never reaches the physicalDmg/specialDmg writes).
 */
function applyKnockOff(
  state: BattleState,
  attackerId: number,
  targetId: number,
  targetDamaged: boolean,
  deps: TurnLoopDeps,
  unmodelled: string[],
): void {
  const target = state.battlers[targetId]
  const attacker = state.battlers[attackerId]
  if (!target || !attacker || !target.mon.itemId) return
  const itemId = target.mon.itemId
  if (!canBattlerGetOrLoseItem(target, itemId, deps)) return
  // ShouldApplyOnHitEffect(battlerDef): DidMoveHit() && IsBattlerAlive(battlerDef)
  if (!targetDamaged || !isBattlerAlive(state, targetId)) return
  // NoAliveMonsForEitherParty()
  if (state.battleOutcome) return

  // IsStickyHold, battle_util.c:9329-9333: BattlerHasAbility(battler, X, TRUE) -- Mold Breaker can bypass it.
  const attackerHasMoldBreaker = attackerHasMoldBreakerActive(attacker, deps)
  if (
    battlerHasSimAbility(state, target, 'ABILITY_STICKY_HOLD', true, attackerId, attackerHasMoldBreaker, deps.dataContext) ||
    battlerHasSimAbility(state, target, 'ABILITY_SUPERSWEET_SYRUP', true, attackerId, attackerHasMoldBreaker, deps.dataContext)
  ) {
    return
  }

  clearBattlerItem(state, target, unmodelled)
}

/**
 * UpdateBattlerItem(battler, ITEM_NONE), battle_script_commands.c:2194-2221. The ability-state side effects
 * (:2198-2212) have no state to write to here; gap them when a holder of the ability is actually present.
 */
function clearBattlerItem(state: BattleState, battler: BattlerState, unmodelled: string[]): void {
  const itemId = battler.mon.itemId
  // UpdateBattlerItem's `if (newItem == ITEM_NONE) gBattleStruct->choicedMove[battler] = 0;` (:2214).
  battler.choicedMove = null
  const slotU = findAbilitySlot(battler.mon.abilities, 'ABILITY_UNBURDEN')
  if (slotU !== -1) battler.volatiles.abilityState[slotU] = 1
  const slotS = findAbilitySlot(battler.mon.abilities, 'ABILITY_SUGAR_RUSH')
  if (slotS !== -1) battler.volatiles.abilityState[slotS] = 1

  const hasAbility = (b: BattlerState, id: string) => battlerHasAbility(b.mon.abilities, id, () => false)
  if (hasAbility(battler, 'ABILITY_GREEDY')) {
    unmodelled.push("UpdateBattlerItem's Greedy ability state (battle_script_commands.c:2209-2212; ABILITY_GREEDY) is not modelled")
  }
  if (itemId !== 'ITEM_BIG_NUGGET' && state.battlers.some((b) => b && hasAbility(b, 'ABILITY_POWER_OF_ALCHEMY'))) {
    unmodelled.push("UpdateBattlerItem's Power of Alchemy item memory (battle_script_commands.c:2206-2207; ABILITY_POWER_OF_ALCHEMY) is not modelled")
  }
  battler.mon.itemId = null
}

/**
 * MOVE_EFFECT_STEAL_ITEM, battle_script_commands.c:4579-4593 (Thief, Covet). Only reads the attacker's and target's
 * items: no ShouldApplyOnHitEffect / alive check and no IsStickyHold check, so Thief takes the item of a mon it just
 * knocked out and ignores Sticky Hold. An attacker that already holds an item FALLTHROUGHs into TryKnockOffBattleScript
 * (which does check both). `changedItems` is gBattleStruct->changedItems: MOVEEND_CHANGED_ITEMS hands the item over.
 */
function applyStealItem(
  state: BattleState,
  attackerId: number,
  targetId: number,
  targetDamaged: boolean,
  deps: TurnLoopDeps,
  unmodelled: string[],
  changedItems: Map<number, string>,
): void {
  const attacker = state.battlers[attackerId]
  const target = state.battlers[targetId]
  if (!attacker || !target) return
  if (attacker.mon.itemId) {
    applyKnockOff(state, attackerId, targetId, targetDamaged, deps, unmodelled)
    return
  }
  // CanStealItem, battle_util.c:8500-8510 (the stealer-holds-nothing clause is the branch above).
  const itemId = target.mon.itemId
  if (!itemId || !canBattlerGetOrLoseItem(target, itemId, deps) || !canBattlerGetOrLoseItem(attacker, itemId, deps)) return

  // StealTargetItem, battle_script_commands.c:2224-2229: UpdateBattlerItem(target, NONE), then UpdateBattlerItem(attacker, item).
  clearBattlerItem(state, target, unmodelled)
  const slotU = findAbilitySlot(attacker.mon.abilities, 'ABILITY_UNBURDEN')
  if (slotU !== -1) attacker.volatiles.abilityState[slotU] = 0
  const slotS = findAbilitySlot(attacker.mon.abilities, 'ABILITY_SUGAR_RUSH')
  if (slotS !== -1) attacker.volatiles.abilityState[slotS] = 0
  // gBattleMons[attacker].item = 0 until MOVEEND_CHANGED_ITEMS (:4585-4586).
  changedItems.set(attackerId, itemId)
}

/**
 * MOVE_EFFECT_BUG_BITE via EatTargetBerry, battle_script_commands.c:13221-13235 (Bug Bite, Pluck). No alive /
 * DidMoveHit / CanBattlerGetOrLoseItem check; only IsStickyHold. The target loses the berry (:13226); the
 * attacker parks its own item in gBattleStruct->changedItems[battler] and temporarily holds the stolen berry
 * (:13229-13230); BattleScript_MoveEffectBugBite (data/battle_scripts_1.s:1006-1014) then runs
 * `consumeberry BS_ATTACKER, TRUE` (VARIOUS_CONSUME_BERRY, battle_script_commands.c:8024-8041), which fires the
 * berry's ITEMEFFECT_BATTLER_MOVE_END effect on the attacker and, when the effect did not fire, restores the
 * attacker's own item from changedItems (:8037-8040). When the effect did fire the C returns at :8035 and
 * MOVEEND_CHANGED_ITEMS (:4656-4665) hands the item back later.
 */
function applyBugBite(
  state: BattleState,
  attackerId: number,
  targetId: number,
  moveId: string,
  deps: TurnLoopDeps,
  unmodelled: string[],
  statChanges: StatChangeOutcome[],
): void {
  // BattleScript_MoveEffectBugBite (:1010-1011) is the sBERRY_OVERRIDE / `consumeberry BS_ATTACKER, TRUE` pair below.
  const attacker = state.battlers[attackerId]
  const target = state.battlers[targetId]
  if (!attacker || !target || !target.mon.itemId) return
  const itemId = target.mon.itemId
  if (deps.dataContext.item(itemId)?.grouping !== 'POCKET_BERRIES') return
  const attackerHasMoldBreaker = attackerHasMoldBreakerActive(attacker, deps)
  if (
    battlerHasSimAbility(state, target, 'ABILITY_STICKY_HOLD', true, attackerId, attackerHasMoldBreaker, deps.dataContext) ||
    battlerHasSimAbility(state, target, 'ABILITY_SUPERSWEET_SYRUP', true, attackerId, attackerHasMoldBreaker, deps.dataContext)
  ) {
    return
  }
  // EatTargetBerry :13226-13230: `gLastUsedItem = UpdateBattlerItem(target, ITEM_NONE)` then the attacker parks its
  // own item and takes the berry. changedItem is the sim's gBattleStruct->changedItems[battler]; null means the
  // attacker held nothing, i.e. the C's changedItems[battler] = 0.
  clearBattlerItem(state, target, unmodelled)
  attacker.changedItem = attacker.mon.itemId
  attacker.mon.itemId = itemId
  // VARIOUS_CONSUME_BERRY :8026-8030 returns at :8027 when the held item has no hold effect, BEFORE
  // SetAbilityState(GREEDY, -1); consumeBerryWithOverride makes the same early return, so guard Greedy identically.
  const holdEffect = deps.dataContext.item(itemId)?.resolvedHoldEffect ?? null
  if (holdEffect && holdEffect !== 'HOLD_EFFECT_NONE') {
    setAbilityStateOf(attacker, 'ABILITY_GREEDY', -1)
  }
  // BattleScript_MoveEffectBugBite :1006-1014 -> `consumeberry BS_ATTACKER, TRUE`: restoreItem = TRUE.
  // On a fired effect the C returns at :8035, leaving changedItems for MOVEEND_CHANGED_ITEMS (:4656-4665); that
  // case skips a zero entry, so an attacker that held nothing ends with no item -- Cmd_removeitem already cleared
  // the berry's id from the slot when the effect consumed it.
  consumeBerryWithOverride(state, attackerId, attackerId, moveId, deps, unmodelled, statChanges, true)
}

/** MOVE_EFFECT_SMACK_DOWN, battle_script_commands.c:4598-4606. */
function applySmackDown(state: BattleState, attackerId: number, targetId: number, deps: TurnLoopDeps): void {
  const attacker = state.battlers[attackerId]
  const target = state.battlers[targetId]
  if (!attacker || !target || !isBattlerAlive(state, targetId)) return
  // IsBattlerGrounded reads Levitate with checkMoldBreaker TRUE (battle_util.c:6669) against gBattlerAttacker.
  const grounding = { ...deps.grounding, attackerHasMoldBreaker: attackerHasMoldBreakerActive(attacker, deps) }
  if (isBattlerGrounded(state, targetId, grounding)) return
  target.statuses3 = clearFlag(setFlag(target.statuses3, STATUS3_SMACKED_DOWN), STATUS3_MAGNET_RISE | STATUS3_TELEKINESIS | STATUS3_ON_AIR)
}

/**
 * MOVEEND_KINGSROCK's HOLD_EFFECT_FLINCH branch, ItemBattleEffects(ITEMEFFECT_KINGSROCK), battle_util.c:6034-6052.
 * `&&` order matters for the RNG: Random() is only drawn once the damage, NO_EFFECT and TARGET_TURN_DAMAGED terms pass,
 * and it is drawn before the FLAG_KINGS_ROCK_AFFECTED and target-alive terms. gBattleMoveDamage != 0 is read as the hit's
 * targetDamage. There is no attacker-alive check.
 */
function applyKingsRock(
  state: BattleState,
  attackerId: number,
  targetId: number,
  moveId: string,
  moveData: SimMoveData | undefined,
  targetDamage: number,
  targetDamaged: boolean,
  deps: TurnLoopDeps,
  unmodelled: string[],
): void {
  const attacker = state.battlers[attackerId]
  const target = state.battlers[targetId]
  if (!attacker || !target) return
  const statusDeps: StatusDeps = { dataContext: deps.dataContext, grounding: deps.grounding }

  // GetBattlerHoldEffectParam, then B_SERENE_GRACE_BOOST >= GEN_5 (battle_config.h:115, GEN_7) doubling.
  let param = (attacker.mon.itemId ? deps.dataContext.item(attacker.mon.itemId)?.holdEffectStrength : null) ?? 0
  if (battlerHasSimAbility(state, attacker, 'ABILITY_SERENE_GRACE', false, attackerId, false, deps.dataContext)) {
    param = Math.min(100, param * 2)
  }
  if (state.sides[attackerId & 1]?.timers?.rainbowTimer) {
    param = Math.min(100, param * 2)
  }

  if (targetDamage === 0 || !targetDamaged) return
  if (state.rng.random16() % 100 >= param) return

  // The C fires this once per hit of a multi-strike move; the sim resolves the move once.
  if (resolveMultihitType(attacker, moveId, moveData, deps.grounding.holdEffectOf(attackerId), []) !== null) {
    unmodelled.push("ITEMEFFECT_KINGSROCK fires once per hit of a multi-strike move (battle_util.c:6033); the sim rolls it once for the whole move")
  }
  if (!isKingsRockAffected(moveData, deps) || target.mon.hp === 0) return

  // SetMoveEffect(FALSE, 0) with MOVE_EFFECT_FLINCH, battle_script_commands.c:2336-2392 and :2665-2669. The Safeguard
  // gate (:2352) is `moveEffect <= MOVE_EFFECT_CONFUSION`, which flinch is not.
  const attackerHasMoldBreaker = attackerHasMoldBreakerActive(attacker, deps)
  const hasShieldDust = battlerHasSimAbility(state, target, 'ABILITY_SHIELD_DUST', true, attackerId, attackerHasMoldBreaker, deps.dataContext)
  if ((hasShieldDust || deps.grounding.holdEffectOf(targetId) === 'HOLD_EFFECT_COVERT_CLOAK') && isPreventableSecondaryEffect(MOVE_EFFECT_FLINCH)) return
  if (testSheerForceFlag(state, attackerId, moveId, statusDeps)) return
  if (doesSubstituteBlockMove(state, attackerId, targetId, moveId, statusDeps, unmodelled)) return
  if (!isAbilityStatusProtected(state, targetId, CHECK_FLINCH, attackerId, statusDeps)) {
    target.mon.status2 = setFlag(target.mon.status2, STATUS2_FLINCHED)
  }
}

/**
 * FLAG_KINGS_ROCK_AFFECTED, tools/codegen/src/er/move/BattleMovesGenerator.kt:80-88: not a status move, not a flinching
 * move (the effect's `flinch_effect`, or MOVE_EFFECT_FLINCH as the argument effect, with a nonzero effectChance), and the
 * effect has no `no_kings_rock` option. The move's own `no_kings_rock` flag has no flag_code_value and is not read.
 * `customBehavior.causesFlinch` stands in for `move.customBehavior.causesFlinch`.
 */
function isKingsRockAffected(moveData: SimMoveData | undefined, deps: TurnLoopDeps): boolean {
  if (!moveData || moveData.split === 'STATUS') return false
  const options = moveData.effect ? deps.moveBehaviors?.[moveData.effect]?.options : undefined
  if ((moveData.effectChance ?? 0) > 0) {
    if (options?.flinchEffect) return false
    if (moveData.argument?.kind === 'effect' && moveData.argument.effect === 'MOVE_EFFECT_FLINCH') return false
  }
  if (options?.noKingsRock) return false
  if (moveData.customBehavior?.causesFlinch) return false
  return true
}

// ---------------------------------------------------------------------------
// MoveEnd Ladder
// ---------------------------------------------------------------------------

export interface MoveEndBookkeepingContext {
  state: BattleState
  attackerId: number
  targetId: number | null
  currentMoveId: string
  chosenMoveId: string
  /** `grounding` is read by applyMoveEndChoiceMove (GetBattlerHoldEffect(attacker, TRUE)); every caller passes
   * the full TurnLoopDeps it already had, so this only widens the structural type. */
  deps: { dataContext: TurnLoopDeps['dataContext']; grounding: GroundingContext }
  noEffect: boolean
  /** (gMoveResultFlags & (MOVE_RESULT_FAILED | MOVE_RESULT_DOESNT_AFFECT_FOE)), battle_script_commands.c:4724. A plain
   * miss (MOVE_RESULT_MISSED) or a Protect block is NOT this. */
  moveFailed?: boolean
  obeys?: boolean
  /** HITMARKER_ATTACKSTRING_PRINTED, battle_script_commands.c:4739. Case 17 writes gLastPrintedMoves and the
   * global gLastUsedMove only when it is set; usedMoves (:4738) is written regardless. Default true. A
   * cancelled move sets it only for the two scripts that still run attackstring: POWDER and POWDER_STATUS
   * (data/battle_scripts_1.s:8707-8709, :8771-8774). */
  attackStringPrinted?: boolean
  fainted?: number[]
  /** Run Case 30 (MOVEEND_CLEAR_BITS) here. runMoveEnd passes false: it runs Case 30 itself, after cases 19-29 that read these bits. Default true (paths that skip the rest of the ladder). */
  clearBits?: boolean
  /**
   * Run `RecordLastUsedMoveBy` (case 21's last statement, battle_script_commands.c:4820) here. Default
   * true: this helper is the whole move-end walk for status moves, misses, failures and canceller paths,
   * all of which reach `goto BattleScript_MoveEnd` (data/battle_scripts_1.s:2883-2885) and so case 21.
   * Callers that walk the ladder themselves and record at the real case-21 slot must pass false:
   * runMoveEnd (its own record is at case 21, and its `FIRST`/`SPREAD_PASS` slices return before it) and
   * the Future Sight tail (a `moveendfromto ... MOVEEND_UPDATE_LAST_MOVES` that stops at case 17).
   */
  recordLastUsedMove?: boolean
  /** Gap channel for the item effects this helper runs (Blunder Policy's
   * HOLD_EFFECT_BLUNDER_POLICY, battle_util.c:6055-6062, and Throat Spray's
   * HOLD_EFFECT_THROAT_SPRAY, battle_util.c:6111-6124). Callers with a live array should pass it;
   * omitted means those effects' stat-change calls report into a discarded array. */
  unmodelled?: string[]
  /**
   * The move's handler already ran the HOLD_EFFECT_THROAT_SPRAY case on the ORIGINAL user
   * (EFFECT_PARTING_SHOT: battle_scripts_1.s:5371-5373 schedules the switch but
   * `goto BattleScript_MoveEnd` first, so the whole item case runs before the user leaves).
   * A handler that switches its battler in place performs the item first and sets this, so
   * this helper must not run the case again on the replacement it now finds at `attackerId`.
   */
  throatSprayHandled?: boolean
}

/**
 * Case 9: MOVEEND_CHOICE_MOVE, src/battle_script_commands.c:4547-4568. Records the move a Choice
 * Band/Scarf/Specs holder is locked into, then clears a stored move that is no longer in the moveset.
 *
 *   ++moveendState;
 *   REQUIRE_NOT(!gProcessingExtraAttacks && gRoundStructs[attacker].confusionSelfDmg)  -> return
 *   if (HITMARKER_OBEYS && gChosenMove != MOVE_STRUGGLE && gChosenMove && !gProcessingExtraAttacks &&
 *       attacker == GetTurnBattler() && (*choicedMove == 0 || *choicedMove == 0xFFFF) &&
 *       (HOLD_EFFECT_CHOICE(holdEffect) || Discipline rampage || Gorilla Tactics || Sage Power)) {
 *       if ((BP || Healing Wish) && !(gMoveResultFlags & MOVE_RESULT_FAILED)) break;   -> return
 *       *choicedMove = gChosenMove;
 *   }
 *   for (i = 0; i < MAX_MON_MOVES; ++i) if (moves[i] == *choicedMove) break;
 *   if (i == MAX_MON_MOVES) *choicedMove = 0;
 *
 * Discipline (only when the chosen move is EFFECT_RAMPAGE), Gorilla Tactics and Sage Power share this
 * array in the C and are ported here alongside HOLD_EFFECT_CHOICE. The Discipline rampage branch also
 * arms volatiles.disciplineCounter there (:4555-4556), BEFORE the Baton Pass / Healing Wish early exit,
 * exactly as the C orders it; endTurn.ts's ENDTURN_SLOW_START decrements it.
 *
 * Applicability notes:
 * - HITMARKER_OBEYS (:1133-1146) gates this case's write block. It is clear for a cancelled move (every
 *   canceller returns before :1146) and set for a move that obeyed; `obeys` carries that answer here.
 *   Disobedience is still not modelled, so every non-cancelled path passes true.
 * - `gBattlerAttacker == GetTurnBattler()` holds for every sim action: the turn loop only runs the attacker's
 *   own action and extra attacks are dispatched with processingExtraAttacks set (already excluded above).
 * - `confusionSelfDmg` is attacker.round.confusionSelfDmg (attackCanceller.ts:603), which is only ever set by
 *   CANCELLER_CONFUSED -- and that path returns before any move-end ladder runs, so this guard is structural.
 */
function applyMoveEndChoiceMove(
  state: BattleState,
  attackerId: number,
  chosenMoveId: string,
  moveFailed: boolean,
  obeys: boolean,
  deps: { dataContext: TurnLoopDeps['dataContext']; grounding: GroundingContext },
): void {
  const attacker = state.battlers[attackerId]
  if (!attacker) return

  // REQUIRE_NOT(!gProcessingExtraAttacks && gRoundStructs[attacker].confusionSelfDmg): skips BOTH the
  // record and the clear-if-not-in-moveset tail. Unreachable here (see the doc above), kept for fidelity.
  if (!state.processingExtraAttacks && attacker.round.confusionSelfDmg) return

  const effect = deps.dataContext.move(chosenMoveId)?.effect ?? null
  // Discipline only records/gates on rampage moves (:4554); Gorilla Tactics / Sage Power on any move.
  const disciplineRampage =
    effect === 'EFFECT_RAMPAGE' &&
    battlerHasSimAbility(state, attacker, 'ABILITY_DISCIPLINE', false, attackerId, false, deps.dataContext)

  // :4550 -- `gHitMarker & HITMARKER_OBEYS` gates the whole write block, Discipline counter included.
  if (
    obeys &&
    chosenMoveId !== 'MOVE_STRUGGLE' &&
    chosenMoveId !== MOVE_UNSET && // the C's 0xFFFF sentinel; its gBattleMoves[gChosenMove] read is UB and the tail would null it anyway
    !state.processingExtraAttacks &&
    attacker.choicedMove === null && // *choicedMove == 0 || *choicedMove == 0xFFFF
    (CHOICE_HOLD_EFFECTS.includes(deps.grounding.holdEffectOf(attackerId) ?? '') ||
      disciplineRampage ||
      battlerHasSimAbility(state, attacker, 'ABILITY_GORILLA_TACTICS', false, attackerId, false, deps.dataContext) ||
      battlerHasSimAbility(state, attacker, 'ABILITY_SAGE_POWER', false, attackerId, false, deps.dataContext))
  ) {
    // :4555-4556 -- arms the end-of-turn countdown, before the Baton Pass / Healing Wish early exit.
    if (disciplineRampage) attacker.volatiles.disciplineCounter = 3
    if ((effect === 'EFFECT_BATON_PASS' || effect === 'EFFECT_HEALING_WISH') && !moveFailed) {
      // `break` in the C leaves the case before both the write and the clear tail.
      return
    }
    attacker.choicedMove = chosenMoveId
  }

  // Clear a stored move that is not in the current four (the C compares by move id, so a duplicate
  // slot keeps the lock). Null when unset keeps the C's 0.
  if (attacker.choicedMove !== null && !attacker.mon.moves.includes(attacker.choicedMove)) {
    attacker.choicedMove = null
  }
}

/**
 * ITEMEFFECT_KINGSROCK's HOLD_EFFECT_BLUNDER_POLICY branch, src/battle_util.c:6055-6062:
 *
 *   case HOLD_EFFECT_BLUNDER_POLICY:
 *       if (gBattleStruct->blunderPolicy && gBattleMons[gBattlerAttacker].hp != 0 && CanRaiseStat(gBattlerAttacker, STAT_SPEED)) {
 *           gBattleStruct->blunderPolicy = FALSE;
 *           gLastUsedItem = atkItem;
 *           SetStatChanger(STAT_SPEED, 2);
 *           effect = ITEM_STATS_CHANGE;
 *           BattleScriptCall(BattleScript_AttackerItemStatRaise);
 *       }
 *
 * `atkHoldEffect` is GetBattlerHoldEffect(gBattlerAttacker, TRUE) (:5414), re-read here so the
 * helper is self-contained. MOVEEND_KINGSROCK runs at EVERY move end (:4672-4676), a miss and a
 * status move included, which is why the caller is runMoveEndBookkeeping (every sim miss/failure
 * path reaches it). The flag is cleared BEFORE the script runs, so the Unnerve block and a failed
 * ChangeStatBuffs both keep the item while leaving `blunderPolicy` FALSE.
 *
 * BattleScript_AttackerItemStatRaise (data/battle_scripts_1.s:7618-7632):
 *   jumpifconsumableblocked BS_ATTACKER, BattleScript_Return   -> Unnerve side returns, no boost, item kept
 *   statbuffchange MOVE_EFFECT_AFFECTS_USER, BattleScript_AttackerItemStatRaiseRet
 *                                                              -> WONT_INCREASE returns (no boost, item kept)
 *   ... removeitem BS_ATTACKER                                 -> only a landed boost consumes the item
 * Params: AFFECTS_USER makes ChangeStatBuffs treat the holder as the user, so Contrary turns the
 * +2 into -2 and Simple doubles it; STAT_BUFF_ALLOW_PTR is the C's flag value passed in the
 * statbuffchange argument, the same shape applyThroatSpray uses below.
 */
export function applyBlunderPolicy(
  state: BattleState,
  attackerId: number,
  deps: { dataContext: SimDataContext; grounding: GroundingContext },
  unmodelled: string[],
  moveId: string | null = null,
): void {
  const attacker = state.battlers[attackerId]
  if (!attacker) return
  // switch (atkHoldEffect) { case HOLD_EFFECT_BLUNDER_POLICY: ... }
  if (deps.grounding.holdEffectOf(attackerId) !== 'HOLD_EFFECT_BLUNDER_POLICY') return
  if (!state.blunderPolicy) return
  // gBattleMons[gBattlerAttacker].hp != 0
  if (attacker.mon.hp === 0) return
  // CanRaiseStat(gBattlerAttacker, STAT_SPEED)
  if (!canRaiseStat(state, attackerId, STAT_SPEED, deps.dataContext)) return

  // gBattleStruct->blunderPolicy = FALSE -- before the script, so every early return below keeps it FALSE.
  state.blunderPolicy = false
  // `jumpifconsumableblocked BS_ATTACKER` (VARIOUS_JUMP_IF_CONSUMABLE_BLOCKED,
  // battle_script_commands.c:9024-9032 -> IsUnnerveAbilityOnOpposingSide): the item is not consumed.
  if (isUnnerveAbilityOnOpposingSide(state, attackerId, deps.dataContext)) return

  // SetStatChanger(STAT_SPEED, 2); statbuffchange MOVE_EFFECT_AFFECTS_USER, ...
  const res = changeStatBuffs(
    state,
    attackerId,
    attackerId,
    attackerId,
    2,
    STAT_SPEED,
    STAT_BUFF_ALLOW_PTR,
    false,
    { dataContext: deps.dataContext, grounding: deps.grounding },
    unmodelled,
    moveId ?? undefined,
  )
  // the script's `jumpifbyte CMP_EQUAL, cMULTISTRING_CHOOSER, B_MSG_STAT_WONT_INCREASE` return:
  // no boost means no removeitem. (The CanRaiseStat gate above should already exclude +6; this
  // catches a stage that ChangeStatBuffs still refuses.)
  if (res.delta === 0) return
  // `removeitem BS_ATTACKER` (data/battle_scripts_1.s:7630): Cmd_removeitem
  // (battle_script_commands.c:6040-6053) records usedHeldItems and calls UpdateBattlerItem(battler,
  // ITEM_NONE), so Unburden and the other item-loss effects run here too -- not just itemId = null.
  consumeHeldItem(state, attacker, unmodelled)
}

/**
 * ITEMEFFECT_LIFEORB_SHELLBELL, HOLD_EFFECT_THROAT_SPRAY case, src/battle_util.c:6111-6124:
 *
 *   case HOLD_EFFECT_THROAT_SPRAY:  // Does NOT need to be a damaging move
 *       REQUIRE(IsBattlerAlive(gBattlerAttacker))
 *       REQUIRE(gRoundStructs[gBattlerAttacker].targetAffected || gTurnStructs[gBattlerAttacker].damagedMons)
 *       REQUIRE(IsSoundMove(gBattlerAttacker, gCurrentMove))
 *       REQUIRE(CanRaiseStat(gBattlerAttacker, STAT_SPATK))
 *       REQUIRE_NOT(NoAliveMonsForEitherParty())
 *       gLastUsedItem = atkItem; ... SetStatChanger(STAT_SPATK, 1); effect = ITEM_STATS_CHANGE; ...
 *
 * `targetAffected` is set at MOVEEND_NEXT_TARGET for a move that was neither cancelled
 * (HITMARKER_UNABLE_TO_USE_MOVE) nor no-effect, and cleared again by MOVEEND_CLEAR_BITS
 * (src/battle_script_commands.c:4783-4785, :4946). `targetAffected` carries that answer, so
 * a miss, a failure, a Protect block or a cancelled move leaves the item alone; a sound
 * STATUS move that resolved reaches this case and triggers it, because the item does not
 * need damage ("Does NOT need to be a damaging move").
 *
 * IsSoundMove (battle_util.c:9379) is the static MOVE_FLAG_SOUND bit or an onModifyMoveFlags
 * grant (Festivities / Musical Notes / Reverbate) -- see isSoundMove in statusEffects.ts.
 * NoAliveMonsForEitherParty() is state.battleOutcome, as in applyKnockOff above.
 */
export function applyThroatSpray(
  state: BattleState,
  attackerId: number,
  moveId: string,
  deps: { dataContext: SimDataContext; grounding: GroundingContext },
  unmodelled: string[],
  statChanges: StatChangeOutcome[] | null,
  targetAffected: boolean,
): void {
  const attacker = state.battlers[attackerId]
  // REQUIRE(IsBattlerAlive(gBattlerAttacker))
  if (!attacker || attacker.mon.hp <= 0) return
  // REQUIRE(gRoundStructs[gBattlerAttacker].targetAffected || gTurnStructs[gBattlerAttacker].damagedMons)
  if (!targetAffected) return
  // REQUIRE_NOT(NoAliveMonsForEitherParty())
  if (state.battleOutcome) return
  // The item is the attacker's own hold effect. Re-read it so runMoveEndBookkeeping can call
  // the helper without duplicating runMoveEnd's HOLD_EFFECT ladder.
  if (deps.grounding.holdEffectOf(attackerId) !== 'HOLD_EFFECT_THROAT_SPRAY') return
  // REQUIRE(IsSoundMove(gBattlerAttacker, gCurrentMove)) (battle_util.c:6114 -> :9379)
  if (!isSoundMove(state, attackerId, moveId, deps, unmodelled)) return
  // REQUIRE(CanRaiseStat(gBattlerAttacker, STAT_SPATK))
  if (!canRaiseStat(state, attackerId, STAT_SPATK, deps.dataContext)) return

  // gLastUsedItem = atkItem; gBattleScripting.battler = gBattlerAttacker;
  // SetStatChanger(STAT_SPATK, 1); effect = ITEM_STATS_CHANGE;
  const res = changeStatBuffs(
    state,
    attackerId,
    attackerId,
    attackerId,
    1,
    STAT_SPATK,
    STAT_BUFF_ALLOW_PTR,
    false,
    { dataContext: deps.dataContext, grounding: deps.grounding },
    unmodelled,
    moveId,
  )
  if (statChanges && res.delta !== 0) {
    statChanges.push({ battlerId: attackerId, stat: STAT_SPATK, change: res.delta })
  }
  attacker.mon.itemId = null
}

/**
 * Factored move-end bookkeeping implementing:
 * - Case 9: MOVEEND_CHOICE_MOVE (src/battle_script_commands.c:4547-4568)
 * - Case 17: MOVEEND_UPDATE_LAST_MOVES (src/battle_script_commands.c:4723-4772)
 * - Case 18: MOVEEND_MIRROR_MOVE (src/battle_script_commands.c:4773-4781)
 * - Case 30: MOVEEND_CLEAR_BITS (src/battle_script_commands.c:4934-4957)
 *
 * In the C engine, every move ends with `goto BattleScript_MoveEnd` (or `moveendall`),
 * running these cases for hits, misses, status moves, protected/absorbed hits, etc.
 *
 * Conditions from C:
 * - `HITMARKER_OBEYS` (:4748, 4760, 4775): set in Cmd_attackcanceler (:1146). Every canceller returns before
 *   that line, so a cancelled move has it clear and `obeys=false` writes lastMove/lastResultingMove = 0xFFFF,
 *   suppresses Mirror Move and the landed-move write, and (via applyMoveEndChoiceMove) the Choice lock.
 * - `MOVE_RESULT_NO_EFFECT` (:4760, 4776, 4938): defined as (MOVE_RESULT_MISSED |
 *   MOVE_RESULT_DOESNT_AFFECT_FOE | MOVE_RESULT_FAILED) in include/constants/battle.h:389.
 *   Derived as true on misses, failures, protect blocks, type immunities, or absorbing abilities.
 * - `gProcessingExtraAttacks` (:4738, 4749, 4943): extra attacks skip usedMoves, lastPrintedMove,
 *   lastUsedMove, lastMove, lastResultingMove, and rolloutCounter reset.
 * - `!(gHitMarker & HITMARKER_FAINTED(gBattlerTarget))` (:4758, 4776): target must be alive
 *   and not fainted this action to record lastHitBy and Mirror Move.
 * - `!(gAbsentBattlerFlags & gBitTable[attacker]) && !(field_91 & gBitTable[attacker])` (:4746, 4774).
 * - `originallyUsedMove` (:4318-4321): if gChosenMove == 0xFFFF, originallyUsedMove = 0 (MOVE_NONE).
 *   Checked for EFFECT_BATON_PASS / EFFECT_HEALING_WISH (:4747) and FLAG_MIRROR_MOVE_AFFECTED (:4775).
 * - `HITMARKER_ATTACKSTRING_PRINTED` (:4739): gates gLastPrintedMoves and gLastUsedMove in case 17 only.
 */
export function runMoveEndBookkeeping(ctx: MoveEndBookkeepingContext): void {
  const {
    state,
    attackerId,
    targetId,
    currentMoveId,
    chosenMoveId,
    deps,
    noEffect,
    moveFailed = false,
    obeys = true,
    attackStringPrinted = true,
    fainted = [],
  } = ctx

  const attacker = state.battlers[attackerId]
  const target = targetId !== null ? state.battlers[targetId] : null
  const currentMoveData = deps.dataContext.move(currentMoveId)

  // 0. Case 9: MOVEEND_CHOICE_MOVE (battle_script_commands.c:4547-4568). Executed here, not at the case-9
  // slot inside runMoveEnd, because every sim path that reaches cases 17/18/30 passed case 9 in the C (status
  // moves, protect blocks, Magic Coat, called moves), and no case 10-16 writes choicedMove or the moveset.
  applyMoveEndChoiceMove(state, attackerId, chosenMoveId, moveFailed, obeys, deps)

  // 0b. Case 15's HOLD_EFFECT_BLUNDER_POLICY branch, ItemBattleEffects(ITEMEFFECT_KINGSROCK, 0, FALSE)
  // (battle_script_commands.c:4672-4676 -> battle_util.c:6055-6062). Runs at EVERY move end -- a miss, a
  // Protect block and a status move included -- so it belongs in this shared helper, which every sim
  // move-end path reaches. It is placed here rather than at runMoveEnd's case-15 slot because the miss
  // paths never enter runMoveEnd; runMoveEnd itself walks the ladder first and then calls this helper,
  // so it still runs exactly once per move there. The item is exclusive, so no other item case can
  // observe a stat stage changed one case early.
  applyBlunderPolicy(state, attackerId, deps, ctx.unmodelled ?? [], currentMoveId)

  // originallyUsedMove (src/battle_script_commands.c:4318-4321):
  // if (gChosenMove == 0xFFFF) originallyUsedMove = 0; else originallyUsedMove = gChosenMove;
  const originallyUsedMove = chosenMoveId === MOVE_UNSET || !chosenMoveId ? null : chosenMoveId
  const origMoveData = originallyUsedMove ? deps.dataContext.move(originallyUsedMove) : null

  // 1. Case 17: MOVEEND_UPDATE_LAST_MOVES (battle_script_commands.c:4723-4772)
  if (attacker) {
    if (
      moveFailed ||
      (currentMoveData?.effect === 'EFFECT_FOCUS_PUNCH' &&
        (attacker.round.physicalDmg > 0 || attacker.round.specialDmg > 0))
    ) {
      state.lastMoveFailed = setFlag(state.lastMoveFailed, 1 << attackerId)
    } else {
      state.lastMoveFailed = clearFlag(state.lastMoveFailed, 1 << attackerId)
    }
  }

  if (!state.processingExtraAttacks) {
    if (attacker) {
      const movePos =
        chosenMoveId !== MOVE_UNSET && chosenMoveId
          ? attacker.mon.moves.indexOf(chosenMoveId)
          : -1
      if (movePos >= 0 && movePos < 4) {
        attacker.volatiles.usedMoves |= 1 << movePos
      }
      // :4739-4743 -- gLastPrintedMoves is inside the ATTACKSTRING_PRINTED gate; usedMoves above is not.
      if (attackStringPrinted) attacker.lastPrintedMove = chosenMoveId
    }
    if (attackStringPrinted) state.lastUsedMove = currentMoveId
  }

  const isBatonPassOrHealingWish =
    origMoveData?.effect === 'EFFECT_BATON_PASS' || origMoveData?.effect === 'EFFECT_HEALING_WISH'

  const attackerAbsent =
    hasFlag(state.absentBattlerFlags, 1 << attackerId) ||
    hasFlag(state.field_91 ?? 0, 1 << attackerId)

  if (attacker && !attackerAbsent && !isBatonPassOrHealingWish) {
    if (obeys) {
      if (!state.processingExtraAttacks) {
        attacker.lastMove = chosenMoveId
        attacker.lastResultingMove = currentMoveId
      }
    } else {
      attacker.lastMove = MOVE_UNSET
      attacker.lastResultingMove = MOVE_UNSET
    }

    const targetFainted =
      targetId === null ||
      !target ||
      !isBattlerAlive(state, targetId) ||
      fainted.includes(targetId) ||
      target.mon.hp <= 0

    if (target && !targetFainted) {
      target.lastHitBy = attackerId
    }

    if (target) {
      if (obeys && !noEffect) {
        if (chosenMoveId === MOVE_UNSET) {
          target.lastLandedMove = MOVE_UNSET
        } else {
          target.lastLandedMove = currentMoveId
          const moveType = (currentMoveData?.type ?? 'TYPE_NORMAL').replace(/^TYPE_/, '')
          target.lastHitByType = moveType
        }
      } else {
        target.lastLandedMove = MOVE_UNSET
      }
    }
  }

  // 2. Case 18: MOVEEND_MIRROR_MOVE (battle_script_commands.c:4773-4781)
  const targetFaintedForMirror =
    targetId === null ||
    !target ||
    !isBattlerAlive(state, targetId) ||
    fainted.includes(targetId) ||
    target.mon.hp <= 0

  if (
    attacker &&
    target &&
    attackerId !== targetId &&
    !attackerAbsent &&
    origMoveData?.flags?.mirrorMoveAffected === true &&
    obeys &&
    !targetFaintedForMirror &&
    !noEffect
  ) {
    state.lastTakenMove[targetId] = chosenMoveId
    state.lastTakenMoveFrom[targetId][attackerId] = chosenMoveId
  }

  // 3. Case 21: MOVEEND_NEXT_TARGET's `RecordLastUsedMoveBy(gBattlerAttacker, gCurrentMove)`
  // (battle_script_commands.c:4820). In singles the doubles second-target branch above it never
  // returns, so every walk of `moveendall` reaches this write. The direct callers of this helper
  // (status moves, misses, canceller/failure paths) stop here, exactly where that `goto` lands.
  if (ctx.recordLastUsedMove ?? true) {
    recordLastUsedMoveBy(state, attackerId, currentMoveId)
  }

  // 3b. Case MOVEEND_LIFEORB_SHELLBELL's HOLD_EFFECT_THROAT_SPRAY (:4825-4827, battle_util.c:6111-6124).
  // In the C this case runs after MOVEEND_NEXT_TARGET has set `targetAffected` (:4783-4785) and before
  // MOVEEND_CLEAR_BITS clears it (:4946), so it belongs just ahead of applyMoveEndClearBits here.
  // `targetAffected` is exactly "not cancelled and not no-effect" (:4783): a sounded STATUS move that
  // hit reaches this helper instead of runMoveEnd, which only walks damaging moves. A partial walk
  // (clearBits=false, e.g. runMoveEnd's own cases-17/18 call and the Future Sight tail) stops before
  // this case, and the damaging path already ran it in runMoveEnd, so gating on clearBits avoids a
  // second +1 for a damaging sound move.
  if ((ctx.clearBits ?? true) && !ctx.throatSprayHandled && currentMoveData?.split === 'STATUS' && obeys && !noEffect) {
    applyThroatSpray(state, attackerId, currentMoveId, deps, ctx.unmodelled ?? [], null, true)
  }

  // 4. Case 24: MOVEEND_CHARGE (battle_script_commands.c:4922-4933) -- runs before CLEAR_BITS and reads no
  // result flag, so a cancelled, blocked or missed Electric move still spends the charge. Truant's script
  // stops at MOVEEND_NEXT_TARGET (clearBits=false), which is right: case 24 is past that point.
  // 5. Case 30: MOVEEND_CLEAR_BITS (battle_script_commands.c:4934-4957)
  if (ctx.clearBits ?? true) {
    applyMoveEndCharge(state, attackerId, targetId, currentMoveId, deps, ctx.unmodelled)
    applyMoveEndClearBits(state, attackerId, targetId, currentMoveId, deps, noEffect)
  }
}

/** Case 30: MOVEEND_CLEAR_BITS (src/battle_script_commands.c:4934-4957). */
export function applyMoveEndClearBits(
  state: BattleState,
  attackerId: number,
  targetId: number | null,
  currentMoveId: string,
  deps: { dataContext: TurnLoopDeps['dataContext'] },
  noEffect = false,
): void {
  const attacker = state.battlers[attackerId]
  const target = targetId !== null ? state.battlers[targetId] : null
  const currentMoveData = deps.dataContext.move(currentMoveId)
  // B_RAMPAGE_CANCELLING >= GEN_5 (:4936-4942): an unusable rampage move that does not end this turn cancels the lock.
  if (
    attacker &&
    currentMoveData?.effect === 'EFFECT_RAMPAGE' &&
    noEffect &&
    getCounter(attacker.mon.status2, STATUS2_LOCK_CONFUSE) !== 1
  ) {
    cancelMultiTurnMoves(attacker)
  }
  if (attacker) {
    if (!state.processingExtraAttacks && currentMoveData?.effect !== 'EFFECT_ROLLOUT') {
      attacker.volatiles.rolloutCounter = 0
    }
    attacker.round.usesBouncedMove = false
    attacker.round.targetAffected = false
    attacker.turn.gemBoost = false
    attacker.statuses3 = clearFlag(attacker.statuses3, STATUS3_ME_FIRST)
    // :4950-4951 -- the per-move accumulators are cleared here, once, after the whole action (MOVEEND_CLEAR_BITS is in the
    // tail half of the ladder, so on a spread move this runs once after the last pass, not per target).
    attacker.turn.damagedMons = 0
    attacker.turn.savedDmg = 0
  }
  if (target) {
    target.turn.berryReduced = false
  }
}

/**
 * Case 24: MOVEEND_CHARGE (src/battle_script_commands.c:4922-4933). Clears STATUS3_CHARGED_UP after an
 * Electric damaging move regardless of the move's result:
 *
 *   gBattleScripting.moveendState++;
 *   REQUIRE_NOT(!gProcessingExtraAttacks && gRoundStructs[gBattlerAttacker].confusionSelfDmg)
 *   GET_MOVE_TYPE(gCurrentMove, currentMoveType)
 *   if (currentMoveType == TYPE_ELECTRIC && gBattleMoves[gCurrentMove].power
 *       && !(gBattleMons[gBattlerAttacker].status2 & STATUS2_MULTIPLETURNS)
 *       && GetOncePerTurnAbilityCounter(gBattlerTarget, ABILITY_ENERGIZED) <= 0)
 *       gStatuses3[gBattlerAttacker] &= ~STATUS3_CHARGED_UP;
 *
 * The case never reads gMoveResultFlags, so a cancelled, blocked or missed Electric move still spends
 * the charge. The only skip is the confusion self-hit guard above. Factored out of runMoveEnd so the
 * shared move-end bookkeeping (cancels, blocks, misses, Protect) reaches the same code; GET_MOVE_TYPE's
 * dynamic type is read as the declared type. `unmodelled` is optional because not every bookkeeping
 * caller carries a gap list.
 */
export function applyMoveEndCharge(
  state: BattleState,
  attackerId: number,
  targetId: number | null,
  moveId: string,
  deps: { dataContext: TurnLoopDeps['dataContext'] },
  unmodelled?: string[],
): void {
  const attacker = state.battlers[attackerId]
  // REQUIRE_NOT(!gProcessingExtraAttacks && gRoundStructs[gBattlerAttacker].confusionSelfDmg)
  if (!state.processingExtraAttacks && attacker?.round.confusionSelfDmg) return
  const target = targetId !== null ? state.battlers[targetId] : null
  const moveData = deps.dataContext.move(moveId)
  if (
    moveData?.type === 'ELECTRIC' &&
    moveData.power > 0 &&
    attacker &&
    !hasFlag(attacker.mon.status2, STATUS2_MULTIPLETURNS) &&
    hasFlag(attacker.statuses3, STATUS3_CHARGED_UP)
  ) {
    if (target && battlerHasAbility(target.mon.abilities, 'ABILITY_ENERGIZED', () => false)) {
      unmodelled?.push("MOVEEND_CHARGE's GetOncePerTurnAbilityCounter(target, ABILITY_ENERGIZED) gate (:4929) is not modelled")
    }
    attacker.statuses3 = clearFlag(attacker.statuses3, STATUS3_CHARGED_UP)
  }
}

export interface MoveEndContext {
  state: BattleState
  attackerId: number
  targetId: number
  moveId: string
  targetDamage: number
  /** gTurnStructs[attacker].savedDmg -- the HP actually removed from the target (gHpDealt, :4335). */
  hpDealt: number
  /** gBattleMoveDamage as it stands when MOVEEND_ABILITIES runs (case 5, battle_script_commands.c:4527-4536).
   * MOVEEND_SUM_DAMAGE (:4334-4338) only reads gHpDealt, so nothing between the move's script and this
   * point rewrites the value Cmd_manipulatedamage left behind. A draining move ends its script with
   * DMG_CHANGE_SIGN in BattleScript_AbsorbSoulLinker (data/battle_scripts_1.s:3317), leaving the positive
   * drain amount, and BattleScript_AttackerSoulLinker (:11467-11472) applies exactly that. Undefined =
   * no stored value; Soul Linker falls back to targetDamage. */
  storedBattleMoveDamage?: number
  isCriticalHit?: boolean
  isSuperEffective?: boolean
  /** gBattleStruct->moveEffect2, set by seteffectwithchance (moveEffects.ts applySecondaryMoveEffects). */
  moveEffect2?: string | null
  deps: TurnLoopDeps
  unmodelled: string[]
  fainted: number[]
  /** gChosenMove (:4321) -- defaults to moveId when not a called move. */
  chosenMoveId?: string
  /** The type the damage step reported, i.e. the value Cmd_damagecalc wrote into
   * gBattleStruct->dynamicMoveType on that hit (battle_script_commands.c:1606-1612, bare name
   * like 'ELECTRIC' or 'TYPE_ELECTRIC'): GetMoveTypeInternal's answer plus the type2 pick
   * (battle_util.c:7775-7785). Cmd_moveend's GET_MOVE_TYPE (:4328) reads that stored value.
   * Absent/null when no damage step ran (absorb/miss): the move-end type consumers then fall
   * back to deps.damage.moveType, which approximates the pre-move dynamicMoveType. */
  resolvedMoveType?: string | null
  /** turn.ts's targetHasActedThisTurn, forwarded to the attacker-ability dispatch (From the Shadows). */
  targetHasActedThisTurn?: boolean
  /** MOVE_RESULT_NO_EFFECT (include/constants/battle.h:389) */
  noEffect?: boolean
  /**
   * Which slice of the ladder to walk. MOVEEND_MULTIHIT_MOVE (case 19, :4880-4921) sits in the middle of it: for every hit but
   * the last it resets `moveendState` to 0 and re-runs the move's script, so cases 0-18 run once per hit and cases 20-30 once,
   * after the last. 'FIRST' is cases 0-18 (plus the faint hook and ABILITYEFFECT_REACTIVE that bracket them), 'SECOND' is cases
   * 19-30, 'FULL' (the default, every single-hit move) is both in one call.
   *
   * The spread loop (MOVEEND_NEXT_TARGET, :4782-4822) uses the same split for a different reason: case 21 resets `moveendState`
   * to 0 and returns into the effect script for every target but the last, so cases 22-30 never run on those passes.
   * 'SPREAD_PASS' is cases 0-18 plus case 20 (the MOVEEND_MOVE_EFFECTS2_ON_EACH half that must run per target), and
   * 'SPREAD_TAIL' is cases 22-30 plus the trailing faint dispatch, run once after the last pass.
   */
  part?: 'FULL' | 'FIRST' | 'SECOND' | 'SPREAD_PASS' | 'SPREAD_TAIL'
  /**
   * gBattleStruct->changedItems. A spread move's passes and its tail share one map, as one C array is shared: case 20 parks a
   * stolen item per pass and case 27 hands it over once, at the end. Omitted = a fresh per-call map (the single-hit path).
   */
  changedItems?: Map<number, string>
}

/**
 * HasRipenEffect, battle_util.c:5162-5165.
 */
function hasRipenEffect(state: BattleState, battlerId: number, deps: { dataContext: SimDataContext }): boolean {
  const battler = state.battlers[battlerId]
  if (!battler) return false
  return (
    battlerHasSimAbility(state, battler, 'ABILITY_RIPEN', false, battlerId, false, deps.dataContext) ||
    battlerHasSimAbility(state, battler, 'ABILITY_SUGAR_RUSH', false, battlerId, false, deps.dataContext) ||
    battlerHasSimAbility(state, battler, 'ABILITY_APPLE_PIE', false, battlerId, false, deps.dataContext)
  )
}

/**
 * ItemBattleEffects(ITEMEFFECT_MOVE_END, 0, FALSE), battle_util.c:5874-6033.
 * Iterates all battlers for post-move items: White Herb, Lum/status berries, Sitrus, Oran, pinch berries.
 *
 * `context` supplies what the confuse-berry scripts need but this loop cannot derive:
 * the move that just ended (gCurrentMove, for SetMoveEffect's Sheer Force / substitute /
 * checks) and that move's attacker (gBattlerAttacker). It also supplies the move's
 * target, because the C never rebinds gBattlerTarget in this loop (only
 * `gBattleScripting.battler`/`gActiveBattler` are set to the eater at :6026-6027), so
 * BattleScript_BerryConfuseHealRet's `seteffectprimary` and `removeitem BS_TARGET` act
 * on the move's target, not on the eater. runMoveEnd and turn.ts's future-attack site
 * always pass it; a direct call without it cannot answer the flavor-confusion branch
 * and reports that instead.
 */
export function applyMoveEndItemEffectsAll(
  state: BattleState,
  deps: TurnLoopDeps,
  unmodelled: string[],
  context?: { attackerId: number; targetId: number; moveId: string },
): { statChanges: StatChangeOutcome[] } {
  const statChanges: StatChangeOutcome[] = []
  for (let bId = 0; bId < state.battlersCount; bId++) {
    const battler = state.battlers[bId]
    if (!battler || battler.mon.hp === 0) continue
    const holdEffect = deps.grounding.holdEffectOf(bId)
    if (!holdEffect) continue
    const itemData = battler.mon.itemId ? deps.dataContext.item(battler.mon.itemId) : null

    // White Herb, battle_util.c:6007-6021
    if (holdEffect === 'HOLD_EFFECT_RESTORE_STATS') {
      if (!isUnnerveAbilityOnOpposingSide(state, bId, deps.dataContext)) {
        let restored = false
        for (let s = 0; s < 7; s++) {
          if (battler.mon.statStages[s] < DEFAULT_STAT_STAGE) {
            const diff = DEFAULT_STAT_STAGE - battler.mon.statStages[s]
            battler.mon.statStages[s] = DEFAULT_STAT_STAGE
            statChanges.push({ battlerId: bId, stat: s, change: diff })
            restored = true
          }
        }
        if (restored) {
          battler.mon.itemId = null
        }
      }
      continue
    }

    // Lum Berry / Status-curing items, battle_util.c:5925-6005. The C tests `status1 & STATUS1_ANY`
    // (:5976) -- which deliberately excludes STATUS1_TOXIC_COUNTER (:119-120) -- and clears
    // STATUS2_NIGHTMARE only inside its own `status1 & STATUS1_SLEEP` branch (:5981-5984), so a
    // paralysis/burn cure leaves a stale Nightmare bit alone. It then emits SetMonData for the
    // party mon's status1 (:6027-6028), so the party slot must be cleared too.
    if (holdEffect === 'HOLD_EFFECT_CURE_STATUS') {
      if (
        (hasFlag(battler.mon.status1, STATUS1_ANY) || hasFlag(battler.mon.status2, STATUS2_CONFUSION)) &&
        !isUnnerveAbilityOnOpposingSide(state, bId, deps.dataContext)
      ) {
        if (hasFlag(battler.mon.status1, STATUS1_SLEEP)) {
          battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_NIGHTMARE)
        }
        battler.mon.status1 = 0
        battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_CONFUSION)
        battler.mon.itemId = null
        const partySlot = state.sides[bId & 1].party[battler.partyIndex]
        if (partySlot) partySlot.status1 = 0
      }
      continue
    }
    if (holdEffect === 'HOLD_EFFECT_CURE_PAR' && hasFlag(battler.mon.status1, STATUS1_PARALYSIS) && !isUnnerveAbilityOnOpposingSide(state, bId, deps.dataContext)) {
      battler.mon.status1 = clearFlag(battler.mon.status1, STATUS1_PARALYSIS)
      battler.mon.itemId = null
      continue
    }
    if (holdEffect === 'HOLD_EFFECT_CURE_PSN' && hasFlag(battler.mon.status1, STATUS1_POISON_ANY) && !isUnnerveAbilityOnOpposingSide(state, bId, deps.dataContext)) {
      battler.mon.status1 = clearFlag(battler.mon.status1, STATUS1_POISON_ANY)
      battler.mon.itemId = null
      continue
    }
    if (holdEffect === 'HOLD_EFFECT_CURE_BRN' && hasFlag(battler.mon.status1, STATUS1_BURN) && !isUnnerveAbilityOnOpposingSide(state, bId, deps.dataContext)) {
      battler.mon.status1 = clearFlag(battler.mon.status1, STATUS1_BURN)
      battler.mon.itemId = null
      continue
    }
    if (holdEffect === 'HOLD_EFFECT_CURE_FRZ' && (hasFlag(battler.mon.status1, STATUS1_FREEZE) || hasFlag(battler.mon.status1, STATUS1_FROSTBITE)) && !isUnnerveAbilityOnOpposingSide(state, bId, deps.dataContext)) {
      battler.mon.status1 = clearFlag(battler.mon.status1, STATUS1_FREEZE | STATUS1_FROSTBITE)
      battler.mon.itemId = null
      continue
    }
    if (holdEffect === 'HOLD_EFFECT_CURE_SLP' && hasFlag(battler.mon.status1, STATUS1_SLEEP) && !isUnnerveAbilityOnOpposingSide(state, bId, deps.dataContext)) {
      battler.mon.status1 = 0
      battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_NIGHTMARE)
      battler.mon.itemId = null
      continue
    }
    if (holdEffect === 'HOLD_EFFECT_CURE_CONFUSION' && hasFlag(battler.mon.status2, STATUS2_CONFUSION) && !isUnnerveAbilityOnOpposingSide(state, bId, deps.dataContext)) {
      battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_CONFUSION)
      battler.mon.itemId = null
      continue
    }

    // Sitrus Berry, battle_util.c:5889-5891, 5311-5333
    if (holdEffect === 'HOLD_EFFECT_RESTORE_PCT_HP') {
      if (
        battler.mon.hp <= Math.floor(battler.mon.maxHp / 2) &&
        !isUnnerveAbilityOnOpposingSide(state, bId, deps.dataContext) &&
        canBattlerHeal(state, bId, battler, unmodelled, deps.dataContext)
      ) {
        const pct = itemData?.holdEffectStrength ?? 25
        // ItemHealHp (battle_util.c:5311-5320): gBattleMoveDamage = maxHP * param / 100, with NO minimum --
        // a maxHp < 4 Sitrus heals 0 and is still consumed (BattleScript_ItemHealHP_RemoveItem).
        let heal = Math.floor((battler.mon.maxHp * pct) / 100)
        if (hasRipenEffect(state, bId, deps)) heal *= 2
        battler.mon.hp = Math.min(battler.mon.maxHp, battler.mon.hp + heal)
        syncPartyHp(state, bId)
        battler.mon.itemId = null
      }
      continue
    }

    // Oran Berry / Berry Juice, battle_util.c:5883-5885, 5311-5333
    if (holdEffect === 'HOLD_EFFECT_RESTORE_HP') {
      if (
        battler.mon.hp <= Math.floor(battler.mon.maxHp / 2) &&
        !isUnnerveAbilityOnOpposingSide(state, bId, deps.dataContext) &&
        canBattlerHeal(state, bId, battler, unmodelled, deps.dataContext)
      ) {
        let heal = itemData?.holdEffectStrength ?? 10
        if (hasRipenEffect(state, bId, deps)) heal *= 2
        battler.mon.hp = Math.min(battler.mon.maxHp, battler.mon.hp + heal)
        syncPartyHp(state, bId)
        battler.mon.itemId = null
      }
      continue
    }

    // Confuse berries (Figy, Wiki, Mago, Aguav, Iapapa), battle_util.c:5892-5906, 5167-5193
    if (
      holdEffect === 'HOLD_EFFECT_CONFUSE_SPICY' ||
      holdEffect === 'HOLD_EFFECT_CONFUSE_DRY' ||
      holdEffect === 'HOLD_EFFECT_CONFUSE_SWEET' ||
      holdEffect === 'HOLD_EFFECT_CONFUSE_BITTER' ||
      holdEffect === 'HOLD_EFFECT_CONFUSE_SOUR'
    ) {
      const hasGluttony = battlerHasSimAbility(state, battler, 'ABILITY_GLUTTONY', false, bId, false, deps.dataContext)
      const threshold = Math.floor(battler.mon.maxHp / (hasGluttony ? 2 : 4))
      if (
        battler.mon.hp <= threshold &&
        !isUnnerveAbilityOnOpposingSide(state, bId, deps.dataContext) &&
        canBattlerHeal(state, bId, battler, unmodelled, deps.dataContext)
      ) {
        const param = itemData?.holdEffectStrength ?? 3
        let heal = Math.max(1, Math.floor(battler.mon.maxHp / param))
        if (hasRipenEffect(state, bId, deps)) heal *= 2
        battler.mon.hp = Math.min(battler.mon.maxHp, battler.mon.hp + heal)
        syncPartyHp(state, bId)
        // HealConfuseBerry (battle_util.c:5167-5193) with end2=FALSE here (:5892-5906).
        // The heal itself stays on the eater: gBattleMoveDamage is set from
        // gBattleMons[battlerId] (:5172-5174) and gBattleScripting.battler = battlerId
        // (:5184), which is who the script's healthbarupdate/datahpupdate read.
        // The script chosen by the flavor relation (:5187) then runs:
        //  - disliked (:5181-5186, GetFlavorRelationByNature < 0):
        //    BattleScript_BerryConfuseHealRet (data/battle_scripts_1.s:10986-11005) ends with
        //    `setmoveeffect MOVE_EFFECT_CONFUSION | MOVE_EFFECT_CERTAIN` (:11000),
        //    `seteffectprimary` (:11001) and `removeitem BS_TARGET` (:11002). The move-effect
        //    carries NO MOVE_EFFECT_AFFECTS_USER, so SetMoveEffect sets
        //    gEffectBattler = gBattlerTarget (battle_script_commands.c:2341-2347), and
        //    Cmd_seteffectprimary (:3127-3130) applies it with primary = TRUE; Cmd_removeitem
        //    (:6040-6053) removes the item of GetBattlerForBattleScript(BS_TARGET). This loop
        //    never rebinds gBattlerTarget -- it only sets gBattleScripting.battler /
        //    gActiveBattler to the eater (:6026-6031) -- so both the confusion and the item
        //    removal land on the MOVE'S TARGET, not the eater.
        //  - liked/neutral: BattleScript_ItemHealHP_RemoveItemRet (s:10859-10873) removes
        //    BS_SCRIPTING, i.e. the eater's own berry.
        // (The ITEMEFFECT_BATTLER_MOVE_END caller behind VARIOUS_CONSUME_BERRY sets
        // gBattlerTarget to the eater itself, battle_script_commands.c:8033-8034, which is the
        // eaters-confuses-itself path moveEffects.ts ports and keeps.)
        const flavor = CONFUSE_BERRY_FLAVORS[holdEffect]!
        const relation = (deps.dataContext.natureFlavorRelation ?? flavorRelationByNature)(battler.mon.nature, flavor)
        if (relation < 0) {
          if (!context) {
            // Without the triggering move / attacker / target (a direct call with no context)
            // the script cannot be run at all: SetMoveEffect reads gCurrentMove and
            // gBattlerAttacker, and removeitem reads gBattlerTarget. Report instead of
            // silently dropping the confusion; the eater's berry is still consumed below so
            // this partial call does not leave a berry that already healed.
            unmodelled.push(
              `battler ${bId}: HealConfuseBerry's confusion (BattleScript_BerryConfuseHealRet, data/battle_scripts_1.s:11000-11002) needs the triggering move and target, but applyMoveEndItemEffectsAll was called without a context`,
            )
            battler.mon.itemId = null
          } else {
            // `setmoveeffect MOVE_EFFECT_CONFUSION | MOVE_EFFECT_CERTAIN` + `seteffectprimary`
            // (s:11000-11001): setmoveeffect only STORES the value, and Cmd_seteffectprimary
            // calls `SetMoveEffect(TRUE, 0)` (battle_script_commands.c:3127-3130). SetMoveEffect
            // clears CERTAIN on entry (:2346) without reading it -- the read lives in
            // Cmd_seteffectwithchance (:3107) -- so the volatile applies with primary = TRUE,
            // which is what makes Shield Dust / Covert Cloak (:2348-2350) and Safeguard
            // (:2352-2354), both gated on `!primary`, skip it. gEffectBattler is gBattlerTarget
            // (:2341-2347); this loop never rebinds it, so that is the move's target.
            applyPrimaryStatusEffect(
              state,
              context.attackerId,
              context.targetId,
              MOVE_EFFECT_CONFUSION | MOVE_EFFECT_CERTAIN,
              context.moveId,
              { dataContext: deps.dataContext, grounding: deps.grounding },
              unmodelled,
              true,
              true,
            )
            // `removeitem BS_TARGET` (s:11002) -> Cmd_removeitem removes from gBattlerTarget
            // (:6040-6053). The eater's berry is NOT removed on this path.
            const targetBattler = state.battlers[context.targetId]
            if (targetBattler) targetBattler.mon.itemId = null
          }
        } else {
          // BattleScript_ItemHealHP_RemoveItemRet's `removeitem BS_SCRIPTING` (s:10870).
          battler.mon.itemId = null
        }
      }
      continue
    }

    // Pinch stat berries (Salac, Liechi, Ganlon, Petaya, Apicot), battle_util.c:5907-5921, 5195-5215
    if (
      holdEffect === 'HOLD_EFFECT_SPEED_UP' ||
      holdEffect === 'HOLD_EFFECT_ATTACK_UP' ||
      holdEffect === 'HOLD_EFFECT_DEFENSE_UP' ||
      holdEffect === 'HOLD_EFFECT_SP_ATTACK_UP' ||
      holdEffect === 'HOLD_EFFECT_SP_DEFENSE_UP'
    ) {
      const statId =
        holdEffect === 'HOLD_EFFECT_ATTACK_UP'
          ? STAT_ATK
          : holdEffect === 'HOLD_EFFECT_DEFENSE_UP'
            ? STAT_DEF
            : holdEffect === 'HOLD_EFFECT_SPEED_UP'
              ? STAT_SPEED
              : holdEffect === 'HOLD_EFFECT_SP_ATTACK_UP'
                ? STAT_SPATK
                : STAT_SPDEF
      const hasGluttony = battlerHasSimAbility(state, battler, 'ABILITY_GLUTTONY', false, bId, false, deps.dataContext)
      const threshold = Math.floor(battler.mon.maxHp / (hasGluttony ? 2 : 4))
      if (
        battler.mon.hp <= threshold &&
        !isUnnerveAbilityOnOpposingSide(state, bId, deps.dataContext) &&
        canRaiseStat(state, bId, statId, deps.dataContext)
      ) {
        const boost = hasRipenEffect(state, bId, deps) ? 2 : 1
        const res = changeStatBuffs(
          state,
          bId,
          bId,
          bId,
          boost,
          statId,
          STAT_BUFF_ALLOW_PTR,
          false,
          { dataContext: deps.dataContext, grounding: deps.grounding },
          unmodelled,
        )
        if (res.delta !== 0) {
          statChanges.push({ battlerId: bId, stat: statId, change: res.delta })
        }
        battler.mon.itemId = null
      }
      continue
    }
  }
  return { statChanges }
}

export interface MoveEndOutcome {
  attackerDamage: number | null
  statChanges: StatChangeOutcome[] | null
  statusApplied: StatusAppliedOutcome | null
}

/**
 * ABILITYEFFECT_IMMUNITY's status pick, battle_util.c:4508-4524. ONE status by
 * fixed priority: poison-any, bleed, burn, frostbite, sleep, paralysis,
 * confusion, infatuation, restricting (taunt/disable/encore timer or
 * STATUS2_TORMENT). STATUS1_FREEZE is deliberately absent -- the C's list does
 * not test it either.
 */
function pickImmunityStatus(battler: BattlerState): number {
  if (hasFlag(battler.mon.status1, STATUS1_POISON_ANY)) return CHECK_POISON
  if (hasFlag(battler.mon.status1, STATUS1_BLEED)) return CHECK_BLEED
  if (hasFlag(battler.mon.status1, STATUS1_BURN)) return CHECK_BURN
  if (hasFlag(battler.mon.status1, STATUS1_FROSTBITE)) return CHECK_FROSTBITE
  if (hasFlag(battler.mon.status1, STATUS1_SLEEP)) return CHECK_SLEEP
  if (hasFlag(battler.mon.status1, STATUS1_PARALYSIS)) return CHECK_PARALYSIS
  if (hasFlag(battler.mon.status2, STATUS2_CONFUSION)) return CHECK_CONFUSION
  if (hasFlag(battler.mon.status2, STATUS2_INFATUATION)) return CHECK_INFATUATE
  if (
    battler.volatiles.tauntTimer ||
    battler.volatiles.disableTimer ||
    battler.volatiles.encoreTimer ||
    hasFlag(battler.mon.status2, STATUS2_TORMENT)
  ) {
    return CHECK_RESTRICTING
  }
  return CHECK_NONE
}

/**
 * The cure half of ABILITYEFFECT_IMMUNITY, battle_util.c:4585-4609 (the `effect`
 * switch): status1 -> 0 (also written back to the party, matching
 * AbilityHealMonStatus), confusion/infatuation cleared from status2, and the
 * restricting timers + STATUS2_TORMENT zeroed.
 */
function cureStatusForImmunity(state: BattleState, battlerId: number, battler: BattlerState, status: number): void {
  switch (status) {
    case CHECK_CONFUSION:
      battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_CONFUSION)
      break
    case CHECK_INFATUATE:
      battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_INFATUATION)
      break
    case CHECK_RESTRICTING:
      battler.volatiles.tauntTimer = 0
      battler.volatiles.disableTimer = 0
      battler.volatiles.encoreTimer = 0
      battler.mon.status2 = clearFlag(battler.mon.status2, STATUS2_TORMENT)
      break
    default:
      // Every remaining picked value is a status1 condition.
      battler.mon.status1 = 0
      {
        const partySlot = state.sides[battlerId & 1].party[battler.partyIndex]
        if (partySlot) partySlot.status1 = 0
      }
      break
  }
}

/**
 * Cmd_moveend state machine ladder, src/battle_script_commands.c:4309-4968.
 * Walks cases 0 through 30 in numerical C enum order.
 */
export function runMoveEnd(ctx: MoveEndContext): MoveEndOutcome {
  const { state, attackerId, targetId, moveId, targetDamage, hpDealt, deps, unmodelled, fainted } = ctx
  const chosenMoveId = ctx.chosenMoveId ?? moveId
  const attacker = state.battlers[attackerId]
  const target = state.battlers[targetId]
  const moveData = deps.dataContext.move(moveId)

  let totalAttackerDamage = 0
  let hadAttackerDamage = false
  const statChanges: StatChangeOutcome[] = []
  let statusApplied: StatusAppliedOutcome | null = null

  // TARGET_TURN_DAMAGED (battle.h:750), read at MOVEEND_MOVE_EFFECTS2_ON_EACH by Knock Off. Captured before Case 16
  // clears STATUS2_SUBSTITUTE: a Substitute that absorbed the hit leaves physicalDmg / specialDmg at zero
  // (Cmd_datahpupdate :1877-1892).
  const subAbsorbedHit =
    !!target &&
    hasFlag(target.mon.status2, STATUS2_SUBSTITUTE) &&
    doesSubstituteBlockMove(state, attackerId, targetId, moveId, { dataContext: deps.dataContext, grounding: deps.grounding }, [])
  const targetTurnDamaged = hpDealt > 0 && !subAbsorbedHit
  // gBattleStruct->changedItems: items parked at MOVEEND_MOVE_EFFECTS2_ON_EACH and handed over at MOVEEND_CHANGED_ITEMS.
  // A spread action passes one shared map so a steal parked on an early pass is handed over by the single tail (:4656-4665).
  const changedItems = ctx.changedItems ?? new Map<number, string>()

  const part = ctx.part ?? 'FULL'
  const isNoEffect = ctx.noEffect ?? !(hpDealt > 0 || targetDamage > 0 || targetTurnDamaged)

  // Cases 0-18 (see MoveEndContext.part). The block is not re-indented so the single-hit diff stays readable.
  // 'SPREAD_TAIL' skips them: case 21 already ran them once per target (:4809 resets moveendState, :4812 re-enters the script).
  if (part !== 'SECOND' && part !== 'SPREAD_TAIL') {
  // BattleScript_MoveEndTryFaintTarget -> BattleScript_FaintTarget -> onfaintedbyattacker
  // (battle_scripts_1.s:2881-2882, 6911-6912), which runs before moveendall.
  if (target && target.mon.hp === 0 && fainted.includes(targetId)) {
    statChanges.push(
      ...dispatchOnBattlerFaints({
        state,
        faintedId: targetId,
        attackerId,
        targetId,
        byAttacker: true,
        moveId,
        moveData,
        targetDamage,
        deps,
        unmodelled,
      }),
    )
  }

  // battle_script_commands.c:4330 -- ABILITYEFFECT_REACTIVE at start of Cmd_moveend
  runReactiveAbilityEffects(state, deps, unmodelled, statChanges)

  // Case 0: MOVEEND_SUM_DAMAGE (:4334-4342)
  // Target damage already accumulated in targetDamage.

  // Case 1: MOVEEND_PROTECT_LIKE_EFFECT (:4343-4433)
  const protectResult = handleProtectLikeMoveEnd(state, attackerId, targetId, moveId, deps, unmodelled)
  if (protectResult.statChanges) {
    statChanges.push(...protectResult.statChanges)
  }
  if (protectResult.statusApplied) {
    statusApplied = protectResult.statusApplied
  }

  // Case 2: MOVEEND_RAGE (:4434-4443)
  // Rage check: target has STATUS2_RAGE, is alive, took damage. STATUS2_RAGE is not in state.ts.

  // Case 3: MOVEEND_SYNCHRONIZE_TARGET (:4523-4526)
  if (target && target.mon.hp > 0 && statusApplied?.battlerId === targetId) {
    if (battlerHasAbility(target.mon.abilities, 'ABILITY_SYNCHRONIZE', () => false)) {
      unmodelled.push('move-end Synchronize (ABILITY_SYNCHRONIZE) is not modelled yet')
    }
  }

  // Case 4: MOVEEND_DANCER (:4854-4879)
  // Same confusion guard as Case 5 (`REQUIRE_NOT(!gProcessingExtraAttacks &&
  // gRoundStructs[gBattlerAttacker].confusionSelfDmg)`); a skipped move (MOVE_RESULT_NO_EFFECT) copies nothing.
  if (!(!state.processingExtraAttacks && attacker?.round.confusionSelfDmg)) {
    runMoveEndDancer(state, attackerId, targetId, moveId, moveData, isNoEffect, deps, unmodelled)
  }

  // Case 5: MOVEEND_ABILITIES (:4527-4531)
  // Target contact/move-end abilities (Rough Skin, Static, Flame Body, Poison Point, Effect Spore, Gooey).
  // The C call site gates only on confusion self-damage (REQUIRE_NOT(!gProcessingExtraAttacks &&
  // gRoundStructs[gBattlerAttacker].confusionSelfDmg), :4529) -- AbilityBattleEffects(ABILITYEFFECT_MOVE_END)
  // (:4485-4489) then runs HandleDefenderAbility (:9050-9084) for every slot with no damage gate, so each
  // hook below carries its own ShouldApplyOnHitEffect / DidMoveHit check. The confusionSelfDmg half is
  // structural here (CANCELLER_CONFUSED returns before the ladder, turn.ts:2316-2351) but kept, like the
  // identical guard in applyMoveEndChoiceMove.
  if (target && !(!state.processingExtraAttacks && attacker?.round.confusionSelfDmg)) {
    const defAbResult = dispatchMoveEndDefenderAbilities({
      state,
      attackerId,
      targetId,
      moveId,
      chosenMoveId,
      moveData,
      targetDamage,
      hpDealt,
      storedBattleMoveDamage: ctx.storedBattleMoveDamage,
      isCriticalHit: ctx.isCriticalHit ?? false,
      deps,
      unmodelled,
      fainted,
    })
    if (defAbResult.attackerDamage > 0) {
      totalAttackerDamage += defAbResult.attackerDamage
      hadAttackerDamage = true
    }
    if (defAbResult.statChanges.length > 0) {
      statChanges.push(...defAbResult.statChanges)
    }
    if (defAbResult.statusApplied && !statusApplied) {
      statusApplied = defAbResult.statusApplied
    }
  }

  // Case 6: MOVEEND_ABILITIES_ATTACKER (:4532-4536)
  // Attacker contact/move-end abilities
  if (attacker) {
    const atkAbResult = dispatchMoveEndAttackerAbilities({
      state,
      attackerId,
      targetId,
      moveId,
      moveData,
      targetDamage,
      hpDealt,
      storedBattleMoveDamage: ctx.storedBattleMoveDamage,
      isCriticalHit: ctx.isCriticalHit ?? false,
      targetHasActedThisTurn: ctx.targetHasActedThisTurn,
      noEffect: isNoEffect,
      resolvedMoveType: ctx.resolvedMoveType,
      deps,
      unmodelled,
      fainted,
    })
    if (atkAbResult.attackerDamage > 0) {
      totalAttackerDamage += atkAbResult.attackerDamage
      hadAttackerDamage = true
    }
    if (atkAbResult.statChanges.length > 0) {
      statChanges.push(...atkAbResult.statChanges)
    }
    if (atkAbResult.statusApplied && !statusApplied) {
      statusApplied = atkAbResult.statusApplied
    }
  }

  // Case 7: MOVEEND_STATUS_IMMUNITY_ABILITIES (:4537-4542)
  // AbilityBattleEffects(ABILITYEFFECT_IMMUNITY) re-checks every battler's
  // status and lets a `removesStatusOnImmunity` ability cure it
  // (battle_util.c:4505-4609). The caller only increments moveendState when the
  // call returns 0, and the body returns immediately after a cure, so each
  // re-entry restarts the scan at battler 0. Mirror both: one status per pass,
  // then loop again until a full pass cures nothing.
  {
    const statusDeps: StatusDeps = { dataContext: deps.dataContext, grounding: deps.grounding }
    for (;;) {
      let cured = false
      for (let bId = 0; bId < state.battlersCount; bId++) {
        const battler = state.battlers[bId]
        if (!battler) continue
        const status = pickImmunityStatus(battler)
        if (status === CHECK_NONE) continue
        const ability = findCureOnImmunityAbility(state, bId, status, statusDeps)
        if (ability === null) continue
        cureStatusForImmunity(state, bId, battler, status)
        cured = true
        break // `return effect` in the C: caller re-runs this case from battler 0
      }
      if (!cured) break
    }
  }

  // Case 8: MOVEEND_SYNCHRONIZE_ATTACKER (:4543-4546)
  // Attacker synchronize.

  // Case 9: MOVEEND_CHOICE_MOVE (:4547-4568)
  // Choice lock updates run in runMoveEndBookkeeping (applyMoveEndChoiceMove), the shared point every
  // move-end path reaches; no case between 9 and 17 touches choicedMove or the moveset.

  // Case 10: MOVEEND_ATTACKER_INVISIBLE (:4677-4686)
  // Semi-invulnerable sprite invisibility (visual only).

  // Case 11: MOVEEND_ATTACKER_VISIBLE (:4687-4701)
  // Semi-invulnerable sprite visibility (visual only).

  // Case 12: MOVEEND_TARGET_VISIBLE (:4702-4713)
  // Target sprite visibility (visual only).

  // Case 13: MOVEEND_ITEM_EFFECTS_TARGET (:4569-4572, :6126-6250)
  if (target && !isNoEffect) {
    const targetHoldEffect = deps.grounding.holdEffectOf(targetId)
    if (targetHoldEffect === 'HOLD_EFFECT_ROCKY_HELMET') {
      if (targetTurnDamaged && attacker && attacker.mon.hp > 0) {
        const attackerHoldEffect = deps.grounding.holdEffectOf(attackerId)
        if (isMoveMakingContact(moveData, attacker, attackerHoldEffect) && !isMagicGuardProtected(state, attacker, deps.dataContext)) {
          const helmetDmg = Math.max(1, Math.floor(attacker.mon.maxHp / 6))
          applyDamage(state, attackerId, helmetDmg, fainted, deps, undefined, false, false, unmodelled)
          totalAttackerDamage += helmetDmg
          hadAttackerDamage = true
        }
      }
    } else if (targetHoldEffect === 'HOLD_EFFECT_AIR_BALLOON') {
      // Air Balloon pops when holder is damaged by an attack (:6154-6159, battle_scripts_1.s:10912-10916)
      if (attackerId !== targetId && targetTurnDamaged) {
        target.mon.itemId = null
      }
    } else if (targetHoldEffect === 'HOLD_EFFECT_WEAKNESS_POLICY') {
      // Weakness Policy raises Atk and SpAtk by 2 when hit super-effectively (:6171-6176, battle_scripts_1.s:7576-7600)
      if (
        target.mon.hp > 0 &&
        targetTurnDamaged &&
        ctx.isSuperEffective &&
        !isUnnerveAbilityOnOpposingSide(state, targetId, deps.dataContext)
      ) {
        const canBoostAtk = canRaiseStat(state, targetId, STAT_ATK, deps.dataContext)
        const canBoostSpAtk = canRaiseStat(state, targetId, STAT_SPATK, deps.dataContext)
        if (canBoostAtk || canBoostSpAtk) {
          const atkRes = changeStatBuffs(
            state,
            targetId,
            targetId,
            targetId,
            2,
            STAT_ATK,
            STAT_BUFF_ALLOW_PTR,
            false,
            { dataContext: deps.dataContext, grounding: deps.grounding },
            unmodelled,
            moveId,
          )
          const spAtkRes = changeStatBuffs(
            state,
            targetId,
            targetId,
            targetId,
            2,
            STAT_SPATK,
            STAT_BUFF_ALLOW_PTR,
            false,
            { dataContext: deps.dataContext, grounding: deps.grounding },
            unmodelled,
            moveId,
          )
          if (atkRes.delta !== 0) {
            statChanges.push({ battlerId: targetId, stat: STAT_ATK, change: atkRes.delta })
          }
          if (spAtkRes.delta !== 0) {
            statChanges.push({ battlerId: targetId, stat: STAT_SPATK, change: spAtkRes.delta })
          }
          target.mon.itemId = null
        }
      }
    } else if (targetHoldEffect && TARGET_ITEM_EFFECTS.has(targetHoldEffect)) {
      unmodelled.push(`move-end target hold effect ${targetHoldEffect} is not modelled yet`)
    }
  }

  // Case 14: MOVEEND_ITEM_EFFECTS_ALL (:4666-4671)
  // Item effects for all battlers: White Herb, Lum/status berries, Sitrus, Oran, pinch berries.
  const itemOutcome = applyMoveEndItemEffectsAll(state, deps, unmodelled, { attackerId, targetId, moveId })
  if (itemOutcome.statChanges.length > 0) {
    statChanges.push(...itemOutcome.statChanges)
  }

  // Case 15: MOVEEND_KINGSROCK (:4672-4676)
  if (attacker && target && deps.grounding.holdEffectOf(attackerId) === 'HOLD_EFFECT_FLINCH') {
    applyKingsRock(state, attackerId, targetId, moveId, moveData, targetDamage, targetTurnDamaged, deps, unmodelled)
  }

  // Case 16: MOVEEND_SUBSTITUTE (:4714-4722)
  for (const b of state.battlers) {
    if (b && b.volatiles.substituteHp === 0 && hasFlag(b.mon.status2, STATUS2_SUBSTITUTE)) {
      b.mon.status2 = clearFlag(b.mon.status2, STATUS2_SUBSTITUTE)
      b.volatiles.substituteDestroyedThisTurn = true
    }
  }

  // Cases 17, 18, 30: MOVEEND_UPDATE_LAST_MOVES (:4723-4772), MOVEEND_MIRROR_MOVE (:4773-4781), MOVEEND_CLEAR_BITS (:4934-4957)
  runMoveEndBookkeeping({
    state,
    attackerId,
    targetId,
    currentMoveId: moveId,
    chosenMoveId,
    deps,
    noEffect: isNoEffect,
    moveFailed: isNoEffect,
    obeys: true,
    fainted,
    clearBits: false,
    // runMoveEnd records at the real case-21 slot below; this call is only cases 17/18 and must not
    // duplicate it (FIRST and SPREAD_PASS slices return before case 21 themselves).
    recordLastUsedMove: false,
    // Live array: the Blunder Policy case now consumes the item through consumeHeldItem, which can
    // push Greedy / Power of Alchemy notes.
    unmodelled,
  })

  }

  // Case 19: MOVEEND_MULTIHIT_MOVE (:4880-4921) is the boundary between the two halves; the per-hit loop itself is turn.ts's.
  if (part === 'FIRST') {
    return {
      attackerDamage: hadAttackerDamage ? totalAttackerDamage : null,
      statChanges: statChanges.length > 0 ? statChanges : null,
      statusApplied,
    }
  }

  // Case 20: MOVEEND_MOVE_EFFECTS2_ON_EACH (:4573-4632). Runs on EVERY target pass -- the C reads and clears
  // gBattleStruct->moveEffect2 at the top of the case (:4576-4577), once per scripted pass. Only the tail skips it, because
  // case 27 hands over whatever it parked. The block is not re-indented, as above.
  if (part !== 'SPREAD_TAIL') {
  switch (ctx.moveEffect2) {
    case 'MOVE_EFFECT_STEAL_ITEM':
      applyStealItem(state, attackerId, targetId, targetTurnDamaged, deps, unmodelled, changedItems)
      break
    case 'MOVE_EFFECT_KNOCK_OFF':
      applyKnockOff(state, attackerId, targetId, targetTurnDamaged, deps, unmodelled)
      break
    case 'MOVE_EFFECT_BUG_BITE':
      applyBugBite(state, attackerId, targetId, moveId, deps, unmodelled, statChanges)
      break
    case 'MOVE_EFFECT_SMACK_DOWN':
      applySmackDown(state, attackerId, targetId, deps)
      break
    case 'MOVE_EFFECT_REMOVE_STATUS':
      // C: battle_script_commands.c:4606-4625
      if (target && target.mon.hp > 0 && targetTurnDamaged) {
        let statusToClear = 0
        if (typeof moveData?.argumentInt === 'number' && moveData.argumentInt > 0) {
          statusToClear = moveData.argumentInt
        } else if (moveData?.argument && typeof moveData.argument === 'object') {
          if ('value' in moveData.argument && typeof moveData.argument.value === 'number') {
            statusToClear = moveData.argument.value
          } else if ('status' in moveData.argument && typeof moveData.argument.status === 'number') {
            statusToClear = moveData.argument.status
          }
        }
        if (statusToClear === 0) {
          if (moveData?.effect === 'EFFECT_SPARKLING_ARIA') {
            statusToClear = STATUS1_BURN
          } else if (moveData?.effect === 'EFFECT_WAKE_UP_SLAP') {
            statusToClear = STATUS1_SLEEP
          } else if (moveData?.effect === 'EFFECT_SMELLING_SALTS') {
            statusToClear = STATUS1_PARALYSIS
          }
        }
        if (statusToClear !== 0 && hasFlag(target.mon.status1, statusToClear)) {
          target.mon.status1 = clearFlag(target.mon.status1, statusToClear)
        }
      }
      break
  }
  }

  // Case 21: MOVEEND_NEXT_TARGET (:4782-4822)
  // The double-battle second-target loop is not part of this ladder: the C's case resets
  // moveendState and re-enters the whole effect script, so the sim implements it in
  // turn.ts's executeAction, around the runMovePipeline call ("MOVEEND_NEXT_TARGET").
  // The per-target passes are recorded on ActionOutcome.targets; the primary outcome
  // fields stay the first target's.
  //
  // That re-entry is why cases 22-30 never run on a pass that still has a target: :4809
  // sets moveendState = 0 and :4814 returns into the effect script. Only the pass after
  // which no further target exists falls through (:4815-4818) to them. A spread pass
  // therefore stops here; turn.ts runs cases 22-30 once, as 'SPREAD_TAIL'.
  if (part === 'SPREAD_PASS') {
    return {
      attackerDamage: hadAttackerDamage ? totalAttackerDamage : null,
      statChanges: statChanges.length > 0 ? statChanges : null,
      statusApplied,
    }
  }

  // RecordLastUsedMoveBy(gBattlerAttacker, gCurrentMove) -- battle_script_commands.c:4820,
  // the last statement of case MOVEEND_NEXT_TARGET. Every pass that still had a second
  // target returned above (SPREAD_PASS), so this is the action's single record, and
  // 'FIRST' (a multi-hit pass that is not the last) returned at case 19 before it too.
  // The ring buffer this fills is what FindMoveUsedXTurnsAgo reads (battle_ai_util.c:2141).
  recordLastUsedMoveBy(state, attackerId, moveId)

  // Case 22: MOVEEND_MOVE_EFFECTS2 (:4633-4655)
  if (ctx.moveEffect2 === 'MOVE_EFFECT_BURN_UP') {
    // C: battle_script_commands.c:4640-4643, battle_scripts_1.s:873-877 (VARIOUS_LOSE_TYPE :7620-7639)
    if (attacker && attacker.mon.hp > 0 && moveData?.type) {
      const moveType = moveData.type.startsWith('TYPE_') ? moveData.type.slice(5) : moveData.type
      loseCurrentMoveType(attacker, moveType)
    }
  } else if (ctx.moveEffect2 === 'MOVE_EFFECT_SCALE_SHOT' || ctx.moveEffect2 === 'MOVE_EFFECT_WYRM_WIND') {
    // C: battle_script_commands.c:4644-4651 -> BattleScript_MoveEffectScaleShot / _WyrmWind (data/battle_scripts_1.s:195-208):
    // `setmoveeffect X_MINUS_1 | AFFECTS_USER | CERTAIN; seteffectsecondary; setmoveeffect SPD_PLUS_1 | AFFECTS_USER;
    // seteffectsecondary`. seteffectsecondary is SetMoveEffect(FALSE, 0) (:3132-3135), which draws no chance but still stops at
    // TestSheerForceFlag (:2361) and a fainted effect battler (:2364-2383); the user is the effect battler, so the Shield Dust,
    // Safeguard and Substitute gates do not apply. The stat calls are the ones SetMoveEffect makes for MOVE_EFFECT_*_MINUS_1 /
    // _PLUS_1 (:2751-2781) with affectsUser | STAT_BUFF_UPDATE_MOVE_EFFECT.
    const dropStat = ctx.moveEffect2 === 'MOVE_EFFECT_SCALE_SHOT' ? STAT_DEF : STAT_SPDEF
    if (
      attacker &&
      attacker.mon.hp > 0 &&
      !testSheerForceFlag(state, attackerId, moveId, { dataContext: deps.dataContext, grounding: deps.grounding })
    ) {
      for (const [delta, stat] of [[-1, dropStat], [1, STAT_SPEED]] as const) {
        const res = changeStatBuffsImplicit(
          state,
          attackerId,
          targetId,
          delta,
          stat,
          MOVE_EFFECT_AFFECTS_USER | STAT_BUFF_UPDATE_MOVE_EFFECT,
          delta < 0,
          deps,
          unmodelled,
          moveId,
        )
        if (res.delta !== 0) statChanges.push({ battlerId: attackerId, stat, change: res.delta })
      }
    }
  } else if (moveData?.effect && MOVE_EFFECTS2.has(moveData.effect)) {
    unmodelled.push(`move-end effect ${moveData.effect} is not modelled yet`)
  }

  // Case 23: MOVEEND_RECOIL (:4457-4517) -- recoil is a fraction of savedDmg (HP actually dealt).
  // Struggle's Magic Guard / noRecoil bypass (:4467) covers the GetRecoilFraction recoil
  // (:4474-4475) and the onRecoil hooks below (:4482-4490); for Struggle the former is zero
  // because EFFECT_RECOIL_HP_25 has no recoilFraction in moveBehaviors (its quarter-HP cost is
  // the move's own script effect), so only the onRecoil half applies.
  // :4462 REQUIRE_NOT(gMoveResultFlags & MOVE_RESULT_NO_EFFECT) and :4463 REQUIRE_NOT(HITMARKER_UNABLE_TO_USE_MOVE):
  // the flags belong to the LAST pass of a spread action (MoveValuesCleanUp only runs before a re-entry, :4810), so a final
  // pass that missed, was protected (:1204 sets MISSED) or could not move still blocks recoil even when earlier passes
  // dealt damage. The per-hit path keeps its hpDealt-only approximation, so multi-hit stays bit-identical.
  if (moveData?.split !== 'STATUS' && hpDealt > 0 && attacker && attacker.mon.hp > 0 && !(part === 'SPREAD_TAIL' && isNoEffect)) {
    const struggle = moveId === 'MOVE_STRUGGLE'
    if (struggle || (!isMagicGuardProtected(state, attacker, deps.dataContext) && !battlerHasNoRecoil(attacker))) {
      const fraction = getRecoilFraction(moveData?.effect, deps.moveBehaviors, moveData?.customBehavior)
      const fractionDmg = fraction > 0 ? Math.max(1, Math.floor(hpDealt / fraction)) : 0

      // ON_ABILITY's onRecoil (:4482-4490) runs for each unsuppressed holder; a hook returns
      // 0 when its type check fails, and the C's `gBattleMoveDamage += damage` accumulates
      // every hook that answers.
      const onRecoilHolders: string[] = []
      for (const { abilityId } of getBattlerAbilitySlotsReverse(attacker.mon.abilities)) {
        if (!ON_RECOIL_ABILITIES.includes(abilityId)) continue
        if (isSimAbilitySuppressed(state, attacker, abilityId, false, attackerId, false, deps.dataContext)) {
          continue
        }
        onRecoilHolders.push(abilityId)
      }

      // GET_MOVE_TYPE (:4328) reads the stored dynamicMoveType, not the declared type. Use the
      // type the damage step reported; resolve again only for a hook that type-checks when no
      // damage step reported one (absorb/miss), so a plain hit builds no scenario here.
      let effectiveType: string | null = null
      if (onRecoilHolders.some((abilityId) => ON_RECOIL_TYPES[abilityId] !== null)) {
        effectiveType = resolveMoveEndEffectiveType(state, attackerId, targetId, moveId, moveData, deps, unmodelled, ctx.resolvedMoveType)
      }

      let onRecoilDmg = 0
      for (const abilityId of onRecoilHolders) {
        const types = ON_RECOIL_TYPES[abilityId]
        if (types !== null && (effectiveType === null || !types.includes(effectiveType))) continue
        onRecoilDmg += Math.max(1, Math.floor(hpDealt / ON_RECOIL_DIVISORS[abilityId]))
      }

      let recoilDmg = fractionDmg + onRecoilDmg
      // :4492-4506 -- Enraged adds savedDmg / 3 (:4498) to whatever recoil the fraction (:4474-4475)
      // and the onRecoil hooks (:4482-4490) already produced, doubled when an opposing battler has
      // Cosmic Daze (:4499), and the whole sum is floored at 1 (:4500's
      // `max(1, gBattleMoveDamage + damage)`), so a zero savedDmg / 3 still deals 1. Madness
      // Enhancement skips the addition entirely (:4493) -- its `else` (:4502-4504) only queues the
      // popup, which deals no damage. The confusion doubling and the halfRecoil halving below stay
      // after this block, in the C's order (:4510-4513).
      if (
        hasFlag(attacker.mon.status2, STATUS2_ENRAGED) &&
        !battlerHasSimAbility(state, attacker, 'ABILITY_MADNESS_ENHANCEMENT', false, attackerId, false, deps.dataContext)
      ) {
        let enragedDmg = Math.floor(hpDealt / 3)
        if (isAbilityAliveOnOpposingSide(state, attackerId, 'ABILITY_COSMIC_DAZE', deps.dataContext)) enragedDmg *= 2
        recoilDmg = Math.max(1, recoilDmg + enragedDmg)
      }
      if (recoilDmg > 0) {
        if (hasFlag(attacker.mon.status2, STATUS2_CONFUSION) && isAbilityAliveOnOpposingSide(state, attackerId, 'ABILITY_COSMIC_DAZE', deps.dataContext)) {
          recoilDmg *= 2
        }
        if (battlerHasHalfRecoil(attacker)) {
          recoilDmg = Math.max(1, Math.floor(recoilDmg / 2))
        }
        applyDamage(state, attackerId, recoilDmg, fainted, deps, undefined, false, false, unmodelled)
        totalAttackerDamage += recoilDmg
        hadAttackerDamage = true
      }
    }
  }

  // Case 24: MOVEEND_CHARGE (:4922-4933). Factored so the cancelled / blocked-move move-end path
  // (runMoveEndBookkeeping) reaches the same case; GET_MOVE_TYPE's dynamic type is read as the declared type.
  applyMoveEndCharge(state, attackerId, targetId, moveId, deps, unmodelled)

  // Case 25: MOVEEND_ABILITIES_AFTER_RECOIL (:4518-4522)
  // ABILITYEFFECT_AFTER_RECOIL (battle_util.c:4722-4732)
  if (
    attacker &&
    attacker.mon.hp > 0 &&
    targetTurnDamaged &&
    battlerHasSimAbility(state, attacker, 'ABILITY_NOSFERATU', false, attackerId, false, deps.dataContext) &&
    isMoveMakingContact(moveData, attacker, deps.grounding.holdEffectOf(attackerId)) &&
    attacker.mon.hp < attacker.mon.maxHp &&
    canBattlerHeal(state, attackerId, attacker, unmodelled, deps.dataContext)
  ) {
    const heal = Math.max(1, Math.floor(hpDealt / 2))
    attacker.mon.hp = Math.min(attacker.mon.maxHp, attacker.mon.hp + heal)
    syncPartyHp(state, attackerId)
  }

  // Case 26: MOVEEND_LIFEORB_SHELLBELL (:4823-4827, :6066-6124)
  if (attacker && attacker.mon.hp > 0) {
    const atkHoldEffect = deps.grounding.holdEffectOf(attackerId)
    if (atkHoldEffect === 'HOLD_EFFECT_LIFE_ORB') {
      if (targetDamage > 0 && attackerId !== targetId) {
        const sheerForce = testSheerForceFlag(state, attackerId, moveId, {
          dataContext: deps.dataContext,
          grounding: deps.grounding,
        })
        if (!sheerForce && !isMagicGuardProtected(state, attacker, deps.dataContext)) {
          const loDmg = Math.max(1, Math.floor(attacker.mon.maxHp / 10))
          applyDamage(state, attackerId, loDmg, fainted, deps, undefined, false, false, unmodelled)
          totalAttackerDamage += loDmg
          hadAttackerDamage = true
        }
      }
    } else if (atkHoldEffect === 'HOLD_EFFECT_SHELL_BELL') {
      if (targetDamage > 0 && attackerId !== targetId) {
        // REQUIRE chain, battle_util.c:6070-6075; the heal is savedDmg / 4 with the `if (gBattleMoveDamage == 0) = -1`
        // floor (:6080-6081), capped at maxHp by datahpupdate.
        if (
          hpDealt > 0 &&
          attacker.mon.hp < attacker.mon.maxHp &&
          canBattlerHeal(state, attackerId, attacker, unmodelled, deps.dataContext) &&
          !testSheerForceFlag(state, attackerId, moveId, { dataContext: deps.dataContext, grounding: deps.grounding })
        ) {
          const heal = Math.max(1, Math.floor(hpDealt / 4))
          attacker.mon.hp = Math.min(attacker.mon.maxHp, attacker.mon.hp + heal)
          syncPartyHp(state, attackerId)
        }
      }
    } else if (atkHoldEffect === 'HOLD_EFFECT_THROAT_SPRAY') {
      // HOLD_EFFECT_THROAT_SPRAY (:6111-6124), factored into applyThroatSpray so the status-move
      // path (runMoveEndBookkeeping) reaches the same item case. This ladder only runs for damaging
      // moves; the C's targetAffected || damagedMons requirement is satisfied here by the hit terms.
      const hitOrAffected = !isNoEffect || targetTurnDamaged || targetDamage > 0
      applyThroatSpray(state, attackerId, moveId, deps, unmodelled, statChanges, hitOrAffected)
    }
  }

  // Case 27: MOVEEND_CHANGED_ITEMS (:4656-4665)
  // C: for (i = 0; i < gBattlersCount; i++) if (gBattleStruct->changedItems[i] != 0) {
  //      gBattleMons[i].item = gBattleStruct->changedItems[i]; gBattleStruct->changedItems[i] = 0;
  //      gTurnStructs[i].shouldTriggerSwitchItem = FALSE; }
  // One C array, many writers: SetRandomTempBerry parks the held item at script time
  // (abilities.cc:7233-7234, Concoction / Craving), Cud Chew parks it in its end-turn hook
  // (abilities.cc:7201), and Thief steals into it at Case 20. The move-end Map is applied
  // AFTER the per-battler field so the later writer wins, as the single array does: Case 20's
  // steal is always later than any script-time or end-turn park.
  const restoreChangedItem = (battlerId: number, itemId: string): void => {
    const holder = state.battlers[battlerId]
    if (!holder) return
    holder.mon.itemId = itemId
    holder.turn.shouldTriggerSwitchItem = false
  }
  for (let battlerId = 0; battlerId < state.battlersCount; battlerId++) {
    const holder = state.battlers[battlerId]
    const parked = holder?.changedItem
    if (!holder || parked == null || parked === 'ITEM_NONE') continue
    holder.changedItem = null
    restoreChangedItem(battlerId, parked)
  }
  for (const [battlerId, itemId] of changedItems) restoreChangedItem(battlerId, itemId)

  // Case 28: MOVEEND_DEFROST (:4444-4456)
  // Frostbite thaw

  // Case 29: MOVEEND_PICKPOCKET (:4828-4853)
  if (target && targetDamage > 0 && battlerHasAbility(target.mon.abilities, 'ABILITY_PICKPOCKET', () => false)) {
    unmodelled.push('move-end Pickpocket (ABILITY_PICKPOCKET) is not modelled yet')
  }

  // Case 30: MOVEEND_CLEAR_BITS (:4934-4957)
  applyMoveEndClearBits(state, attackerId, targetId, moveId, deps, isNoEffect)

  // Every other faint this action caused (the attacker, from recoil / Rocky Helmet / Rough Skin / Life Orb) goes through
  // BattleScript_FaintAttacker -> onfaintedbyother (battle_scripts_1.s:6892), after moveend.
  for (const faintedId of fainted) {
    if (faintedId === targetId) continue
    statChanges.push(
      ...dispatchOnBattlerFaints({
        state,
        faintedId,
        attackerId,
        targetId,
        byAttacker: false,
        moveId,
        moveData,
        targetDamage,
        deps,
        unmodelled,
      }),
    )
  }

  // Cmd_moveend re-enters after every case that calls a script, and runs ABILITYEFFECT_REACTIVE
  // (battle_script_commands.c:4330) at each entry; this single-pass port runs it once more at the end
  // so stat changes made during move end (Stamina, Weak Armor, KO raises...) are still copied.
  runReactiveAbilityEffects(state, deps, unmodelled, statChanges)

  return {
    attackerDamage: hadAttackerDamage ? totalAttackerDamage : null,
    statChanges: statChanges.length > 0 ? statChanges : null,
    statusApplied,
  }
}
