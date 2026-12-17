/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 3d3sb (pl1217aq): AI_DoubleBattle resolves the move's real type before
// its partner-target ability checks -- SetTypeBeforeUsingMove + GET_MOVE_TYPE,
// battle_ai_main.c:2227-2228 (`moveType` read at :2320-2375).
//
// C lines checked:
//   AI_DoubleBattle prologue   battle_ai_main.c:2213-2228
//   Lightning Rod check        battle_ai_main.c:2320-2323
//   Storm Drain check          battle_ai_main.c:2325-2329
//
// LAYOUT. Doubles, battlers 1/3 opponent (AI at 3, ally at 1, lower id so
// GetAllyChosenMove returns the chosen move). As in cycle3d3r, the partner
// branch's ability loop is behind `GetMoveDamageResult(move) == MOVE_POWER_WEAK`
// (:2304), so the damaging move id is overlaid with a discouraged effect
// (EFFECT_SUPERPOWER, aiScorers.ts's DISCOURAGED_POWERFUL_MOVE_EFFECTS) -- the
// same synthetic-deps precedent cycle3d3rPartnerAbilities.test.ts documents --
// which makes the gate return WEAK before the damage scan.
//
// Galvanize's Normal -> Electric retype comes from resolveEffectiveMoveType
// (calculate.ts resolveMoveType); Weather Ball in rain resolves WATER from
// `MOVE_WEATHER_BALL` + field weather (:5113-5122).

import { describe, expect, it } from 'vitest'

import { loadSimData } from './driver/loadSimData'
import { buildOpponentParty, buildPlayerParty } from './driver/buildParty'
import { buildBattleState } from './driver/battleFormat'
import { aiDamageDepsFor } from './driver/session'
import { createRandomSource } from './rng'
import type { BattleState, SimPartyMon, Slot4 } from './state'
import { WEATHER_RAIN_TEMPORARY } from './constants'
import type { AiDamageDeps } from './ai/aiCalcDamage'
import { aiDoubleBattle } from './ai/aiDoubleBattle'

const data = loadSimData()
const trainer = data.trainersById.get('TRAINER_SAWYER_1')!

const SPECS = [
  { species: 'SPECIES_TYRANITAR', level: 50, moves: ['MOVE_TACKLE'] },
  { species: 'SPECIES_METAGROSS', level: 50, moves: ['MOVE_TACKLE'] },
  { species: 'SPECIES_SWAMPERT', level: 50, moves: ['MOVE_TACKLE'] },
]

function playerParty(): SimPartyMon[] {
  return buildPlayerParty(SPECS, 50, data)
}

function opponentParty(): SimPartyMon[] {
  return buildOpponentParty(trainer, 'elite', 50, data)
}

function doublesState(): BattleState {
  return buildBattleState(
    { opponents: [trainer], forcedDouble: true },
    { data, tier: 'elite', playerParty: playerParty(), opponentParties: [opponentParty()], rng: createRandomSource(1) },
  )
}

interface FixtureOptions {
  aiMoves: Slot4<string | null>
  aiAbility?: string
  partnerMoves?: Slot4<string | null>
  partnerAbility?: string | null
}

/** Doubles state with the AI at battler 3 and its ally at battler 1. All
 * battlers start full HP, no status/item, plain Blaze + Normal types unless
 * a test overrides the two abilities. */
function partnerFixture(opts: FixtureOptions): { state: BattleState; deps: AiDamageDeps } {
  const state = doublesState()
  for (const battler of state.battlers) {
    if (!battler) continue
    battler.mon.hp = battler.mon.maxHp
    battler.mon.status1 = 0
    battler.mon.status2 = 0
    battler.statuses3 = 0
    battler.statuses4 = 0
    battler.mon.itemId = null
    battler.mon.abilities = { ability: 'ABILITY_BLAZE', innates: [null, null, null] }
    battler.mon.types = ['NORMAL', 'MYSTERY', 'MYSTERY']
  }

  const ai = state.battlers[3]!.mon
  ai.moves = opts.aiMoves
  ai.pp = [35, 35, 35, 35]
  ai.types = ['WATER', 'MYSTERY', 'MYSTERY']
  ai.abilities = { ability: opts.aiAbility ?? 'ABILITY_BLAZE', innates: [null, null, null] }

  const partner = state.battlers[1]!.mon
  partner.moves = opts.partnerMoves ?? [null, null, null, null]
  partner.pp = [35, 35, 35, 35]
  partner.abilities = { ability: opts.partnerAbility ?? 'ABILITY_BLAZE', innates: [null, null, null] }
  state.chosenMovePositions[1] = 0

  return { state, deps: aiDamageDepsFor(data, state) }
}

/** `AI_DoubleBattle(AI=3, battlerDef=1 the ally, move, score)` with score 100. */
function scoreAgainstPartner(state: BattleState, deps: AiDamageDeps, moveId: string) {
  return aiDoubleBattle(state, 3, 1, moveId, 0, 100, deps)
}

/** Overlay a discouraged effect on `moveId` so the partner-target damage gate
 * (:2304) reads MOVE_POWER_WEAK before the damage scan (cycle3d3r precedent). */
function withDiscouragedEffect(deps: AiDamageDeps, moveId: string): AiDamageDeps {
  const real = deps.moveData
  return {
    ...deps,
    moveData: (id) => {
      const move = real(id)
      if (id !== moveId || !move) return move
      return { ...move, effect: 'EFFECT_SUPERPOWER' }
    },
  }
}

describe('AI_DoubleBattle partner-target type resolution (battle_ai_main.c:2227-2228)', () => {
  it('Galvanize turns a Normal move Electric for a Lightning Rod partner: +1', () => {
    const { state, deps } = partnerFixture({
      aiMoves: ['MOVE_TACKLE', null, null, null],
      aiAbility: 'ABILITY_GALVANIZE',
      partnerMoves: ['MOVE_SURF', null, null, null],
      partnerAbility: 'ABILITY_LIGHTNING_ROD',
    })
    const result = scoreAgainstPartner(state, withDiscouragedEffect(deps, 'MOVE_TACKLE'), 'MOVE_TACKLE')
    expect(result.score).toBe(101)
  })

  it('Weather Ball in rain resolves Water for a Storm Drain partner: +1', () => {
    const { state, deps } = partnerFixture({
      aiMoves: ['MOVE_WEATHER_BALL', null, null, null],
      partnerMoves: ['MOVE_SURF', null, null, null],
      partnerAbility: 'ABILITY_STORM_DRAIN',
    })
    state.field.weather = WEATHER_RAIN_TEMPORARY
    const result = scoreAgainstPartner(state, withDiscouragedEffect(deps, 'MOVE_WEATHER_BALL'), 'MOVE_WEATHER_BALL')
    expect(result.score).toBe(101)
  })

  it('control: the same Normal move without Galvanize keeps the old score', () => {
    const { state, deps } = partnerFixture({
      aiMoves: ['MOVE_TACKLE', null, null, null],
      partnerMoves: ['MOVE_SURF', null, null, null],
      partnerAbility: 'ABILITY_LIGHTNING_ROD',
    })
    const control = scoreAgainstPartner(state, withDiscouragedEffect(deps, 'MOVE_TACKLE'), 'MOVE_TACKLE').score
    expect(control).toBe(70) // otherwise, don't target partner (:2484)

    const galvanized = (() => {
      const g = partnerFixture({
        aiMoves: ['MOVE_TACKLE', null, null, null],
        aiAbility: 'ABILITY_GALVANIZE',
        partnerMoves: ['MOVE_SURF', null, null, null],
        partnerAbility: 'ABILITY_LIGHTNING_ROD',
      })
      return scoreAgainstPartner(g.state, withDiscouragedEffect(g.deps, 'MOVE_TACKLE'), 'MOVE_TACKLE').score
    })()
    expect(control).not.toBe(galvanized)
  })

  it('negative: Weather Ball out of rain stays Normal for a Storm Drain partner', () => {
    const { state, deps } = partnerFixture({
      aiMoves: ['MOVE_WEATHER_BALL', null, null, null],
      partnerMoves: ['MOVE_SURF', null, null, null],
      partnerAbility: 'ABILITY_STORM_DRAIN',
    })
    expect(scoreAgainstPartner(state, withDiscouragedEffect(deps, 'MOVE_WEATHER_BALL'), 'MOVE_WEATHER_BALL').score).toBe(70)
  })
})
