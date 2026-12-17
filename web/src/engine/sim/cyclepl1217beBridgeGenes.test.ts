/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { baseSpeciesLookup, bridgeOverridesFromEnv, createCBridgeGame } from './driver/cEngineBridge'
import { loadSimData } from './driver/loadSimData'
import type { PolicyComparisonFixture } from './driver/policyComparison'
import { DEFAULT_TEAM_GENES, TEAM_PURPOSES } from './driver/teamGenes'

const REPO = resolve(import.meta.dirname, '../../../../')
const fixture = JSON.parse(readFileSync(resolve(REPO, 'docs/battle-sim/role-policy-test-fights.json'), 'utf8')) as PolicyComparisonFixture
const data = loadSimData()
const baseSpecies = baseSpeciesLookup(data)
const fight4 = fixture.fights[4]!

describe('bridgeOverridesFromEnv genes', () => {
  it('(a) unset CBRIDGE_GENES returns a fresh deep copy of DEFAULT_TEAM_GENES', () => {
    for (const env of [{}, { CBRIDGE_GENES: '' }]) {
      const out = bridgeOverridesFromEnv(env)
      expect(out.genes).toEqual(DEFAULT_TEAM_GENES)
      expect(out.genes).not.toBe(DEFAULT_TEAM_GENES)
      expect(out.genes.purposeFlags).not.toBe(DEFAULT_TEAM_GENES.purposeFlags)
      expect(out.genes.purposeOrder).not.toBe(DEFAULT_TEAM_GENES.purposeOrder)
      expect(out.genes.sacrificePriority).not.toBe(DEFAULT_TEAM_GENES.sacrificePriority)
      // Mutating the copy must not touch the default.
      out.genes.purposeOrder.reverse()
      out.genes.purposeFlags.preserve = false
      out.genes.sacrificePriority.push(9)
      expect(DEFAULT_TEAM_GENES.purposeOrder).toEqual([...TEAM_PURPOSES])
      expect(DEFAULT_TEAM_GENES.purposeFlags.preserve).toBe(true)
      expect(DEFAULT_TEAM_GENES.sacrificePriority).toEqual([0, 1, 2, 3, 4, 5])
    }
  })

  it('(b) merges purposeFlags key by key over the defaults', () => {
    const out = bridgeOverridesFromEnv({ CBRIDGE_GENES: '{"purposeFlags":{"sacrifice":false}}' })
    expect(out.genes.purposeFlags).toEqual({
      preserve: true,
      sacrifice: false,
      counter: true,
      doubleSwitch: true,
      entryAbility: true,
      support: true,
      ppLoop: true,
    })
    expect(out.genes.switchInSafety).toBe(20)
    expect(out.genes.purposeOrder).toEqual([...TEAM_PURPOSES])
    expect(out.genes.otherMoveKoRisk).toBe(0.15)
    expect(out.genes.sacrificePriority).toEqual([0, 1, 2, 3, 4, 5])
    expect(out.genes).not.toBe(DEFAULT_TEAM_GENES)
    expect(out.genes.purposeFlags).not.toBe(DEFAULT_TEAM_GENES.purposeFlags)
  })

  it('(c) replaces top-level keys and leaves the rest at defaults', () => {
    const out = bridgeOverridesFromEnv({ CBRIDGE_GENES: '{"switchInSafety":30}' })
    expect(out.genes.switchInSafety).toBe(30)
    expect(out.genes.purposeFlags).toEqual(DEFAULT_TEAM_GENES.purposeFlags)
    expect(out.genes.purposeFlags).not.toBe(DEFAULT_TEAM_GENES.purposeFlags)
    expect(out.genes.purposeOrder).toEqual(DEFAULT_TEAM_GENES.purposeOrder)
    expect(out.genes.otherMoveKoRisk).toBe(DEFAULT_TEAM_GENES.otherMoveKoRisk)
    expect(out.genes.sacrificePriority).toEqual(DEFAULT_TEAM_GENES.sacrificePriority)

    const full = bridgeOverridesFromEnv({
      CBRIDGE_GENES: JSON.stringify({
        purposeOrder: [...TEAM_PURPOSES].reverse(),
        purposeFlags: { preserve: false, ppLoop: false },
        switchInSafety: 10,
        otherMoveKoRisk: 0.05,
        sacrificePriority: [5, 4, 3, 2, 1, 0],
      }),
    })
    expect(full.genes.purposeOrder).toEqual([...TEAM_PURPOSES].reverse())
    expect(full.genes.purposeFlags.preserve).toBe(false)
    expect(full.genes.purposeFlags.ppLoop).toBe(false)
    expect(full.genes.purposeFlags.sacrifice).toBe(true)
    expect(full.genes.switchInSafety).toBe(10)
    expect(full.genes.otherMoveKoRisk).toBe(0.05)
    expect(full.genes.sacrificePriority).toEqual([5, 4, 3, 2, 1, 0])

    const fallback = bridgeOverridesFromEnv({ CBRIDGE_GENES: '{"sacrificeFallback":false}' })
    expect(fallback.genes.sacrificeFallback).toBe(false)
    expect(fallback.genes.switchInSafety).toBe(DEFAULT_TEAM_GENES.switchInSafety)
    expect(fallback.genes.sacrificePriority).toEqual(DEFAULT_TEAM_GENES.sacrificePriority)
  })

  it('(d) rejects invalid CBRIDGE_GENES values', () => {
    const throws = (raw: string): void => {
      expect(() => bridgeOverridesFromEnv({ CBRIDGE_GENES: raw })).toThrow(/^bridgeOverridesFromEnv:/)
    }
    throws('{not json')
    throws('[]')
    throws('"genes"')
    throws('null')
    throws('{"foo":1}')
    throws('{"purposeFlags":{"sacrifce":false}}')
    throws('{"purposeFlags":{"sacrifice":"no"}}')
    throws('{"purposeFlags":[]}')
    throws('{"purposeFlags":null}')
    throws('{"switchInSafety":"20"}')
    throws('{"otherMoveKoRisk":"0.15"}')
    throws('{"purposeOrder":["preserve","sacrifice"]}')
    throws('{"purposeOrder":["preserve","sacrifice","counter","doubleSwitch","entryAbility","support","support"]}')
    throws('{"sacrificePriority":"0,1,2,3,4,5"}')
    throws('{"sacrificePriority":[0,"1"]}')
    throws('{"sacrificeFallback":"yes"}')
    throws('{"sacrificeFallback":1}')
    throws('{"sacrificeFallback":null}')
  })

  it('(e) createCBridgeGame with config role constructs under CBRIDGE_GENES', () => {
    const prevGenes = process.env.CBRIDGE_GENES
    try {
      process.env.CBRIDGE_GENES = '{"purposeFlags":{"sacrifice":false}}'
      const game = createCBridgeGame({ data, fight: fight4, config: 'role', seed: 1, baseSpecies })
      expect(game.lead).toBeGreaterThanOrEqual(0)
      expect(game.cOrder.length).toBe(6)
    } finally {
      if (prevGenes === undefined) delete process.env.CBRIDGE_GENES
      else process.env.CBRIDGE_GENES = prevGenes
    }
  })
})
