/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga8: move-based "wish" Mega Evolution (Rayquaza + Dragon Ascent).
// GetWishMegaEvolutionSpecies (battle_util.c:8112-8122) makes a Mega need no item;
// CanMegaEvolve (:8177-8181) and VARIOUS_HANDLE_MEGA_EVO (battle_script_commands.c:
// 7384-7413) give the wish path its own rules (no Magic Room gate).
import { describe, expect, it } from 'vitest'

import { calcHp, calcStat, DEFAULT_NATURE_STAT_TABLE } from '../stats'
import { B_SIDE_PLAYER } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn, type BattleSession } from './driver/session'
import { canMegaEvolve, getWishMegaEvolutionSpecies, megaEvolveBattler } from './formChange'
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

function rayquazaSession(item?: string): BattleSession {
  return createSession({
    data,
    playerParty: makeParty([
      { species: 'SPECIES_RAYQUAZA', moves: ['MOVE_DRAGON_ASCENT', 'MOVE_SPLASH'], item },
    ]),
    opponentTrainer: trainer([foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH'])]),
    rng: onesRng(),
  })
}

describe('cycle ga8: wish Mega Evolution (Dragon Ascent Rayquaza)', () => {
  it('1. positive: Rayquaza holding an item Mega-evolves because it knows Dragon Ascent', () => {
    const s = rayquazaSession('ITEM_LEFTOVERS')

    // The move used this turn is Splash, not Dragon Ascent: the trigger is the
    // move being KNOWN (party moves, battle_util.c:8177-8181).
    const action = buildMoveAction(s.state, data, 0, 'MOVE_SPLASH')
    expect(action.mega).toBe(true)
    stepTurn(s, action, buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_RAYQUAZA_MEGA')
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_RAYQUAZA_MEGA')
    expect(s.state.mega.alreadyEvolved[0]).toBe(true)

    const partyMon = s.state.sides[B_SIDE_PLAYER].party[0]!
    const expected = expectedStatsFor('SPECIES_RAYQUAZA_MEGA', partyMon.level, partyMon.nature)
    expect(s.state.battlers[0]!.mon.rawStats.atk).toBe(expected.rawStats.atk)
    expect(s.state.battlers[0]!.mon.rawStats.def).toBe(expected.rawStats.def)
    expect(s.state.battlers[0]!.mon.rawStats.spatk).toBe(expected.rawStats.spatk)
    expect(s.state.battlers[0]!.mon.rawStats.spdef).toBe(expected.rawStats.spdef)
    expect(s.state.battlers[0]!.mon.rawStats.spe).toBe(expected.rawStats.spe)
    expect(s.state.battlers[0]!.mon.maxHp).toBe(expected.maxHp)
  })

  it('2. positive: no item is needed (battle_util.c:8177-8181)', () => {
    const s = rayquazaSession()

    const action = buildMoveAction(s.state, data, 0, 'MOVE_SPLASH')
    expect(action.mega).toBe(true)
    stepTurn(s, action, buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_RAYQUAZA_MEGA')
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_RAYQUAZA_MEGA')
  })

  it('3. negative: without Dragon Ascent, neither with an item nor with none', () => {
    for (const item of ['ITEM_LEFTOVERS', undefined]) {
      const s = createSession({
        data,
        playerParty: makeParty([{ species: 'SPECIES_RAYQUAZA', moves: ['MOVE_SPLASH'], item }]),
        opponentTrainer: trainer([foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH'])]),
        rng: onesRng(),
      })

      expect(canMegaEvolve(s.state, 0, data.dataContext)).toBe(false)
      const action = buildMoveAction(s.state, data, 0, 'MOVE_SPLASH')
      expect(action.mega).toBeUndefined()
      stepTurn(s, action, buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

      expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_RAYQUAZA')
      expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_RAYQUAZA')
    }
  })

  it('4. Magic Room: wish Mega still works, item Mega does not', () => {
    // Wish path: CanMegaEvolve's wish branch has no Magic Room check, and
    // BattleScript_WishMegaEvolution (battle_scripts_1.s:8417-8430) has no jumpifroom.
    const wish = rayquazaSession('ITEM_LEFTOVERS')
    wish.state.field.timers.magicRoomTimer = 5
    const wishAction = buildMoveAction(wish.state, data, 0, 'MOVE_SPLASH')
    expect(wishAction.mega).toBe(true)
    stepTurn(wish, wishAction, buildMoveAction(wish.state, data, 1, 'MOVE_SPLASH'))
    expect(wish.state.battlers[0]!.mon.speciesId).toBe('SPECIES_RAYQUAZA_MEGA')

    // Item path: battle_util.c:8161-8163 refuses under Magic Room.
    const stone = createSession({
      data,
      playerParty: makeParty([{ species: 'SPECIES_VENUSAUR', moves: ['MOVE_SPLASH'], item: 'ITEM_VENUSAURITE' }]),
      opponentTrainer: trainer([foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH'])]),
      rng: onesRng(),
    })
    stone.state.field.timers.magicRoomTimer = 5
    expect(canMegaEvolve(stone.state, 0, data.dataContext)).toBe(false)
    const stoneAction = buildMoveAction(stone.state, data, 0, 'MOVE_SPLASH')
    expect(stoneAction.mega).toBeUndefined()
    stepTurn(stone, stoneAction, buildMoveAction(stone.state, data, 1, 'MOVE_SPLASH'))
    expect(stone.state.battlers[0]!.mon.speciesId).toBe('SPECIES_VENUSAUR')
  })

  it('5. negative: already Mega-evolved a party mon this battle (battle_util.c:8148-8158)', () => {
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_VENUSAUR', moves: ['MOVE_SPLASH'], item: 'ITEM_VENUSAURITE' },
        { species: 'SPECIES_RAYQUAZA', moves: ['MOVE_DRAGON_ASCENT', 'MOVE_SPLASH'], item: 'ITEM_LEFTOVERS' },
      ]),
      opponentTrainer: trainer([foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH'])]),
      rng: onesRng(),
    })

    // Turn 1: Venusaur Mega-evolves, setting alreadyEvolved[0].
    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'), buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))
    expect(s.state.mega.alreadyEvolved[0]).toBe(true)

    // Turn 2: switch to Rayquaza. The wish Mega still hits the player-side gate.
    stepTurn(s, SWITCH_ACTION, buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))
    expect(s.state.battlers[0]!.partyIndex).toBe(1)
    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_RAYQUAZA')
    expect(canMegaEvolve(s.state, 0, data.dataContext)).toBe(false)

    const action = buildMoveAction(s.state, data, 0, 'MOVE_SPLASH')
    expect(action.mega).toBeUndefined()
    stepTurn(s, action, buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))
    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_RAYQUAZA')
  })

  it('6. megaEvolveBattler reads the BATTLER moves, not the party moves (battle_script_commands.c:7384-7413)', () => {
    const s = rayquazaSession('ITEM_LEFTOVERS')
    const party = s.state.sides[B_SIDE_PLAYER].party[0]!
    const battler = s.state.battlers[0]!

    // The party mon knows Dragon Ascent, so the party-side check says the wish exists.
    expect(getWishMegaEvolutionSpecies('SPECIES_RAYQUAZA', party.moves, data.dataContext)).toBe('SPECIES_RAYQUAZA_MEGA')

    // But VARIOUS_HANDLE_MEGA_EVO case 0 passes gBattleMons[].moves, not the
    // party mon's. With the battler's own moves lacking Dragon Ascent, no Mega.
    battler.mon.moves = ['MOVE_SPLASH', null, null, null]
    expect(megaEvolveBattler(s.state, 0, s.turnDeps, [])).toBeNull()
    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_RAYQUAZA')

    // Restoring the battler's moves makes the same call succeed from the battler source.
    battler.mon.moves = ['MOVE_DRAGON_ASCENT', null, null, null]
    expect(megaEvolveBattler(s.state, 0, s.turnDeps, [])).toBe('SPECIES_RAYQUAZA_MEGA')
  })

  it('7. TRAINER_DRAKE elite Rayquaza Mega-evolves through the real AI', () => {
    const drake = data.trainersById.get('TRAINER_DRAKE')!
    const rayquaza = drake.parties.elite![5]!
    expect(rayquaza.species).toBe('SPECIES_RAYQUAZA')
    expect(rayquaza.item).toBe('ITEM_LIFE_ORB')
    expect(rayquaza.moves).toContain('MOVE_DRAGON_ASCENT')

    const s = createSession({
      data,
      playerParty: makeParty([{ species: 'SPECIES_MUDKIP', moves: ['MOVE_SPLASH'] }]),
      opponentTrainer: {
        ...drake,
        noSwitching: true,
        forcedDouble: false,
        parties: { ace: [rayquaza], elite: [rayquaza], hell: [rayquaza] },
      },
      tier: 'elite',
      rng: onesRng(),
    })

    // No fixed opponent action: chooseAiAction (battle_controller_opponent.c:1608)
    // sees CanMegaEvolve true and sets `mega`, which StepTurn acts on pre-turn.
    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'))
    expect(s.state.battlers[1]!.mon.speciesId).toBe('SPECIES_RAYQUAZA_MEGA')
  })
})
