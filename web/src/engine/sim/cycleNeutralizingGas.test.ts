/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn } from './driver/session'
import { battlerHasSimAbility } from './statBuffs'
import type { RandomSource } from './state'
import type { ChosenAction } from './turnOrder'
import { WEATHER_RAIN_TEMPORARY } from './constants'

const data = loadSimData()

function onesRng(): RandomSource {
  return { random16: () => 1 }
}

function foeMon(
  species: string,
  moves: string[],
  ability = 'ABILITY_NONE',
  item = 'ITEM_NONE',
): TrainerMonData {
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

describe('cycleNeutralizingGas - Neutralizing Gas entry activation, suppression, and exit', () => {
  it('(a) Weezing (Neutralizing Gas, Ability Shield) leads against Articuno-EX-Mega: sets flag, suppresses Articuno abilities & innates, keeps Weezing NG & shielded innates active', () => {
    const party = buildPlayerParty(
      [
        {
          species: 'SPECIES_WEEZING',
          level: 50,
          ability: 'ABILITY_NEUTRALIZING_GAS',
          item: 'ITEM_ABILITY_SHIELD',
          moves: ['MOVE_SLUDGE_BOMB'],
        },
      ],
      50,
      data,
    )
    const articuno = data.dataContext.species('SPECIES_ARTICUNO_EX_MEGA')!
    const articunoAbility = articuno.abilities[0] ?? 'ABILITY_PRESSURE'

    const s = createSession({
      data,
      playerParty: party,
      opponentTrainer: trainer([
        foeMon('SPECIES_ARTICUNO_EX_MEGA', ['MOVE_SPLASH'], articunoAbility),
      ]),
      rng: onesRng(),
    })

    expect(s.state.field.timers.neutralizingGas).toBe(true)

    const weezing = s.state.battlers[0]!
    const foe = s.state.battlers[1]!

    // Weezing's NG is unsuppressable and not suppressed
    expect(
      battlerHasSimAbility(s.state, weezing, 'ABILITY_NEUTRALIZING_GAS', false, 0, false, data.dataContext),
    ).toBe(true)

    // Weezing holds Ability Shield, so its non-unsuppressable innates remain active too
    const weezingInnate = weezing.mon.abilities.innates[0]
    if (weezingInnate) {
      expect(
        battlerHasSimAbility(s.state, weezing, weezingInnate, false, 0, false, data.dataContext),
      ).toBe(true)
    }

    // Articuno's primary ability and all innates are suppressed under NG
    expect(
      battlerHasSimAbility(s.state, foe, articunoAbility, false, 1, false, data.dataContext),
    ).toBe(false)
    for (const innate of foe.mon.abilities.innates) {
      if (!innate) continue
      expect(
        battlerHasSimAbility(s.state, foe, innate, false, 1, false, data.dataContext),
      ).toBe(false)
    }

    // Negative control: without NG on the field, Articuno's ability and innates are active
    const controlParty = buildPlayerParty(
      [{ species: 'SPECIES_SNORLAX', level: 50, ability: 'ABILITY_THICK_FAT', moves: ['MOVE_TACKLE'] }],
      50,
      data,
    )
    const control = createSession({
      data,
      playerParty: controlParty,
      opponentTrainer: trainer([
        foeMon('SPECIES_ARTICUNO_EX_MEGA', ['MOVE_SPLASH'], articunoAbility),
      ]),
      rng: onesRng(),
    })
    expect(control.state.field.timers.neutralizingGas).toBe(false)
    expect(
      battlerHasSimAbility(control.state, control.state.battlers[1]!, articunoAbility, false, 1, false, data.dataContext),
    ).toBe(true)
  })

  it('(b) Weezing switched in mid-battle sets the neutralizingGas flag and suppresses opponent abilities', () => {
    const party = buildPlayerParty(
      [
        { species: 'SPECIES_SNORLAX', level: 50, ability: 'ABILITY_THICK_FAT', moves: ['MOVE_SPLASH'] },
        { species: 'SPECIES_WEEZING', level: 50, ability: 'ABILITY_NEUTRALIZING_GAS', item: 'ITEM_ABILITY_SHIELD', moves: ['MOVE_SPLASH'] },
      ],
      50,
      data,
    )
    const s = createSession({
      data,
      playerParty: party,
      opponentTrainer: trainer([
        foeMon('SPECIES_SNORLAX', ['MOVE_SPLASH'], 'ABILITY_THICK_FAT'),
      ]),
      rng: onesRng(),
    })

    expect(s.state.field.timers.neutralizingGas).toBe(false)
    expect(
      battlerHasSimAbility(s.state, s.state.battlers[1]!, 'ABILITY_THICK_FAT', false, 1, false, data.dataContext),
    ).toBe(true)

    s.state.battlers[0]!.monToSwitchIntoId = 1
    const pSwitch: ChosenAction = { action: 'SWITCH', moveToBeUsed: null, chosenMove: null, target: null }
    const fMove = buildMoveAction(s.state, data, 1, 'MOVE_SPLASH', undefined, 0)
    stepTurn(s, pSwitch, fMove)

    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_WEEZING')
    expect(s.state.field.timers.neutralizingGas).toBe(true)
    expect(
      battlerHasSimAbility(s.state, s.state.battlers[1]!, 'ABILITY_THICK_FAT', false, 1, false, data.dataContext),
    ).toBe(false)
  })

  it('(c1) Weezing switching out clears the flag, restores suppressed abilities, and re-triggers suppressed switch-in abilities', () => {
    const party = buildPlayerParty(
      [
        { species: 'SPECIES_WEEZING', level: 50, ability: 'ABILITY_NEUTRALIZING_GAS', item: 'ITEM_ABILITY_SHIELD', moves: ['MOVE_SPLASH'] },
        { species: 'SPECIES_SNORLAX', level: 50, ability: 'ABILITY_THICK_FAT', moves: ['MOVE_SPLASH'] },
      ],
      50,
      data,
    )
    const s = createSession({
      data,
      playerParty: party,
      opponentTrainer: trainer([
        foeMon('SPECIES_KYOGRE', ['MOVE_SPLASH'], 'ABILITY_DRIZZLE'),
      ]),
      rng: onesRng(),
    })

    // On battle start, NG suppressed Kyogre's Drizzle so rain did NOT start
    expect(s.state.field.timers.neutralizingGas).toBe(true)
    expect(s.state.field.weather & WEATHER_RAIN_TEMPORARY).toBe(0)
    expect(
      battlerHasSimAbility(s.state, s.state.battlers[1]!, 'ABILITY_DRIZZLE', false, 1, false, data.dataContext),
    ).toBe(false)

    // Weezing switches out for Snorlax
    s.state.battlers[0]!.monToSwitchIntoId = 1
    const pSwitch: ChosenAction = { action: 'SWITCH', moveToBeUsed: null, chosenMove: null, target: null }
    const fMove = buildMoveAction(s.state, data, 1, 'MOVE_SPLASH', undefined, 0)
    stepTurn(s, pSwitch, fMove)

    expect(s.state.field.timers.neutralizingGas).toBe(false)
    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_SNORLAX')
    // Party Weezing still retains Neutralizing Gas for future switch-ins
    expect(s.state.sides[0].party[0]!.abilities.ability).toBe('ABILITY_NEUTRALIZING_GAS')
    // Kyogre's Drizzle is unsuppressed and re-triggered on NG exit
    expect(
      battlerHasSimAbility(s.state, s.state.battlers[1]!, 'ABILITY_DRIZZLE', false, 1, false, data.dataContext),
    ).toBe(true)
    expect(s.state.field.weather & WEATHER_RAIN_TEMPORARY).toBe(WEATHER_RAIN_TEMPORARY)
  })

  it('(c2) Weezing fainting clears the flag, writes ABILITY_NONE on field mon, and re-triggers suppressed switch-in abilities', () => {
    const party = buildPlayerParty(
      [
        { species: 'SPECIES_WEEZING', level: 50, ability: 'ABILITY_NEUTRALIZING_GAS', item: 'ITEM_ABILITY_SHIELD', moves: ['MOVE_MEMENTO'] },
        { species: 'SPECIES_SNORLAX', level: 50, ability: 'ABILITY_THICK_FAT', moves: ['MOVE_SPLASH'] },
      ],
      50,
      data,
    )
    // Make Weezing faint in 1 hit
    party[0]!.hp = 1
    party[0]!.rawStats.spe = 1

    const s = createSession({
      data,
      playerParty: party,
      opponentTrainer: trainer([
        foeMon('SPECIES_KYOGRE', ['MOVE_WATER_GUN'], 'ABILITY_DRIZZLE'),
      ]),
      rng: onesRng(),
    })

    expect(s.state.field.timers.neutralizingGas).toBe(true)
    expect(s.state.field.weather & WEATHER_RAIN_TEMPORARY).toBe(0)

    const fMove = buildMoveAction(s.state, data, 1, 'MOVE_WATER_GUN', undefined, 0)
    const pMemento = buildMoveAction(s.state, data, 0, 'MOVE_MEMENTO', undefined, 1)
    stepTurn(s, fMove, pMemento)

    expect(s.state.field.timers.neutralizingGas).toBe(false)
    // Party Weezing still retains its ability
    expect(s.state.sides[0].party[0]!.abilities.ability).toBe('ABILITY_NEUTRALIZING_GAS')
    // Kyogre's Drizzle re-triggered when Weezing fainted
    expect(s.state.field.weather & WEATHER_RAIN_TEMPORARY).toBe(WEATHER_RAIN_TEMPORARY)
  })

  it('(d) An unsuppressable ability stays active under Neutralizing Gas', () => {
    const party = buildPlayerParty(
      [
        { species: 'SPECIES_WEEZING', level: 50, ability: 'ABILITY_NEUTRALIZING_GAS', moves: ['MOVE_SPLASH'] },
      ],
      50,
      data,
    )
    const s = createSession({
      data,
      playerParty: party,
      opponentTrainer: trainer([
        foeMon('SPECIES_KOMALA', ['MOVE_SPLASH'], 'ABILITY_COMATOSE'),
      ]),
      rng: onesRng(),
    })

    expect(s.state.field.timers.neutralizingGas).toBe(true)
    const foe = s.state.battlers[1]!
    expect(
      battlerHasSimAbility(s.state, foe, 'ABILITY_COMATOSE', false, 1, false, data.dataContext),
    ).toBe(true)
  })
})
