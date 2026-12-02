/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ce5b: FaintClearSetData remaining battler/field/history/mega clears
// (battle_main.c:2967-2970, :2980-2986, :2990, :2992-2996, :3000-3005, :3007).
import { describe, expect, it } from 'vitest'

import {
  STATUS1_POISON,
  WEATHER_SANDSTORM_TEMPORARY,
} from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn, type BattleSession } from './driver/session'
import { megaEvolveBattler, type FormChangeDeps } from './formChange'
import { MOVE_HISTORY_COUNT, type RandomSource } from './state'
import { clearFaintedBattlerCrossLinks } from './statusEffects'

const data = loadSimData()

function onesRng(): RandomSource {
  return { random16: () => 1 }
}

function foeMon(species: string, ability: string, moves: string[], item = 'ITEM_NONE'): TrainerMonData {
  return {
    species,
    item,
    nature: 'NATURE_HARDY',
    ability,
    evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
    moves,
    ironPill: false,
    hiddenPowerType: 'TYPE_NORMAL',
  }
}

function trainer(mons: TrainerMonData[]): TrainerData {
  return {
    ...data.trainersById.get('TRAINER_SAWYER_1')!,
    noSwitching: true,
    parties: { ace: mons, elite: mons, hell: mons },
  }
}

function playerParty(moveIds: string[], count = 1, species = 'SPECIES_MUDKIP', item?: string) {
  const party = buildPlayerParty(
    Array.from({ length: count }, () => ({ species, level: 50, moves: moveIds, item })),
    50,
    data,
  )
  for (const slot of party) slot.abilities = { ability: null, innates: [null, null, null] }
  return party
}

function session(
  foeMons: TrainerMonData[],
  playerMoves: string[] = ['MOVE_TACKLE'],
  playerCount = 1,
  playerSpecies = 'SPECIES_MUDKIP',
  playerItem?: string,
): BattleSession {
  return createSession({
    data,
    playerParty: playerParty(playerMoves, playerCount, playerSpecies, playerItem),
    opponentTrainer: trainer(foeMons),
    rng: onesRng(),
  })
}

function setHp(s: BattleSession, battlerId: number, hp: number): void {
  const battler = s.state.battlers[battlerId]!
  battler.mon.hp = hp
  battler.mon.maxHp = Math.max(battler.mon.maxHp, hp)
  const slot = s.state.sides[battlerId & 1].party[battler.partyIndex]
  if (slot) {
    slot.hp = hp
    slot.maxHp = Math.max(slot.maxHp, hp)
  }
}

function minimalFormChangeDeps(): FormChangeDeps {
  return {
    dataContext: data.dataContext,
    grounding: {
      holdEffectOf: () => null,
      monotypeChampType: null,
      isCluelessOnField: false,
      attackerHasMoldBreaker: false,
    },
    hazardTypes: {
      typeChart: data.typeChart,
      inverseTypeChart: data.inverseTypeChart,
      inverseBattle: false,
    },
  }
}

describe('cyclece5b: FaintClearSetData remaining clears', () => {
  it('1. zeroes volatiles & round and sets isFirstTurn = 2 on lethal hit (battle_main.c:2967-2970)', () => {
    const s = session([foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])])
    setHp(s, 1, 1)
    const foe = s.state.battlers[1]!
    foe.volatiles.protectUses = 2
    foe.volatiles.stockpileCounter = 3
    foe.volatiles.substituteHp = 10
    foe.volatiles.isFirstTurn = 0
    foe.round.endured = true
    // Poison faints the 1 HP foe at end of turn after Tackle breaks the Substitute.
    foe.mon.status1 = STATUS1_POISON

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_TACKLE'), buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    expect(foe.mon.hp).toBe(0)
    expect(foe.volatiles.protectUses).toBe(0)
    expect(foe.volatiles.stockpileCounter).toBe(0)
    expect(foe.volatiles.substituteHp).toBe(0)
    // FaintClearSetData sets isFirstTurn = 2; stepTurn's end-of-turn roundStructsClear
    // (turn.ts:798-800) then decrements 2 -> 1 (whereas non-fainting 0 stays 0).
    expect(foe.volatiles.isFirstTurn).toBe(1)
    expect(foe.round.endured).toBe(false)

    // Direct call before roundStructsClear observes isFirstTurn === 2 and round.endured === false.
    foe.volatiles.isFirstTurn = 0
    foe.round.endured = true
    clearFaintedBattlerCrossLinks(s.state, 1, data.dataContext)
    expect(foe.volatiles.isFirstTurn).toBe(2)
    expect(foe.round.endured).toBe(false)
  })

  it('1b. negative control: non-lethal hit leaves volatiles intact', () => {
    const s = session([foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])])
    setHp(s, 1, 500)
    const foe = s.state.battlers[1]!
    foe.volatiles.protectUses = 2
    foe.volatiles.stockpileCounter = 3
    foe.volatiles.substituteHp = 10
    foe.volatiles.isFirstTurn = 0

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'), buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    expect(foe.mon.hp).toBeGreaterThan(0)
    expect(foe.volatiles.protectUses).toBe(2)
    expect(foe.volatiles.stockpileCounter).toBe(3)
    expect(foe.volatiles.substituteHp).toBe(10)
    expect(foe.volatiles.isFirstTurn).toBe(0)
  })

  it('2. resets types to species base types and type3 MYSTERY on faint (battle_main.c:3000-3002)', () => {
    const s = session([foeMon('SPECIES_CHARIZARD', 'ABILITY_NONE', ['MOVE_SPLASH'])])
    setHp(s, 1, 1)
    const foe = s.state.battlers[1]!
    foe.mon.types = ['WATER', 'WATER', 'FLYING']

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_TACKLE'), buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    expect(foe.mon.hp).toBe(0)
    expect(foe.mon.types).toEqual(['FIRE', 'FLYING', 'MYSTERY'])
  })

  it('2b. negative control: non-lethal hit leaves overwritten types intact', () => {
    const s = session([foeMon('SPECIES_CHARIZARD', 'ABILITY_NONE', ['MOVE_SPLASH'])])
    setHp(s, 1, 500)
    const foe = s.state.battlers[1]!
    foe.mon.types = ['WATER', 'WATER', 'FLYING']

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'), buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    expect(foe.mon.hp).toBeGreaterThan(0)
    expect(foe.mon.types).toEqual(['WATER', 'WATER', 'FLYING'])
  })

  it('3. clears battleHistory for the fainter only (battle_main.c:3004-3005, battle_ai_util.c:476-480, :502)', () => {
    const s = session([foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])])
    setHp(s, 1, 1)
    const h = s.state.battleHistory
    h.usedMoves[1][0] = 'MOVE_SPLASH'
    h.moveHistory[1] = Array.from({ length: MOVE_HISTORY_COUNT }, (_, i) => (i === 0 ? 'MOVE_SPLASH' : null))
    h.moveHistoryIndex[1] = 2
    h.itemEffects[1] = 5

    h.usedMoves[0][0] = 'MOVE_TACKLE'
    h.moveHistory[0][0] = 'MOVE_TACKLE'
    h.moveHistoryIndex[0] = 1
    h.itemEffects[0] = 7

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_TACKLE'), buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    expect(s.state.battlers[1]!.mon.hp).toBe(0)
    expect(h.usedMoves[1]).toEqual([null, null, null, null])
    expect(h.moveHistory[1].every((m) => m === null)).toBe(true)
    expect(h.moveHistoryIndex[1]).toBe(0)
    expect(h.itemEffects[1]).toBe(0)

    expect(h.usedMoves[0][0]).toBe('MOVE_TACKLE')
    expect(h.moveHistory[0][0]).toBe('MOVE_TACKLE')
    // The player's own Tackle now records through RecordLastUsedMoveBy
    // (battle_ai_util.c:482-487, called at battle_script_commands.c:4820): the
    // hand-set index 1 pre-increments to 2 and slot 2 holds this turn's move.
    // The foe's faint clears only the FOE's row, so the player's row survives.
    expect(h.moveHistoryIndex[0]).toBe(2)
    expect(h.moveHistory[0][2]).toBe('MOVE_TACKLE')
    expect(h.itemEffects[0]).toBe(7)
  })

  it('3b. negative control: non-lethal hit leaves battleHistory intact', () => {
    const s = session([foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])])
    setHp(s, 1, 500)
    const h = s.state.battleHistory
    h.usedMoves[1][0] = 'MOVE_SPLASH'
    h.moveHistory[1][0] = 'MOVE_SPLASH'
    h.moveHistoryIndex[1] = 2
    h.itemEffects[1] = 5

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'), buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    expect(s.state.battlers[1]!.mon.hp).toBeGreaterThan(0)
    expect(h.usedMoves[1][0]).toBe('MOVE_SPLASH')
    expect(h.moveHistory[1][0]).toBe('MOVE_SPLASH')
    // The foe's own Splash records through RecordLastUsedMoveBy
    // (battle_ai_util.c:482-487, battle_script_commands.c:4820): index 2
    // pre-increments and wraps to 0, writing this turn's move into slot 0.
    // Nothing was cleared -- the row (and its item effect) survives.
    expect(h.moveHistoryIndex[1]).toBe(0)
    expect(h.itemEffects[1]).toBe(5)
  })

  it('4. resets stickyWebUser to 0xff when the fainter was stickyWebUser, leaves 0 intact (battle_main.c:2990)', () => {
    const s1 = session([foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])])
    setHp(s1, 1, 1)
    s1.state.stickyWebUser = 1
    stepTurn(s1, buildMoveAction(s1.state, data, 0, 'MOVE_TACKLE'), buildMoveAction(s1.state, data, 1, 'MOVE_SPLASH'))
    expect(s1.state.battlers[1]!.mon.hp).toBe(0)
    expect(s1.state.stickyWebUser).toBe(0xff)

    const s2 = session([foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])])
    setHp(s2, 1, 1)
    s2.state.stickyWebUser = 0
    stepTurn(s2, buildMoveAction(s2.state, data, 0, 'MOVE_TACKLE'), buildMoveAction(s2.state, data, 1, 'MOVE_SPLASH'))
    expect(s2.state.battlers[1]!.mon.hp).toBe(0)
    expect(s2.state.stickyWebUser).toBe(0)
  })

  it('4b. negative control: non-lethal hit leaves stickyWebUser = 1 intact', () => {
    const s = session([foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])])
    setHp(s, 1, 500)
    s.state.stickyWebUser = 1
    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'), buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))
    expect(s.state.battlers[1]!.mon.hp).toBeGreaterThan(0)
    expect(s.state.stickyWebUser).toBe(1)
  })

  it('5. clears choicedMove, lastTakenMove, and lastTakenMoveFrom at non-applyDamage faint sites (end-turn poison & sandstorm)', () => {
    // End-turn poison (endTurn.ts)
    const sPoison = session([foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])], ['MOVE_SPLASH'])
    setHp(sPoison, 1, 1)
    sPoison.state.battlers[1]!.mon.status1 = STATUS1_POISON
    sPoison.state.battlers[1]!.choicedMove = 'MOVE_TACKLE'
    sPoison.state.lastTakenMove[0] = 'MOVE_TACKLE'
    sPoison.state.lastTakenMove[1] = 'MOVE_TACKLE'
    sPoison.state.lastTakenMoveFrom[1][0] = 'MOVE_TACKLE'
    sPoison.state.lastTakenMoveFrom[0][1] = 'MOVE_TACKLE'

    stepTurn(sPoison, null, null)

    expect(sPoison.state.battlers[1]!.mon.hp).toBe(0)
    expect(sPoison.state.battlers[1]!.choicedMove).toBeNull()
    expect(sPoison.state.lastTakenMove[0]).toBeNull()
    expect(sPoison.state.lastTakenMove[1]).toBeNull()
    expect(sPoison.state.lastTakenMoveFrom[1][0]).toBeNull()
    expect(sPoison.state.lastTakenMoveFrom[0][1]).toBeNull()

    // End-turn sandstorm (fieldEndTurn.ts)
    const sSand = session([foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])], ['MOVE_SPLASH'])
    setHp(sSand, 1, 1)
    sSand.state.field.weather = WEATHER_SANDSTORM_TEMPORARY
    sSand.state.field.weatherDuration = 5
    sSand.state.battlers[1]!.choicedMove = 'MOVE_TACKLE'
    sSand.state.lastTakenMove[0] = 'MOVE_TACKLE'
    sSand.state.lastTakenMoveFrom[1][0] = 'MOVE_TACKLE'
    sSand.state.lastTakenMoveFrom[0][1] = 'MOVE_TACKLE'

    stepTurn(sSand, null, null)

    expect(sSand.state.battlers[1]!.mon.hp).toBe(0)
    expect(sSand.state.battlers[1]!.choicedMove).toBeNull()
    expect(sSand.state.lastTakenMove[0]).toBeNull()
    expect(sSand.state.lastTakenMoveFrom[1][0]).toBeNull()
    expect(sSand.state.lastTakenMoveFrom[0][1]).toBeNull()
  })

  it('5b. negative control: surviving end-turn leaves choicedMove / lastTakenMove intact', () => {
    const s = session([foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])], ['MOVE_SPLASH'])
    setHp(s, 1, 500)
    s.state.battlers[1]!.choicedMove = 'MOVE_TACKLE'
    s.state.lastTakenMove[0] = 'MOVE_TACKLE'
    s.state.lastTakenMoveFrom[1][0] = 'MOVE_TACKLE'

    stepTurn(s, null, null)

    expect(s.state.battlers[1]!.mon.hp).toBeGreaterThan(0)
    expect(s.state.battlers[1]!.choicedMove).toBe('MOVE_TACKLE')
    expect(s.state.lastTakenMove[0]).toBe('MOVE_TACKLE')
    expect(s.state.lastTakenMoveFrom[1][0]).toBe('MOVE_TACKLE')
  })

  it('6. player-side faint from end-turn damage reverts mega evolution; foe-side faint does not touch state.mega (battle_main.c:3007)', () => {
    const sPlayer = session(
      [foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])],
      ['MOVE_SPLASH'],
      1,
      'SPECIES_VENUSAUR',
      'ITEM_VENUSAURITE',
    )
    expect(megaEvolveBattler(sPlayer.state, 0, minimalFormChangeDeps(), [])).toBe('SPECIES_VENUSAUR_MEGA')
    expect(sPlayer.state.mega.evolvedPartyIds[0] & 1).toBe(1)

    setHp(sPlayer, 0, 1)
    sPlayer.state.battlers[0]!.mon.status1 = STATUS1_POISON
    stepTurn(sPlayer, null, null)

    expect(sPlayer.state.battlers[0]!.mon.hp).toBe(0)
    expect(sPlayer.state.sides[0].party[0]!.speciesId).toBe('SPECIES_VENUSAUR')
    expect(sPlayer.state.mega.evolvedPartyIds[0] & 1).toBe(0)

    const sFoe = session([foeMon('SPECIES_VENUSAUR', 'ABILITY_NONE', ['MOVE_SPLASH'], 'ITEM_VENUSAURITE')], ['MOVE_SPLASH'])
    expect(megaEvolveBattler(sFoe.state, 1, minimalFormChangeDeps(), [])).toBe('SPECIES_VENUSAUR_MEGA')
    expect(sFoe.state.mega.evolvedPartyIds[1] & 1).toBe(1)

    setHp(sFoe, 1, 1)
    sFoe.state.battlers[1]!.mon.status1 = STATUS1_POISON
    stepTurn(sFoe, null, null)

    expect(sFoe.state.battlers[1]!.mon.hp).toBe(0)
    expect(sFoe.state.mega.evolvedPartyIds[1] & 1).toBe(1)
  })
})
