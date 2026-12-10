// Matchup-table and shared-set builder for a multi-fight unit (e.g. Elite Four + Champion).
// Pure and headless: builds K candidate sets per species (shared across all fights) plus
// the best held item per fight from damage and speed tables.

import { aiDamageRolls } from '../ai/aiCalcDamage'
import {
  DEFAULT_STAT_STAGE,
  MAX_STAT_STAGE,
  WEATHER_HAIL_TEMPORARY,
  WEATHER_RAIN_TEMPORARY,
  WEATHER_SANDSTORM_TEMPORARY,
  WEATHER_SUN_TEMPORARY,
} from '../constants'
import { changeBattlerForm, getMegaEvolutionSpecies } from '../formChange'
import { createRandomSource } from '../rng'
import type { BattleState, SimPartyMon } from '../state'
import { TOTAL_SPEED_FULL, getBattlerTotalSpeedStat } from '../turnOrder'
import type { StatKey } from '../../types'
import { buildPlayerParty, type PlayerMonSpec } from './buildParty'
import { fightSpecFor, type FightSpec } from './fightSpec'
import { levelCapForTrainer } from './fights'
import type { SimDataBundle, TrainerData } from './loadSimData'
import { RECOVERY_EFFECTS, boostStatsOf, stateWithReserve } from './rolePolicy'
import { aiDamageDepsFor, createSession, turnOrderFor, type BattleSession } from './session'
import { EV_TEMPLATES, ITEM_POOL, candidateMoves } from './solver'

export interface MoveFoeMatchup {
  minPct: number
  maxPct: number
}

export interface FoeMatchupEntry {
  outspeeds: boolean
  moves: Record<string, MoveFoeMatchup>
}

export interface BuildUnitSetsOptions {
  maxUtility?: number
}

export interface BuildUnitSetsResult {
  sets: PlayerMonSpec[][]
  itemsPerFight: string[][][]
  unitScores: number[][]
}

interface VariantPreset {
  nature: string
  evs: Partial<Record<StatKey, number>>
}

interface Variant {
  ability: string
  nature: string
  evs: Partial<Record<StatKey, number>>
}

interface FightContext {
  trainerId: string
  levelCap: number
  fightSpec: FightSpec
  trainer: TrainerData
}

interface TableModifier {
  weatherBit: number | null
  statBoosts: ReadonlyMap<number, number>
}

const PRESETS: readonly VariantPreset[] = [
  { nature: 'NATURE_ADAMANT', evs: EV_TEMPLATES.atkSpe! },
  { nature: 'NATURE_MODEST', evs: EV_TEMPLATES.spaSpe! },
]

const WEATHER_MOVE_BITS: Readonly<Record<string, number>> = {
  MOVE_RAIN_DANCE: WEATHER_RAIN_TEMPORARY,
  MOVE_SUNNY_DAY: WEATHER_SUN_TEMPORARY,
  MOVE_SANDSTORM: WEATHER_SANDSTORM_TEMPORARY,
  MOVE_HAIL: WEATHER_HAIL_TEMPORARY,
}

const EMPTY_MODIFIER: TableModifier = {
  weatherBit: null,
  statBoosts: new Map(),
}

/**
 * One-foe table score:
 * `10 * (2HKO'd) + 4 * (OHKO'd) + min(bestMaxPct, 100) / 100 + 2 * (outspeed-and-OHKO'd)`.
 */
export function oneFoeTableScore(
  foe: FoeMatchupEntry,
  moveIds: readonly (string | null)[],
): number {
  let bestMinPct = 0
  let bestMaxPct = 0
  for (const moveId of moveIds) {
    if (!moveId) continue
    const matchup = foe.moves[moveId]
    if (!matchup) continue
    if (matchup.minPct > bestMinPct) bestMinPct = matchup.minPct
    if (matchup.maxPct > bestMaxPct) bestMaxPct = matchup.maxPct
  }
  const twoHko = bestMinPct >= 50 ? 1 : 0
  const ohko = bestMinPct >= 100 ? 1 : 0
  const outspeedOhko = foe.outspeeds && bestMinPct >= 100 ? 1 : 0
  return 10 * twoHko + 4 * ohko + Math.min(bestMaxPct, 100) / 100 + 2 * outspeedOhko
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

interface SpecFightSetup {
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
function setupSpecFight(
  data: SimDataBundle,
  trainerId: string,
  spec: PlayerMonSpec,
  skipBattleStartPass: boolean,
): SpecFightSetup {
  const fight = resolveFightContext(data, trainerId)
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
  return setupSpecFight(data, trainerId, spec, options?.skipBattleStartPass ?? false).session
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
    trainerId,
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

function isDamagingMove(data: SimDataBundle, moveId: string): boolean {
  const move = data.dataContext.move(moveId)
  return Boolean(move?.power && move.power > 1)
}

function resolveFightContext(data: SimDataBundle, trainerId: string): FightContext {
  const capInfo = levelCapForTrainer(trainerId)
  if (!capInfo || !('cap' in capInfo)) {
    throw new Error(`setBuilder: trainer ${trainerId} has no level cap`)
  }
  const fightSpec = fightSpecFor(data, trainerId)
  const trainer = data.trainersById.get(trainerId)
  if (!trainer) {
    throw new Error(`setBuilder: unknown trainer ${trainerId}`)
  }
  return {
    trainerId,
    levelCap: capInfo.cap,
    fightSpec,
    trainer,
  }
}

function applyModifierToState(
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

function scoreFoeWithState(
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
  const foeMaxHp = state.battlers[1]?.mon.maxHp ?? 0
  const moves: Record<string, MoveFoeMatchup> = {}

  for (const moveId of damagingPool) {
    const res = aiDamageRolls(state, moveId, 0, 1, deps)
    if (!res || foeMaxHp <= 0) {
      moves[moveId] = { minPct: 0, maxPct: 0 }
      continue
    }
    const rolls = res.totalRolls ?? res.rolls
    if (rolls.length === 0) {
      moves[moveId] = { minPct: 0, maxPct: 0 }
      continue
    }
    let minRoll = rolls[0]!
    let maxRoll = rolls[0]!
    for (let i = 1; i < rolls.length; i++) {
      const r = rolls[i]!
      if (r < minRoll) minRoll = r
      if (r > maxRoll) maxRoll = r
    }
    moves[moveId] = {
      minPct: (minRoll / foeMaxHp) * 100,
      maxPct: (maxRoll / foeMaxHp) * 100,
    }
  }

  return { outspeeds, moves }
}

function buildFoeWithOptionalMega(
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
  return applyModifierToState(s, modifier)
}

/** True when `weatherBit` gives the variant an outspeed it does not already have in
 * `baselineTable`. Exposed so a test can exercise the real check. */
export function anyWeatherSpeedGain(
  data: SimDataBundle,
  fights: readonly FightContext[],
  speciesId: string,
  variant: Variant,
  weatherBit: number,
  baselineTable: readonly (readonly (readonly FoeMatchupEntry[])[])[],
): boolean {
  for (let f = 0; f < fights.length; f++) {
    const fight = fights[f]!
    const spec: PlayerMonSpec = {
      species: speciesId,
      ability: variant.ability,
      nature: variant.nature,
      evs: variant.evs,
      item: ITEM_POOL[0]!,
      moves: [null, null, null, null],
    }
    const { party, session } = setupSpecFight(data, fight.trainerId, spec, true)
    const foeParty = session.state.sides[1].party
    const mod: TableModifier = { weatherBit, statBoosts: new Map() }
    for (let itemIdx = 0; itemIdx < ITEM_POOL.length; itemIdx++) {
      const party0: SimPartyMon = { ...party[0]!, itemId: ITEM_POOL[itemIdx]! }
      const baseFoes = baselineTable[f]![itemIdx]!
      for (let j = 0; j < foeParty.length; j++) {
        const s = buildFoeWithOptionalMega(data, session.state, party0, foeParty[j]!, j, mod)
        const turnOrder = turnOrderFor(data, s)
        const ourSpeed = getBattlerTotalSpeedStat(s, 0, TOTAL_SPEED_FULL, null, turnOrder, data.statStageRatios)
        const foeSpeed = getBattlerTotalSpeedStat(s, 1, TOTAL_SPEED_FULL, null, turnOrder, data.statStageRatios)
        if (ourSpeed > foeSpeed && !baseFoes[j]!.outspeeds) {
          return true
        }
      }
    }
  }
  return false
}

/**
 * Builds the matchup table for one variant across all fights and all ITEM_POOL items:
 * result[fightIndex][itemIndex][foeIndex].
 */
function buildVariantTable(
  data: SimDataBundle,
  fights: readonly FightContext[],
  speciesId: string,
  variant: Variant,
  damagingPool: readonly string[],
  modifier: TableModifier,
): { table: FoeMatchupEntry[][][]; sampleSession: BattleSession } {
  const table: FoeMatchupEntry[][][] = []
  let sampleSession: BattleSession | null = null

  for (const fight of fights) {
    const spec: PlayerMonSpec = {
      species: speciesId,
      ability: variant.ability,
      nature: variant.nature,
      evs: variant.evs,
      item: ITEM_POOL[0]!,
      moves: [null, null, null, null],
    }
    const { party, session } = setupSpecFight(data, fight.trainerId, spec, true)
    if (!sampleSession) sampleSession = session

    const foeParty = session.state.sides[1].party
    const fightByItem: FoeMatchupEntry[][] = []
    for (const item of ITEM_POOL) {
      const party0: SimPartyMon = { ...party[0]!, itemId: item }
      const entries: FoeMatchupEntry[] = []
      for (let j = 0; j < foeParty.length; j++) {
        const foe = foeParty[j]!
        const s = buildFoeWithOptionalMega(data, session.state, party0, foe, j, modifier)
        entries.push(scoreFoeWithState(data, s, fight.fightSpec.inverseBattle, damagingPool))
      }
      fightByItem.push(entries)
    }
    table.push(fightByItem)
  }

  return { table, sampleSession: sampleSession! }
}

function bestItemAndScoreForFight(
  fightByItem: readonly (readonly FoeMatchupEntry[])[],
  moves: readonly (string | null)[],
): { itemIndex: number; item: string; score: number } {
  let bestIdx = 0
  let bestScore = -Infinity
  for (let i = 0; i < ITEM_POOL.length; i++) {
    const score = fightTableScore(fightByItem[i]!, moves)
    if (score > bestScore) {
      bestScore = score
      bestIdx = i
    }
  }
  return { itemIndex: bestIdx, item: ITEM_POOL[bestIdx]!, score: bestScore }
}

/** Best item per fight and the summed table score of `moves`. Exposed so a test can
 * exercise the real unit-score path. */
export function scoreUnitWithTable(
  table: readonly (readonly (readonly FoeMatchupEntry[])[])[],
  moves: readonly (string | null)[],
): { unitScore: number; items: string[]; itemIndices: number[] } {
  let unitScore = 0
  const items: string[] = []
  const itemIndices: number[] = []
  for (let f = 0; f < table.length; f++) {
    const best = bestItemAndScoreForFight(table[f]!, moves)
    unitScore += best.score
    items.push(best.item)
    itemIndices.push(best.itemIndex)
  }
  return { unitScore, items, itemIndices }
}

function modifierKey(mod: TableModifier): string {
  const boosts = [...mod.statBoosts.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join(',')
  return `${mod.weatherBit ?? 'none'}|${boosts}`
}

function modifierForMoves(
  session: BattleSession,
  moves: readonly (string | null)[],
): TableModifier {
  let weatherBit: number | null = null
  const statBoosts = new Map<number, number>()
  for (const m of moves) {
    if (!m) continue
    if (m in WEATHER_MOVE_BITS) {
      weatherBit = WEATHER_MOVE_BITS[m]!
      continue
    }
    const boosted = boostStatsOf(session, m)
    if (boosted && boosted.length > 0) {
      for (const stat of boosted) {
        statBoosts.set(stat, (statBoosts.get(stat) ?? 0) + 1)
      }
    }
  }
  return { weatherBit, statBoosts }
}

/** True when the weather table gives a foe that the like-for-like baseline does not
 * outspeed a speed gain. Exposed so a test can exercise the real gate. */
export function passesWeatherGate(
  baselineTable: readonly (readonly (readonly FoeMatchupEntry[])[])[],
  weatherTable: readonly (readonly (readonly FoeMatchupEntry[])[])[],
  itemIndices: readonly number[],
): boolean {
  for (let f = 0; f < weatherTable.length; f++) {
    const itemIdx = itemIndices[f]!
    const baseFoes = baselineTable[f]![itemIdx]!
    const weatherFoes = weatherTable[f]![itemIdx]!
    for (let j = 0; j < weatherFoes.length; j++) {
      if (weatherFoes[j]!.outspeeds && !baseFoes[j]!.outspeeds) {
        return true
      }
    }
  }
  return false
}

function passesRecoveryGate(
  data: SimDataBundle,
  table: readonly (readonly (readonly FoeMatchupEntry[])[])[],
  itemIndices: readonly number[],
  moves: readonly (string | null)[],
): boolean {
  let weakFights = 0
  for (let f = 0; f < table.length; f++) {
    const foes = table[f]![itemIndices[f]!]!
    const halfFoes = foes.length / 2
    let anyMoveExceedsHalf = false
    for (const m of moves) {
      if (!m || !isDamagingMove(data, m)) continue
      let twoHkoCount = 0
      for (const foe of foes) {
        if ((foe.moves[m]?.minPct ?? 0) >= 50) twoHkoCount++
      }
      if (twoHkoCount > halfFoes) {
        anyMoveExceedsHalf = true
        break
      }
    }
    if (!anyMoveExceedsHalf) weakFights++
  }
  return weakFights >= 3
}

function smallestDropOneIndex(
  data: SimDataBundle,
  table: readonly (readonly (readonly FoeMatchupEntry[])[])[],
  moves: readonly string[],
  currentScore: number,
): number {
  let bestSlot = 0
  let smallestLoss = Infinity
  for (let slot = 0; slot < moves.length; slot++) {
    const m = moves[slot]!
    if (!isDamagingMove(data, m)) continue
    const without = moves.filter((_, idx) => idx !== slot)
    const { unitScore } = scoreUnitWithTable(table, without)
    const loss = currentScore - unitScore
    if (loss < smallestLoss) {
      smallestLoss = loss
      bestSlot = slot
    }
  }
  return bestSlot
}

interface BuiltVariantResult {
  variant: Variant
  moves: string[]
  unitScore: number
  items: string[]
  table: FoeMatchupEntry[][][]
}

function buildBestVariantForSpecies(
  data: SimDataBundle,
  fights: readonly FightContext[],
  speciesId: string,
  variants: readonly Variant[],
  damagingPool: readonly string[],
  utilityPool: readonly string[],
  banned: ReadonlySet<string>,
  maxUtility: number,
  variantCache: Map<string, {
    baseline: { table: FoeMatchupEntry[][][]; sampleSession: BattleSession }
    modified: Map<string, FoeMatchupEntry[][][]>
  }>,
): BuiltVariantResult {
  let bestResult: BuiltVariantResult | null = null

  for (const variant of variants) {
    const vKey = `${variant.ability}|${variant.nature}`
    let cached = variantCache.get(vKey)
    if (!cached) {
      const baseline = buildVariantTable(data, fights, speciesId, variant, damagingPool, EMPTY_MODIFIER)
      cached = { baseline, modified: new Map([[modifierKey(EMPTY_MODIFIER), baseline.table]]) }
      variantCache.set(vKey, cached)
    }

    const getTableForModifier = (mod: TableModifier): FoeMatchupEntry[][][] => {
      const key = modifierKey(mod)
      let t = cached!.modified.get(key)
      if (!t) {
        t = buildVariantTable(data, fights, speciesId, variant, damagingPool, mod).table
        cached!.modified.set(key, t)
      }
      return t
    }

    const baseTable = cached.baseline.table
    const sampleSession = cached.baseline.sampleSession

    // Step 5.1: Greedy damaging moves (4 slots).
    let moves: string[] = []
    for (let slot = 0; slot < 4; slot++) {
      let bestMove: string | null = null
      let bestScore = -Infinity
      for (const m of damagingPool) {
        if (banned.has(m) || moves.includes(m)) continue
        const { unitScore } = scoreUnitWithTable(baseTable, [...moves, m])
        if (unitScore > bestScore) {
          bestScore = unitScore
          bestMove = m
        }
      }
      if (bestMove) moves.push(bestMove)
    }

    let activeTable = baseTable
    let scored = scoreUnitWithTable(activeTable, moves)

    // Step 5.2: Utility swap, up to maxUtility times. Recovery/Wish takes priority
    // when the recovery gate passes; otherwise weather and self-boost are tried.
    for (let uStep = 0; uStep < maxUtility; uStep++) {
      // Recovery-first: in >= 3 fights no move 2HKOs more than half the foes means
      // this step takes the pool's recovery/Wish move, replacing the move with the
      // smallest drop-one loss. Later steps re-check the gate on the new set.
      if (passesRecoveryGate(data, activeTable, scored.itemIndices, moves)) {
        const recoveryMove = utilityPool.find((u) => {
          if (moves.includes(u)) return false
          const eff = data.dataContext.move(u)?.effect
          return Boolean(eff && (RECOVERY_EFFECTS.has(eff) || eff === 'EFFECT_WISH'))
        })
        if (recoveryMove) {
          const dropIdx = smallestDropOneIndex(data, activeTable, moves, scored.unitScore)
          const nextMoves = moves.slice()
          nextMoves[dropIdx] = recoveryMove
          const nextMod = modifierForMoves(sampleSession, nextMoves)
          const nextTable = getTableForModifier(nextMod)
          moves = nextMoves
          activeTable = nextTable
          scored = scoreUnitWithTable(activeTable, moves)
          continue
        }
      }

      let bestSwapMoves: string[] | null = null
      let bestSwapTable = activeTable
      let bestSwapScored = scored

      for (const u of utilityPool) {
        if (moves.includes(u)) continue
        const moveData = data.dataContext.move(u)
        if (!moveData) continue

        const isWeather = u in WEATHER_MOVE_BITS
        const boostStats = isWeather ? null : boostStatsOf(sampleSession, u)
        const isSelfBoost = Boolean(boostStats && boostStats.length > 0)

        if (!isWeather && !isSelfBoost) continue

        if (isWeather && !anyWeatherSpeedGain(data, fights, speciesId, variant, WEATHER_MOVE_BITS[u]!, baseTable)) {
          continue
        }
        for (let slot = 0; slot < moves.length; slot++) {
          const candidateMovesList = moves.slice()
          candidateMovesList[slot] = u
          const mod = modifierForMoves(sampleSession, candidateMovesList)
          const modTable = getTableForModifier(mod)
          const candidateScored = scoreUnitWithTable(modTable, candidateMovesList)
          if (isWeather) {
            // Compare the weather table against the same set without the weather
            // bit: both carry the boosts already in the set, so an earlier Dragon
            // Dance cannot make Rain Dance look like a speed gain.
            const boostsOnlyTable = getTableForModifier({
              weatherBit: null,
              statBoosts: mod.statBoosts,
            })
            if (!passesWeatherGate(boostsOnlyTable, modTable, candidateScored.itemIndices)) {
              continue
            }
          }
          if (candidateScored.unitScore > bestSwapScored.unitScore) {
            bestSwapMoves = candidateMovesList
            bestSwapTable = modTable
            bestSwapScored = candidateScored
          }
        }
      }

      if (bestSwapMoves) {
        moves = bestSwapMoves
        activeTable = bestSwapTable
        scored = bestSwapScored
      } else {
        break
      }
    }

    if (!bestResult || scored.unitScore > bestResult.unitScore) {
      bestResult = {
        variant,
        moves,
        unitScore: scored.unitScore,
        items: scored.items,
        table: activeTable,
      }
    }
  }

  return bestResult!
}

function setSignature(variant: Variant, moves: readonly string[]): string {
  return `${variant.ability}|${variant.nature}|${[...moves].sort().join(',')}`
}

function toPlayerMonSpec(
  speciesId: string,
  variant: Variant,
  moves: readonly string[],
): PlayerMonSpec {
  return {
    species: speciesId,
    ability: variant.ability,
    nature: variant.nature,
    evs: { ...variant.evs },
    item: null,
    moves: [moves[0] ?? null, moves[1] ?? null, moves[2] ?? null, moves[3] ?? null],
  }
}

/**
 * Builds K candidate sets per species (shared across all fights in `trainerIds`)
 * plus the best held item per fight from `ITEM_POOL`.
 */
export function buildUnitSets(
  data: SimDataBundle,
  trainerIds: readonly string[],
  speciesIds: readonly string[],
  k = 3,
  options?: BuildUnitSetsOptions,
): BuildUnitSetsResult {
  if (trainerIds.length === 0) {
    throw new Error('buildUnitSets: trainerIds must not be empty')
  }
  const maxUtility = options?.maxUtility ?? 1
  const fights = trainerIds.map((id) => resolveFightContext(data, id))
  const minLevelCap = Math.min(...fights.map((f) => f.levelCap))

  const allSets: PlayerMonSpec[][] = []
  const allItems: string[][][] = []
  const allScores: number[][] = []

  for (const speciesId of speciesIds) {
    const species = data.speciesById.get(speciesId)
    if (!species) {
      throw new Error(`buildUnitSets: unknown species ${speciesId}`)
    }

    const rawAbilities = (species.abilities ?? []) as (string | null)[]
    const abilities = [...new Set(
      rawAbilities.filter((a): a is string => Boolean(a) && a !== 'ABILITY_NONE'),
    )]
    const variants: Variant[] = []
    for (const ability of abilities) {
      for (const preset of PRESETS) {
        variants.push({ ability, nature: preset.nature, evs: preset.evs })
      }
    }

    const pool = candidateMoves(data, speciesId, minLevelCap, 999, { wide: true })
    const damagingPool = pool.filter((m) => isDamagingMove(data, m))
    const utilityPool = pool.filter((m) => !isDamagingMove(data, m))

    const variantCache = new Map<string, {
      baseline: { table: FoeMatchupEntry[][][]; sampleSession: BattleSession }
      modified: Map<string, FoeMatchupEntry[][][]>
    }>()

    const speciesSets: PlayerMonSpec[] = []
    const speciesItems: string[][] = []
    const speciesScores: number[] = []
    const seenSignatures = new Set<string>()

    // Step 5.3: Set 1 (no bans).
    const set1 = buildBestVariantForSpecies(
      data,
      fights,
      speciesId,
      variants,
      damagingPool,
      utilityPool,
      new Set(),
      maxUtility,
      variantCache,
    )
    speciesSets.push(toPlayerMonSpec(speciesId, set1.variant, set1.moves))
    speciesItems.push(set1.items)
    speciesScores.push(set1.unitScore)
    seenSignatures.add(setSignature(set1.variant, set1.moves))

    // Step 5.4: Rank set 1's damaging moves by drop-one loss ascending.
    const rankedBans = set1.moves
      .filter((m) => isDamagingMove(data, m))
      .map((m) => {
        const without = set1.moves.filter((x) => x !== m)
        const { unitScore } = scoreUnitWithTable(set1.table, without)
        return { move: m, loss: set1.unitScore - unitScore }
      })
      .sort((a, b) => a.loss - b.loss)

    let banCursor = 0
    while (speciesSets.length < k && banCursor < rankedBans.length) {
      const banMove = rankedBans[banCursor++]!.move
      const candidate = buildBestVariantForSpecies(
        data,
        fights,
        speciesId,
        variants,
        damagingPool,
        utilityPool,
        new Set([banMove]),
        maxUtility,
        variantCache,
      )
      const sig = setSignature(candidate.variant, candidate.moves)
      if (seenSignatures.has(sig)) continue
      seenSignatures.add(sig)
      speciesSets.push(toPlayerMonSpec(speciesId, candidate.variant, candidate.moves))
      speciesItems.push(candidate.items)
      speciesScores.push(candidate.unitScore)
    }

    allSets.push(speciesSets)
    allItems.push(speciesItems)
    allScores.push(speciesScores)
  }

  return {
    sets: allSets,
    itemsPerFight: allItems,
    unitScores: allScores,
  }
}
