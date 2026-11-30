/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle s20jb: a Sky Drop target is freed when the dropper leaves the field.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/battle_main.c):
//   :2937-2945  end of SwitchInClearSetData  -- free every skyDropped battler whose
//               skyDroppedBy is the switching-out battler (switch-out/switch-in).
//   :3009-3017  end of FaintClearSetData     -- the SAME loop for a fainting battler.
// Both clear skyDropped, shouldClearSkyDrop and STATUS3_ON_AIR only (not the rest of
// STATUS3_SEMI_INVULNERABLE); the filter is the TARGET's skyDroppedBy.
// The attackCanceller's FLINCH branch calls CancelMultiTurnMoves (battle_util.c:
// 3305-3314), which clears STATUS2_MULTIPLETURNS -- the legitimate way to cancel the
// dropper's charge lock before it can be switched out by choice.
import { describe, expect, it } from 'vitest'

import type { BridgeDeps } from './bridge'
import {
  STATUS1_POISON,
  STATUS2_FLINCHED,
  STATUS2_MULTIPLETURNS,
  STATUS3_ON_AIR,
} from './constants'
import { createBattleState, createBattlerState } from './create'
import type { BridgeDamageResolverDeps } from './damageResolver'
import { createBridgeDamageResolver } from './damageResolver'
import { buildPlayerParty, type PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, groundingFor, stepTurn, type BattleSession } from './driver/session'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import type { DamageResolver, TurnLoopDeps } from './turn'
import { applyDamage, executeTurn } from './turn'
import type { ChosenAction, TurnOrderMoveView } from './turnOrder'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'

const data = loadSimData()
const SIM = data
const DATA_CONTEXT = SIM.dataContext
const RATIOS = SIM.statStageRatios
const TURN_ORDER = NEUTRAL_TURN_ORDER_CONTEXT

const freshAbilities = (): SimBattleMon['abilities'] => ({ ability: null, innates: [null, null, null] })

const FAST_STATS = { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 200 }
const SLOW_STATS = { atk: 100, def: 100, spatk: 100, spdef: 100, spe: 100 }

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

/** Always-hit rng: an accuracy roll of 0 hits; damage roll 0 is the max roll; a
 * crit roll of 0 is irrelevant here (the switched-in foe is at full HP). */
function alwaysHit(): RandomSource {
  return { random16: () => 0 }
}

function scriptedRng(values: number[]): RandomSource & { calls: number } {
  let idx = 0
  const rng = {
    calls: 0,
    random16: () => {
      rng.calls++
      const value = values[idx] ?? 0
      idx++
      return value
    },
  }
  return rng
}

function battle(a: SimBattleMon, b: SimBattleMon, rng: RandomSource): BattleState {
  return createBattleState({ battlers: [createBattlerState(0, a, 0), createBattlerState(1, b, 0)], rng })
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

function bridgeDamage(state: BattleState, random: RandomSource): DamageResolver {
  const bridge: BridgeDeps = {
    grounding: groundingFor(SIM, state),
    turnOrder: TURN_ORDER,
    statStageRatios: RATIOS,
    dataContext: DATA_CONTEXT,
    inverseBattle: false,
  }
  const deps: BridgeDamageResolverDeps = {
    ...bridge,
    moveData: SIM.moveData,
    typeChart: SIM.typeChart,
    inverseTypeChart: SIM.inverseTypeChart,
    moveBehaviors: SIM.moveBehaviors,
    battleConstants: SIM.battleConstants,
    random,
  }
  return createBridgeDamageResolver(deps)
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

// ---------------------------------------------------------------------------
// Session scaffolding (cases 1, 2 and 5).
// ---------------------------------------------------------------------------
const trainerMon = (species: string, moves: string[], overrides: Partial<TrainerMonData> = {}): TrainerMonData => ({
  species,
  item: 'ITEM_NONE',
  nature: 'NATURE_HARDY',
  ability: 'ABILITY_GUTS',
  evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
  moves,
  ironPill: false,
  hiddenPowerType: 'TYPE_NORMAL',
  ...overrides,
})
const trainerParties = (mons: TrainerMonData[]) => ({ ace: mons, elite: mons, hell: mons })
const opponentTrainer = (mons: TrainerMonData[]): TrainerData => ({
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: trainerParties(mons),
})

/** Two-mon foe: a fast Pidgeot that charges Seismic Toss (EFFECT_SKY_DROP), then a
 * Mudkip to switch in to. The player leads Mudkip, which is slower than Pidgeot. */
function buildSession(): BattleSession {
  const playerMons: PlayerMonSpec[] = [
    { species: 'SPECIES_MUDKIP', moves: ['MOVE_TACKLE'] },
    { species: 'SPECIES_MUDKIP', moves: ['MOVE_TACKLE'] },
  ]
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponentTrainer([
      trainerMon('SPECIES_PIDGEOT', ['MOVE_SEISMIC_TOSS'], { ability: 'ABILITY_KEEN_EYE' }),
      trainerMon('SPECIES_MUDKIP', ['MOVE_TACKLE'], { ability: 'ABILITY_TORRENT' }),
    ]),
    tier: 'elite',
    rng: alwaysHit(),
  })
}

/** Turn 1: the foe charges Seismic Toss and lifts the player; the player's Tackle is
 * cancelled (CANCELLER_SKY_DROP). Returns the session in that state. */
function chargeOntoPlayer(): BattleSession {
  const session = buildSession()
  const foeCharge = buildMoveAction(session.state, data, 1, 'MOVE_SEISMIC_TOSS')
  stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_TACKLE'), foeCharge)
  expect(session.state.battlers[0]!.volatiles.skyDropped).toBe(true)
  expect(session.state.battlers[0]!.volatiles.skyDroppedBy).toBe(1)
  expect(session.state.battlers[0]!.statuses3 & STATUS3_ON_AIR).toBeTruthy()
  return session
}

/** Turn 2: the foe is flinched, so its locked second turn is cancelled by
 * CANCELLER_FLINCH, which calls CancelMultiTurnMoves and clears STATUS2_MULTIPLETURNS
 * (battle_util.c:3305-3314). The player stays skyDropped. */
function cancelDropWithFlinch(session: BattleSession): void {
  session.state.battlers[1]!.mon.status2 |= STATUS2_FLINCHED
  const foeLockedMove = buildMoveAction(session.state, data, 1, 'MOVE_SEISMIC_TOSS')
  const turn = stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_TACKLE'), foeLockedMove)
  expect(turn.outcome.actions.find((a) => a.battlerId === 1)?.cancelledBy).toBe('FLINCH')
  expect(session.state.battlers[1]!.mon.status2 & STATUS2_MULTIPLETURNS).toBe(0)
  expect(session.state.battlers[0]!.volatiles.skyDropped).toBe(true)
  expect(session.state.battlers[0]!.mon.hp).toBe(session.state.battlers[0]!.mon.maxHp)
}

const switchChosenAction: ChosenAction = { action: 'SWITCH', moveToBeUsed: null, chosenMove: null, target: null }

describe('Cycle s20jb: Sky Drop target freed when the dropper leaves the field', () => {
  it('1. switch-out: the foe switches away and the held player acts normally', () => {
    const session = chargeOntoPlayer()
    cancelDropWithFlinch(session)

    // Turn 3: the foe switches to party slot 1 (battle_main.c:2937-2945 frees the player).
    session.state.battlers[1]!.monToSwitchIntoId = 1
    const ppBefore = session.state.battlers[0]!.mon.pp[0]
    const turn = stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_TACKLE'), switchChosenAction)

    // The switch really happened -- the replacement is on the field.
    expect(session.state.battlers[1]!.mon.speciesId).toBe('SPECIES_MUDKIP')
    expect(session.state.battlers[0]!.volatiles.skyDropped).toBe(false)
    expect(session.state.battlers[0]!.volatiles.shouldClearSkyDrop).toBe(false)
    expect(session.state.battlers[0]!.statuses3 & STATUS3_ON_AIR).toBe(0)
    const playerOutcome = turn.outcome.actions.find((a) => a.battlerId === 0)!
    expect(playerOutcome.cancelledBy).toBeNull()
    expect(playerOutcome.targetDamage ?? 0).toBeGreaterThan(0)
    expect(session.state.battlers[0]!.mon.pp[0]).toBe(ppBefore - 1)
  })

  it('2. negative: without a switch the dropper is still on the field, so the target stays held', () => {
    const session = chargeOntoPlayer()
    cancelDropWithFlinch(session)

    const ppBefore = session.state.battlers[0]!.mon.pp[0]
    const turn = stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_TACKLE'), null)

    expect(session.state.battlers[1]!.mon.speciesId).toBe('SPECIES_PIDGEOT')
    expect(session.state.battlers[0]!.volatiles.skyDropped).toBe(true)
    expect(session.state.battlers[0]!.volatiles.skyDroppedBy).toBe(1)
    const playerOutcome = turn.outcome.actions.find((a) => a.battlerId === 0)!
    expect(playerOutcome.cancelledBy).toBe('SKY_DROP')
    expect(session.state.battlers[0]!.mon.pp[0]).toBe(ppBefore)
  })

  it('3. faint through applyDamage frees the target immediately', () => {
    const dropper = monFor('SPECIES_PIDGEOT', { rawStats: FAST_STATS, moves: ['MOVE_SKY_DROP', null, null, null], pp: [10, 0, 0, 0] })
    const target = monFor('SPECIES_MUDKIP', { rawStats: SLOW_STATS })
    const state = battle(dropper, target, scriptedRng([0]))
    const deps = loopDeps(state, bridgeDamage(state, state.rng))

    executeTurn(state, [useMove(1, 'MOVE_SKY_DROP'), null], deps)
    expect(state.battlers[1]!.volatiles.skyDropped).toBe(true)
    expect(state.battlers[1]!.volatiles.skyDroppedBy).toBe(0)

    const fainted: number[] = []
    applyDamage(state, 0, 100, fainted)
    expect(fainted).toEqual([0])
    // Before any replacement: the target is already free.
    expect(state.battlers[1]!.volatiles.skyDropped).toBe(false)
    expect(state.battlers[1]!.volatiles.shouldClearSkyDrop).toBe(false)
    expect(state.battlers[1]!.statuses3 & STATUS3_ON_AIR).toBe(0)
  })

  it('4. faint at end of turn (poison) frees the target through applyEndTurnHp', () => {
    // Dropper at 1 HP with poison: the charge turn sets the target skyDropped, then
    // the end-of-turn poison residual faints it. No replacement dep, so only
    // applyEndTurnHp can free the target (battle_main.c:3009-3017).
    const dropper = monFor('SPECIES_PIDGEOT', {
      rawStats: FAST_STATS,
      moves: ['MOVE_SKY_DROP', null, null, null],
      pp: [10, 0, 0, 0],
      hp: 1,
      maxHp: 100,
      status1: STATUS1_POISON,
    })
    const target = monFor('SPECIES_MUDKIP', { rawStats: SLOW_STATS })
    const state = battle(dropper, target, scriptedRng([0]))
    const deps = loopDeps(state, bridgeDamage(state, state.rng))

    executeTurn(state, [useMove(1, 'MOVE_SKY_DROP'), null], deps)
    expect(state.battlers[0]!.mon.hp).toBe(0)
    expect(state.battlers[1]!.volatiles.skyDropped).toBe(false)
    expect(state.battlers[1]!.volatiles.shouldClearSkyDrop).toBe(false)
    expect(state.battlers[1]!.statuses3 & STATUS3_ON_AIR).toBe(0)
  })

  it('5. faint integration: after the dropper faints and is replaced, the former target acts', () => {
    const session = chargeOntoPlayer()
    // Put the dropper at 1 HP with poison and flinch it so it does not drop on turn 2;
    // the end-of-turn poison faints it and the foe's reserve replaces it.
    session.state.battlers[1]!.mon.hp = 1
    session.state.battlers[1]!.mon.status1 |= STATUS1_POISON
    session.state.battlers[1]!.mon.status2 |= STATUS2_FLINCHED
    const foeLockedMove = buildMoveAction(session.state, data, 1, 'MOVE_SEISMIC_TOSS')
    const turn2 = stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_TACKLE'), foeLockedMove)
    expect(turn2.outcome.actions.find((a) => a.battlerId === 1)?.cancelledBy).toBe('FLINCH')
    // The end-of-turn faint + replacement path ran.
    expect(session.state.battlers[1]!.mon.speciesId).toBe('SPECIES_MUDKIP')
    expect(session.state.battlers[0]!.volatiles.skyDropped).toBe(false)

    const turn = stepTurn(session, buildMoveAction(session.state, data, 0, 'MOVE_TACKLE'), null)
    const playerOutcome = turn.outcome.actions.find((a) => a.battlerId === 0)!
    expect(playerOutcome.cancelledBy).toBeNull()
    expect(playerOutcome.targetDamage ?? 0).toBeGreaterThan(0)
  })

  it('6. negative: in doubles, a fainting battler that is not the dropper leaves the target held', () => {
    const dropper = monFor('SPECIES_PIDGEOT', { rawStats: FAST_STATS })
    const target = monFor('SPECIES_MUDKIP', { rawStats: SLOW_STATS })
    const innocent = monFor('SPECIES_TREECKO', { rawStats: SLOW_STATS })
    const partner = monFor('SPECIES_TAILLOW', { rawStats: SLOW_STATS })
    const state = createBattleState({
      battlers: [
        createBattlerState(0, dropper, 0),
        createBattlerState(1, target, 0),
        createBattlerState(2, innocent, 1),
        createBattlerState(3, partner, 1),
      ],
      rng: alwaysHit(),
    })
    expect(state.battlersCount).toBe(4)
    state.battlers[1]!.volatiles.skyDropped = true
    state.battlers[1]!.volatiles.skyDroppedBy = 0
    state.battlers[1]!.statuses3 |= STATUS3_ON_AIR

    const fainted: number[] = []
    applyDamage(state, 2, 100, fainted)
    expect(fainted).toEqual([2])
    expect(state.battlers[1]!.volatiles.skyDropped).toBe(true)
    expect(state.battlers[1]!.statuses3 & STATUS3_ON_AIR).toBeTruthy()
  })
})
