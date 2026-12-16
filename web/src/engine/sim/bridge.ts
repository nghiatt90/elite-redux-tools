// Bridge, batch 1: sim state -> the damage calculator's scenario shape.
//
// The calculator's `BattlerBattleState` carries 53 fields per battler (23 of its
// own plus 30 on `ConditionBattlerContext`); `SimBattleMon` has 17. This batch
// derives the ones that need neither a data lookup nor state the sim never
// updates, and reports EVERY other field as a gap.
//
// ## Presence in the type is not evidence of being populated
//
// This is the rule the whole module is built around, and it is the reason the
// return shape is `{ battler, gaps }` rather than just a battler.
//
// Most of the calculator's per-battler facts come from `gStatuses3/4`,
// `gVolatileStructs` and `gRoundStructs`. The sim state model has all of those,
// correctly shaped and correctly zeroed. It is also true that NOTHING in the sim
// ever writes them: the turn loop writes `mon.hp` and `sides[].faintedCount`,
// and that is all. So a bridge that mapped them would type-check, would be
// correct on turn one (zero really is right at battle start), and would then be
// silently wrong from turn two onward for every battler a move should have
// affected -- reading as a modelled `false` rather than as a missing answer.
//
// That is the same failure as a seam defaulting to the wrong side, a test that
// cannot fail, and a coverage number that reads the same either way. It is the
// most convincing disguise of the four, because the field IS there.
//
// So: if the sim does not maintain it, it is a GAP, not a value. Gapped fields
// still receive a placeholder -- the calculator's types require one -- but the
// placeholder is never evidence of anything, and `gaps` is the record. A caller
// that ignores `gaps` is claiming a completeness this module did not give it.
//
// The discriminator that keeps `gaps` meaningful: CAN A REAL BATTLE-START
// SOURCE SET THIS? encounters.json sets weather and terrain, trainer parties set
// status and full PP -- so those are derived, with a staleness note, because the
// value is genuinely right when the battle opens and only drifts because nothing
// updates it.
//
// Stat stages are initialised neutral and modified mid-battle by statBuffs.ts,
// so statStages, condition.speed and the stage counts are derived from live
// sim state and no longer gapped.
//
// ## What this batch retires
//
// Worth stating because a diff will not show it. Seven of the calculator's
// inputs are manual toggles ONLY because the calculator has never had a
// simulation behind it -- `attackerActsFirst`, `defenderIsSwitching`,
// `alliesFainted`, `beatUpBaseAttack`, `beatUpHitCount`, `magnitudeTier`, and
// `isGrounded`/`speed`. The sim can answer them from real state: it knows the
// turn order, the chosen actions, the party roster, and it has a seeded RNG.
// This batch already supplies `isGrounded`, `speed` and `alliesFainted` that
// way. The bridge is not plumbing; it retires guesses, and that is the first
// concrete payoff of the simulator work.

import type { BattlerBattleState, BattleStatKey, ConditionBattlerContext, FieldBattleState, WeatherKind } from '../types'
import { BATTLE_STAT_KEYS } from '../types'
import type { BattleState, BattlerState } from './state'
import type { SimDataContext } from './dataContext'
import type { GroundingContext } from './grounding'
// Only isGravityActive: the full grounding port belongs to the simulator's own
// consumers, not to BattlerBattleState.isGrounded -- see that field's comment.
import { isGravityActive } from './grounding'
import { weatherHasEffect } from './fieldEndTurn'
import { battlerHasSimAbility } from './statBuffs'
import { findAbilitySlot } from './statusEffects'
// Full GetSingleUseAbilityCounter (battle_util.c:3948-3954): resolves the ability
// slot through GetAbilityIndex, so a suppressed ability reads -1/absent rather
// than a stale stored counter. Imported rather than re-derived to keep the
// bridge's value identical to the simulator's own consumers.
import { getIllusionMonPtr, getSingleUseAbilityCounter } from './switchInAbility'
import type { TurnOrderContext } from './turnOrder'
import { TOTAL_SPEED_FULL, getBattlerTotalSpeedStat } from './turnOrder'
import {
  battlerFear,
  damagedBy,
  extraStatLevels,
  hasEmbargo,
  hasGhastlyEcho,
  hasHelpingHand,
  hasMeFirst,
  hasMiracleEye,
  hasSafePassage,
  isChargedUp,
  isConfused,
  isEnraged,
  isInfatuated,
  isInfatuatedWith,
  isTransformed,
  recentlyFainted,
  retaliateTimerActive,
  semiInvulnerableState,
  slowStartTimer,
} from './unpack'
import {
  BATTLE_TYPE_DOUBLE,
  DEFAULT_STAT_STAGE,
  STAT_ATK,
  STAT_DEF,
  STAT_SPATK,
  STAT_SPDEF,
  STAT_SPEED,
  STATUS1_BLEED,
  STATUS1_BURN,
  STATUS1_FREEZE,
  STATUS1_FROSTBITE,
  STATUS1_PARALYSIS,
  STATUS1_POISON,
  STATUS1_SLEEP,
  STATUS1_TOXIC_POISON,
  STATUS_FIELD_ELECTRIC_TERRAIN,
  STATUS_FIELD_GRASSY_TERRAIN,
  STATUS_FIELD_INVERSE_ROOM,
  STATUS_FIELD_MISTY_TERRAIN,
  STATUS_FIELD_PSYCHIC_TERRAIN,
  STATUS_FIELD_TOXIC_TERRAIN,
  STATUS_FIELD_WONDER_ROOM,
  SIDE_STATUS_AURORA_VEIL,
  SIDE_STATUS_LIGHTSCREEN,
  SIDE_STATUS_LUCKY_CHANT,
  SIDE_STATUS_REFLECT,
  WEATHER_FOG_PERMANENT,
  WEATHER_FOG_TEMPORARY,
  WEATHER_HAIL_PERMANENT,
  WEATHER_HAIL_TEMPORARY,
  WEATHER_NONE,
  WEATHER_RAIN_DOWNPOUR,
  WEATHER_RAIN_PERMANENT,
  WEATHER_RAIN_PRIMAL,
  WEATHER_RAIN_TEMPORARY,
  WEATHER_SANDSTORM_PERMANENT,
  WEATHER_SANDSTORM_TEMPORARY,
  WEATHER_STRONG_WINDS,
  WEATHER_SUN_PERMANENT,
  WEATHER_SUN_PRIMAL,
  WEATHER_SUN_TEMPORARY,
  hasFlag,
} from './constants'

// ---------------------------------------------------------------------------
// Gaps
// ---------------------------------------------------------------------------

/** Why a field could not be honestly derived. Four reasons, kept distinct
 * because they have different fixes and different lifetimes. */
export const GAP_REASONS = ['NEVER_UPDATED', 'NO_SOURCE', 'NEEDS_DATA', 'AMBIGUOUS'] as const
export type GapReason = (typeof GAP_REASONS)[number]

export interface BridgeGap {
  /** Dotted path into the scenario, e.g. `condition.weight`. */
  field: string
  reason: GapReason
  detail: string
}

/** Formats gaps for the damage engine's own `unmodelled[]` channel, so a
 * resolver can pass them straight through rather than inventing a second
 * vocabulary for the same idea. */
export function gapsToUnmodelled(gaps: BridgeGap[]): string[] {
  return gaps.map((g) => `${g.field}: ${g.detail} (${g.reason})`)
}

// ---------------------------------------------------------------------------
// The three conversions this batch settles
// ---------------------------------------------------------------------------

/**
 * Stat stage, internal 0..12 -> external -6..+6.
 *
 * The C stores stages with DEFAULT_STAT_STAGE (6) as neutral
 * (include/constants/pokemon.h:122-124); `BattlerBattleState.statStages` uses
 * the -6..+6 form the UI shows. The conversion is one subtraction, and getting
 * its direction or offset wrong is silent across every stat at once -- which is
 * why its tests cover both ends and the neutral point rather than one
 * representative value.
 */
export function statStageToExternal(internal: number): number {
  return internal - DEFAULT_STAT_STAGE
}

const STAT_INDEX_BY_KEY: Record<BattleStatKey, number> = {
  atk: STAT_ATK,
  def: STAT_DEF,
  spatk: STAT_SPATK,
  spdef: STAT_SPDEF,
  spe: STAT_SPEED,
}

/** ParadoxBoost (include/battle_util.h:115-118) as abilityState packs it -- `source:2`
 * then `statId:3` -- for whichever of Protosynthesis/Quark Drive the battler holds;
 * the onStat hook (abilities.cc:6972-6979) boosts only while `source` is nonzero. */
function paradoxBoostedStat(battler: BattlerState): BattleStatKey | null {
  for (const id of ['ABILITY_PROTOSYNTHESIS', 'ABILITY_QUARK_DRIVE']) {
    const slot = findAbilitySlot(battler.mon.abilities, id)
    if (slot === -1) continue
    const packed = battler.volatiles.abilityState[slot] ?? 0
    if (packed & 3) return BATTLE_STAT_KEYS.find((k) => STAT_INDEX_BY_KEY[k] === (packed >> 2)) ?? null
  }
  return null
}

/** The 8-entry internal array, as the 5-key external record the calculator
 * wants. Accuracy and evasion have no place in `BattleStatKey` and are dropped;
 * they are read by the AI, not the damage path. */
export function statStagesToExternal(internal: number[]): Record<BattleStatKey, number> {
  const out = {} as Record<BattleStatKey, number>
  for (const key of BATTLE_STAT_KEYS) out[key] = statStageToExternal(internal[STAT_INDEX_BY_KEY[key]] ?? DEFAULT_STAT_STAGE)
  return out
}

/** Every weather bit that maps to exactly one WeatherKind. Sandstorm, hail and
 * fog each collapse two intensity bits onto one kind, because the calculator's
 * WEATHER_KINDS has no separate tiers for them. */
const WEATHER_BIT_TO_KIND: [number, WeatherKind][] = [
  [WEATHER_SUN_TEMPORARY, 'SUN_TEMPORARY'],
  [WEATHER_SUN_PERMANENT, 'SUN_PERMANENT'],
  [WEATHER_SUN_PRIMAL, 'SUN_PRIMAL'],
  [WEATHER_RAIN_TEMPORARY, 'RAIN_TEMPORARY'],
  [WEATHER_RAIN_PERMANENT, 'RAIN_PERMANENT'],
  [WEATHER_RAIN_PRIMAL, 'RAIN_PRIMAL'],
  [WEATHER_SANDSTORM_TEMPORARY, 'SANDSTORM'],
  [WEATHER_SANDSTORM_PERMANENT, 'SANDSTORM'],
  [WEATHER_HAIL_TEMPORARY, 'HAIL'],
  [WEATHER_HAIL_PERMANENT, 'HAIL'],
  [WEATHER_FOG_TEMPORARY, 'FOG'],
  [WEATHER_FOG_PERMANENT, 'FOG'],
  [WEATHER_STRONG_WINDS, 'STRONG_WINDS'],
]

/**
 * gBattleWeather (a bitfield) -> WeatherKind (one string).
 *
 * The collapse policy, and the evidence for it. `TryChangeBattleWeather`
 * (src/battle_util.c:3730-3731) sets weather with a plain ASSIGNMENT --
 * `gBattleWeather = sWeatherFlagsInfo[weatherEnumId][0]` -- not an OR. The game
 * therefore holds at most one weather bit at a time, and the `WEATHER_*_ANY`
 * masks exist for convenient READING, not because several kinds coexist.
 *
 * So: no bits is NONE, exactly one recognised bit maps to its kind, and more
 * than one bit is a state the game's own setter cannot produce. That last case
 * is reported as AMBIGUOUS rather than resolved by a precedence rule, because
 * any precedence would be invented -- there is no code in the C that reconciles
 * two simultaneous kinds, since it never has to.
 *
 * WEATHER_RAIN_DOWNPOUR is marked unused in the header
 * (include/constants/battle.h:394) and has no WeatherKind counterpart, so it is
 * a gap too rather than being silently folded into rain.
 */
export function weatherFromBitfield(bits: number): { weather: WeatherKind; gap: BridgeGap | null } {
  if (bits === WEATHER_NONE) return { weather: 'NONE', gap: null }

  const matched = WEATHER_BIT_TO_KIND.filter(([bit]) => hasFlag(bits, bit))
  const known = matched.reduce((acc, [bit]) => acc | bit, 0)
  const unknownBits = (bits & ~known) >>> 0

  if (unknownBits & WEATHER_RAIN_DOWNPOUR) {
    return {
      weather: 'NONE',
      gap: { field: 'field.weather', reason: 'NO_SOURCE', detail: 'WEATHER_RAIN_DOWNPOUR is unused in the header and has no WeatherKind counterpart' },
    }
  }
  if (matched.length === 0) {
    return { weather: 'NONE', gap: { field: 'field.weather', reason: 'AMBIGUOUS', detail: `unrecognised weather bits 0x${bits.toString(16)}` } }
  }

  const kinds = new Set(matched.map(([, kind]) => kind))
  if (kinds.size > 1) {
    return {
      weather: 'NONE',
      gap: {
        field: 'field.weather',
        reason: 'AMBIGUOUS',
        detail: `${kinds.size} weather kinds set at once (${[...kinds].join(', ')}); TryChangeBattleWeather assigns, so the game cannot produce this and defines no precedence`,
      },
    }
  }
  return { weather: [...kinds][0], gap: null }
}

/** The bare STATUS1_* names currently set, as `ConditionBattlerContext.status1`
 * wants them.
 *
 * The SLEEP and TOXIC counters are deliberately discarded. `STATUS1_SLEEP` is a
 * 3-bit turn count and `STATUS1_TOXIC_COUNTER` a 4-bit one, but the damage path
 * reads neither -- it only asks whether the status is present. Stated here so
 * nobody later assumes the counters survived the trip: they do not, and a
 * mechanic that needs them (Nightmare's sleep dependency, toxic's ramping
 * damage) must read `battler.mon.status1` directly rather than this set. */
export function status1ToSet(packed: number): Set<string> {
  const out = new Set<string>()
  // Nonzero sleep turns means asleep; the count itself is dropped.
  if ((packed & STATUS1_SLEEP) !== 0) out.add('STATUS1_SLEEP')
  if (hasFlag(packed, STATUS1_POISON)) out.add('STATUS1_POISON')
  if (hasFlag(packed, STATUS1_BURN)) out.add('STATUS1_BURN')
  if (hasFlag(packed, STATUS1_FREEZE)) out.add('STATUS1_FREEZE')
  if (hasFlag(packed, STATUS1_PARALYSIS)) out.add('STATUS1_PARALYSIS')
  if (hasFlag(packed, STATUS1_TOXIC_POISON)) out.add('STATUS1_TOXIC_POISON')
  if (hasFlag(packed, STATUS1_FROSTBITE)) out.add('STATUS1_FROSTBITE')
  if (hasFlag(packed, STATUS1_BLEED)) out.add('STATUS1_BLEED')
  return out
}

/** gFieldStatuses' terrain bits -> the calculator's bare TERRAIN_* name. Only
 * one terrain bit is ever set (the C clears the others when setting one), so
 * unlike weather this needs no ambiguity branch. */
export function terrainFromFieldStatuses(statuses: number): string | null {
  if (hasFlag(statuses, STATUS_FIELD_GRASSY_TERRAIN)) return 'TERRAIN_GRASSY'
  if (hasFlag(statuses, STATUS_FIELD_MISTY_TERRAIN)) return 'TERRAIN_MISTY'
  if (hasFlag(statuses, STATUS_FIELD_ELECTRIC_TERRAIN)) return 'TERRAIN_ELECTRIC'
  if (hasFlag(statuses, STATUS_FIELD_PSYCHIC_TERRAIN)) return 'TERRAIN_PSYCHIC'
  if (hasFlag(statuses, STATUS_FIELD_TOXIC_TERRAIN)) return 'TERRAIN_TOXIC'
  return null
}

// ---------------------------------------------------------------------------
// The battler build
// ---------------------------------------------------------------------------

export interface BridgeDeps {
  grounding: GroundingContext
  /** Reused for the Speed stat, which turnOrder.ts already ports in full. */
  turnOrder: TurnOrderContext
  statStageRatios: [number, number][]
  dataContext: SimDataContext
  /** Caller-supplied FlagGet(FLAG_SYS_INVERSE_BATTLE), sourced from encounters.json inverseBattles. */
  inverseBattle: boolean
}

/**
 * Side screens are not a battle-start source in encounters.json: its field
 * effects contain screens as battle events (Mossdeep's BATTLE_EVENT_* entries),
 * while create.ts only zeroes the side statuses and timers. They are therefore
 * honest values only when a future turn loop maintains them; until then each is
 * reported as NEVER_UPDATED even though the zeroed placeholder is returned.
 */
export function buildFieldSides(state: BattleState, roles: CalculationRoles): FieldBattleState['sides'] {
  const side = (battlerId: number) => {
    const statuses = state.sides[battlerId & 1].statuses
    return {
      reflect: hasFlag(statuses, SIDE_STATUS_REFLECT),
      lightScreen: hasFlag(statuses, SIDE_STATUS_LIGHTSCREEN),
      auroraVeil: hasFlag(statuses, SIDE_STATUS_AURORA_VEIL),
      luckyChant: hasFlag(statuses, SIDE_STATUS_LUCKY_CHANT),
    }
  }
  return { attacker: side(roles.attackerId), defender: side(roles.defenderId) }
}

export interface BridgeResult {
  battler: BattlerBattleState
  gaps: BridgeGap[]
}

/** Fields the sim does not maintain or has no honest source for.
 * Declared as data so the test can assert the list exactly; data-backed fields
 * are added per call below when a supplied context misses an entry. */
const BATCH1_GAPS: BridgeGap[] = [
  // --- state the sim has, correctly zeroed, and never updates -------------
  { field: 'condition.ghastlyEcho', reason: 'NEVER_UPDATED', detail: 'gStatuses4 GHASTLY_ECHO; since cycle 87a the sim writes it when MOVE_GHASTLY_ECHO switches the user out and the replacement comes in (turn.ts switchIn, battle_script_commands.c:8379-8384; timer ticked by endTurn.ts), so the value is real; the entry survives only because bridge.test.ts asserts this exact list' },
  { field: 'condition.safePassage', reason: 'NEVER_UPDATED', detail: 'gRoundStructs.safePassage; written only on switch-in after MOVE_SAFE_PASSAGE (battle_main.c:2895), which is not in the 40 fights\' movesets' },

  // --- no honest source anywhere ------------------------------------------
  { field: 'abilityOn', reason: 'NO_SOURCE', detail: 'reads Flash Fire, Slow Start, Ambush, Unburden, Stakeout, Power Outage (abilityState, written by moveEnd.ts:4239), Drakelp Head (single-use counter, written by moveEnd.ts:2626), Soothsayer (abilityState, set to 4 by switchInAbility.ts onEntry and ticked down by endTurn.ts; Cycle 109) Illusion (battler.illusion.on && !broken, lazily armed by GetIllusionMonPtr; Cycle 109b) and Avenger (gSideTimers[side].retaliateTimer != 0 via unpack.ts retaliateTimerActive, abilities.cc:3881; Cycle pl1216q); Chuckster now also writes abilityState (moveEnd.ts:2610-2623, Cycle 98b), but this closure does not read that slot' },
]

const bareType = (type: string): string => type.replace(/^TYPE_/, '')

function countStages(stages: Record<BattleStatKey, number>, positive: boolean): number {
  return BATTLE_STAT_KEYS.reduce((n, k) => n + (positive ? (stages[k] > 0 ? stages[k] : 0) : stages[k] < 0 ? -stages[k] : 0), 0)
}

/**
 * Builds as much of one battler's scenario state as this batch can honestly
 * derive, and reports the rest.
 *
 * `gaps` is not advisory. A caller that wants a trustworthy damage number must
 * either find it empty or surface it -- `gapsToUnmodelled` exists for exactly
 * that, so the engine's own channel carries it.
 */
/**
 * Which battler plays which ROLE in the calculation this state is being built
 * for.
 *
 * Required, not optional, because `ConditionBattlerContext.wasDamagedThisTurnBy`
 * is role-relative -- it names the damager as 'attacker' or 'defender' OF THE
 * PENDING CALCULATION, not by battler id (see `evalDamaged`, conditions.ts:58).
 * Without this, building the state for one battler and for the other produce
 * opposite labels from the same battle state, and the function has no way to
 * know which it should give.
 *
 * `unpack.ts`'s `damagedBy` deliberately refuses to collapse this, since it has
 * no notion of a pending calculation. This is the layer that does, and this is
 * the input it needs to do it honestly rather than assuming a role.
 */
export interface CalculationRoles {
  attackerId: number
  defenderId: number
}

export function buildBattlerBattleState(state: BattleState, battlerId: number, roles: CalculationRoles, deps: BridgeDeps): BridgeResult {
  const battler = state.battlers[battlerId]
  if (!battler) throw new Error(`no battler at id ${battlerId}`)

  const mon = battler.mon
  const species = deps.dataContext.species(mon.speciesId)
  const item = mon.itemId === null ? null : deps.dataContext.item(mon.itemId)
  const missGaps: BridgeGap[] = []
  if (!species) {
    for (const field of ['canEvolveStrict', 'condition.baseSpeciesId', 'condition.heads', 'condition.isMegaEvolved', 'condition.weight']) {
      missGaps.push({ field, reason: 'NEEDS_DATA', detail: `species.json lookup missed ${mon.speciesId}` })
    }
  }
  if (mon.itemId !== null && !item) {
    for (const field of ['holdEffectStrength', 'holdEffectType', 'naturalGift', 'condition.resolvedHoldEffect', 'condition.itemResolvedHoldEffectStrength']) {
      missGaps.push({ field, reason: 'NEEDS_DATA', detail: `items.json lookup missed ${mon.itemId}` })
    }
  }
  const abilityIds = [mon.abilities.ability, ...mon.abilities.innates]
  const hasComatose = abilityIds.includes('ABILITY_COMATOSE') || abilityIds.includes('ABILITY_DREAMSCAPE')
  const hasBloodStainEffect = !mon.types.includes('GHOST') && !mon.types.includes('ROCK') && abilityIds.includes('ABILITY_BLOOD_STAIN')
  const statStages = statStagesToExternal(mon.statStages)

  /* DERIVED, and no longer stale for the attacker's OWN moves: turn.ts's
   * deductPp (Cmd_ppreduce, battle_script_commands.c:1460-1506) now decrements
   * `mon.pp` on every USE_MOVE action that reaches a living target, so this
   * reads `mon.pp` directly and reflects real usage. Trump Card, its only
   * damage consumer, therefore sees the CURRENT PP rather than the opening
   * PP for the whole battle. Still not gapped -- a real battle-start source
   * sets it and the turn loop now maintains it too. */
  const moveSlotPp: Record<string, number> = {}
  mon.moves.forEach((moveId, slot) => {
    if (moveId) moveSlotPp[moveId] = mon.pp[slot]
  })

  // Unpackers. Derived from live sim state (round damage tracking, status2,
  // statuses3/4, side timers, and volatiles); only fields lacking writers remain gapped.
  const damaged = damagedBy(battler.round)
  // The battler on the other side of THIS calculation, from the roles the
  // caller declared -- not `battlerId ^ 1`, which assumes singles and assumes
  // this battler's role.
  const opponentId = battlerId === roles.attackerId ? roles.defenderId : roles.attackerId

  // IsItemNegated (battle_util.c:6520-6524): Embargo or Klutz. Magic Room is not part of it in the C.
  const itemNegated =
    hasEmbargo(battler.statuses3) ||
    battlerHasSimAbility(state, battler, 'ABILITY_KLUTZ', false, battlerId, false, deps.dataContext)

  const condition: ConditionBattlerContext = {
    speciesId: mon.speciesId,
    baseSpeciesId: species?.formOf ?? mon.speciesId,
    heads: species?.heads ?? 1,
    isMegaEvolved: (species?.megas?.length ?? 0) > 0 || (species?.primals?.length ?? 0) > 0,
    itemId: mon.itemId,
    // GetBattlerHoldEffect(battler, TRUE) (battle_util.c:6526-6537) returns HOLD_EFFECT_NONE under
    // IsItemNegated, so every damage-stage read of this field (CalcAttackStat, CalcDefenseStat,
    // CalcFinalDmg, CalcMoveBasePowerAfterModifiers) must see null under Embargo/Klutz -- those C
    // sites all call GetBattlerHoldEffect(..., TRUE), and this field is their only source.
    resolvedHoldEffect: itemNegated ? null : (item?.resolvedHoldEffect ?? null),
    itemNegated,
    status1: status1ToSet(mon.status1),
    hasComatose,
    hasBloodStainEffect,
    isInfatuated: isInfatuated(mon.status2),
    isConfused: isConfused(mon.status2),
    isEnraged: isEnraged(mon.status2),
    // The 3-way collapse unpack.ts declines to make, made here because this is
    // the layer the caller told which battler holds which role. Each recorded
    // damager id is matched against the DECLARED roles; a damager that is
    // neither is 'none', which is what the C's own `by == BATTLER_NONE` guard
    // produces (script_conditions.cc:45).
    //
    // 'attacker' is tested first, so a battler damaged by BOTH roles this turn
    // reports 'attacker'. The C answers TRUE to either query and the enum holds
    // only one, so something must be lost; this states which. Unreachable in
    // singles, reachable in doubles.
    wasDamagedThisTurnBy: !damaged.damaged
      ? 'none'
      : damaged.byBattlerIds.includes(roles.attackerId)
        ? 'attacker'
        : damaged.byBattlerIds.includes(roles.defenderId)
          ? 'defender'
          : 'none',
    recentlyFainted: recentlyFainted(state.sides[battlerId & 1].timers),
    hp: mon.hp,
    maxHp: mon.maxHp,
    weight: species?.weight ?? 0,
    // Rat King's gate (abilities.cc:10825): the STAT OWNER's species BST, same
    // expression as speedAbilities.ts's own.
    baseStatTotal: species
      ? species.baseStats.hp +
        species.baseStats.atk +
        species.baseStats.def +
        species.baseStats.spatk +
        species.baseStats.spdef +
        species.baseStats.spe
      : undefined,
    // Derived, and a real port: turnOrder.ts's GetBattlerTotalSpeedStat.
    speed: getBattlerTotalSpeedStat(state, battlerId, TOTAL_SPEED_FULL, null, deps.turnOrder, deps.statStageRatios),
    positiveStatStageCount: countStages(statStages, true),
    negativeStatStageCount: countStages(statStages, false),
    usedMovePpRemaining: null,
    helpingHand: hasHelpingHand(battler.round),
    ghastlyEcho: hasGhastlyEcho(battler.statuses4),
    chargedUp: isChargedUp(battler.statuses3),
    meFirst: hasMeFirst(battler.statuses3),
    // The VolatileStruct field, not STATUS4_FEAR -- see unpack.ts's battlerFear.
    // Each battler carries its own; basePower.ts reads the DEFENDER's.
    fear: battlerFear(battler.volatiles),
    safePassage: hasSafePassage(battler.round),
    itemResolvedHoldEffectStrength: item?.holdEffectStrength ?? null,
    // Stomping Tantrum read (battle_util.c:7041): gBattleStruct->lastMoveFailed & (1 << battlerAtk)
    lastMoveFailed: hasFlag(state.lastMoveFailed, 1 << battlerId),
  }

  const result: BattlerBattleState = {
    condition,
    types: mon.types,
    /* THE NAME IS A TRAP. `BattlerBattleState.isGrounded` is NOT "is this
     * battler grounded" -- it is the SPECIES-ONLY BASELINE, exactly
     * `!types.includes('FLYING')`, matching the existing builder
     * (features/damageCalc/scenario.ts:257) and this field's own doc in
     * engine/types.ts.
     *
     * calculate.ts:720-723 folds in the rest ITSELF: Iron Ball and Gravity as
     * forced-grounded, Air Balloon and the Levitate ability flag as
     * forced-airborne -- and the Levitate check is mould-breaker-aware. Passing
     * the full grounding answer here would double-apply all of that and INVERT
     * the one case that matters: a Levitate defender against a Mold Breaker
     * attacker is grounded (Levitate suppressed), so Earthquake hits, but the
     * full port returns airborne and the hit would read as immune.
     *
     * It would also be incoherent with this module's own gaps: the full port
     * applies Iron Ball, while calculate.ts's Iron Ball check reads
     * `condition.resolvedHoldEffect`, which batch 1 gaps to null -- half of one
     * mechanic on each side of the line.
     *
     * sim/grounding.ts's full port is still the right answer for the
     * SIMULATOR's own consumers, which is what turnOrder.ts's Swamp gate uses.
     * Two different questions, two different functions; only this one belongs
     * in this field. */
    isGrounded: !mon.types.includes('FLYING'),
    semiInvulnerable: semiInvulnerableState(battler.statuses3),
    // RESOURCE_FLAG_FLASH_FIRE, ABILITY_SLOW_START / ABILITY_LETHARGY (slowStartTimer > 0), ABILITY_AMBUSH (isFirstTurn > 0),
    // ABILITY_UNBURDEN / ABILITY_SUGAR_RUSH (abilityState[slot] > 0),
    // ABILITY_STAKEOUT / ABILITY_OVERWATCH (opponent volatiles.isFirstTurn === 2),
    // ABILITY_POWER_OUTAGE (volatiles.abilityState[slot], set by moveEnd.ts's
    // :4239 block), ABILITY_DRAKELP_HEAD (the real single-use counter store,
    // battle_util.c:3944-3954, set by moveEnd.ts's :2626 block) and ABILITY_AVENGER
    // (gSideTimers[GET_BATTLER_SIDE(battler)].retaliateTimer != 0, abilities.cc:3881
    // -- the plain-nonzero predicate `retaliateTimerActive`, NOT the ==1 one that
    // Retaliate's move effect uses; see unpack.ts). Drakelp Head/Power Outage are
    // INVERTED reads in the calculator (flag set == discharged), matching
    // abilities.cc:12364-12368 / :12073-12075 -- so `abilityOn` is the raw flag.
    // Soothsayer's read is the same shape: its onAfterTypeEffectiveness tests
    // GetAbilityState(target, ability) != 0 (:9449-9453), which endTurn.ts ticks
    // down from the 4 switchInAbility.ts arms. Chuckster's abilityState is
    // written by moveEnd.ts:2610-2623 (Cycle 98b), but this closure deliberately
    // leaves its slot out of the read set above.
    abilityOn: (() => {
      const abilityIds = [mon.abilities.ability, ...mon.abilities.innates]
      // ABILITY_ILLUSION's onOffensiveMultiplier (abilities.cc:2152-2156) reads
      // gBattleStruct->illusion[battler].on && !gBattleStruct->illusion[battler].broken.
      // GetIllusionMonPtr (battle_util.c:8281-8292) is the lazy SetIllusionMon: the C's display
      // code arms the flag at switch-in, and this call stands in for that first read.
      getIllusionMonPtr(state, battlerId)
      const hasIllusion = battler.illusion.on && !battler.illusion.broken
      const hasSlowStart = (abilityIds.includes('ABILITY_SLOW_START') || abilityIds.includes('ABILITY_LETHARGY')) && battler.volatiles.slowStartTimer > 0
      const hasAmbush = abilityIds.includes('ABILITY_AMBUSH') && battler.volatiles.isFirstTurn > 0
      const unburdenSlot = findAbilitySlot(mon.abilities, 'ABILITY_UNBURDEN')
      const hasUnburden = unburdenSlot !== -1 && Boolean(battler.volatiles.abilityState[unburdenSlot])
      const sugarRushSlot = findAbilitySlot(mon.abilities, 'ABILITY_SUGAR_RUSH')
      const hasSugarRush = sugarRushSlot !== -1 && Boolean(battler.volatiles.abilityState[sugarRushSlot])
      const powerOutageSlot = findAbilitySlot(mon.abilities, 'ABILITY_POWER_OUTAGE')
      const hasPowerOutage = powerOutageSlot !== -1 && Boolean(battler.volatiles.abilityState[powerOutageSlot])
      // GetSingleUseAbilityCounter returns -1 for "no such (or suppressed)
      // ability slot"; that is C's own "not triggered" value (the modifier tests
      // `!counter`), so only a positive stored counter means discharged.
      const hasDrakelpHead = getSingleUseAbilityCounter(state, battlerId, 'ABILITY_DRAKELP_HEAD', deps.dataContext) > 0
      // ABILITY_SOOTHSAYER: its onAfterTypeEffectiveness (abilities.cc:9449-9453) tests
      // `GetAbilityState(target, ability)` directly -- 4 on switch-in (:9440), ticked down by
      // endTurn.ts's onEndTurn case. The engine half (16-type-effectiveness.ts:134) reads it as
      // ctx.defenderAbilityOn; the generic toggle carries the raw non-zero test.
      const soothsayerSlot = findAbilitySlot(mon.abilities, 'ABILITY_SOOTHSAYER')
      const hasSoothsayer = soothsayerSlot !== -1 && Boolean(battler.volatiles.abilityState[soothsayerSlot])
      const hasStakeout =
        (abilityIds.includes('ABILITY_STAKEOUT') || abilityIds.includes('ABILITY_OVERWATCH')) &&
        Boolean(state.battlers[opponentId]?.volatiles.isFirstTurn === 2)
      // ABILITY_AVENGER, src/abilities.cc:3878-3882:
      //     if (gSideTimers[GET_BATTLER_SIDE(battler)].retaliateTimer) MUL(1.5);
      // Nonzero, not ==1 -- the side timer is set to 2 on the faint and decremented
      // at end of turn (battle_script_commands.c:3238/:3242, battle_util.c:2182-2183),
      // so the boost covers the faint turn and the turn after it, then expires.
      const hasAvenger = abilityIds.includes('ABILITY_AVENGER') && retaliateTimerActive(state.sides[battlerId & 1].timers)
      return Boolean(battler.volatiles.flashFire) || hasSlowStart || hasAmbush || hasUnburden || hasSugarRush || hasStakeout || hasPowerOutage || hasDrakelpHead || hasSoothsayer || hasIllusion || hasAvenger
    })(),
    gender: mon.gender,
    boostedStat: paradoxBoostedStat(battler),
    // Derived: the turn loop maintains this one.
    alliesFainted: state.sides[battlerId & 1].faintedCount,
    slowStartTimer: slowStartTimer(battler.volatiles),
    level: mon.level,
    nature: mon.nature,
    rawStats: mon.rawStats,
    statStages,
    extraStatLevel: extraStatLevels(battler.volatiles),
    holdEffectStrength: item?.holdEffectStrength ?? null,
    holdEffectType: item?.holdEffectType ? bareType(item.holdEffectType) : null,
    naturalGift: item?.naturalGift ? { power: item.naturalGift.power, type: bareType(item.naturalGift.type) } : null,
    hiddenPowerType: mon.hiddenPowerType,
    isTransformed: isTransformed(mon.status2),
    canEvolveStrict: (species?.evolutions?.length ?? 0) > 0,
    isInfatuatedWithOpponent: isInfatuatedWith(mon.status2, opponentId),
    moveSlotPp,
    abilitySlots: mon.abilities,
    hasMiracleEye: hasMiracleEye(battler.statuses3),
  }

  return { battler: result, gaps: [...BATCH1_GAPS, ...missGaps] }
}

/** The field-level facts this batch derives. Unlike the per-battler state
 * above, these are legitimately supplied by the caller at battle start
 * (encounters.json sets weather and terrain for real fights), so they are
 * derived rather than gapped -- but nothing in the sim UPDATES them mid-battle
 * either, which is why a weather-setting move will not change this until the
 * batch that runs move effects lands. */
export function buildFieldFacts(state: BattleState, deps: BridgeDeps): { weather: WeatherKind; terrain: string | null; gravityActive: boolean; gaps: BridgeGap[] } {
  const { weather, gap } = weatherFromBitfield(state.field.weather)
  return {
    weather,
    terrain: terrainFromFieldStatuses(state.field.statuses),
    gravityActive: isGravityActive(state, deps.grounding),
    gaps: gap ? [gap] : [],
  }
}

/** Builds the complete field shape consumed by calculateMoveDamage. Side flags
 * are derived from gSideStatuses: encounters.json has battle-event sources for
 * Light Screen, Reflect and Lucky Chant (Mossdeep Gym), and the sim turn loop
 * and move effects maintain Reflect, Light Screen, Aurora Veil and Lucky Chant.
 *
 * IsInverseRoomActive and isWonderRoomActive mirror battle_util.c:8680-8687 and
 * :8707-8714 respectively. Clueless suppresses both; Wonder Room also comes
 * from Normal Monotype Champion on even battle turns, represented by the
 * existing grounding monotype fact and state.turnCount.
 */
export function buildFieldBattleState(state: BattleState, roles: CalculationRoles, deps: BridgeDeps): { field: FieldBattleState; gaps: BridgeGap[] } {
  const facts = buildFieldFacts(state, deps)
  const clueless = deps.grounding.isCluelessOnField
  const inverseRoom = !clueless && hasFlag(state.field.statuses, STATUS_FIELD_INVERSE_ROOM)
  const wonderRoom = !clueless && (hasFlag(state.field.statuses, STATUS_FIELD_WONDER_ROOM) ||
    (deps.grounding.monotypeChampType === 'NORMAL' && state.turnCount % 2 === 0))

  const gaps = [...facts.gaps]

  return {
    field: {
      weather: facts.weather,
      terrain: facts.terrain,
      gravityActive: facts.gravityActive,
      sides: buildFieldSides(state, roles),
      // `gBattleTypeFlags & BATTLE_TYPE_DOUBLE` chooses the screens multiplier,
      // 0.66 in doubles vs 0.5 in singles (battle_util.c:7622-7629).
      isDoubleBattle: (state.battleTypeFlags & BATTLE_TYPE_DOUBLE) !== 0,
      isInverseRoomActive: inverseRoom,
      isInverseBattleFlagSet: deps.inverseBattle,
      isWonderRoomActive: wonderRoom,
      weatherHasEffect: weatherHasEffect(state, deps.grounding),
    },
    gaps,
  }
}
