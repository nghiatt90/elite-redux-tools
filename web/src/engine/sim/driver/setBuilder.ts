// Matchup-table and shared-set builder for a multi-fight unit (e.g. Elite Four + Champion).
// Pure and headless: builds K candidate sets per species (shared across all fights) plus
// the best held item per fight from damage and speed tables.

import { STATUS1_NONE, WEATHER_HAIL_TEMPORARY, WEATHER_RAIN_TEMPORARY, WEATHER_SANDSTORM_TEMPORARY, WEATHER_SUN_TEMPORARY } from '../constants'
import type { SimPartyMon } from '../state'
import { TOTAL_SPEED_FULL, getBattlerTotalSpeedStat } from '../turnOrder'
import { STAT_KEYS, type StatKey } from '../../types'
import type { PlayerMonSpec } from './buildParty'
import { monWithItemAtEntryHp } from './entryHazardHp'
import { pickGreedyDamagingMoves } from './greedyDamagingMoves'
import type { SimDataBundle } from './loadSimData'
import type { PolicyComparisonFight } from './policyComparison'
import { boostStatsOf } from './rolePolicy'
import { turnOrderFor, type BattleSession } from './session'
import {
  EMPTY_MODIFIER,
  buildFoeWithOptionalMega,
  fightTableScore,
  isDamagingMove,
  resolveFightContext,
  scoreFoeWithState,
  setupSpecFight,
  type FightContext,
  type FoeMatchupEntry,
  type TableModifier,
} from './setFightScoring'
import type { MonCandidates } from './setBuilderV2'
import { PRESETS } from './setPresets'
import { ITEM_POOL, candidateMoves } from './solver'

export { PRESETS, type VariantPreset } from './setPresets'
export { oneFoeTableScore, fightTableScore, specFightSession, scoreFoesForSpec, moveRateFactor } from './setFightScoring'
export type { FoeMatchupEntry, MoveFoeMatchup } from './setFightScoring'
export interface BuildUnitSetsOptions {
  maxUtility?: number
  /** Explicit level cap per trainer id, for rows whose cap the caller derived from
   * the FIGHTS row itself (a deferred row has no cap from `levelCapForTrainer`). */
  levelCaps?: Readonly<Record<string, number>>
  /** Keep only the variant matching this ability and nature (and evs, when given); throws if none matches. */
  onlyVariant?: { ability: string; nature: string; evs?: Partial<Record<StatKey, number>> }
  /** Starting status1 per species slot (absent or STATUS1_NONE = healthy). */
  slotStatus1?: readonly number[]
  /** True per species slot when that slot enters on the fight's entry hazards. */
  slotEntersOnHazards?: readonly boolean[]
}
export interface BuildUnitSetsResult { sets: PlayerMonSpec[][]; itemsPerFight: string[][][]; unitScores: number[][] }
export { pickGreedyDamagingMoves } from './greedyDamagingMoves'
interface Variant { ability: string; nature: string; evs: Partial<Record<StatKey, number>> }

function variantSpec(speciesId: string, variant: Variant): PlayerMonSpec {
  return { species: speciesId, ability: variant.ability, nature: variant.nature, evs: variant.evs, item: ITEM_POOL[0]!, moves: [null, null, null, null] }
}

function evsKey(evs: Partial<Record<StatKey, number>>): string {
  return Object.entries(evs).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}:${v}`).join(',')
}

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
    const spec = variantSpec(speciesId, variant)
    const { party, session } = setupSpecFight(data, fight, spec, true)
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
    const spec = variantSpec(speciesId, variant)
    const { party, session } = setupSpecFight(data, fight, spec, true)
    if (!sampleSession) sampleSession = session

    const foeParty = session.state.sides[1].party
    const fightByItem: FoeMatchupEntry[][] = []
    for (const item of ITEM_POOL) {
      const party0: SimPartyMon = monWithItemAtEntryHp(data, party[0]!, item)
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
    const vKey = `${variant.ability}|${variant.nature}|${evsKey(variant.evs)}`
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
    let moves: string[] = pickGreedyDamagingMoves(baseTable, damagingPool, banned, 4, (id) => data.movesById.get(id)?.type)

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
  return `${variant.ability}|${variant.nature}|${evsKey(variant.evs)}|${[...moves].sort().join(',')}`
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

/** Builds K candidate sets per species (shared across all fights in `trainerIds`) plus the
 * best held item per fight from `ITEM_POOL`. Throws when `onlyVariant` matches no variant. */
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
  const fights = trainerIds.map((id) =>
    resolveFightContext(data, id, options?.levelCaps?.[id]),
  )
  const minLevelCap = Math.min(...fights.map((f) => f.levelCap))

  const allSets: PlayerMonSpec[][] = []
  const allItems: string[][][] = []
  const allScores: number[][] = []

  for (const [slot, speciesId] of speciesIds.entries()) {
    const status1 = options?.slotStatus1?.[slot] ?? STATUS1_NONE
    const enters = options?.slotEntersOnHazards?.[slot] === true
    const slotFights = status1 === STATUS1_NONE && !enters ? fights : fights.map((fight) => ({ ...fight, ...(status1 !== STATUS1_NONE ? { playerStatus1: status1 } : {}), ...(enters ? { playerEntersOnHazards: true } : {}) }))
    const species = data.speciesById.get(speciesId)
    if (!species) {
      throw new Error(`buildUnitSets: unknown species ${speciesId}`)
    }

    const rawAbilities = (species.abilities ?? []) as (string | null)[]
    const abilities = orderPartnerOnlyAbilitiesLast([...new Set(rawAbilities.filter((a): a is string => Boolean(a) && a !== 'ABILITY_NONE'))])
    const only = options?.onlyVariant
    const variants: Variant[] = []
    for (const ability of abilities) {
      for (const preset of PRESETS) {
        variants.push({ ability, nature: preset.nature, evs: preset.evs })
      }
    }
    if (only) variants.splice(0, variants.length, ...variants.filter((v) => v.ability === only.ability && v.nature === only.nature && (!only.evs || evsKey(v.evs) === evsKey(only.evs))))
    if (variants.length === 0) throw new Error(`buildUnitSets: no variant matches ${only?.ability} / ${only?.nature}${only?.evs ? ` / ${evsKey(only.evs)}` : ''}`)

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
      slotFights,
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
        slotFights,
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
