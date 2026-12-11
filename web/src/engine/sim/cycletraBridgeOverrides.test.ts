/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { baseSpeciesLookup, bridgeOverridesFromEnv, cPartyOrder, createCBridgeGame } from './driver/cEngineBridge'
import { DEFAULT_EXPECTIMAX, createHeuristicPlayerReplacement } from './driver/expectimax'
import { loadSimData } from './driver/loadSimData'
import { buildFightSetup, type PolicyComparisonFixture } from './driver/policyComparison'
import { handTaggedGenome } from './driver/roleGa'
import { createSession } from './driver/session'
import { DEPTH2_OPTIONS } from './driver/trialSolve'
import { createRandomSource } from './rng'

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

  it('(d) keeps known override keys', () => {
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

  it('(g) rejects an unknown key, naming it', () => {
    expect(() => bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"preserveslot":4}' })).toThrow(/preserveslot/)
  })

  it('(h) rejects a string preserveSlot', () => {
    expect(() => bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"preserveSlot":"4"}' })).toThrow(/preserveSlot/)
    expect(() => bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"preserveSlot":4.5}' })).toThrow(/preserveSlot/)
  })

  it('(i) rejects an out-of-range preserveSlot', () => {
    expect(() => bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"preserveSlot":6}' })).toThrow(/preserveSlot/)
    expect(() => bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"preserveSlot":-1}' })).toThrow(/preserveSlot/)
  })

  it('(j) rejects a string switchMargin instead of concatenating', () => {
    expect(() => bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"switchMargin":"0.05"}' })).toThrow(/switchMargin/)
  })

  it('(k) rejects non-integer counts and non-boolean statusTerms', () => {
    expect(() => bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"depth":0}' })).toThrow(/depth/)
    expect(() => bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"samples":1.5}' })).toThrow(/samples/)
    expect(() => bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"innerSamples":"2"}' })).toThrow(/innerSamples/)
    expect(() => bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"statusTerms":"yes"}' })).toThrow(/statusTerms/)
    expect(() => bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"moveData":{}}' })).toThrow(/moveData/)
  })

  it('(l) accepts preserveSlot null as no preserve', () => {
    const out = bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"preserveSlot":null}' })
    expect(out.expectimax).toEqual({ ...DEFAULT_EXPECTIMAX, preserveSlot: null })
  })

  it('(m) a valid override is echoed in the bridge start reply', () => {
    const prevExp = process.env.CBRIDGE_EXPECTIMAX
    try {
      const expectimax = {
        depth: 2,
        samples: 3,
        innerSamples: 1,
        switchMargin: 0.1,
        statusTerms: false,
        preserveSlot: 4,
        preserveWeight: 0.5,
      }
      process.env.CBRIDGE_EXPECTIMAX = JSON.stringify(expectimax)
      const game = createCBridgeGame({ data, fight: fight4, config: 'expectimax', seed: 1, baseSpecies })
      // cEngineBridgeServer's start reply emits `expectimax: game.expectimax`.
      expect(game.expectimax).toEqual(expectimax)
      expect(JSON.parse(JSON.stringify(game.expectimax))).toEqual(expectimax)
    } finally {
      if (prevExp === undefined) delete process.env.CBRIDGE_EXPECTIMAX
      else process.env.CBRIDGE_EXPECTIMAX = prevExp
    }
  })

  it('(n) preserveWeight 0 means no preserve: replacement matches the no-preserve result', () => {
    const setup = buildFightSetup(data, fight4)
    // A fresh session per call: getMostSuitableMonToSwitchInto rolls state.rng
    // (getBestMonBatonPass, aiSwitching.ts:156), so sharing a state would make
    // the comparison depend on call order.
    const newSession = (): ReturnType<typeof createSession> => {
      const session = createSession({
        data,
        playerParty: setup.party,
        opponentTrainer: setup.trainer,
        tier: setup.tier,
        rng: createRandomSource(1),
        leadIndex: setup.leadIndex,
        inverseBattle: setup.fightSpec.inverseBattle,
        battleEvents: setup.fightSpec.battleEvents,
        startFieldEffects: setup.fightSpec.startFieldEffects,
        format: setup.fightSpec.format,
      })
      // Faint the active mon so a forced replacement is needed.
      const active = session.state.battlers[0]!
      active.mon.hp = 0
      session.state.sides[0].party[active.partyIndex]!.hp = 0
      return session
    }

    const noPreserve = createHeuristicPlayerReplacement(data, setup.fightSpec.inverseBattle)
    const baselineSlot = noPreserve(newSession().state, 0)
    expect(baselineSlot).toBeGreaterThanOrEqual(0)
    expect(baselineSlot).toBeLessThan(setup.party.length)

    // A real weight holds the slot back; weight 0 must not.
    const withWeight = createHeuristicPlayerReplacement(data, setup.fightSpec.inverseBattle, baselineSlot, 1)
    expect(withWeight(newSession().state, 0)).not.toBe(baselineSlot)

    const zeroWeight = createHeuristicPlayerReplacement(data, setup.fightSpec.inverseBattle, baselineSlot, 0)
    expect(zeroWeight(newSession().state, 0)).toBe(noPreserve(newSession().state, 0))
  })

  it('(o) rejects a numeric preserveSlot given without a preserveWeight', () => {
    expect(() => bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"preserveSlot":3}' })).toThrow(/preserveSlot/)
    // null is still a valid "no preserve" on its own.
    expect(bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"preserveSlot":null}' }).expectimax).toEqual({
      ...DEFAULT_EXPECTIMAX,
      preserveSlot: null,
    })
    // Weight 0 is an explicit "no preserve" and is accepted alongside a slot.
    expect(
      bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"preserveSlot":3,"preserveWeight":0}' }).expectimax,
    ).toEqual({ ...DEFAULT_EXPECTIMAX, preserveSlot: 3, preserveWeight: 0 })
  })

  it('(p) rejects a negative preserveWeight or switchMargin', () => {
    expect(() => bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"preserveWeight":-1}' })).toThrow(/preserveWeight/)
    expect(() =>
      bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"preserveSlot":3,"preserveWeight":-0.5}' }),
    ).toThrow(/preserveWeight/)
    expect(() => bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: '{"switchMargin":-0.01}' })).toThrow(/switchMargin/)
  })

  it('(q) the start reply echoes null for ga and role', () => {
    const setup = buildFightSetup(data, fight4)
    const genome = handTaggedGenome(setup)
    const prevExp = process.env.CBRIDGE_EXPECTIMAX
    try {
      process.env.CBRIDGE_EXPECTIMAX = '{"depth":2}'
      const role = createCBridgeGame({ data, fight: fight4, config: 'role', seed: 1, baseSpecies })
      expect(role.expectimax).toBeNull()
      const ga = createCBridgeGame({ data, fight: fight4, config: 'ga', genome, seed: 1, baseSpecies })
      expect(ga.expectimax).toBeNull()
    } finally {
      if (prevExp === undefined) delete process.env.CBRIDGE_EXPECTIMAX
      else process.env.CBRIDGE_EXPECTIMAX = prevExp
    }
  })

  it('(r) the trial runner depth-2 options pass validation', () => {
    // runTrial's d2Configs always sends both keys (trialSolve.ts:1212-1220).
    const options = { ...DEPTH2_OPTIONS, preserveSlot: 3, preserveWeight: 1 }
    const out = bridgeOverridesFromEnv({ CBRIDGE_EXPECTIMAX: JSON.stringify(options) })
    expect(out.expectimax).toEqual(options)
  })
})
