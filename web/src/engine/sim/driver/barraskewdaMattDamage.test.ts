/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// pl1218m: Matt's Barraskewda Wave Crash / Submission hit harder in C than the TS
// prediction (C bridge records g1005 t6 Wave Crash 119 vs Jumpluff, TS 95-112;
// g1001 t6 Submission 53, TS 42-50).
//
// Cause: CalculateStat's STAT_SPEED case starts from GetBattlerTotalSpeedStat
// (src/battle_util.c:7165-7167), which calls GetSpeedFromAbilities and runs its
// ON_ABILITY onStat loop over STAT_SPEED once (src/battle_main.c:4166-4172) before
// returning. CalculateStat then runs its generic ON_ABILITY onStat loop again
// (src/battle_util.c:7171-7178). So Swift Swim's `if (statId == STAT_SPEED &&
// IsBattlerWeatherAffected(battler, WEATHER_RAIN_ANY)) *stat *= 1.5`
// (src/abilities.cc:896-901), which Propeller Tail aliases (src/abilities.cc:10603-10608),
// fires TWICE whenever CalculateStat computes Speed. Speed Force reads Speed through
// CalculateStat's secondary-stat blend (:7196-7200; src/abilities.cc:4557-4561),
// so 20% of Speed is 246 -> 369 -> 553, i.e. floor(553/5) = 110 Attack instead of 73.
//
// Hand-derived at level 60 (Jolly 252 Atk Barraskewda, base 123 Atk / 136 Spe;
// Modest 4 HP / 252 SpA / 252 Spe Jumpluff, base 70 Def):
//   Barraskewda raw Atk 209, raw Spe 246, Def 95; Jumpluff Def 107.
//   Rain temporary is active (the battle-start pass runs Volcanion's Drizzle).
//   Speed with Swift Swim twice: floor(floor(246*1.5)*1.5) = floor(369*1.5) = 553.
//   Speed Force: 209 + floor(553 * 20 / 100) = 209 + 110 = 319.
//   Core damage (both moves power 120): floor((26*120*319/107)/50)+2 = 188.
//   Wave Crash (Water vs Grass/Flying = 0.5, rain 1.5, STAB 1.5, Reckless 1.2
//   [src/abilities.cc:1843-1846 with IsRecklessBoosted :463-467], defender Fluffy
//   contact 0.5 [src/abilities.cc:3025-3032]): max 127, 85% roll 107 -> 119 in [107,127].
//   Submission (Fighting vs Grass/Flying = 0.5, no STAB, Reckless 1.2, Fluffy 0.5):
//   max 56, 85% roll 47 -> 53 in [47,56].
import { describe, expect, it } from 'vitest'

import { WEATHER_RAIN_TEMPORARY } from '../constants'
import { createRandomSource } from '../rng'
import { switchIn } from '../switchIn'
import { turnDamagePredictions } from './damagePred'
import { loadSimData } from './loadSimData'
import { buildFightSetup, type PolicyComparisonFight } from './policyComparison'
import { beginTurn, createSession, groundingFor } from './session'

const data = loadSimData()

const JUMPLUFF_TEAM = [
  {
    species: 'SPECIES_JUMPLUFF',
    ability: 'ABILITY_WIND_RIDER',
    item: 'ITEM_FOCUS_SASH',
    nature: 'NATURE_MODEST',
    evs: { hp: 4, spatk: 252, spe: 252 },
    moves: ['MOVE_LEAF_STORM', 'MOVE_AIR_SLASH', 'MOVE_NASTY_PLOT', 'MOVE_MOONBLAST'],
    role: 'attacker',
  },
]

function mattFight(): PolicyComparisonFight {
  return { trainer: 'TRAINER_MATT', kind: 'attack', lead: 0, levelCap: 60, team: JUMPLUFF_TEAM }
}

/** The C-bridge session builder (buildFightSetup + createSession), with our
 * Jumpluff led and Matt's Barraskewda (elite party slot 4) switched in as the
 * active foe, then the turn-start pass -- the state turnDamagePredictions sees. */
function buildMattSession() {
  const setup = buildFightSetup(data, mattFight())
  const session = createSession({
    data,
    playerParty: setup.party,
    opponentTrainer: setup.trainer,
    tier: setup.tier,
    rng: createRandomSource(1),
    leadIndex: 0,
    inverseBattle: setup.fightSpec.inverseBattle,
    battleEvents: setup.fightSpec.battleEvents,
    startFieldEffects: setup.fightSpec.startFieldEffects,
    format: setup.fightSpec.format,
  })
  const barraskewdaSlot = session.state.sides[1].party.findIndex((p) => p.speciesId === 'SPECIES_BARRASKEWDA')
  expect(barraskewdaSlot).toBeGreaterThanOrEqual(0)
  switchIn(
    session.state,
    1,
    barraskewdaSlot,
    {
      dataContext: data.dataContext,
      grounding: groundingFor(data, session.state),
      hazardTypes: { typeChart: data.typeChart, inverseTypeChart: data.inverseTypeChart, inverseBattle: false },
    },
    [],
  )
  beginTurn(session)
  return session
}

function foeRange(session: ReturnType<typeof buildMattSession>, move: string) {
  const pred = turnDamagePredictions(session)
  expect(pred).not.toBeNull()
  const range = pred!.foe.find((p) => p.move === move)
  expect(range).toBeDefined()
  return range!
}

describe('pl1218m: Matt Barraskewda Wave Crash / Submission vs Jumpluff', () => {
  it('builds the trainer fight with Barraskewda active in rain, Jumpluff as our lead', () => {
    const session = buildMattSession()
    expect(session.state.battlers[0]!.mon.speciesId).toBe('SPECIES_JUMPLUFF')
    expect(session.state.battlers[0]!.mon.level).toBe(60)
    expect(session.state.battlers[1]!.mon.speciesId).toBe('SPECIES_BARRASKEWDA')
    expect(session.state.battlers[1]!.mon.level).toBe(60)
    expect(session.state.battlers[1]!.mon.abilities).toEqual({
      ability: 'ABILITY_PROPELLER_TAIL',
      innates: ['ABILITY_SPEED_BOOST', 'ABILITY_SPEED_FORCE', 'ABILITY_RECKLESS'],
    })
    expect(session.state.field.weather).toBe(WEATHER_RAIN_TEMPORARY)
  })

  it('Wave Crash covers the C hit of 119: Speed onStat applies twice in CalculateStat', () => {
    const session = buildMattSession()
    const range = foeRange(session, 'MOVE_WAVE_CRASH')
    expect(range.min).toBe(107)
    expect(range.max).toBe(127)
    expect(range.min).toBeLessThanOrEqual(119)
    expect(119).toBeLessThanOrEqual(range.max)
  })

  it('Submission covers the C hit of 53', () => {
    const session = buildMattSession()
    const range = foeRange(session, 'MOVE_SUBMISSION')
    expect(range.min).toBe(47)
    expect(range.max).toBe(56)
    expect(range.min).toBeLessThanOrEqual(53)
    expect(53).toBeLessThanOrEqual(range.max)
  })

  it('negative: without Propeller Tail (the Swift Swim alias) the same hits fall short', () => {
    const session = buildMattSession()
    session.state.battlers[1]!.mon.abilities.ability = null
    const waveCrash = foeRange(session, 'MOVE_WAVE_CRASH')
    const submission = foeRange(session, 'MOVE_SUBMISSION')
    expect(119).toBeGreaterThan(waveCrash.max)
    expect(53).toBeGreaterThan(submission.max)
  })
})
