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
import { skipsRechargeTurn } from '../moveEffects'
import { createRandomSource } from '../rng'
import type { BattleState, SimPartyMon } from '../state'
import { TWO_TURN_EFFECTS, skipsChargeTurn } from '../turn'
import { TOTAL_SPEED_FULL, getBattlerTotalSpeedStat } from '../turnOrder'
import { STAT_KEYS, type StatKey } from '../../types'
import { buildPlayerParty, type PlayerMonSpec } from './buildParty'
import { fightSpecFor, type FightSpec } from './fightSpec'
import { levelCapForTrainer } from './fights'
import type { SimDataBundle, TrainerData } from './loadSimData'
import type { PolicyComparisonFight } from './policyComparison'
import { boostStatsOf, stateWithReserve } from './rolePolicy'
import { aiDamageDepsFor, createSession, turnOrderFor, type BattleSession } from './session'
import type { MonCandidates } from './setBuilderV2'
import { EV_TEMPLATES, ITEM_POOL, candidateMoves } from './solver'

export interface MoveFoeMatchup { minPct: number; maxPct: number }
export interface FoeMatchupEntry { outspeeds: boolean; moves: Record<string, MoveFoeMatchup> }
export interface BuildUnitSetsOptions { maxUtility?: number }
export interface BuildUnitSetsResult { sets: PlayerMonSpec[][]; itemsPerFight: string[][][]; unitScores: number[][] }
interface VariantPreset { nature: string; evs: Partial<Record<StatKey, number>> }
interface Variant { ability: string; nature: string; evs: Partial<Record<StatKey, number>> }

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

export const PRESETS: readonly VariantPreset[] = [
  { nature: 'NATURE_ADAMANT', evs: EV_TEMPLATES.atkSpe! },
  { nature: 'NATURE_MODEST', evs: EV_TEMPLATES.spaSpe! },
]

export const CHOICE_ITEMS: ReadonlySet<string> = new Set(['ITEM_CHOICE_BAND', 'ITEM_CHOICE_SPECS', 'ITEM_CHOICE_SCARF'])

// Tie-break order only, not a filter: each of these descriptions names only an ally/partner effect.
export const PARTNER_ONLY_ABILITIES: ReadonlySet<string> = new Set(['ABILITY_FRIEND_GUARD', 'ABILITY_TELEPATHY', 'ABILITY_PLUS', 'ABILITY_MINUS', 'ABILITY_BATTERY', 'ABILITY_POWER_SPOT', 'ABILITY_RECEIVER', 'ABILITY_CURIOUS_MEDICINE', 'ABILITY_COSTAR', 'ABILITY_COMMANDER', 'ABILITY_SYMBIOSIS'])
// Stable reorder: partner-only abilities go after all others, preserving relative order.
export const orderPartnerOnlyAbilitiesLast = (abilities: readonly string[]): string[] => [...abilities.filter((a) => !PARTNER_ONLY_ABILITIES.has(a)), ...abilities.filter((a) => PARTNER_ONLY_ABILITIES.has(a))]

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
    const factor = moveRateFactor(data, state, moveId)
    moves[moveId] = { minPct: (minRoll / foeMaxHp) * 100 * factor, maxPct: (maxRoll / foeMaxHp) * 100 * factor }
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
  moves: readonly (string | null)[], base?: readonly (readonly FoeMatchupEntry[])[],
): { itemIndex: number; item: string; score: number } {
  let bestIdx = 0
  let bestScore = -Infinity
  for (let i = 0; i < ITEM_POOL.length; i++) {
    const score = fightTableScore(base && CHOICE_ITEMS.has(ITEM_POOL[i]!) ? base[i]! : fightByItem[i]!, moves)
    if (score > bestScore) {
      bestScore = score
      bestIdx = i
    }
  }
  return { itemIndex: bestIdx, item: ITEM_POOL[bestIdx]!, score: bestScore }
}

/** Ranks every ITEM_POOL item by table score against one fight; Choice items use baseFightTable. */
export function rankItemsForFight(
  fightByItem: readonly (readonly FoeMatchupEntry[])[],
  moves: readonly (string | null)[], baseFightTable?: readonly (readonly FoeMatchupEntry[])[],
): { item: string; score: number }[] {
  return ITEM_POOL.map((item, i) => ({
    item,
    score: fightTableScore(baseFightTable && CHOICE_ITEMS.has(item) ? baseFightTable[i]! : fightByItem[i]!, moves),
    order: i,
  }))
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .map(({ item, score }) => ({ item, score }))
}

export interface MonCandidatesBuild {
  candidates: MonCandidates
  moveScores: Record<string, number>
}

function sameMonMember(
  a: PolicyComparisonFight['team'][number],
  b: PolicyComparisonFight['team'][number],
): boolean {
  if (
    a.species !== b.species ||
    a.ability !== b.ability ||
    a.nature !== b.nature ||
    a.moves.length !== b.moves.length
  ) {
    return false
  }
  for (let k = 0; k < a.moves.length; k++) {
    if (a.moves[k] !== b.moves[k]) return false
  }
  for (const key of STAT_KEYS) {
    if ((a.evs[key] ?? 0) !== (b.evs[key] ?? 0)) return false
  }
  return true
}

/** Builds the v2 candidate lists for every party slot of `fights[0].team`. All
 * fights share one team except for held items. */
export function buildMonCandidates(
  data: SimDataBundle,
  fights: readonly PolicyComparisonFight[],
  options: { L: number },
): MonCandidatesBuild[] {
  if (fights.length === 0) {
    throw new Error('buildMonCandidates: fights must not be empty')
  }
  const first = fights[0]!
  for (let f = 1; f < fights.length; f++) {
    const fight = fights[f]!
    if (fight.team.length !== first.team.length) {
      throw new Error(`buildMonCandidates: fight ${f} has a different team size`)
    }
    for (let i = 0; i < first.team.length; i++) {
      if (!sameMonMember(first.team[i]!, fight.team[i]!)) {
        throw new Error(`buildMonCandidates: fight ${f} slot ${i} differs from fight 0`)
      }
    }
  }

  const ctxs = fights.map((f) => resolveFightContext(data, f.trainer))
  const minLevelCap = Math.min(...ctxs.map((c) => c.levelCap))
  const out: MonCandidatesBuild[] = []

  for (let i = 0; i < first.team.length; i++) {
    const mon = first.team[i]!
    const species = data.speciesById.get(mon.species)
    if (!species) {
      throw new Error(`buildMonCandidates: unknown species ${mon.species}`)
    }
    const rawAbilities = (species.abilities ?? []) as (string | null)[]
    const abilities = [...new Set(
      rawAbilities.filter((a): a is string => Boolean(a) && a !== 'ABILITY_NONE'),
    )]

    const pool = candidateMoves(data, mon.species, minLevelCap, 999, { wide: true })
    const damagingPool = pool.filter((m) => isDamagingMove(data, m))
    const nonDamaging = pool.filter((m) => !isDamagingMove(data, m))

    const firstAbility = orderPartnerOnlyAbilitiesLast(abilities)[0]
    const ability = mon.ability ?? firstAbility
    if (!ability) {
      throw new Error(`buildMonCandidates: species ${mon.species} has no ability`)
    }
    const variant: Variant = { ability, nature: mon.nature, evs: mon.evs }

    const carried = mon.moves.filter((m): m is string => m !== null)
    const damagingPoolSet = new Set(damagingPool)
    const tableMoves = [
      ...damagingPool,
      ...carried.filter((m) => isDamagingMove(data, m) && !damagingPoolSet.has(m)),
    ]
    const { table } = buildVariantTable(data, ctxs, mon.species, variant, tableMoves, EMPTY_MODIFIER)

    const itemIdx: number[] = []
    for (let f = 0; f < fights.length; f++) {
      const it = fights[f]!.team[i]!.item
      let idx = it === null ? -1 : ITEM_POOL.indexOf(it)
      if (idx === -1) {
        const best = rankItemsForFight(table[f]!, mon.moves)[0]!
        idx = ITEM_POOL.indexOf(best.item)
      }
      itemIdx.push(idx)
    }

    const totalScore = (moves: readonly (string | null)[]): number => {
      let total = 0
      for (let f = 0; f < fights.length; f++) {
        total += fightTableScore(table[f]![itemIdx[f]!]!, moves)
      }
      return total
    }

    const carriedSet = new Set(carried)
    const baseScore = totalScore(carried)
    const moveScores: Record<string, number> = {}
    for (const m of damagingPool) {
      if (carriedSet.has(m)) continue
      moveScores[m] = totalScore([...carried, m]) - baseScore
    }

    const damagingOutside = damagingPool.filter((m) => !carriedSet.has(m))
    const damagingOrder = new Map(damagingOutside.map((m, idx) => [m, idx]))
    const damagingKept = damagingOutside
      .slice()
      .sort((a, b) => moveScores[b]! - moveScores[a]! || damagingOrder.get(a)! - damagingOrder.get(b)!)
      .slice(0, options.L)
    const nonDamagingKept = nonDamaging.filter((m) => !carriedSet.has(m))
    const shortlist = [...damagingKept, ...nonDamagingKept]

    const tieScore: number[] = []
    for (let k = 0; k < 4; k++) {
      const move = mon.moves[k]
      if (move && isDamagingMove(data, move)) {
        const without = carried.slice()
        const pos = without.indexOf(move)
        if (pos >= 0) without.splice(pos, 1)
        tieScore[k] = baseScore - totalScore(without)
      } else {
        tieScore[k] = 0
      }
    }

    const items = table.map((fightTable) =>
      rankItemsForFight(fightTable, mon.moves).slice(0, 6).map((r) => r.item),
    )
    const presets = PRESETS.map((p) => ({ nature: p.nature, evs: { ...p.evs } }))

    out.push({
      candidates: {
        shortlist,
        tieScore,
        items,
        abilities,
        presets,
      },
      moveScores,
    })
  }

  return out
}

/** Best item per fight and summed table score of `moves`; exposed for tests. */
export function scoreUnitWithTable(
  table: readonly (readonly (readonly FoeMatchupEntry[])[])[],
  moves: readonly (string | null)[], baseTable?: readonly (readonly (readonly FoeMatchupEntry[])[])[],
): { unitScore: number; items: string[]; itemIndices: number[] } {
  let unitScore = 0
  const items: string[] = []
  const itemIndices: number[] = []
  for (let f = 0; f < table.length; f++) {
    const best = bestItemAndScoreForFight(table[f]!, moves, baseTable?.[f])
    unitScore += best.score
    items.push(best.item)
    itemIndices.push(best.itemIndex)
  }
  return { unitScore, items, itemIndices }
}

/** One scored utility-swap candidate: the set after swapping `replacedMove` for the
 * utility move, scored against the table its boost/weather modifier produces. */
export interface UtilitySwapCandidate {
  moves: string[]
  table: FoeMatchupEntry[][][]
  unitScore: number
  items: string[]
  itemIndices: number[]
  replacedMove: string
}

/**
 * Picks the best utility swap among `candidates`, in caller order. A higher
 * `unitScore` wins. On an equal score the candidate whose replaced move loses less
 * on the unboosted `baseTable` wins, so the move with the larger unboosted drop-one
 * loss stays in the set. A candidate must still strictly beat `activeUnitScore` to
 * count as a swap at all; ties with the active set fall back to the active set.
 * Exposed so a test can exercise the tie-break on a hand-built table.
 */
export function chooseUtilitySwap(
  baseTable: readonly (readonly (readonly FoeMatchupEntry[])[])[],
  movesBeforeSwap: readonly string[],
  activeUnitScore: number,
  candidates: readonly UtilitySwapCandidate[],
): UtilitySwapCandidate | null {
  const baseSetScore = scoreUnitWithTable(baseTable, movesBeforeSwap).unitScore
  const lossOf = (replacedMove: string): number => {
    const without = movesBeforeSwap.filter((m) => m !== replacedMove)
    return baseSetScore - scoreUnitWithTable(baseTable, without).unitScore
  }

  let best: UtilitySwapCandidate | null = null
  let bestLoss = Infinity
  for (const candidate of candidates) {
    if (!best) {
      // A swap must improve on the active set; an equal score is not a swap.
      if (candidate.unitScore > activeUnitScore) {
        best = candidate
        bestLoss = lossOf(candidate.replacedMove)
      }
      continue
    }
    if (candidate.unitScore > best.unitScore) {
      best = candidate
      bestLoss = lossOf(candidate.replacedMove)
    } else if (candidate.unitScore === best.unitScore) {
      const loss = lossOf(candidate.replacedMove)
      if (loss < bestLoss) {
        best = candidate
        bestLoss = loss
      }
    }
  }
  return best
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

interface BuiltVariantResult {
  variant: Variant
  moves: string[]
  unitScore: number
  items: string[]
  table: FoeMatchupEntry[][][]
}

function hasPositiveDamage(table: readonly (readonly (readonly FoeMatchupEntry[])[])[], moveId: string): boolean {
  return table.some((fight) => fight.some((byItem) => byItem.some((foe) => {
    const e = foe.moves[moveId]
    return Boolean(e && (e.minPct > 0 || e.maxPct > 0))
  })))
}

/**
 * Standalone damage of a move: sum over fights and foes of its capped `maxPct`
 * at item index 0 (ITEM_POOL[0] = Life Orb). `maxPct` already includes
 * `moveRateFactor`, so Focus Punch, Self Destruct, two-turn and off-category
 * moves score low. Used only to break zero-gain ties in the greedy pick.
 */
function standaloneDamage(
  table: readonly (readonly (readonly FoeMatchupEntry[])[])[],
  moveId: string,
): number {
  let total = 0
  for (const fight of table) {
    const byItem = fight[0]
    if (!byItem) continue
    for (const foe of byItem) {
      total += Math.min(foe.moves[moveId]?.maxPct ?? 0, 100)
    }
  }
  return total
}

/**
 * Fills `slots` greedy damaging move picks. Filter: not banned, not already
 * picked, and positive damage somewhere in the table. Primary key is the unit
 * score with `m` appended (higher wins). When two candidates are within 1e-9
 * on that key, the higher `standaloneDamage` wins; if that also ties, pool
 * order keeps the first one.
 */
export function pickGreedyDamagingMoves(
  baseTable: readonly (readonly (readonly FoeMatchupEntry[])[])[],
  damagingPool: readonly string[],
  banned: ReadonlySet<string>,
  slots = 4,
): string[] {
  const moves: string[] = []
  for (let slot = 0; slot < slots; slot++) {
    let bestMove: string | null = null
    let bestScore = -Infinity
    let bestStandalone = -Infinity
    for (const m of damagingPool) {
      if (banned.has(m) || moves.includes(m) || !hasPositiveDamage(baseTable, m)) continue
      const { unitScore } = scoreUnitWithTable(baseTable, [...moves, m])
      if (bestMove === null || unitScore > bestScore + 1e-9) {
        bestMove = m
        bestScore = unitScore
        bestStandalone = standaloneDamage(baseTable, m)
      } else if (Math.abs(unitScore - bestScore) < 1e-9) {
        const sd = standaloneDamage(baseTable, m)
        if (sd > bestStandalone) {
          bestMove = m
          bestScore = unitScore
          bestStandalone = sd
        }
      }
    }
    if (bestMove) moves.push(bestMove)
  }
  return moves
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
    let moves: string[] = pickGreedyDamagingMoves(baseTable, damagingPool, banned, 4)

    let activeTable = baseTable
    let scored = scoreUnitWithTable(activeTable, moves)

    // Step 5.2: Utility swap, up to maxUtility times. Weather (with its speed gate)
    // and self-boost are tried on the same budget.
    for (let uStep = 0; uStep < maxUtility; uStep++) {
      const candidates: UtilitySwapCandidate[] = []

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
          const candidateScored = scoreUnitWithTable(modTable, candidateMovesList, baseTable)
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
          candidates.push({
            moves: candidateMovesList,
            table: modTable,
            unitScore: candidateScored.unitScore,
            items: candidateScored.items,
            itemIndices: candidateScored.itemIndices,
            replacedMove: moves[slot]!,
          })
        }
      }

      const bestSwap = chooseUtilitySwap(baseTable, moves, scored.unitScore, candidates)
      if (bestSwap) {
        moves = bestSwap.moves
        activeTable = bestSwap.table
        scored = {
          unitScore: bestSwap.unitScore,
          items: bestSwap.items,
          itemIndices: bestSwap.itemIndices,
        }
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
    const abilities = orderPartnerOnlyAbilitiesLast([...new Set(
      rawAbilities.filter((a): a is string => Boolean(a) && a !== 'ABILITY_NONE'),
    )])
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
