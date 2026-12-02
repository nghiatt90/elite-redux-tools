/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ce5e: UndoFormChange on chosen switch-out (battle_util.c:378-380) &
// UndoMegaEvolution on Flame Burst partner faint (battle_main.c:3006-3007).
import { describe, expect, it } from 'vitest'

import { calcHp, calcStat, DEFAULT_NATURE_STAT_TABLE } from '../stats'
import { B_SIDE_OPPONENT, B_SIDE_PLAYER } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn, type BattleSession } from './driver/session'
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

describe('cyclece5e: UndoFormChange on switch-out & Flame Burst partner undoMegaEvolution', () => {
  it('1. chosen switch-out at action 0 reverts gBattlerAttacker (battler 1 = gBattlersCount - 1) and updates stats on re-entry (battle_util.c:380; battle_main.c:4515-4517)', () => {
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_MUDKIP', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([
        foeMon('SPECIES_AEGISLASH_BLADE', 'ABILITY_NONE', ['MOVE_SPLASH']),
        foeMon('SPECIES_RHYDON', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    // Turn 1: switch battler 1 (Aegislash-Blade, gBattlerAttacker = gBattlersCount - 1 at action 0) out to slot 1 (Rhydon).
    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'), SWITCH_ACTION)

    const partyMon = s.state.sides[B_SIDE_OPPONENT].party[0]!
    const expected = expectedStatsFor('SPECIES_AEGISLASH', partyMon.level, partyMon.nature)
    expect(s.state.battlers[1]!.partyIndex).toBe(1)
    expect(partyMon.speciesId).toBe('SPECIES_AEGISLASH')
    expect(partyMon.rawStats).toEqual(expected.rawStats)
    expect(partyMon.maxHp).toBe(expected.maxHp)

    // Turn 2: switch back to slot 0; re-entered battler carries Aegislash (Shield) species and stats.
    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'), SWITCH_ACTION)

    expect(s.state.battlers[1]!.partyIndex).toBe(0)
    expect(s.state.battlers[1]!.mon.speciesId).toBe('SPECIES_AEGISLASH')
    expect(s.state.battlers[1]!.mon.rawStats).toEqual(expected.rawStats)
    expect(s.state.battlers[1]!.mon.maxHp).toBe(expected.maxHp)
  })

  it('2. negative controls: keepOnSwitch form (Mimikyu-Busted) and non-table species (Magikarp) stay unchanged across switch-out', () => {
    const sMimikyu = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_MIMIKYU_BUSTED', moves: ['MOVE_SPLASH'] },
        { species: 'SPECIES_RHYDON', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH'])]),
      rng: onesRng(),
    })

    stepTurn(sMimikyu, SWITCH_ACTION, buildMoveAction(sMimikyu.state, data, 1, 'MOVE_SPLASH'))
    expect(sMimikyu.state.battlers[0]!.partyIndex).toBe(1)
    expect(sMimikyu.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_MIMIKYU_BUSTED')

    stepTurn(sMimikyu, SWITCH_ACTION, buildMoveAction(sMimikyu.state, data, 1, 'MOVE_SPLASH'))
    expect(sMimikyu.state.battlers[0]!.partyIndex).toBe(0)
    expect(sMimikyu.state.battlers[0]!.mon.speciesId).toBe('SPECIES_MIMIKYU_BUSTED')

    const sMagikarp = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_MAGIKARP', moves: ['MOVE_SPLASH'] },
        { species: 'SPECIES_RHYDON', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH'])]),
      rng: onesRng(),
    })

    stepTurn(sMagikarp, SWITCH_ACTION, buildMoveAction(sMagikarp.state, data, 1, 'MOVE_SPLASH'))
    expect(sMagikarp.state.battlers[0]!.partyIndex).toBe(1)
    expect(sMagikarp.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_MAGIKARP')
  })

  it('3. Flame Burst partner faint reverts player-side Mega-evolved partner to base species (battle_main.c:3007)', () => {
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_MUDKIP', moves: ['MOVE_SPLASH'] },
        { species: 'SPECIES_CAMERUPT', moves: ['MOVE_SPLASH'], item: 'ITEM_CAMERUPTITE' },
      ]),
      opponentTrainer: trainer(
        [
          foeMon('SPECIES_CHARIZARD', 'ABILITY_NONE', ['MOVE_FLAME_BURST', 'MOVE_SPLASH']),
          foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH']),
        ],
        { forcedDouble: true },
      ),
      rng: onesRng(),
    })

    // Turn 1: Camerupt Mega-evolves via buildMoveAction (mega: true when canMegaEvolve).
    stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'),
      buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'),
      {
        2: buildMoveAction(s.state, data, 2, 'MOVE_SPLASH'),
        3: buildMoveAction(s.state, data, 3, 'MOVE_SPLASH'),
      },
    )

    expect(s.state.battlers[2]!.mon.speciesId).toBe('SPECIES_CAMERUPT_MEGA')
    expect(s.state.sides[B_SIDE_PLAYER].party[1]!.speciesId).toBe('SPECIES_CAMERUPT_MEGA')
    expect((s.state.mega.evolvedPartyIds[B_SIDE_PLAYER] ?? 0) & (1 << 1)).toBe(1 << 1)
    expect(s.state.mega.playerBaseSpecies[1]).toBe('SPECIES_CAMERUPT')

    // Turn 2: Flame Burst splash faints Mega Camerupt, triggering undoMegaEvolution.
    setHp(s, 2, 1)

    stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'),
      buildMoveAction(s.state, data, 1, 'MOVE_FLAME_BURST', undefined, 0),
      {
        2: buildMoveAction(s.state, data, 2, 'MOVE_SPLASH'),
        3: buildMoveAction(s.state, data, 3, 'MOVE_SPLASH'),
      },
    )

    expect(s.state.battlers[2]!.mon.hp).toBe(0)
    expect(s.state.sides[B_SIDE_PLAYER].party[1]!.speciesId).toBe('SPECIES_CAMERUPT')
    expect(s.state.sides[B_SIDE_PLAYER].party[1]!.hp).toBe(0)
    expect((s.state.mega.evolvedPartyIds[B_SIDE_PLAYER] ?? 0) & (1 << 1)).toBe(0)
    expect(s.state.mega.playerBaseSpecies[1]).toBe('SPECIES_CAMERUPT')
  })

  it('4. negative control: opponent-side Mega partner fainted by Flame Burst splash does not trigger undoMegaEvolution or touch playerBaseSpecies', () => {
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_CHARIZARD', moves: ['MOVE_FLAME_BURST'] },
        { species: 'SPECIES_MUDKIP', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer(
        [
          foeMon('SPECIES_RHYDON', 'ABILITY_NONE', ['MOVE_SPLASH']),
          foeMon('SPECIES_CAMERUPT', 'ABILITY_NONE', ['MOVE_SPLASH'], 'ITEM_CAMERUPTITE'),
        ],
        { forcedDouble: true },
      ),
      rng: onesRng(),
    })

    setHp(s, 3, 1)

    stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_FLAME_BURST', undefined, 1),
      buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'),
      {
        2: buildMoveAction(s.state, data, 2, 'MOVE_SPLASH'),
        3: buildMoveAction(s.state, data, 3, 'MOVE_SPLASH'),
      },
    )

    expect(s.state.battlers[3]!.mon.hp).toBe(0)
    expect(s.state.mega.playerBaseSpecies.every((sp) => sp == null)).toBe(true)
    expect(s.state.sides[B_SIDE_OPPONENT].party[1]!.speciesId).toBe('SPECIES_CAMERUPT_MEGA')
  })
})
