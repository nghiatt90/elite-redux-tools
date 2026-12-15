// Pure, headless role policies for the solver-v2 player side (plan decision 14,
// Step 2.0a; docs/battle-sim/solver-v2-plan.md). A role is a cheap ordered rule
// list played on battler 0 in singles: the caller picks `roles[partyIndex]` and
// passes it here, and the returned `PlayerChoice` is fed to `playPolicyBattle`.
//
// This file holds the shared inputs every role reads (a 3-sample prediction of
// the AI's next action, our damage ranges, speed order, the predicted switch-in)
// and all six roles: attacker, pivot, lead/hazard setter, set-up sweeper,
// staller and support.
//
// Ports of game mechanics cite the C; the policy thresholds (the 50% default
// safety line, accuracy weighting, the heal threshold) are MODEL CHOICES and
// are marked as such.

import { createBattlerState } from '../create'
import type { AiDamageDeps, AiDamageRolls } from '../ai/aiCalcDamage'
import { aiDamageRolls } from '../ai/aiCalcDamage'
import { calcKoChances } from '../../kochance'
import {
  DEFAULT_STAT_STAGE,
  MAX_STAT_STAGE,
  MIN_STAT_STAGE,
  PARTY_SIZE,
  SIDE_STATUS_AURORA_VEIL,
  SIDE_STATUS_LIGHTSCREEN,
  SIDE_STATUS_REFLECT,
  SIDE_STATUS_STEALTH_ROCK,
  STAT_ACC,
  STAT_ATK,
  STAT_DEF,
  STAT_SPATK,
  STAT_SPDEF,
  STAT_SPEED,
  STATUS1_ANY,
  STATUS1_BLEED,
  STATUS1_BURN,
  STATUS1_POISON_ANY,
  STATUS1_SLEEP,
  STATUS2_CURSED,
  STATUS2_NIGHTMARE,
  STATUS2_SUBSTITUTE,
  STATUS3_LEECHSEED,
  STATUS_FIELD_ELECTRIC_TERRAIN,
  STATUS_FIELD_GRASSY_TERRAIN,
  STATUS_FIELD_MISTY_TERRAIN,
  STATUS_FIELD_PSYCHIC_TERRAIN,
  STATUS_FIELD_TOXIC_TERRAIN,
  STATUS_FIELD_TRICK_ROOM,
  WEATHER_FOG_ANY,
  WEATHER_HAIL_ANY,
  WEATHER_PRIMAL_ANY,
  WEATHER_RAIN_ANY,
  WEATHER_SANDSTORM_ANY,
  WEATHER_SUN_ANY,
} from '../constants'
import { isHealingBlocked } from '../endTurn'
import { weatherHasEffect } from '../fieldEndTurn'
import type { BattleState, BattlerState, SimBattleMon, SimPartyMon } from '../state'
import { attackerHasMoldBreakerActive, battlerHasMagicBounce, battlerHasSimAbility, isBattlerWeatherAffected } from '../statBuffs'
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
import {
  blocksStatusMove,
  buildAccuracyInputs,
  buildTurnOrderContext,
  getStatusMoveAbsorbingAbility,
  getTotalAccuracy,
  lockedMoveOf,
} from '../turn'
import type { ChosenAction } from '../turnOrder'
import { getMovePriority, getWhoStrikesFirst } from '../turnOrder'
import type { PlayerChoice } from './expectimax'
import { legalChoices, switchableBenchSlots } from './expectimax'
import type { PolicyTraceEntry } from './policyBattle'
import { guaranteedKo, ourDamageRange, pivotMoves, predictAi } from './policyInputs'
import type { BattleSession } from './session'
import { aiDamageDepsFor, beginTurn, buildMoveAction, cloneSession, groundingFor, stepTurn } from './session'

/** All six roles of decision 14: attacker, pivot, lead/hazard setter, set-up
 * sweeper, staller and support. */
export type RoleName = 'attacker' | 'pivot' | 'leadHazard' | 'setupSweeper' | 'staller' | 'support'

/** Role parameters. These are GA genes in the solver (plan decision 14, at most
 * two per role), so every one is optional with the default below. */
export interface RoleParams {
  /** pivot: what counts as a bad matchup. Default 'either'. */
  badMatchup?: 'threatened' | 'noDamage' | 'either'
  /** leadHazard: hazard layers to reach, capped per hazard type (Stealth Rock
   * 1, Spikes 3, Toxic Spikes 2). Default 1. */
  targetLayers?: number
  /** leadHazard: role played once the layers are laid. Default 'attacker'. */
  fallbackRole?: 'attacker' | 'staller'
  /** attacker / pivot / leadHazard / setupSweeper: the HP fraction of our
   * active mon above which a predicted move counts as threatening. Default 50.
   * For the sweeper this is also its "safe to boost" line. */
  safetyPct?: number
  /** setupSweeper: boost while the highest of our Attack / Sp. Atk / Speed
   * stages is below this many stages above neutral. Default 2. */
  targetStage?: 1 | 2 | 3 | 6
  /** staller: heal below this percentage of max HP. Default 50. */
  healThreshold?: 33 | 50 | 66
  /** support: true (the default) keeps the support effect first; false takes an
   * attacker KO before any support effect. */
  supportOverKo?: boolean
  /** attacker: run the utility step (status, hazards, recovery) before the
   * damaging move. Default false. Set from the GaMember gene, not a GA param spec. */
  utility?: boolean
}

/** Per-battler state the caller owns and persists across turns. `lastMove` is
 * written after every choice (the move id, or null for a hard switch). */
export interface RoleMemory {
  turn: number
  lastMove: string | null
}

// MODEL CHOICE: an incoming move that removes more than this percentage of our
// current HP counts as threatening. 50 is decision 14's default, not a game fact.
export const DEFAULT_SAFETY_PCT = 50
// MODEL CHOICE (s20g driver policy, not a gene): the support's own-boost step
// boosts only when the chance it is KOed this turn -- or by two hits over this
// turn and the next -- is strictly below this. Fixed by the project owner
// (2026-11-26), see docs/battle-sim/solver-v2-plan.md decision 14.
const BATON_BOOST_KO_RISK = 0.15
// MODEL CHOICE: decision 14's own defaults for the two new roles.
export const DEFAULT_TARGET_STAGE = 2
export const DEFAULT_HEAL_THRESHOLD = 50
// Three samples is decision 14's contract (`predictAi(session, 3, seedBase)`).
export const SAMPLE_COUNT = 3
// Deterministic probe seeds: the policy is a pure function of the position.
const PREDICTION_SEED = 0
const SPEED_PROBE_SEED = 0

const MOVE_FAKE_OUT = 'MOVE_FAKE_OUT'

/** The three hazard moves, matched by their moves.json `effect` so a repointed
 * move id in the snapshot is followed rather than a hardcoded name list:
 * MOVE_STEALTH_ROCK = EFFECT_STEALTH_ROCK, MOVE_SPIKES = EFFECT_SPIKES,
 * MOVE_TOXIC_SPIKES = EFFECT_TOXIC_SPIKES. `max` is the layer cap the C enforces
 * -- Spikes < 3 and Toxic Spikes < 2, Stealth Rock once
 * (battle_script_commands.c:9606-9622; Cmd_trysetspikes :11115-11123). Order is
 * the rule's priority: Stealth Rock, then Spikes, then Toxic Spikes. */
export const HAZARD_EFFECTS: readonly { effect: string; max: number }[] = [
  { effect: 'EFFECT_STEALTH_ROCK', max: 1 },
  { effect: 'EFFECT_SPIKES', max: 3 },
  { effect: 'EFFECT_TOXIC_SPIKES', max: 2 },
]

function rollsOf(range: AiDamageRolls): number[] {
  return range.totalRolls ?? range.rolls
}

export function lowestRoll(range: AiDamageRolls): number {
  return rollsOf(range)[0]!
}

export function highestRoll(range: AiDamageRolls): number {
  return rollsOf(range)[15]!
}

export function meanRoll(range: AiDamageRolls): number {
  const rolls = rollsOf(range)
  let sum = 0
  for (const roll of rolls) sum += roll
  return sum / rolls.length
}

/** The move has a damage range and the target is not immune to its type. */
function hasDamage(range: AiDamageRolls | null): range is AiDamageRolls {
  return range !== null && !range.isImmune
}

/** The pivot rule's own "unable to damage the target": no legal damaging move
 * whose worst roll is above zero and whose type is not immune. */
function dealsDamage(range: AiDamageRolls | null): range is AiDamageRolls {
  return hasDamage(range) && lowestRoll(range) > 0
}

/** The hit chance the sim actually rolls for `moveId`: the ported
 * GetTotalAccuracy (battle_script_commands.c:1251-1396, accuracy.ts), so the
 * weather exceptions (Thunder/Hurricane in rain, Blizzard in hail, :1286-1331),
 * No Guard / Compound Eyes, the accuracy/evasion stages (:1333-1347) and the
 * target's evasion abilities (:1354-1362) all count. The port returns 101 for
 * its "cannot miss" sentinel; a ranking accuracy caps that at 100, while a
 * genuine formula 0 (e.g. -6 accuracy) is kept so `accuracyWeightedDamage` and
 * `bestGuaranteedKo` stay defined. `moveId === ''` (no move) is 100.
 *
 * Cycle 20n made the KO pick rank by `info.accuracy`, so this is the number
 * that decides between two otherwise equal guaranteed KOs. */
function accuracyPct(session: BattleSession, moveId: string, targetSlot: number | null): number {
  if (moveId === '') return 100
  // Rank against the predicted switch-in with the same substitution the damage
  // range uses (rangeAgainstTheirReserve); a missing or fainted reserve falls
  // back to the active battler 1 rather than throwing.
  let state = session.state
  if (targetSlot !== null) {
    const reserve = session.state.sides[1].party[targetSlot]
    if (reserve && reserve.speciesId !== null && reserve.hp > 0) {
      state = stateWithReserve(session.state, 1, reserve, targetSlot)
    }
  }
  // MODEL CHOICE: at planning time the turn order is not known yet, so model
  // the attacker as acting before the defender (Zoom Lens' turn-order bonus is
  // deliberately not applied).
  const { inputs } = buildAccuracyInputs(state, 0, 1, moveId, false, session.turnDeps)
  const accuracy = getTotalAccuracy(inputs).accuracy
  return accuracy >= 101 ? 100 : Math.min(accuracy, 100)
}

export function moveIdOf(choice: PlayerChoice): string | null {
  return choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? null
}

function legalMoveChoices(session: BattleSession): PlayerChoice[] {
  return legalChoices(session).filter((choice) => choice.action.action === 'USE_MOVE')
}

// ---------------------------------------------------------------------------
// Damage ranges against a substituted reserve mon
// ---------------------------------------------------------------------------

/** `PokemonToBattleMon`'s shape for a reserve as `AI_CalcPartyMonDamage` builds
 * it (aiCalcDamage.ts:588-618): every field a SimPartyMon carries except
 * status2, which is cleared on switch out. */
function battleMonFromReserve(reserve: SimPartyMon): SimBattleMon {
  return {
    speciesId: reserve.speciesId as string,
    abilityNum: reserve.abilityNum,
    rawStats: reserve.rawStats,
    moves: reserve.moves,
    pp: reserve.pp,
    hp: reserve.hp,
    maxHp: reserve.maxHp,
    itemId: reserve.itemId,
    statStages: [],
    types: reserve.types,
    level: reserve.level,
    nature: reserve.nature,
    hiddenPowerType: reserve.hiddenPowerType,
    speedDown: reserve.speedDown,
    abilities: reserve.abilities,
    gender: reserve.gender,
    status1: reserve.status1,
    status2: 0,
  }
}

/** The state with `battlerId` replaced by a fresh battler holding `reserve` --
 * the same substitution `aiCalcPartyMonDamage` performs for an ATTACKER
 * (aiCalcDamage.ts:610-616), applied to whichever side we need. */
export function stateWithReserve(
  state: BattleState,
  battlerId: number,
  reserve: SimPartyMon,
  partyIndex: number,
): BattleState {
  const existing = state.battlers[battlerId]
  const battlers = state.battlers.slice()
  battlers[battlerId] = {
    ...createBattlerState(battlerId, battleMonFromReserve(reserve), partyIndex),
    sameMoveTurns: existing?.sameMoveTurns ?? 0,
  }
  return { ...state, battlers }
}

/** Our move `moveId` (battler 0) onto their reserve `slot` (battler 1): the
 * predicted switch-in route. `ourDamageRange` cannot do this because it reads
 * the live battler 1, so the defender is substituted first. */
function rangeAgainstTheirReserve(
  session: BattleSession,
  moveId: string,
  slot: number,
): AiDamageRolls | null {
  const reserve = session.state.sides[1].party[slot]
  if (!reserve || reserve.speciesId === null || reserve.hp <= 0) return null
  const state = stateWithReserve(session.state, 1, reserve, slot)
  return aiDamageRolls(state, moveId, 0, 1, aiDamageDepsFor(session.data, state, session.inverseBattle))
}

/** Their move `moveId` (battler 1) onto our reserve `slot` (battler 0): used to
 * pick the bench mon that takes the predicted move best. */
export function rangeOnOurReserve(
  session: BattleSession,
  moveId: string,
  slot: number,
): AiDamageRolls | null {
  const reserve = session.state.sides[0].party[slot]
  if (!reserve || reserve.speciesId === null || reserve.hp <= 0) return null
  const state = stateWithReserve(session.state, 0, reserve, slot)
  return aiDamageRolls(state, moveId, 1, 0, aiDamageDepsFor(session.data, state, session.inverseBattle))
}

// ---------------------------------------------------------------------------
// Shared inputs
// ---------------------------------------------------------------------------

export interface PredictionView {
  /** Any sample's move removes more than `safetyPct` of our HP or KOs us. */
  threatened: boolean
  /** Any sample's move can KO us at its highest roll (the KO-only gate the
   * hazard lead uses). */
  koThreat: boolean
  /** Majority party slot when at least 2 of 3 samples switch into the same
   * slot; null otherwise. */
  switchSlot: number | null
  /** The sample move with the highest roll, else the first sample move. */
  predictedAction: ChosenAction | null
  predictedMoveId: string | null
}

/** `chooseAiAction` 3 times on clones (predictAi), then folds the samples into
 * the facts every role reads. A SWITCH sample is safe: the AI is leaving, so
 * nothing hits us this turn (decision 14). */
export function readPredictions(session: BattleSession, safetyPct: number): PredictionView {
  const samples = predictAi(session, SAMPLE_COUNT, PREDICTION_SEED)
  const ourHp = session.state.battlers[0]?.mon.hp ?? 0
  const deps = aiDamageDepsFor(session.data, session.state, session.inverseBattle)
  const switchCounts = new Map<number, number>()
  let threatened = false
  let koThreat = false
  let bestAction: ChosenAction | null = null
  let bestMoveId: string | null = null
  let bestHigh = -1
  let firstAction: ChosenAction | null = null
  let firstMoveId: string | null = null

  for (const sample of samples) {
    const action = sample.action
    if (!action) continue
    if (action.action === 'SWITCH') {
      if (sample.switchSlot !== null) {
        switchCounts.set(sample.switchSlot, (switchCounts.get(sample.switchSlot) ?? 0) + 1)
      }
      continue
    }
    if (action.action !== 'USE_MOVE') continue
    const moveId = action.chosenMove?.id ?? action.moveToBeUsed?.id ?? null
    if (!moveId) continue
    if (firstAction === null) {
      firstAction = action
      firstMoveId = moveId
    }
    const range = aiDamageRolls(session.state, moveId, 1, 0, deps)
    if (!range || range.isImmune) continue
    const high = highestRoll(range)
    if (high >= ourHp) koThreat = true
    if (high >= ourHp || high * 100 > safetyPct * ourHp) threatened = true
    if (high > bestHigh) {
      bestHigh = high
      bestAction = action
      bestMoveId = moveId
    }
  }

  let switchSlot: number | null = null
  for (const [slot, count] of switchCounts) {
    if (count >= 2) switchSlot = slot
  }

  return {
    threatened,
    koThreat,
    switchSlot,
    predictedAction: bestAction ?? firstAction,
    predictedMoveId: bestMoveId ?? firstMoveId,
  }
}

/** The party slot damage choices target: the predicted switch-in when a
 * majority of samples switch into a live reserve, else null (the active
 * battler 1). */
function resolveTargetSlot(session: BattleSession, switchSlot: number | null): number | null {
  if (switchSlot === null) return null
  const reserve = session.state.sides[1].party[switchSlot]
  if (!reserve || reserve.speciesId === null || reserve.hp <= 0) return null
  return switchSlot
}

function targetHp(session: BattleSession, targetSlot: number | null): number {
  if (targetSlot === null) return session.state.battlers[1]?.mon.hp ?? 0
  return session.state.sides[1].party[targetSlot]?.hp ?? 0
}

/** `getWhoStrikesFirst` on a fresh clone: a speed tie draws RNG, so the real
 * session's generator must never move. battler 0 first == return 0. */
export function outspeeds(
  session: BattleSession,
  ourAction: ChosenAction,
  theirAction: ChosenAction | null,
): boolean {
  if (!theirAction) return true
  const probe = cloneSession(session, SPEED_PROBE_SEED)
  const ctx = buildTurnOrderContext(probe.state, probe.turnDeps)
  return (
    getWhoStrikesFirst(probe.state, 0, 1, [ourAction, theirAction], false, ctx, probe.data.statStageRatios) === 0
  )
}

export interface MoveChoiceInfo {
  choice: PlayerChoice
  moveId: string
  range: AiDamageRolls | null
  /** moves.json's declared priority (getMovePriority's base, turnOrder.ts:513-519). */
  priority: number
  accuracy: number
  /** A move the attack canceller will stop before it does anything
   * (CANCELLER_PSYCHIC_TERRAIN, battle_util.c:3542-3549), so `range` is null and
   * a status move would fail without applying its effect. */
  blocked: boolean
}

/** CANCELLER_PSYCHIC_TERRAIN, battle_util.c:3542-3549: ANY move whose real
 * priority is positive, aimed at an opposing battler (odd id) affected by
 * Psychic Terrain, is cancelled before it does anything. The C has no split
 * check, so status moves count too; what keeps a move like Protect out is the
 * target, not its category. `state` is the state the choice is evaluated against
 * -- the substituted switch-in when one is predicted -- and `grounding` is bound
 * to that same state.
 *
 * `choice.action.target` is GetMoveTarget's battler (moveTargetFlags.ts), so a
 * user-target move resolves to the attacker's own even id and a hazard move
 * (`MOVE_TARGET_OPPONENTS_FIELD`) resolves to the opposing battler
 * (battle_util.c:6380-6392); the even-id test therefore keeps self-target moves
 * unblocked and blocks hazards, exactly as the C's side comparison does.
 *
 * The priority test uses the action's own `chosenMove` view, so abilities
 * (Prankster, Perfectionist, Cutthroat) are applied exactly as
 * `getMovePriority` applies them; the declared priority field would miss them. */
function psychicTerrainBlocked(session: BattleSession, state: BattleState, choice: PlayerChoice): boolean {
  const move = choice.action.chosenMove
  if (!move) return false
  const target = choice.action.target
  if (target === null || (target & 1) === 0) return false
  const deps = {
    dataContext: session.data.dataContext,
    grounding: groundingFor(session.data, state),
  }
  if (!isBattlerTerrainAffected(state, 1, STATUS_FIELD_PSYCHIC_TERRAIN, deps)) return false
  return getMovePriority(state, 0, move, 1) > 0
}

export function evaluateMoves(session: BattleSession, targetSlot: number | null): MoveChoiceInfo[] {
  return legalMoveChoices(session).map((choice) => {
    const moveId = moveIdOf(choice) ?? ''
    // The state the choice is evaluated against: the predicted switch-in is
    // substituted exactly as rangeAgainstTheirReserve does, so the canceller and
    // the damage range read the foe that will actually be on the field.
    let state = session.state
    if (targetSlot !== null) {
      const reserve = session.state.sides[1].party[targetSlot]
      if (reserve && reserve.speciesId !== null && reserve.hp > 0) {
        state = stateWithReserve(session.state, 1, reserve, targetSlot)
      }
    }
    const blocked = psychicTerrainBlocked(session, state, choice)
    const range = blocked
      ? null
      : moveId === ''
        ? null
        : targetSlot === null
          ? ourDamageRange(session, moveId, 0, 1)
          : rangeAgainstTheirReserve(session, moveId, targetSlot)
    return {
      choice,
      moveId,
      range,
      priority: moveId === '' ? 0 : (session.data.dataContext.move(moveId)?.priority ?? 0),
      accuracy: moveId === '' ? 100 : accuracyPct(session, moveId, targetSlot),
      blocked,
    }
  })
}

/** mean damage x accuracy/100 (MODEL CHOICE: the attacker's fallback ranking). */
export function accuracyWeightedDamage(info: MoveChoiceInfo): number {
  if (!info.range || info.range.isImmune) return 0
  return meanRoll(info.range) * (info.accuracy / 100)
}

export function bestByDamage(pool: MoveChoiceInfo[]): MoveChoiceInfo {
  let best = pool[0]!
  let bestValue = accuracyWeightedDamage(best)
  for (const info of pool) {
    const value = accuracyWeightedDamage(info)
    if (value > bestValue) {
      best = info
      bestValue = value
    }
  }
  return best
}

/** A guaranteed KO's chance of landing is its accuracy, so rank by accuracy
 * first and by the lowest roll second; a full tie keeps the earlier move. */
function bestGuaranteedKo(pool: MoveChoiceInfo[]): MoveChoiceInfo {
  let best = pool[0]!
  let bestAccuracy = best.accuracy
  let bestRoll = lowestRoll(best.range!)
  for (const info of pool) {
    const accuracy = info.accuracy
    const roll = lowestRoll(info.range!)
    if (accuracy > bestAccuracy || (accuracy === bestAccuracy && roll > bestRoll)) {
      best = info
      bestAccuracy = accuracy
      bestRoll = roll
    }
  }
  return best
}

// ---------------------------------------------------------------------------
// Set-up sweeper inputs (decision 14)
// ---------------------------------------------------------------------------

/** Effects that make the opponent able to undo our boosts: Haze resets every
 * stage, Roar/Whirlwind and the hit-and-switch moves drag us out. Matched by
 * moves.json `effect` rather than a name list, so a repointed move id is
 * followed. Verified in data/v2.65beta/moves.json: MOVE_HAZE EFFECT_HAZE,
 * MOVE_ROAR EFFECT_ROAR, MOVE_DRAGON_TAIL / MOVE_WHIRLWIND / MOVE_CIRCLE_THROW
 * EFFECT_HIT_SWITCH_TARGET.
 *
 * Roar of Time is not always a phaze: BattleScript_EffectHitSwitchTarget
 * (battle_scripts_1.s:1669-1671) jumps to BattleScript_EffectHit when the
 * ATTACKER holds ABILITY_TEMPORAL_RUPTURE, so that use is a plain hit and
 * `opponentCanUndoBoosts` skips it for such a holder (the sim's own switch
 * handler does the same, turn.ts:5073-5085).
 *
 * Super Fang / Ruination run Haze after the hit unless the move had no effect:
 * EFFECT_SUPER_FANG_HAZE (MOVE_NATURES_MADNESS, MOVE_RUINATION),
 * BattleScript_EffectSuperFangHaze (battle_scripts_1.s:4105-4118) -> Cmd_normalisebuffs
 * (battle_script_commands.c:9988-9994).
 * Clear Smog resets every stage of a damaged target:
 * EFFECT_CLEAR_SMOG (MOVE_CLEAR_SMOG, MOVE_ABSORB, MOVE_FORCE_PALM),
 * BattleScript_EffectClearSmog (battle_scripts_1.s:1700-1702) -> MOVE_EFFECT_CLEAR_SMOG
 * (battle_script_commands.c:2863-2870). */
const PHASE_OUT_EFFECTS: ReadonlySet<string> = new Set([
  'EFFECT_HAZE',
  'EFFECT_ROAR',
  'EFFECT_HIT_SWITCH_TARGET',
  'EFFECT_SUPER_FANG_HAZE',
  'EFFECT_CLEAR_SMOG',
])

/** Abilities with `bitfields.unaware` set in data/v2.65beta/abilityHooks.json --
 * the same four moveEffects.ts's IsUnaware scan lists (`IsUnaware`,
 * battle_util.c:9006-9009). An Unaware opponent ignores our stages, so a boost
 * is wasted. Read off the party mon's `abilities` (AbilitySlots: chosen slot 0
 * plus the three innates), which is where SimPartyMon keeps them
 * (state.ts:450). */
const UNAWARE_ABILITIES: readonly string[] = [
  'ABILITY_CONTEMPT',
  'ABILITY_LEPIDOPTERAN',
  'ABILITY_SWORD_OF_DAMNATION',
  'ABILITY_UNAWARE',
]

/** A self-boost move's effect -> the stats its handler raises, with the battle
 * script that sets `setstatchanger` (data/battle_scripts_1.s). Only rows whose
 * handler in moveEffects.ts was read. The sweeper counts only STAT_ATK, STAT_SPATK
 * and STAT_SPEED; the other entries are here so the map stays a faithful record. */
const SELF_BOOST_EFFECTS: Readonly<Record<string, readonly number[]>> = {
  // BattleScript_EffectAttackUp / AttackUp2 / SpecialAttackUp(2/3) / SpeedUp(2).
  EFFECT_ATTACK_UP: [STAT_ATK],
  EFFECT_ATTACK_UP_2: [STAT_ATK],
  EFFECT_SPECIAL_ATTACK_UP: [STAT_SPATK],
  EFFECT_SPECIAL_ATTACK_UP_2: [STAT_SPATK],
  EFFECT_SPECIAL_ATTACK_UP_3: [STAT_SPATK],
  EFFECT_SPEED_UP: [STAT_SPEED],
  EFFECT_SPEED_UP_2: [STAT_SPEED],
  // BattleScript_EffectBellyDrum (battle_scripts_1.s:5592-5604; Cmd_maxattackhalvehp, battle_script_commands.c:11338-11354).
  EFFECT_BELLY_DRUM: [STAT_ATK],
  // BattleScript_EffectSharpen (battle_scripts_1.s:12008-12046; GetHighestAttackingStatId, battle_script_commands.c:8159-8170).
  EFFECT_SHARPEN: [STAT_ATK, STAT_SPATK],
  // BattleScript_EffectKarma (battle_scripts_1.s:4989 onwards): Speed -1, Sp. Atk +1, Sp. Def +1.
  EFFECT_KARMA: [STAT_SPATK, STAT_SPDEF],
  // BattleScript_EffectCurse (battle_scripts_1.s:4928-4960): Speed -1, Attack +1, Defense +1 (non-Ghost branch).
  EFFECT_CURSE: [STAT_ATK, STAT_DEF],
  // BattleScript_EffectBulkUp (battle_scripts_1.s:6670-6693).
  EFFECT_BULK_UP: [STAT_ATK, STAT_DEF],
  // BattleScript_EffectCoil (:2019-2061).
  EFFECT_COIL: [STAT_ATK, STAT_DEF, STAT_ACC],
  // BattleScript_EffectCalmMind (:6739-6763).
  EFFECT_CALM_MIND: [STAT_SPATK, STAT_SPDEF],
  // BattleScript_EffectDragonDance (:6817-6836).
  EFFECT_DRAGON_DANCE: [STAT_ATK, STAT_SPEED],
  // BattleScript_EffectQuiverDance (:2063-2093).
  EFFECT_QUIVER_DANCE: [STAT_SPATK, STAT_SPDEF, STAT_SPEED],
  // BattleScript_EffectVictoryDance (:2095-2125).
  EFFECT_VICTORY_DANCE: [STAT_ATK, STAT_DEF, STAT_SPEED],
  // BattleScript_EffectMysticDance (:6773-6797).
  EFFECT_MYSTIC_DANCE: [STAT_SPATK, STAT_SPEED],
  // BattleScript_EffectAttackUpUserAlly (:34-69): Attack (partner too in doubles).
  EFFECT_HOWL: [STAT_ATK],
  // BattleScript_EffectMeditate (:6714-6737).
  EFFECT_MEDITATE: [STAT_ATK, STAT_SPDEF],
  // BattleScript_EffectAttackAccUp (:2167-2190).
  EFFECT_ATTACK_ACCURACY_UP: [STAT_ATK, STAT_ACC],
  // BattleScript_EffectAttackSpAttackUp (:2142-2165).
  EFFECT_ATTACK_SPATK_UP: [STAT_ATK, STAT_SPATK],
  // BattleScript_EffectShiftGear (:1988-2017): Speed +2 (or +1 above stage 10), Attack +1.
  EFFECT_SHIFT_GEAR: [STAT_SPEED, STAT_ATK],
  // BattleScript_EffectGrowth (:1912-1946): +1 each, +2 in sun.
  EFFECT_GROWTH: [STAT_ATK, STAT_SPATK],
  // BattleScript_EffectShellSmash (:1800-1846): also lowers Def/SpDef, which do not count.
  EFFECT_SHELL_SMASH: [STAT_ATK, STAT_SPATK, STAT_SPEED],
  // BattleScript_EffectGeomancy (:4455-4494).
  EFFECT_GEOMANCY: [STAT_SPATK, STAT_SPDEF, STAT_SPEED],
  // BattleScript_EffectTakeHeart (:6695-6712).
  EFFECT_TAKE_HEART: [STAT_SPATK, STAT_SPDEF],
  // BattleScript_EffectClangorousSoul (:245-257) -> BattleScript_AllStatsUp (:7891-7925).
  EFFECT_CLANGOROUS_SOUL: [STAT_ATK, STAT_DEF, STAT_SPEED, STAT_SPATK, STAT_SPDEF],
  // BattleScript_EffectFilletAway (:5606-5642).
  EFFECT_FILLET_AWAY: [STAT_ATK, STAT_SPATK, STAT_SPEED],
  // BattleScript_EffectNoRetreat (:338-354) -> BattleScript_AllStatsUp (:7891-7925).
  EFFECT_NO_RETREAT: [STAT_ATK, STAT_DEF, STAT_SPEED, STAT_SPATK, STAT_SPDEF],
  // BattleScript_EffectTidyUp (:5440-5465).
  EFFECT_TIDY_UP: [STAT_ATK, STAT_SPEED],
}

/** The stats that count toward the sweeper's stage: Attack, Sp. Atk, Speed
 * (decision 14). The Def / Sp. Def / accuracy entries above are informational. */
function isCountingStat(stat: number): boolean {
  return stat === STAT_ATK || stat === STAT_SPATK || stat === STAT_SPEED
}

/** Ghost-branch Curse check: BattleScript_EffectCurse (battle_scripts_1.s:4928-4930)
 * jumps to GhostCurse when the attacker is Ghost type or fog is effective on it. */
function isGhostCurseUser(session: BattleSession): boolean {
  const mon = session.state.battlers[0]?.mon
  return (
    (mon?.types.includes('GHOST') ?? false) ||
    isBattlerWeatherAffected(
      session.state,
      0,
      WEATHER_FOG_ANY,
      aiDamageDepsFor(session.data, session.state, session.inverseBattle),
    )
  )
}

/** The counting stats a self-boost move raises, or null when it is not a
 * self-boost move. */
export function boostStatsOf(session: BattleSession, moveId: string): readonly number[] | null {
  const move = session.data.dataContext.move(moveId)
  if (!move || move.split !== 'STATUS') return null
  if (move.effect === 'EFFECT_CURSE') {
    if (isGhostCurseUser(session)) return null
  } else if (move.target !== 'USER') {
    return null
  }
  const stats = move.effect ? SELF_BOOST_EFFECTS[move.effect] : undefined
  return stats ? stats.filter(isCountingStat) : null
}

// ---------------------------------------------------------------------------
// Staller inputs (decision 14)
// ---------------------------------------------------------------------------

/** Effects that set a major status and the C predicate the move's handler checks
 * before it can (`CanBePoisoned` battle_util.c:5042-5050, `CanBeBurned`
 * :5061-5070, `CanBeParalyzed` :5072-5080, `CanSleep` :5032-5039), all ported in
 * statusEffects.ts. Kept small on purpose: the common status moves. */
export const STATUS_EFFECTS: ReadonlySet<string> = new Set([
  'EFFECT_TOXIC', // BattleScript_EffectToxic, battle_scripts_1.s:3957-3970
  'EFFECT_POISON', // BattleScript_EffectPoison, :4332-4344 (Poison Powder-family)
  'EFFECT_WILL_O_WISP', // BattleScript_EffectWillOWisp, :6090-6103
  'EFFECT_PARALYZE', // BattleScript_EffectParalyze, :4362-4376 (Thunder Wave)
  'EFFECT_PARALYZE_IGNORE_TYPE', // BattleScript_EffectParalyzeIgnoreType, :4346-4360
  'EFFECT_SLEEP', // BattleScript_EffectSleep, :3103-...
])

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
function targetBlocksStatusMove(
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
function leechSeedWorks(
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

/** Move effects that recover HP directly on the user, gated by chooseStaller rule 2. */
export const RECOVERY_EFFECTS: ReadonlySet<string> = new Set([
  'EFFECT_RESTORE_HP',
  'EFFECT_SOFTBOILED',
  'EFFECT_ROOST',
  'EFFECT_MORNING_SUN',
  'EFFECT_SYNTHESIS',
  'EFFECT_MOONLIGHT',
  'EFFECT_SHORE_UP',
  'EFFECT_REST',
  'EFFECT_STRENGTH_SAP',
  'EFFECT_JUNGLE_HEALING',
])

/** Recovery effects that fail at full HP: Cmd_tryhealhalfhealth
 * (battle_script_commands.c:9255-9274) and Cmd_trysetrest (:9420) jump to the
 * fail pointer at full HP, and Cmd_recoverbasedonsunlight (:11433-11462) does
 * the same unless the user is bleeding (then it heals 0, so it is useless either
 * way). `recoveryMoveWorks` does not test HP. Strength Sap and Jungle Healing
 * are deliberately absent: neither fails merely because the user is at full HP. */
const FULL_HP_RECOVERY_EFFECTS: ReadonlySet<string> = new Set([
  'EFFECT_RESTORE_HP',
  'EFFECT_SOFTBOILED',
  'EFFECT_ROOST',
  'EFFECT_MORNING_SUN',
  'EFFECT_SYNTHESIS',
  'EFFECT_MOONLIGHT',
  'EFFECT_SHORE_UP',
  'EFFECT_REST',
])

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

/** A protection move as ProtectSucceeds / Cmd_setprotectlike read it
 * (battle_script_commands.c:6649-6655, PROTECT_SUCCESS_RATES :727): the
 * moves.json `isProtection` flag, effect EFFECT_PROTECT, priority +4 and a
 * self target. The flag test is what excludes EFFECT_PROTECT moves that are not
 * protection -- MOVE_CRAFTY_SHIELD is effect EFFECT_PROTECT but unflagged and
 * priority 3 in the pinned snapshot. */
export function isProtectionMove(session: BattleSession, moveId: string): boolean {
  const move = session.data.dataContext.move(moveId)
  return (
    !!move &&
    move.effect === 'EFFECT_PROTECT' &&
    move.flags.isProtection === true &&
    move.priority === 4 &&
    move.target === 'USER'
  )
}

/** ProtectSucceeds's "the previous move was a protection move" test
 * (battle_script_commands.c:6649-6655): matches the sim's `handleProtect`
 * by reading `battlers[0].lastMove` (falling back to memory.lastMove when null)
 * and testing the `isProtection` flag. */
function usedProtectionLastTurn(session: BattleSession, memory: RoleMemory): boolean {
  const battlerLastMove = session.state.battlers[0]?.lastMove ?? null
  const lastMove = battlerLastMove !== null ? battlerLastMove : memory.lastMove
  if (!lastMove) return false
  return session.data.dataContext.move(lastMove)?.flags.isProtection === true
}

/** Residual damage ticking on the opponent's active mon (decision 14):
 * poison/burn/Leech Seed statuses3/status2 bits. */
function targetHasResidual(session: BattleSession): boolean {
  const target = session.state.battlers[1]
  if (!target) return false
  return (
    (target.mon.status1 & STATUS1_POISON_ANY) !== 0 ||
    (target.mon.status1 & STATUS1_BURN) !== 0 ||
    (target.statuses3 & STATUS3_LEECHSEED) !== 0 ||
    (target.mon.status2 & STATUS2_CURSED) !== 0 ||
    (target.mon.status2 & STATUS2_NIGHTMARE) !== 0
  )
}

// ---------------------------------------------------------------------------
// Support inputs (decision 14)
// ---------------------------------------------------------------------------

/** The screens, in the rule's priority order. The side status bit lives on
 * `state.sides[0]` (constants.ts:279-288, state.ts:509-525). */
export const SCREEN_EFFECTS: readonly {
  effect: string
  up: (session: BattleSession) => boolean
}[] = [
  {
    effect: 'EFFECT_REFLECT', // handleReflect, moveEffects.ts:2940-2968
    up: (s) => (s.state.sides[0].statuses & SIDE_STATUS_REFLECT) !== 0,
  },
  {
    effect: 'EFFECT_LIGHT_SCREEN', // handleLightScreen, moveEffects.ts:2970-2998
    up: (s) => (s.state.sides[0].statuses & SIDE_STATUS_LIGHTSCREEN) !== 0,
  },
  {
    effect: 'EFFECT_AURORA_VEIL', // handleAuroraVeil, moveEffects.ts:3000-3028
    up: (s) => (s.state.sides[0].statuses & SIDE_STATUS_AURORA_VEIL) !== 0,
  },
]

/** The four weather moves, keyed by the `*_ANY` mask of the weather they set
 * (constants.ts:338-360), with the shared `field.weatherDuration` countdown. */
export const WEATHER_EFFECTS: readonly { effect: string; mask: number }[] = [
  { effect: 'EFFECT_RAIN_DANCE', mask: WEATHER_RAIN_ANY }, // handleRainDance, moveEffects.ts:3344
  { effect: 'EFFECT_SUNNY_DAY', mask: WEATHER_SUN_ANY }, // handleSunnyDay, :3354
  { effect: 'EFFECT_SANDSTORM', mask: WEATHER_SANDSTORM_ANY }, // handleSandstorm, :3364
  { effect: 'EFFECT_HAIL', mask: WEATHER_HAIL_ANY }, // handleHail, :3374
]

/** The five terrains and their `STATUS_FIELD_*_TERRAIN` bits (constants.ts:
 * 313-326), sharing `field.timers.terrainTimer`. */
export const TERRAIN_EFFECTS: readonly { effect: string; flag: number }[] = [
  { effect: 'EFFECT_ELECTRIC_TERRAIN', flag: STATUS_FIELD_ELECTRIC_TERRAIN }, // handleElectricTerrain, moveEffects.ts:3418
  { effect: 'EFFECT_GRASSY_TERRAIN', flag: STATUS_FIELD_GRASSY_TERRAIN }, // handleGrassyTerrain, :3422
  { effect: 'EFFECT_MISTY_TERRAIN', flag: STATUS_FIELD_MISTY_TERRAIN }, // handleMistyTerrain, :3426
  { effect: 'EFFECT_PSYCHIC_TERRAIN', flag: STATUS_FIELD_PSYCHIC_TERRAIN }, // handlePsychicTerrain, :3430
  { effect: 'EFFECT_TOXIC_TERRAIN', flag: STATUS_FIELD_TOXIC_TERRAIN }, // handleToxicTerrain, :3434
]

/** handleAuroraVeil's weather gate: it also fails when it is not hailing and
 * the user lacks Aurora Borealis (moveEffects.ts:3014). */
function auroraVeilWorks(session: BattleSession): boolean {
  if (isBattlerWeatherAffected(session.state, 0, WEATHER_HAIL_ANY, {
    dataContext: session.data.dataContext,
    grounding: session.turnDeps.grounding,
  })) {
    return true
  }
  const battler = session.state.battlers[0]
  return (
    !!battler &&
    battlerHasSimAbility(session.state, battler, 'ABILITY_AURORA_BOREALIS', false, 0, false, session.data.dataContext)
  )
}

/** applyWeatherMove's gates: `checkprimalweather` ends the move with no change
 * while a primal weather is up (moveEffects.ts:3334-3338, unconditional), and
 * TryChangeBattleWeather fails when weather has no effect at all
 * (switchInAbility.ts:417-420, `weatherHasEffect` -- Cloud Nine / Air Lock). */
function weatherMoveWorks(session: BattleSession): boolean {
  if ((session.state.field.weather & WEATHER_PRIMAL_ANY) !== 0) return false
  return weatherHasEffect(session.state, session.turnDeps.grounding)
}

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

interface RoleDecision {
  choice: PlayerChoice
  /** Short trace tag, e.g. 'fakeout', 'ko', 'pivot'. */
  tag: string
  /** An optional tag appended after `tag` (the lead/hazard fallback shows the
   * delegated role's own tag, e.g. ['leadHazard', 'staller', 'status']). */
  subTag?: string
}

/** An off-turn EFFECT_FAKE_OUT cannot work: BattleScript_EffectFakeOut's
 * jumpifnotfirstturn gate (data/battle_scripts_1.s:5930-5934). */
function moveWorksThisTurn(session: BattleSession, info: MoveChoiceInfo): boolean {
  const effect = session.data.dataContext.move(info.moveId)?.effect
  return effect !== 'EFFECT_FAKE_OUT' || !!session.state.battlers[0]?.volatiles.isFirstTurn
}

/** The moves that finish `hp` this turn: a non-immune range whose lowest roll
 * reaches it, and which can actually be used now. Shared by chooseAttacker's
 * KO list and the support's supportOverKo gate. */
function guaranteedKoMoves(
  session: BattleSession,
  moves: MoveChoiceInfo[],
  hp: number,
): MoveChoiceInfo[] {
  return moves.filter(
    (info) =>
      info.range !== null &&
      !info.range.isImmune &&
      moveWorksThisTurn(session, info) &&
      guaranteedKo(info.range, hp),
  )
}

/** Whether `info`'s move is certain to fail now, so the attacker's last
 * fallback must not spend the turn on it (a staller must not repeat Leech Seed
 * on a seeded target). Every gate is the file's own: the attack canceller, the
 * Fake Out first-turn gate, an immune damaging move, each status / recovery
 * handler's eligibility test, Leech Seed's target gates, target-side status
 * blocking, a full-HP heal, an active Wish, and a repeated Protect. */
function moveFailsNow(session: BattleSession, info: MoveChoiceInfo, memory: RoleMemory): boolean {
  if (info.blocked) return true
  if (!moveWorksThisTurn(session, info)) return true
  if (info.moveId === '') return false
  const move = session.data.dataContext.move(info.moveId)
  if (!move) return false
  // A damaging move whose type the target is immune to.
  if (move.split !== 'STATUS' && info.range?.isImmune === true) return true
  const effect = move.effect
  const deps = aiDamageDepsFor(session.data, session.state, session.inverseBattle)
  if (effect && STATUS_EFFECTS.has(effect) && !statusMoveWorks(session, info.moveId, effect)) return true
  if (effect === 'EFFECT_LEECH_SEED' && !leechSeedWorks(session, info.moveId, deps)) return true
  // A status move on a selected target runs the target-side gates
  // (attackcanceler's blocksStatusMove / Magic Bounce). USER, field and ally
  // targets never do.
  if (
    move.split === 'STATUS' &&
    (move.target === 'SELECTED' || move.target === 'BOTH') &&
    targetBlocksStatusMove(session, info.moveId, 0, 1, deps, false)
  ) {
    return true
  }
  if (effect && RECOVERY_EFFECTS.has(effect) && !recoveryMoveWorks(session, info.moveId, effect)) return true
  if (effect && FULL_HP_RECOVERY_EFFECTS.has(effect)) {
    const mon = session.state.battlers[0]?.mon
    if (!mon || mon.hp >= mon.maxHp) return true
  }
  if (effect === 'EFFECT_WISH' && (session.state.field.wishCounter[0] ?? 0) !== 0) return true
  // MODEL CHOICE: the policy's own "did not protect last turn" gate, as in
  // chooseStaller. In the C a second Protect is not certain to fail
  // (ProtectSucceeds, battle_script_commands.c:6649-6655; sProtectSuccessRates :727).
  if (isProtectionMove(session, info.moveId) && usedProtectionLastTurn(session, memory)) return true
  // Substitute: BattleScript_EffectSubstitute (data/battle_scripts_1.s:4506-4513)
  // jumps to BattleScript_AlreadyHasSubstitute when STATUS2_SUBSTITUTE is set;
  // Cmd_setsubstitute (src/battle_script_commands.c:10535-10543) fails the move
  // when hp <= max(1, floor(maxHp / 4)).
  if (effect === 'EFFECT_SUBSTITUTE') {
    const mon = session.state.battlers[0]?.mon
    if (!mon) return true
    if ((mon.status2 & STATUS2_SUBSTITUTE) !== 0) return true
    if (mon.hp <= Math.max(1, Math.floor(mon.maxHp / 4))) return true
  }
  // A screen already up fails unless the user carries Screen Cleaner
  // (Cmd_setreflect, src/battle_script_commands.c:9320;
  // Cmd_setlightscreen, :10253; VARIOUS_SET_AURORA_VEIL, :7749-7752), tested
  // through each SCREEN_EFFECTS row's own `up` and the same
  // battlerHasSimAbility check handleReflect makes (moveEffects.ts:2998-3006).
  // Aurora Veil also fails without hail / Aurora Borealis (handleAuroraVeil,
  // moveEffects.ts:3052-3068).
  const screenRow = SCREEN_EFFECTS.find((row) => row.effect === effect)
  if (screenRow) {
    const battler = session.state.battlers[0]
    const hasScreenCleaner =
      !!battler &&
      battlerHasSimAbility(
        session.state,
        battler,
        'ABILITY_SCREEN_CLEANER',
        false,
        0,
        false,
        session.data.dataContext,
      )
    if (screenRow.up(session) && !hasScreenCleaner) return true
    if (effect === 'EFFECT_AURORA_VEIL' && !auroraVeilWorks(session)) return true
  }
  return false
}

function pickStatusMove(session: BattleSession, moves: MoveChoiceInfo[]): MoveChoiceInfo | undefined {
  for (const info of moves) {
    if (!info.moveId) continue
    const effect = session.data.dataContext.move(info.moveId)?.effect ?? null
    if (effect && STATUS_EFFECTS.has(effect) && statusMoveWorks(session, info.moveId, effect)) {
      return info
    }
  }
  return undefined
}

function pickHazardMove(
  session: BattleSession,
  moves: MoveChoiceInfo[],
  targetLayers: number,
): MoveChoiceInfo | undefined {
  for (const hazard of HAZARD_EFFECTS) {
    const target = Math.min(targetLayers, hazard.max)
    if (hazardCount(session, hazard.effect) >= target) continue
    const move = moves.find(
      (info) => info.moveId !== '' && session.data.dataContext.move(info.moveId)?.effect === hazard.effect,
    )
    if (move) return move
  }
  return undefined
}

function pickRecoveryMove(session: BattleSession, moves: MoveChoiceInfo[]): MoveChoiceInfo | undefined {
  const battler = session.state.battlers[0]
  if (!battler) return undefined
  const deps = aiDamageDepsFor(session.data, session.state, session.inverseBattle)
  let restChoice: MoveChoiceInfo | undefined
  for (const info of moves) {
    if (!info.moveId) continue
    const effect = session.data.dataContext.move(info.moveId)?.effect ?? null
    if (!effect || !RECOVERY_EFFECTS.has(effect) || !recoveryMoveWorks(session, info.moveId, effect, battler, deps)) {
      continue
    }
    if (effect === 'EFFECT_REST') {
      // MODEL CHOICE: Rest puts the user to sleep for 3 turns, so choose it
      // only when no other usable recovery move exists.
      if (!restChoice) restChoice = info
    } else {
      return info
    }
  }
  return restChoice
}

/** attacker: Fake Out on its first turn in; else a guaranteed KO, highest
 * accuracy first then the highest lowest roll (a priority KO first when slower
 * and threatened); else optional utility step; else the best accuracy-weighted
 * damage (decision 14, plan :329). The last fallback skips moves certain to
 * fail (`moveFailsNow`). */
function chooseAttacker(
  session: BattleSession,
  view: PredictionView,
  targetSlot: number | null,
  hp: number,
  memory: RoleMemory,
  utility = false,
): RoleDecision {
  const moves = evaluateMoves(session, targetSlot)
  const active = session.state.battlers[0]

  // Fake Out gate: BattleScript_EffectFakeOut jumpifnotfirstturn
  // (data/battle_scripts_1.s:5932-5934; Cmd_jumpifnotfirstturn,
  // battle_script_commands.c:9439-9446) -- it works only while the user's own
  // isFirstTurn is nonzero. The type-immunity case rides on the range's
  // isImmune.
  if (active && active.volatiles.isFirstTurn) {
    const fakeOut = moves.find((info) => info.moveId === MOVE_FAKE_OUT && info.range && !info.range.isImmune)
    if (fakeOut) return { choice: fakeOut.choice, tag: 'fakeout' }
  }

  // A guaranteed KO needs the lowest roll to finish the target. An off-turn
  // EFFECT_FAKE_OUT cannot work (BattleScript_EffectFakeOut's
  // jumpifnotfirstturn, data/battle_scripts_1.s:5930-5934), so it is not a KO
  // move -- the same gate teamLayer.ts's isKoMove applies.
  const kos = guaranteedKoMoves(session, moves, hp)

  // MODEL CHOICE (policy, not a game fact): when an incoming move can KO us and
  // no bench slot is predicted, a move that acts after it is worth nothing --
  // the mon faints before using it. So if a guaranteed KO is itself preempted
  // by the predicted action's real turn order (`outspeeds`, i.e.
  // getWhoStrikesFirst with priority), prefer a damaging move that DOES strike
  // first, even when it cannot KO. Turn order here is the sim's own:
  // getMovePriority applies move priority and the ability bonuses
  // (battle_main.c:4257-4292), not raw Speed.
  const preempted = view.koThreat && view.switchSlot === null
  const fasterDamaging = (): MoveChoiceInfo[] =>
    moves.filter(
      (info) =>
        hasDamage(info.range) &&
        moveWorksThisTurn(session, info) &&
        outspeeds(session, info.choice.action, view.predictedAction),
    )
  if (kos.length > 0) {
    const faster = kos.filter((info) => outspeeds(session, info.choice.action, view.predictedAction))
    if (faster.length > 0) return { choice: bestGuaranteedKo(faster).choice, tag: 'ko' }
    if (preempted) {
      const striking = fasterDamaging()
      if (striking.length > 0) return { choice: bestByDamage(striking).choice, tag: 'damage' }
    }
    return { choice: bestGuaranteedKo(kos).choice, tag: 'ko' }
  }

  // MODEL CHOICE: the order (status, hazards, recovery), the 2HKO gate, the
  // 2-bench-mon gate and the default heal threshold are policy choices, not
  // game facts.
  if (utility && !view.koThreat) {
    const utilityMoves = moves.filter((info) => !info.blocked)
    // Note: statusMoveWorks checks the active foe (battler 1), while `hp` may
    // be a predicted switch-in's (`targetHp(session, slot)`). Accepted
    // approximation.
    const hasTwoHko = moves.some(
      (info) =>
        hasDamage(info.range) &&
        !info.range.isImmune &&
        moveWorksThisTurn(session, info) &&
        2 * lowestRoll(info.range) >= hp,
    )
    if (!hasTwoHko) {
      const status = pickStatusMove(session, utilityMoves)
      if (status) return { choice: status.choice, tag: 'utility-status' }
    }

    const foeActiveSlot = session.state.battlers[1]?.partyIndex
    let foeLivingBench = 0
    const foeParty = session.state.sides[1].party
    for (let slot = 0; slot < foeParty.length; slot++) {
      if (slot === foeActiveSlot) continue
      const entry = foeParty[slot]
      if (entry && entry.speciesId !== null && entry.hp > 0) {
        foeLivingBench++
      }
    }
    if (foeLivingBench >= 2) {
      const hazard = pickHazardMove(session, utilityMoves, 1)
      if (hazard) return { choice: hazard.choice, tag: 'utility-hazard' }
    }

    const activeMon = active?.mon
    if (activeMon && activeMon.hp * 100 < DEFAULT_HEAL_THRESHOLD * activeMon.maxHp) {
      const heal = pickRecoveryMove(session, utilityMoves)
      if (heal) return { choice: heal.choice, tag: 'utility-heal' }
    }
  }

  const damaging = moves.filter((info) => hasDamage(info.range))
  if (damaging.length > 0) {
    if (preempted) {
      const striking = fasterDamaging()
      if (striking.length > 0) return { choice: bestByDamage(striking).choice, tag: 'damage' }
    }
    return { choice: bestByDamage(damaging).choice, tag: 'damage' }
  }

  const fallback =
    moves.find((info) => !moveFailsNow(session, info, memory))?.choice ?? moves[0]?.choice ?? legalChoices(session)[0]
  if (!fallback) throw new Error('chooseRoleAction: no legal choice for battler 0')
  return { choice: fallback, tag: 'first' }
}

/** The bench slot that takes the least of the predicted move's highest roll,
 * or null when there is no living reserve. Singles: the only active slot is
 * battler 0's partyIndex. */
export function pickBenchSlot(session: BattleSession, predictedMoveId: string | null): number | null {
  const party = session.state.sides[0].party
  const activeSlot = session.state.battlers[0]?.partyIndex ?? 0
  const living: number[] = []
  for (let slot = 0; slot < party.length; slot++) {
    const mon = party[slot]
    if (mon && mon.speciesId !== null && mon.hp > 0 && slot !== activeSlot) living.push(slot)
  }
  if (living.length === 0) return null
  if (!predictedMoveId) return living[0]!
  let best = living[0]!
  let bestHigh = Infinity
  for (const slot of living) {
    const range = rangeOnOurReserve(session, predictedMoveId, slot)
    const high = range && !range.isImmune ? highestRoll(range) : 0
    if (high < bestHigh) {
      bestHigh = high
      best = slot
    }
  }
  return best
}

/** The bench slot a HARD switch may actually send in, or null when none is
 * safer than staying in. `pickBenchSlot` ranks by the predicted move's absolute
 * highest roll, which ignores current HP: a 10 HP bench mon that takes 5 damage
 * looks "safe" against a fresh mon that takes 46 even though the first is a KO
 * and the second is not. This helper ranks by share of current HP instead.
 *
 * A bench slot qualifies when its share is below 1 (the predicted highest roll
 * does not KO it) AND below the active mon's share. With no predicted move, or
 * an active mon whose share is 0 (immune to it), only a slot that also takes 0
 * qualifies -- switching there would gain nothing. Ties go to the lower slot.
 *
 * Only the hard-switch path is gated: a pivot move keeps the old `pickBenchSlot`
 * choice, because it acts through its own priority and is not the "save the mon
 * before the hit lands" case this guards. */
export function safeSwitchSlot(session: BattleSession, predictedMoveId: string | null): number | null {
  const party = session.state.sides[0].party
  const active = session.state.battlers[0]
  const activeSlot = active?.partyIndex ?? 0
  const shareOf = (range: AiDamageRolls | null, hp: number): number => {
    if (!range || range.isImmune || hp <= 0) return 0
    return highestRoll(range) / hp
  }
  let activeShare = 0
  if (predictedMoveId && active) {
    const deps = aiDamageDepsFor(session.data, session.state, session.inverseBattle)
    activeShare = shareOf(aiDamageRolls(session.state, predictedMoveId, 1, 0, deps), active.mon.hp)
  }
  let best: number | null = null
  let bestShare = Infinity
  for (let slot = 0; slot < party.length; slot++) {
    const mon = party[slot]
    if (!mon || mon.speciesId === null || mon.hp <= 0 || slot === activeSlot) continue
    const share = predictedMoveId ? shareOf(rangeOnOurReserve(session, predictedMoveId, slot), mon.hp) : 0
    const qualifies = !predictedMoveId || activeShare === 0 ? share === 0 : share < 1 && share < activeShare
    if (!qualifies) continue
    if (share < bestShare) {
      bestShare = share
      best = slot
    }
  }
  return best
}

/** The first pivot move in `pivotMoves` order that can really switch
 * (`pivotSwitchWorks`), so a failing first pivot never hides a working second
 * one. Shared by choosePivot and chooseSupport; null when none qualifies. The
 * live-bench-slot requirement stays at the call sites, as do Shed Tail's HP and
 * substitute gates (inside pivotSwitchWorks). */
function pickPivotMove(
  session: BattleSession,
  moves: MoveChoiceInfo[],
  targetSlot: number | null,
): MoveChoiceInfo | null {
  for (const id of pivotMoves(session.data)) {
    const pivot = moves.find((info) => info.moveId === id)
    if (!pivot) continue
    const effect = session.data.dataContext.move(id)?.effect ?? null
    if (!pivotSwitchWorks(session, pivot, effect, targetSlot)) continue
    return pivot
  }
  return null
}

/**
 * A voluntary switch to `slot`, by the active mon's pivot move when it has a
 * usable one, else by a hard switch (decision 14). Shared by the team layer and
 * the pivot role so the two cannot drift.
 *
 * A pivot is taken only when `!view.threatened || outspeeds(session, info.choice.action, view.predictedAction)`.
 * When threatened, a slower pivot lets the predicted hit land on the mon being saved,
 * while a hard switch resolves before moves.
 *
 * `pivotSwitchWorks` gates HIT_ESCAPE on non-immune range, Shed Tail
 * on HP and substitute, and Parting Shot on target stat stages.
 *
 * A pivot move-switch ignores escape prevention (jumpifcantswitch SWITCH_IGNORE_ESCAPE_PREVENTION,
 * battle_scripts_1.s:5271, :5358, :5379) and so is returned even when trapped. When no
 * pivot qualifies, the hard switch is whatever `legalChoices` offers: that function drops
 * the SWITCH choice when the party menu would refuse it (arena flag, CanBattlerEscape
 * false or IsAbilityPreventingEscape prevents, battle_main.c:3747-3755, escape.ts), so we
 * look the choice up there instead of re-testing trapping here. `slot` must be a switchable
 * bench slot (the same test `legalChoices` uses) and the battler must not be locked into a
 * multi-turn move; otherwise no switch is possible. `targetSlot` is the predicted switch-in
 * the moves are evaluated against (null = the active battler 1).
 */
export function switchChoice(
  session: BattleSession,
  slot: number,
  view: PredictionView,
  targetSlot: number | null = null,
): PlayerChoice | null {
  if (lockedMoveOf(session.state, 0) !== null) return null
  if (!switchableBenchSlots(session.state, 0).includes(slot)) return null
  const pivotIds = new Set(pivotMoves(session.data))
  for (const info of evaluateMoves(session, targetSlot)) {
    if (!info.moveId || !pivotIds.has(info.moveId)) continue
    const effect = session.data.dataContext.move(info.moveId)?.effect ?? null
    if (!pivotSwitchWorks(session, info, effect, targetSlot)) continue
    if (view.threatened && !outspeeds(session, info.choice.action, view.predictedAction)) continue
    return { ...info.choice, switchTo: slot }
  }
  const hard = legalChoices(session).find((choice) => choice.action.action === 'SWITCH' && choice.switchTo === slot)
  return hard ?? null
}

/** pivot: on a bad matchup (threatened, or unable to damage the target) hand off
 * with the shared `switchChoice` -- a pivot move that can really switch (and,
 * when threatened, acts before the predicted hit) or a hard switch -- into the
 * bench mon that takes the predicted move best; else play as attacker
 * (decision 14). A failing pivot move must not hide a working next one, and
 * when no pivot move qualifies the hard switch is the right answer: it resolves
 * before moves, so the mon being saved is not KO'd first. */
function choosePivot(
  session: BattleSession,
  view: PredictionView,
  targetSlot: number | null,
  hp: number,
  params: RoleParams,
  memory: RoleMemory,
): RoleDecision {
  const moves = evaluateMoves(session, targetSlot)

  // A guaranteed KO that strikes first comes before any switch: switching out
  // of a free faint throws the turn away, and the switch can only be made
  // because the predicted hit was going to land on the mon being saved.
  const kos = guaranteedKoMoves(session, moves, hp).filter((info) =>
    outspeeds(session, info.choice.action, view.predictedAction),
  )
  if (kos.length > 0) return { choice: bestGuaranteedKo(kos).choice, tag: 'ko' }

  const canDamage = moves.some((info) => dealsDamage(info.range))
  const badMatchup = params.badMatchup ?? 'either'
  const threatenedGate = badMatchup !== 'noDamage' && view.threatened
  const noDamageGate = badMatchup !== 'threatened' && !canDamage
  if (threatenedGate || noDamageGate) {
    const bench = pickBenchSlot(session, view.predictedMoveId)
    if (bench !== null) {
      const decision = switchChoice(session, bench, view, targetSlot)
      if (decision) {
        // The pivot-move path is unchanged: a pivot move that really switches is
        // taken as it is.
        if (decision.action.action !== 'SWITCH') return { choice: decision, tag: 'pivot' }
        // A hard switch resolves before the predicted hit, so it must not send
        // in a mon that takes a bigger share of that hit than the one being
        // saved. pickBenchSlot ranks by absolute roll, so check the slot again
        // by share of current HP before committing to it.
        const safe = safeSwitchSlot(session, view.predictedMoveId)
        if (safe !== null) {
          const safeDecision = switchChoice(session, safe, view, targetSlot)
          if (safeDecision) {
            return {
              choice: safeDecision,
              tag: safeDecision.action.action === 'SWITCH' ? 'switch' : 'pivot',
            }
          }
        }
      }
    }
  }
  return chooseAttacker(session, view, targetSlot, hp, memory, params.utility === true)
}

/** The current layer count on the OPPOSING side (we lay hazards on sides[1]).
 * Stealth Rock's presence is the side status bit; its ER type lives in
 * `timers.stealthRockType` (state.ts:520-524). */
function hazardCount(session: BattleSession, effect: string): number {
  const side = session.state.sides[1]
  switch (effect) {
    case 'EFFECT_SPIKES':
      return side.timers.spikesAmount
    case 'EFFECT_TOXIC_SPIKES':
      return side.timers.toxicSpikesAmount
    case 'EFFECT_STEALTH_ROCK':
      return (side.statuses & SIDE_STATUS_STEALTH_ROCK) !== 0 ? 1 : 0
    default:
      return 0
  }
}

/** The highest of our Attack, Sp. Atk and Speed stages relative to neutral.
 * statStages[] stores the C's internal 0..12 with 6 neutral (constants.ts:63;
 * STAT_ATK = 1, STAT_SPEED = 3, STAT_SPATK = 4, constants.ts:46-49). */
function currentBoostStage(session: BattleSession): number {
  const mon = session.state.battlers[0]?.mon
  if (!mon) return 0
  const stages = (stat: number) => (mon.statStages[stat] ?? DEFAULT_STAT_STAGE) - DEFAULT_STAT_STAGE
  return Math.max(stages(STAT_ATK), stages(STAT_SPATK), stages(STAT_SPEED))
}

/** True when any live opponent party mon can undo our stages: a Haze or
 * phazing move, or an Unaware slot. The opposing movesets are visible
 * (SimPartyMon.moves is Slot4<string | null>, state.ts:447).
 *
 * `MOVE_ROAR_OF_TIME` is a plain hit, not a phaze, when its holder has
 * ABILITY_TEMPORAL_RUPTURE: BattleScript_EffectHitSwitchTarget
 * (battle_scripts_1.s:1669-1671) is `jumpifnotmove MOVE_ROAR_OF_TIME, ...Continue`
 * then `jumpifability BS_ATTACKER, ABILITY_TEMPORAL_RUPTURE, BattleScript_EffectHit`,
 * and the sim's switch handler applies the same test (turn.ts:5073-5085). The
 * ability check runs against the holder itself (C's actor is BS_ATTACKER), so
 * Mold Breaker cannot matter and only Neutralizing Gas / Gastro Acid can
 * suppress it; a reserve battler is rebuilt through `stateWithReserve` so its
 * live abilities are the ones read. */
function opponentCanUndoBoosts(session: BattleSession): boolean {
  const party = session.state.sides[1].party
  const activePartyIndex = session.state.battlers[1]?.partyIndex ?? -1
  for (let slot = 0; slot < party.length; slot++) {
    const mon = party[slot]
    if (!mon || mon.speciesId === null || mon.hp <= 0) continue
    for (const moveId of mon.moves) {
      if (!moveId) continue
      const effect = session.data.dataContext.move(moveId)?.effect
      if (!effect || !PHASE_OUT_EFFECTS.has(effect)) continue
      if (moveId !== 'MOVE_ROAR_OF_TIME') return true
      // The mon on the field keeps its live battler state; a reserve is rebuilt
      // the way a switch-in would (`stateWithReserve`), so its abilities and the
      // field's suppression flags are the ones the game would see.
      const battlerState =
        slot === activePartyIndex && session.state.battlers[1]
          ? session.state
          : stateWithReserve(session.state, 1, mon, slot)
      const battler = battlerState.battlers[1]
      if (
        battler === null ||
        !battlerHasSimAbility(
          battlerState,
          battler,
          'ABILITY_TEMPORAL_RUPTURE',
          false,
          battler.id,
          false,
          session.data.dataContext,
        )
      ) {
        return true
      }
    }
    for (const ability of [mon.abilities.ability, ...mon.abilities.innates]) {
      if (ability && UNAWARE_ABILITIES.includes(ability)) return true
    }
  }
  return false
}

/** Whether a move is a usable self-boost for set-up or Baton Pass. */
function isUsableBoostMove(session: BattleSession, info: MoveChoiceInfo): boolean {
  if (!info.moveId) return false
  const stats = boostStatsOf(session, info.moveId)
  if (!stats || stats.length === 0) return false
  const mon = session.state.battlers[0]?.mon
  if (!mon) return false
  // The handler fails when every stat it raises is already MAX_STAT_STAGE
  // (BattleScript_EffectStatUp's jumpifstat check); don't pick such a move.
  if (!stats.some((stat) => (mon.statStages[stat] ?? DEFAULT_STAT_STAGE) < MAX_STAT_STAGE)) {
    return false
  }
  // Cmd_maxattackhalvehp (battle_script_commands.c:11338-11354; handleBellyDrum
  // moveEffects.ts:1698-1700): Belly Drum fails when current HP <= maxHp / 2.
  const move = session.data.dataContext.move(info.moveId)
  if (move?.effect === 'EFFECT_BELLY_DRUM') {
    const halfHp = Math.max(1, Math.floor(mon.maxHp / 2))
    if (mon.hp <= halfHp) return false
  }
  return true
}

/** setupSweeper: while below the target stage, safe (no sample threatens) and
 * the opponent cannot undo the boost, use a legal self-boost move; else play as
 * attacker (decision 14). */
function chooseSetupSweeper(
  session: BattleSession,
  view: PredictionView,
  targetSlot: number | null,
  hp: number,
  params: RoleParams,
  memory: RoleMemory,
): RoleDecision {
  const targetStage = params.targetStage ?? DEFAULT_TARGET_STAGE
  if (!view.threatened && !opponentCanUndoBoosts(session) && currentBoostStage(session) < targetStage) {
    const moves = evaluateMoves(session, targetSlot)
    const boost = moves.find((info) => isUsableBoostMove(session, info))
    if (boost) return { choice: boost.choice, tag: 'setup' }
  }
  return chooseAttacker(session, view, targetSlot, hp, memory, params.utility === true)
}

/** leadHazard: lay hazards while below the target layers and not threatened
 * with a KO; then play the fallback role (decision 14). */
function chooseLeadHazard(
  session: BattleSession,
  view: PredictionView,
  targetSlot: number | null,
  hp: number,
  params: RoleParams,
  memory: RoleMemory,
  _trace: PolicyTraceEntry[] | undefined,
): RoleDecision {
  if (!view.koThreat) {
    const moves = evaluateMoves(session, targetSlot).filter((info) => !info.blocked)
    const hazard = pickHazardMove(session, moves, params.targetLayers ?? 1)
    if (hazard) return { choice: hazard.choice, tag: 'hazard' }
  }
  if ((params.fallbackRole ?? 'attacker') === 'staller') {
    const staller = chooseStaller(session, view, targetSlot, hp, params, memory)
    return { choice: staller.choice, tag: 'staller', subTag: staller.tag }
  }
  return chooseAttacker(session, view, targetSlot, hp, memory, params.utility === true)
}

/** staller: status the target when it has none; heal below the threshold
 * (recovery, or Wish then Protect); Protect while residual damage ticks; else a
 * residual or damaging move (decision 14). */
function chooseStaller(
  session: BattleSession,
  view: PredictionView,
  targetSlot: number | null,
  hp: number,
  params: RoleParams,
  memory: RoleMemory,
): RoleDecision {
  // A move CANCELLER_PSYCHIC_TERRAIN stops is no move at all: dropping it here
  // covers the status, Leech Seed, Ghost Curse and hazard picks below.
  const moves = evaluateMoves(session, targetSlot).filter((info) => !info.blocked)
  const findEffect = (effect: string): MoveChoiceInfo | undefined =>
    moves.find((info) => info.moveId !== '' && session.data.dataContext.move(info.moveId)?.effect === effect)
  const findProtect = (): MoveChoiceInfo | undefined =>
    moves.find((info) => info.moveId !== '' && isProtectionMove(session, info.moveId))

  // 1. Status the target when it has none and the move works on it. Skipped
  //    when a sample can KO us: a status move would not save the turn then.
  if (!view.koThreat) {
    const status = pickStatusMove(session, moves)
    if (status) return { choice: status.choice, tag: 'status' }
  }

  // 2. Heal below the threshold.
  const battler = session.state.battlers[0]
  const mon = battler?.mon
  const healThreshold = params.healThreshold ?? DEFAULT_HEAL_THRESHOLD
  if (battler && mon && mon.hp * 100 < healThreshold * mon.maxHp) {
    const heal = pickRecoveryMove(session, moves)
    if (heal) return { choice: heal.choice, tag: 'heal' }
    // Wish: BattleScript_EffectWish, :6306-6313. Cmd_trywish case 0 fails
    // while wishCounter != 0 (battle_script_commands.c:11784-11793).
    const wish = findEffect('EFFECT_WISH')
    const wishCounter = session.state.field.wishCounter[0] ?? 0
    if (wish && wishCounter === 0) return { choice: wish.choice, tag: 'wish' }
    // Counter 1: the Wish used last turn lands at the end of THIS turn, so
    // Protect now. The C decrements at end of turn and heals when it reaches 0
    // (battle_util.c:1946).
    if (wishCounter === 1 && !usedProtectionLastTurn(session, memory)) {
      const protect = findProtect()
      if (protect) return { choice: protect.choice, tag: 'protect' }
    }
  }

  // 3. Protect while residual damage ticks on the target and we did not protect
  //    last turn (ProtectSucceeds, battle_script_commands.c:6649-6655).
  if (!usedProtectionLastTurn(session, memory) && targetHasResidual(session)) {
    const protect = findProtect()
    if (protect) return { choice: protect.choice, tag: 'protect' }
  }

  // 4. Residual, else damaging. Leech Seed fails on a Grass target or when
  //    already seeded (handleLeechSeed, battle_scripts_1.s:4579-4590); Curse
  //    takes its Ghost branch when the attacker is Ghost OR fog is effective on
  //    it (BattleScript_EffectCurse, :4928-4930:
  //    `jumpiftype BS_ATTACKER, TYPE_GHOST` then
  //    `jumpifweatheraffected BS_ATTACKER, WEATHER_FOG_ANY`), and that branch
  //    sets STATUS2_CURSED on a target that lacks it (Cmd_cursetarget,
  //    battle_script_commands.c:11103-11113). The fog test is the handler's own
  //    isBattlerWeatherAffected(state, battlerId, WEATHER_FOG_ANY, deps)
  //    (moveEffects.ts:3806), so Cloud Nine / Air Lock via grounding is respected.
  const target = session.state.battlers[1]
  if (target) {
    const deps = aiDamageDepsFor(session.data, session.state, session.inverseBattle)
    const leechSeed = findEffect('EFFECT_LEECH_SEED')
    if (leechSeed && leechSeedWorks(session, leechSeed.moveId, deps)) {
      return { choice: leechSeed.choice, tag: 'residual' }
    }
    const curse = findEffect('EFFECT_CURSE')
    if (curse && (target.mon.status2 & STATUS2_CURSED) === 0) {
      if (isGhostCurseUser(session)) {
        if (!blocksStatusMove(session.state, 0, 1, curse.moveId, deps)) {
          return { choice: curse.choice, tag: 'residual' }
        }
      }
    }
  }

  return chooseAttacker(session, view, targetSlot, hp, memory, false)
}

/** The support's first effect to set, in decision 14's priority order:
 * screens, weather, terrain, Trick Room. Null when every effect is already up. */
function chooseSupportSetter(
  session: BattleSession,
  moves: MoveChoiceInfo[],
  view: PredictionView,
): RoleDecision | null {
  const findMove = (effect: string): MoveChoiceInfo | undefined =>
    moves.find(
      (info) =>
        info.moveId !== '' &&
        // A CANCELLER_PSYCHIC_TERRAIN stop is not a setter: it executes nothing
        // (battle_util.c:3542-3549). Screens, terrains and weather moves normally
        // target the user / all battlers, but a Forecast holder's weather move
        // resolves to SELECTED and can be Prankster-boosted.
        !info.blocked &&
        session.data.dataContext.move(info.moveId)?.effect === effect,
    )

  for (const row of SCREEN_EFFECTS) {
    const move = findMove(row.effect)
    if (!move) continue
    const up = row.up(session)
    // Never pick Aurora Veil when it would fail without hail / Aurora Borealis
    // (moveEffects.ts:3014). The other screens have no such condition.
    if (row.effect === 'EFFECT_AURORA_VEIL' && !auroraVeilWorks(session)) continue
    if (!up) return { choice: move.choice, tag: 'screen' }
  }

  if (weatherMoveWorks(session)) {
    for (const row of WEATHER_EFFECTS) {
      const move = findMove(row.effect)
      if (!move) continue
      const up = (session.state.field.weather & row.mask) !== 0
      if (!up) return { choice: move.choice, tag: 'weather' }
    }
  }

  for (const row of TERRAIN_EFFECTS) {
    const move = findMove(row.effect)
    if (!move) continue
    const up = (session.state.field.statuses & row.flag) !== 0
    if (!up) return { choice: move.choice, tag: 'terrain' }
  }

  const trickRoom = findMove('EFFECT_TRICK_ROOM')
  if (trickRoom) {
    const up = (session.state.field.statuses & STATUS_FIELD_TRICK_ROOM) !== 0
    // Never re-cast while up: handleRoomMove toggles it OFF (moveEffects.ts:
    // 3461-3475). Trick Room helps the slower side, so set it only when we are
    // slower. Trick Room is priority -7 in the pinned snapshot (moves.json), so
    // its own action always orders last; compare RAW speed with a
    // neutral-priority view of the action, the same way chooseAttacker's KO
    // tie-break reads "outspeeds".
    const neutral = trickRoom.choice.action.chosenMove
      ? { ...trickRoom.choice.action, chosenMove: { ...trickRoom.choice.action.chosenMove, priority: 0 } }
      : trickRoom.choice.action
    if (!up && !outspeeds(session, neutral, view.predictedAction)) {
      return { choice: trickRoom.choice, tag: 'trickroom' }
    }
  }

  return null
}

/** Whether the support role still has a field or side effect to set from this
 * position: the role's own setter rule (`chooseSupportSetter`) picks something.
 * The team layer's bring-in-support purpose uses this instead of copying the
 * "effect is up" logic (teamLayer.ts).
 *
 * Only the screens, weather, terrain and Trick Room count. The Baton Pass
 * own-boost set-up is deliberately excluded (only the setter rule runs): a
 * freshly switched-in mon always starts at stage 0, so counting its own boosts
 * as a pending effect would pull it in forever. MODEL CHOICE, not a game fact. */
export function supportEffectPending(session: BattleSession, view: PredictionView): boolean {
  return chooseSupportSetter(session, evaluateMoves(session, null), view) !== null
}

/** The sim's damage distribution for one move as an equiprobable multiset, the
 * shape `calcKoChances` takes. Mirrors damageResolver.ts `resolve`
 * (:299-316): the crit is drawn with probability `1/critChanceDenominator`
 * (null = never, 1 = always), then one of the 16 rolls; Bad Luck / Bad Omen
 * forces the minimum (`isForcedMinRoll`); a multi-hit move uses the summed
 * `totalRolls` / `totalCritRolls`. A status move (`range === null`) and an
 * immune target both deal 0. */
export function damageDistribution(range: AiDamageRolls | null): number[] {
  if (!range || range.isImmune) return [0]
  const nonRolls = range.totalRolls ?? range.rolls
  const critRolls = range.totalRolls ? range.totalCritRolls : range.critRolls
  const non = range.isForcedMinRoll ? [nonRolls[0]!] : nonRolls
  const crit = critRolls === null ? null : range.isForcedMinRoll ? [critRolls[0]!] : critRolls
  const denominator = range.critChanceDenominator
  if (denominator === null || crit === null) return [...non]
  if (denominator === 1) return [...crit]
  const multiset: number[] = []
  for (let i = 0; i < denominator - 1; i++) multiset.push(...non)
  multiset.push(...crit)
  return multiset
}

/** Whether an opponent's `moveId` cannot connect with us at all, because WE use
 * a status move on BOTH turns the own-boost gate predicts (the boost this turn,
 * Baton Pass the next). Two effects fail outright against a status user:
 * - EFFECT_SUCKER_PUNCH: VARIOUS_SUCKER_PUNCH_CHECK fails the move when it acts
 *   after the target, or when the target's chosen move has split SPLIT_STATUS
 *   (src/battle_script_commands.c:7213-7219; BattleScript_EffectSuckerPunch,
 *   data/battle_scripts_1.s:2336-2340).
 * - EFFECT_FAKE_OUT: Cmd_jumpifnotfirstturn fails unless the attacker is still
 *   on its first turn, `gVolatileStructs[].isFirstTurn` (2 on switch-in,
 *   decremented by TurnValuesCleanUp), or the hit is a queued extra attack
 *   (src/battle_script_commands.c:9439-9446; BattleScript_EffectFakeOut,
 *   data/battle_scripts_1.s:5932-5934).
 * Read on the session passed in, so a probe that has played its first turn and
 * a live first turn disagree exactly as the C does. */
function cannotHitStatusUser(session: BattleSession, attackerId: number, moveId: string): boolean {
  const effect = session.data.dataContext.move(moveId)?.effect
  if (effect === 'EFFECT_SUCKER_PUNCH') return true
  if (effect === 'EFFECT_FAKE_OUT') return !session.state.battlers[attackerId]?.volatiles.isFirstTurn
  return false
}

/** The distribution ONE predicted opponent move deals to us this turn, or `[0]`
 * when it cannot connect with a status user (`cannotHitStatusUser`). */
function incomingDistribution(session: BattleSession, moveId: string, deps: AiDamageDeps): number[] {
  if (cannotHitStatusUser(session, 1, moveId)) return [0]
  return damageDistribution(aiDamageRolls(session.state, moveId, 1, 0, deps))
}

function maxDamage(distribution: number[]): number {
  let max = 0
  for (const value of distribution) if (value > max) max = value
  return max
}

/** P(a hit KOs a battler at `hp`), read from the distribution itself. hp <= 0
 * is already a KO (calcKoChances returns [] there). */
export function koProbability(distribution: number[], hp: number): number {
  if (hp <= 0) return 1
  return calcKoChances(distribution, hp, 1)[0]?.probability ?? 0
}

/** Every move in battler 1's four slots that really has positive priority and
 * can damage battler 0. `getMovePriority` (turnOrder.ts:392) applies the
 * ability priority bonuses, unlike moves.json's declared `priority`. "Can
 * damage" means a non-null, non-immune range with a positive value. */
function priorityDamagers(session: BattleSession): number[][] {
  const mon = session.state.battlers[1]?.mon
  if (!mon) return []
  const deps = aiDamageDepsFor(session.data, session.state, session.inverseBattle)
  const result: number[][] = []
  for (let slot = 0; slot < mon.moves.length; slot++) {
    const moveId = mon.moves[slot]
    if (!moveId || (mon.pp[slot] ?? 0) <= 0) continue
    const action = buildMoveAction(session.state, session.data, 1, moveId, session.turnDeps.damage)
    if (!action.chosenMove) continue
    if (getMovePriority(session.state, 1, action.chosenMove, 0) <= 0) continue
    // A move that cannot hit a status user is not a damager (cannotHitStatusUser).
    if (cannotHitStatusUser(session, 1, moveId)) continue
    const distribution = damageDistribution(aiDamageRolls(session.state, moveId, 1, 0, deps))
    if (maxDamage(distribution) <= 0) continue
    result.push(distribution)
  }
  return result
}

/** Check 1, turn 1 on the live session: every predicted USE_MOVE, and every
 * real-priority move in the opponent's slots that can damage us, must have a
 * KO probability below the gate. A SWITCH sample is safe (decision 14); its
 * priority scan runs regardless. `predictAi` clones, so the live state and RNG
 * never move. Accuracy is not discounted: a hit is assumed to land. */
function firstTurnKoRiskSafe(session: BattleSession, hp: number): boolean {
  const deps = aiDamageDepsFor(session.data, session.state, session.inverseBattle)
  for (const sample of predictAi(session, SAMPLE_COUNT, PREDICTION_SEED)) {
    const action = sample.action
    if (!action || action.action !== 'USE_MOVE') continue
    const moveId = action.chosenMove?.id ?? action.moveToBeUsed?.id ?? null
    if (!moveId) continue
    const distribution = incomingDistribution(session, moveId, deps)
    if (koProbability(distribution, hp) >= BATON_BOOST_KO_RISK) return false
  }
  for (const distribution of priorityDamagers(session)) {
    if (koProbability(distribution, hp) >= BATON_BOOST_KO_RISK) return false
  }
  return true
}

interface SecondTurnRun {
  action: ChosenAction | null
  switchSlot: number | null
  /** The turn-1 predicted move's damage distribution (equal weights). */
  distribution: number[]
}

/** Check 2, turn 2 on a clone. `v` is the highest damage value that still has
 * MORE than BATON_BOOST_KO_RISK probability of being met or exceeded: with n
 * equiprobable values sorted ascending, k = floor(risk * n) + 1 and
 * v = sorted[n - k] (16 rolls with no crit gives sorted[13], 3/16 = 18.75%;
 * sorted[14] is only 12.5%). Not the maximum roll. */
function highestProbableDamage(distribution: number[]): number {
  const sorted = [...distribution].sort((a, b) => a - b)
  const k = Math.floor(BATON_BOOST_KO_RISK * sorted.length) + 1
  return sorted[sorted.length - k]!
}

/** Steps one clone of the session for turn 1 with the predicted move's first
 * hit forced to `v` (later hits of a multi-hit move to 0), then reports
 * whether the wrapper saw the predicted hit at all. Queued extra attacks and the
 * end-of-turn Future Sight hit (state.processingExtraAttacks) keep the sim's own
 * damage. Everything else -- Sturdy, Focus Sash, secondaries, end of turn -- is
 * the sim's own. */
function buildProbeTurn(
  session: BattleSession,
  boost: MoveChoiceInfo,
  run: SecondTurnRun,
  v: number,
  seed: number,
): { probe: BattleSession; sawTargetCall: boolean } {
  const probe = cloneSession(session, seed)
  const original = probe.turnDeps.damage
  let firstHitReplaced = false
  let sawTargetCall = false
  const wrapped: typeof original = {
    ...original,
    resolve(state, attackerId, targetId, action, context) {
      const resolution = original.resolve(state, attackerId, targetId, action, context)
      if (attackerId !== 1 || targetId !== 0 || state.processingExtraAttacks) return resolution
      sawTargetCall = true
      if (resolution.targetDamage === null || resolution.targetDamage <= 0) return resolution
      const targetDamage = firstHitReplaced ? 0 : v
      firstHitReplaced = true
      return { ...resolution, targetDamage }
    },
  }
  probe.turnDeps = { ...probe.turnDeps, damage: wrapped }
  probe.state.battlers[0]!.monToSwitchIntoId = PARTY_SIZE
  if (run.action && run.action.action === 'SWITCH' && run.switchSlot !== null) {
    probe.state.battlers[1]!.monToSwitchIntoId = run.switchSlot
  }
  stepTurn(probe, boost.choice.action, run.action)
  return { probe, sawTargetCall }
}

/** (b) of check 2: P(hit1 + hit2 >= our HP) below the gate, with the two hits
 * treated as independent. `a` ranges over the turn-1 distribution; the probe's
 * `hpAfter` already carries turn 1's chip or healing at the forced `v`, so
 * `remaining(a) = hpAfter + v - a` is the HP the turn-2 hit must remove.
 * Equal `a` values are grouped with a count so the loop stays small. */
function twoHitKoRiskBelowGate(
  turnOne: number[],
  v: number,
  liveHp: number,
  hpAfter: number,
  moveDistributions: number[][],
): boolean {
  const counts = new Map<number, number>()
  for (const a of turnOne) counts.set(a, (counts.get(a) ?? 0) + 1)
  for (const distribution of moveDistributions) {
    let chanceSum = 0
    for (const [a, count] of counts) {
      const remaining = hpAfter + v - a
      const chance = a >= liveHp || remaining <= 0 ? 1 : koProbability(distribution, remaining)
      chanceSum += chance * count
    }
    if (chanceSum / turnOne.length >= BATON_BOOST_KO_RISK) return false
  }
  return true
}

/** Runs one predicted turn-1 action on a clone and validates turn 2. Seeds
 * 0..7 are tried for a damaging predicted move because a miss would skip the
 * forced first hit; a status or switch action only needs seed 0. If none of
 * the 8 reaches damage, the last probe is used. Unsafe when our battler 0
 * fainted or was replaced. */
function secondTurnRunSafe(
  session: BattleSession,
  boost: MoveChoiceInfo,
  batonPass: MoveChoiceInfo,
  liveHp: number,
  run: SecondTurnRun,
): boolean {
  const v = highestProbableDamage(run.distribution)
  const seeds = maxDamage(run.distribution) > 0 ? [0, 1, 2, 3, 4, 5, 6, 7] : [0]
  let probe: BattleSession | null = null
  for (const seed of seeds) {
    const attempt = buildProbeTurn(session, boost, run, v, seed)
    probe = attempt.probe
    if (attempt.sawTargetCall) break
  }
  if (!probe) return false

  const livePartyIndex = session.state.battlers[0]?.partyIndex ?? 0
  const ours = probe.state.battlers[0]
  if (!ours || ours.mon.hp <= 0 || ours.partyIndex !== livePartyIndex) return false
  const hpAfter = ours.mon.hp

  beginTurn(probe)
  const deps = aiDamageDepsFor(probe.data, probe.state, probe.inverseBattle)
  const samples: { action: ChosenAction; distribution: number[] }[] = []
  for (const sample of predictAi(probe, SAMPLE_COUNT, PREDICTION_SEED)) {
    const action = sample.action
    if (!action || action.action !== 'USE_MOVE') continue
    const moveId = action.chosenMove?.id ?? action.moveToBeUsed?.id ?? null
    if (!moveId) continue
    samples.push({ action, distribution: incomingDistribution(probe, moveId, deps) })
  }
  // A turn-2 SWITCH sample is safe; with no USE_MOVE sample the run is safe.
  if (samples.length === 0) return true

  // (a) We act first with Baton Pass and no real-priority damager remains.
  const ourAction = buildMoveAction(probe.state, probe.data, 0, batonPass.moveId, probe.turnDeps.damage)
  const outspeedAll = samples.every((sample) => outspeeds(probe, ourAction, sample.action))
  if (outspeedAll && priorityDamagers(probe).length === 0) return true

  // (b) Two-hit cumulative KO probability below the gate.
  return twoHitKoRiskBelowGate(run.distribution, v, liveHp, hpAfter, samples.map((s) => s.distribution))
}

/** Check 2: run once per DISTINCT move id among the turn-1 USE_MOVE samples;
 * with none (all SWITCH or no action), run once with the first sample's
 * action. Every run must be safe. */
function secondTurnKoRiskSafe(
  session: BattleSession,
  boost: MoveChoiceInfo,
  batonPass: MoveChoiceInfo,
  liveHp: number,
): boolean {
  const deps = aiDamageDepsFor(session.data, session.state, session.inverseBattle)
  const samples = predictAi(session, SAMPLE_COUNT, PREDICTION_SEED)
  const runs: SecondTurnRun[] = []
  const seen = new Set<string>()
  for (const sample of samples) {
    const action = sample.action
    if (!action || action.action !== 'USE_MOVE') continue
    const moveId = action.chosenMove?.id ?? action.moveToBeUsed?.id ?? null
    if (!moveId || seen.has(moveId)) continue
    seen.add(moveId)
    runs.push({
      action,
      switchSlot: sample.switchSlot,
      distribution: incomingDistribution(session, moveId, deps),
    })
  }
  if (runs.length === 0) {
    const first = samples[0]
    runs.push({
      action: first?.action ?? null,
      switchSlot: first?.switchSlot ?? null,
      distribution: [0],
    })
  }
  return runs.every((run) => secondTurnRunSafe(session, boost, batonPass, liveHp, run))
}

/** Own boosts for Baton Pass: while below the target stage and able to pass to
 * a live bench slot, use a legal self-boost move -- but only when the boost can
 * be expected to pass on. This is NOT the setupSweeper's threatened/safe gate:
 * check 1 asks whether any predicted move (or any real-priority move in the
 * opponent's slots) can KO us with at least BATON_BOOST_KO_RISK this turn, and
 * check 2 clones the turn to confirm turn 2 is safe (we outspeed with no
 * damaging priority move against us, or the two-hit cumulative KO chance is
 * below BATON_BOOST_KO_RISK). Once at the target stage the pivot hand-off
 * below carries the stages across with Baton Pass (turn.ts:1905-1930,
 * handleBatonPass moveEffects.ts:10437+). */
function chooseBatonPassSetup(
  session: BattleSession,
  view: PredictionView,
  moves: MoveChoiceInfo[],
  params: RoleParams,
): RoleDecision | null {
  const batonPass = moves.find(
    (info) => info.moveId !== '' && session.data.dataContext.move(info.moveId)?.effect === 'EFFECT_BATON_PASS',
  )
  if (!batonPass) return null
  // Both the boost and the pass need a living bench slot to pass into.
  if (pickBenchSlot(session, view.predictedMoveId) === null) return null
  const targetStage = params.targetStage ?? DEFAULT_TARGET_STAGE
  if (opponentCanUndoBoosts(session) || currentBoostStage(session) >= targetStage) return null
  const boost = moves.find((info) => isUsableBoostMove(session, info))
  if (!boost) return null
  const hp = session.state.battlers[0]?.mon.hp ?? 0
  if (!firstTurnKoRiskSafe(session, hp)) return null
  if (!secondTurnKoRiskSafe(session, boost, batonPass, hp)) return null
  return { choice: boost.choice, tag: 'setup' }
}

/** The can-switch gate for a pivot move across teamLayer, choosePivot and chooseSupport:
 * - A move CANCELLER_PSYCHIC_TERRAIN stops (`pivot.blocked`, a positive-priority
 *   pivot like Parting Shot under Psychic Terrain) never executes, so it never
 *   switches (battle_util.c:3542-3549).
 * - EFFECT_HIT_ESCAPE only queues its switch after dealing HP damage (turn.ts:4798-4803,
 *   `sumHpDealt > 0`), so an immune range fails to switch.
 * - EFFECT_SHED_TAIL fails when STATUS2_SUBSTITUTE is already set (battle_scripts_1.s:5356)
 *   or hp <= max(1, floor(maxHp / 2)) (Cmd_setsubstitute, battle_script_commands.c:10535-10546).
 * - EFFECT_PARTING_SHOT fails with no switch when the target's Attack and Sp. Atk stages
 *   are both MIN_STAT_STAGE (battle_scripts_1.s:1091-1096, :6638-6643; handlePartingShot in
 *   moveEffects.ts:10845-10849). Applied only when targetSlot is null (the active battler 1);
 *   a predicted switch-in (non-null slot) enters with fresh stages.
 * - Other pivot effects switch once a live bench slot exists. */
export function pivotSwitchWorks(
  session: BattleSession,
  pivot: MoveChoiceInfo,
  effect: string | null,
  targetSlot: number | null,
): boolean {
  if (pivot.blocked) return false
  if (effect === 'EFFECT_HIT_ESCAPE') return !!pivot.range && !pivot.range.isImmune
  if (effect === 'EFFECT_SHED_TAIL') {
    const mon = session.state.battlers[0]?.mon
    if (!mon) return false
    return mon.hp > Math.max(1, Math.floor(mon.maxHp / 2)) && (mon.status2 & STATUS2_SUBSTITUTE) === 0
  }
  if (effect === 'EFFECT_PARTING_SHOT') {
    if (targetSlot !== null) return true
    const target = session.state.battlers[1]?.mon
    if (!target) return true
    const atkStage = target.statStages[STAT_ATK] ?? DEFAULT_STAT_STAGE
    const spAtkStage = target.statStages[STAT_SPATK] ?? DEFAULT_STAT_STAGE
    if (atkStage === MIN_STAT_STAGE && spAtkStage === MIN_STAT_STAGE) return false
    return true
  }
  return true
}

/** support: set its effect when it is not up (screens, weather, terrain,
 * Trick Room, or its own boosts to pass with Baton Pass); then hand off with a
 * pivot move if it has one; without one, switch out when threatened and a
 * teammate takes the predicted move better, else play its fallback role
 * (decision 14). */
function chooseSupport(
  session: BattleSession,
  view: PredictionView,
  targetSlot: number | null,
  hp: number,
  params: RoleParams,
  memory: RoleMemory,
): RoleDecision {
  const moves = evaluateMoves(session, targetSlot)

  // supportOverKo false: an attacker KO comes before any support effect. The
  // gene defaults to true, so existing measurements keep the effect first.
  if ((params.supportOverKo ?? true) === false && guaranteedKoMoves(session, moves, hp).length > 0) {
    return chooseAttacker(session, view, targetSlot, hp, memory, params.utility === true)
  }

  // 1. Set the effect.
  const setter = chooseSupportSetter(session, moves, view)
  if (setter) return setter
  const batonSetup = chooseBatonPassSetup(session, view, moves, params)
  if (batonSetup) return batonSetup

  // 2. Hand off with a pivot move once nothing is left to set. A live bench
  // slot is required; a pivot that cannot really switch (HIT_ESCAPE on an
  // immune target, Shed Tail past its HP / substitute gates) is skipped for the
  // next one in pivotMoves order instead of hiding it.
  const bench = pickBenchSlot(session, view.predictedMoveId)
  if (bench !== null) {
    const pivot = pickPivotMove(session, moves, targetSlot)
    if (pivot) return { choice: { ...pivot.choice, switchTo: bench }, tag: 'pivot' }
  }

  // 3. Without a usable pivot move: a hard switch when threatened and a
  // teammate takes the predicted move better than our active mon.
  if (view.threatened && view.predictedMoveId) {
    const bench = pickBenchSlot(session, view.predictedMoveId)
    if (bench !== null) {
      const deps = aiDamageDepsFor(session.data, session.state, session.inverseBattle)
      const incoming = aiDamageRolls(session.state, view.predictedMoveId, 1, 0, deps)
      const ours = incoming && !incoming.isImmune ? highestRoll(incoming) : 0
      const benchRange = rangeOnOurReserve(session, view.predictedMoveId, bench)
      const benchHigh = benchRange && !benchRange.isImmune ? highestRoll(benchRange) : 0
      if (benchHigh < ours) {
        const hardSwitch = legalChoices(session).find(
          (choice) => choice.action.action === 'SWITCH' && choice.switchTo === bench,
        )
        if (hardSwitch) return { choice: hardSwitch, tag: 'switch' }
      }
    }
  }

  // Fallback role, as chooseLeadHazard does (rolePolicy.ts:793-797).
  if ((params.fallbackRole ?? 'attacker') === 'staller') {
    const staller = chooseStaller(session, view, targetSlot, hp, params, memory)
    return { choice: staller.choice, tag: 'staller', subTag: staller.tag }
  }
  return chooseAttacker(session, view, targetSlot, hp, memory, params.utility === true)
}

function decide(
  session: BattleSession,
  role: RoleName,
  params: RoleParams,
  memory: RoleMemory,
  trace: PolicyTraceEntry[] | undefined,
): RoleDecision {
  const view = readPredictions(session, params.safetyPct ?? DEFAULT_SAFETY_PCT)
  const slot = resolveTargetSlot(session, view.switchSlot)
  const hp = targetHp(session, slot)
  switch (role) {
    case 'pivot':
      return choosePivot(session, view, slot, hp, params, memory)
    case 'leadHazard':
      return chooseLeadHazard(session, view, slot, hp, params, memory, trace)
    case 'setupSweeper':
      return chooseSetupSweeper(session, view, slot, hp, params, memory)
    case 'staller':
      return chooseStaller(session, view, slot, hp, params, memory)
    case 'support':
      return chooseSupport(session, view, slot, hp, params, memory)
    case 'attacker':
    default:
      return chooseAttacker(session, view, slot, hp, memory, params.utility === true)
  }
}

/**
 * The role's action for the player's battler 0 this turn. `role` is the role
 * for the mon on the field (`roles[session.state.battlers[0].partyIndex]`);
 * `memory` is caller-owned and persisted across turns; `trace`, when passed,
 * receives one `PolicyTraceEntry` describing the decision.
 */
export function chooseRoleAction(
  session: BattleSession,
  role: RoleName,
  params: RoleParams = {},
  memory: RoleMemory = { turn: 0, lastMove: null },
  trace?: PolicyTraceEntry[],
): PlayerChoice {
  const decision = decide(session, role, params, memory, trace)
  const moveId = moveIdOf(decision.choice)
  // turnCount is the number of COMPLETED turns (turn.ts:5774 increments it at
  // BattleTurnPassed), so the turn being decided is one past it.
  const turn = session.state.turnCount + 1
  memory.turn = turn
  memory.lastMove = moveId
  if (trace) {
    trace.push({
      turn,
      choice: `${role}:${decision.tag}${decision.subTag ? `:${decision.subTag}` : ''}${moveId ? ` ${moveId}` : ''}`,
      tags: decision.subTag ? [role, decision.tag, decision.subTag] : [role, decision.tag],
    })
  }
  return decision.choice
}
