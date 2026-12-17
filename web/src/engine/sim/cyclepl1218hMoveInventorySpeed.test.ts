/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'
import {
  loadMoveBehaviors,
  loadMoves,
  parseScripts,
  runInventory,
  tryExtractFunctionSlice,
} from './driver/moveInventory'

const moves = loadMoves()
const behaviors = loadMoveBehaviors()
const scripts = parseScripts()

describe('cycle pl1218h: moveInventory runInventory with memoised comment stripping', () => {
  it('returns the same unit counts as the unmodified tree', () => {
    const result = runInventory(moves, behaviors, { scripts })
    expect(result.units.length).toBe(1945)
    expect(result.totalDefined).toBe(1945)
    expect(result.totalPorted).toBe(1720)
  })

  it('does not reuse a cached slice for a different source string', () => {
    const first = 'function f() {\n  return 1 // one\n}'
    const second = 'function f() {\n  return 2 // two\n}'
    expect(tryExtractFunctionSlice(first, 'function f(')).toBe(first)
    expect(tryExtractFunctionSlice(second, 'function f(')).toBe(second)
    expect(tryExtractFunctionSlice(first, 'function f(')).toBe(first)
  })
})
