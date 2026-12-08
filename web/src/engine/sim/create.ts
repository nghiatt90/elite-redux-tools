// Constructors for the battle state model. Every one returns the state the game
// itself starts from, which is the zeroed struct (`AllocZeroed` / the C's `ZERO`
// macro) EXCEPT where the game explicitly writes something else immediately
// after zeroing. Those exceptions are the whole reason these are functions
// rather than object literals at each call site, and each one cites its line:
//
//   - statStages start at DEFAULT_STAT_STAGE (6), not 0 -- battle_main.c:2809
//     (SwitchInClearSetData) and :2951 (FaintClearSetData) both fill all
//     NUM_BATTLE_STATS entries.
//   - `isFirstTurn` starts at 2, not 1 and not a boolean -- battle_main.c:2899
//     and :2970, both immediately after ZERO(gVolatileStructs[...]).
//
// No behaviour here: nothing calculates a stat, resolves an ability, reads
// game data or advances a turn.

import type {
  BattlerState,
  BattleHistoryState,
  BattleState,
  FieldBeganThisTurn,
  FieldState,
  FieldTimerState,
  MegaEvolutionState,
  RandomSource,
  RoundState,
  SideBeganThisTurn,
  SideState,
  SideTimerState,
  SimBattleMon,
  SimPartyMon,
  Slot4,
  TurnState,
  VolatileBeganThisTurn,
  VolatileState,
} from './state'
import { ABILITY_SLOT_COUNT, MOVE_HISTORY_COUNT, SWITCH_IN_ABILITY_DONE_COUNT, defaultStatStages } from './state'
import { BATTLER_NONE, MAX_BATTLERS_COUNT, NUM_BATTLE_STATS, PARTY_SIZE, STAT_STAGE_CHECK_NOT_NEEDED, WEATHER_NONE } from './constants'
import { slotsForFlags } from './partySlots'
import type { InnateTier } from './innateGate'

function nullSlot4(): Slot4<string | null> {
  return [null, null, null, null]
}

export function createVolatileBeganThisTurn(): VolatileBeganThisTurn {
  return {
    violentRush: false,
    rapidResponse: false,
    readiedAction: false,
    showdownMode: false,
    fear: false,
    onTheProwl: false,
    dazed: false,
    drenched: false,
    trepidation: false,
  }
}

/** A freshly switched-in battler's VolatileStruct. `isFirstTurn` is 2 because
 * both of the game's reset paths set it to 2 right after zeroing the struct
 * (battle_main.c:2899, :2970) -- it is a two-turn countdown, not a flag, which
 * is why the field is a number here. */
export function createVolatileState(): VolatileState {
  return {
    transformedMonPersonality: 0,
    mimicryState: null,
    abilityState: new Array<number>(ABILITY_SLOT_COUNT).fill(0),
    started: createVolatileBeganThisTurn(),
    disabledMove: null,
    encoredMove: null,
    wrapAbility: null,
    protectUses: 0,
    stockpileCounter: 0,
    stockpileDef: 0,
    stockpileSpDef: 0,
    stockpileBeforeDef: 0,
    stockpileBeforeSpDef: 0,
    substituteHp: 0,
    switchInAbilityDone: new Array<boolean>(SWITCH_IN_ABILITY_DONE_COUNT).fill(false),
    battlerPreventingEscape: 0,
    battlerWithSureHit: 0,
    isFirstTurn: 2,
    rechargeTimer: 0,
    autotomizeCount: 0,
    slowStartTimer: 0,
    embargoTimer: 0,
    magnetRiseTimer: 0,
    telekinesisTimer: 0,
    healBlockTimer: 0,
    laserFocusTimer: 0,
    throatChopTimer: 0,
    encoredMovePos: 0,
    furyCutterCounter: 0,
    extraAttackLevel: 0,
    extraDefenseLevel: 0,
    extraSpAttackLevel: 0,
    extraSpDefenseLevel: 0,
    extraSpeedLevel: 0,
    disableTimer: 0,
    disableTimerStartValue: 0,
    encoreTimer: 0,
    encoreTimerStartValue: 0,
    perishSongTimer: 0,
    perishSongTimerStartValue: 0,
    rolloutCounter: 0,
    tauntTimer: 0,
    tauntTimer2: 0,
    mimickedMoves: 0,
    usedMoves: 0,
    wrapTurns: 0,
    noRetreat: false,
    tarShot: false,
    octolock: false,
    hasBeenOnBattle: false,
    substituteDestroyedThisTurn: false,
    disciplineCounter: 0,
    syrupBombIsShiny: false,
    ghastlyEchoTimer: 0,
    syrupTimer: 0,
    violentRush: false,
    rapidResponse: false,
    readiedAction: false,
    showdownMode: false,
    parasiticSpores: false,
    critBoost: 0,
    fear: false,
    onTheProwl: false,
    trickOrTreat: false,
    skyDropped: false,
    skyDroppedBy: 0,
    shouldClearSkyDrop: false,
    dazed: 0,
    trepidation: 0,
    hazardDamaged: false,
    iceStatue: false,
    usedMonotypeEntry: false,
    drenched: 0,
    flashFire: false,
  }
}

/** A zeroed RoundStruct -- `ZERO(gRoundStructs[gActiveBattler])`,
 * battle_main.c:2968. */
export function createRoundState(): RoundState {
  return {
    physicalDmg: 0,
    specialDmg: 0,
    protectMove: null,
    physicalBattlerId: 0,
    specialBattlerId: 0,
    endured: false,
    noValidMoves: false,
    helpingHand: false,
    bounceMove: false,
    stealMove: false,
    prlzImmobility: false,
    targetAffected: false,
    chargingTurn: false,
    fleeFlag: 0,
    usedImprisonedMove: false,
    loveImmobility: false,
    usedDisabledMove: false,
    usedTauntedMove: false,
    flag2Unknown: false,
    flinchImmobility: false,
    notFirstStrike: false,
    palaceUnableToUseMove: false,
    usesBouncedMove: false,
    usedHealBlockedMove: false,
    usedGravityPreventedMove: false,
    powderSelfDmg: false,
    usedThroatChopPreventedMove: false,
    statRaised: false,
    usedMicleBerry: false,
    usedCustapBerry: false,
    touchedProtectLike: false,
    disableEjectPack: false,
    statFell: false,
    quickDraw: false,
    glaiveRush: false,
    attackCancelled: false,
    afterYou: false,
    damaged: false,
    safePassage: false,
    confusionSelfDmg: false,
    waterlog: false,
  }
}

export function createTurnState(): TurnState {
  return {
    dmg: 0,
    physicalDmg: 0,
    specialDmg: 0,
    savedDmg: 0,
    parentalBondTrigger: null,
    flungItem: null,
    redirectedAbility: null,
    sturdyAbility: null,
    turnAbilityTriggers: new Array<number>(ABILITY_SLOT_COUNT).fill(0),
    gemParam: 0,
    physicalBattlerId: 0,
    specialBattlerId: 0,
    changedStatsBattlerId: 0,
    multiHitsUsed: 0,
    damagedMons: 0,
    mirrorHerbStat: 0,
    multiHitCounter: 0,
    parentalBondOn: 0,
    parentalBondInitialCount: 0,
    statLowered: false,
    intimidatedMon: false,
    scaredMon: false,
    traced: false,
    flag40: false,
    focusBanded: false,
    focusSashed: false,
    sturdied: false,
    switchInItemDone: false,
    berryReduced: false,
    gemBoost: false,
    rototillerAffected: false,
    dancerUsedMove: false,
    neutralizingGasRemoved: false,
    shouldTriggerSwitchItem: false,
    haloed: false,
    sleepTalk: false,
  }
}

export function createSideBeganThisTurn(): SideBeganThisTurn {
  return {
    reflect: false,
    lightscreen: false,
    mist: false,
    safeguard: false,
    followme: false,
    auroraVeil: false,
    tailwind: false,
    luckyChant: false,
    spiderWeb: false,
    swamp: false,
    fireSea: false,
    rainbow: false,
    smokescreen: false,
    quickGuard: false,
  }
}

export function createSideTimerState(): SideTimerState {
  return {
    started: createSideBeganThisTurn(),
    reflectTimer: 0,
    reflectBattlerId: 0,
    lightscreenTimer: 0,
    lightscreenBattlerId: 0,
    mistTimer: 0,
    mistBattlerId: 0,
    safeguardTimer: 0,
    safeguardBattlerId: 0,
    followmeTimer: 0,
    spikesAmount: 0,
    toxicSpikesAmount: 0,
    stealthRockType: 0,
    auroraVeilTimer: 0,
    auroraVeilBattlerId: 0,
    tailwindTimer: 0,
    tailwindBattlerId: 0,
    luckyChantTimer: 0,
    luckyChantBattlerId: 0,
    retaliateTimer: 0,
    stickyWebTimer: 0,
    swampTimer: 0,
    fireSeaTimer: 0,
    rainbowTimer: 0,
    smokescreenTimer: 0,
    smokescreenBattler: 0,
    followmeTarget: 0,
    followmePowder: false,
    hotCoals: false,
    caltrops: false,
    quickGuardTimer: 0,
    foamyWeb: false,
  }
}

/** One side with no hazards, no screens and the given reserve roster. */
export function createSideState(party: SimPartyMon[] = []): SideState {
  return {
    statuses: 0,
    timers: createSideTimerState(),
    faintedCount: 0,
    timesDamaged: [0, 0, 0, 0, 0, 0],
    ateBerry: 0,
    party,
  }
}

export function createFieldBeganThisTurn(): FieldBeganThisTurn {
  return {
    mudSport: false,
    waterSport: false,
    wonderRoom: false,
    magicRoom: false,
    trickRoom: false,
    terrain: false,
    gravity: false,
    fairyLock: false,
    inverseRoom: false,
    weather: false,
    quash: false,
    clearSkiesTimer: false,
  }
}

export function createFieldTimerState(): FieldTimerState {
  return {
    started: createFieldBeganThisTurn(),
    mudSportTimer: 0,
    waterSportTimer: 0,
    wonderRoomTimer: 0,
    magicRoomTimer: 0,
    trickRoomTimer: 0,
    terrainTimer: 0,
    terrainBattlerId: 0,
    gravityTimer: 0,
    fairyLockTimer: 0,
    inverseRoomTimer: 0,
    quashTimer: 0,
    fogReturnTimer: 0,
    clearSkiesTimer: 0,
    neutralizingGas: false,
  }
}

/** Clear skies, no terrain, no Room. A battle that starts under weather (a
 * Drizzle lead via applyBattleStartPass, an encounters.json field effect) sets `weather` afterwards --
 * the constructor does not decide that, because deciding it needs data. */
export function createFieldState(): FieldState {
  return {
    statuses: 0,
    weather: WEATHER_NONE,
    timers: createFieldTimerState(),
    weatherDuration: 0,
    wishCounter: new Array<number>(MAX_BATTLERS_COUNT).fill(0),
    wishPartyId: new Array<number>(MAX_BATTLERS_COUNT).fill(0),
    futureSightCounter: new Array<number>(MAX_BATTLERS_COUNT).fill(0),
    futureSightMove: new Array<string | null>(MAX_BATTLERS_COUNT).fill(null),
    futureSightPower: new Array<number>(MAX_BATTLERS_COUNT).fill(0),
    futureSightAttacker: new Array<number>(MAX_BATTLERS_COUNT).fill(0),
  }
}

/** A BattleHistory in which the AI knows nothing: no item effect observed, no
 * move revealed. That is the state SetBattlerData reads as "blank the player's
 * item and every move slot" (battle_ai_util.c:538-541), so turn one's AI
 * decisions are made against an opponent it cannot see. Arrays are
 * MAX_BATTLERS_COUNT long regardless of format, matching the C's fixed sizes. */
export function createBattleHistoryState(): BattleHistoryState {
  return {
    itemEffects: new Array<number>(MAX_BATTLERS_COUNT).fill(0),
    usedMoves: Array.from({ length: MAX_BATTLERS_COUNT }, () => nullSlot4()),
    moveHistory: Array.from({ length: MAX_BATTLERS_COUNT }, () => new Array<string | null>(MOVE_HISTORY_COUNT).fill(null)),
    moveHistoryIndex: new Array<number>(MAX_BATTLERS_COUNT).fill(0),
    trainerItems: new Array<string | null>(MAX_BATTLERS_COUNT).fill(null),
    itemsNo: 0,
  }
}

/** Puts `mon` on the field as battler `id`, coming from party slot
 * `partyIndex`. The mon's own statStages are overwritten with the neutral set
 * (battle_main.c:2809, :2951) -- a caller that wants pre-set stages applies them
 * after construction, the same way the game's Baton Pass path does. */
export function createBattlerState(id: number, mon: SimBattleMon, partyIndex: number): BattlerState {
  return {
    id,
    mon: { ...mon, statStages: defaultStatStages() },
    statuses3: 0,
    statuses4: 0,
    volatiles: createVolatileState(),
    round: createRoundState(),
    turn: createTurnState(),
    partyIndex,
    // ClearIllusionMon (battle_util.c:8294) runs at the top of SwitchInClearSetData
    // (battle_main.c:2807), and createBattlerState is the sim's switch-in rebuild. The
    // battle-start state is the same ZERO (gBattleStruct is AllocZeroed).
    illusion: { set: false, on: false, broken: false, partyId: 0 },
    lastMove: null,
    lastChosenMove: null,
    lastResultingMove: null,
    lastLandedMove: null,
    // gBattleStruct->choicedMove: AllocZeroed at battle start (the C's 0 sentinel), and SwitchInClearSetData
    // (battle_main.c:2925) / FaintClearSetData (:2980) clear it on every rebuild -- createBattlerState is that rebuild.
    choicedMove: null,
    lastHitByType: null,
    lastHitBy: BATTLER_NONE,
    takenDmg: 0,
    takenDmgBy: 0,
    lastPrintedMove: null,
    // PARTY_SIZE (6) is the game's "no pending switch" sentinel for BOTH arrays,
    // not 0 and not 0xFF: battle_main.c:3522 fills monToSwitchIntoId with
    // PARTY_SIZE across all MAX_BATTLERS_COUNT slots and :2710 does the same for
    // AI_monToSwitchIntoId, and the readers test against it by name
    // (battle_ai_switch_items.c:980, battle_ai_main.c:1408). Zero would be
    // wrong: slot 0 is a real party slot, so ShouldSwitch's reserve count
    // (battle_ai_switch_items.c:662-665) would exclude the lead's replacement.
    monToSwitchIntoId: PARTY_SIZE,
    aiMonToSwitchIntoId: PARTY_SIZE,
    sameMoveTurns: 0,
    resourceFlags: 0,
  }
}

export interface CreateBattleStateOptions {
  /** Length MAX_BATTLERS_COUNT, indexed by battler id. Singles fills 0 and 1. */
  battlers: (BattlerState | null)[]
  /** Reserve rosters, indexed by B_SIDE_PLAYER / B_SIDE_OPPONENT. */
  playerParty?: SimPartyMon[]
  opponentParty?: SimPartyMon[]
  /** `gBattleTypeFlags`. Left 0 by default: the caller supplies the format, and
   * an invented default here would silently decide singles-vs-doubles. It also gates
   * the per-side slot-range / duplicate-partyIndex roster checks -- without it there
   * is no format to check against, so only the party-length check runs. */
  battleTypeFlags?: number
  /** `AI_THINKING_STRUCT->aiFlags` -- from the trainer, so the caller supplies
   * it. See state.ts for why there is only one value for the whole battle. */
  aiFlags?: number
  /** Difficulty tier; the player's innate gate reads it (state.ts). */
  tier?: InnateTier
  rng: RandomSource
}

/** The roster checks for one side.
 *
 * The first two are the original batch's: a supplied party must be real, and an
 * active battler must point inside it. The slot-range and duplicate checks are
 * dbl-2b's, and only run when the caller supplied `battleTypeFlags` -- without the
 * format there is no range to check against, and every pre-existing hand-built
 * `createBattleState({ battlers, rng })` call predates the format and passes no flags.
 *
 * Ranges come from `slotsForFlags`, the same port of HasNoMonsToSwitch's flank split
 * (src/battle_util.c:3629-3641, :3672-3685) that `partySlotsFor` uses, so a partner
 * fight's battler 2 must start from slots [3,6) and an INGAME_PARTNER player side's
 * two battlers may not share a `partyIndex` (`battle_controllers.c:160-171` starts them
 * at 0 and 3; a duplicate would make one of them unswitchable, since switchIn refuses
 * `partyIndex === battler.partyIndex`). */
function assertRosterHoldsActiveBattlers(
  party: SimPartyMon[] | undefined,
  battlers: (BattlerState | null)[],
  side: 0 | 1,
  battleTypeFlags: number | undefined,
): void {
  if (party === undefined) return
  if (party.length === 0) throw new Error(`side ${side}: a supplied party must not be empty (omit it to opt out of outcome tracking)`)
  const seen = new Set<number>()
  battlers.forEach((battler, id) => {
    if (!battler || (id & 1) !== side) return
    if (battler.partyIndex >= party.length) {
      throw new Error(`side ${side}: battler ${id} has partyIndex ${battler.partyIndex}, outside its ${party.length}-mon party`)
    }
    if (battleTypeFlags === undefined) return
    const [first, last] = slotsForFlags(battleTypeFlags, id)
    if (battler.partyIndex < first || battler.partyIndex >= last) {
      throw new Error(
        `side ${side}: battler ${id} has partyIndex ${battler.partyIndex}, outside its [${first}, ${last}) slot range`,
      )
    }
    if (seen.has(battler.partyIndex)) {
      throw new Error(`side ${side}: battler ${id} has partyIndex ${battler.partyIndex}, already held by another active battler`)
    }
    seen.add(battler.partyIndex)
  })
}

/** Assembles a battle at turn zero. Takes battlers already built (turning a
 * party entry into a SimBattleMon needs stat calculation and ability
 * resolution, which are not this batch's job) and fills in everything that
 * starts empty. */
export function createBattleState(options: CreateBattleStateOptions): BattleState {
  const battlers = options.battlers.slice(0, MAX_BATTLERS_COUNT)
  while (battlers.length < MAX_BATTLERS_COUNT) battlers.push(null)
  // outcome.ts reads an EMPTY party as "no roster data", so a side whose
  // roster was supplied but came out empty (a mapping bug) could never lose.
  // Omitting the party is the only way to opt out; a supplied one must be real.
  assertRosterHoldsActiveBattlers(options.playerParty, battlers, 0, options.battleTypeFlags)
  assertRosterHoldsActiveBattlers(options.opponentParty, battlers, 1, options.battleTypeFlags)

  // TurnValuesCleanUp(FALSE), battle_main.c:3406 -- battle-start call decrements isFirstTurn
  for (const battler of battlers) {
    if (battler && battler.volatiles.isFirstTurn) {
      battler.volatiles.isFirstTurn--
    }
  }

  return {
    battlers,
    // gBattlersCount is 2 in singles and 4 in doubles (battle.h:957); derived
    // from the filled slots rather than taken as a parameter, so it cannot
    // disagree with the array it describes.
    battlersCount: battlers.filter((b) => b !== null).length,
    absentBattlerFlags: 0,
    field_91: 0,
    battleOutcome: null,
    sides: [createSideState(options.playerParty ?? []), createSideState(options.opponentParty ?? [])],
    field: createFieldState(),
    battleHistory: createBattleHistoryState(),
    battleTypeFlags: options.battleTypeFlags ?? 0,
    aiFlags: options.aiFlags ?? 0,
    tier: options.tier ?? 'ace',
    aiSwitchMon: false,
    turnCount: 0,
    rng: options.rng,
    // AllocZeroed at battle start (battle_main.c:2741): `gBattleStruct->blunderPolicy` begins FALSE.
    blunderPolicy: false,
    statStageCheckState: STAT_STAGE_CHECK_NOT_NEEDED,
    statChangesToCheck: Array.from({ length: MAX_BATTLERS_COUNT }, () => new Array<number>(NUM_BATTLE_STATS - 1).fill(0)),
    lastUsedMove: null,
    lastTakenMove: new Array<string | null>(MAX_BATTLERS_COUNT).fill(null),
    lastTakenMoveFrom: Array.from({ length: MAX_BATTLERS_COUNT }, () => new Array<string | null>(MAX_BATTLERS_COUNT).fill(null)),
    chosenMovePositions: new Array<number>(MAX_BATTLERS_COUNT).fill(0),
    moveTarget: new Array<number>(MAX_BATTLERS_COUNT).fill(0),
    wrappedMove: new Array<string | null>(MAX_BATTLERS_COUNT).fill(null),
    lockedMoves: new Array<string | null>(MAX_BATTLERS_COUNT).fill(null),
    wrappedBy: new Array<number>(MAX_BATTLERS_COUNT).fill(0),
    queuedExtraAttacks: [],
    queuedSwitches: [],
    processingExtraAttacks: false,
    myceliumMightMarker: false,
    myceliumMightBattler: 0,
    currentExtraAttack: null,
    mega: createMegaEvolutionState(),
    singleUseAbility: Array.from({ length: PARTY_SIZE }, () =>
      Array.from({ length: ABILITY_SLOT_COUNT }, () => [0, 0]),
    ),
    stickyWebUser: 0xff,
    lastMoveFailed: 0,
    battleEvents: [],
    currentBattleEvent: 0,
    lastBattleEvent: null,
    battleEventsDone: false,
  }
}

/**
 * `struct MegaEvolutionData`, include/battle.h:549-564 (AllocZeroed, battle_main.c:2741).
 */
export function createMegaEvolutionState(): MegaEvolutionState {
  return {
    toEvolve: 0,
    evolvedPartyIds: [0, 0],
    alreadyEvolved: [false, false, false, false],
    evolvedSpecies: new Array<string | null>(MAX_BATTLERS_COUNT).fill(null),
    playerEvolvedSpecies: null,
    primalRevertedPartyIds: [0, 0],
    primalRevertedSpecies: new Array<string | null>(MAX_BATTLERS_COUNT).fill(null),
    playerPrimalRevertedSpecies: null,
    battlerId: 0,
    playerSelect: false,
    triggerSpriteId: 0,
    isWishMegaEvo: false,
    isPrimalReversion: false,
    playerBaseSpecies: new Array<string | null>(PARTY_SIZE).fill(null),
  }
}

/**
 * SwitchInClearSetData (battle_main.c:2908-2922) and FaintClearSetData (battle_main.c:2982-2995):
 * Clears lastTakenMove and lastTakenMoveFrom when battlerId switches in or faints.
 *
 * Also clears `gBattleStruct->choicedMove[battler]` (SwitchInClearSetData battle_main.c:2925,
 * FaintClearSetData :2980). Both callers (switchIn.ts and turn.ts's faint path) are exactly those
 * two C functions' sim ports; createBattlerState also starts it null for the rebuilt mon.
 */
export function clearBattlerLastTakenMove(state: BattleState, battlerId: number): void {
  const battler = state.battlers[battlerId]
  if (battler) battler.choicedMove = null
  state.lastTakenMove[battlerId] = null
  for (let k = 0; k < MAX_BATTLERS_COUNT; k++) {
    state.lastTakenMoveFrom[battlerId][k] = null
  }
  for (let i = 0; i < state.battlersCount; i++) {
    if (i !== battlerId && (i & 1) !== (battlerId & 1)) {
      state.lastTakenMove[i] = null
    }
    state.lastTakenMoveFrom[i][battlerId] = null
  }
}
