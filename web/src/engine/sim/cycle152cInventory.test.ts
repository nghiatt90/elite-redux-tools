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
  type ItemInventoryResult,
} from './driver/itemInventory'

const items = loadItems()

// The inventory scan is the expensive part of every runInventory call, so each
// distinct scan runs once per file and readonly disk inputs load once.
const engineTestFiles = loadEngineTestFiles()
const productionFiles = loadEngineProductionFiles()
const sharedSources: ItemInventoryOptions = {
  holdTriggerSources: loadHoldTriggerSources(),
  holdTriggerScriptSources: loadHoldTriggerScriptSources(),
  aiTriggerSources: loadAiTriggerSources(),
  flingSource: loadFlingSource(),
  productionFiles,
  aiProductionFiles: loadEngineAiProductionFiles(),
  // Same test corpus the default raw scan builds: non-driver test files, AI
  // and non-AI, comment/title/skip cleaned.
  testSources: [...engineTestFiles, ...loadEngineAiTestFiles()],
  megaRows: loadMegaRows(),
}

let baselineResult: ItemInventoryResult | undefined
function baseline(): ItemInventoryResult {
  baselineResult ??= runInventory(items, sharedSources)
  return baselineResult
}

function testSourcesWithout(filePatterns: string[]) {
  return engineTestFiles.filter(
    (f) => !filePatterns.some((pattern) => f.file.includes(pattern)),
  )
}

const withoutTestsCache = new Map<string, ItemInventoryResult>()
function inventoryWithoutTests(filePatterns: string[]): ItemInventoryResult {
  const key = [...filePatterns].sort().join('|')
  let result = withoutTestsCache.get(key)
  if (!result) {
    result = runInventory(items, {
      ...sharedSources,
      testSources: testSourcesWithout(filePatterns),
    })
    withoutTestsCache.set(key, result)
  }
  return result
}

describe('cycle 152c - Natural Gift and Fling per-site units', () => {
  it('baseline: Natural Gift has 5 per-site units (all ported)', () => {
    const res = baseline()
    const ngUnits = res.units.filter((u) => u.kind === 'natural-gift')
    expect(ngUnits).toHaveLength(5)

    const power = ngUnits.find((u) => u.site === 'CalcMoveBasePower')
    expect(power?.status).toBe('ported')
    expect(power?.citation).toBe('pipeline/.upstream/eliteredux-source/src/battle_util.c:6840')
    expect(power?.testFile).toBe('web/src/engine/basePower.test.ts')

    const type = ngUnits.find((u) => u.site === 'GetMoveType')
    expect(type?.status).toBe('ported')
    expect(type?.citation).toBe('pipeline/.upstream/eliteredux-source/src/battle_main.c:5072')
    expect(type?.testFile).toBe('web/src/engine/calculate.test.ts')

    const effect = ngUnits.find((u) => u.site === 'SetMoveEffect')
    expect(effect?.status).toBe('ported')
    expect(effect?.citation).toBe('pipeline/.upstream/eliteredux-source/src/battle_script_commands.c:3023')
    expect(effect?.testFile).toBe('web/src/engine/sim/cycle87Effects.test.ts')

    const removal = ngUnits.find((u) => u.site === 'EffectNaturalGift')
    expect(removal?.status).toBe('ported')
    expect(removal?.citation).toBe('pipeline/.upstream/eliteredux-source/data/battle_scripts_1.s:3068')
    expect(removal?.testFile).toBe('web/src/engine/sim/cycle129CopyEffects.test.ts')

    const priority = ngUnits.find((u) => u.site === 'GetMovePriority')
    // The known-partial entry was removed because the port computes
    // NaturalGiftPriority (battle_main.c:4272).
    expect(priority?.status).toBe('ported')
    expect(priority?.registeredUntested).toBe(false)
    expect(priority?.citation).toBe('pipeline/.upstream/eliteredux-source/src/battle_main.c:4272')
    expect(priority?.testFile).toBe('web/src/engine/sim/cycle152fNaturalGiftPriority.test.ts')
  }, 240_000)

  it('Natural Gift power: stub handler -> unported; remove test -> registeredUntested', () => {
    // 1. Stub the power handler in basePower.ts
    const stubbedProduction = productionFiles.map((f) =>
      f.file === 'web/src/engine/basePower.ts'
        ? { file: f.file, source: f.source.replace(/attackerNaturalGiftPower/g, 'stubbedNaturalGiftPower') }
        : f,
    )
    const stubRes = runInventory(items, { ...sharedSources, productionFiles: stubbedProduction })
    const stubUnit = stubRes.units.find((u) => u.kind === 'natural-gift' && u.site === 'CalcMoveBasePower')
    expect(stubUnit?.status).toBe('unported')
    expect(stubUnit?.registeredUntested).toBe(false)

    // 2. Remove exactly the file the report credits (basePower.test.ts)
    const testRes = inventoryWithoutTests(['basePower.test.ts'])
    const testUnit = testRes.units.find((u) => u.kind === 'natural-gift' && u.site === 'CalcMoveBasePower')
    expect(testUnit?.status).toBe('unported')
    expect(testUnit?.registeredUntested).toBe(true)

    // A decoy Natural Gift test does not satisfy this site's predicate: removing
    // cycle129CopyEffects leaves the unit ported on basePower.test.ts.
    const decoyRes = inventoryWithoutTests(['cycle129CopyEffects.test.ts'])
    const decoyUnit = decoyRes.units.find((u) => u.kind === 'natural-gift' && u.site === 'CalcMoveBasePower')
    expect(decoyUnit?.status).toBe('ported')
    expect(decoyUnit?.testFile).toBe('web/src/engine/basePower.test.ts')
  }, 240_000)

  it('Natural Gift type: stub handler -> unported; remove test -> registeredUntested', () => {
    // 1. Stub the type handler in calculate.ts
    const stubbedProduction = productionFiles.map((f) =>
      f.file === 'web/src/engine/calculate.ts'
        ? { file: f.file, source: f.source.replace(/\bnaturalGift\b/g, 'stubbedGift') }
        : f,
    )
    const stubRes = runInventory(items, { ...sharedSources, productionFiles: stubbedProduction })
    const stubUnit = stubRes.units.find((u) => u.kind === 'natural-gift' && u.site === 'GetMoveType')
    expect(stubUnit?.status).toBe('unported')
    expect(stubUnit?.registeredUntested).toBe(false)

    // 2. Remove exactly the file the report credits (calculate.test.ts)
    const testRes = inventoryWithoutTests(['calculate.test.ts'])
    const testUnit = testRes.units.find((u) => u.kind === 'natural-gift' && u.site === 'GetMoveType')
    expect(testUnit?.status).toBe('unported')
    expect(testUnit?.registeredUntested).toBe(true)

    // A decoy Natural Gift test does not satisfy this site's predicate: removing
    // cycle149cMoveEndType leaves the unit ported on calculate.test.ts.
    const decoyRes = inventoryWithoutTests(['cycle149cMoveEndType.test.ts'])
    const decoyUnit = decoyRes.units.find((u) => u.kind === 'natural-gift' && u.site === 'GetMoveType')
    expect(decoyUnit?.status).toBe('ported')
    expect(decoyUnit?.testFile).toBe('web/src/engine/calculate.test.ts')
  }, 240_000)

  it('Natural Gift effect: stub handler -> unported; remove test -> registeredUntested', () => {
    // 1. Stub the effect handler in moveEffects.ts
    const stubbedProduction = productionFiles.map((f) =>
      f.file === 'web/src/engine/sim/moveEffects.ts'
        ? { file: f.file, source: f.source.replace(/\bnaturalGift\b/g, 'stubbedGift') }
        : f,
    )
    const stubRes = runInventory(items, { ...sharedSources, productionFiles: stubbedProduction })
    const stubUnit = stubRes.units.find((u) => u.kind === 'natural-gift' && u.site === 'SetMoveEffect')
    expect(stubUnit?.status).toBe('unported')
    expect(stubUnit?.registeredUntested).toBe(false)

    // 2. Remove exactly the file the report credits (cycle87Effects.test.ts)
    const testRes = inventoryWithoutTests(['cycle87Effects.test.ts'])
    const testUnit = testRes.units.find((u) => u.kind === 'natural-gift' && u.site === 'SetMoveEffect')
    expect(testUnit?.status).toBe('unported')
    expect(testUnit?.registeredUntested).toBe(true)

    // A decoy Natural Gift test does not satisfy this site's predicate: removing
    // calculate.test.ts leaves the unit ported on cycle87Effects.test.ts.
    const decoyRes = inventoryWithoutTests(['calculate.test.ts'])
    const decoyUnit = decoyRes.units.find((u) => u.kind === 'natural-gift' && u.site === 'SetMoveEffect')
    expect(decoyUnit?.status).toBe('ported')
    expect(decoyUnit?.testFile).toBe('web/src/engine/sim/cycle87Effects.test.ts')
  }, 240_000)

  it('Natural Gift berry removal: stub handler -> unported; remove test -> registeredUntested', () => {
    // 1. Stub the berry removal handler in turn.ts
    const stubbedProduction = productionFiles.map((f) =>
      f.file === 'web/src/engine/sim/turn.ts'
        ? { file: f.file, source: f.source.replace(/moveEffect === 'EFFECT_NATURAL_GIFT'/g, 'false') }
        : f,
    )
    const stubRes = runInventory(items, { ...sharedSources, productionFiles: stubbedProduction })
    const stubUnit = stubRes.units.find((u) => u.kind === 'natural-gift' && u.site === 'EffectNaturalGift')
    expect(stubUnit?.status).toBe('unported')
    expect(stubUnit?.registeredUntested).toBe(false)

    // 2. Remove exactly the file the report credits (cycle129CopyEffects.test.ts)
    const testRes = inventoryWithoutTests(['cycle129CopyEffects.test.ts'])
    const testUnit = testRes.units.find((u) => u.kind === 'natural-gift' && u.site === 'EffectNaturalGift')
    expect(testUnit?.status).toBe('unported')
    expect(testUnit?.registeredUntested).toBe(true)

    // A decoy Natural Gift test does not satisfy this site's predicate: removing
    // basePower.test.ts leaves the unit ported on cycle129CopyEffects.test.ts.
    const decoyRes = inventoryWithoutTests(['basePower.test.ts'])
    const decoyUnit = decoyRes.units.find((u) => u.kind === 'natural-gift' && u.site === 'EffectNaturalGift')
    expect(decoyUnit?.status).toBe('ported')
    expect(decoyUnit?.testFile).toBe('web/src/engine/sim/cycle129CopyEffects.test.ts')
  }, 240_000)

  it('baseline: Fling has 11 units (2 ported, 8 registeredUntested, 1 unported)', () => {
    const res = baseline()
    const flingUnits = res.units.filter((u) => u.kind === 'fling')
    expect(flingUnits).toHaveLength(11)

    const lightBall = flingUnits.find((u) => u.key === 'ITEM_LIGHT_BALL')
    expect(lightBall?.status).toBe('ported')
    expect(lightBall?.testFile).toContain('cycle87Effects')

    const ironBall = flingUnits.find((u) => u.key === 'ITEM_IRON_BALL')
    expect(ironBall?.status).toBe('ported')
    expect(ironBall?.site).toBe('CalcMoveBasePower')
    expect(ironBall?.testFile).toContain('cycle87Effects')

    const bigNugget = flingUnits.find((u) => u.key === 'ITEM_BIG_NUGGET')
    expect(bigNugget?.status).toBe('unported')
    expect(bigNugget?.registeredUntested).toBe(true)
    expect(bigNugget?.site).toBe('CalcMoveBasePower')

    const flameOrb = flingUnits.find((u) => u.key === 'ITEM_FLAME_ORB')
    expect(flameOrb?.status).toBe('unported')
    expect(flameOrb?.registeredUntested).toBe(true)

    const canFling = flingUnits.find((u) => u.key === 'CanFling')
    expect(canFling?.status).toBe('unported')
    expect(canFling?.registeredUntested).toBe(false)
  }, 240_000)

  it('Fling Light Ball: stub handler -> unported; remove test -> registeredUntested', () => {
    // 1. Stub Light Ball in moveEffects.ts
    const stubbedProduction = productionFiles.map((f) =>
      f.file === 'web/src/engine/sim/moveEffects.ts'
        ? { file: f.file, source: f.source.replace(/ITEM_LIGHT_BALL/g, 'ITEM_STUB_LIGHT_BALL') }
        : f,
    )
    const stubRes = runInventory(items, { ...sharedSources, productionFiles: stubbedProduction })
    const stubUnit = stubRes.units.find((u) => u.kind === 'fling' && u.key === 'ITEM_LIGHT_BALL')
    expect(stubUnit?.status).toBe('unported')
    expect(stubUnit?.registeredUntested).toBe(false)

    // 2. Remove cycle87Effects test
    const testRes = inventoryWithoutTests(['cycle87Effects.test.ts'])
    const testUnit = testRes.units.find((u) => u.kind === 'fling' && u.key === 'ITEM_LIGHT_BALL')
    expect(testUnit?.status).toBe('unported')
    expect(testUnit?.registeredUntested).toBe(true)
  }, 240_000)

  it('Fling Iron Ball: stub handler -> unported; remove test -> registeredUntested', () => {
    // 1. Stub Iron Ball in basePower.ts
    const stubbedProduction = productionFiles.map((f) =>
      f.file === 'web/src/engine/basePower.ts'
        ? { file: f.file, source: f.source.replace(/ITEM_IRON_BALL/g, 'ITEM_STUB_IRON_BALL') }
        : f,
    )
    const stubRes = runInventory(items, { ...sharedSources, productionFiles: stubbedProduction })
    const stubUnit = stubRes.units.find((u) => u.kind === 'fling' && u.key === 'ITEM_IRON_BALL')
    expect(stubUnit?.status).toBe('unported')
    expect(stubUnit?.registeredUntested).toBe(false)

    // 2. Remove cycle87Effects test
    const testRes = inventoryWithoutTests(['cycle87Effects.test.ts'])
    const testUnit = testRes.units.find((u) => u.kind === 'fling' && u.key === 'ITEM_IRON_BALL')
    expect(testUnit?.status).toBe('unported')
    expect(testUnit?.registeredUntested).toBe(true)
  }, 240_000)
})
