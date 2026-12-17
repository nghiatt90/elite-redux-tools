/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 4c8b: AI_TrySwitchOrUseItem's local fallback loop uses the loop
// variable itself as the switch target, so when nothing qualifies it falls out
// at `lastId` (battle_ai_switch_items.c:736-744), not PARTY_SIZE.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/battle_ai_switch_items.c):
//   :721-742  AI_TrySwitchOrUseItem fallback loop (monToSwitchId IS the loop var)
//   :744      *(AI_monToSwitchIntoId + gActiveBattler) = monToSwitchId
//   :30-47    GetAIPartyIndexes -- [0,3) for battler 1 in the multi formats
//   :643-654  ShouldSwitch availableToSwitch gate
//
// The multi fixture needs shouldSwitch() to return TRUE, which means
// availableToSwitch (:643-654) must be non-zero. At this site C's ShouldSwitch
// collapses battlerIn2 onto the AI when the flank partner is absent (:621-623),
// while the fallback loop (:723-742) has no absent check and still excludes
// the partner's partyIndex. Putting battler 3 (the partner, absent) on party
// slot 1 -- inside battler 1's [0,3) range -- makes slot 1 count for
// availableToSwitch and be skipped by the fallback, so the loop falls out at
// lastId = 3. Slots 0-2 are then all active (0, 1) or fainted (2).

import { describe, expect, it } from 'vitest'

import { loadSimData } from './driver/loadSimData'
import { buildOpponentParty, buildPlayerParty } from './driver/buildParty'
import { buildBattleState } from './driver/battleFormat'
import { aiDamageDepsFor } from './driver/session'
import { createRandomSource } from './rng'
import type { BattleState, RandomSource, SimPartyMon, Slot4 } from './state'
import { PARTY_SIZE } from './constants'
import type { AiDamageDeps } from './ai/aiCalcDamage'
import { aiTrySwitchOrUseItem } from './ai/aiShouldSwitch'

const data = loadSimData()
const trainerA = data.trainersById.get('TRAINER_SAWYER_1')!
const trainerB = data.trainersById.get('TRAINER_ROXANNE_1')!

const SPECS = [
  { species: 'SPECIES_TYRANITAR', level: 50, moves: ['MOVE_TACKLE'] },
  { species: 'SPECIES_METAGROSS', level: 50, moves: ['MOVE_TACKLE'] },
  { species: 'SPECIES_SWAMPERT', level: 50, moves: ['MOVE_TACKLE'] },
]

function makeMulti(rng: RandomSource): BattleState {
  return buildBattleState(
    { opponents: [trainerA, trainerB] },
    {
      data,
      tier: 'elite',
      playerParty: buildPlayerParty(SPECS, 50, data),
      opponentParties: [buildOpponentParty(trainerA, 'elite', 50, data), buildOpponentParty(trainerB, 'elite', 50, data)],
      rng,
    },
  )
}

function makeSingles(rng: RandomSource): BattleState {
  return buildBattleState(
    { opponents: [trainerA], forcedDouble: false },
    {
      data,
      tier: 'elite',
      playerParty: buildPlayerParty(SPECS, 50, data),
      opponentParties: [buildOpponentParty(trainerA, 'elite', 50, data)],
      rng,
    },
  )
}

/** Every battler full HP, no status, no item, plain Blaze, Normal/Mystery types
 * -- same fixture shape as cycle4c8SwitchDoubles.test.ts. */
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

function deps(state: BattleState): AiDamageDeps {
  return aiDamageDepsFor(data, state)
}

const opponentParty = (state: BattleState): SimPartyMon[] => state.sides[1].party

function setSlot(party: SimPartyMon[], index: number, opts: { moves?: Slot4<string | null>; types?: [string, string, string] }): void {
  const mon = party[index]!
  mon.hp = mon.maxHp
  mon.moves = opts.moves ?? ['MOVE_TACKLE', null, null, null]
  mon.abilities = { ability: null, innates: [null, null, null] }
  mon.types = opts.types ?? ['NORMAL', 'MYSTERY', 'MYSTERY']
}

const stubGetMostSuitable = () => ({ partyIndex: PARTY_SIZE, unmodelled: [] })

describe('aiTrySwitchOrUseItem fallback: falls out at lastId like the C loop (:736-744)', () => {
  it('multi (two opponents): battler 1 has no qualifying slot in [0,3) -> aiMonToSwitchIntoId === 3', () => {
    const state = makeMulti(createRandomSource(1))
    normaliseBattlers(state)
    const party = opponentParty(state)
    for (let i = 0; i < 6; i++) setSlot(party, i, {})
    // battler 1 (trainer A) is active at slot 0; its absent flank partner
    // battler 3 sits at slot 1; slot 2 is fainted -- slots 0-2 active or fainted.
    expect(state.battlers[1]!.partyIndex).toBe(0)
    state.battlers[3]!.partyIndex = 1
    party[2]!.hp = 0
    state.absentBattlerFlags |= 1 << 3
    state.aiSwitchMon = true
    // ShouldSwitch's availableToSwitch sees slot 1 (partner absent collapses
    // battlerIn2 onto battler 1, :621-623), so ShouldSwitchIfAllBadMoves
    // (:49-62) decides TRUE with the PARTY_SIZE sentinel. The stub then
    // returns PARTY_SIZE and the fallback loop runs: :736 i=0 is the AI's own
    // partyIndex, :737 i=1 is the partner's partyIndex (no absent check at
    // this site), i=2 is fainted; the loop exits with i == lastId == 3.
    const result = aiTrySwitchOrUseItem(state, 1, deps(state), stubGetMostSuitable, 0, { kind: 'move', moveIndex: 0 }, null)
    expect(result.switched).toBe(true)
    expect(state.battlers[1]!.aiMonToSwitchIntoId).toBe(3)
    expect(state.battlers[1]!.monToSwitchIntoId).toBe(3)
  })

  it('single with no live reserve: stays PARTY_SIZE (6) -- ShouldSwitch availableToSwitch gate blocks the switch', () => {
    const state = makeSingles(createRandomSource(1))
    normaliseBattlers(state)
    const party = opponentParty(state)
    expect(party.length).toBe(5)
    for (let i = 0; i < party.length; i++) setSlot(party, i, {})
    // battler 1 active at slot 0, every reserve fainted.
    expect(state.battlers[1]!.partyIndex).toBe(0)
    for (let i = 1; i < party.length; i++) party[i]!.hp = 0
    state.aiSwitchMon = true
    // In singles availableToSwitch (:643-654) and the fallback loop (:736-742)
    // test the same slots, so with no live reserve ShouldSwitch returns FALSE
    // before the fallback; the sentinel is never overwritten and stays 6.
    const result = aiTrySwitchOrUseItem(state, 1, deps(state), stubGetMostSuitable, 0, { kind: 'move', moveIndex: 0 }, null)
    expect(result.switched).toBe(false)
    expect(state.battlers[1]!.aiMonToSwitchIntoId).toBe(PARTY_SIZE)
    expect(state.battlers[1]!.aiMonToSwitchIntoId).toBe(6)
  })

  it('single with a live reserve in slot 4: result 4 (unchanged behaviour)', () => {
    const state = makeSingles(createRandomSource(1))
    normaliseBattlers(state)
    const party = opponentParty(state)
    expect(party.length).toBe(5)
    for (let i = 0; i < party.length; i++) setSlot(party, i, {})
    expect(state.battlers[1]!.partyIndex).toBe(0)
    for (const i of [1, 2, 3]) party[i]!.hp = 0
    state.aiSwitchMon = true
    // availableToSwitch counts slot 4, so ShouldSwitch proceeds; the stub
    // returns PARTY_SIZE and the fallback breaks at i=4.
    const result = aiTrySwitchOrUseItem(state, 1, deps(state), stubGetMostSuitable, 0, { kind: 'move', moveIndex: 0 }, null)
    expect(result.switched).toBe(true)
    expect(state.battlers[1]!.aiMonToSwitchIntoId).toBe(4)
    expect(state.battlers[1]!.monToSwitchIntoId).toBe(4)
  })
})
