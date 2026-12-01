/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle s20jbbb: the cross-battler clears in FaintClearSetData and
// SwitchInClearSetData that the sim still lacked.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/battle_main.c):
//   :2806-2819  SwitchInClearSetData's NON-Baton-Pass branch: a battler whose
//               STATUS2_ESCAPE_PREVENTION names the outgoing battler as
//               battlerPreventingEscape loses the bit, and one whose
//               STATUS3_ALWAYS_HITS names it as battlerWithSureHit loses the
//               timer and has battlerWithSureHit zeroed.
//   :2820-2832  The Baton Pass branch skips those two clears and instead turns a
//               sure-hit on the outgoing battler into STATUS3_ALWAYS_HITS_TURN(2).
//   :2844-2847  Unconditional loop after the status zeroing: clear
//               STATUS2_INFATUATED_WITH(outgoing battler) and release
//               STATUS2_WRAPPED whose wrappedBy[i] is the outgoing battler.
//   :2957-2961  FaintClearSetData's loop: the same escape-prevention, infatuation
//               and wrap clears for the battler that fainted. It has NO
//               STATUS3_ALWAYS_HITS line.
import { describe, expect, it } from 'vitest'

import {
  STATUS2_ESCAPE_PREVENTION,
  STATUS3_ALWAYS_HITS,
  STATUS3_ALWAYS_HITS_TURN,
  WEATHER_SANDSTORM_PERMANENT,
  hasFlag,
  statusInfatuatedWith,
} from './constants'
import { createBattleState, createBattlerState } from './create'
import { loadSimData } from './driver/loadSimData'
import { groundingFor } from './driver/session'
import type { BattleState, RandomSource, SimBattleMon, SimPartyMon } from './state'
import type { DamageResolution, DamageResolver, TurnLoopDeps } from './turn'
import { executeTurn } from './turn'
import type { ChosenAction, TurnOrderMoveView } from './turnOrder'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'

const data = loadSimData()
const SIM = data
const DATA_CONTEXT = SIM.dataContext
const RATIOS = SIM.statStageRatios
const TURN_ORDER = NEUTRAL_TURN_ORDER_CONTEXT

const freshAbilities = (): SimBattleMon['abilities'] => ({ ability: null, innates: [null, null, null] })

function monFor(speciesId: string, overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  const s = SIM.speciesById.get(speciesId) as { types: string[] } | undefined
  if (!s) throw new Error(`species.json has no ${speciesId}`)
  const types = s.types.map((t) => t.replace(/^TYPE_/, ''))
  return {
    speciesId,
    rawStats: { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 100 },
    moves: ['MOVE_TACKLE', null, null, null],
    pp: [20, 0, 0, 0],
    hp: 100,
    maxHp: 100,
    itemId: null,
    statStages: [],
    types: [types[0] ?? 'MYSTERY', types[1] ?? 'MYSTERY', types[2] ?? 'MYSTERY'],
    level: 50,
    nature: 'NATURE_HARDY',
    hiddenPowerType: null,
    speedDown: false,
    abilities: freshAbilities(),
    gender: 'MALE',
    status1: 0,
    status2: 0,
    ...overrides,
  }
}

function partyMon(speciesId: string, overrides: Partial<SimPartyMon> = {}): SimPartyMon {
  const s = SIM.speciesById.get(speciesId) as { types: string[] } | undefined
  if (!s) throw new Error(`species.json has no ${speciesId}`)
  const types = s.types.map((t) => t.replace(/^TYPE_/, ''))
  return {
    speciesId,
    hp: 100,
    maxHp: 100,
    level: 50,
    moves: ['MOVE_TACKLE', null, null, null],
    pp: [20, 0, 0, 0],
    itemId: null,
    abilities: freshAbilities(),
    rawStats: { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 100 },
    nature: 'NATURE_HARDY',
    hiddenPowerType: null,
    speedDown: false,
    gender: 'MALE',
    status1: 0,
    types: [types[0] ?? 'MYSTERY', types[1] ?? 'MYSTERY', types[2] ?? 'MYSTERY'],
    ...overrides,
  }
}

/** Every draw is 0: the accuracy roll hits; a fixed-damage resolver ignores the rest. */
function alwaysHit(): RandomSource {
  return { random16: () => 0 }
}

function fixedDamage(amount: number): DamageResolver {
  return {
    resolve: (): DamageResolution => ({
      targetDamage: amount,
      attackerDamage: null,
      unmodelled: [],
      isCriticalHit: false,
      berryReduced: false,
      isSuperEffective: false,
    }),
  }
}

function loopDeps(state: BattleState, damage: DamageResolver): TurnLoopDeps {
  return {
    turnOrder: TURN_ORDER,
    grounding: groundingFor(SIM, state),
    damage,
    statStageRatios: RATIOS,
    dataContext: DATA_CONTEXT,
    hazardTypes: { typeChart: SIM.typeChart, inverseTypeChart: SIM.inverseTypeChart, inverseBattle: false },
  }
}

/** A doubles state with no roster, so a faint never triggers a replacement. */
function doubles(a: SimBattleMon, b: SimBattleMon, c: SimBattleMon, d: SimBattleMon, rng: RandomSource): BattleState {
  return createBattleState({
    battlers: [
      createBattlerState(0, a, 0),
      createBattlerState(1, b, 0),
      createBattlerState(2, c, 1),
      createBattlerState(3, d, 1),
    ],
    rng,
  })
}

function viewOf(moveId: string): TurnOrderMoveView {
  const m = DATA_CONTEXT.move(moveId)
  if (!m) throw new Error(`moves.json has no ${moveId}`)
  return {
    id: m.id,
    priority: m.priority ?? 0,
    effect: m.effect,
    isStatus: m.split === 'STATUS',
    resolvedType: m.type ?? 'NORMAL',
    power: m.power,
    flags: m.flags,
    split: m.split ?? 'PHYSICAL',
    hasStrongJawBoostFlag: false,
    isKeenEdge: false,
    naturalGiftPriority: 0,
    isGrassyTerrainAffected: false,
    myceliumMightAffected: false,
  }
}

function useMove(target: number, moveId: string): ChosenAction {
  const view = viewOf(moveId)
  return { action: 'USE_MOVE', moveToBeUsed: view, chosenMove: view, target }
}

const switchAction: ChosenAction = { action: 'SWITCH', moveToBeUsed: null, chosenMove: null, target: null }

/** A doubles battle with a player reserve (slot 2) and two foes. Battler 0 leads
 * for the player, battler 2 is its partner, battlers 1 and 3 are the foes. */
function doublesWithReserve(
  lead: SimBattleMon,
  partner: SimBattleMon,
  foe1: SimBattleMon,
  foe2: SimBattleMon,
  reserve: SimPartyMon,
): BattleState {
  return createBattleState({
    battlers: [
      createBattlerState(0, lead, 0),
      createBattlerState(1, foe1, 0),
      createBattlerState(2, partner, 1),
      createBattlerState(3, foe2, 1),
    ],
    playerParty: [partyMon(lead.speciesId), partyMon(partner.speciesId), reserve],
    opponentParty: [partyMon(foe1.speciesId), partyMon(foe2.speciesId)],
    rng: alwaysHit(),
  })
}

/** A singles battle whose lead can Baton Pass into a reserve. */
function singlesWithReserve(lead: SimBattleMon, foe: SimBattleMon, reserve: SimPartyMon): BattleState {
  return createBattleState({
    battlers: [createBattlerState(0, lead, 0), createBattlerState(1, foe, 0)],
    playerParty: [partyMon(lead.speciesId), reserve],
    opponentParty: [partyMon(foe.speciesId)],
    rng: alwaysHit(),
  })
}

/** Faints battler 0 through the real sandstorm end-of-turn tick: Pidgeot
 * (Normal/Flying) takes trunc(100/16) = 6, so hp 6 reaches 0. The other three are
 * Rock/Ground Geodude and immune, so only battler 0 faints. */
function faintBattler0ThroughSandstorm(state: BattleState): void {
  state.field.weather = WEATHER_SANDSTORM_PERMANENT
  executeTurn(state, [null, null, null, null], loopDeps(state, fixedDamage(0)))
  expect(state.battlers[0]!.mon.hp).toBe(0)
}

describe('Cycle s20jbbb: FaintClearSetData cross-battler clears (battle_main.c:2957-2961)', () => {
  it('1. faint clears a surviving foe\'s escape-prevention bit naming the fainted battler', () => {
    const state = doubles(
      monFor('SPECIES_PIDGEOT', { hp: 6, maxHp: 100 }),
      monFor('SPECIES_GEODUDE'),
      monFor('SPECIES_GEODUDE'),
      monFor('SPECIES_GEODUDE'),
      alwaysHit(),
    )
    state.battlers[1]!.mon.status2 |= STATUS2_ESCAPE_PREVENTION
    state.battlers[1]!.volatiles.battlerPreventingEscape = 0

    faintBattler0ThroughSandstorm(state)

    expect(hasFlag(state.battlers[1]!.mon.status2, STATUS2_ESCAPE_PREVENTION)).toBe(false)
    // The C clears only the status2 bit; the volatile itself is untouched.
    expect(state.battlers[1]!.volatiles.battlerPreventingEscape).toBe(0)
  })

  it('1b. faint negative: escape prevention naming a different battler stays set', () => {
    const state = doubles(
      monFor('SPECIES_PIDGEOT', { hp: 6, maxHp: 100 }),
      monFor('SPECIES_GEODUDE'),
      monFor('SPECIES_GEODUDE'),
      monFor('SPECIES_GEODUDE'),
      alwaysHit(),
    )
    state.battlers[1]!.mon.status2 |= STATUS2_ESCAPE_PREVENTION
    state.battlers[1]!.volatiles.battlerPreventingEscape = 2

    faintBattler0ThroughSandstorm(state)

    expect(hasFlag(state.battlers[1]!.mon.status2, STATUS2_ESCAPE_PREVENTION)).toBe(true)
    expect(state.battlers[1]!.volatiles.battlerPreventingEscape).toBe(2)
  })

  it('2. faint clears the infatuation bit naming the fainted battler', () => {
    const state = doubles(
      monFor('SPECIES_PIDGEOT', { hp: 6, maxHp: 100 }),
      monFor('SPECIES_GEODUDE'),
      monFor('SPECIES_GEODUDE'),
      monFor('SPECIES_GEODUDE'),
      alwaysHit(),
    )
    state.battlers[1]!.mon.status2 |= statusInfatuatedWith(0)

    faintBattler0ThroughSandstorm(state)

    expect(hasFlag(state.battlers[1]!.mon.status2, statusInfatuatedWith(0))).toBe(false)
  })

  it('2b. faint negative: infatuation naming a different battler stays set', () => {
    const state = doubles(
      monFor('SPECIES_PIDGEOT', { hp: 6, maxHp: 100 }),
      monFor('SPECIES_GEODUDE'),
      monFor('SPECIES_GEODUDE'),
      monFor('SPECIES_GEODUDE'),
      alwaysHit(),
    )
    state.battlers[1]!.mon.status2 |= statusInfatuatedWith(2)

    faintBattler0ThroughSandstorm(state)

    expect(hasFlag(state.battlers[1]!.mon.status2, statusInfatuatedWith(2))).toBe(true)
  })

  it('3. faint does NOT clear sure-hit: FaintClearSetData has no STATUS3_ALWAYS_HITS line', () => {
    const state = doubles(
      monFor('SPECIES_PIDGEOT', { hp: 6, maxHp: 100 }),
      monFor('SPECIES_GEODUDE'),
      monFor('SPECIES_GEODUDE'),
      monFor('SPECIES_GEODUDE'),
      alwaysHit(),
    )
    state.battlers[1]!.statuses3 |= STATUS3_ALWAYS_HITS_TURN(2)
    state.battlers[1]!.volatiles.battlerWithSureHit = 0

    faintBattler0ThroughSandstorm(state)

    // The end-turn lock-on tick may decrement the 2-turn timer to 1, but nothing
    // in FaintClearSetData removes the STATUS3_ALWAYS_HITS field.
    expect(hasFlag(state.battlers[1]!.statuses3, STATUS3_ALWAYS_HITS)).toBe(true)
    expect(state.battlers[1]!.volatiles.battlerWithSureHit).toBe(0)
  })
})

describe('Cycle s20jbbb: SwitchInClearSetData cross-battler clears (battle_main.c:2806-2847)', () => {
  it('4. non-Baton-Pass switch-out clears the foe\'s escape, sure-hit and infatuation links', () => {
    const state = doublesWithReserve(
      monFor('SPECIES_MUDKIP'),
      monFor('SPECIES_MUDKIP'),
      monFor('SPECIES_GEODUDE'),
      monFor('SPECIES_GEODUDE'),
      partyMon('SPECIES_TREECKO'),
    )
    const foe = state.battlers[1]!
    foe.mon.status2 |= STATUS2_ESCAPE_PREVENTION
    foe.volatiles.battlerPreventingEscape = 0
    foe.statuses3 |= STATUS3_ALWAYS_HITS_TURN(2)
    foe.volatiles.battlerWithSureHit = 0
    foe.mon.status2 |= statusInfatuatedWith(0)
    state.battlers[0]!.monToSwitchIntoId = 2

    executeTurn(state, [switchAction, null, null, null], loopDeps(state, fixedDamage(0)))

    expect(state.battlers[0]!.partyIndex).toBe(2)
    expect(hasFlag(foe.mon.status2, STATUS2_ESCAPE_PREVENTION)).toBe(false)
    expect(hasFlag(foe.statuses3, STATUS3_ALWAYS_HITS)).toBe(false)
    expect(foe.volatiles.battlerWithSureHit).toBe(0)
    expect(hasFlag(foe.mon.status2, statusInfatuatedWith(0))).toBe(false)
  })

  it('4b. switch-out negative: links naming a different battler stay', () => {
    const state = doublesWithReserve(
      monFor('SPECIES_MUDKIP'),
      monFor('SPECIES_MUDKIP'),
      monFor('SPECIES_GEODUDE'),
      monFor('SPECIES_GEODUDE'),
      partyMon('SPECIES_TREECKO'),
    )
    const foe = state.battlers[1]!
    foe.mon.status2 |= STATUS2_ESCAPE_PREVENTION
    foe.volatiles.battlerPreventingEscape = 2
    foe.statuses3 |= STATUS3_ALWAYS_HITS_TURN(2)
    foe.volatiles.battlerWithSureHit = 2
    foe.mon.status2 |= statusInfatuatedWith(2)
    state.battlers[0]!.monToSwitchIntoId = 2

    executeTurn(state, [switchAction, null, null, null], loopDeps(state, fixedDamage(0)))

    expect(state.battlers[0]!.partyIndex).toBe(2)
    expect(hasFlag(foe.mon.status2, STATUS2_ESCAPE_PREVENTION)).toBe(true)
    expect(hasFlag(foe.statuses3, STATUS3_ALWAYS_HITS)).toBe(true)
    expect(foe.volatiles.battlerWithSureHit).toBe(2)
    expect(hasFlag(foe.mon.status2, statusInfatuatedWith(2))).toBe(true)
  })

  it('5. Baton Pass skips the escape clear and keeps the sure-hit-to-timer conversion', () => {
    const state = singlesWithReserve(
      monFor('SPECIES_MUDKIP', { moves: ['MOVE_BATON_PASS', null, null, null], pp: [20, 0, 0, 0] }),
      monFor('SPECIES_GEODUDE'),
      partyMon('SPECIES_TREECKO'),
    )
    const foe = state.battlers[1]!
    foe.mon.status2 |= STATUS2_ESCAPE_PREVENTION
    foe.volatiles.battlerPreventingEscape = 0
    foe.statuses3 |= STATUS3_ALWAYS_HITS_TURN(3)
    foe.volatiles.battlerWithSureHit = 0
    state.battlers[0]!.monToSwitchIntoId = 1

    executeTurn(state, [useMove(0, 'MOVE_BATON_PASS'), null], loopDeps(state, fixedDamage(0)))

    expect(state.battlers[0]!.partyIndex).toBe(1)
    // battle_main.c:2806-2819 is skipped for Baton Pass.
    expect(hasFlag(foe.mon.status2, STATUS2_ESCAPE_PREVENTION)).toBe(true)
    // battle_main.c:2826-2832 / turn.ts: set to STATUS3_ALWAYS_HITS_TURN(2),
    // then the end-turn lock-on tick decrements it once to 1 -- nonzero, so the
    // non-Baton-Pass clear did not run.
    expect(foe.statuses3 & STATUS3_ALWAYS_HITS).toBe(STATUS3_ALWAYS_HITS_TURN(1))
    expect(foe.volatiles.battlerWithSureHit).toBe(0)
  })
})
