/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { PARTY_SIZE } from './constants'
import { buildPlayerParty, type PlayerMonSpec } from './driver/buildParty'
import { bridgeOverridesFromEnv } from './driver/cEngineBridge'
import {
  DEFAULT_EXPECTIMAX,
  createHeuristicPlayerReplacement,
  evaluateState,
  playExpectimaxBattle,
  positionScore,
  statusScore,
} from './driver/expectimax'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildFightSetup, type PolicyComparisonFixture } from './driver/policyComparison'
import { cloneSession, createSession, type BattleSession } from './driver/session'
import { createRandomSource } from './rng'

const REPO = resolve(import.meta.dirname, '../../../../')
const fixture = JSON.parse(
  readFileSync(resolve(REPO, 'docs/battle-sim/role-policy-test-fights.json'), 'utf8'),
) as PolicyComparisonFixture
const data = loadSimData()
const fight4 = fixture.fights[4]!

const PLAYER_TEAM: PlayerMonSpec[] = [
  { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_BODY_SLAM'] },
  { species: 'SPECIES_AGGRON', level: 50, moves: ['MOVE_IRON_HEAD'] },
  { species: 'SPECIES_MACHAMP', level: 50, moves: ['MOVE_BODY_SLAM'] },
  { species: 'SPECIES_SWAMPERT', level: 50, moves: ['MOVE_EARTHQUAKE'] },
]

const FOE_MON: TrainerMonData = {
  species: 'SPECIES_GENGAR',
  item: 'ITEM_NONE',
  nature: 'NATURE_TIMID',
  ability: 'ABILITY_LEVITATE',
  evs: { hp: 0, atk: 0, def: 0, spatk: 252, spdef: 0, spe: 252 },
  moves: ['MOVE_SHADOW_BALL'],
  ironPill: false,
  hiddenPowerType: 'TYPE_NORMAL',
}

const OPPONENT: TrainerData = {
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: { ace: [FOE_MON], elite: [FOE_MON], hell: [FOE_MON] },
}

function makeSession(seed = 1, leadIndex = 0): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(PLAYER_TEAM, 50, data),
    opponentTrainer: OPPONENT,
    rng: createRandomSource(seed),
    leadIndex,
  })
}

describe('trb: preserve one party member in the expectimax player', () => {
  it('(a) unset preserveSlot and preserveWeight: 0 leave evaluateState and replacement unchanged', () => {
    const s1 = makeSession(1)
    const s2 = makeSession(2)
    s2.state.battlers[0]!.mon.hp = Math.floor(s2.state.battlers[0]!.mon.maxHp / 2)
    s2.state.sides[0].party[2]!.hp = Math.floor(s2.state.sides[0].party[2]!.maxHp / 3)

    for (const s of [s1, s2]) {
      const baseline = positionScore(s.state) + statusScore(s.state, (id) => data.dataContext.move(id), data.dataContext)
      const baseOpts = {
        ...DEFAULT_EXPECTIMAX,
        moveData: (id: string) => data.dataContext.move(id),
        dataContext: data.dataContext,
      }
      expect(evaluateState(s.state, baseOpts)).toBe(baseline)
      expect(evaluateState(s.state, { ...baseOpts, preserveSlot: null, preserveWeight: 1 })).toBe(baseline)
      expect(evaluateState(s.state, { ...baseOpts, preserveSlot: 2, preserveWeight: 0 })).toBe(baseline)
      expect(evaluateState(s.state, { ...baseOpts, preserveSlot: 2, preserveWeight: -1 })).toBe(baseline)
    }

    const sRep = makeSession(3)
    sRep.state.battlers[0]!.mon.hp = 0
    sRep.state.sides[0].party[0]!.hp = 0
    const baseReplacer = createHeuristicPlayerReplacement(data, false)
    const zeroReplacer = createHeuristicPlayerReplacement(data, false, null)
    const expectedSlot = baseReplacer(sRep.state, 0)
    expect(expectedSlot).toBeGreaterThanOrEqual(1)
    expect(expectedSlot).toBeLessThan(4)
    expect(zeroReplacer(sRep.state, 0)).toBe(expectedSlot)
  })

  it('(b) preserveSlot + preserveWeight: 1 adds 1 + HP fraction when alive, reading live active HP', () => {
    const baseOpts = {
      ...DEFAULT_EXPECTIMAX,
      statusTerms: false,
      moveData: (id: string) => data.dataContext.move(id),
      dataContext: data.dataContext,
    }

    // Reserve member k = 2 at partial HP vs fainted.
    const k = 2
    const aliveSession = makeSession(4)
    const maxHp = aliveSession.state.sides[0].party[k]!.maxHp
    const partialHp = Math.floor(maxHp * 0.6)
    aliveSession.state.sides[0].party[k]!.hp = partialHp
    const expectedFrac = partialHp / maxHp

    const faintedSession = cloneSession(aliveSession, 4)
    faintedSession.state.sides[0].party[k]!.hp = 0

    const aliveBase = evaluateState(aliveSession.state, baseOpts)
    const alivePreserved = evaluateState(aliveSession.state, { ...baseOpts, preserveSlot: k, preserveWeight: 1 })
    const faintedBase = evaluateState(faintedSession.state, baseOpts)
    const faintedPreserved = evaluateState(faintedSession.state, { ...baseOpts, preserveSlot: k, preserveWeight: 1 })

    expect(alivePreserved - aliveBase).toBeCloseTo(1 + expectedFrac, 10)
    expect(faintedPreserved - faintedBase).toBe(0)
    expect(alivePreserved - faintedPreserved - (aliveBase - faintedBase)).toBeCloseTo(1 + expectedFrac, 10)

    // Active member (slot 0): party slot HP is stale (still full), live HP is on battler 0.
    const activeSession = makeSession(5)
    const activeMax = activeSession.state.battlers[0]!.mon.maxHp
    const activeLiveHp = Math.floor(activeMax * 0.4)
    activeSession.state.battlers[0]!.mon.hp = activeLiveHp
    expect(activeSession.state.sides[0].party[0]!.hp).toBe(activeMax)

    const activeBase = evaluateState(activeSession.state, baseOpts)
    const activePreserved = evaluateState(activeSession.state, { ...baseOpts, preserveSlot: 0, preserveWeight: 1 })
    expect(activePreserved - activeBase).toBeCloseTo(1 + activeLiveHp / activeMax, 10)
  })

  it('(c) replacement skips preserveSlot while another live mon exists, picks it last, and always restores HP', () => {
    const s = makeSession(6)
    // Faint active slot 0 so a forced replacement is needed.
    s.state.battlers[0]!.mon.hp = 0
    s.state.sides[0].party[0]!.hp = 0

    const baselineSlot = createHeuristicPlayerReplacement(data, false)(s.state, 0)
    expect(baselineSlot).toBeGreaterThanOrEqual(1)
    expect(baselineSlot).toBeLessThan(4)

    // Preserve whatever slot the baseline heuristic would have picked first.
    const preserveSlot = baselineSlot
    const originalHp = s.state.sides[0].party[preserveSlot]!.hp
    expect(originalHp).toBeGreaterThan(0)

    const preserveReplacer = createHeuristicPlayerReplacement(data, false, preserveSlot, 1)
    const pickedWithOthers = preserveReplacer(s.state, 0)
    expect(pickedWithOthers).not.toBe(preserveSlot)
    expect(pickedWithOthers).not.toBe(PARTY_SIZE)
    expect(s.state.sides[0].party[pickedWithOthers]!.hp).toBeGreaterThan(0)
    expect(s.state.sides[0].party[preserveSlot]!.hp).toBe(originalHp)

    // Faint every other reserve mon so preserveSlot is the last live mon.
    for (let i = 1; i < s.state.sides[0].party.length; i++) {
      if (i !== preserveSlot && s.state.sides[0].party[i]) {
        s.state.sides[0].party[i]!.hp = 0
      }
    }
    const pickedLast = preserveReplacer(s.state, 0)
    expect(pickedLast).toBe(preserveSlot)
    expect(s.state.sides[0].party[preserveSlot]!.hp).toBe(originalHp)

    // Force getMostSuitableMonToSwitchInto to throw by passing a battlerId with no battler.
    expect(() => preserveReplacer(s.state, 2)).toThrow()
    expect(s.state.sides[0].party[preserveSlot]!.hp).toBe(originalHp)
  })

  it('(d) playExpectimaxBattle smoke test on fixture entry 4 with preserveSlot and preserveWeight: 1', () => {
    const setup = buildFightSetup(data, fight4)
    const preserveSlot = setup.leadIndex === 0 ? 1 : 0
    const result = playExpectimaxBattle({
      data,
      playerParty: setup.party,
      opponentTrainer: setup.trainer,
      tier: setup.tier,
      seed: 1,
      leadIndex: setup.leadIndex,
      maxTurns: 200,
      inverseBattle: setup.fightSpec.inverseBattle,
      battleEvents: setup.fightSpec.battleEvents,
      format: setup.fightSpec.format,
      startFieldEffects: setup.fightSpec.startFieldEffects,
      expectimax: {
        ...DEFAULT_EXPECTIMAX,
        preserveSlot,
        preserveWeight: 1,
      },
    })
    expect(['WON', 'LOST', 'DREW']).toContain(result.outcome)
    expect(result.turns).toBeGreaterThan(0)
    expect(result.turns).toBeLessThanOrEqual(200)
  })

  it('(e) bridgeOverridesFromEnv parses preserveSlot and preserveWeight from CBRIDGE_EXPECTIMAX', () => {
    const prevExp = process.env.CBRIDGE_EXPECTIMAX
    try {
      process.env.CBRIDGE_EXPECTIMAX = '{"preserveSlot":4,"preserveWeight":1}'
      const out = bridgeOverridesFromEnv(process.env)
      expect(out.expectimax.preserveSlot).toBe(4)
      expect(out.expectimax.preserveWeight).toBe(1)
      expect(out.expectimax).toEqual({
        ...DEFAULT_EXPECTIMAX,
        preserveSlot: 4,
        preserveWeight: 1,
      })
    } finally {
      if (prevExp === undefined) delete process.env.CBRIDGE_EXPECTIMAX
      else process.env.CBRIDGE_EXPECTIMAX = prevExp
    }
  })
})
