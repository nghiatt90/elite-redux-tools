/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ce5h: HandleAction_Switch (src/battle_util.c:380, :406) runs UndoFormChange on the stale
// gBattlerAttacker from before the action on a chosen switch: gBattlersCount - 1 at action 0
// (battle_main.c:4515-4517, :4571-4573, :4605-4607), and the previous action's battler on later
// actions.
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

function makeParty(
  specs: Array<{
    species: string
    moves: string[]
    item?: string
    evs?: { hp: number; atk: number; def: number; spatk: number; spdef: number; spe: number }
  }>,
) {
  const party = buildPlayerParty(
    specs.map((s) => ({ species: s.species, level: 50, moves: s.moves, item: s.item, evs: s.evs })),
    50,
    data,
  )
  for (const slot of party) slot.abilities = { ability: null, innates: [null, null, null] }
  return party
}

describe('cyclece5h: HandleAction_Switch chosen switch runs UndoFormChange on stale gBattlerAttacker', () => {
  it('1. player chosen switch at action 0 reverts opponent (gBattlerAttacker = 1), not player', () => {
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_AEGISLASH_BLADE', moves: ['MOVE_SPLASH'] },
        { species: 'SPECIES_RHYDON', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([
        foeMon('SPECIES_AEGISLASH_BLADE', 'ABILITY_NONE', ['MOVE_SPLASH']),
        foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_AEGISLASH_BLADE')
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_AEGISLASH_BLADE')

    stepTurn(s, SWITCH_ACTION, buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    // Player switched to slot 1, but its own slot 0 kept Aegislash-Blade.
    expect(s.state.battlers[0]!.partyIndex).toBe(1)
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_AEGISLASH_BLADE')
    // Opponent (battler 1 = gBattlersCount - 1) had its party slot reverted to Aegislash.
    expect(s.state.battlers[1]!.partyIndex).toBe(0)
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_AEGISLASH')
  })

  it('2. negative: opponent in a keepOnSwitch form is not reverted by player chosen switch at action 0', () => {
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_RHYDON', moves: ['MOVE_SPLASH'] },
        { species: 'SPECIES_MUDKIP', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([
        foeMon('SPECIES_MIMIKYU_BUSTED', 'ABILITY_NONE', ['MOVE_SPLASH']),
        foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_MIMIKYU_BUSTED')

    stepTurn(s, SWITCH_ACTION, buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    expect(s.state.battlers[0]!.partyIndex).toBe(1)
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_MIMIKYU_BUSTED')
  })

  it('3. second chosen switch in same turn: opponent switch reverts player active slot (left in gBattlerAttacker by action 0)', () => {
    const s = createSession({
      data,
      playerParty: makeParty([
        {
          species: 'SPECIES_ELECTRODE',
          moves: ['MOVE_SPLASH'],
        },
        { species: 'SPECIES_AEGISLASH_BLADE', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([
        foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH']),
        foeMon('SPECIES_RHYDON', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    expect(s.state.sides[B_SIDE_PLAYER].party[1]!.speciesId).toBe('SPECIES_AEGISLASH_BLADE')

    // Player switches first (action 0 -> battler 0 is now at partyIndex 1 = Aegislash-Blade, gBattlerAttacker = 0);
    // opponent switches second (action 1 -> UndoFormChange runs on gBattlerAttacker = 0, partyIndex 1).
    stepTurn(s, SWITCH_ACTION, SWITCH_ACTION)

    expect(s.state.battlers[0]!.partyIndex).toBe(1)
    expect(s.state.battlers[1]!.partyIndex).toBe(1)
    expect(s.state.sides[B_SIDE_PLAYER].party[1]!.speciesId).toBe('SPECIES_AEGISLASH')
  })

  it('4. control: non-switch turn changes no forms', () => {
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_AEGISLASH_BLADE', moves: ['MOVE_SPLASH'] },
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
      buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'),
      buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'),
    )

    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_AEGISLASH_BLADE')
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_AEGISLASH_BLADE')
  })
})
