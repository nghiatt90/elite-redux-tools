/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// sbv2d1: set builder v2 candidates (buildMonCandidates, rankItemsForFight).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { PlayerMonSpec } from './driver/buildParty'
import { levelCapForTrainer } from './driver/fights'
import { loadSimData } from './driver/loadSimData'
import type {
  PolicyComparisonFight,
  PolicyComparisonFixture,
} from './driver/policyComparison'
import {
  PRESETS,
  buildMonCandidates,
  fightTableScore,
  rankItemsForFight,
  scoreFoesForSpec,
  scoreUnitWithTable,
  type FoeMatchupEntry,
  type MonCandidatesBuild,
} from './driver/setBuilder'
import { ITEM_POOL, candidateMoves } from './driver/solver'

const REPO = resolve(import.meta.dirname, '../../../../')
const fixture = JSON.parse(
  readFileSync(resolve(REPO, 'docs/battle-sim/role-policy-test-fights.json'), 'utf8'),
) as PolicyComparisonFixture
const data = loadSimData()
const FIGHT4 = fixture.fights[4]!
const DRAKE = fixture.fights[3]!

function cloneFight(fight: PolicyComparisonFight): PolicyComparisonFight {
  return structuredClone(fight)
}

function isDamagingMove(moveId: string): boolean {
  const move = data.dataContext.move(moveId)
  return Boolean(move?.power && move.power > 1)
}

function capOf(trainerId: string): number {
  const info = levelCapForTrainer(trainerId)
  if (!info || !('cap' in info)) throw new Error(`no level cap for ${trainerId}`)
  return info.cap
}

function poolForSlot0(): { damaging: string[]; nonDamaging: string[] } {
  const mon = FIGHT4.team[0]!
  const minLevelCap = Math.min(capOf(FIGHT4.trainer), capOf(DRAKE.trainer))
  const pool = candidateMoves(data, mon.species, minLevelCap, 999, { wide: true })
  return {
    damaging: pool.filter((m) => isDamagingMove(m)),
    nonDamaging: pool.filter((m) => !isDamagingMove(m)),
  }
}

function hasScore(moveScores: Record<string, number>, move: string): boolean {
  return Object.prototype.hasOwnProperty.call(moveScores, move)
}

let twoFightL3: MonCandidatesBuild[] | null = null
function buildTwoFightL3(): MonCandidatesBuild[] {
  if (!twoFightL3) {
    const t0 = performance.now()
    twoFightL3 = buildMonCandidates(data, [FIGHT4, DRAKE], { L: 3 })
    const elapsed = performance.now() - t0
    console.log(
      `buildMonCandidates (2 fights, ${FIGHT4.team.length} mons): ${elapsed.toFixed(1)} ms ` +
        `(${(elapsed / FIGHT4.team.length).toFixed(1)} ms/mon)`,
    )
  }
  return twoFightL3
}

describe('sbv2d1 set builder v2 candidates', () => {
  it('(a) shortlist rule: no carried moves, top-L damaging first, all outside non-damaging kept', () => {
    const build = buildTwoFightL3()
    const mon = FIGHT4.team[0]!
    const carried = mon.moves.filter((m): m is string => m !== null)
    const { candidates, moveScores } = build[0]!
    const shortlist = candidates.shortlist

    for (const m of carried) expect(shortlist).not.toContain(m)

    const { damaging, nonDamaging } = poolForSlot0()
    const outsideDamaging = damaging.filter((m) => !carried.includes(m))
    const outsideNonDamaging = nonDamaging.filter((m) => !carried.includes(m))
    const expectedCount = Math.min(3, outsideDamaging.length)

    const scoredEntries = shortlist.filter((m) => hasScore(moveScores, m))
    expect(scoredEntries).toHaveLength(expectedCount)
    expect(shortlist.slice(0, expectedCount).every((m) => hasScore(moveScores, m))).toBe(true)
    expect(shortlist.slice(expectedCount).some((m) => hasScore(moveScores, m))).toBe(false)

    const kept = shortlist.slice(0, expectedCount)
    const minKept = Math.min(...kept.map((m) => moveScores[m]!))
    for (const m of outsideDamaging.filter((x) => !kept.includes(x))) {
      expect(moveScores[m]!).toBeLessThanOrEqual(minKept)
    }

    for (const m of outsideNonDamaging) expect(shortlist).toContain(m)
    expect(shortlist.slice(expectedCount)).toEqual(outsideNonDamaging)

    expect(Object.values(moveScores).some((v) => v > 0)).toBe(true)
  })

  it('(b) large L keeps every outside damaging pool move', () => {
    const build = buildMonCandidates(data, [FIGHT4, DRAKE], { L: 1000 })
    const mon = FIGHT4.team[0]!
    const carried = mon.moves.filter((m): m is string => m !== null)
    const { damaging } = poolForSlot0()
    const outsideDamaging = damaging.filter((m) => !carried.includes(m))
    const { candidates, moveScores } = build[0]!
    const shortlist = candidates.shortlist

    for (const m of outsideDamaging) expect(shortlist).toContain(m)
    expect(shortlist.filter((m) => hasScore(moveScores, m))).toHaveLength(outsideDamaging.length)
  })

  it('(c) rankItemsForFight ranks all 20 items, stable ties, descending', () => {
    const entryFor = (minPct: number, maxPct: number): FoeMatchupEntry => ({
      outspeeds: false,
      moves: { MOVE_A: { minPct, maxPct } },
    })
    const table = ITEM_POOL.map((_, i) =>
      i === 3 || i === 17
        ? [entryFor(60, 60)]
        : i === 5
          ? [entryFor(20, 20)]
          : [entryFor(50, 50)],
    )
    const moves = ['MOVE_A']
    const result = rankItemsForFight(table, moves)

    expect(result).toHaveLength(ITEM_POOL.length)
    for (let i = 1; i < result.length; i++) {
      expect(result[i]!.score).toBeLessThanOrEqual(result[i - 1]!.score)
    }
    expect(result[0]!.item).toBe(ITEM_POOL[3])
    expect(result[1]!.item).toBe(ITEM_POOL[17])
    expect(result[0]!.score).toBeCloseTo(result[1]!.score, 10)
    expect(result[0]!.score).toBeCloseTo(10.6, 10)
    expect(result[result.length - 1]!.item).toBe(ITEM_POOL[5])
    expect(result[result.length - 1]!.score).toBeCloseTo(0.2, 10)
    expect(result[0]!.item).toBe(scoreUnitWithTable([table], moves).items[0])
  })

  it('(d) items: 6 distinct ITEM_POOL entries per fight for every slot and fight', () => {
    const build = buildTwoFightL3()
    expect(build).toHaveLength(FIGHT4.team.length)
    for (const { candidates } of build) {
      expect(candidates.items).toHaveLength(2)
      for (const fightItems of candidates.items) {
        expect(fightItems).toHaveLength(6)
        expect(new Set(fightItems).size).toBe(6)
        for (const item of fightItems) expect(ITEM_POOL).toContain(item)
      }
    }
  })

  it('(e) tie scores: length 4, non-negative, non-damaging and empty slots get 0', () => {
    const build = buildTwoFightL3()
    for (const { candidates } of build) {
      expect(candidates.tieScore).toHaveLength(4)
      for (const ts of candidates.tieScore!) expect(ts).toBeGreaterThanOrEqual(0)
    }
    // Slot 0 carries MOVE_RAIN_DANCE in move slot 3, which is non-damaging.
    expect(build[0]!.candidates.tieScore![3]).toBe(0)

    const copy = cloneFight(FIGHT4)
    copy.team[0]!.moves[3] = null
    const single = buildMonCandidates(data, [copy], { L: 3 })
    const tieScore = single[0]!.candidates.tieScore!
    expect(tieScore).toHaveLength(4)
    for (const ts of tieScore) expect(ts).toBeGreaterThanOrEqual(0)
    expect(tieScore[3]).toBe(0)
  })

  it('(f) abilities and presets match the species and are copies', () => {
    const build = buildTwoFightL3()
    for (let i = 0; i < FIGHT4.team.length; i++) {
      const mon = FIGHT4.team[i]!
      const species = data.speciesById.get(mon.species)!
      const rawAbilities = (species.abilities ?? []) as (string | null)[]
      const expected = [...new Set(
        rawAbilities.filter((a): a is string => Boolean(a) && a !== 'ABILITY_NONE'),
      )]
      expect(build[i]!.candidates.abilities).toEqual(expected)
      expect(build[i]!.candidates.presets).toEqual(PRESETS)
    }

    const before = structuredClone(PRESETS)
    const presets = build[0]!.candidates.presets
    const originalNature = presets[0]!.nature
    const originalAtk = presets[0]!.evs.atk
    presets[0]!.nature = 'NATURE_QUIET'
    presets[0]!.evs.atk = 999
    expect(PRESETS).toEqual(before)
    presets[0]!.nature = originalNature
    presets[0]!.evs.atk = originalAtk
  })

  it('(g) mismatched moves or ability throw; item-only difference does not', () => {
    const movesA = cloneFight(FIGHT4)
    const movesB = cloneFight(FIGHT4)
    movesB.team[0]!.moves[0] = 'MOVE_SPLASH'
    expect(() => buildMonCandidates(data, [movesA, movesB], { L: 3 })).toThrow()

    const abilityA = cloneFight(FIGHT4)
    const abilityB = cloneFight(FIGHT4)
    abilityB.team[0]!.ability = 'ABILITY_SNIPER'
    expect(() => buildMonCandidates(data, [abilityA, abilityB], { L: 3 })).toThrow()

    expect(() => buildTwoFightL3()).not.toThrow()
    expect(buildTwoFightL3()).toHaveLength(FIGHT4.team.length)
  })

  it('(h) item outside the pool still returns 6 items and finite moveScores', () => {
    const copy = cloneFight(FIGHT4)
    copy.team[0]!.item = null
    const build = buildMonCandidates(data, [copy], { L: 3 })
    const { candidates, moveScores } = build[0]!

    expect(candidates.items).toHaveLength(1)
    const items = candidates.items[0]!
    expect(items).toHaveLength(6)
    expect(new Set(items).size).toBe(6)
    for (const item of items) expect(ITEM_POOL).toContain(item)

    expect(Object.keys(moveScores).length).toBeGreaterThan(0)
    for (const value of Object.values(moveScores)) expect(Number.isFinite(value)).toBe(true)
  })

  it('(i) move scores and tie scores match an independent merged table', () => {
    const build = buildTwoFightL3()
    const { candidates, moveScores } = build[0]!
    const mon = FIGHT4.team[0]!
    const carried = mon.moves.filter((m): m is string => m !== null)
    const carriedSet = new Set(carried)
    const chosenOutside = candidates.shortlist.filter(
      (m) => !carriedSet.has(m) && hasScore(moveScores, m),
    )
    expect(chosenOutside.length).toBeGreaterThanOrEqual(2)

    const fights = [FIGHT4, DRAKE]
    const damagingMoves = [...carried, ...chosenOutside].filter((m) => isDamagingMove(m))

    const mergedTables = fights.map((fight) => {
      const member = fight.team[0]!
      const spec: PlayerMonSpec = {
        species: member.species,
        ability: member.ability,
        nature: member.nature,
        evs: member.evs,
        item: member.item,
        moves: member.moves,
      }
      let merged: FoeMatchupEntry[] | null = null
      for (const x of damagingMoves) {
        const entries = scoreFoesForSpec(
          data,
          fight.trainer,
          { ...spec, moves: [x, null, null, null] },
          { skipBattleStartPass: true },
        )
        if (!merged) {
          merged = entries.map((e) => ({ outspeeds: e.outspeeds, moves: { ...e.moves } }))
        } else {
          expect(entries).toHaveLength(merged.length)
          for (let j = 0; j < merged.length; j++) {
            const target = merged[j]!
            const source = entries[j]!
            target.outspeeds = target.outspeeds || source.outspeeds
            Object.assign(target.moves, source.moves)
          }
        }
      }
      return merged!
    })

    const S = (moves: readonly (string | null)[]): number => {
      let total = 0
      for (const table of mergedTables) total += fightTableScore(table, moves)
      return total
    }

    const baseS = S(carried)
    const deltas = chosenOutside
      .map((m) => ({ m, delta: S([...carried, m]) - baseS }))
      .sort((a, b) => b.delta - a.delta)
    expect(deltas[0]!.delta).toBeGreaterThan(0)
    expect(moveScores[deltas[0]!.m]!).toBeCloseTo(deltas[0]!.delta, 10)
    expect(moveScores[deltas[1]!.m]!).toBeCloseTo(deltas[1]!.delta, 10)

    const carriedDamagingSlots: { k: number; move: string }[] = []
    for (let k = 0; k < 4; k++) {
      const move = mon.moves[k]
      if (move && isDamagingMove(move)) carriedDamagingSlots.push({ k, move })
    }
    const losses = carriedDamagingSlots
      .map(({ k, move }) => {
        const without = carried.slice()
        const pos = without.indexOf(move)
        if (pos >= 0) without.splice(pos, 1)
        return { k, loss: baseS - S(without) }
      })
      .sort((a, b) => b.loss - a.loss)
    expect(losses[0]!.loss).toBeGreaterThan(0)
    expect(candidates.tieScore![losses[0]!.k]!).toBeCloseTo(losses[0]!.loss, 10)

    // Chosen item for fight 0 is a maximum of the independently rebuilt table.
    const fight0 = fights[0]!
    const member0 = fight0.team[0]!
    const spec0: PlayerMonSpec = {
      species: member0.species,
      ability: member0.ability,
      nature: member0.nature,
      evs: member0.evs,
      item: member0.item,
      moves: member0.moves,
    }
    const scores = ITEM_POOL.map((item) =>
      fightTableScore(
        scoreFoesForSpec(
          data,
          fight0.trainer,
          { ...spec0, item },
          { skipBattleStartPass: true },
        ),
        member0.moves,
      ),
    )
    const chosenItem = candidates.items[0]![0]!
    const chosenIdx = ITEM_POOL.indexOf(chosenItem)
    expect(chosenIdx).toBeGreaterThanOrEqual(0)
    for (let i = 0; i < ITEM_POOL.length; i++) {
      expect(scores[chosenIdx]!).toBeGreaterThanOrEqual(scores[i]!)
    }
  })
})

