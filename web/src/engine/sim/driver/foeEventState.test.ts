/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import type { BattleEventEntry, BattleState } from '../state'
import {
  DEFAULT_STAT_STAGE,
  MAX_STAT_STAGE,
  STAT_ACC,
  STAT_ATK,
  STAT_DEF,
  STAT_SPATK,
  STAT_SPDEF,
  STAT_SPEED,
} from '../constants'
import { buildPlayerParty, type PlayerMonSpec } from './buildParty'
import { withFoeLeadBoosts, withSteadyStages } from './foeEventState'
import { loadSimData } from './loadSimData'
import {
  EMPTY_MODIFIER,
  buildFoeWithOptionalMega,
  isDamagingMove,
  resolveFightContext,
  scoreFoeWithState,
  scoreFoesForSpec,
  setupSpecFight,
  type FightContext,
  type FoeMatchupEntry,
} from './setFightScoring'
import { EV_TEMPLATES } from './solver'

const data = loadSimData()

const SPEC: PlayerMonSpec = {
  species: 'SPECIES_AZUMARILL',
  ability: 'ABILITY_HUGE_POWER',
  nature: 'NATURE_ADAMANT',
  evs: EV_TEMPLATES.atkSpe,
  item: 'ITEM_LIFE_ORB',
  moves: ['MOVE_LIQUIDATION', 'MOVE_SURF', 'MOVE_AQUA_JET', 'MOVE_PLAY_ROUGH'],
}

/** Same loop `scoreFoesForSpec` runs, against a caller-supplied fight context. */
function tableForFight(fight: FightContext, spec: PlayerMonSpec): FoeMatchupEntry[] {
  const { party, session } = setupSpecFight(data, fight, spec, false)
  const damaging = spec.moves.filter((m): m is string => Boolean(m && isDamagingMove(data, m)))
  const foeParty = session.state.sides[1].party
  const entries: FoeMatchupEntry[] = []
  for (let j = 0; j < foeParty.length; j++) {
    const s = buildFoeWithOptionalMega(data, session.state, party[0]!, foeParty[j]!, j, EMPTY_MODIFIER)
    entries.push(scoreFoeWithState(data, s, fight.fightSpec.inverseBattle, damaging))
  }
  return entries
}

function foeStatesForFight(fight: FightContext, spec: PlayerMonSpec): BattleState[] {
  const { party, session } = setupSpecFight(data, fight, spec, false)
  const foeParty = session.state.sides[1].party
  const states: BattleState[] = []
  for (let j = 0; j < foeParty.length; j++) {
    states.push(buildFoeWithOptionalMega(data, session.state, party[0]!, foeParty[j]!, j, EMPTY_MODIFIER))
  }
  return states
}

describe('pl1222f: set builder scores the foe lead with its gym posture boost', () => {
  it('TRAINER_BRAWLY_1 (POSTURE_OFFENSE): the lead has extraAttackLevel 4, every other foe 0', () => {
    const fight = resolveFightContext(data, 'TRAINER_BRAWLY_1')
    expect(fight.fightSpec.battleEvents.some((e) => e.event === 'BATTLE_EVENT_POSTURE_OFFENSE')).toBe(true)
    const { session } = setupSpecFight(data, fight, SPEC, false)
    expect(session.state.battlers[1]!.volatiles.extraAttackLevel).toBe(4)

    const states = foeStatesForFight(fight, SPEC)
    expect(states.length).toBeGreaterThan(1)
    expect(states[0]!.battlers[1]!.volatiles.extraAttackLevel).toBe(4)
    for (let j = 1; j < states.length; j++) {
      expect(states[j]!.battlers[1]!.volatiles.extraAttackLevel).toBe(0)
    }
    // Negative case: the other four extra levels stay 0 everywhere.
    for (const state of states) {
      expect(state.battlers[1]!.volatiles.extraDefenseLevel).toBe(0)
      expect(state.battlers[1]!.volatiles.extraSpAttackLevel).toBe(0)
      expect(state.battlers[1]!.volatiles.extraSpDefenseLevel).toBe(0)
      expect(state.battlers[1]!.volatiles.extraSpeedLevel).toBe(0)
    }

    const table = scoreFoesForSpec(data, 'TRAINER_BRAWLY_1', SPEC)
    expect(table).toHaveLength(states.length)
  })

  it('TRAINER_WINONA_1 (POSTURE_DEFENSE + POSTURE_SPDEF): lead takes less damage, other five foes unchanged', () => {
    const real = scoreFoesForSpec(data, 'TRAINER_WINONA_1', SPEC)
    expect(real).toHaveLength(6)

    const fight = resolveFightContext(data, 'TRAINER_WINONA_1')
    const strippedFight: FightContext = {
      ...fight,
      fightSpec: {
        ...fight.fightSpec,
        battleEvents: fight.fightSpec.battleEvents.filter(
          (e) => e.event !== 'BATTLE_EVENT_POSTURE_DEFENSE' && e.event !== 'BATTLE_EVENT_POSTURE_SPDEF',
        ),
      },
    }
    const stripped = tableForFight(strippedFight, SPEC)
    expect(stripped).toHaveLength(6)

    const realLead = real[0]!.moves['MOVE_LIQUIDATION']!.maxPct
    const strippedLead = stripped[0]!.moves['MOVE_LIQUIDATION']!.maxPct
    expect(realLead).toBeGreaterThan(0)
    expect(realLead).toBeLessThan(strippedLead)

    // Negative case: the five non-lead entries are deep-equal.
    for (let j = 1; j < 6; j++) {
      expect(stripped[j]).toEqual(real[j])
    }
  })

  it('a fight without posture events returns the same state object from withFoeLeadBoosts', () => {
    const fight = resolveFightContext(data, 'TRAINER_SIDNEY')
    const { party, session } = setupSpecFight(data, fight, SPEC, false)
    const foeParty = session.state.sides[1].party
    const state = buildFoeWithOptionalMega(data, session.state, party[0]!, foeParty[0]!, 0, EMPTY_MODIFIER)
    expect(withFoeLeadBoosts(state, session.state, 0)).toBe(state)
  })

  it('withFoeLeadBoosts copies the lead levels without mutating either input and ignores non-lead indices', () => {
    const fight = resolveFightContext(data, 'TRAINER_WINONA_1')
    const { party, session } = setupSpecFight(data, fight, SPEC, false)
    const foeParty = session.state.sides[1].party
    const baseLead = session.state.battlers[1]!
    const before = { ...baseLead.volatiles }
    const built = buildFoeWithOptionalMega(data, session.state, party[0]!, foeParty[0]!, 0, EMPTY_MODIFIER)
    const lead = built.battlers[1]!
    const plain: BattleState = {
      ...built,
      battlers: built.battlers.map((b) =>
        b === lead
          ? {
              ...b,
              volatiles: {
                ...b.volatiles,
                extraAttackLevel: 0,
                extraDefenseLevel: 0,
                extraSpAttackLevel: 0,
                extraSpDefenseLevel: 0,
                extraSpeedLevel: 0,
              },
            }
          : b,
      ),
    }
    const boosted = withFoeLeadBoosts(plain, session.state, 0)
    expect(boosted).not.toBe(plain)
    expect(boosted.battlers[1]!.volatiles.extraDefenseLevel).toBe(4)
    expect(boosted.battlers[1]!.volatiles.extraSpDefenseLevel).toBe(4)
    expect(plain.battlers[1]!.volatiles.extraDefenseLevel).toBe(0)
    // Base state untouched.
    expect(baseLead.volatiles).toEqual(before)

    // Non-lead index: same object back.
    expect(withFoeLeadBoosts(plain, session.state, 1)).toBe(plain)
  })
})

function battleEvents(ids: string[]): BattleEventEntry[] {
  return ids.map((id) => ({ id, data0: 0, data1: 0 }))
}

function expectStages(stages: number[], raised: readonly number[]): void {
  expect(stages).toHaveLength(8)
  for (let i = 0; i < 8; i++) {
    expect(stages[i]).toBe(raised.includes(i) ? DEFAULT_STAT_STAGE + 1 : DEFAULT_STAT_STAGE)
  }
}

describe('pl1222h: set builder scores foes one stage up in a gym steady stat', () => {
  it('withSteadyStages raises each STEADY stat by one, ignores STEADY_CRIT, and never mutates its input', () => {
    const fight = resolveFightContext(data, 'TRAINER_SIDNEY')
    const { session } = setupSpecFight(data, fight, SPEC, false)
    const state = session.state
    const before = state.battlers[1]!.mon.statStages.slice()

    const boosted = withSteadyStages(
      state,
      battleEvents([
        'BATTLE_EVENT_STEADY_OFFENSE',
        'BATTLE_EVENT_STEADY_DEFENSE',
        'BATTLE_EVENT_STEADY_SPECIAL',
        'BATTLE_EVENT_STEADY_SPDEF',
        'BATTLE_EVENT_STEADY_SPEED',
        'BATTLE_EVENT_STEADY_ACCURACY',
        'BATTLE_EVENT_STEADY_CRIT',
        'BATTLE_EVENT_TENSE_BATTLE',
      ]),
    )
    expect(boosted).not.toBe(state)
    expectStages(boosted.battlers[1]!.mon.statStages, [STAT_ATK, STAT_DEF, STAT_SPATK, STAT_SPDEF, STAT_SPEED, STAT_ACC])
    // The evasion slot (7) and every stat without a STEADY event stay at default.
    expect(boosted.battlers[1]!.mon.statStages[0]).toBe(DEFAULT_STAT_STAGE)
    expect(boosted.battlers[1]!.mon.statStages[7]).toBe(DEFAULT_STAT_STAGE)
    // Input untouched.
    expect(state.battlers[1]!.mon.statStages).toEqual(before)

    // Negative cases: STEADY_CRIT only, and an unrelated event, change nothing and return the same state.
    expect(withSteadyStages(state, battleEvents(['BATTLE_EVENT_STEADY_CRIT']))).toBe(state)
    expect(withSteadyStages(state, battleEvents(['BATTLE_EVENT_TENSE_BATTLE']))).toBe(state)
    expect(withSteadyStages(state, [])).toBe(state)
  })

  it('withSteadyStages caps at MAX_STAT_STAGE and returns the state itself when already capped', () => {
    const fight = resolveFightContext(data, 'TRAINER_SIDNEY')
    const { session } = setupSpecFight(data, fight, SPEC, false)
    const state = session.state
    const foil = { ...state.battlers[1]!.mon, statStages: state.battlers[1]!.mon.statStages.slice() }
    foil.statStages[STAT_SPEED] = MAX_STAT_STAGE - 1
    const nearCap: BattleState = {
      ...state,
      battlers: state.battlers.map((b, i) => (i === 1 ? { ...b!, mon: foil } : b)),
    }
    const capped = withSteadyStages(
      nearCap,
      battleEvents(['BATTLE_EVENT_STEADY_SPEED', 'BATTLE_EVENT_STEADY_SPEED']),
    )
    expect(capped.battlers[1]!.mon.statStages[STAT_SPEED]).toBe(MAX_STAT_STAGE)

    const atCapMon = { ...foil, statStages: foil.statStages.slice() }
    atCapMon.statStages[STAT_SPEED] = MAX_STAT_STAGE
    const atCap: BattleState = {
      ...state,
      battlers: state.battlers.map((b, i) => (i === 1 ? { ...b!, mon: atCapMon } : b)),
    }
    expect(withSteadyStages(atCap, battleEvents(['BATTLE_EVENT_STEADY_SPEED']))).toBe(atCap)
    // Input near the cap untouched.
    expect(nearCap.battlers[1]!.mon.statStages[STAT_SPEED]).toBe(MAX_STAT_STAGE - 1)
  })

  it('TRAINER_WATTSON_1 (STEADY_SPEED): every foe state has speed one stage up and other stages at default', () => {
    const fight = resolveFightContext(data, 'TRAINER_WATTSON_1')
    expect(fight.fightSpec.battleEvents.filter((e) => e.event === 'BATTLE_EVENT_STEADY_SPEED')).toHaveLength(1)
    const { session } = setupSpecFight(data, fight, SPEC, false)
    // STEADY events stay registered after turn 0; the set builder reads them from baseState.battleEvents.
    expect(session.state.battleEvents.some((e) => e.id === 'BATTLE_EVENT_STEADY_SPEED')).toBe(true)

    const states = foeStatesForFight(fight, SPEC)
    expect(states.length).toBeGreaterThan(1)
    for (const state of states) {
      expectStages(state.battlers[1]!.mon.statStages, [STAT_SPEED])
    }
  })

  it('TRAINER_FLANNERY_1 (STEADY_SPECIAL + STEADY_ACCURACY): foes have special attack and accuracy one stage up', () => {
    const fight = resolveFightContext(data, 'TRAINER_FLANNERY_1')
    const events = fight.fightSpec.battleEvents.map((e) => e.event)
    expect(events).toContain('BATTLE_EVENT_STEADY_SPECIAL')
    expect(events).toContain('BATTLE_EVENT_STEADY_ACCURACY')
    const states = foeStatesForFight(fight, SPEC)
    expect(states.length).toBeGreaterThan(1)
    for (const state of states) {
      expectStages(state.battlers[1]!.mon.statStages, [STAT_SPATK, STAT_ACC])
    }
  })

  it('TRAINER_ROXANNE_1 (STEADY_DEFENSE): foes have defence one stage up', () => {
    const fight = resolveFightContext(data, 'TRAINER_ROXANNE_1')
    expect(fight.fightSpec.battleEvents.some((e) => e.event === 'BATTLE_EVENT_STEADY_DEFENSE')).toBe(true)
    const states = foeStatesForFight(fight, SPEC)
    expect(states.length).toBeGreaterThan(1)
    for (const state of states) {
      expectStages(state.battlers[1]!.mon.statStages, [STAT_DEF])
    }
  })

  it('a fight without STEADY events (TRAINER_SIDNEY) returns the same state object from withSteadyStages', () => {
    const fight = resolveFightContext(data, 'TRAINER_SIDNEY')
    const { party, session } = setupSpecFight(data, fight, SPEC, false)
    expect(session.state.battleEvents.some((e) => e.id.startsWith('BATTLE_EVENT_STEADY_'))).toBe(false)
    const foeParty = session.state.sides[1].party
    const state = buildFoeWithOptionalMega(data, session.state, party[0]!, foeParty[0]!, 0, EMPTY_MODIFIER)
    expect(withSteadyStages(state, session.state.battleEvents)).toBe(state)
  })

  it('TRAINER_WATTSON_1: a mon faster than a foe but slower than 1.5x loses the outspeed at +1 speed', () => {
    const fight = resolveFightContext(data, 'TRAINER_WATTSON_1')
    const strippedFight: FightContext = {
      ...fight,
      fightSpec: {
        ...fight.fightSpec,
        battleEvents: fight.fightSpec.battleEvents.filter((e) => e.event !== 'BATTLE_EVENT_STEADY_SPEED'),
      },
    }
    const { session } = setupSpecFight(data, fight, SPEC, false)
    const foeSpeeds = session.state.sides[1].party.map((m) => m.rawStats.spe)

    let candidate: { spec: PlayerMonSpec; foeIndex: number; speed: number; foeSpeed: number } | null = null
    for (const speciesId of Array.from(data.speciesById.keys()).sort()) {
      for (const nature of ['NATURE_JOLLY', 'NATURE_TIMID', 'NATURE_HARDY']) {
        const spec: PlayerMonSpec = {
          species: speciesId,
          level: fight.levelCap,
          nature,
          evs: { spe: 252 },
          ability: null,
          item: null,
          moves: [],
        }
        const speed = buildPlayerParty([spec], fight.levelCap, data, { levelCap: fight.levelCap })[0]!.rawStats.spe
        const foeIndex = foeSpeeds.findIndex((foeSpe) => speed > foeSpe && speed < foeSpe * 1.5)
        if (foeIndex >= 0) {
          candidate = { spec, foeIndex, speed, foeSpeed: foeSpeeds[foeIndex]! }
          break
        }
      }
      if (candidate) break
    }
    if (!candidate) throw new Error('no legal species between a Wattson foe raw speed and 1.5x it')
    expect(candidate.speed).toBeGreaterThan(candidate.foeSpeed)
    expect(candidate.speed).toBeLessThan(candidate.foeSpeed * 1.5)

    const table = scoreFoesForSpec(data, 'TRAINER_WATTSON_1', candidate.spec)
    const stripped = tableForFight(strippedFight, candidate.spec)
    expect(table).toHaveLength(foeSpeeds.length)
    expect(stripped).toHaveLength(foeSpeeds.length)
    expect(table[candidate.foeIndex]!.outspeeds).toBe(false)
    expect(stripped[candidate.foeIndex]!.outspeeds).toBe(true)
  })
})
