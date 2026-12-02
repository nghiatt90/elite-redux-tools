/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ce5: FaintClearSetData own-battler state clears
// (battle_main.c:2951-2955, :2972-2977, :2981, reached from cleareffectsonfaint
// in BattleScript_FaintAttacker/FaintTarget).
import { describe, expect, it } from 'vitest'

import {
  BATTLER_NONE,
  DEFAULT_STAT_STAGE,
  NUM_BATTLE_STATS,
  STAT_ATK,
  STAT_SPDEF,
  STATUS1_POISON,
  STATUS2_FOCUS_ENERGY,
  STATUS2_WRAPPED,
  STATUS3_MINIMIZED,
  STATUS4_FORESIGHT,
  WEATHER_SANDSTORM_TEMPORARY,
  hasFlag,
} from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn, type BattleSession } from './driver/session'
import type { RandomSource } from './state'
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

function playerParty(moveIds: string[], count = 1) {
  const party = buildPlayerParty(
    Array.from({ length: count }, () => ({ species: 'SPECIES_MUDKIP', level: 50, moves: moveIds })),
    50,
    data,
  )
  for (const slot of party) slot.abilities = { ability: null, innates: [null, null, null] }
  return party
}

function session(foeMons: TrainerMonData[], playerMoves: string[] = ['MOVE_TACKLE'], playerCount = 1): BattleSession {
  return createSession({
    data,
    playerParty: playerParty(playerMoves, playerCount),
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

function seedFainterState(s: BattleSession, battlerId: number): void {
  const b = s.state.battlers[battlerId]!
  b.mon.statStages[STAT_ATK] = 8
  b.mon.statStages[STAT_SPDEF] = 7
  b.mon.status2 = STATUS2_FOCUS_ENERGY
  b.statuses3 = STATUS3_MINIMIZED
  b.statuses4 = STATUS4_FORESIGHT
  b.lastMove = 'MOVE_TACKLE'
  b.lastLandedMove = 'MOVE_TACKLE'
  b.lastHitByType = 'NORMAL'
  b.lastResultingMove = 'MOVE_TACKLE'
  b.lastPrintedMove = 'MOVE_TACKLE'
  b.lastHitBy = 0
  b.sameMoveTurns = 2
}

function expectOwnStateCleared(s: BattleSession, battlerId: number, afterMoveEndTarget = false): void {
  const b = s.state.battlers[battlerId]!
  expect(b.mon.hp).toBe(0)
  for (let i = 0; i < NUM_BATTLE_STATS; i++) {
    expect(b.mon.statStages[i]).toBe(DEFAULT_STAT_STAGE)
  }
  expect(b.mon.status2).toBe(0)
  expect(b.statuses3).toBe(0)
  expect(b.statuses4).toBe(0)
  expect(b.lastMove).toBeNull()
  // MOVEEND_UPDATE_LAST_MOVES (battle_script_commands.c:4760-4769) runs after
  // tryfaintmon and still writes gLastLandedMoves / gLastHitByType on the target.
  if (!afterMoveEndTarget) {
    expect(b.lastLandedMove).toBeNull()
    expect(b.lastHitByType).toBeNull()
  }
  expect(b.lastResultingMove).toBeNull()
  expect(b.lastPrintedMove).toBeNull()
  expect(b.lastHitBy).toBe(BATTLER_NONE)
  expect(b.sameMoveTurns).toBe(0)
}

describe('cyclece5: FaintClearSetData own-battler state clears', () => {
  it('clears statStages, status2, statuses3, statuses4, and last-move fields on lethal hit (applyDamage)', () => {
    const s = session([foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])])
    setHp(s, 1, 1)
    seedFainterState(s, 1)

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_TACKLE'), buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    expectOwnStateCleared(s, 1, true)
  })

  it('negative control: non-lethal hit leaves statStages, status2, statuses3, and statuses4 intact', () => {
    const s = session([foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])])
    setHp(s, 1, 500)
    seedFainterState(s, 1)

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_TACKLE'), buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    const b = s.state.battlers[1]!
    expect(b.mon.hp).toBeGreaterThan(0)
    expect(b.mon.statStages[STAT_ATK]).toBe(8)
    expect(b.mon.statStages[STAT_SPDEF]).toBe(7)
    expect(b.mon.status2).toBe(STATUS2_FOCUS_ENERGY)
    expect(b.statuses3).toBe(STATUS3_MINIMIZED)
    expect(b.statuses4).toBe(STATUS4_FORESIGHT)
  })

  it('clears own state when fainting to sandstorm weather damage (fieldEndTurn.ts)', () => {
    const s = session([foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])], ['MOVE_SPLASH'])
    setHp(s, 1, 1)
    s.state.field.weather = WEATHER_SANDSTORM_TEMPORARY
    s.state.field.weatherDuration = 5
    seedFainterState(s, 1)

    stepTurn(s, null, null)

    expectOwnStateCleared(s, 1, false)
  })

  it('clears own state when fainting to end-turn poison damage (endTurn.ts)', () => {
    const s = session([foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])], ['MOVE_SPLASH'])
    setHp(s, 1, 1)
    s.state.battlers[1]!.mon.status1 = STATUS1_POISON
    seedFainterState(s, 1)

    stepTurn(s, null, null)

    expectOwnStateCleared(s, 1, false)
  })

  it('clears own status2 before cross-link loop so wrapped target still loses STATUS2_WRAPPED', () => {
    const s = session([
      foeMon('SPECIES_MAGIKARP', 'ABILITY_TENTALOCK', ['MOVE_TACKLE']),
      foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_TACKLE']),
    ])
    setHp(s, 0, 235)
    stepTurn(s, null, buildMoveAction(s.state, data, 1, 'MOVE_TACKLE'))
    expect(hasFlag(s.state.battlers[0]!.mon.status2, STATUS2_WRAPPED)).toBe(true)
    expect(s.state.wrappedBy[0]).toBe(1)

    // Hand-built faint clear (also covers Toxic Terrain / Flame Burst sites that call clearFaintedBattlerCrossLinks)
    seedFainterState(s, 1)
    s.state.battlers[1]!.mon.hp = 0
    clearFaintedBattlerCrossLinks(s.state, 1)

    expectOwnStateCleared(s, 1, false)
    expect(hasFlag(s.state.battlers[0]!.mon.status2, STATUS2_WRAPPED)).toBe(false)
  })
})
