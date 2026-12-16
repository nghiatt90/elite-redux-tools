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

describe('pl1217f: pickGreedyDamagingMoves prefers a new move type on zero-gain ties', () => {
  // MOVE_A scores 10 + 70/100 = 10.7 on the foe. SAME (Normal, max 50) and
  // NEW (Fighting, max 20) are both weaker, so after MOVE_A is picked either
  // one leaves the unit score at 10.7 (zero gain). standaloneDamage favours
  // SAME (50 > 20); only the new-type rule picks NEW.
  const table = tableOf([
    foe({
      MOVE_A: { minPct: 60, maxPct: 70 },
      MOVE_SAME: { minPct: 40, maxPct: 50 },
      MOVE_NEW: { minPct: 10, maxPct: 20 },
    }),
  ])
  const pool = ['MOVE_A', 'MOVE_SAME', 'MOVE_NEW']
  const types: Record<string, string> = {
    MOVE_A: 'TYPE_NORMAL',
    MOVE_SAME: 'TYPE_NORMAL',
    MOVE_NEW: 'TYPE_FIGHTING',
  }
  const moveType = (id: string): string | undefined => types[id]

  it('(a) a zero-gain tie goes to a new type over a same-type higher-standalone move', () => {
    expect(pickGreedyDamagingMoves(table, pool, new Set(), 2, moveType)).toEqual([
      'MOVE_A',
      'MOVE_NEW',
    ])
    // Without moveType the old standaloneDamage tie-break picks SAME.
    expect(pickGreedyDamagingMoves(table, pool, new Set(), 2)).toEqual([
      'MOVE_A',
      'MOVE_SAME',
    ])
    // Negative control: once NEW's type is the picked one, a lower-standalone
    // move of a different type still wins the zero-gain tie.
    const controlTable = tableOf([
      foe({
        MOVE_NEW: { minPct: 60, maxPct: 70 },
        MOVE_FIGHT2: { minPct: 40, maxPct: 50 },
        MOVE_NORM: { minPct: 10, maxPct: 20 },
      }),
    ])
    const controlTypes: Record<string, string> = {
      MOVE_NEW: 'TYPE_FIGHTING',
      MOVE_FIGHT2: 'TYPE_FIGHTING',
      MOVE_NORM: 'TYPE_NORMAL',
    }
    expect(
      pickGreedyDamagingMoves(
        controlTable,
        ['MOVE_NEW', 'MOVE_FIGHT2', 'MOVE_NORM'],
        new Set(),
        2,
        (id) => controlTypes[id],
      ),
    ).toEqual(['MOVE_NEW', 'MOVE_NORM'])
  })

  it('(b) a new type with a lower unit score is not picked', () => {
    const twoFoeTable = tableOf([
      foe({
        MOVE_A: { minPct: 60, maxPct: 70 },
        MOVE_SAME: { minPct: 10, maxPct: 20 },
        MOVE_NEW: { minPct: 10, maxPct: 20 },
      }),
      foe({
        MOVE_A: { minPct: 20, maxPct: 30 },
        MOVE_SAME: { minPct: 50, maxPct: 60 },
        MOVE_NEW: { minPct: 40, maxPct: 50 },
      }),
    ])
    // Slot 1: A scores 10.7 + 0.3 = 11.0, SAME 0.2 + 10.6 = 10.8, so A wins.
    // Slot 2: SAME raises the second foe to 10.6 (total 21.3); NEW, despite its
    // new type, only raises it to 0.5 (total 11.0). Rule (b) never overrides a
    // real unit-score gap.
    expect(pickGreedyDamagingMoves(twoFoeTable, pool, new Set(), 2, moveType)).toEqual([
      'MOVE_A',
      'MOVE_SAME',
    ])
    // Negative control: when SAME is banned, NEW is picked for the same slot.
    expect(
      pickGreedyDamagingMoves(twoFoeTable, pool, new Set(['MOVE_SAME']), 2, moveType),
    ).toEqual(['MOVE_A', 'MOVE_NEW'])
  })
})
