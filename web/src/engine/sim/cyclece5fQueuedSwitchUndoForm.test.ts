/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ce5f: UndoFormChange belongs to HandleAction_Switch and runs on gBattlerAttacker
// (battle_util.c:378-383, :771-816, :6128-6153; battle_script_commands.c:7516-7530, :9111-9122).
import { describe, expect, it } from 'vitest'

import { B_SIDE_OPPONENT, B_SIDE_PLAYER } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn } from './driver/session'
import type { RandomSource } from './state'
import type { ChosenAction } from './turnOrder'

const data = loadSimData()

function onesRng(): RandomSource {
  return { random16: () => 1 }
}

const SWITCH_ACTION: ChosenAction = {
  action: 'SWITCH',
  moveToBeUsed: null,
  chosenMove: null,
  target: null,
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
    forcedDouble: false,
    parties: { ace: mons, elite: mons, hell: mons },
  }
}

function makeParty(specs: Array<{ species: string; moves: string[]; item?: string }>) {
  const party = buildPlayerParty(
    specs.map((s) => ({ species: s.species, level: 50, moves: s.moves, item: s.item })),
    50,
    data,
  )
  for (const slot of party) slot.abilities = { ability: null, innates: [null, null, null] }
  return party
}

describe('cyclece5f: UndoFormChange in HandleAction_Switch runs on gBattlerAttacker', () => {
  it('1. Roar: phased target keeps battle form; Roar user (gBattlerAttacker) reverts', () => {
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_AEGISLASH_BLADE', moves: ['MOVE_ROAR'] },
        { species: 'SPECIES_RHYDON', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([
        foeMon('SPECIES_AEGISLASH_BLADE', 'ABILITY_NONE', ['MOVE_SPLASH']),
        foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_ROAR'),
      buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'),
    )

    // Opponent battler 1 was phased out to slot 1 (Mudkip), but its slot 0 keeps Aegislash-Blade.
    expect(s.state.battlers[1]!.partyIndex).toBe(1)
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_AEGISLASH_BLADE')
    // Player battler 0 (gBattlerAttacker) stays on the field, but its party slot reverted to Aegislash.
    expect(s.state.battlers[0]!.partyIndex).toBe(0)
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_AEGISLASH')
  })

  it('2. Dragon Tail: phased target keeps battle form; Dragon Tail user (gBattlerAttacker) reverts', () => {
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_AEGISLASH_BLADE', moves: ['MOVE_DRAGON_TAIL'] },
        { species: 'SPECIES_RHYDON', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([
        foeMon('SPECIES_AEGISLASH_BLADE', 'ABILITY_NONE', ['MOVE_SPLASH']),
        foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_DRAGON_TAIL'),
      buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'),
    )

    expect(s.state.battlers[1]!.partyIndex).toBe(1)
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_AEGISLASH_BLADE')
    expect(s.state.battlers[0]!.partyIndex).toBe(0)
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_AEGISLASH')
  })

  it('3. Eject Pack (EJECT_BUTTON script): holder keeps battle form; stat-lowering move user (gBattlerAttacker on other side) reverts', () => {
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_AEGISLASH_BLADE', moves: ['MOVE_SPLASH'], item: 'ITEM_EJECT_PACK' },
        { species: 'SPECIES_RHYDON', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([
        foeMon('SPECIES_AEGISLASH_BLADE', 'ABILITY_NONE', ['MOVE_CHARM']),
        foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'),
      buildMoveAction(s.state, data, 1, 'MOVE_CHARM'),
    )

    // Eject Pack (BattleScript_EjectButtonActivates) switched battler 0 to slot 1 (Rhydon),
    // while slot 0 kept Aegislash-Blade.
    expect(s.state.battlers[0]!.partyIndex).toBe(1)
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_AEGISLASH_BLADE')
    // Move user (battler 1, gBattlerAttacker) reverted its party slot to Aegislash.
    expect(s.state.battlers[1]!.partyIndex).toBe(0)
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_AEGISLASH')
  })

  it('4. U-turn self switch: user reverts (switcher == gBattlerAttacker)', () => {
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_AEGISLASH_BLADE', moves: ['MOVE_U_TURN'] },
        { species: 'SPECIES_RHYDON', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([
        foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_U_TURN'),
      buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'),
    )

    expect(s.state.battlers[0]!.partyIndex).toBe(1)
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_AEGISLASH')
  })

  it('5. chosen switch at action 0 reverts stale gBattlerAttacker (battler 1), not switcher (battle_util.c:380, :406; battle_main.c:4515-4517)', () => {
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_AEGISLASH_BLADE', moves: ['MOVE_SPLASH'] },
        { species: 'SPECIES_RHYDON', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([
        foeMon('SPECIES_AEGISLASH_BLADE', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    stepTurn(s, SWITCH_ACTION, buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    expect(s.state.battlers[0]!.partyIndex).toBe(1)
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_AEGISLASH_BLADE')
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_AEGISLASH')
  })
})
