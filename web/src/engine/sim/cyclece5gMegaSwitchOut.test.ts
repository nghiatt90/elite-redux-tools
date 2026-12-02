/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ce5g: stop undoing Mega/Primal on a non-faint switch-out.
// UndoMegaEvolution (battle_util.c:8187) is called only on faint (battle_main.c:3007,
// via FaintClearSetData) and at battle end (battle_main.c:4830), not on switch-out.
import { describe, expect, it } from 'vitest'

import { calcHp, calcStat, DEFAULT_NATURE_STAT_TABLE } from '../stats'
import { B_SIDE_OPPONENT, B_SIDE_PLAYER } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn, type BattleSession } from './driver/session'
import { canMegaEvolve } from './formChange'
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

function trainer(mons: TrainerMonData[], opts: { forcedDouble?: boolean } = {}): TrainerData {
  return {
    ...data.trainersById.get('TRAINER_SAWYER_1')!,
    noSwitching: true,
    forcedDouble: opts.forcedDouble ?? false,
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

function expectedStatsFor(speciesId: string, level: number, nature: string) {
  const sp = data.dataContext.species(speciesId)!
  const t = DEFAULT_NATURE_STAT_TABLE
  return {
    rawStats: {
      atk: calcStat(sp.baseStats.atk, 31, 0, level, nature, 'atk', t),
      def: calcStat(sp.baseStats.def, 31, 0, level, nature, 'def', t),
      spatk: calcStat(sp.baseStats.spatk, 31, 0, level, nature, 'spatk', t),
      spdef: calcStat(sp.baseStats.spdef, 31, 0, level, nature, 'spdef', t),
      spe: calcStat(sp.baseStats.spe, 31, 0, level, nature, 'spe', t),
    },
    maxHp: calcHp(sp.baseStats.hp, 31, 0, level, false),
  }
}

describe('cyclece5g: non-faint switch-out preserves player Mega/Primal form', () => {
  it('1. positive: chosen switch-out keeps party mon in Mega form and preserves Mega stats on re-entry', () => {
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_VENUSAUR', moves: ['MOVE_SPLASH'], item: 'ITEM_VENUSAURITE' },
        { species: 'SPECIES_BLASTOISE', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH'])]),
      rng: onesRng(),
    })

    // Turn 1: Venusaur Mega-evolves via buildMoveAction (mega: true).
    const turn1Player = buildMoveAction(s.state, data, 0, 'MOVE_SPLASH')
    expect(turn1Player.mega).toBe(true)
    stepTurn(s, turn1Player, buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_VENUSAUR_MEGA')
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_VENUSAUR_MEGA')

    // Turn 2: player switches out to slot 1 (Blastoise).
    stepTurn(s, SWITCH_ACTION, buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    expect(s.state.battlers[0]!.partyIndex).toBe(1)
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_VENUSAUR_MEGA')
    expect((s.state.mega.evolvedPartyIds[B_SIDE_PLAYER] ?? 0) & 1).toBe(1)
    expect(s.state.mega.playerBaseSpecies[0]).toBe('SPECIES_VENUSAUR')

    // Turn 3: switch back to slot 0; active battler stays Mega Venusaur with Mega Atk/Def stats.
    stepTurn(s, SWITCH_ACTION, buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    const partyMon = s.state.sides[B_SIDE_PLAYER].party[0]!
    const expected = expectedStatsFor('SPECIES_VENUSAUR_MEGA', partyMon.level, partyMon.nature)
    expect(s.state.battlers[0]!.partyIndex).toBe(0)
    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_VENUSAUR_MEGA')
    expect(s.state.battlers[0]!.mon.rawStats.atk).toBe(expected.rawStats.atk)
    expect(s.state.battlers[0]!.mon.rawStats.def).toBe(expected.rawStats.def)
  })

  it('2. no second Mega: after switch-back, another party mon on the same side cannot Mega-evolve (battle_util.c:8150)', () => {
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_VENUSAUR', moves: ['MOVE_HARDEN'], item: 'ITEM_VENUSAURITE' },
        { species: 'SPECIES_CHARIZARD', moves: ['MOVE_HARDEN'], item: 'ITEM_CHARIZARDITE_X' },
      ]),
      opponentTrainer: trainer([foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_HARDEN'])]),
      rng: onesRng(),
    })

    // Turn 1: Venusaur Mega-evolves.
    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_HARDEN'), buildMoveAction(s.state, data, 1, 'MOVE_HARDEN'))
    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_VENUSAUR_MEGA')
    expect(s.state.mega.alreadyEvolved[0]).toBe(true)

    // Turn 2: switch to Charizard (slot 1), then Turn 3: switch back to Venusaur-Mega (slot 0),
    // then Turn 4: switch to Charizard (slot 1).
    stepTurn(s, SWITCH_ACTION, buildMoveAction(s.state, data, 1, 'MOVE_HARDEN'))
    stepTurn(s, SWITCH_ACTION, buildMoveAction(s.state, data, 1, 'MOVE_HARDEN'))
    stepTurn(s, SWITCH_ACTION, buildMoveAction(s.state, data, 1, 'MOVE_HARDEN'))

    expect(s.state.battlers[0]!.partyIndex).toBe(1)
    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_CHARIZARD')
    expect(canMegaEvolve(s.state, 0, data.dataContext)).toBe(false)

    // Turn 5: Charizard uses a move; buildMoveAction omits mega because alreadyEvolved[0] is true.
    const action = buildMoveAction(s.state, data, 0, 'MOVE_HARDEN')
    expect(action.mega).toBeUndefined()
    stepTurn(s, action, buildMoveAction(s.state, data, 1, 'MOVE_HARDEN'))

    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_CHARIZARD')
    expect(s.state.sides[B_SIDE_PLAYER].party[1]!.speciesId).toBe('SPECIES_CHARIZARD')
  })

  it('3. negative control: fainted player Mega mon still reverts to base species (battle_main.c:3007)', () => {
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_VENUSAUR', moves: ['MOVE_SPLASH'], item: 'ITEM_VENUSAURITE' },
        { species: 'SPECIES_BLASTOISE', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([foeMon('SPECIES_CHARIZARD', 'ABILITY_NONE', ['MOVE_TACKLE'])]),
      rng: onesRng(),
    })

    // Turn 1: Venusaur Mega-evolves.
    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'), buildMoveAction(s.state, data, 1, 'MOVE_TACKLE'))
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_VENUSAUR_MEGA')

    // Turn 2: foe KOs Mega Venusaur; faint path calls undoMegaEvolution.
    setHp(s, 0, 1)
    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'), buildMoveAction(s.state, data, 1, 'MOVE_TACKLE'))

    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.hp).toBe(0)
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_VENUSAUR')
    expect((s.state.mega.evolvedPartyIds[B_SIDE_PLAYER] ?? 0) & 1).toBe(0)
  })

  it('4. negative control: opponent-side Mega switch-out does not touch playerBaseSpecies', () => {
    const s = createSession({
      data,
      playerParty: makeParty([{ species: 'SPECIES_MUDKIP', moves: ['MOVE_SPLASH'] }]),
      opponentTrainer: trainer([
        foeMon('SPECIES_VENUSAUR', 'ABILITY_NONE', ['MOVE_SPLASH'], 'ITEM_VENUSAURITE'),
        foeMon('SPECIES_RHYDON', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    // Turn 1: opponent Venusaur Mega-evolves.
    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'), buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))
    expect(s.state.battlers[1]!.mon.speciesId).toBe('SPECIES_VENUSAUR_MEGA')
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_VENUSAUR_MEGA')

    // Turn 2: opponent switches out to slot 1 (Rhydon).
    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'), SWITCH_ACTION)

    expect(s.state.battlers[1]!.partyIndex).toBe(1)
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_VENUSAUR_MEGA')
    expect(s.state.mega.playerBaseSpecies.every((sp) => sp === null)).toBe(true)
  })
})
