/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import {
  classifyToken,
  loadEngineProductionFiles,
  loadEngineTestFiles,
  runInventory,
  type SourceFile,
} from './driver/environmentInventory'

const LOAD_SIM_DATA = 'web/src/engine/sim/driver/loadSimData.ts'

const productionFiles = loadEngineProductionFiles()
const testFiles = loadEngineTestFiles()

/** Same option construction as the first `runInventory` call in cycle154cMonochampEvidence.test.ts. */
function feedAssigned(): SourceFile[] {
  const loadSimData = productionFiles.find((file) => file.file.endsWith(LOAD_SIM_DATA))
  if (!loadSimData) throw new Error('loadSimData.ts is missing from the engine corpus')
  const source = loadSimData.source.replace(
    /monotypeChampType\s*:\s*null,/,
    'monotypeChampType: pickType(row),',
  )
  return productionFiles.map((file) =>
    file.file === loadSimData.file ? { file: file.file, source } : file,
  )
}

describe('cycle pl1218g environmentInventory memoised stripping', () => {
  it('returns deep-equal inventory with the expected counts across repeated calls', () => {
    const options = { productionFiles: feedAssigned(), testSources: testFiles }
    const first = runInventory(options)
    const second = runInventory(options)
    expect(second).toEqual(first)
    expect(first.units.length).toBe(171)
    expect(first.totalDefined).toBe(171)
    expect(first.totalPorted).toBe(57)
  }, 240_000)

  it('keys the memo on the full source, not the file path', () => {
    const file = 'web/src/engine/sim/syntheticMemo.test.ts'
    const tests: SourceFile[] = [{ file, source: 'expect(FLAG_MEMO).toBe(1)' }]
    const hit = classifyToken(
      'FLAG_MEMO',
      [{ file: 'web/src/engine/sim/syntheticMemo.ts', source: 'const FLAG_MEMO = 1' }],
      tests,
    )
    const miss = classifyToken(
      'FLAG_MEMO',
      [{ file: 'web/src/engine/sim/syntheticMemo.ts', source: 'const OTHER = 1' }],
      tests,
    )
    expect(hit.status).toBe('ported')
    expect(miss.status).toBe('unported')
  })
})
