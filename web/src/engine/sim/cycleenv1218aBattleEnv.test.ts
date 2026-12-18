/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle env1218a: every fight resolves its real battle environment through
// fightSpecFor, defaulting to zero optional gym trainers beaten (all guarded
// gym events on). Source rows are data/v2.65beta/encounters.json battleEvents;
// the C-side C runner writes them into gBattleEvents/gNbBattleEvents.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { fightSpecFor } from './driver/fightSpec'
import { buildFightSetup, type PolicyComparisonFixture } from './driver/policyComparison'
import { createBridgeHandler } from './driver/cEngineBridgeServer'
import { baseSpeciesLookup } from './driver/cEngineBridge'
import { loadSimData } from './driver/loadSimData'

const data = loadSimData()
const REPO = resolve(import.meta.dirname, '../../../../')
const fixture = JSON.parse(
  readFileSync(resolve(REPO, 'docs/battle-sim/role-policy-test-fights.json'), 'utf8'),
) as PolicyComparisonFixture

const FLANNERY_TRAINERS = [
  'TRAINER_JEFF',
  'TRAINER_JACE',
  'TRAINER_ELI',
  'TRAINER_KEEGAN',
  'TRAINER_COLE',
  'TRAINER_GERALD',
  'TRAINER_AXLE',
  'TRAINER_DANIELLE',
]

const FLANNERY_EVENTS = [
  { event: 'BATTLE_EVENT_STEADY_SPECIAL', data0: null, data1: null },
  { event: 'BATTLE_EVENT_LAST_TOXIC', data0: 2, data1: null },
  { event: 'BATTLE_EVENT_PERMA_HEAL_BLOCK', data0: null, data1: null },
  { event: 'BATTLE_EVENT_STEADY_ACCURACY', data0: null, data1: null },
  { event: 'BATTLE_EVENT_LAST_BURNED', data0: 2, data1: null },
  { event: 'BATTLE_EVENT_POSTURE_DEFENSE', data0: null, data1: null },
  { event: 'BATTLE_EVENT_ONDS_COPY_STATS', data0: null, data1: null },
  { event: 'BATTLE_EVENT_POSTURE_SPECIAL', data0: null, data1: null },
  { event: 'BATTLE_EVENT_TENSE_BATTLE', data0: null, data1: null },
]

const ROXANNE_EVENTS = [
  { event: 'BATTLE_EVENT_LAST_STAND', data0: 5, data1: 5 },
  { event: 'BATTLE_EVENT_LAST_BLEED', data0: 2, data1: null },
  { event: 'BATTLE_EVENT_STEALTH_ROCK', data0: null, data1: null },
  { event: 'BATTLE_EVENT_POSTURE_DEFENSE', data0: null, data1: null },
  { event: 'BATTLE_EVENT_STEADY_DEFENSE', data0: null, data1: null },
  { event: 'BATTLE_EVENT_TENSE_BATTLE', data0: null, data1: null },
]

describe('cycle env1218a: real battle environment defaults to every guarded gym event on', () => {
  it('1. Flannery with empty options has the eight Lavaridge events plus TENSE_BATTLE', () => {
    const spec = fightSpecFor(data, 'TRAINER_FLANNERY_1', {})
    expect(spec.battleEvents).toEqual(FLANNERY_EVENTS)
    expect(spec.battleEvents.filter((e) => e.event === 'BATTLE_EVENT_LAST_TOXIC')[0]!.data0).toBe(2)
    expect(spec.battleEvents.filter((e) => e.event === 'BATTLE_EVENT_LAST_BURNED')[0]!.data0).toBe(2)
    expect(spec.battleEvents).toHaveLength(9)
    expect(spec.skipped).toEqual([])
    expect(fightSpecFor(data, 'TRAINER_FLANNERY_1').battleEvents).toEqual(FLANNERY_EVENTS)
  })

  it('2. Flannery with all eight optional trainers defeated keeps only TENSE_BATTLE', () => {
    const allDefeated = fightSpecFor(data, 'TRAINER_FLANNERY_1', {
      defeated: new Set(FLANNERY_TRAINERS),
    })
    expect(allDefeated.battleEvents).toEqual([
      { event: 'BATTLE_EVENT_TENSE_BATTLE', data0: null, data1: null },
    ])
    expect(allDefeated.battleEvents).toHaveLength(1)
    // Negative: beating one trainer removes only that trainer's event.
    const oneDefeated = fightSpecFor(data, 'TRAINER_FLANNERY_1', {
      defeated: new Set(['TRAINER_JACE']),
    })
    expect(oneDefeated.battleEvents).toHaveLength(8)
    expect(oneDefeated.battleEvents.some((e) => e.event === 'BATTLE_EVENT_LAST_TOXIC')).toBe(false)
    expect(oneDefeated.battleEvents).toContainEqual({
      event: 'BATTLE_EVENT_LAST_BURNED',
      data0: 2,
      data1: null,
    })
  })

  it('3. Roxanne has the five Rustboro events plus TENSE_BATTLE at zero defeated, only TENSE after all three', () => {
    const spec = fightSpecFor(data, 'TRAINER_ROXANNE_1', {})
    expect(spec.battleEvents).toEqual(ROXANNE_EVENTS)
    expect(spec.battleEvents).toHaveLength(6)
    const allDefeated = fightSpecFor(data, 'TRAINER_ROXANNE_1', {
      defeated: new Set(['TRAINER_MARC', 'TRAINER_TOMMY', 'TRAINER_JOSH']),
    })
    expect(allDefeated.battleEvents).toEqual([
      { event: 'BATTLE_EVENT_TENSE_BATTLE', data0: null, data1: null },
    ])
    // Negative: outside-gym trainer still has no battle events.
    expect(fightSpecFor(data, 'TRAINER_WALLACE', {}).battleEvents).toEqual([])
  })

  it('4. Mossdeep count-guarded events are all on at zero defeated, and Juan first fight keeps TENSE_BATTLE', () => {
    const tate = fightSpecFor(data, 'TRAINER_TATE_AND_LIZA_1', {})
    expect(tate.battleEvents).toEqual([
      { event: 'BATTLE_EVENT_LIGHTSCREEN', data0: 5, data1: null },
      { event: 'BATTLE_EVENT_REFLECT', data0: 5, data1: null },
      { event: 'BATTLE_EVENT_LUCKY_CHANT', data0: 5, data1: null },
      { event: 'BATTLE_EVENT_PERMA_WIDE_GUARD', data0: null, data1: null },
      { event: 'BATTLE_EVENT_LAST_SLEEP', data0: 1, data1: null },
      { event: 'BATTLE_EVENT_NO_PROTECT', data0: null, data1: null },
      { event: 'BATTLE_EVENT_TENSE_BATTLE', data0: null, data1: null },
    ])
    expect(tate.skipped).toEqual([])
    expect(tate.inverseBattle).toBe(true)
    expect(tate.startFieldEffects).toEqual([
      { effectType: 'BATTLE_FIELD_EFFECT_ROOM', fieldId: 'STATUS_FIELD_TRICK_ROOM' },
    ])

    const juan1 = fightSpecFor(data, 'TRAINER_JUAN_1', {})
    expect(juan1.battleEvents).toEqual([
      { event: 'BATTLE_EVENT_TENSE_BATTLE', data0: null, data1: null },
    ])
    // Negative: Juan stage 2 starts from Juan_Battle_2, which registers no battle event.
    expect(fightSpecFor(data, 'TRAINER_JUAN_5', { juanStage: 2 }).battleEvents).toEqual([])
  })

  it('5. fixture buffs-off list reaches fightSpecFor and defaults to none', () => {
    const base = fixture.fights[0]!
    const allOn = buildFightSetup(data, { ...base, trainer: 'TRAINER_FLANNERY_1' })
    expect(allOn.fightSpec.battleEvents).toEqual(FLANNERY_EVENTS)
    expect(allOn.defeated).toEqual([])

    const buffsOff = buildFightSetup(data, {
      ...base,
      trainer: 'TRAINER_FLANNERY_1',
      defeated: FLANNERY_TRAINERS,
    })
    expect(buffsOff.fightSpec.battleEvents).toEqual([
      { event: 'BATTLE_EVENT_TENSE_BATTLE', data0: null, data1: null },
    ])
    const alias = buildFightSetup(data, {
      ...base,
      trainer: 'TRAINER_FLANNERY_1',
      buffsOff: ['TRAINER_JEFF'],
    })
    expect(alias.fightSpec.battleEvents).toHaveLength(8)
    expect(alias.fightSpec.battleEvents.some((e) => e.event === 'BATTLE_EVENT_STEADY_SPECIAL')).toBe(false)
  })

  it('6. bridge start reply carries the fight environment for the C runner', () => {
    const flanneryFight = { ...fixture.fights[0]!, trainer: 'TRAINER_FLANNERY_1' }
    const tateFight = { ...fixture.fights[0]!, trainer: 'TRAINER_TATE_AND_LIZA_1' }
    const handle = createBridgeHandler({
      data,
      fixture: { source: 'env1218a', fights: [flanneryFight, tateFight] },
      baseSpecies: baseSpeciesLookup(data),
      genomeDir: '/nonexistent-genomes',
      playbookFromEnv: () => {
        throw new Error('playbook not used')
      },
    })
    const flannery = handle({ type: 'start', fight: 0, config: 'role', seed: 7 }) as Record<string, unknown>
    expect(flannery.battleEvents).toEqual(FLANNERY_EVENTS)
    expect(flannery.startFieldEffects).toEqual([])
    expect(flannery.inverseBattle).toBe(false)
    expect(flannery.double).toBe(false)

    const tate = handle({ type: 'start', fight: 1, config: 'role', seed: 7 }) as Record<string, unknown>
    expect(tate.battleEvents).toHaveLength(7)
    expect(tate.inverseBattle).toBe(true)
    expect(tate.double).toBe(true)
    expect(tate.startFieldEffects).toEqual([
      { effectType: 'BATTLE_FIELD_EFFECT_ROOM', fieldId: 'STATUS_FIELD_TRICK_ROOM' },
    ])
  })
})
