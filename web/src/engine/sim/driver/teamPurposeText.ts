import type { PlayerChoice } from './expectimax'
import { moveIdOf } from './rolePolicy'
import type { TeamPurpose } from './teamBench'
import { TEAM_PURPOSES } from './teamGenes'

/** Sorted comparison of two purpose lists, so the permutation check is one
 * expression and reads as the developer error it is. */
export function isPermutation(order: readonly TeamPurpose[]): boolean {
  if (order.length !== TEAM_PURPOSES.length) return false
  const sorted = [...order].sort()
  const expected = [...TEAM_PURPOSES].sort()
  return sorted.every((purpose, i) => purpose === expected[i])
}

/** The trace line the layer writes for a firing purpose. `moveIdOf` and
 * `switchTo` are read the same way `chooseRoleAction` reads them, so the two
 * layers' traces are comparable in a battle log. */
export function describePurpose(purpose: TeamPurpose, choice: PlayerChoice): string {
  const moveId = moveIdOf(choice)
  const parts = [`team:${purpose}`]
  if (moveId) parts.push(moveId)
  if (choice.switchTo !== undefined) parts.push(`-> ${choice.switchTo}`)
  return parts.join(' ')
}
