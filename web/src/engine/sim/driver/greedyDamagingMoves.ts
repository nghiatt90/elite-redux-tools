// Greedy damaging-move pick for the set builder. Split out of setBuilder.ts to
// keep that file within its line budget.

import { scoreUnitWithTable, type FoeMatchupEntry } from './setBuilder'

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
 * on that key, and `moveType` is given, a candidate whose type no already-
 * picked move has beats one whose type is already picked (an unknown type,
 * `undefined`, counts as already picked); then the higher `standaloneDamage`
 * wins; if that also ties, pool order keeps the first one.
 */
export function pickGreedyDamagingMoves(
  baseTable: readonly (readonly (readonly FoeMatchupEntry[])[])[],
  damagingPool: readonly string[],
  banned: ReadonlySet<string>,
  slots = 4,
  moveType?: (moveId: string) => string | undefined,
): string[] {
  const moves: string[] = []
  const pickedTypes = new Set<string>()
  for (let slot = 0; slot < slots; slot++) {
    let bestMove: string | null = null
    let bestScore = -Infinity
    let bestStandalone = -Infinity
    let bestIsNewType = false
    for (const m of damagingPool) {
      if (banned.has(m) || moves.includes(m) || !hasPositiveDamage(baseTable, m)) continue
      const { unitScore } = scoreUnitWithTable(baseTable, [...moves, m])
      const type = moveType ? moveType(m) : undefined
      const isNewType = Boolean(moveType && type !== undefined && !pickedTypes.has(type))
      if (bestMove === null || unitScore > bestScore + 1e-9) {
        bestMove = m
        bestScore = unitScore
        bestStandalone = standaloneDamage(baseTable, m)
        bestIsNewType = isNewType
      } else if (Math.abs(unitScore - bestScore) < 1e-9) {
        if (isNewType !== bestIsNewType) {
          if (isNewType) {
            bestMove = m
            bestScore = unitScore
            bestStandalone = standaloneDamage(baseTable, m)
            bestIsNewType = isNewType
          }
        } else {
          const sd = standaloneDamage(baseTable, m)
          if (sd > bestStandalone) {
            bestMove = m
            bestScore = unitScore
            bestStandalone = sd
            bestIsNewType = isNewType
          }
        }
      }
    }
    if (bestMove) {
      moves.push(bestMove)
      if (moveType) {
        const type = moveType(bestMove)
        if (type !== undefined) pickedTypes.add(type)
      }
    }
  }
  return moves
}
