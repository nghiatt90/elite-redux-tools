/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { loadSimData } from './driver/loadSimData'
import {
  CHOICE_ITEMS,
  buildUnitSets,
  scoreUnitWithTable,
  type FoeMatchupEntry,
} from './driver/setBuilder'
import { ITEM_POOL } from './driver/solver'

const data = loadSimData()

describe('pl1216u: Choice items get no benefit from setup or weather moves', () => {
  it('(a) a Choice item that only wins on the modified table is scored on the baseline instead', () => {
    const foe = (minPct: number): FoeMatchupEntry => ({
      outspeeds: false,
      moves: { MOVE_A: { minPct, maxPct: minPct } },
    })
    const specsIdx = ITEM_POOL.indexOf('ITEM_CHOICE_SPECS')
    const orbIdx = ITEM_POOL.indexOf('ITEM_LIFE_ORB')
    expect(specsIdx).toBeGreaterThanOrEqual(0)
    expect(orbIdx).toBeGreaterThanOrEqual(0)
    expect(CHOICE_ITEMS.has('ITEM_CHOICE_SPECS')).toBe(true)

    // [fight][item][foe], one fight, one foe per item.
    const baseTable: FoeMatchupEntry[][][] = [
      ITEM_POOL.map((_, i) => [foe(i === orbIdx ? 60 : i === specsIdx ? 40 : 0)]),
    ]
    // Modified (boosted) table: Choice Specs reaches min 80 (10.8) while Life Orb
    // stays at min 60 (10.6), so on the modified table alone Choice Specs wins.
    const modTable: FoeMatchupEntry[][][] = [
      ITEM_POOL.map((_, i) => [foe(i === orbIdx ? 60 : i === specsIdx ? 80 : 0)]),
    ]
    const moves = ['MOVE_A']

    expect(scoreUnitWithTable(modTable, moves).items[0]).toBe('ITEM_CHOICE_SPECS')
    const withBase = scoreUnitWithTable(modTable, moves, baseTable)
    expect(withBase.items[0]).toBe('ITEM_LIFE_ORB')
    expect(withBase.itemIndices[0]).toBe(orbIdx)
    expect(CHOICE_ITEMS.has(withBase.items[0]!)).toBe(false)
  })

  it('(b) Roxanne sets with a setup or weather move never pair it with a Choice item', { timeout: 120_000 }, () => {
    const result = buildUnitSets(
      data,
      ['TRAINER_ROXANNE_1'],
      ['SPECIES_MARILL', 'SPECIES_SUDOWOODO', 'SPECIES_SUNKERN'],
      1,
    )
    for (let speciesIdx = 0; speciesIdx < result.sets.length; speciesIdx++) {
      const sets = result.sets[speciesIdx]!
      const itemsPerFight = result.itemsPerFight[speciesIdx]!
      for (let setIdx = 0; setIdx < sets.length; setIdx++) {
        const set = sets[setIdx]!
        const hasUtilityMove = set.moves.some((m) => {
          if (!m) return false
          const power = data.dataContext.move(m)?.power
          return !power || power <= 1
        })
        if (!hasUtilityMove) continue
        for (const fightItems of itemsPerFight[setIdx]!) {
          expect(CHOICE_ITEMS.has(fightItems)).toBe(false)
        }
      }
    }
  })
})
