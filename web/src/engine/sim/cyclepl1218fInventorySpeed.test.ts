/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'
import {
  loadAiTriggerSources,
  loadEngineAiProductionFiles,
  loadEngineAiTestFiles,
  loadEngineProductionFiles,
  loadEngineTestFiles,
  loadFlingSource,
  loadHoldTriggerScriptSources,
  loadHoldTriggerSources,
  loadItems,
  loadMegaRows,
  runInventory,
  type ItemInventoryOptions,
} from './driver/itemInventory'

const items = loadItems()
const productionFiles = loadEngineProductionFiles()

// Same inputs as the top of cycle152cInventory.test.ts.
const sharedSources: ItemInventoryOptions = {
  holdTriggerSources: loadHoldTriggerSources(),
  holdTriggerScriptSources: loadHoldTriggerScriptSources(),
  aiTriggerSources: loadAiTriggerSources(),
  flingSource: loadFlingSource(),
  productionFiles,
  aiProductionFiles: loadEngineAiProductionFiles(),
  testSources: [...loadEngineTestFiles(), ...loadEngineAiTestFiles()],
  megaRows: loadMegaRows(),
}

describe('cycle pl1218f - memoised itemInventory cleaning', () => {
  it('returns deep-equal results across two calls and the second call is under 5 s', () => {
    const first = runInventory(items, sharedSources)
    const start = performance.now()
    const second = runInventory(items, sharedSources)
    const elapsedMs = performance.now() - start

    expect(second).toEqual(first)
    // Counts measured by docs/battle-sim/inventory-profile.md on commit 8071934.
    expect(first.units).toHaveLength(637)
    expect(first.units.filter((unit) => unit.status === 'ported')).toHaveLength(427)
    expect(elapsedMs).toBeLessThan(5000)
  }, 240_000)
})
