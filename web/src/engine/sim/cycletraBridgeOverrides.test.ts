/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { baseSpeciesLookup, bridgeOverridesFromEnv, cPartyOrder, createCBridgeGame } from './driver/cEngineBridge'
import { DEFAULT_EXPECTIMAX } from './driver/expectimax'
import { loadSimData } from './driver/loadSimData'
import type { PolicyComparisonFixture } from './driver/policyComparison'

const REPO = resolve(import.meta.dirname, '../../../../')
const fixture = JSON.parse(readFileSync(resolve(REPO, 'docs/battle-sim/role-policy-test-fights.json'), 'utf8')) as PolicyComparisonFixture
const data = loadSimData()
const baseSpecies = baseSpeciesLookup(data)
const fight4 = fixture.fights[4]!

describe('bridgeOverridesFromEnv', () => {
  it('(a) empty env returns lead: null and a fresh copy of DEFAULT_EXPECTIMAX', () => {
    const out = bridgeOverridesFromEnv({})
    expect(out.lead).toBeNull()
    expect(out.expectimax).toEqual(DEFAULT_EXPECTIMAX)
    expect(out.expectimax).not.toBe(DEFAULT_EXPECTIMAX)
  })

  it('(b) empty string values behave like unset', () => {
    const out = bridgeOverridesFromEnv({ CBRIDGE_LEAD: '', CBRIDGE_EXPECTIMAX: '' })
    expect(out.lead).toBeNull()
    expect(out.expectimax).toEqual(DEFAULT_EXPECTIMAX)
    expect(out.expectimax).not.toBe(DEFAULT_EXPECTIMAX)
  })

  it('(c) parses lead and merges expectimax overrides over DEFAULT_EXPECTIMAX', () => {
    const out = bridgeOverridesFromEnv({
      CBRIDGE_LEAD: '2',
      CBRIDGE_EXPECTIMAX: '{"depth":2,"samples":3,"innerSamples":1}',
    })
    expect(out.lead).toBe(2)
    expect(out.expectimax).toEqual({
      depth: 2,
      samples: 3,
      innerSamples: 1,
      switchMargin: 0.05,
      statusTerms: true,
    })
  })

  it('(d) preserves unknown keys in CBRIDGE_EXPECTIMAX', () => {
    const out = bridgeOverridesFromEnv({
      CBRIDGE_EXPECTIMAX: '{"preserveSlot":4,"preserveWeight":1}',
    })
    expect(out.lead).toBeNull()
    expect(out.expectimax).toEqual({
      ...DEFAULT_EXPECTIMAX,
      preserveSlot: 4,
      preserveWeight: 1,
    })
  })

  it('(e) throws on invalid CBRIDGE_LEAD values', () => {
    expect(() => bridgeOverridesFromEnv({ CBRIDGE_LEAD: '-1' })).toThrow()
    expect(() => bridgeOverridesFromEnv({ CBRIDGE_LEAD: 'x' })).toThrow()
  })

  it('(f) createCBridgeGame applies CBRIDGE_LEAD to lead and cOrder', () => {
    const prevLead = process.env.CBRIDGE_LEAD
    const prevExp = process.env.CBRIDGE_EXPECTIMAX
    try {
      process.env.CBRIDGE_LEAD = '3'
      delete process.env.CBRIDGE_EXPECTIMAX
      const game = createCBridgeGame({ data, fight: fight4, config: 'expectimax', seed: 1, baseSpecies })
      expect(game.lead).toBe(3)
      expect(game.cOrder).toEqual(cPartyOrder(6, 3))

      process.env.CBRIDGE_LEAD = '6'
      expect(() => createCBridgeGame({ data, fight: fight4, config: 'expectimax', seed: 1, baseSpecies })).toThrow()
    } finally {
      if (prevLead === undefined) delete process.env.CBRIDGE_LEAD
      else process.env.CBRIDGE_LEAD = prevLead
      if (prevExp === undefined) delete process.env.CBRIDGE_EXPECTIMAX
      else process.env.CBRIDGE_EXPECTIMAX = prevExp
    }
  })
})
