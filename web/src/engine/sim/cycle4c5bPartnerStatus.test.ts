/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 4c5b (pl1217ao): the PartnerMoveEffectIsStatusSameTarget operand of
// AI_CanGiveFrostbite and AI_CanCauseBleed, which the sim helpers previously
// omitted.
//
// C lines checked (pipeline/.upstream/eliteredux-source):
//   AI_CanGiveFrostbite                battle_ai_util.c:2086-2093
//   AI_CanCauseBleed                   battle_ai_util.c:2095-2102
//   PartnerMoveEffectIsStatusSameTarget battle_ai_util.c:2314-2323
//   callers (BATTLE_PARTNER, AI_DATA->partnerMove)
//     battle_ai_main.c:1439, :1446; battle_ai_util.c:2750, :2763
//
// LAYOUT (same as cycle4c4): doubles, battlers 0/2 player side, 1/3 opponent
// side. The AI is battler 3 and its ally is battler 1; battlerDef is battler 0.
// In singles the AI is battler 1 and the foe battler 0.

import { describe, expect, it } from 'vitest'

import { loadSimData } from './driver/loadSimData'
import { buildOpponentParty, buildPlayerParty } from './driver/buildParty'
import { buildBattleState } from './driver/battleFormat'
import { aiDamageDepsFor } from './driver/session'
import { createRandomSource } from './rng'
import type { BattleState, SimPartyMon, Slot4 } from './state'
import type { AiDamageDeps } from './ai/aiCalcDamage'
import { aiCanCauseBleed, aiCanGiveFrostbite } from './ai/aiCheckBadMove'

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

function singlesState(): BattleState {
  return buildBattleState(
    { opponents: [trainer], forcedDouble: false },
    { data, tier: 'elite', playerParty: playerParty(), opponentParties: [opponentParty()], rng: createRandomSource(1) },
  )
}

/** Every battler full HP, no status, no item, plain Blaze, Normal/Mystery types
 * -- the checks are then decided only by the fields each test sets. */
function normaliseBattlers(state: BattleState): void {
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
}

interface FixtureOptions {
  aiMoves: Slot4<string | null>
  partnerMoves?: Slot4<string | null>
  partnerChosen?: number
  /** Staged `gBattleStruct->moveTarget[partner]`; defaults to the create.ts fill of 0. */
  partnerTarget?: number
}

/** Doubles fixture with the AI at battler 3 and its ally at battler 1. */
function doublesFixture(opts: FixtureOptions): { state: BattleState; deps: AiDamageDeps; aiId: number } {
  const state = doublesState()
  normaliseBattlers(state)
  const aiId = 3
  const ai = state.battlers[aiId]!.mon
  ai.moves = opts.aiMoves
  ai.pp = [35, 35, 35, 35]
  ai.abilities.ability = 'ABILITY_BLAZE'

  const partnerId = aiId ^ 2
  const partner = state.battlers[partnerId]
  if (partner) {
    partner.mon.moves = opts.partnerMoves ?? [null, null, null, null]
    partner.mon.pp = [35, 35, 35, 35]
    partner.mon.abilities = { ability: 'ABILITY_BLAZE', innates: [null, null, null] }
    state.chosenMovePositions[partnerId] = opts.partnerChosen ?? 0
    if (opts.partnerTarget !== undefined) state.moveTarget[partnerId] = opts.partnerTarget
  }
  return { state, deps: aiDamageDepsFor(data, state), aiId }
}

/** Singles fixture: AI battler 1, foe battler 0. No partner slot exists. */
function singlesFixture(opts: FixtureOptions): { state: BattleState; deps: AiDamageDeps; aiId: number } {
  const state = singlesState()
  normaliseBattlers(state)
  const ai = state.battlers[1]!.mon
  ai.moves = opts.aiMoves
  ai.pp = [35, 35, 35, 35]
  ai.abilities.ability = 'ABILITY_BLAZE'
  return { state, deps: aiDamageDepsFor(data, state), aiId: 1 }
}

describe('AI_CanGiveFrostbite / AI_CanCauseBleed PartnerMoveEffectIsStatusSameTarget (battle_ai_util.c:2086-2102)', () => {
  it('doubles, partner chose Will-O-Wisp on the same defender: frostbite false', () => {
    const { state, deps, aiId } = doublesFixture({
      aiMoves: ['MOVE_ICE_BEAM', null, null, null],
      partnerMoves: ['MOVE_WILL_O_WISP', null, null, null],
      partnerTarget: 0,
    })
    const r = aiCanGiveFrostbite(state, state.battlers[aiId]!, state.battlers[0]!, 'MOVE_ICE_BEAM', deps)
    expect(r.can).toBe(false)
  })

  it('doubles, partner chose Will-O-Wisp on the same defender: bleed false', () => {
    const { state, deps, aiId } = doublesFixture({
      aiMoves: ['MOVE_SLASH', null, null, null],
      partnerMoves: ['MOVE_WILL_O_WISP', null, null, null],
      partnerTarget: 0,
    })
    const r = aiCanCauseBleed(state, state.battlers[aiId]!, state.battlers[0]!, 'MOVE_SLASH', deps)
    expect(r.can).toBe(false)
  })

  it('doubles, partner chose Will-O-Wisp on the other foe: frostbite true', () => {
    const { state, deps, aiId } = doublesFixture({
      aiMoves: ['MOVE_ICE_BEAM', null, null, null],
      partnerMoves: ['MOVE_WILL_O_WISP', null, null, null],
      partnerTarget: 2,
    })
    const r = aiCanGiveFrostbite(state, state.battlers[aiId]!, state.battlers[0]!, 'MOVE_ICE_BEAM', deps)
    expect(r.can).toBe(true)
  })

  it('doubles, partner chose Will-O-Wisp on the other foe: bleed true', () => {
    const { state, deps, aiId } = doublesFixture({
      aiMoves: ['MOVE_SLASH', null, null, null],
      partnerMoves: ['MOVE_WILL_O_WISP', null, null, null],
      partnerTarget: 2,
    })
    const r = aiCanCauseBleed(state, state.battlers[aiId]!, state.battlers[0]!, 'MOVE_SLASH', deps)
    expect(r.can).toBe(true)
  })

  it('singles: frostbite true', () => {
    const { state, deps, aiId } = singlesFixture({ aiMoves: ['MOVE_ICE_BEAM', null, null, null] })
    const r = aiCanGiveFrostbite(state, state.battlers[aiId]!, state.battlers[0]!, 'MOVE_ICE_BEAM', deps)
    expect(r.can).toBe(true)
  })

  it('singles: bleed true', () => {
    const { state, deps, aiId } = singlesFixture({ aiMoves: ['MOVE_SLASH', null, null, null] })
    const r = aiCanCauseBleed(state, state.battlers[aiId]!, state.battlers[0]!, 'MOVE_SLASH', deps)
    expect(r.can).toBe(true)
  })
})
