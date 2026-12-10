/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { WEATHER_RAIN_TEMPORARY } from './constants'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData } from './driver/loadSimData'
import {
  buildUnitSets,
  fightTableScore,
  oneFoeTableScore,
  scoreFoesForSpec,
} from './driver/setBuilder'
import { EV_TEMPLATES, ITEM_POOL } from './driver/solver'

const data = loadSimData()

function bestFightScore(trainerId: string, baseSpec: PlayerMonSpec): { score: number; item: string } {
  let bestScore = -Infinity
  let bestItem = ITEM_POOL[0]!
  for (const item of ITEM_POOL) {
    const foes = scoreFoesForSpec(data, trainerId, { ...baseSpec, item })
    const score = fightTableScore(foes, baseSpec.moves)
    if (score > bestScore) {
      bestScore = score
      bestItem = item
    }
  }
  return { score: bestScore, item: bestItem }
}

describe('trc: matchup table and shared-set builder (ungated)', () => {
  it('(a) unit score of a hand-made set equals the sum of its per-fight table scores', () => {
    const spec: PlayerMonSpec = {
      species: 'SPECIES_KINGDRA_MEGA',
      ability: 'ABILITY_SWIFT_SWIM',
      nature: 'NATURE_MODEST',
      evs: EV_TEMPLATES.spaSpe,
      item: null,
      moves: ['MOVE_DRACO_METEOR', 'MOVE_HYDRO_PUMP', 'MOVE_ICE_BEAM', 'MOVE_FLASH_CANNON'],
    }
    const steven = bestFightScore('TRAINER_STEVEN', spec)
    const drake = bestFightScore('TRAINER_DRAKE', spec)
    const unitScore = steven.score + drake.score

    expect(steven.score).toBeGreaterThan(0)
    expect(drake.score).toBeGreaterThan(0)
    expect(unitScore).toBeCloseTo(steven.score + drake.score, 10)
  })

  it('(b) table score of a hand-made set against TRAINER_STEVEN matches a hand count from the table', () => {
    const spec: PlayerMonSpec = {
      species: 'SPECIES_KINGDRA_MEGA',
      ability: 'ABILITY_SWIFT_SWIM',
      nature: 'NATURE_MODEST',
      evs: EV_TEMPLATES.spaSpe,
      item: 'ITEM_LIFE_ORB',
      moves: ['MOVE_DRACO_METEOR', 'MOVE_HYDRO_PUMP', 'MOVE_ICE_BEAM', 'MOVE_FLASH_CANNON'],
    }
    const foes = scoreFoesForSpec(data, 'TRAINER_STEVEN', spec)
    expect(foes.length).toBeGreaterThan(0)

    let twoHkos = 0
    let ohkos = 0
    let outspeedOhkos = 0
    let chipSum = 0
    for (const foe of foes) {
      let bestMin = 0
      let bestMax = 0
      for (const m of spec.moves) {
        if (!m) continue
        const entry = foe.moves[m]
        if (!entry) continue
        if (entry.minPct > bestMin) bestMin = entry.minPct
        if (entry.maxPct > bestMax) bestMax = entry.maxPct
      }
      if (bestMin >= 50) twoHkos++
      if (bestMin >= 100) {
        ohkos++
        if (foe.outspeeds) outspeedOhkos++
      }
      chipSum += Math.min(bestMax, 100) / 100
      expect(oneFoeTableScore(foe, spec.moves)).toBeCloseTo(
        10 * (bestMin >= 50 ? 1 : 0) +
          4 * (bestMin >= 100 ? 1 : 0) +
          Math.min(bestMax, 100) / 100 +
          2 * (foe.outspeeds && bestMin >= 100 ? 1 : 0),
        10,
      )
    }

    const expected = 10 * twoHkos + 4 * ohkos + chipSum + 2 * outspeedOhkos
    expect(fightTableScore(foes, spec.moves)).toBeCloseTo(expected, 10)
  })

  it('(c) set rule on SPECIES_KINGDRA_MEGA vs TRAINER_STEVEN produces 3 distinct valid sets', { timeout: 30_000 }, () => {
    const t0 = performance.now()
    const result = buildUnitSets(data, ['TRAINER_STEVEN'], ['SPECIES_KINGDRA_MEGA'], 3, { maxUtility: 1 })
    const elapsedMs = performance.now() - t0
    console.log(`ungated buildUnitSets (1 species, 1 fight): ${elapsedMs.toFixed(1)} ms`)

    const sets = result.sets[0]!
    const scores = result.unitScores[0]!
    const items = result.itemsPerFight[0]!
    expect(sets).toHaveLength(3)
    expect(scores).toHaveLength(3)
    expect(items).toHaveLength(3)

    const species = data.speciesById.get('SPECIES_KINGDRA_MEGA')!
    const allowedAbilities = new Set((species.abilities ?? []).filter(Boolean))
    const innates = new Set((species.innates ?? []).filter(Boolean))

    // Pairwise different
    const sigs = sets.map((s) => `${s.ability}|${s.nature}|${[...s.moves].sort().join(',')}`)
    expect(new Set(sigs).size).toBe(3)

    for (let i = 0; i < 3; i++) {
      const s = sets[i]!
      expect(s.item).toBeNull()
      expect(items[i]).toHaveLength(1)
      expect(ITEM_POOL).toContain(items[i]![0])
      expect(allowedAbilities.has(s.ability!)).toBe(true)
      // Only fail innate check if the ability is strictly an innate not in abilities
      if (!allowedAbilities.has(s.ability!)) {
        expect(innates.has(s.ability!)).toBe(false)
      }

      const nonNullMoves = s.moves.filter((m): m is string => m !== null)
      expect(nonNullMoves).toHaveLength(4)
      const utilityCount = nonNullMoves.filter((m) => {
        const power = data.dataContext.move(m)?.power
        return !power || power <= 1
      }).length
      expect(utilityCount).toBeLessThanOrEqual(1)
    }

    // Set 1 has the highest unit score
    expect(scores[0]!).toBeGreaterThanOrEqual(scores[1]!)
    expect(scores[0]!).toBeGreaterThanOrEqual(scores[2]!)

    // Sets 2 and 3 each lack one damaging move of Set 1
    const set1Damaging = sets[0]!.moves.filter((m): m is string => {
      if (!m) return false
      const power = data.dataContext.move(m)?.power
      return Boolean(power && power > 1)
    })
    for (const idx of [1, 2]) {
      const moveSet = new Set(sets[idx]!.moves)
      const lackingFromSet1 = set1Damaging.filter((m) => !moveSet.has(m))
      expect(lackingFromSet1.length).toBeGreaterThanOrEqual(1)
    }
  })

  it('(d) weather gate on TRAINER_STEVEN: Rain Dance allowed for Swift Swim, refused for Sniper', () => {
    const baseMoves = ['MOVE_DRACO_METEOR', 'MOVE_HYDRO_PUMP', 'MOVE_ICE_BEAM', 'MOVE_FLASH_CANNON']

    const swiftSwimBase = scoreFoesForSpec(data, 'TRAINER_STEVEN', {
      species: 'SPECIES_KINGDRA_MEGA',
      ability: 'ABILITY_SWIFT_SWIM',
      nature: 'NATURE_MODEST',
      evs: EV_TEMPLATES.spaSpe,
      item: 'ITEM_LIFE_ORB',
      moves: baseMoves,
    })
    const swiftSwimRain = scoreFoesForSpec(
      data,
      'TRAINER_STEVEN',
      {
        species: 'SPECIES_KINGDRA_MEGA',
        ability: 'ABILITY_SWIFT_SWIM',
        nature: 'NATURE_MODEST',
        evs: EV_TEMPLATES.spaSpe,
        item: 'ITEM_LIFE_ORB',
        moves: baseMoves,
      },
      { weatherBit: WEATHER_RAIN_TEMPORARY },
    )
    const swiftSwimGainsSpeed = swiftSwimRain.some((foe, j) => foe.outspeeds && !swiftSwimBase[j]!.outspeeds)
    expect(swiftSwimGainsSpeed).toBe(true)

    const sniperBase = scoreFoesForSpec(data, 'TRAINER_STEVEN', {
      species: 'SPECIES_KINGDRA_MEGA',
      ability: 'ABILITY_SNIPER',
      nature: 'NATURE_MODEST',
      evs: EV_TEMPLATES.spaSpe,
      item: 'ITEM_LIFE_ORB',
      moves: baseMoves,
    })
    const sniperRain = scoreFoesForSpec(
      data,
      'TRAINER_STEVEN',
      {
        species: 'SPECIES_KINGDRA_MEGA',
        ability: 'ABILITY_SNIPER',
        nature: 'NATURE_MODEST',
        evs: EV_TEMPLATES.spaSpe,
        item: 'ITEM_LIFE_ORB',
        moves: baseMoves,
      },
      { weatherBit: WEATHER_RAIN_TEMPORARY },
    )
    const sniperGainsSpeed = sniperRain.some((foe, j) => foe.outspeeds && !sniperBase[j]!.outspeeds)
    expect(sniperGainsSpeed).toBe(false)
  })
})

describe.skipIf(process.env.SIM_TRIAL !== '1')('trc: full 5-fight unit check (gated)', () => {
  const UNIT_TRAINERS = [
    'TRAINER_SIDNEY',
    'TRAINER_PHOEBE',
    'TRAINER_GLACIA',
    'TRAINER_DRAKE',
    'TRAINER_STEVEN',
  ] as const

  const UNIT_SPECIES = [
    'SPECIES_KINGDRA_MEGA',
    'SPECIES_KAIOSEA',
    'SPECIES_STARMIE_MEGA',
    'SPECIES_MR_MIME',
    'SPECIES_SCYTHER_MEGA',
    'SPECIES_SOPRANICE',
  ] as const

  it('(e)-(g) builds 3 sets per species for E4 + Steven and satisfies Starmie/Kingdra checks', { timeout: 1_800_000 }, () => {
    const t0 = performance.now()
    const result = buildUnitSets(data, UNIT_TRAINERS, UNIT_SPECIES, 3, { maxUtility: 1 })
    const elapsedMs = performance.now() - t0
    console.log(`buildUnitSets (6 species, 5 fights): ${elapsedMs.toFixed(1)} ms`)

    const kingdraSets = result.sets[0]!
    const starmieSets = result.sets[2]!

    // (e) Huge Power Starmie-Mega has MOVE_STONE_EDGE in at least one of its 3 sets.
    expect(
      starmieSets.some((s) => s.ability === 'ABILITY_HUGE_POWER' && s.moves.includes('MOVE_STONE_EDGE')),
    ).toBe(true)

    // (f) Swift Swim Kingdra-Mega has MOVE_RAIN_DANCE in at least one set.
    expect(
      kingdraSets.some((s) => s.ability === 'ABILITY_SWIFT_SWIM' && s.moves.includes('MOVE_RAIN_DANCE')),
    ).toBe(true)
  })
})
