// Fight-scoring core for the set builder, split out of setBuilder.ts to keep
// that file within its line budget.

import { getTotalAccuracy } from '../accuracy'
import { buildAccuracyInputs, type AccuracyBridgeDeps } from '../accuracyBridge'
import { aiDamageRolls } from '../ai/aiCalcDamage'
import { DEFAULT_STAT_STAGE, MAX_STAT_STAGE } from '../constants'
import { createBridgeDamageResolver } from '../damageResolver'
import { changeBattlerForm, getMegaEvolutionSpecies } from '../formChange'
import { skipsRechargeTurn } from '../moveEffects'
import { createRandomSource } from '../rng'
import type { BattleState, SimPartyMon } from '../state'
import { battlerHasSimAbility } from '../statBuffs'
import { TWO_TURN_EFFECTS, skipsChargeTurn } from '../turn'
import { TOTAL_SPEED_FULL, getBattlerTotalSpeedStat } from '../turnOrder'
import { buildPlayerParty, type PlayerMonSpec } from './buildParty'
import { fightSpecFor, type FightSpec } from './fightSpec'
import { entryWeatherTempFlag } from './foeEntryWeather'
import { foeHitsToKo } from './foeHitsToKo'
import { levelCapForTrainer } from './fights'
import type { SimDataBundle, TrainerData } from './loadSimData'
import { stateWithReserve } from './rolePolicy'
import { aiDamageDepsFor, createSession, groundingFor, turnOrderFor, type BattleSession } from './session'

export interface MoveFoeMatchup { minPct: number; maxPct: number; priority?: number }
export interface FoeMatchupEntry {
  outspeeds: boolean
  moves: Record<string, MoveFoeMatchup>
  /** True when the foe's best minimum roll knocks out our battler 0 in one hit
   * (ignoring Focus Sash / Sturdy at full HP). Optional so hand-built entries
   * without the measurement score exactly as before. */
  foeOhkosUs?: boolean
  /** True when the foe survives one hit from full HP (ITEM_FOCUS_SASH or
   * ABILITY_STURDY). Optional so hand-built entries score as before. */
  foeHangsOn?: boolean
  foeHitsToKoUs?: number
}

export interface FightContext {
  trainerId: string
  levelCap: number
  fightSpec: FightSpec
  trainer: TrainerData
}

export interface TableModifier {
  weatherBit: number | null
  statBoosts: ReadonlyMap<number, number>
}

export const EMPTY_MODIFIER: TableModifier = {
  weatherBit: null,
  statBoosts: new Map(),
}

/**
 * One-foe table score:
 * `10 * (2HKO'd) + 4 * (OHKO'd) + min(bestMaxPct, 100) / 100
 *  + 2 * (outspeed-and-OHKO'd) + 2 * (priority finisher against a faster
 *  Sash/Sturdy foe) - (3 if foeHitsToKoUs is 1, 1 if 2, else 0; undefined = 3 if foeOhkosUs)`.
 */
export function oneFoeTableScore(
  foe: FoeMatchupEntry,
  moveIds: readonly (string | null)[],
): number {
  let bestMinPct = 0
  let bestMaxPct = 0
  let hasPriorityHit = false
  for (const moveId of moveIds) {
    if (!moveId) continue
    const matchup = foe.moves[moveId]
    if (!matchup) continue
    if (matchup.minPct > bestMinPct) bestMinPct = matchup.minPct
    if (matchup.maxPct > bestMaxPct) bestMaxPct = matchup.maxPct
    if ((matchup.priority ?? 0) > 0 && matchup.minPct > 0) hasPriorityHit = true
  }
  const twoHko = bestMinPct >= 50 ? 1 : 0
  const ohko = bestMinPct >= 100 ? 1 : 0
  const outspeedOhko = foe.outspeeds && bestMinPct >= 100 ? 1 : 0
  const priorityFinisher = foe.foeHangsOn === true && !foe.outspeeds && hasPriorityHit ? 1 : 0
  const foeOhkoPenalty = foe.foeHitsToKoUs === undefined ? (foe.foeOhkosUs === true ? 3 : 0) : foe.foeHitsToKoUs === 1 ? 3 : foe.foeHitsToKoUs === 2 ? 1 : 0
  return 10 * twoHko + 4 * ohko + Math.min(bestMaxPct, 100) / 100 + 2 * outspeedOhko
    + 2 * priorityFinisher - foeOhkoPenalty
}

/** Table score of a move set against one fight (sum of one-foe scores). */
export function fightTableScore(
  foes: readonly FoeMatchupEntry[],
  moveIds: readonly (string | null)[],
): number {
  let total = 0
  for (const foe of foes) {
    total += oneFoeTableScore(foe, moveIds)
  }
  return total
}

export interface SpecFightSetup {
  fight: FightContext
  party: SimPartyMon[]
  session: BattleSession
}

/**
 * Builds the session a matchup table scores against. The set builder skips the
 * battle-start pass (`skipBattleStartPass: true`) so the foe lead's entry weather or
 * terrain does not leak into every table entry; only the fight's own
 * `startFieldEffects`/`battleEvents` remain on the field.
 */
export function setupSpecFight(
  data: SimDataBundle,
  fight: FightContext,
  spec: PlayerMonSpec,
  skipBattleStartPass: boolean,
): SpecFightSetup {
  const party = buildPlayerParty([spec], fight.levelCap, data, { levelCap: fight.levelCap })
  const session = createSession({
    data,
    playerParty: party,
    opponentTrainer: fight.trainer,
    tier: 'elite',
    leadIndex: 0,
    rng: createRandomSource(0),
    format: fight.fightSpec.format,
    inverseBattle: fight.fightSpec.inverseBattle,
    battleEvents: fight.fightSpec.battleEvents,
    startFieldEffects: fight.fightSpec.startFieldEffects,
    skipBattleStartPass,
  })
  return { fight, party, session }
}

/** The session a spec's matchup table is scored against; exposed so a test can read
 * the field the table was built on. */
export function specFightSession(
  data: SimDataBundle,
  trainerId: string,
  spec: PlayerMonSpec,
  options?: { skipBattleStartPass?: boolean },
): BattleSession {
  return setupSpecFight(
    data,
    resolveFightContext(data, trainerId),
    spec,
    options?.skipBattleStartPass ?? false,
  ).session
}

/**
 * Builds the `FoeMatchupEntry[]` table for a single `PlayerMonSpec` against one
 * trainer, optionally with a weather bit written into `state.field.weather`
 * (`weatherDuration = 5`).
 */
export function scoreFoesForSpec(
  data: SimDataBundle,
  trainerId: string,
  spec: PlayerMonSpec,
  options?: { weatherBit?: number; skipBattleStartPass?: boolean },
): FoeMatchupEntry[] {
  const { fight, party, session } = setupSpecFight(
    data,
    resolveFightContext(data, trainerId),
    spec,
    options?.skipBattleStartPass ?? false,
  )
  const damagingMoves = spec.moves.filter((m): m is string => Boolean(m && isDamagingMove(data, m)))
  const modifier: TableModifier = options?.weatherBit !== undefined
    ? { weatherBit: options.weatherBit, statBoosts: new Map() }
    : EMPTY_MODIFIER
  const foeParty = session.state.sides[1].party
  const entries: FoeMatchupEntry[] = []
  for (let j = 0; j < foeParty.length; j++) {
    const s = buildFoeWithOptionalMega(data, session.state, party[0]!, foeParty[j]!, j, modifier)
    entries.push(scoreFoeWithState(data, s, fight.fightSpec.inverseBattle, damagingMoves))
  }
  return entries
}

export function isDamagingMove(data: SimDataBundle, moveId: string): boolean {
  const move = data.dataContext.move(moveId)
  return Boolean(move?.power && move.power > 1)
}

/** Damage-percentage multiplier modelling a move's drawback for battler 0 in `state`. */
export function moveRateFactor(data: SimDataBundle, state: BattleState, moveId: string): number {
  const effect = data.dataContext.move(moveId)?.effect
  if (effect === 'EFFECT_FOCUS_PUNCH') return 0.25
  if (effect === 'EFFECT_EXPLOSION') return 0.3
  if (effect === 'EFFECT_SNORE' || effect === 'EFFECT_DREAM_EATER') return 0
  if (effect === 'EFFECT_RECHARGE') return skipsRechargeTurn(state, 0) ? 1 : 0.5
  if (effect && TWO_TURN_EFFECTS.has(effect)) return skipsChargeTurn(state, 0, moveId, data) ? 1 : 0.5
  return 1
}

export function resolveFightContext(
  data: SimDataBundle,
  trainerId: string,
  levelCapOverride?: number,
): FightContext {
  let levelCap = levelCapOverride
  if (levelCap === undefined) {
    const capInfo = levelCapForTrainer(trainerId)
    if (!capInfo || !('cap' in capInfo)) throw new Error(`setBuilder: trainer ${trainerId} has no level cap`)
    levelCap = capInfo.cap
  }
  const fightSpec = fightSpecFor(data, trainerId)
  const trainer = data.trainersById.get(trainerId)
  if (!trainer) {
    throw new Error(`setBuilder: unknown trainer ${trainerId}`)
  }
  return {
    trainerId,
    levelCap,
    fightSpec,
    trainer,
  }
}

export function applyModifierToState(
  state: BattleState,
  modifier: TableModifier,
): BattleState {
  let next = state
  if (modifier.weatherBit !== null) {
    next = {
      ...next,
      field: {
        ...next.field,
        weather: modifier.weatherBit,
        weatherDuration: 5,
      },
    }
  }
  if (modifier.statBoosts.size > 0) {
    const b0 = next.battlers[0]
    if (b0) {
      const statStages = b0.mon.statStages.slice()
      for (const [stat, delta] of modifier.statBoosts) {
        const base = statStages[stat] ?? DEFAULT_STAT_STAGE
        statStages[stat] = Math.min(MAX_STAT_STAGE, base + delta)
      }
      const battlers = next.battlers.slice()
      battlers[0] = { ...b0, mon: { ...b0.mon, statStages } }
      next = { ...next, battlers }
    }
  }
  return next
}

/** Accuracy-bridge dependencies for `state`, built the same way the battle
 * session builds its `turnDeps` (session.ts buildDeps: grounding + dataContext +
 * the bridge damage resolver for type effectiveness). */
export function accuracyBridgeDepsFor(
  data: SimDataBundle,
  state: BattleState,
  inverseBattle: boolean,
): AccuracyBridgeDeps {
  const grounding = groundingFor(data, state)
  const turnOrder = turnOrderFor(data, state)
  return {
    grounding,
    dataContext: data.dataContext,
    damage: createBridgeDamageResolver({
      dataContext: data.dataContext,
      grounding,
      turnOrder,
      statStageRatios: data.statStageRatios,
      inverseBattle,
      moveData: data.moveData,
      typeChart: data.typeChart,
      inverseTypeChart: data.inverseTypeChart,
      moveBehaviors: data.moveBehaviors,
      battleConstants: data.battleConstants,
      random: { random16: () => state.rng.random16() },
    }),
  }
}

export function scoreFoeWithState(
  data: SimDataBundle,
  state: BattleState,
  inverseBattle: boolean,
  damagingPool: readonly string[],
): FoeMatchupEntry {
  const turnOrder = turnOrderFor(data, state)
  const ourSpeed = getBattlerTotalSpeedStat(state, 0, TOTAL_SPEED_FULL, null, turnOrder, data.statStageRatios)
  const foeSpeed = getBattlerTotalSpeedStat(state, 1, TOTAL_SPEED_FULL, null, turnOrder, data.statStageRatios)
  const outspeeds = ourSpeed > foeSpeed

  const deps = aiDamageDepsFor(data, state, inverseBattle)
  const accuracyDeps = accuracyBridgeDepsFor(data, state, inverseBattle)
  const foeMaxHp = state.battlers[1]?.mon.maxHp ?? 0
  const moves: Record<string, MoveFoeMatchup> = {}

  for (const moveId of damagingPool) {
    const priority = data.dataContext.move(moveId)?.priority ?? 0
    const res = aiDamageRolls(state, moveId, 0, 1, deps)
    if (!res || foeMaxHp <= 0) {
      moves[moveId] = { minPct: 0, maxPct: 0, priority }
      continue
    }
    const rolls = res.totalRolls ?? res.rolls
    if (rolls.length === 0) {
      moves[moveId] = { minPct: 0, maxPct: 0, priority }
      continue
    }
    let minRoll = rolls[0]!
    let maxRoll = rolls[0]!
    for (let i = 1; i < rolls.length; i++) {
      const r = rolls[i]!
      if (r < minRoll) minRoll = r
      if (r > maxRoll) maxRoll = r
    }
    const factor = moveRateFactor(data, state, moveId)
    // MODEL CHOICE: expected damage = damage x hit chance, the same rule the role policy uses; the 2HKO/OHKO thresholds therefore count a 70% move as 70% of its damage.
    const rawAccuracy = getTotalAccuracy(buildAccuracyInputs(state, 0, 1, moveId, false, accuracyDeps).inputs).accuracy
    const hit = (rawAccuracy >= 101 ? 100 : Math.min(rawAccuracy, 100)) / 100
    moves[moveId] = {
      minPct: (minRoll / foeMaxHp) * 100 * factor * hit,
      maxPct: (maxRoll / foeMaxHp) * 100 * factor * hit,
      priority,
    }
  }

  const foeBattler = state.battlers[1]
  const ourBattler = state.battlers[0]
  let foeOhkosUs = false
  let foeHitsToKoUs: number | undefined
  const foeHangsOn = foeBattler != null && (foeBattler.mon.itemId === 'ITEM_FOCUS_SASH' ||
    battlerHasSimAbility(state, foeBattler, 'ABILITY_STURDY', false, 0, false, deps.dataContext))
  if (foeBattler && ourBattler) {
    let bestSingleMin = 0
    let bestMultiMin = 0
    for (const moveId of foeBattler.mon.moves) {
      if (!moveId) continue
      const res = aiDamageRolls(state, moveId, 1, 0, deps)
      if (!res) continue
      const isMultiHit = res.totalRolls !== null
      const rolls = res.totalRolls ?? res.rolls
      if (rolls.length === 0) continue
      let minRoll = rolls[0]!
      for (let i = 1; i < rolls.length; i++) {
        if (rolls[i]! < minRoll) minRoll = rolls[i]!
      }
      if (isMultiHit) {
        if (minRoll > bestMultiMin) bestMultiMin = minRoll
      } else if (minRoll > bestSingleMin) bestSingleMin = minRoll
    }
    const ourHp = ourBattler.mon.hp
    const atFullHp = ourHp >= ourBattler.mon.maxHp
    const survivesOneHitFromFull = atFullHp &&
      (ourBattler.mon.itemId === 'ITEM_FOCUS_SASH' ||
        battlerHasSimAbility(state, ourBattler, 'ABILITY_STURDY', false, 1, false, deps.dataContext))
    // Focus Sash / Sturdy survive only one hit: a multi-hit move's summed minimum
    // roll (totalRolls, aiCalcDamage.ts:645-647) breaks the Sash and KOs through it.
    foeOhkosUs = bestMultiMin >= ourHp || (bestSingleMin >= ourHp && !survivesOneHitFromFull)
    foeHitsToKoUs = foeHitsToKo(Math.max(bestSingleMin, bestMultiMin), ourHp, ourBattler.mon.maxHp, { sashOrSturdyAtFull: survivesOneHitFromFull,
      multiHit: bestMultiMin > 0 && bestMultiMin >= bestSingleMin, sitrus: ourBattler.mon.itemId === 'ITEM_SITRUS_BERRY', leftovers: ourBattler.mon.itemId === 'ITEM_LEFTOVERS',
      ripen: battlerHasSimAbility(state, ourBattler, 'ABILITY_RIPEN', false, 1, false, deps.dataContext) })
  }

  return { outspeeds, moves, foeOhkosUs, foeHangsOn, foeHitsToKoUs }
}

export function buildFoeWithOptionalMega(
  data: SimDataBundle,
  baseState: BattleState,
  party0: SimPartyMon,
  foe: SimPartyMon,
  foeIndex: number,
  modifier: TableModifier,
): BattleState {
  let s = stateWithReserve(baseState, 0, party0, 0)
  s = stateWithReserve(s, 1, foe, foeIndex)
  const megaSpecies = foe.speciesId && foe.itemId
    ? getMegaEvolutionSpecies(foe.speciesId, foe.itemId, data.dataContext)
    : null
  if (megaSpecies) {
    const partyCopy = s.sides[1].party.slice()
    partyCopy[foeIndex] = { ...foe }
    const sidesCopy = [s.sides[0], { ...s.sides[1], party: partyCopy }] as typeof s.sides
    s = { ...s, sides: sidesCopy }
    changeBattlerForm(s, 1, megaSpecies, data.dataContext)
  }
  if (modifier.weatherBit === null) {
    const entryWeather = entryWeatherTempFlag(s, 1)
    if (entryWeather !== null) {
      s = {
        ...s,
        field: {
          ...s.field,
          weather: entryWeather,
          weatherDuration: 5,
        },
      }
    }
  }
  return applyModifierToState(s, modifier)
}
