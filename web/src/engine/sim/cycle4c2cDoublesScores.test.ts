/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 4c2c (dbl-4c2c): the doubles halves of the thawing bonus, Instruct,
// Quash and After You AI scores.
//
// C lines checked (pipeline/.upstream/eliteredux-source):
//   AI_CheckBadMove isDoubleBattle = IsValidDoubleBattle(battlerAtk)
//                                             battle_ai_main.c:497
//   IsValidDoubleBattle                       battle_ai_util.c:2270-2280
//   IsTargetingPartner                        battle_ai_util.c:2288-2291
//   PartnerMoveIsSameAsAttacker               battle_ai_util.c:2358-2364
//   EFFECT_INSTRUCT (+ doubles branch)        battle_ai_main.c:2034-2060
//   EFFECT_QUASH                              battle_ai_main.c:2062-2065
//   EFFECT_AFTER_YOU                          battle_ai_main.c:2067-2070
//   AI_CheckViability thaw bonus              battle_ai_main.c:2554-2556
//   IsDoubleBattle / IS_DOUBLE_BATTLE         battle_anim_mons.c:712, :22
//   GetWhoStrikesFirst (1 = 2nd arg fast)     battle_main.c:4386-4398
//
// LAYOUT (same as cycle4c3): doubles, battlers 0/2 player side, 1/3 opponent
// side. The AI is battler 3 and its ally is battler 1; battlerDef is battler 0.
// In singles the AI is battler 1 and the foe battler 0.
//
// Every expected score starts at 100 and shows the arithmetic from the C.
// Speeds are set explicitly wherever GetWhoStrikesFirst runs, so no tie draws.

import { describe, expect, it } from 'vitest'

import { loadSimData } from './driver/loadSimData'
import { buildOpponentParty, buildPlayerParty } from './driver/buildParty'
import { buildBattleState } from './driver/battleFormat'
import { aiDamageDepsFor } from './driver/session'
import { createRandomSource } from './rng'
import type { BattleState, SimPartyMon, Slot4 } from './state'
import { STATUS1_FROSTBITE } from './constants'
import type { AiDamageDeps } from './ai/aiCalcDamage'
import { aiCheckBadMove } from './ai/aiCheckBadMove'
import { aiCheckViability as aiCheckViabilityAt } from './ai/aiCheckViability'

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
 * -- scoring is then decided only by the fields each test sets. */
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
  aiId?: number
  partnerMoves?: Slot4<string | null>
  partnerChosen?: number
  /** false = the partner is fainted (getAllyChosenMove returns null). */
  partnerAlive?: boolean
  /** Staged `gBattleStruct->moveTarget[partner]`; defaults to the create.ts fill of 0. */
  partnerTarget?: number
}

/** Doubles fixture with the AI at `aiId` (default 3) and its ally at aiId ^ 2. */
function doublesFixture(opts: FixtureOptions): { state: BattleState; deps: AiDamageDeps; aiId: number } {
  const state = doublesState()
  normaliseBattlers(state)
  const aiId = opts.aiId ?? 3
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
    if (opts.partnerAlive === false) partner.mon.hp = 0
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

function scoreDoubles(state: BattleState, deps: AiDamageDeps, aiId: number, battlerDef: number, moveId: string) {
  return aiCheckBadMove(state, aiId, battlerDef, moveId, 100, deps)
}

function setRawSpeed(state: BattleState, id: number, speed: number): void {
  state.battlers[id]!.mon.rawStats.spe = speed
}

// ---------------------------------------------------------------------------
// 1. Thawing bonus, AI_CheckViability battle_ai_main.c:2554-2556.
//   if ((status1 & (FREEZE | FROSTBITE)) && TestMoveFlags(move, FLAG_THAW_USER))
//       score += (gBattleTypeFlags & BATTLE_TYPE_DOUBLE) ? 20 : 10;
// The C reads the battle-type flag (IsDoubleBattle -> sim isDoubleBattle), NOT
// IsValidDoubleBattle. With the partner and one foe fainted the battle is still
// a double (gBattleTypeFlags has BATTLE_TYPE_DOUBLE) but IsValidDoubleBattle is
// false, so the old keying gave +10. Pyro Ball is a PHYSICAL thawing move, so
// the SPECIAL-only frostbite -2 does not enter the difference.
// ---------------------------------------------------------------------------
const THAW_DELTA_MOVE = 'MOVE_PYRO_BALL'

function thawDelta(frozen: boolean, doubles: boolean): number {
  const make = () => {
    if (doubles) {
      const f = doublesFixture({ aiMoves: [THAW_DELTA_MOVE, null, null, null], partnerAlive: false })
      f.state.battlers[0]!.mon.hp = 0 // partner and one foe fainted: IsValidDoubleBattle false
      return { state: f.state, deps: f.deps, aiId: f.aiId, battlerDef: 2 }
    }
    const f = singlesFixture({ aiMoves: [THAW_DELTA_MOVE, null, null, null] })
    return { state: f.state, deps: f.deps, aiId: f.aiId, battlerDef: 0 }
  }
  const on = make()
  if (frozen) on.state.battlers[on.aiId]!.mon.status1 = STATUS1_FROSTBITE
  const off = make()
  const onScore = aiCheckViabilityAt(on.state, on.aiId, on.battlerDef, THAW_DELTA_MOVE, 100, on.deps, 0).score
  const offScore = aiCheckViabilityAt(off.state, off.aiId, off.battlerDef, THAW_DELTA_MOVE, 100, off.deps, 0).score
  return onScore - offScore
}

describe('thawing bonus keyed on the battle-type flag (battle_ai_main.c:2554-2556)', () => {
  it('double battle with partner and one foe fainted (IsValidDoubleBattle false): +20', () => {
    expect(thawDelta(true, true), 'gBattleTypeFlags & BATTLE_TYPE_DOUBLE -> +20 even with IsValidDoubleBattle false').toBe(20)
  })

  it('singles: +10', () => {
    expect(thawDelta(true, false), 'singles -> +10').toBe(10)
  })
})

// ---------------------------------------------------------------------------
// 2. EFFECT_INSTRUCT doubles branch, battle_ai_main.c:2034-2060.
//   OR chain (:2045-2048) -> -10
//   else if (isDoubleBattle) { if (!IsTargetingPartner(battlerAtk, battlerDef)) score -= 10; }
//   else { singles rules }   // Mind Blown scores 0 there
// `isDoubleBattle` is IsValidDoubleBattle(battlerAtk) (:497).
// ---------------------------------------------------------------------------
describe('EFFECT_INSTRUCT doubles branch (battle_ai_main.c:2049-2052)', () => {
  it('valid double, foe last used Mind Blown: 100 - 10 = 90 (singles rule gives 0)', () => {
    const { state, deps, aiId } = doublesFixture({ aiMoves: ['MOVE_INSTRUCT', null, null, null] })
    state.battlers[0]!.lastMove = 'MOVE_MIND_BLOWN'
    setRawSpeed(state, aiId, 300)
    setRawSpeed(state, 0, 10)
    expect(scoreDoubles(state, deps, aiId, 0, 'MOVE_INSTRUCT').score).toBe(90)
  })

  it('singles, foe last used Mind Blown: 100 (singles rule excludes Mind Blown)', () => {
    const { state, deps, aiId } = singlesFixture({ aiMoves: ['MOVE_INSTRUCT', null, null, null] })
    state.battlers[0]!.lastMove = 'MOVE_MIND_BLOWN'
    setRawSpeed(state, aiId, 300)
    setRawSpeed(state, 0, 10)
    expect(scoreDoubles(state, deps, aiId, 0, 'MOVE_INSTRUCT').score).toBe(100)
  })

  it('valid double, targeting the partner: 100 (IsTargetingPartner, no -10)', () => {
    const { state, deps, aiId } = doublesFixture({ aiMoves: ['MOVE_INSTRUCT', null, null, null] })
    state.battlers[1]!.lastMove = 'MOVE_MIND_BLOWN'
    setRawSpeed(state, aiId, 300)
    setRawSpeed(state, 1, 10)
    expect(scoreDoubles(state, deps, aiId, 1, 'MOVE_INSTRUCT').score).toBe(100)
  })
})

// ---------------------------------------------------------------------------
// 3. EFFECT_QUASH, battle_ai_main.c:2062-2065.
//   if (!isDoubleBattle || GetWhoStrikesFirst(battlerAtk, battlerDef, TRUE) == 1 ||
//       PartnerMoveIsSameAsAttacker(BATTLE_PARTNER(battlerAtk), battlerDef, move, partnerMove))
//       score -= 10;
// `isDoubleBattle` is IsValidDoubleBattle(battlerAtk) (:497).
// ---------------------------------------------------------------------------
describe('EFFECT_QUASH (battle_ai_main.c:2062-2065)', () => {
  it('valid double, AI faster, partner chose a different move: 100 (no -10)', () => {
    const { state, deps, aiId } = doublesFixture({
      aiMoves: ['MOVE_QUASH', null, null, null],
      partnerMoves: ['MOVE_TACKLE', null, null, null],
    })
    setRawSpeed(state, aiId, 300)
    setRawSpeed(state, 0, 10)
    expect(scoreDoubles(state, deps, aiId, 0, 'MOVE_QUASH').score).toBe(100)
  })

  it('valid double, AI slower: 100 - 10 = 90', () => {
    const { state, deps, aiId } = doublesFixture({
      aiMoves: ['MOVE_QUASH', null, null, null],
      partnerMoves: ['MOVE_TACKLE', null, null, null],
    })
    setRawSpeed(state, aiId, 10)
    setRawSpeed(state, 0, 300)
    expect(scoreDoubles(state, deps, aiId, 0, 'MOVE_QUASH').score).toBe(90)
  })

  it('valid double, AI faster but partner chose Quash at the same target: 100 - 10 = 90', () => {
    const { state, deps, aiId } = doublesFixture({
      aiMoves: ['MOVE_QUASH', null, null, null],
      partnerMoves: ['MOVE_QUASH', null, null, null],
      partnerTarget: 0,
    })
    setRawSpeed(state, aiId, 300)
    setRawSpeed(state, 0, 10)
    expect(scoreDoubles(state, deps, aiId, 0, 'MOVE_QUASH').score).toBe(90)
  })

  it('double battle with IsValidDoubleBattle false: 100 - 10 = 90', () => {
    const { state, deps, aiId } = doublesFixture({
      aiMoves: ['MOVE_QUASH', null, null, null],
      partnerMoves: ['MOVE_TACKLE', null, null, null],
      partnerAlive: false,
    })
    state.battlers[0]!.mon.hp = 0 // partner and one foe fainted
    setRawSpeed(state, aiId, 300)
    setRawSpeed(state, 2, 10)
    expect(scoreDoubles(state, deps, aiId, 2, 'MOVE_QUASH').score).toBe(90)
  })

  it('singles: 100 - 10 = 90', () => {
    const { state, deps, aiId } = singlesFixture({ aiMoves: ['MOVE_QUASH', null, null, null] })
    setRawSpeed(state, aiId, 300)
    setRawSpeed(state, 0, 10)
    expect(scoreDoubles(state, deps, aiId, 0, 'MOVE_QUASH').score).toBe(90)
  })
})

// ---------------------------------------------------------------------------
// 4. EFFECT_AFTER_YOU, battle_ai_main.c:2067-2070.
//   if (!IsTargetingPartner(battlerAtk, battlerDef) || !isDoubleBattle ||
//       GetWhoStrikesFirst(battlerAtk, battlerDef, TRUE) == 1 ||
//       PartnerMoveIsSameAsAttacker(BATTLE_PARTNER(battlerAtk), battlerDef, move, partnerMove))
//       score -= 10;
// `||` short-circuits in that order: a foe target already satisfies the first
// term, so the strike-order call is never reached.
// ---------------------------------------------------------------------------
describe('EFFECT_AFTER_YOU (battle_ai_main.c:2067-2070)', () => {
  it('valid double, aimed at a foe: 100 - 10 = 90', () => {
    const { state, deps, aiId } = doublesFixture({
      aiMoves: ['MOVE_AFTER_YOU', null, null, null],
      partnerMoves: ['MOVE_TACKLE', null, null, null],
    })
    setRawSpeed(state, aiId, 300)
    setRawSpeed(state, 0, 10)
    expect(scoreDoubles(state, deps, aiId, 0, 'MOVE_AFTER_YOU').score).toBe(90)
  })

  it('valid double, aimed at the partner, AI faster, partner chose something else: 100 (no -10)', () => {
    const { state, deps, aiId } = doublesFixture({
      aiMoves: ['MOVE_AFTER_YOU', null, null, null],
      partnerMoves: ['MOVE_TACKLE', null, null, null],
    })
    setRawSpeed(state, aiId, 300)
    setRawSpeed(state, 1, 10)
    expect(scoreDoubles(state, deps, aiId, 1, 'MOVE_AFTER_YOU').score).toBe(100)
  })

  it('singles: 100 - 10 = 90', () => {
    const { state, deps, aiId } = singlesFixture({ aiMoves: ['MOVE_AFTER_YOU', null, null, null] })
    setRawSpeed(state, aiId, 300)
    setRawSpeed(state, 0, 10)
    expect(scoreDoubles(state, deps, aiId, 0, 'MOVE_AFTER_YOU').score).toBe(90)
  })
})
