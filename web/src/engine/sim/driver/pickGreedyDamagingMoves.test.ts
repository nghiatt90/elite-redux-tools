/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { pickGreedyDamagingMoves, type FoeMatchupEntry } from './setBuilder'
import { ITEM_POOL } from './solver'

const foe = (moves: Record<string, { minPct: number; maxPct: number }>): FoeMatchupEntry => ({
  outspeeds: false,
  moves,
})

// scoreUnitWithTable scans every ITEM_POOL slot, so repeat the same foes for
// each item. Item index 0 (ITEM_POOL[0] = Life Orb) is the one standaloneDamage
// reads.
const tableOf = (foes: FoeMatchupEntry[]): FoeMatchupEntry[][][] => [
  ITEM_POOL.map(() => foes),
]

describe('pl1216ac: pickGreedyDamagingMoves breaks zero-gain ties by standalone damage', () => {
  const pool = ['MOVE_FOCUS_PUNCH', 'MOVE_A', 'MOVE_B', 'MOVE_C', 'MOVE_STRONG']
  // One fight, two foes, item entry 0 (Life Orb).
  // MOVE_A beats foe 0 (60/70), MOVE_B beats foe 1 (60/70), so the first two
  // picks cover both foes and every later candidate adds exactly 0 unitScore.
  // Hand-check: A and B each score 10 + 70/100 = 10.7 on their foe (10.7 total
  // alone, 21.4 together). FP max 10 on both -> 0.2 total (standalone 20),
  // C max 2 on both -> 0.04 total (standalone 4), STRONG max 45 on both ->
  // 0.9 total (standalone 90). After A and B, FP/C/STRONG all leave the unit
  // score at 21.4, so standalone damage picks STRONG (90) before FP (20) and C (4).
  const table = tableOf([
    foe({
      MOVE_FOCUS_PUNCH: { minPct: 5, maxPct: 10 },
      MOVE_A: { minPct: 60, maxPct: 70 },
      MOVE_C: { minPct: 1, maxPct: 2 },
      MOVE_STRONG: { minPct: 40, maxPct: 45 },
    }),
    foe({
      MOVE_FOCUS_PUNCH: { minPct: 5, maxPct: 10 },
      MOVE_B: { minPct: 60, maxPct: 70 },
      MOVE_C: { minPct: 1, maxPct: 2 },
      MOVE_STRONG: { minPct: 40, maxPct: 45 },
    }),
  ])

  it('(a) a zero-gain slot goes to the higher standalone damage, not the first pool entry', () => {
    const picked = pickGreedyDamagingMoves(table, pool, new Set(), 4)
    expect(picked).toEqual(['MOVE_A', 'MOVE_B', 'MOVE_STRONG', 'MOVE_FOCUS_PUNCH'])
    expect(picked).toContain('MOVE_STRONG')
    expect(picked).not.toContain('MOVE_C')
    expect(picked.indexOf('MOVE_STRONG')).toBeLessThan(picked.indexOf('MOVE_FOCUS_PUNCH'))
    // The old inline loop used strict `unitScore > bestScore`: once A and B
    // were in, MOVE_FOCUS_PUNCH came first in the pool and won the 21.4 tie,
    // taking slot 3 ahead of MOVE_STRONG.
  })

  it('(b) banned moves and moves with zero damage everywhere are never picked', () => {
    const damageTable = tableOf([
      foe({
        MOVE_BANNED: { minPct: 200, maxPct: 250 },
        MOVE_ZERO: { minPct: 0, maxPct: 0 },
        MOVE_A: { minPct: 60, maxPct: 70 },
      }),
    ])
    const pickPool = ['MOVE_BANNED', 'MOVE_ZERO', 'MOVE_A']

    expect(pickGreedyDamagingMoves(damageTable, pickPool, new Set(['MOVE_BANNED']), 4)).toEqual([
      'MOVE_A',
    ])
    // The MOVE_ZERO entry is present, so its exclusion comes from the positive
    // damage filter, not from a missing matchup.
    expect(damageTable[0]![0]![0]!.moves['MOVE_ZERO']).toEqual({ minPct: 0, maxPct: 0 })
    // Negative control: with the ban removed the huge-damage move is picked.
    expect(pickGreedyDamagingMoves(damageTable, pickPool, new Set(), 1)).toEqual(['MOVE_BANNED'])
  })

  it('(c) an exact full tie keeps pool order', () => {
    const tieTable = tableOf([
      foe({
        MOVE_X: { minPct: 60, maxPct: 70 },
        MOVE_Y: { minPct: 60, maxPct: 70 },
      }),
    ])

    expect(pickGreedyDamagingMoves(tieTable, ['MOVE_X', 'MOVE_Y'], new Set(), 1)).toEqual([
      'MOVE_X',
    ])
    expect(pickGreedyDamagingMoves(tieTable, ['MOVE_X', 'MOVE_Y'], new Set(), 2)).toEqual([
      'MOVE_X',
      'MOVE_Y',
    ])
    // Reversing the pool reverses the tie outcome, confirming pool order rather
    // than the move id is the final key.
    expect(pickGreedyDamagingMoves(tieTable, ['MOVE_Y', 'MOVE_X'], new Set(), 1)).toEqual([
      'MOVE_Y',
    ])
  })
})
