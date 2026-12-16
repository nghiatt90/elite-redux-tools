import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { baseSpeciesLookup, createCBridgeGame, startLevel } from './cEngineBridge'
import { createBridgeHandler } from './cEngineBridgeServer'
import { loadSimData } from './loadSimData'
import type { PolicyComparisonFixture } from './policyComparison'

const REPO = resolve(import.meta.dirname, '../../../../../')
const defaultFixture = JSON.parse(readFileSync(resolve(REPO, 'docs/battle-sim/role-policy-test-fights.json'), 'utf8')) as PolicyComparisonFixture
const data = loadSimData()
const baseSpecies = baseSpeciesLookup(data)

const SPACE_CENTER_5 = 'TRAINER_GRUNT_SPACE_CENTER_5'
const SPACE_CENTER_6 = 'TRAINER_GRUNT_SPACE_CENTER_6'
const SPACE_CENTER_7 = 'TRAINER_GRUNT_SPACE_CENTER_7'

type StartReply = {
  lead: number
  cOrder: number[]
  team: string[]
  level: number
  expectimax: unknown
  trainer: string
  stages: number
}

function handlerFor(fixture: PolicyComparisonFixture): (q: Record<string, unknown>) => unknown {
  return createBridgeHandler({
    data,
    fixture,
    baseSpecies,
    genomeDir: '/nonexistent-genomes',
    playbookFromEnv: () => {
      throw new Error('playbook not used in this test')
    },
  })
}

describe('cEngineBridgeServer start', () => {
  const sidney = defaultFixture.fights[0]!
  const chainFight = { ...sidney, trainer: SPACE_CENTER_5 }
  const fixture: PolicyComparisonFixture = { source: 'cEngineBridgeServer stage test', fights: [chainFight, sidney] }

  it('stage 1 on a Space Center chain fight returns the second stage trainer and stages: 3', () => {
    const handle = handlerFor(fixture)
    const stage0 = handle({ type: 'start', fight: 0, config: 'role', seed: 7 }) as StartReply
    expect(stage0.trainer).toBe(SPACE_CENTER_5)
    expect(stage0.stages).toBe(3)

    const stage1 = handle({ type: 'start', fight: 0, config: 'role', seed: 8, stage: 1 }) as StartReply
    expect(stage1.trainer).toBe(SPACE_CENTER_6)
    expect(stage1.stages).toBe(3)
    // Same team, lead and cOrder as stage 0.
    expect(stage1.lead).toBe(stage0.lead)
    expect(stage1.cOrder).toEqual(stage0.cOrder)
    expect(stage1.team).toEqual(stage0.team)

    const stage2 = handle({ type: 'start', fight: 0, config: 'role', seed: 9, stage: 2 }) as StartReply
    expect(stage2.trainer).toBe(SPACE_CENTER_7)
    expect(stage2.stages).toBe(3)
    expect(stage2.lead).toBe(stage0.lead)
    expect(stage2.cOrder).toEqual(stage0.cOrder)
    expect(stage2.team).toEqual(stage0.team)

    // An explicit stage 0 matches the default.
    const explicit0 = handle({ type: 'start', fight: 0, config: 'role', seed: 7, stage: 0 }) as StartReply
    expect(explicit0).toEqual(stage0)
  })

  it('rejects a stage outside the chain', () => {
    const handle = handlerFor(fixture)
    expect(() => handle({ type: 'start', fight: 0, config: 'role', seed: 7, stage: 3 })).toThrow(/outside chain of 3 stage/)
    expect(() => handle({ type: 'start', fight: 0, config: 'role', seed: 7, stage: -1 })).toThrow(/outside chain of 3 stage/)
    expect(() => handle({ type: 'start', fight: 0, config: 'role', seed: 7, stage: 1.5 })).toThrow(/outside chain of 3 stage/)
  })

  it('non-chain fight returns stages: 1 and the same lead/team/cOrder as createCBridgeGame', () => {
    const handle = handlerFor(fixture)
    const reply = handle({ type: 'start', fight: 1, config: 'role', seed: 7 }) as StartReply
    expect(reply.stages).toBe(1)
    expect(reply.trainer).toBe(sidney.trainer)
    const baseline = createCBridgeGame({ data, fight: sidney, config: 'role', seed: 7, baseSpecies })
    expect(reply.lead).toBe(baseline.lead)
    expect(reply.cOrder).toEqual(baseline.cOrder)
    expect(reply.team).toEqual(baseline.cOrder.map((i) => sidney.team[i]!.species))
    expect(reply.level).toBe(startLevel(data, sidney))
    expect(reply.expectimax).toBeNull()
  })
})
