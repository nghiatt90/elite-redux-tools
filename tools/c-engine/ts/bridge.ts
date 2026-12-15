// A1: bridge a C-engine battle snapshot (tools/c-engine/snap.py's `snapshot`)
// into the TypeScript simulator's BattleState (web/src/engine/sim/state.ts).
//
// TWO functions, ONE converter table. `buildConverters(snapshot)` materialises a
// concrete `Converter[]` (C leaf path -> TS leaf path + conversion) from a
// declarative rule list; `applySnapshot` writes every entry and `diffSnapshot`
// reads every entry. Because both iterate the same materialised table they
// cannot drift, and the round-trip test (apply then diff) is empty by
// construction.
//
// Nothing here invents a field: every TS path below exists in state.ts, every C
// path exists in snap.py's `to_dump`, and anything without a counterpart is
// listed in UNMAPPED_C / UNMAPPED_TS with a reason rather than guessed at.

import type { BattleState, SideState } from '../../../web/src/engine/sim/state'

export type PathSeg = string | number

export interface FieldDiff {
  path: string
  c: unknown
  ts: unknown
}

/** The shape snap.py's `snapshot()` writes. Deliberately loose: the big blocks
 * are walked structurally, not type-checked field by field. `meta` is not
 * BattleState (fight/seed/frames) and is never applied. */
export interface CSnapshot {
  battlers?: unknown[]
  sides?: unknown[]
  field?: Record<string, unknown>
  battleHistory?: Record<string, unknown>
  glob?: Record<string, unknown>
  meta?: Record<string, unknown>
  [key: string]: unknown
}

/** One materialised C-leaf -> TS-leaf mapping. */
export interface Converter {
  c: PathSeg[]
  ts: PathSeg[]
  convert: (c: unknown) => unknown
}

interface Rule {
  c: PathSeg[]
  ts: PathSeg[]
  /** `snap`/`cPath` are supplied only when the rule is marked `context: true`,
   * for a conversion that needs a sibling C value (lastHitByType <- lastHitBy). */
  convert: (c: unknown, snap?: CSnapshot, cPath?: PathSeg[]) => unknown
  /** Materialise this rule with `snap` and the concrete C path captured. */
  context?: boolean
}

/** Deprecated: `snap.py` now resolves every numeric species id (including the
 * `gBattleStruct->mega` fields) to its SPECIES_* name, so the bridge no longer
 * needs a caller-supplied id table. The type and the argument are kept so
 * existing callers (diffturn.test.ts) keep compiling; the argument is ignored. */
export type SpeciesNameLookup = Map<number, string>

/** Form species -> the base species it reverts to. The C snapshot's party can
 * hold a Mega/primal species the fresh TS party does not (the C writes the
 * evolved species back into gPlayerParty / gEnemyParty, while a fresh session
 * starts from the base), so the party-order matcher falls back to this when an
 * exact species match is absent. Supplied by the caller from the committed
 * species data: a mega record's `from` is the exact pre-evolution species (the
 * same table `loadSimData` inverts into `megaEvolutionSpecies`), which is
 * stricter than `formOf` (e.g. `SPECIES_ALAKAZAM_MEGA_REDUX.from` is
 * `SPECIES_ALAKAZAM_REDUX`, while its `formOf` is `SPECIES_ALAKAZAM`). */
export type BaseSpeciesLookup = Map<string, string>

export interface UnmappedEntry {
  path: PathSeg[]
  reason: string
}

// ---------------------------------------------------------------------------
// Conversions
// ---------------------------------------------------------------------------

/** snap.py's TYPES list: index -> type name as the TS engine spells it (bare,
 * no `TYPE_` prefix; see buildParty.ts's `.replace('TYPE_', '')`). */
const TYPES = [
  'NORMAL', 'FIGHTING', 'FLYING', 'POISON', 'GROUND', 'ROCK', 'BUG', 'GHOST', 'STEEL', 'MYSTERY',
  'FIRE', 'WATER', 'GRASS', 'ELECTRIC', 'PSYCHIC', 'ICE', 'DRAGON', 'DARK', 'FAIRY', 'STELLAR',
]

const identity = (v: unknown): unknown => v
const asNumber = (v: unknown): unknown => v
const asBool = (v: unknown): unknown => Boolean(v)
/** The C's 0 sentinel for "none" (`MOVE_NONE`, `ITEM_NONE`, `ABILITY_NONE`,
 * an unset species id) -> the TS's `null`. Non-zero values pass through; the
 * snapshot does not carry id->name tables, so a non-zero numeric id would need
 * one (none of the turn-1 snapshots has one -- see REPORT.md). */
const zeroToNull = (v: unknown): unknown => (v === 0 || v === null || v === undefined ? null : v)
/** A raw C type constant -> the TS engine's bare type name. Note C 0 is
 * TYPE_NORMAL, which is also what a zeroed field holds, so "unset" and
 * "Normal" are indistinguishable in the C (battle_main.c:213). The sim's
 * `lastHitByType` is null when unset and `'NORMAL'` after a Normal hit; we map
 * the C value faithfully and let diffSnapshot report the ambiguity. */
const typeName = (v: unknown): unknown =>
  typeof v === 'string' ? v
  : typeof v === 'number' && v >= 0 && v < TYPES.length ? TYPES[v] : null
/** gBattleOutcome (include/constants/battle.h:91-93): 1 WON, 2 LOST, 3 DREW,
 * 0 undecided. */
const battleOutcome = (v: unknown): unknown => (v === 1 ? 'WON' : v === 2 ? 'LOST' : v === 3 ? 'DREW' : null)
/** A type slot as snap.py emits it: `battle_mon()` maps the C constants to
 * bare names (snap.py:155), while the raw struct paths (`roostTypes`) stay
 * numeric. Accept both. */
const bareTypeName = (x: unknown): string | null =>
  typeof x === 'string' ? x : typeof x === 'number' ? (typeName(x) as string | null) : null

/** `u8 roostTypes[MAX_BATTLERS_COUNT][2]` -> TS `roostTypes?: [string, string]`.
 * All-zero is the C's AllocZeroed "never Roosted" state, which ENDTURN_ROOST
 * (endTurn.ts:2292) spells as `?? ['NORMAL', 'NORMAL']` -- i.e. the field being
 * absent. Convert the whole pair so the applied state stays absent rather than
 * becoming `[undefined, undefined]`. */
const roostTypesToTs = (v: unknown): unknown => {
  if (!Array.isArray(v)) return v
  // snap.py resolves the C type constants to bare names (TYPE_NORMAL = 0 -> 'NORMAL'), so
  // "never Roosted" now reads as NORMAL/NORMAL; still accept raw numeric for callers that
  // build a snapshot by hand.
  const a = bareTypeName(v[0])
  const b = bareTypeName(v[1])
  if ((a === null && b === null) || (a === 'NORMAL' && b === 'NORMAL')) return undefined
  return [a, b]
}

// ---------------------------------------------------------------------------
// Rules -- one entry per C leaf path pattern.
// `'*'` matches any single path segment (always an array index here); captured
// values are substituted into the `'*'` positions of the TS pattern in order.
// ---------------------------------------------------------------------------

function buildRules(): Rule[] {
  const rules: Rule[] = []
  const rule = (
    c: PathSeg[],
    ts: PathSeg[],
    convert: (v: unknown, snap?: CSnapshot, cPath?: PathSeg[]) => unknown = identity,
    context = false,
  ): void => {
    rules.push({ c, ts, convert, context })
  }
  /** A `gBattleStruct->mega` species field -> the TS MegaEvolutionState
   * spelling. snap.py resolves the raw u16 to a SPECIES_* name, so this only
   * has to turn the 0/unset sentinel into null. */
  const speciesRef = (v: unknown): unknown => (v === 0 || v === null || v === undefined ? null : v)
  /** A same-name field under `battlers.*`. */
  const sameBattler = (prefix: PathSeg[], names: string[], convert: (v: unknown) => unknown = identity): void => {
    for (const name of names) {
      rule(['battlers', '*', ...prefix, name], ['battlers', '*', ...prefix, name], convert)
    }
  }
  /** A same-name field under `sides.*`. */
  const sameSideTimers = (names: string[], convert: (v: unknown) => unknown): void => {
    for (const name of names) {
      rule(['sides', '*', 'timers', name], ['sides', '*', 'timers', name], convert)
    }
  }
  const sameFieldTimers = (names: string[], convert: (v: unknown) => unknown): void => {
    for (const name of names) {
      rule(['field', 'timers', name], ['field', 'timers', name], convert)
    }
  }

  // ---- battler.mon (SimBattleMon) -----------------------------------------
  rule(['battlers', '*', 'mon', 'species'], ['battlers', '*', 'mon', 'speciesId'])
  rule(['battlers', '*', 'mon', 'abilityNum'], ['battlers', '*', 'mon', 'abilityNum'], asNumber)
  for (const cStat of ['atk', 'def_', 'spe', 'spatk', 'spdef']) {
    const tsStat = cStat === 'def_' ? 'def' : cStat
    rule(['battlers', '*', 'mon', 'stats', cStat], ['battlers', '*', 'mon', 'rawStats', tsStat], asNumber)
  }
  for (let i = 0; i < 4; i++) {
    rule(['battlers', '*', 'mon', 'moves', i], ['battlers', '*', 'mon', 'moves', i])
    rule(['battlers', '*', 'mon', 'pp', i], ['battlers', '*', 'mon', 'pp', i], asNumber)
  }
  rule(['battlers', '*', 'mon', 'hp'], ['battlers', '*', 'mon', 'hp'], asNumber)
  rule(['battlers', '*', 'mon', 'maxHp'], ['battlers', '*', 'mon', 'maxHp'], asNumber)
  rule(['battlers', '*', 'mon', 'item'], ['battlers', '*', 'mon', 'itemId'])
  for (let i = 0; i < 8; i++) {
    rule(['battlers', '*', 'mon', 'statStages', i], ['battlers', '*', 'mon', 'statStages', i], asNumber)
  }
  // snap.py emits the battle mon types as bare names (snap.py:155), including
  // the C's duplicate type2 for a mono species. The TS writes that duplicate
  // spelling itself (SET_BATTLER_TYPE: moveEffects.ts:2583, :6318, :6487,
  // moveEnd.ts:2341, :5504, onWeather.ts:226, endTurn.ts:1807), so the triple is
  // mapped element-wise and verbatim; the mono case is a real divergence (D).
  for (let i = 0; i < 3; i++) {
    rule(['battlers', '*', 'mon', 'types', i], ['battlers', '*', 'mon', 'types', i])
  }
  rule(['battlers', '*', 'mon', 'level'], ['battlers', '*', 'mon', 'level'], asNumber)
  rule(['battlers', '*', 'mon', 'nature'], ['battlers', '*', 'mon', 'nature'])
  rule(['battlers', '*', 'mon', 'hpType'], ['battlers', '*', 'mon', 'hiddenPowerType'], typeName)
  rule(['battlers', '*', 'mon', 'speedDown'], ['battlers', '*', 'mon', 'speedDown'], asBool)
  // abilities[0] is the chosen ability; [1..3] are the innates (AbilitySlots).
  rule(['battlers', '*', 'mon', 'abilities', 0], ['battlers', '*', 'mon', 'abilities', 'ability'])
  for (let i = 1; i <= 3; i++) {
    rule(['battlers', '*', 'mon', 'abilities', i], ['battlers', '*', 'mon', 'abilities', 'innates', i - 1])
  }
  rule(['battlers', '*', 'mon', 'status1'], ['battlers', '*', 'mon', 'status1'], asNumber)
  rule(['battlers', '*', 'mon', 'status2'], ['battlers', '*', 'mon', 'status2'], asNumber)
  rule(['battlers', '*', 'mon', 'gender'], ['battlers', '*', 'mon', 'gender'])

  // ---- volatiles (VolatileState) ------------------------------------------
  sameBattler(['volatiles'], ['transformedMonPersonality'], asNumber)
  for (let i = 0; i < 4; i++) {
    rule(['battlers', '*', 'volatiles', 'abilityState', i], ['battlers', '*', 'volatiles', 'abilityState', i], asNumber)
  }
  // C flattens `struct VolatileBeganThisTurn` into literal "started.<name>" keys
  // (snap.py's clayout decode; see f0_t1.json); TS nests them under
  // volatiles.started.<name>.
  for (const name of [
    'violentRush', 'rapidResponse', 'readiedAction', 'showdownMode', 'fear', 'onTheProwl', 'dazed',
    'drenched', 'trepidation',
  ]) {
    rule(['battlers', '*', 'volatiles', `started.${name}`], ['battlers', '*', 'volatiles', 'started', name], asBool)
  }
  for (const name of ['disabledMove', 'encoredMove', 'wrapAbility']) {
    rule(['battlers', '*', 'volatiles', name], ['battlers', '*', 'volatiles', name], zeroToNull)
  }
  sameBattler(['volatiles'], [
    'protectUses', 'stockpileCounter', 'stockpileDef', 'stockpileSpDef', 'stockpileBeforeDef',
    'stockpileBeforeSpDef', 'battlerPreventingEscape', 'battlerWithSureHit', 'isFirstTurn', 'rechargeTimer',
    'autotomizeCount', 'slowStartTimer', 'embargoTimer', 'magnetRiseTimer', 'telekinesisTimer',
    'healBlockTimer', 'laserFocusTimer', 'throatChopTimer', 'encoredMovePos', 'furyCutterCounter',
    'extraAttackLevel', 'extraDefenseLevel', 'extraSpAttackLevel', 'extraSpDefenseLevel', 'extraSpeedLevel',
    'disableTimer', 'disableTimerStartValue', 'encoreTimer', 'encoreTimerStartValue', 'perishSongTimer',
    'perishSongTimerStartValue', 'rolloutCounter', 'tauntTimer', 'tauntTimer2', 'mimickedMoves', 'usedMoves',
    'wrapTurns', 'disciplineCounter', 'ghastlyEchoTimer', 'syrupTimer', 'critBoost', 'skyDroppedBy',
    'dazed', 'trepidation', 'drenched',
  ], asNumber)
  rule(['battlers', '*', 'volatiles', 'substituteHP'], ['battlers', '*', 'volatiles', 'substituteHp'], asNumber)
  for (let i = 0; i < 7; i++) {
    rule(
      ['battlers', '*', 'volatiles', 'switchInAbilityDone', i],
      ['battlers', '*', 'volatiles', 'switchInAbilityDone', i],
      asBool,
    )
  }
  sameBattler(['volatiles'], [
    'noRetreat', 'tarShot', 'octolock', 'hasBeenOnBattle', 'substituteDestroyedThisTurn', 'syrupBombIsShiny',
    'violentRush', 'rapidResponse', 'readiedAction', 'showdownMode', 'parasiticSpores', 'fear', 'onTheProwl',
    'trickOrTreat', 'skyDropped', 'shouldClearSkyDrop', 'hazardDamaged', 'iceStatue', 'usedMonotypeEntry',
  ], asBool)

  // ---- round (RoundState) -------------------------------------------------
  for (const name of ['physicalDmg', 'specialDmg', 'physicalBattlerId', 'specialBattlerId', 'fleeFlag']) {
    rule(['battlers', '*', 'round', name], ['battlers', '*', 'round', name], asNumber)
  }
  rule(['battlers', '*', 'round', 'protectMove'], ['battlers', '*', 'round', 'protectMove'], zeroToNull)
  sameBattler(['round'], [
    'endured', 'noValidMoves', 'helpingHand', 'bounceMove', 'stealMove', 'prlzImmobility', 'targetAffected',
    'chargingTurn', 'usedImprisonedMove', 'loveImmobility', 'usedDisabledMove', 'usedTauntedMove',
    'flag2Unknown', 'flinchImmobility', 'notFirstStrike', 'palaceUnableToUseMove', 'usesBouncedMove',
    'usedHealBlockedMove', 'usedGravityPreventedMove', 'powderSelfDmg', 'usedThroatChopPreventedMove',
    'statRaised', 'usedMicleBerry', 'usedCustapBerry', 'touchedProtectLike', 'disableEjectPack', 'statFell',
    'quickDraw', 'glaiveRush', 'attackCancelled', 'afterYou', 'damaged', 'safePassage', 'confusionSelfDmg',
    'waterlog',
  ], asBool)

  // ---- turn (TurnState) ---------------------------------------------------
  for (const name of [
    'dmg', 'physicalDmg', 'specialDmg', 'savedDmg', 'gemParam', 'physicalBattlerId', 'specialBattlerId',
    'changedStatsBattlerId', 'multiHitsUsed', 'damagedMons', 'mirrorHerbStat', 'multiHitCounter',
    'parentalBondOn', 'parentalBondInitialCount',
  ]) {
    rule(['battlers', '*', 'turn', name], ['battlers', '*', 'turn', name], asNumber)
  }
  for (const name of ['parentalBondTrigger', 'flungItem', 'redirectedAbility', 'sturdyAbility']) {
    rule(['battlers', '*', 'turn', name], ['battlers', '*', 'turn', name], zeroToNull)
  }
  for (let i = 0; i < 4; i++) {
    rule(
      ['battlers', '*', 'turn', 'turnAbilityTriggers', i],
      ['battlers', '*', 'turn', 'turnAbilityTriggers', i],
      asNumber,
    )
  }
  sameBattler(['turn'], [
    'statLowered', 'intimidatedMon', 'scaredMon', 'traced', 'flag40', 'focusBanded', 'focusSashed', 'sturdied',
    'switchInItemDone', 'berryReduced', 'gemBoost', 'rototillerAffected', 'dancerUsedMove',
    'neutralizingGasRemoved', 'shouldTriggerSwitchItem', 'haloed', 'sleepTalk',
  ], asBool)

  // ---- battler-level scalars ---------------------------------------------
  for (const name of ['id', 'partyIndex', 'statuses3', 'statuses4', 'lastHitBy', 'takenDmg', 'takenDmgBy', 'sameMoveTurns']) {
    rule(['battlers', '*', name], ['battlers', '*', name], asNumber)
  }
  // snap.py resolves every gLast*Moves entry to MOVE_* strings (mv()); zeroToNull
  // keeps a hand-built numeric snapshot's 0 as null.
  for (const name of ['lastMove', 'lastChosenMove', 'lastResultingMove', 'lastLandedMove']) {
    rule(['battlers', '*', name], ['battlers', '*', name], identity)
  }
  rule(['battlers', '*', 'lastPrintedMove'], ['battlers', '*', 'lastPrintedMove'], zeroToNull)
  // gLastHitByType's 0 is TYPE_NORMAL and is also what a zeroed field holds
  // (battle_main.c:213). gLastHitBy is BATTLER_NONE (0xFF) while no hit has
  // landed (create.ts:394, constants.ts:96), which distinguishes "unset" (TS
  // null) from a genuine Normal hit (TS 'NORMAL').
  rule(
    ['battlers', '*', 'lastHitByType'],
    ['battlers', '*', 'lastHitByType'],
    (v, snapshot, cPath) => {
      const battlerId = cPath?.[1] ?? -1
      const by = getPath(snapshot, ['battlers', battlerId, 'lastHitBy'])
      if (by === 0xff) return null
      return typeName(v)
    },
    true,
  )
  rule(['battlers', '*', 'choicedMove'], ['battlers', '*', 'choicedMove'], zeroToNull)
  for (const name of ['monToSwitchIntoId', 'aiMonToSwitchIntoId', 'resourceFlags']) {
    rule(['battlers', '*', name], ['battlers', '*', name], asNumber)
  }
  // applied verbatim: the TS writes these spellings itself (usedHeldItem null:
  // endTurn.ts:1304, moveEnd.ts:6375, moveEffects.ts:4039, :11230; changedItem
  // null: moveEnd.ts:8023, moveEffects.ts:9483; ateBerry true: moveEffects.ts:
  // 9193). "Absent" on the fresh TS side is only forgiven at compare time --
  // see EQUIVALENT_SPELLINGS.
  for (const name of ['usedHeldItem', 'changedItem']) {
    rule(['battlers', '*', name], ['battlers', '*', name])
  }
  rule(['battlers', '*', 'ateBerry'], ['battlers', '*', 'ateBerry'], asBool)
  // Atomic: the C array is [3] and the TS field is a 2-tuple that is absent
  // while neutral, so the whole field has to be converted as one value.
  rule(['battlers', '*', 'roostTypes'], ['battlers', '*', 'roostTypes'], roostTypesToTs)
  for (const name of ['on', 'set', 'broken', 'partyId']) {
    rule(['battlers', '*', 'illusion', name], ['battlers', '*', 'illusion', name], name === 'partyId' ? asNumber : asBool)
  }

  // ---- sides (SideState / SideTimerState) --------------------------------
  // ateBerry: gBattleStruct->ateBerry[side], bit N = party slot N (C order).
  for (const name of ['statuses', 'faintedCount', 'ateBerry']) {
    rule(['sides', '*', name], ['sides', '*', name], asNumber)
  }
  for (let i = 0; i < 6; i++) {
    rule(['sides', '*', 'timesDamaged', i], ['sides', '*', 'timesDamaged', i], asNumber)
  }
  for (const name of [
    'reflect', 'lightscreen', 'mist', 'safeguard', 'followme', 'auroraVeil', 'tailwind', 'luckyChant',
    'spiderWeb', 'swamp', 'fireSea', 'rainbow', 'smokescreen', 'quickGuard',
  ]) {
    rule(['sides', '*', 'timers', `started.${name}`], ['sides', '*', 'timers', 'started', name], asBool)
  }
  sameSideTimers([
    'reflectTimer', 'reflectBattlerId', 'lightscreenTimer', 'lightscreenBattlerId', 'mistTimer',
    'mistBattlerId', 'safeguardTimer', 'safeguardBattlerId', 'followmeTimer', 'spikesAmount',
    'toxicSpikesAmount', 'stealthRockType', 'auroraVeilTimer', 'auroraVeilBattlerId', 'tailwindTimer',
    'tailwindBattlerId', 'luckyChantTimer', 'luckyChantBattlerId', 'retaliateTimer', 'stickyWebTimer',
    'swampTimer', 'fireSeaTimer', 'rainbowTimer', 'smokescreenTimer', 'smokescreenBattler', 'followmeTarget',
    'quickGuardTimer',
  ], asNumber)
  sameSideTimers(['followmePowder', 'hotCoals', 'caltrops', 'foamyWeb'], asBool)

  // ---- side party (SimPartyMon) ------------------------------------------
  rule(['sides', '*', 'party', '*', 'species'], ['sides', '*', 'party', '*', 'speciesId'])
  for (const name of ['hp', 'maxHp', 'level', 'abilityNum', 'status1']) {
    rule(['sides', '*', 'party', '*', name], ['sides', '*', 'party', '*', name], asNumber)
  }
  for (let i = 0; i < 4; i++) {
    rule(['sides', '*', 'party', '*', 'moves', i], ['sides', '*', 'party', '*', 'moves', i])
    rule(['sides', '*', 'party', '*', 'pp', i], ['sides', '*', 'party', '*', 'pp', i], asNumber)
  }
  rule(['sides', '*', 'party', '*', 'item'], ['sides', '*', 'party', '*', 'itemId'])
  for (const cStat of ['atk', 'def_', 'spe', 'spatk', 'spdef']) {
    const tsStat = cStat === 'def_' ? 'def' : cStat
    rule(['sides', '*', 'party', '*', 'stats', cStat], ['sides', '*', 'party', '*', 'rawStats', tsStat], asNumber)
  }
  rule(['sides', '*', 'party', '*', 'nature'], ['sides', '*', 'party', '*', 'nature'])
  rule(['sides', '*', 'party', '*', 'hpType'], ['sides', '*', 'party', '*', 'hiddenPowerType'], typeName)
  rule(['sides', '*', 'party', '*', 'speedDown'], ['sides', '*', 'party', '*', 'speedDown'], asBool)
  rule(['sides', '*', 'party', '*', 'gender'], ['sides', '*', 'party', '*', 'gender'])
  for (const cStat of ['hp', 'atk', 'def_', 'spe', 'spatk', 'spdef']) {
    const tsStat = cStat === 'def_' ? 'def' : cStat
    rule(['sides', '*', 'party', '*', 'evs', cStat], ['sides', '*', 'party', '*', 'evs', tsStat], asNumber)
  }

  // ---- field (FieldState / FieldTimerState) ------------------------------
  for (const name of ['statuses', 'weather', 'weatherDuration']) {
    rule(['field', name], ['field', name], asNumber)
  }
  for (const name of ['wishCounter', 'wishPartyId', 'futureSightCounter', 'futureSightPower', 'futureSightAttacker']) {
    for (let i = 0; i < 4; i++) {
      rule(['field', name, i], ['field', name, i], asNumber)
    }
  }
  // futureSightMove holds move ids snap.py already resolved to MOVE_* strings.
  for (let i = 0; i < 4; i++) {
    rule(['field', 'futureSightMove', i], ['field', 'futureSightMove', i], identity)
  }
  for (const name of [
    'mudSport', 'waterSport', 'wonderRoom', 'magicRoom', 'trickRoom', 'terrain', 'gravity', 'fairyLock',
    'inverseRoom', 'weather', 'quash', 'clearSkiesTimer',
  ]) {
    rule(['field', 'timers', `started.${name}`], ['field', 'timers', 'started', name], asBool)
  }
  sameFieldTimers([
    'mudSportTimer', 'waterSportTimer', 'wonderRoomTimer', 'magicRoomTimer', 'trickRoomTimer', 'terrainTimer',
    'terrainBattlerId', 'gravityTimer', 'fairyLockTimer', 'inverseRoomTimer', 'quashTimer', 'fogReturnTimer',
    'clearSkiesTimer',
  ], asNumber)
  sameFieldTimers(['neutralizingGas'], asBool)

  // ---- battleHistory (BattleHistoryState) --------------------------------
  for (let i = 0; i < 4; i++) {
    rule(['battleHistory', 'itemEffects', i], ['battleHistory', 'itemEffects', i], asNumber)
    rule(['battleHistory', 'moveHistoryIndex', i], ['battleHistory', 'moveHistoryIndex', i], asNumber)
    rule(['battleHistory', 'trainerItems', i], ['battleHistory', 'trainerItems', i])
    for (let j = 0; j < 4; j++) {
      rule(['battleHistory', 'usedMoves', i, j], ['battleHistory', 'usedMoves', i, j])
    }
    for (let j = 0; j < 3; j++) {
      rule(['battleHistory', 'moveHistory', i, j], ['battleHistory', 'moveHistory', i, j])
    }
  }
  rule(['battleHistory', 'itemsNo'], ['battleHistory', 'itemsNo'], asNumber)

  // ---- glob (BattleState's own top-level scalars) ------------------------
  rule(['glob', 'battleOutcome'], ['battleOutcome'], battleOutcome)
  for (const name of ['battlersCount', 'absentBattlerFlags', 'field_91', 'battleTypeFlags', 'aiFlags', 'turnCount', 'statStageCheckState', 'stickyWebUser', 'lastMoveFailed', 'currentBattleEvent']) {
    rule(['glob', name], [name], asNumber)
  }
  rule(['glob', 'aiSwitchMon'], ['aiSwitchMon'], asBool)
  rule(['glob', 'processingExtraAttacks'], ['processingExtraAttacks'], asBool)
  rule(['glob', 'battleEventsDone'], ['battleEventsDone'], asBool)
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 7; j++) {
      rule(['glob', 'statChangesToCheck', i, j], ['statChangesToCheck', i, j], asNumber)
    }
  }
  rule(['glob', 'lastUsedMove'], ['lastUsedMove'])
  for (let i = 0; i < 4; i++) {
    rule(['glob', 'lastTakenMove', i], ['lastTakenMove', i])
    rule(['glob', 'wrappedMove', i], ['wrappedMove', i])
    rule(['glob', 'lockedMoves', i], ['lockedMoves', i])
    rule(['glob', 'chosenMovePositions', i], ['chosenMovePositions', i], asNumber)
    rule(['glob', 'moveTarget', i], ['moveTarget', i], asNumber)
    rule(['glob', 'wrappedBy', i], ['wrappedBy', i], asNumber)
    for (let j = 0; j < 4; j++) {
      rule(['glob', 'lastTakenMoveFrom', i, j], ['lastTakenMoveFrom', i, j])
    }
  }
  rule(['glob', 'lastBattleEvent'], ['lastBattleEvent'], zeroToNull)

  // Empty arrays are leaves in the walk; a whole-array identity rule covers
  // them. Non-empty arrays are walked element-wise by the rules below.
  rule(['glob', 'queuedExtraAttacks'], ['queuedExtraAttacks'])
  rule(['glob', 'queuedSwitches'], ['queuedSwitches'])
  rule(['glob', 'battleEvents'], ['battleEvents'])
  for (const name of ['ability', 'move', 'movePower', 'attacker', 'target', 'movePos']) {
    rule(['glob', 'queuedExtraAttacks', '*', name], ['queuedExtraAttacks', '*', name],
      name === 'ability' || name === 'move' ? identity : asNumber)
  }
  for (const name of ['prankster', 'falseSwipe']) {
    rule(['glob', 'queuedExtraAttacks', '*', name], ['queuedExtraAttacks', '*', name], asBool)
  }
  for (const name of ['ability', 'cause', 'script']) {
    rule(['glob', 'queuedSwitches', '*', name], ['queuedSwitches', '*', name])
  }
  for (const name of ['setAbilityState']) {
    rule(['glob', 'queuedSwitches', '*', name], ['queuedSwitches', '*', name], asBool)
  }
  for (const name of ['switchingBattler', 'sourceBattler']) {
    rule(['glob', 'queuedSwitches', '*', name], ['queuedSwitches', '*', name], asNumber)
  }
  // snap.py resolves BattleEvent::id to its BATTLE_EVENT_* name (battleEvents.ts holds strings).
  rule(['glob', 'battleEvents', '*', 'id'], ['battleEvents', '*', 'id'])
  for (const name of ['data0', 'data1']) {
    rule(['glob', 'battleEvents', '*', name], ['battleEvents', '*', name], asNumber)
  }

  // mega (MegaEvolutionState)
  for (let i = 0; i < 4; i++) {
    rule(['glob', 'mega', 'alreadyEvolved', i], ['mega', 'alreadyEvolved', i], asBool)
    rule(['glob', 'mega', 'evolvedSpecies', i], ['mega', 'evolvedSpecies', i], speciesRef)
    rule(['glob', 'mega', 'primalRevertedSpecies', i], ['mega', 'primalRevertedSpecies', i], speciesRef)
  }
  for (let i = 0; i < 2; i++) {
    rule(['glob', 'mega', 'evolvedPartyIds', i], ['mega', 'evolvedPartyIds', i], asNumber)
    rule(['glob', 'mega', 'primalRevertedPartyIds', i], ['mega', 'primalRevertedPartyIds', i], asNumber)
  }
  for (let i = 0; i < 6; i++) {
    rule(['glob', 'mega', 'playerBaseSpecies', i], ['mega', 'playerBaseSpecies', i], speciesRef)
  }
  for (const name of ['battlerId', 'toEvolve', 'triggerSpriteId']) {
    rule(['glob', 'mega', name], ['mega', name], asNumber)
  }
  for (const name of ['isPrimalReversion', 'isWishMegaEvo', 'playerSelect']) {
    rule(['glob', 'mega', name], ['mega', name], asBool)
  }
  for (const name of ['playerEvolvedSpecies', 'playerPrimalRevertedSpecies']) {
    rule(['glob', 'mega', name], ['mega', name], speciesRef)
  }
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 4; j++) {
      for (let k = 0; k < 2; k++) {
        rule(['glob', 'singleUseAbility', i, j, k], ['singleUseAbility', i, j, k], asNumber)
      }
    }
  }

  return rules
}

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

function matchPattern(pattern: PathSeg[], path: PathSeg[]): PathSeg[] | null {
  if (pattern.length !== path.length) return null
  const captures: PathSeg[] = []
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '*') captures.push(path[i])
    else if (pattern[i] !== path[i]) return null
  }
  return captures
}

function substitute(pattern: PathSeg[], captures: PathSeg[]): PathSeg[] {
  let next = 0
  return pattern.map((seg) => {
    if (seg !== '*') return seg
    if (next >= captures.length) throw new Error('bridge: TS path pattern has more wildcards than C path')
    return captures[next++]
  })
}

export function formatPath(path: PathSeg[]): string {
  let out = ''
  for (const seg of path) {
    if (typeof seg === 'number') out += `[${seg}]`
    else out += out ? `.${seg}` : seg
  }
  return out
}

export function normalizePath(path: PathSeg[]): PathSeg[] {
  return path.map((seg) => (typeof seg === 'number' ? '*' : seg))
}

/** True when `path` matches any normalised pattern (`'*'` matches any single
 * segment, whether an array index or an object key). */
function matchesAny(path: PathSeg[], patterns: PathSeg[][]): boolean {
  return patterns.some((pattern) => matchPattern(pattern, path) !== null)
}

/** Arrays the converter table maps as ONE value rather than element-wise, so a
 * conversion can drop the whole field when the C value is its neutral sentinel
 * (`roostTypes`). Normalised patterns; used both by `walkLeaves` and by
 * `buildConverters`. */
const ATOMIC_PATHS: PathSeg[][] = [
  ['battlers', '*', 'roostTypes'],
]

function isAtomicPath(path: PathSeg[]): boolean {
  return ATOMIC_PATHS.some((pattern) => matchPattern(pattern, path) !== null)
}

/** True for the base path of `sides[*].party`, whose C snapshots can hold
 * trailing `null` slots for a party shorter than PARTY_SIZE (snap.py's
 * party_mon returns None for an empty slot). */
function isSidePartyArrayPath(base: PathSeg[]): boolean {
  return base.length === 3 && base[0] === 'sides' && base[2] === 'party'
}

/** Every leaf of a JSON-like value. An empty array/object is itself a leaf
 * (there is nothing below it to map element-wise). A path in `atomicPaths`
 * stops descending and is emitted whole. */
export function walkLeaves(
  value: unknown,
  base: PathSeg[] = [],
  out: PathSeg[][] = [],
  atomic: (path: PathSeg[]) => boolean = isAtomicPath,
): PathSeg[][] {
  if (Array.isArray(value)) {
    if (value.length === 0 || atomic(base)) {
      out.push(base.slice())
      return out
    }
    for (let i = 0; i < value.length; i++) {
      // A C party shorter than PARTY_SIZE has `null` in its trailing slots;
      // there are no fields to walk on them.
      if (isSidePartyArrayPath(base) && (value[i] === null || value[i] === undefined)) continue
      walkLeaves(value[i], base.concat([i]), out, atomic)
    }
    return out
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as object)
    if (keys.length === 0) {
      out.push(base.slice())
      return out
    }
    for (const key of keys) walkLeaves((value as Record<string, unknown>)[key], base.concat([key]), out, atomic)
    return out
  }
  out.push(base.slice())
  return out
}

function getPath(root: unknown, path: PathSeg[]): unknown {
  let cur: unknown = root
  for (const seg of path) {
    if (cur === null || cur === undefined) return undefined
    cur = (cur as Record<PathSeg, unknown>)[seg]
  }
  return cur
}

function setPath(root: unknown, path: PathSeg[], value: unknown): void {
  let cur = root as Record<PathSeg, unknown>
  for (let i = 0; i < path.length - 1; i++) {
    const seg = path[i]
    const next = path[i + 1]
    const existing = cur[seg]
    if (existing === null || existing === undefined || typeof existing !== 'object') {
      cur[seg] = typeof next === 'number' ? [] : {}
    }
    cur = cur[seg] as Record<PathSeg, unknown>
  }
  cur[path[path.length - 1]] = value
}

function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => cloneValue(v)) as unknown as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as object)) {
      out[key] = cloneValue((value as Record<string, unknown>)[key])
    }
    return out as T
  }
  return value
}

/** Marker for "this field is absent" after `canonicalCompareValue`; a unique
 * symbol so it can never collide with a real snapshot or state value. */
const ABSENT = Symbol('bridge.absent')

/** Rewrites one of the two spellings in EQUIVALENT_SPELLINGS to the shared
 * absent marker, so `diffSnapshot` treats them as equal. No other path is
 * touched. */
function canonicalCompareValue(path: PathSeg[], value: unknown): unknown {
  for (const equivalence of EQUIVALENT_SPELLINGS) {
    if (matchPattern(equivalence.path, path) === null) continue
    return equivalence.absent.includes(value) ? ABSENT : value
  }
  return value
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false
    return true
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ak = Object.keys(a as object)
    const bk = Object.keys(b as object)
    if (ak.length !== bk.length) return false
    for (const key of ak) {
      if (!deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false
    }
    return true
  }
  return false
}

// ---------------------------------------------------------------------------
// Party order
//
// The C harness puts the lead at party slot 0 (`gBattlerPartyIndexes` is
// filled from the lead-first party order), while the TS fixture keeps its own
// team order. `sides[*].party` therefore has to be permuted into C order before
// any leaf is written or compared, and every TS field that stores a party
// slot has to ride the same permutation. The permutation is derived by
// matching species names, not by trusting the two arrays to be aligned.
// ---------------------------------------------------------------------------

/** The three snapshot arrays whose length is data, not a fixed struct size. */
const VARIABLE_ARRAYS = ['queuedExtraAttacks', 'queuedSwitches', 'battleEvents'] as const
type VariableArrayName = (typeof VARIABLE_ARRAYS)[number]

interface PartyOrder {
  /** C (new) party index -> TS (old) party index. */
  newToOld: number[]
  /** TS (old) party index -> C (new) party index. */
  oldToNew: Map<number, number>
}

function speciesIdOfPartyMon(mon: unknown): string | null {
  if (!mon || typeof mon !== 'object') return null
  const value = (mon as Record<string, unknown>).speciesId
  return typeof value === 'string' ? value : null
}

function speciesOfCSidePartyMon(mon: unknown): string | null {
  if (!mon || typeof mon !== 'object') return null
  const value = (mon as Record<string, unknown>).species
  return typeof value === 'string' ? value : null
}

/** Permutation from TS party order to C party order, by species.
 *
 * Exact species matches are taken first, in order of appearance; any C mon still
 * unmatched then matches a TS mon through its base species (`baseSpecies` maps
 * a Mega/primal form to the base the fresh session holds), again in order of
 * appearance. Duplicate species are consumed in order. A C mon with neither an
 * exact nor a base match is a hard error: guessing a slot would silently mix
 * two different mons. */
export function computeSidePartyOrder(
  stateSide: SideState | undefined,
  cSide: unknown,
  side: number,
  baseSpecies?: BaseSpeciesLookup,
): PartyOrder {
  const tsParty = stateSide?.party ?? []
  const cParty = cSide && typeof cSide === 'object' ? (cSide as Record<string, unknown>).party : undefined
  const allCMons = Array.isArray(cParty) ? cParty : []
  // The C game keeps party mons contiguous, so a party shorter than the fixed
  // PARTY_SIZE array has empty slots at the end (snap.py emits null for a
  // species-0 slot). Drop those trailing empties before matching.
  let cLength = allCMons.length
  while (cLength > 0 && speciesOfCSidePartyMon(allCMons[cLength - 1]) === null) cLength--
  const cMons = allCMons.slice(0, cLength)

  const queues = new Map<string, number[]>()
  tsParty.forEach((mon, index) => {
    const species = speciesIdOfPartyMon(mon)
    if (species === null) return
    const queue = queues.get(species)
    if (queue) queue.push(index)
    else queues.set(species, [index])
  })

  // -1 = not matched yet.
  const newToOld: number[] = new Array<number>(cMons.length).fill(-1)
  const used = new Set<number>()

  // Pass 1: exact species, in C order of appearance.
  for (let index = 0; index < cMons.length; index++) {
    const species = speciesOfCSidePartyMon(cMons[index])
    const queue = species === null ? undefined : queues.get(species)
    const oldIndex = queue?.shift()
    if (oldIndex === undefined) continue
    newToOld[index] = oldIndex
    used.add(oldIndex)
  }

  // Pass 2: through the base species (a Mega/primal form in the C party vs the
  // base form in a fresh TS party), in C order of appearance.
  for (let index = 0; index < cMons.length; index++) {
    if (newToOld[index] !== -1) continue
    const species = speciesOfCSidePartyMon(cMons[index])
    const base = species === null ? undefined : baseSpecies?.get(species)
    if (base === undefined) continue
    for (let oldIndex = 0; oldIndex < tsParty.length; oldIndex++) {
      if (used.has(oldIndex)) continue
      if (speciesIdOfPartyMon(tsParty[oldIndex]) !== base) continue
      newToOld[index] = oldIndex
      used.add(oldIndex)
      break
    }
  }

  for (let index = 0; index < cMons.length; index++) {
    if (newToOld[index] !== -1) continue
    const species = speciesOfCSidePartyMon(cMons[index])
    throw new Error(`bridge: side ${side} C party[${index}] species ${String(species)} has no TS party match (exact or base)`)
  }

  // TS mons the snapshot does not name keep their relative order after the C
  // ones; the C snapshot will simply not overwrite them.
  for (let index = 0; index < tsParty.length; index++) {
    if (!used.has(index)) newToOld.push(index)
  }

  const oldToNew = new Map<number, number>()
  newToOld.forEach((oldIndex, newIndex) => oldToNew.set(oldIndex, newIndex))
  return { newToOld, oldToNew }
}

/** A stored party index -> its index in C order. Values outside the party
 * (the PARTY_SIZE "none" sentinel, 0xFF, ...) pass through unchanged. */
function remapPartyIndex(value: number, order: PartyOrder): number {
  return order.oldToNew.get(value) ?? value
}

/** A per-side party bitmask (evolvedPartyIds / primalRevertedPartyIds). Bits
 * above the party length are preserved rather than dropped. */
function remapPartyBitmask(mask: number, order: PartyOrder): number {
  let out = mask & ~((1 << order.newToOld.length) - 1)
  order.newToOld.forEach((oldIndex, newIndex) => {
    if (mask & (1 << oldIndex)) out |= 1 << newIndex
  })
  return out
}

function reorderPartyArray<T>(array: T[], order: PartyOrder): T[] {
  return order.newToOld.map((oldIndex) => array[oldIndex])
}

/** Same reorder for a fixed-length array that may be shorter than the party,
 * filling missing slots with the struct's zero value. */
function reorderPartyArrayWithDefault<T>(array: T[], order: PartyOrder, fallback: T): T[] {
  return order.newToOld.map((oldIndex) => array[oldIndex] ?? fallback)
}

function partyOrders(state: BattleState, snap: CSnapshot, baseSpecies?: BaseSpeciesLookup): [PartyOrder, PartyOrder] {
  const cSides = Array.isArray(snap.sides) ? snap.sides : []
  return [
    computeSidePartyOrder(state.sides[0], cSides[0], 0, baseSpecies),
    computeSidePartyOrder(state.sides[1], cSides[1], 1, baseSpecies),
  ]
}

/** Deep copy of `state` with both parties in C order and every party-indexed
 * field remapped through the same permutation. */
function reorderPartyIndices(state: BattleState, snap: CSnapshot, baseSpecies?: BaseSpeciesLookup): BattleState {
  const out = cloneValue(state)
  const orders = partyOrders(state, snap, baseSpecies)

  for (const side of [0, 1] as const) {
    const order = orders[side]
    out.sides[side].party = reorderPartyArray(out.sides[side].party, order)
    out.sides[side].timesDamaged = reorderPartyArrayWithDefault(out.sides[side].timesDamaged, order, 0)
    out.sides[side].ateBerry = remapPartyBitmask(out.sides[side].ateBerry, order)
  }

  for (const battler of out.battlers) {
    if (!battler) continue
    const order = orders[battler.id & 1]
    battler.partyIndex = remapPartyIndex(battler.partyIndex, order)
    battler.monToSwitchIntoId = remapPartyIndex(battler.monToSwitchIntoId, order)
    battler.aiMonToSwitchIntoId = remapPartyIndex(battler.aiMonToSwitchIntoId, order)
    // illusion.partyId is only written when SetIllusionMon finds a disguise
    // target and sets `on` (battle_util.c:8316-8319); ClearIllusionMon's zero
    // (battle_util.c:8294) is the "no disguise" sentinel, so remapping it would
    // turn a shared 0 into a spurious party diff.
    if (battler.illusion.on) battler.illusion.partyId = remapPartyIndex(battler.illusion.partyId, order)
  }

  // wishPartyId is only meaningful while wishCounter is non-zero (struct
  // WishFutureKnock, battle.h:338-339; AllocZeroed leaves both 0). The C 0 in
  // the unset state and the TS's own 0 are the same value, so remapping an
  // inactive slot would invent a party diff.
  for (let battlerId = 0; battlerId < out.field.wishPartyId.length; battlerId++) {
    if (out.field.wishCounter[battlerId] === 0) continue
    out.field.wishPartyId[battlerId] = remapPartyIndex(out.field.wishPartyId[battlerId], orders[battlerId & 1])
  }

  for (const side of [0, 1] as const) {
    out.mega.evolvedPartyIds[side] = remapPartyBitmask(out.mega.evolvedPartyIds[side], orders[side])
    out.mega.primalRevertedPartyIds[side] = remapPartyBitmask(
      out.mega.primalRevertedPartyIds[side],
      orders[side],
    )
  }
  // playerBaseSpecies is player-side-only (`u16 playerBaseSpecies[PARTY_SIZE]`).
  out.mega.playerBaseSpecies = reorderPartyArrayWithDefault(out.mega.playerBaseSpecies, orders[0], null)

  // `singleUseAbility[partyIndex][abilitySlot][side]`: reorder the first
  // dimension independently per side, because both parties share the array.
  const source = cloneValue(state.singleUseAbility)
  for (const side of [0, 1] as const) {
    const order = orders[side]
    order.newToOld.forEach((oldIndex, newIndex) => {
      const newRow = out.singleUseAbility[newIndex]
      const oldRow = source[oldIndex]
      if (!newRow || !oldRow) return
      for (let slot = 0; slot < newRow.length; slot++) {
        if (!Array.isArray(newRow[slot])) continue
        newRow[slot][side] = Array.isArray(oldRow[slot]) ? (oldRow[slot][side] ?? 0) : 0
      }
    })
  }

  return out
}

/** The C length of one of the variable-length glob arrays, or null when the
 * snapshot does not carry it as an array. */
function variableArrayLength(snap: CSnapshot, name: VariableArrayName): number | null {
  const value = getPath(snap, ['glob', name])
  return Array.isArray(value) ? value.length : null
}

// ---------------------------------------------------------------------------
// The converter table
// ---------------------------------------------------------------------------

/** Materialises this snapshot's C-leaf -> TS-leaf table. Both public functions
 * call it, so they cannot disagree about a mapping.
 *
 * `speciesNames` is accepted only for source compatibility (diffturn.test.ts
 * still passes one); snap.py now emits SPECIES_* names, so it is unused. */
export function buildConverters(snap: CSnapshot, _speciesNames?: SpeciesNameLookup): Converter[] {
  const rules = buildRules()
  const converters: Converter[] = []
  for (const cPath of walkLeaves(snap)) {
    for (const rule of rules) {
      const captures = matchPattern(rule.c, cPath)
      if (!captures) continue
      const convert = rule.context
        ? (value: unknown): unknown => rule.convert(value, snap, cPath)
        : rule.convert
      converters.push({ c: cPath, ts: substitute(rule.ts, captures), convert })
      break
    }
  }
  return converters
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Returns a deep copy of `state` with every field the snapshot carries
 * overwritten from it. Fields the snapshot does not carry (rng, tier, aiFlags
 * when absent, ...) keep the caller's value, and the input is not mutated.
 *
 * The returned state's `sides[*].party` is in C order; every party index the
 * snapshot does not overwrite has been remapped to match.
 *
 * `baseSpecies` lets the party reorder match a C Mega/primal form to the base
 * species a fresh TS session holds; without it a form with no exact TS match is
 * a hard error (see `computeSidePartyOrder`).
 *
 * `speciesNames` is accepted only for source compatibility and is ignored (see
 * `buildConverters`). */
export function applySnapshot(
  state: BattleState,
  snap: CSnapshot,
  speciesNames?: SpeciesNameLookup,
  baseSpecies?: BaseSpeciesLookup,
): BattleState {
  const out = reorderPartyIndices(state, snap, baseSpecies)
  // A non-empty C array is walked element-wise, so the element converters
  // never touch a stale tail. Truncate to the C length first; a longer C array
  // grows back as its leaves are written.
  for (const name of VARIABLE_ARRAYS) {
    const length = variableArrayLength(snap, name)
    if (length === null) continue
    const current = getPath(out, [name])
    if (Array.isArray(current)) setPath(out, [name], current.slice(0, length))
  }
  for (const converter of buildConverters(snap, speciesNames)) {
    const cValue = getPath(snap, converter.c)
    setPath(out, converter.ts, cloneValue(converter.convert(cValue)))
  }
  return out
}

/** One entry per mapped leaf whose converted C value differs from `state`'s.
 * Paths are formatted like `battlers[0].mon.hp`. The comparison runs against a
 * party-reordered copy, so a fresh state that differs only in team order
 * produces no party diffs. A variable-length glob array whose length differs
 * is reported once, as `<name>.length`, instead of as N stale element diffs.
 *
 * `speciesNames` is accepted only for source compatibility and is ignored (see
 * `buildConverters`). */
export function diffSnapshot(
  state: BattleState,
  snap: CSnapshot,
  speciesNames?: SpeciesNameLookup,
  baseSpecies?: BaseSpeciesLookup,
): FieldDiff[] {
  const reordered = reorderPartyIndices(state, snap, baseSpecies)
  const diffs: FieldDiff[] = []
  const lengthMismatches = new Set<VariableArrayName>()
  for (const name of VARIABLE_ARRAYS) {
    const cValue = getPath(snap, ['glob', name])
    if (!Array.isArray(cValue)) continue
    const tsValue = getPath(reordered, [name])
    const tsLength = Array.isArray(tsValue) ? tsValue.length : 0
    if (cValue.length !== tsLength) {
      diffs.push({ path: `${name}.length`, c: cValue.length, ts: tsLength })
      lengthMismatches.add(name)
    }
  }
  for (const converter of buildConverters(snap, speciesNames)) {
    if (lengthMismatches.has(converter.ts[0] as VariableArrayName)) continue
    const cValue = converter.convert(getPath(snap, converter.c))
    const tsValue = getPath(reordered, converter.ts)
    if (!deepEqual(canonicalCompareValue(converter.ts, cValue), canonicalCompareValue(converter.ts, tsValue))) {
      diffs.push({ path: formatPath(converter.ts), c: cValue, ts: tsValue })
    }
  }
  return diffs
}

// ---------------------------------------------------------------------------
// Explicitly unmapped fields
// ---------------------------------------------------------------------------

/** Snapshot leaves with no TS counterpart. Paths are normalised (array indices
 * -> '*'). A snapshot leaf left out of both this list and the converter table
 * fails bridge.test.ts. */
export const UNMAPPED_C: UnmappedEntry[] = [
  { path: ['battlers', '*', 'mon', 'speciesNum'], reason: 'numeric species id; SimBattleMon keys species by SPECIES_* string only' },
  { path: ['battlers', '*', 'mon', 'personality'], reason: 'not modelled (state.ts SimBattleMon doc: gender is carried instead)' },
  { path: ['battlers', '*', 'mon', 'extraAbilities', '*'], reason: 'Hell-mode extra ability slots; state.ts omits them (backlog)' },
  { path: ['battlers', '*', 'transformedPersonality'], reason: 'duplicate of volatiles.transformedMonPersonality, the modelled home' },
  { path: ['battlers', '*', 'turn', 'restoredBattlerSprite'], reason: 'graphics only; TurnState omits it' },
  { path: ['sides', '*', 'party', '*', 'speciesNum'], reason: 'numeric species id; no TS counterpart' },
  { path: ['sides', '*', 'party', '*', 'personality'], reason: 'not modelled; SimPartyMon carries gender instead' },
  { path: ['glob', 'difficulty'], reason: 'save difficulty nibble; TS carries `tier` (ace|elite|hell), a different vocabulary' },
  { path: ['glob', 'hitMarker'], reason: 'gHitMarker bitmask; TS derives only myceliumMightMarker from it' },
  { path: ['glob', 'rng'], reason: 'gRngValue; the sim uses its own RandomSource (state.rng), bit-exactness given up' },
  { path: ['glob', 'mainFunc'], reason: 'debug/control-flow symbol, not battle state' },
  { path: ['glob', 'battleCommunication', '*'], reason: 'gBattleCommunication scratch bytes, not modelled' },
  { path: ['glob', 'aiScoreLast', '*'], reason: 'AI_ThinkingStruct scratch scores, not carried' },
  { path: ['glob', 'aiMoveOrAction', '*'], reason: 'AI scratch, not carried' },
  // glob.battleEvents[*].id is mapped: snap.py resolves the numeric EventEnum to BATTLE_EVENT_*.
  // `meta` (fight/trainer/seed/turn/tag/slots/mechanics/detail) is capture metadata, not
  // BattleState; unconvertedSnapshotPaths skips the whole subtree.
]

/** TS leaves (BattlerState / SideState / FieldState) with no snapshot
 * counterpart. Paths are normalised. Checked by bridge.test.ts. */
export const UNMAPPED_TS: UnmappedEntry[] = [
  { path: ['battlers', '*', 'mon', 'evs', '*'], reason: 'snap.py battle_mon() omits EVs; SimBattleMon.evs is optional and not in struct BattlePokemon' },
  { path: ['battlers', '*', 'volatiles', 'mimicryState'], reason: 'the C keeps this in AbilityStates (include/battle_util.h), which snap.py does not dump' },
  { path: ['battlers', '*', 'volatiles', 'flashFire'], reason: 'RESOURCE_FLAG_FLASH_FIRE lives in gBattleResources->flags; the dumped VolatileStruct has no such field' },
  { path: ['sides', '*', 'party', '*', 'abilities', 'ability'], reason: 'snap.py party_mon() does not emit abilities (not among the struct fields it dumps)' },
  { path: ['sides', '*', 'party', '*', 'abilities', 'innates', '*'], reason: 'snap.py party_mon() does not emit abilities (not among the struct fields it dumps)' },
  { path: ['sides', '*', 'party', '*', 'types', '*'], reason: 'party_mon() does not emit types; the sim recomputes them at switch-in' },
]

/** One "nothing here" spelling the C and the TS each produce on their own.
 * The bridge applies the C value verbatim (a converter that rewrote it would
 * invent diffs against the TS's own writer mid-battle) and `diffSnapshot`
 * compares the listed spellings as equal for that path only -- no other path
 * gets loose comparison. */
export interface SpellingEquivalence {
  /** Normalised TS leaf path pattern. */
  path: PathSeg[]
  /** Values on either side that mean the same absent state. */
  absent: unknown[]
  reason: string
}

export const EQUIVALENT_SPELLINGS: SpellingEquivalence[] = [
  {
    path: ['battlers', '*', 'usedHeldItem'],
    absent: [undefined, null],
    reason:
      'C null (ITEM_NONE, never used) == TS field absent; the TS writes null itself ' +
      '(endTurn.ts:1304, moveEnd.ts:6375, moveEffects.ts:4039, :11230)',
  },
  {
    path: ['battlers', '*', 'changedItem'],
    absent: [undefined, null],
    reason: 'C null (ITEM_NONE) == TS field absent; the TS writes null itself (moveEnd.ts:8023, moveEffects.ts:9483)',
  },
  {
    path: ['battlers', '*', 'ateBerry'],
    absent: [undefined, false],
    reason: 'C false == TS flag absent; the only TS writer sets true (moveEffects.ts:9193)',
  },
]

/** Snapshot leaves neither mapped by `buildConverters(snap)` nor listed in
 * UNMAPPED_C. Empty means the table is complete for this snapshot.
 *
 * Mapped paths are compared CONCRETELY (a Set of `formatPath`), not normalised:
 * a C leaf at an index no rule covers (`statStages[8]`, `abilities[4]`, ...)
 * must not be excused just because another index of the same array is
 * mapped. `'*'` matching survives only for the UNMAPPED lists. */
export function unconvertedSnapshotPaths(snap: CSnapshot): PathSeg[][] {
  const mapped = new Set(buildConverters(snap).map((c) => formatPath(c.c)))
  const listed = UNMAPPED_C.map((entry) => normalizePath(entry.path))
  // `meta` is capture metadata (fight/seed/turn/tag/...), never BattleState, and its
  // shape grows with the capture tool; skip the whole subtree rather than enumerate it.
  return walkLeaves(snap).filter(
    (path) => path[0] !== 'meta' && !mapped.has(formatPath(path)) && !matchesAny(path, listed),
  )
}

/** TS BattlerState/SideState/FieldState leaves neither mapped by
 * `buildConverters(snap)` nor listed in UNMAPPED_TS. Mapped paths are compared
 * concretely, same as unconvertedSnapshotPaths. */
export function unconvertedTsPaths(state: BattleState, snap: CSnapshot): PathSeg[][] {
  const mapped = new Set(buildConverters(snap).map((c) => formatPath(c.ts)))
  const listed = UNMAPPED_TS.map((entry) => normalizePath(entry.path))
  const roots: Array<[PathSeg[], unknown]> = []
  state.battlers.forEach((battler, index) => {
    if (battler) roots.push([['battlers', index], battler])
  })
  state.sides.forEach((side, index) => roots.push([['sides', index], side]))
  roots.push([['field'], state.field])
  const leaves: PathSeg[][] = []
  for (const [base, value] of roots) walkLeaves(value, base, leaves)
  return leaves.filter((path) => !mapped.has(formatPath(path)) && !matchesAny(path, listed))
}
