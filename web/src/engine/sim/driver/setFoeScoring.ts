// Foe-side matchup scoring for the set builder, split out of setFightScoring.ts
// to keep that file within its line budget.

import { getTotalAccuracy } from '../accuracy'
import { buildAccuracyInputs } from '../accuracyBridge'
import { aiDamageRolls } from '../ai/aiCalcDamage'
import { DEFAULT_STAT_STAGE, MAX_STAT_STAGE } from '../constants'
import { changeBattlerForm, getMegaEvolutionSpecies } from '../formChange'
import { skipsRechargeTurn } from '../moveEffects'
import type { BattleState, SimPartyMon } from '../state'
import { battlerHasSimAbility } from '../statBuffs'
import { TWO_TURN_EFFECTS, skipsChargeTurn } from '../turn'
import { TOTAL_SPEED_FULL, getBattlerTotalSpeedStat } from '../turnOrder'
import { withFoeLeadBoosts, withSteadyStages } from './foeEventState'
import { entryWeatherTempFlag } from './foeEntryWeather'
import { foeHitsToKo } from './foeHitsToKo'
import type { SimDataBundle } from './loadSimData'
import { stateWithReserve } from './rolePolicy'
import { accuracyBridgeDepsFor } from './setFightAccuracy'
import type { FoeMatchupEntry, MoveFoeMatchup, TableModifier } from './setFightScoring'
import { aiDamageDepsFor, turnOrderFor } from './session'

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
  s = withFoeLeadBoosts(s, baseState, foeIndex)
  s = withSteadyStages(s, baseState.battleEvents)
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
