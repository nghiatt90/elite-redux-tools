/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  STATUS1_BLEED,
  STATUS1_BURN,
  STATUS1_FROSTBITE,
  STATUS1_NONE,
  STATUS1_PARALYSIS,
  STATUS1_POISON,
  STATUS1_SLEEP,
  STATUS1_TOXIC_POISON,
} from '../constants'
import { createRandomSource } from '../rng'
import { benchOrders, benchStatusBySlot, statusGroups } from './benchStatus'
import { fightSpecFor } from './fightSpec'
import { loadSimData } from './loadSimData'
import { buildFightSetup, type PolicyComparisonFixture } from './policyComparison'
import { createSession } from './session'

const FIXTURE_PATH = resolve(
  import.meta.dirname,
  '../../../../../docs/battle-sim/role-policy-test-fights.json',
)
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as PolicyComparisonFixture
const data = loadSimData()

describe('statusGroups', () => {
  it('returns the status events in registration order with their C status constants', () => {
    expect(statusGroups(fightSpecFor(data, 'TRAINER_FLANNERY_1'))).toEqual([
      { event: 'BATTLE_EVENT_LAST_TOXIC', status: STATUS1_TOXIC_POISON, count: 2 },
      { event: 'BATTLE_EVENT_LAST_BURNED', status: STATUS1_BURN, count: 2 },
    ])
    expect(statusGroups(fightSpecFor(data, 'TRAINER_WATTSON_1'))).toEqual([
      { event: 'BATTLE_EVENT_LAST_BURNED', status: STATUS1_BURN, count: 3 },
    ])
    expect(statusGroups(fightSpecFor(data, 'TRAINER_WINONA_1'))).toEqual([
      { event: 'BATTLE_EVENT_LAST_FROSTBITE', status: STATUS1_FROSTBITE, count: 4 },
    ])
    expect(statusGroups(fightSpecFor(data, 'TRAINER_ROXANNE_1'))).toEqual([
      { event: 'BATTLE_EVENT_LAST_BLEED', status: STATUS1_BLEED, count: 2 },
    ])
    expect(statusGroups(fightSpecFor(data, 'TRAINER_TATE_AND_LIZA_1'))).toEqual([
      { event: 'BATTLE_EVENT_LAST_SLEEP', status: STATUS1_SLEEP, count: 1 },
    ])
  })

  it('maps every LAST status event to its status constant', () => {
    const base = fightSpecFor(data, 'TRAINER_NORMAN_1')
    const all: typeof base = {
      ...base,
      battleEvents: [
        { event: 'BATTLE_EVENT_LAST_PARALYZED', data0: 1, data1: null },
        { event: 'BATTLE_EVENT_LAST_BURNED', data0: 1, data1: null },
        { event: 'BATTLE_EVENT_LAST_SLEEP', data0: 1, data1: null },
        { event: 'BATTLE_EVENT_LAST_FROSTBITE', data0: 1, data1: null },
        { event: 'BATTLE_EVENT_LAST_BLEED', data0: 1, data1: null },
        { event: 'BATTLE_EVENT_LAST_POISONED', data0: 1, data1: null },
        { event: 'BATTLE_EVENT_LAST_TOXIC', data0: 1, data1: null },
      ],
    }
    expect(statusGroups(all).map((group) => group.status)).toEqual([
      STATUS1_PARALYSIS,
      STATUS1_BURN,
      STATUS1_SLEEP,
      STATUS1_FROSTBITE,
      STATUS1_BLEED,
      STATUS1_POISON,
      STATUS1_TOXIC_POISON,
    ])
  })

  it('treats data0 of 0 or null as 1 and ignores LAST_STAND events', () => {
    const base = fightSpecFor(data, 'TRAINER_NORMAN_1')
    const spec: typeof base = {
      ...base,
      battleEvents: [
        { event: 'BATTLE_EVENT_LAST_SLEEP', data0: null, data1: null },
        { event: 'BATTLE_EVENT_LAST_POISONED', data0: 0, data1: null },
        { event: 'BATTLE_EVENT_LAST_STAND', data0: 5, data1: 5 },
        { event: 'BATTLE_EVENT_LAST_STAND_STAGES', data0: 5, data1: 2 },
      ],
    }
    expect(statusGroups(spec)).toEqual([
      { event: 'BATTLE_EVENT_LAST_SLEEP', status: STATUS1_SLEEP, count: 1 },
      { event: 'BATTLE_EVENT_LAST_POISONED', status: STATUS1_POISON, count: 1 },
    ])
    // Negative: Norman's real fight only registers LAST_STAND, so no status groups.
    expect(statusGroups(fightSpecFor(data, 'TRAINER_NORMAN_1'))).toEqual([])
  })
})

describe('benchStatusBySlot', () => {
  it('matches the C rule for Flannery with leads 3 and 5 (team of 6)', () => {
    const flannery = fightSpecFor(data, 'TRAINER_FLANNERY_1')
    expect(benchStatusBySlot(flannery, 6, 3)).toEqual([
      STATUS1_NONE,
      STATUS1_BURN,
      STATUS1_BURN,
      STATUS1_NONE,
      STATUS1_TOXIC_POISON,
      STATUS1_TOXIC_POISON,
    ])
    expect(benchStatusBySlot(flannery, 6, 5)).toEqual([
      STATUS1_NONE,
      STATUS1_BURN,
      STATUS1_BURN,
      STATUS1_TOXIC_POISON,
      STATUS1_TOXIC_POISON,
      STATUS1_NONE,
    ])
    // Lead 0: toxic takes 5 and 4, burn takes 3 and 2, slot 1 untouched.
    expect(benchStatusBySlot(flannery, 6, 0)).toEqual([
      STATUS1_NONE,
      STATUS1_NONE,
      STATUS1_BURN,
      STATUS1_BURN,
      STATUS1_TOXIC_POISON,
      STATUS1_TOXIC_POISON,
    ])
  })

  it('does not let a later event overwrite an earlier one and ignores LAST_STAND', () => {
    // Roxanne registers LAST_STAND then LAST_BLEED: only the bleed is a status.
    expect(benchStatusBySlot(fightSpecFor(data, 'TRAINER_ROXANNE_1'), 6, 0)).toEqual([
      STATUS1_NONE,
      STATUS1_NONE,
      STATUS1_NONE,
      STATUS1_NONE,
      STATUS1_BLEED,
      STATUS1_BLEED,
    ])
    // Negative: no status event leaves every slot including the bench clear.
    expect(benchStatusBySlot(fightSpecFor(data, 'TRAINER_NORMAN_1'), 6, 0)).toEqual([
      STATUS1_NONE,
      STATUS1_NONE,
      STATUS1_NONE,
      STATUS1_NONE,
      STATUS1_NONE,
      STATUS1_NONE,
    ])
  })

  it('stops when the bench runs out instead of overflowing or overwriting', () => {
    const base = fightSpecFor(data, 'TRAINER_NORMAN_1')
    const spec: typeof base = {
      ...base,
      battleEvents: [
        { event: 'BATTLE_EVENT_LAST_BURNED', data0: 5, data1: null },
        { event: 'BATTLE_EVENT_LAST_PARALYZED', data0: 2, data1: null },
      ],
    }
    expect(benchStatusBySlot(spec, 4, 1)).toEqual([
      STATUS1_BURN,
      STATUS1_NONE,
      STATUS1_BURN,
      STATUS1_BURN,
    ])
  })
})

describe('benchOrders', () => {
  it('counts distinct assignments for the gym fights', () => {
    expect(benchOrders(fightSpecFor(data, 'TRAINER_FLANNERY_1'), 6, 0)).toHaveLength(30)
    // Same count whichever slot leads, because the lead is always one of the
    // two untouched slots in a six-mon team.
    expect(benchOrders(fightSpecFor(data, 'TRAINER_FLANNERY_1'), 6, 3)).toHaveLength(30)
    expect(benchOrders(fightSpecFor(data, 'TRAINER_WATTSON_1'), 6, 0)).toHaveLength(10)
    expect(benchOrders(fightSpecFor(data, 'TRAINER_WINONA_1'), 6, 0)).toHaveLength(5)
    expect(benchOrders(fightSpecFor(data, 'TRAINER_NORMAN_1'), 6, 0)).toHaveLength(1)
  })

  it('puts the current order first, returns permutations, and dedupes equal status assignments', () => {
    for (const [trainer, lead] of [
      ['TRAINER_FLANNERY_1', 3],
      ['TRAINER_WATTSON_1', 0],
      ['TRAINER_WINONA_1', 5],
    ] as const) {
      const spec = fightSpecFor(data, trainer)
      const slotStatus = benchStatusBySlot(spec, 6, lead)
      const orders = benchOrders(spec, 6, lead)
      expect(orders[0]).toEqual([0, 1, 2, 3, 4, 5])
      const vectors = new Set<string>()
      for (const order of orders) {
        expect([...order].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5])
        expect(order[lead]).toBe(lead)
        // order[newSlot] = oldSlot: invert to get the status each old mon gets.
        const statusByMon = Array.from({ length: 6 }, () => STATUS1_NONE)
        for (let slot = 0; slot < order.length; slot++) {
          statusByMon[order[slot]!] = slotStatus[slot]!
        }
        vectors.add(JSON.stringify(statusByMon))
      }
      expect(vectors.size).toBe(orders.length)
    }
  })

  it('negative: a fight with no status event gives only the current order', () => {
    expect(benchOrders(fightSpecFor(data, 'TRAINER_NORMAN_1'), 6, 2)).toEqual([
      [0, 1, 2, 3, 4, 5],
    ])
  })
})

describe('benchStatusBySlot matches a session started with the same lead', () => {
  for (const lead of [0, 3, 5]) {
    it(`Flannery lead ${lead}`, { timeout: 60_000 }, () => {
      const setup = buildFightSetup(data, {
        ...structuredClone(fixture.fights[0]!),
        trainer: 'TRAINER_FLANNERY_1',
        lead,
      })
      const session = createSession({
        data,
        playerParty: setup.party,
        opponentTrainer: setup.trainer,
        tier: setup.tier,
        leadIndex: lead,
        rng: createRandomSource(1),
        format: setup.fightSpec.format,
        inverseBattle: setup.fightSpec.inverseBattle,
        battleEvents: setup.fightSpec.battleEvents,
        startFieldEffects: setup.fightSpec.startFieldEffects,
      })
      const partyStatuses = session.state.sides[0].party.map((mon) => mon.status1)
      expect(partyStatuses).toEqual(
        benchStatusBySlot(setup.fightSpec, setup.party.length, lead),
      )
    })
  }
})
