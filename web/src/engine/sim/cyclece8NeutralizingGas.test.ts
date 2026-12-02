/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { STATUS3_GASTRO_ACID, WEATHER_SUN_TEMPORARY } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn, type BattleSession } from './driver/session'
import type { RandomSource, SimBattleMon } from './state'

const data = loadSimData()

// Fixed RNG: returns 1 on every draw.
// - accuracy: 1 % 100 = 1 < 100 (100%-acc moves hit)
// - crit: 1 % 24 = 1 !== 0 (no crit)
// - damage roll: 1 % 16 = 1 -> values[15 - 1] = values[14] (99% roll)
function onesRng(): RandomSource {
  return { random16: () => 1 }
}

function foeMon(species: string, moves: string[], item = 'ITEM_NONE'): TrainerMonData {
  return {
    species,
    item,
    nature: 'NATURE_HARDY',
    ability: 'ABILITY_NONE',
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

const noAbilities: SimBattleMon['abilities'] = { ability: null, innates: [null, null, null] }

function makeSession(opts: {
  playerAbilities?: SimBattleMon['abilities']
  defenderAbilities?: SimBattleMon['abilities']
  defenderItem?: string
  weather?: number
  gas?: boolean
  gastroAcid?: boolean
} = {}): BattleSession {
  const party = buildPlayerParty(
    [{ species: 'SPECIES_MUDKIP', level: 50, moves: ['MOVE_SURF', 'MOVE_TACKLE'] }],
    50,
    data,
  )
  party[0]!.abilities = opts.playerAbilities ?? noAbilities
  // Give player high speed so it always moves first cleanly.
  party[0]!.rawStats.spe = 200

  const s = createSession({
    data,
    playerParty: party,
    opponentTrainer: trainer([foeMon('SPECIES_SNORLAX', ['MOVE_SPLASH'], opts.defenderItem ?? 'ITEM_NONE')]),
    rng: onesRng(),
  })

  if (opts.defenderAbilities) {
    s.state.battlers[1]!.mon.abilities = opts.defenderAbilities
  } else {
    s.state.battlers[1]!.mon.abilities = noAbilities
  }
  if (opts.weather !== undefined) {
    s.state.field.weather = opts.weather
  }
  if (opts.gas) {
    s.state.field.timers.neutralizingGas = true
  }
  if (opts.gastroAcid) {
    s.state.battlers[1]!.statuses3 |= STATUS3_GASTRO_ACID
  }
  return s
}

function runPlayerMove(s: BattleSession, moveId: string): number {
  const foeBefore = s.state.battlers[1]!.mon.hp
  const pAction = buildMoveAction(s.state, data, 0, moveId, undefined, 1)
  const fAction = buildMoveAction(s.state, data, 1, 'MOVE_SPLASH', undefined, 0)
  stepTurn(s, pAction, fAction)
  return foeBefore - s.state.battlers[1]!.mon.hp
}

describe('cyclece8 - Neutralizing Gas / Gastro Acid suppress battler own ability slots in damage step', () => {
  it('1. Defender innate ABILITY_ICE_SCALES under Neutralizing Gas takes full (control) special damage', () => {
    const control = runPlayerMove(makeSession(), 'MOVE_SURF')
    const underGas = runPlayerMove(
      makeSession({
        defenderAbilities: { ability: null, innates: ['ABILITY_ICE_SCALES', null, null] },
        gas: true,
      }),
      'MOVE_SURF',
    )
    const gasOff = runPlayerMove(
      makeSession({
        defenderAbilities: { ability: null, innates: ['ABILITY_ICE_SCALES', null, null] },
      }),
      'MOVE_SURF',
    )

    expect(underGas).toBe(control)
    // ICE_SCALES (MUL(0.5)) runs in CalculateAbilityMultipliers before STAB/roll,
    // so floor(base * 0.5) * 1.5 truncates slightly below floor(control / 2) (16 vs 34).
    expect(gasOff).toBe(16)
    expect(underGas).toBeGreaterThan(gasOff * 1.9)
  })

  it('2. Defender innate ABILITY_ICE_SCALES with gas off halves special damage (negative case)', () => {
    const control = runPlayerMove(makeSession(), 'MOVE_SURF')
    const gasOff = runPlayerMove(
      makeSession({
        defenderAbilities: { ability: null, innates: ['ABILITY_ICE_SCALES', null, null] },
      }),
      'MOVE_SURF',
    )

    expect(gasOff).toBeLessThan(control)
    expect(gasOff).toBe(16)
  })

  it('3. Defender innate ABILITY_ICE_SCALES suppressed by STATUS3_GASTRO_ACID takes full damage', () => {
    const control = runPlayerMove(makeSession(), 'MOVE_SURF')
    const gastro = runPlayerMove(
      makeSession({
        defenderAbilities: { ability: null, innates: ['ABILITY_ICE_SCALES', null, null] },
        gastroAcid: true,
      }),
      'MOVE_SURF',
    )

    expect(gastro).toBe(control)
  })

  it('4. Defender holding ITEM_ABILITY_SHIELD under Neutralizing Gas keeps ABILITY_ICE_SCALES active', () => {
    const gasOff = runPlayerMove(
      makeSession({
        defenderAbilities: { ability: null, innates: ['ABILITY_ICE_SCALES', null, null] },
      }),
      'MOVE_SURF',
    )
    const shieldUnderGas = runPlayerMove(
      makeSession({
        defenderAbilities: { ability: null, innates: ['ABILITY_ICE_SCALES', null, null] },
        defenderItem: 'ITEM_ABILITY_SHIELD',
        gas: true,
      }),
      'MOVE_SURF',
    )

    expect(shieldUnderGas).toBe(gasOff)
  })

  it('5. Unsuppressable defender ability (ABILITY_FLOWER_GIFT in sun) stays active under Neutralizing Gas', () => {
    const sunControl = runPlayerMove(
      makeSession({ weather: WEATHER_SUN_TEMPORARY }),
      'MOVE_SURF',
    )
    const flowerGiftGasOff = runPlayerMove(
      makeSession({
        weather: WEATHER_SUN_TEMPORARY,
        defenderAbilities: { ability: 'ABILITY_FLOWER_GIFT', innates: [null, null, null] },
      }),
      'MOVE_SURF',
    )
    const flowerGiftUnderGas = runPlayerMove(
      makeSession({
        weather: WEATHER_SUN_TEMPORARY,
        defenderAbilities: { ability: 'ABILITY_FLOWER_GIFT', innates: [null, null, null] },
        gas: true,
      }),
      'MOVE_SURF',
    )

    expect(flowerGiftGasOff).toBeLessThan(sunControl)
    expect(flowerGiftUnderGas).toBe(flowerGiftGasOff)
  })

  it('6. Attacker with suppressible onOffensiveMultiplier ability (ABILITY_TOUGH_CLAWS) deals base damage under Neutralizing Gas', () => {
    const control = runPlayerMove(makeSession(), 'MOVE_TACKLE')
    const toughClawsGasOff = runPlayerMove(
      makeSession({
        playerAbilities: { ability: 'ABILITY_TOUGH_CLAWS', innates: [null, null, null] },
      }),
      'MOVE_TACKLE',
    )
    const toughClawsUnderGas = runPlayerMove(
      makeSession({
        playerAbilities: { ability: 'ABILITY_TOUGH_CLAWS', innates: [null, null, null] },
        gas: true,
      }),
      'MOVE_TACKLE',
    )

    expect(toughClawsGasOff).toBeGreaterThan(control)
    expect(toughClawsUnderGas).toBe(control)
  })
})
