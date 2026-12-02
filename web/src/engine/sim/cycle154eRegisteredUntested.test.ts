/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import {
  MONOCHAMP_RULE_SPECS,
  classifyToken,
  runInventory,
  type SourceFile,
  type UnitEvidence,
} from './driver/environmentInventory'

const TOKEN = 'monotypeChampType'
const LOAD_SIM_DATA = 'web/src/engine/sim/driver/loadSimData.ts'
const SITE_FILE = 'web/src/engine/sim/syntheticChampionSite.ts'

/** The real driver feed shape: the token exists, but for a different site. */
const PRODUCTION: SourceFile[] = [
  { file: LOAD_SIM_DATA, source: 'const grounding = { monotypeChampType: null }' },
]
const SITE_PRESENT: SourceFile[] = [
  ...PRODUCTION,
  { file: SITE_FILE, source: "if (monotypeChampType === 'POISON') return FALSE" },
]
const NEVER_MATCHES: UnitEvidence = {
  alsoRequires: [{ file: SITE_FILE, pattern: /CANNOT_APPEAR_IN_PRODUCTION/ }],
}
const SITE_MATCHES: UnitEvidence = {
  alsoRequires: [{ file: SITE_FILE, pattern: /monotypeChampType === 'POISON'/ }],
}

describe('cycle 154e registered-untested scoping', () => {
  it('does not register a token whose alsoRequires site pattern matches nothing', () => {
    // Mutation: before this cycle the bare token made the unit registered.
    expect(classifyToken(TOKEN, PRODUCTION, [], NEVER_MATCHES)).toMatchObject({
      status: 'unported',
      registeredUntested: false,
    })
  })

  it('registers the same token when the alsoRequires site pattern matches', () => {
    expect(classifyToken(TOKEN, SITE_PRESENT, [], SITE_MATCHES)).toMatchObject({
      registeredUntested: true,
    })
  })

  it('keeps the old bare-token rule for a unit without alsoRequires', () => {
    expect(classifyToken(TOKEN, PRODUCTION, [], {})).toMatchObject({
      registeredUntested: true,
    })
  })

  it('is still ported when production qualifies and a test names the token', () => {
    const tests: SourceFile[] = [
      {
        file: 'web/src/engine/sim/syntheticChampion.test.ts',
        source:
          "it('grounds', () => {\n  const grounding = { monotypeChampType: 'POISON' }\n  expect(grounding.monotypeChampType).toBe('POISON')\n})",
      },
    ]
    expect(classifyToken(TOKEN, SITE_PRESENT, tests, SITE_MATCHES)).toMatchObject({
      status: 'ported',
      registeredUntested: false,
    })
  })

  it('reports monochamp:abilities.cc:5201 (Toxic Spill onEntry) as plain unported', () => {
    const spec = MONOCHAMP_RULE_SPECS.find((unit) => unit.key === 'monochamp:abilities.cc:5201')
    expect(spec, 'the real spec exists').toBeDefined()
    const unit = runInventory().units.find(
      (candidate) =>
        candidate.kind === 'map-setup' &&
        candidate.key === 'monochamp:abilities.cc:5201',
    )
    expect(unit).toMatchObject({ status: 'unported', registeredUntested: false })
  })
})
