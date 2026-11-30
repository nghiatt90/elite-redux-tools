/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle s20m: ability Speed modifiers in turn order.
//
// GetSpeedFromAbilities, src/battle_main.c:4167-4189, loops over every battler on
// the field and runs each unsuppressed slot's onStat hook with STAT_SPEED, then
// applies the Quick Feet exemption from the paralysis drop (:4185). The per-ability
// bodies are src/abilities.cc lambdas; every expected number below is derived from
// those lines, not copied from simulator output:
//   - weather Speed abilities   *1.5   (:896-900 swift swim family, :904-908 sun,
//                                       :2123 sand, :2773 hail, :10424 sun or hail,
//                                       :7883 fog)
//   - terrain Speed abilities   *1.5   (:2825 electric, :12572 grassy)
//   - Lead/Chrome Coat          *0.9   (:3910)
//   - Light Metal               *1.3   (:1965)
//   - Terastal Treasure         *0.8   (:8812)
//   - Thick Blubber             *0.5   (:10813)
//   - Quick Feet                *1.5, and no paralysis halving (:1577, :4185)
//   - Unburden / Sugar Rush     *2     (:1478)
//   - Slow Start                /2 while the timer runs (:1742)
//   - Protosynthesis/Quark      *1.5 on Speed (:6969)
//   - Aerilate                  *1.1 Flying holder / Flying-resolved move (:2502)
//   - Polarity                  *1.3 when Speed is the highest stat (:1237)
//   - Rat King                  *1.5 when the stat owner's BST < 400 (:10825)
//   - Eternal Flower            *0.8 from the OTHER side on a mega owner (:11658)
//
// Every number is truncated by applySpeedAbilities after each hook, exactly as the
// C's integer `*stat *= x` truncates at each step.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildFightSetup } from './driver/policyComparison'
import { outspeeds } from './driver/rolePolicy'
import { buildMoveAction, aiDamageDepsFor, createSession, stepTurn, type BattleSession, type StepResult } from './driver/session'
import { shouldUseItem } from './ai/aiShouldSwitch'
import { STATUS1_PARALYSIS, STATUS3_GASTRO_ACID, STATUS4_ELECTRIFIED } from './constants'
import type { RandomSource } from './state'
import { buildTurnOrderContext } from './turn'
import { TOTAL_SPEED_FULL, getBattlerTotalSpeedStat, type ChosenAction } from './turnOrder'

const data = loadSimData()

const mon = (species: string, moves: string[], overrides: Partial<TrainerMonData> = {}): TrainerMonData => ({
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

const parties = (mons: TrainerMonData[]) => ({ ace: mons, elite: mons, hell: mons })

const opponent = (mons: TrainerMonData[], overrides: Partial<TrainerData> = {}): TrainerData => ({
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: parties(mons),
  ...overrides,
})

function session(playerMons: PlayerMonSpec[], foeMons: TrainerMonData[], rng: RandomSource = constantRng(0)): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons),
    rng,
  })
}

/** A DOUBLE battle: the trainer's `forcedDouble` makes the default format one
 * (driver/session.ts SessionOptions.format), so battlers 0/2 are the player side
 * and 1/3 the opponent side. */
function doublesSession(playerMons: PlayerMonSpec[], foeMons: TrainerMonData[]): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons, { forcedDouble: true }),
    rng: constantRng(0),
  })
}

/** Set the RAW Speed stat (battler's live mon and the party copy), so every expected
 * total below follows only from the ability lines in GetSpeedFromAbilities. */
function setRawSpeed(s: BattleSession, battlerId: number, spe: number): void {
  s.state.battlers[battlerId]!.mon.rawStats.spe = spe
  const party = s.state.sides[battlerId & 1].party[s.state.battlers[battlerId]!.partyIndex]
  if (party) party.rawStats.spe = spe
}

/** Set several raw stats; used by the highest-stat abilities (Polarity,
 * Protosynthesis, Quark Drive). */
function setRawStats(
  s: BattleSession,
  battlerId: number,
  stats: Partial<Record<'atk' | 'def' | 'spatk' | 'spdef' | 'spe', number>>,
): void {
  const battler = s.state.battlers[battlerId]!
  Object.assign(battler.mon.rawStats, stats)
  const party = s.state.sides[battlerId & 1].party[battler.partyIndex]
  if (party) Object.assign(party.rawStats, stats)
}

/** getBattlerTotalSpeedStat with the session's own live turn-order context -- never a
 * hand-built context. A move id is supplied only where the ability reads one (Aerilate). */
function totalSpeedWithMove(s: BattleSession, battlerId: number, moveId: string | null): number {
  return getBattlerTotalSpeedStat(
    s.state,
    battlerId,
    TOTAL_SPEED_FULL,
    moveId,
    buildTurnOrderContext(s.state, s.turnDeps),
    s.data.statStageRatios,
  )
}

function totalSpeed(s: BattleSession, battlerId: number): number {
  return totalSpeedWithMove(s, battlerId, null)
}

/** A RandomSource that returns one fixed u16 forever. */
function constantRng(value: number): RandomSource & { calls: number } {
  const r = {
    calls: 0,
    random16: () => {
      r.calls++
      return value
    },
  }
  return r
}

function moveAction(s: BattleSession, battlerId: number, moveId: string) {
  return buildMoveAction(s.state, s.data, battlerId, moveId)
}

const SWITCH_ACTION: ChosenAction = { action: 'SWITCH', moveToBeUsed: null, chosenMove: null, target: null }

/** Who acted first: the first recorded action, not just the speed number. */
function firstToAct(result: StepResult): number | undefined {
  return result.outcome.actions[0]?.battlerId
}

function play(
  s: BattleSession,
  playerMove = 'MOVE_TACKLE',
  foeMove = 'MOVE_TACKLE',
  foeAction?: ChosenAction,
): StepResult {
  return stepTurn(s, moveAction(s, 0, playerMove), foeAction ?? moveAction(s, 1, foeMove))
}

/** A player mon whose only footprint is the ability under test. SPECIES_MUDKIP's
 * innates (Torrent, Field Explorer, Water Veil) touch no Speed stat. */
const speedPlayer = (ability: string, extra: Partial<PlayerMonSpec> = {}): PlayerMonSpec => ({
  species: 'SPECIES_MUDKIP',
  level: 50,
  ability,
  moves: ['MOVE_TACKLE'],
  ...extra,
})

/** The foe only needs an ability slot that sets weather/terrain at battle start. */
const setterFoe = (ability: string): TrainerMonData => mon('SPECIES_MUDKIP', ['MOVE_TACKLE'], { ability })

describe('s20m A - GetSpeedFromAbilities table (battle_main.c:4167-4176)', () => {
  /** Raw Speed 101, no stages, no items, no other Speed abilities. */
  function speedOf(ability: string, foeAbility: string | null): number {
    const foe = foeAbility ? setterFoe(foeAbility) : mon('SPECIES_MUDKIP', ['MOVE_TACKLE'])
    const s = session([speedPlayer(ability)], [foe])
    setRawSpeed(s, 0, 101)
    return totalSpeed(s, 0)
  }

  it('rain family: Swift Swim and its aliases *1.5 -> 151 (abilities.cc:896-900)', () => {
    for (const ability of [
      'ABILITY_SWIFT_SWIM',
      'ABILITY_ATLANTIC_RULER',
      'ABILITY_BREAKWATER',
      'ABILITY_PROPELLER_TAIL',
      'ABILITY_SEABORNE',
      'ABILITY_WAY_OF_SWIFTNESS',
    ]) {
      expect(speedOf(ability, 'ABILITY_DRIZZLE'), ability).toBe(151)
    }
  })

  it('sun family: Chlorophyll, Big Leaves, Rite of Spring *1.5 -> 151 (abilities.cc:904-908)', () => {
    for (const ability of ['ABILITY_CHLOROPHYLL', 'ABILITY_BIG_LEAVES', 'ABILITY_RITE_OF_SPRING']) {
      expect(speedOf(ability, 'ABILITY_DROUGHT'), ability).toBe(151)
    }
  })

  it('Sand Rush in sandstorm: *1.5 -> 151 (abilities.cc:2123)', () => {
    expect(speedOf('ABILITY_SAND_RUSH', 'ABILITY_SAND_STREAM')).toBe(151)
  })

  it('hail family: Slush Rush, Glacial Ghost, Ice Pick *1.5 -> 151 (abilities.cc:2773)', () => {
    for (const ability of ['ABILITY_SLUSH_RUSH', 'ABILITY_GLACIAL_GHOST', 'ABILITY_ICE_PICK']) {
      expect(speedOf(ability, 'ABILITY_SNOW_WARNING'), ability).toBe(151)
    }
  })

  it('Thermal Slide in sun or hail: *1.5 -> 151 (abilities.cc:10424)', () => {
    expect(speedOf('ABILITY_THERMAL_SLIDE', 'ABILITY_DROUGHT')).toBe(151)
    expect(speedOf('ABILITY_THERMAL_SLIDE', 'ABILITY_SNOW_WARNING')).toBe(151)
  })

  it('Ethereal Rush in fog: *1.5 -> 151 (abilities.cc:7883)', () => {
    expect(speedOf('ABILITY_ETHEREAL_RUSH', 'ABILITY_LOW_VISIBILITY')).toBe(151)
  })

  it('Surge Surfer on Electric Terrain: *1.5 -> 151 (abilities.cc:2825)', () => {
    expect(speedOf('ABILITY_SURGE_SURFER', 'ABILITY_ELECTRIC_SURGE')).toBe(151)
  })

  it('Jungle Fever on Grassy Terrain: *1.5 -> 151 (abilities.cc:12572)', () => {
    expect(speedOf('ABILITY_JUNGLE_FEVER', 'ABILITY_GRASSY_SURGE')).toBe(151)
  })

  it('Lead Coat and Chrome Coat: *0.9 -> 90 (abilities.cc:3910)', () => {
    expect(speedOf('ABILITY_LEAD_COAT', null)).toBe(90)
    expect(speedOf('ABILITY_CHROME_COAT', null)).toBe(90)
  })

  it('Light Metal: *1.3 -> 131 (abilities.cc:1965)', () => {
    expect(speedOf('ABILITY_LIGHT_METAL', null)).toBe(131)
  })

  it('Terastal Treasure: *0.8 -> 80 (abilities.cc:8812)', () => {
    expect(speedOf('ABILITY_TERASTAL_TREASURE', null)).toBe(80)
  })

  it('Thick Blubber: *0.5 -> 50 (abilities.cc:10813)', () => {
    expect(speedOf('ABILITY_THICK_BLUBBER', null)).toBe(50)
  })
})

describe('s20m B - negative conditions (the no-condition control)', () => {
  function speedOf(ability: string): number {
    const s = session([speedPlayer(ability)], [mon('SPECIES_MUDKIP', ['MOVE_TACKLE'])])
    setRawSpeed(s, 0, 101)
    return totalSpeed(s, 0)
  }

  it('Chlorophyll, Sand Rush, Slush Rush and Surge Surfer do nothing without their field', () => {
    for (const ability of ['ABILITY_CHLOROPHYLL', 'ABILITY_SAND_RUSH', 'ABILITY_SLUSH_RUSH', 'ABILITY_SURGE_SURFER']) {
      expect(speedOf(ability), ability).toBe(101)
    }
  })

  it('weather Speed abilities do nothing in clear weather', () => {
    for (const ability of ['ABILITY_SWIFT_SWIM', 'ABILITY_THERMAL_SLIDE', 'ABILITY_ETHEREAL_RUSH']) {
      expect(speedOf(ability), ability).toBe(101)
    }
  })
})

describe('s20m C - Swift Swim turn order', () => {
  it('in rain a raw-100 Swift Swim mon outruns a raw-140 foe; in clear weather it does not', () => {
    // battle_main.c:4191-4206: GetSpeedFromAbilities before Tailwind/Swamp/item, so
    // 100 * 1.5 = 150 > 140. The order asserts the recorded action, not the number.
    const wet = session([speedPlayer('ABILITY_SWIFT_SWIM')], [setterFoe('ABILITY_DRIZZLE')])
    setRawSpeed(wet, 0, 100)
    setRawSpeed(wet, 1, 140)
    expect(totalSpeed(wet, 0)).toBe(150)
    expect(firstToAct(play(wet))).toBe(0)

    const dry = session([speedPlayer('ABILITY_SWIFT_SWIM')], [mon('SPECIES_MUDKIP', ['MOVE_TACKLE'])])
    setRawSpeed(dry, 0, 100)
    setRawSpeed(dry, 1, 140)
    expect(totalSpeed(dry, 0)).toBe(100)
    expect(firstToAct(play(dry))).toBe(1)
  })

  it('Swift Swim does not draw RNG: the speed path is pure', () => {
    const rng = constantRng(0)
    const s = session([speedPlayer('ABILITY_SWIFT_SWIM')], [setterFoe('ABILITY_DRIZZLE')], rng)
    setRawSpeed(s, 0, 100)
    const before = rng.calls
    expect(totalSpeed(s, 0)).toBe(150)
    expect(rng.calls).toBe(before)
  })
})

describe('s20m D - suppression by field effects', () => {
  it('Utility Umbrella removes the rain boost from its holder', () => {
    // IsBattlerWeatherAffected, battle_util.c:8644-8652: sun/rain flags are not seen by
    // a holder whose item resolves to HOLD_EFFECT_UTILITY_UMBRELLA.
    const withUmbrella = session(
      [speedPlayer('ABILITY_SWIFT_SWIM', { item: 'ITEM_UTILITY_UMBRELLA' })],
      [setterFoe('ABILITY_DRIZZLE')],
    )
    setRawSpeed(withUmbrella, 0, 101)
    expect(totalSpeed(withUmbrella, 0)).toBe(101)

    const without = session([speedPlayer('ABILITY_SWIFT_SWIM')], [setterFoe('ABILITY_DRIZZLE')])
    setRawSpeed(without, 0, 101)
    expect(totalSpeed(without, 0)).toBe(151)
  })

  it('Cloud Nine or Air Lock on the field removes the boost of rain already up', () => {
    // In this hack Cloud Nine/Air Lock's onEntry pushes BattleScript_AnnounceAirLockCloudNine
    // (abilities.cc:652-657), whose `removeweather` (battle_scripts_1.s:11194-11205) clears
    // the rain when it resolves -- so the boost disappears with the weather. Rain is set
    // first (turn 1), then the foe switches the suppressor in, because
    // TryChangeBattleWeather refuses to set weather while WEATHER_HAS_EFFECT is false
    // (battle_util.c:3721-3743).
    for (const suppressor of ['ABILITY_CLOUD_NINE', 'ABILITY_AIR_LOCK']) {
      const s = session(
        [
          {
            species: 'SPECIES_MUDKIP',
            level: 50,
            ability: 'ABILITY_SWIFT_SWIM',
            moves: ['MOVE_RAIN_DANCE', 'MOVE_TACKLE'],
          },
        ],
        [mon('SPECIES_MUDKIP', ['MOVE_CELEBRATE']), mon('SPECIES_MUDKIP', ['MOVE_CELEBRATE'], { ability: suppressor })],
      )
      setRawSpeed(s, 0, 100)
      // Turn 1: the player sets rain; no suppressor is out yet.
      play(s, 'MOVE_RAIN_DANCE', 'MOVE_CELEBRATE')
      expect(totalSpeed(s, 0)).toBe(150)
      // Turn 2: the foe switches the suppressor in; its entry clears the weather.
      s.state.battlers[1]!.monToSwitchIntoId = 1
      play(s, 'MOVE_TACKLE', 'MOVE_TACKLE', SWITCH_ACTION)
      expect(s.state.battlers[1]!.mon.abilities.ability).toBe(suppressor)
      expect(s.state.field.weather).toBe(0)
      expect(totalSpeed(s, 0)).toBe(100)
    }
  })

  it('Gastro Acid suppresses an innate Speed ability', () => {
    // SPECIES_SANDSHREW's innate 1 is Sand Rush; its ability slot holds Sand Stream,
    // which sets sandstorm on switch-in. The innate boost must apply (151), then
    // STATUS3_GASTRO_ACID must blank it (IsSuppressed, battle_util.c:9253-9261).
    const s = session(
      [
        {
          species: 'SPECIES_SANDSHREW',
          level: 50,
          ability: 'ABILITY_SAND_STREAM',
          moves: ['MOVE_CELEBRATE', 'MOVE_TACKLE'],
        },
      ],
      [mon('SPECIES_MUDKIP', ['MOVE_GASTRO_ACID'])],
    )
    setRawSpeed(s, 0, 101)
    expect(s.state.battlers[0]!.mon.abilities.innates[1]).toBe('ABILITY_SAND_RUSH')
    expect(totalSpeed(s, 0)).toBe(151)
    play(s, 'MOVE_CELEBRATE', 'MOVE_GASTRO_ACID')
    expect(s.state.battlers[0]!.statuses3 & STATUS3_GASTRO_ACID).toBeTruthy()
    // Sandstorm is still up; only the innate ability is suppressed.
    expect(s.state.field.weather).not.toBe(0)
    expect(totalSpeed(s, 0)).toBe(101)
  })
})

describe('s20m E - Quick Feet and paralysis', () => {
  it('paralysed Quick Feet mon keeps 101 * 1.5 = 151; the same mon without it halves to 50', () => {
    // Quick Feet: statId == STAT_SPEED && HasAnyStatusOrAbility -> *1.5 (abilities.cc:1577).
    // The paralysis drop is skipped for BATTLER_HAS_ABILITY(.., QUICK_FEET)
    // (battle_main.c:4185), so without it 101 / 2 = 50.
    const withFeet = session([speedPlayer('ABILITY_QUICK_FEET')], [mon('SPECIES_MUDKIP', ['MOVE_THUNDER_WAVE'])])
    setRawSpeed(withFeet, 0, 101)
    setRawSpeed(withFeet, 1, 140)
    expect(totalSpeed(withFeet, 0)).toBe(101)
    play(withFeet, 'MOVE_TACKLE', 'MOVE_THUNDER_WAVE')
    expect(withFeet.state.battlers[0]!.mon.status1 & STATUS1_PARALYSIS).toBeTruthy()
    expect(totalSpeed(withFeet, 0)).toBe(151)
    expect(firstToAct(play(withFeet, 'MOVE_TACKLE', 'MOVE_TACKLE'))).toBe(0)

    const noFeet = session([speedPlayer('ABILITY_GUTS')], [mon('SPECIES_MUDKIP', ['MOVE_THUNDER_WAVE'])])
    setRawSpeed(noFeet, 0, 101)
    setRawSpeed(noFeet, 1, 140)
    play(noFeet, 'MOVE_TACKLE', 'MOVE_THUNDER_WAVE')
    expect(noFeet.state.battlers[0]!.mon.status1 & STATUS1_PARALYSIS).toBeTruthy()
    expect(totalSpeed(noFeet, 0)).toBe(50)
    expect(firstToAct(play(noFeet, 'MOVE_TACKLE', 'MOVE_TACKLE'))).toBe(1)
  })
})

describe('s20m F - item-loss abilities', () => {
  it('Unburden and Sugar Rush double Speed after a real Fling consumes the berry', () => {
    // Unburden: GetAbilityState(battler, ability) -> *2 (abilities.cc:1478), set by
    // UpdateBattlerItem(battler, NONE) (battle_script_commands.c:2214). Fling's
    // VARIOUS_TRY_FLING calls clearBattlerItem (battle_script_commands.c:8402-8433).
    for (const ability of ['ABILITY_UNBURDEN', 'ABILITY_SUGAR_RUSH']) {
      const s = session(
        [
          {
            species: 'SPECIES_MUDKIP',
            level: 50,
            ability,
            item: 'ITEM_SITRUS_BERRY',
            moves: ['MOVE_FLING', 'MOVE_TACKLE'],
          },
        ],
        [mon('SPECIES_MUDKIP', ['MOVE_CELEBRATE'])],
      )
      setRawSpeed(s, 0, 101)
      expect(totalSpeed(s, 0)).toBe(101)
      play(s, 'MOVE_FLING', 'MOVE_CELEBRATE')
      expect(s.state.battlers[0]!.mon.itemId).toBeNull()
      expect(totalSpeed(s, 0)).toBe(202)
    }
  })
})

describe('s20m G - Slow Start', () => {
  it('halves Speed while the switch-in timer runs, then restores it when the timer ends', () => {
    // onEntry sets slowStartTimer = 5 (abilities.cc:1744); onStat divides Speed by 2
    // while it is nonzero (abilities.cc:1742); ENDTURN_SLOW_START decrements it
    // (battle_util.c:2930-2941). The timer is produced by the switch-in itself.
    const s = session(
      [
        {
          species: 'SPECIES_MUDKIP',
          level: 50,
          ability: 'ABILITY_SLOW_START',
          moves: ['MOVE_CELEBRATE'],
        },
      ],
      [mon('SPECIES_MUDKIP', ['MOVE_CELEBRATE'])],
    )
    setRawSpeed(s, 0, 101)
    expect(s.state.battlers[0]!.volatiles.slowStartTimer).toBe(5)
    expect(totalSpeed(s, 0)).toBe(50)
    for (let turn = 0; turn < 4; turn++) play(s, 'MOVE_CELEBRATE', 'MOVE_CELEBRATE')
    // Four ENDTURN_SLOW_START decrements leave the timer at 1, so the halving still applies.
    expect(s.state.battlers[0]!.volatiles.slowStartTimer).toBe(1)
    expect(totalSpeed(s, 0)).toBe(50)
    play(s, 'MOVE_CELEBRATE', 'MOVE_CELEBRATE')
    expect(s.state.battlers[0]!.volatiles.slowStartTimer).toBe(0)
    expect(totalSpeed(s, 0)).toBe(101)
  })
})

describe('s20m H - Paradox boosts', () => {
  it('Protosynthesis boosts Speed *1.5 once the sim sets sun', () => {
    // abilities.cc:6927-6967: onEntry/onWeather activate ParadoxBoost and store the
    // highest stat; onStat multiplies 1.5x for Speed (abilities.cc:6969-6979).
    // High stats are assigned by hand; the WEATHER is the sim's Sunshine Day.
    const s = session(
      [
        {
          species: 'SPECIES_MUDKIP',
          level: 50,
          ability: 'ABILITY_PROTOSYNTHESIS',
          moves: ['MOVE_SUNNY_DAY', 'MOVE_TACKLE'],
        },
      ],
      [mon('SPECIES_MUDKIP', ['MOVE_CELEBRATE'])],
    )
    setRawStats(s, 0, { atk: 60, def: 60, spatk: 60, spdef: 60, spe: 101 })
    expect(totalSpeed(s, 0)).toBe(101)
    play(s, 'MOVE_SUNNY_DAY', 'MOVE_CELEBRATE')
    expect(totalSpeed(s, 0)).toBe(151)
  })

  it('Quark Drive boosts Speed *1.5 once the sim sets Electric Terrain', () => {
    // abilities.cc:6983-7023 (Quark Drive handler), onStat shared with Protosynthesis.
    const s = session(
      [
        {
          species: 'SPECIES_MUDKIP',
          level: 50,
          ability: 'ABILITY_QUARK_DRIVE',
          moves: ['MOVE_ELECTRIC_TERRAIN', 'MOVE_TACKLE'],
        },
      ],
      [mon('SPECIES_MUDKIP', ['MOVE_CELEBRATE'])],
    )
    setRawStats(s, 0, { atk: 60, def: 60, spatk: 60, spdef: 60, spe: 101 })
    expect(totalSpeed(s, 0)).toBe(101)
    play(s, 'MOVE_ELECTRIC_TERRAIN', 'MOVE_CELEBRATE')
    expect(totalSpeed(s, 0)).toBe(151)
  })
})

describe('s20m I - Aerilate resolves GetTypeBeforeUsingMove in full (abilities.cc:2502-2510)', () => {
  // SPECIES_PIDGEY is Normal/Flying with no other Speed ability; setting Aerilate in
  // the ability slot makes the holder Flying-type and gives it the -ate retype.
  // GetTypeBeforeUsingMove is GetMoveTypeInternal (battle_main.c:5093-5209), whose
  // order is: move-id switch (:5094-5127), effect switch (:5129-5192),
  // Ion Deluge/Electrify/Plasma Fists (:5196-5198), then the onMoveType loop
  // (:5200-5201). Only the last step is an ability; the earlier ones win.
  const aerilateFlying = (): PlayerMonSpec => ({
    species: 'SPECIES_PIDGEY',
    level: 50,
    ability: 'ABILITY_AERILATE',
    moves: ['MOVE_TACKLE'],
  })

  /** Raw Speed 101 for the player's Flying Aerilate Pidgey. */
  function aerilateSpeed(moveId: string | null, foe: TrainerMonData = mon('SPECIES_MUDKIP', ['MOVE_TACKLE'])): number {
    const s = session([aerilateFlying()], [foe])
    setRawSpeed(s, 0, 101)
    return totalSpeedWithMove(s, 0, moveId)
  }

  it('a natural Flying move and a Normal move converted to Flying both get *1.1 -> 111', () => {
    expect(aerilateSpeed('MOVE_PECK')).toBe(111)
    expect(aerilateSpeed('MOVE_TACKLE')).toBe(111)
  })

  it('a non-Flying move gets no boost -> 101', () => {
    expect(aerilateSpeed('MOVE_THUNDERBOLT')).toBe(101)
  })

  it('MOVE_STRUGGLE is unconditionally Normal -> 101 (battle_main.c:5095-5096)', () => {
    expect(aerilateSpeed('MOVE_STRUGGLE')).toBe(101)
  })

  it('Hidden Power takes the holder hpType before the ability loop (:5130-5131)', () => {
    // The foe's TrainerMonData carries the chosen type; TrainerMonData.hiddenPowerType
    // is what bridge.ts hands calculate.ts as attacker.hiddenPowerType.
    const hpSpeed = (hiddenPowerType: string): number => {
      const foe = mon('SPECIES_PIDGEY', ['MOVE_HIDDEN_POWER'], { ability: 'ABILITY_AERILATE', hiddenPowerType })
      const s = session([speedPlayer('ABILITY_GUTS')], [foe])
      setRawSpeed(s, 1, 101)
      return totalSpeedWithMove(s, 1, 'MOVE_HIDDEN_POWER')
    }
    expect(hpSpeed('TYPE_FIRE')).toBe(101)
    expect(hpSpeed('TYPE_FLYING')).toBe(111)
  })

  it('Weather Ball with no weather falls through to the -ate loop -> 111; in sun it is Fire -> 101', () => {
    // :5113-5122: with no weather the case breaks, so the Normal move reaches
    // stages 3-4; in sun it RETURNS before them.
    expect(aerilateSpeed('MOVE_WEATHER_BALL')).toBe(111)
    expect(aerilateSpeed('MOVE_WEATHER_BALL', setterFoe('ABILITY_DROUGHT'))).toBe(101)
  })

  it('MOVE_NONE still resolves: NORMAL -> Aerilate Flying -> 111 (battle_main.c:4167-4175)', () => {
    // The C passes MOVE_NONE straight through (:4324's ignoreChosenMove,
    // battle_ai_util.c:2706); it matches no move-id/effect case and is a Normal
    // move, so stages 3-4 apply.
    expect(aerilateSpeed(null)).toBe(111)
    expect(aerilateSpeed('MOVE_NONE')).toBe(111)
  })

  it('Electrify (:5196-5198) stops the Normal retype for both a real move and MOVE_NONE -> 101', () => {
    // STATUS4_ELECTRIFIED is cleared at end of turn in the C; set it by hand for a
    // pure speed query so the type resolution alone is under test.
    for (const moveId of ['MOVE_TACKLE', null]) {
      const s = session([aerilateFlying()], [mon('SPECIES_MUDKIP', ['MOVE_TACKLE'])])
      setRawSpeed(s, 0, 101)
      s.state.battlers[0]!.statuses4 |= STATUS4_ELECTRIFIED
      expect(totalSpeedWithMove(s, 0, moveId), String(moveId)).toBe(101)
    }
  })

  it('a non-Flying holder gets no boost even though its Normal move is retyped -> 101', () => {
    // MUDKIP has AERILATE but is Water-type: IS_BATTLER_OF_TYPE(battler, TYPE_FLYING) fails.
    const s = session([speedPlayer('ABILITY_AERILATE')], [mon('SPECIES_MUDKIP', ['MOVE_TACKLE'])])
    setRawSpeed(s, 0, 101)
    expect(totalSpeedWithMove(s, 0, 'MOVE_TACKLE')).toBe(101)
    expect(totalSpeedWithMove(s, 0, null)).toBe(101)
  })

  it('a real turn with an Aerilate holder attacking resolves the move type without recursing', () => {
    // The turn loop re-sorts with the chosen move's id, which asks the damage
    // resolver's moveType -- whose scenario build reads GetBattlerTotalSpeedStat
    // with MOVE_NONE (bridge.ts:483). The MOVE_NONE path is resolved locally, so the
    // call returns; raw 100 * 1.1 = 110 outruns the foe's 105.
    const s = session([aerilateFlying()], [mon('SPECIES_MUDKIP', ['MOVE_TACKLE'])])
    setRawSpeed(s, 0, 100)
    setRawSpeed(s, 1, 105)
    expect(totalSpeedWithMove(s, 0, 'MOVE_TACKLE')).toBe(110)
    const result = play(s, 'MOVE_TACKLE', 'MOVE_TACKLE')
    expect(firstToAct(result)).toBe(0)
  })
})

describe('s20m N - AI-scoring turn order resolves a real move id (battle_ai_switch_items.c:1074)', () => {
  // battle_ai_switch_items.c:1074 calls GetWhoStrikesFirst(gActiveBattler, target,
  // FALSE), which passes GetChosenMove(battler) to GetBattlerTotalSpeedStat
  // (battle_main.c:4322-4324) and from there GetTypeBeforeUsingMove
  // (abilities.cc:2502-2510). aiExpectsToFaintPlayer is that call site, and
  // aiDamageDepsFor's turnOrder is the context it uses -- so a real move id must
  // reach the damage resolver's moveType even though that context passes no
  // `damage` itself (session.ts turnOrderFor builds one lazily).
  const aerilateAiFoe = (): TrainerMonData =>
    mon('SPECIES_PIDGEY', ['MOVE_HIDDEN_POWER'], { ability: 'ABILITY_AERILATE', hiddenPowerType: 'TYPE_FIRE' })
  // The player's Drought is the switch-in sun setter the Weather Ball row needs; a
  // Drought holder has no Speed ability, so the player's own speed stays raw.
  const sunPlayer = (): PlayerMonSpec => ({
    species: 'SPECIES_MUDKIP',
    level: 50,
    ability: 'ABILITY_DROUGHT',
    moves: ['MOVE_TACKLE'],
  })

  function aiTotalSpeed(s: BattleSession, battlerId: number, moveId: string | null): number {
    return getBattlerTotalSpeedStat(
      s.state,
      battlerId,
      TOTAL_SPEED_FULL,
      moveId,
      aiDamageDepsFor(s.data, s.state).turnOrder,
      s.data.statStageRatios,
    )
  }

  it('raw 101 Flying Aerilate AI: full GetTypeBeforeUsingMove, not the partial fallback', () => {
    const s = session([sunPlayer()], [aerilateAiFoe()])
    setRawSpeed(s, 1, 101)
    expect(s.state.field.weather).not.toBe(0) // sun from the player's Drought

    // MOVE_STRUGGLE returns NORMAL before the ability loop (:5095-5096).
    expect(aiTotalSpeed(s, 1, 'MOVE_STRUGGLE')).toBe(101)
    // Hidden Power takes the holder's hpType before the ability loop (:5130-5131).
    expect(aiTotalSpeed(s, 1, 'MOVE_HIDDEN_POWER')).toBe(101)
    // Weather Ball in sun RETURNS Fire before the -ate loop (:5113-5122). The old
    // declared-Normal fallback would have made it Flying and returned 111.
    expect(aiTotalSpeed(s, 1, 'MOVE_WEATHER_BALL')).toBe(101)
    // Status4_ELECTRIFIED (:5196-5198) also pre-empts the -ate loop.
    s.state.battlers[1]!.statuses4 |= STATUS4_ELECTRIFIED
    expect(aiTotalSpeed(s, 1, 'MOVE_TACKLE')).toBe(101)
    s.state.battlers[1]!.statuses4 &= ~STATUS4_ELECTRIFIED
    // A Normal move reaches the -ate loop and Aerilate retypes it to Flying.
    expect(aiTotalSpeed(s, 1, 'MOVE_TACKLE')).toBe(111)
    // MOVE_NONE is the local path: no scenario, no recursion, still retyped.
    expect(aiTotalSpeed(s, 1, null)).toBe(111)
  })

  it('shouldUseItem\'s speed tie draws once for Weather Ball in sun, but not at the wrong 111', () => {
    // aiExpectsToFaintPlayer (battle_ai_switch_items.c:1073-1074) runs
    // CanIndexMoveFaintTarget then GetWhoStrikesFirst on the AI's real chosen move.
    // Raw 101 vs 101: the correct Weather Ball type (Fire, no Aerilate) ties, so
    // getWhoStrikesFirst draws state.rng once (turnOrder.ts:571).
    const weatherBallView = {
      id: 'MOVE_WEATHER_BALL',
      priority: 0,
      effect: data.dataContext.move('MOVE_WEATHER_BALL')?.effect ?? null,
      isStatus: false,
      resolvedType: 'FIRE',
      power: 50,
      flags: {},
      split: 'SPECIAL' as const,
      hasStrongJawBoostFlag: false,
      isKeenEdge: false,
      naturalGiftPriority: 0,
      isGrassyTerrainAffected: false,
      myceliumMightAffected: false,
    }

    const rng = constantRng(0)
    const tie = session([sunPlayer()], [mon('SPECIES_PIDGEY', ['MOVE_WEATHER_BALL'], { ability: 'ABILITY_AERILATE' })], rng)
    setRawSpeed(tie, 0, 101)
    setRawSpeed(tie, 1, 101)
    tie.state.battlers[0]!.mon.hp = 1 // Weather Ball can faint the target, so GetWhoStrikesFirst runs
    rng.calls = 0
    expect(aiTotalSpeed(tie, 1, 'MOVE_WEATHER_BALL')).toBe(101)
    shouldUseItem(tie.state, 1, 0, { kind: 'move', moveIndex: 0 }, weatherBallView, aiDamageDepsFor(tie.data, tie.state))
    expect(rng.calls).toBe(1)

    // Control: an opponent at the 111 that the old declared-Normal fallback would
    // have given the holder. The correct total is still 101, so this is no tie and
    // nothing is drawn; under the bug the holder would also read 111 and tie.
    const wrong = session([sunPlayer()], [mon('SPECIES_PIDGEY', ['MOVE_WEATHER_BALL'], { ability: 'ABILITY_AERILATE' })], rng)
    setRawSpeed(wrong, 0, 111)
    setRawSpeed(wrong, 1, 101)
    wrong.state.battlers[0]!.mon.hp = 1
    rng.calls = 0
    expect(aiTotalSpeed(wrong, 1, 'MOVE_WEATHER_BALL')).toBe(101)
    shouldUseItem(wrong.state, 1, 0, { kind: 'move', moveIndex: 0 }, weatherBallView, aiDamageDepsFor(wrong.data, wrong.state))
    expect(rng.calls).toBe(0)
  })
})

describe('s20m J - highest-stat and BST abilities', () => {
  it('Polarity multiplies Speed by 1.3 when it is the highest stat -> 131', () => {
    // abilities.cc:1237: statId == GetHighestStatId(battler, TRUE) -> *1.3.
    const s = session([speedPlayer('ABILITY_POLARITY')], [mon('SPECIES_MUDKIP', ['MOVE_TACKLE'])])
    setRawStats(s, 0, { atk: 60, def: 60, spatk: 60, spdef: 60, spe: 101 })
    expect(totalSpeed(s, 0)).toBe(131)
  })

  it('Rat King multiplies Speed by 1.5 for a BST < 400 stat owner and not for one at or above 400', () => {
    // abilities.cc:10825: gBaseStats[stat owner].base* sum >= 400 returns; else *1.5.
    const small = session([speedPlayer('ABILITY_RAT_KING')], [mon('SPECIES_MUDKIP', ['MOVE_TACKLE'])])
    setRawSpeed(small, 0, 101)
    expect(totalSpeed(small, 0)).toBe(151) // MUDKIP BST 320

    const big = session(
      [{ species: 'SPECIES_ERATICATE', level: 50, ability: 'ABILITY_RAT_KING', moves: ['MOVE_TACKLE'] }],
      [mon('SPECIES_MUDKIP', ['MOVE_TACKLE'])],
    )
    setRawSpeed(big, 0, 101)
    expect(totalSpeed(big, 0)).toBe(101) // ERATICATE BST 508
  })
})

describe('s20m N - Polarity applies to the holder\'s partner (APPLY_ON_ALLY)', () => {
  // abilities.cc:1237-1243: `.onStatFor = APPLY_ON_ALLY`. IsApplyOnFlagAppropriate
  // (abilities.cc:190-198) has no ignore-self bit in APPLY_ON_ALLY, so the hook runs
  // for the holder AND its partner. `battler` in the lambda is the STAT OWNER, so a
  // partner is boosted only when the QUERIED stat is that partner's own highest.
  // Doubles: 0/2 player side, 1/3 opponent side. Polarity is battler 0's.
  const polarityDoubles = () =>
    doublesSession(
      [speedPlayer('ABILITY_POLARITY'), speedPlayer('ABILITY_GUTS')],
      [mon('SPECIES_MUDKIP', ['MOVE_TACKLE']), mon('SPECIES_MUDKIP', ['MOVE_TACKLE'])],
    )

  it('partner at Speed 101 with every other non-HP stat 50 gets x1.3 -> 131', () => {
    // trunc(101 * 1.3) = 131. Fails without applyOn (self-only default).
    const s = polarityDoubles()
    setRawStats(s, 0, { atk: 50, def: 50, spatk: 50, spdef: 50, spe: 101 })
    setRawStats(s, 2, { atk: 50, def: 50, spatk: 50, spdef: 50, spe: 101 })
    expect(totalSpeed(s, 2)).toBe(131)
  })

  it('partner whose Attack 200 is its highest stat is not boosted -> 101', () => {
    // GetHighestStatId(stat owner, TRUE) is Attack, so the lambda returns at :1238.
    const s = polarityDoubles()
    setRawStats(s, 0, { atk: 50, def: 50, spatk: 50, spdef: 50, spe: 101 })
    setRawStats(s, 2, { atk: 200, def: 50, spatk: 50, spdef: 50, spe: 101 })
    expect(totalSpeed(s, 2)).toBe(101)
  })

  it('a foe is not boosted -> 101', () => {
    // APPLY_ON_ALLY = 1 has no APPLY_ON_FOE bit (6), so the enemy branch fails.
    const s = polarityDoubles()
    setRawStats(s, 0, { atk: 50, def: 50, spatk: 50, spdef: 50, spe: 101 })
    setRawStats(s, 1, { atk: 50, def: 50, spatk: 50, spdef: 50, spe: 101 })
    expect(totalSpeed(s, 1)).toBe(101)
  })

  it('a fainted holder does not boost its partner -> 101', () => {
    // GetSpeedFromAbilities skips a non-owner battler that is not alive
    // (battle_main.c:4170-4172, `i == battlerId || IsBattlerAlive(i)`).
    const s = polarityDoubles()
    setRawStats(s, 0, { atk: 50, def: 50, spatk: 50, spdef: 50, spe: 101 })
    setRawStats(s, 2, { atk: 50, def: 50, spatk: 50, spdef: 50, spe: 101 })
    s.state.battlers[0]!.mon.hp = 0
    expect(totalSpeed(s, 2)).toBe(101)
  })
})

describe('s20m K - Eternal Flower (abilities.cc:11658)', () => {
  it('*0.8 when the OTHER side holds it and the stat owner is a mega that lacks it', () => {
    const mega = (): PlayerMonSpec => ({
      species: 'SPECIES_ALAKAZAM_MEGA_REDUX',
      level: 50,
      ability: 'ABILITY_GUTS',
      moves: ['MOVE_TACKLE'],
    })
    const s = session([mega()], [setterFoe('ABILITY_ETERNAL_FLOWER')])
    setRawSpeed(s, 0, 101)
    expect(totalSpeed(s, 0)).toBe(80)
  })

  it('does not apply from a fainted foe', () => {
    // The ON_ABILITY loop skips a fainted holder unless it is the stat owner
    // (battle_main.c:4170-4172 FILTER(i == battlerId || IsBattlerAlive(i))).
    const s = session(
      [
        {
          species: 'SPECIES_ALAKAZAM_MEGA_REDUX',
          level: 50,
          ability: 'ABILITY_GUTS',
          moves: ['MOVE_TACKLE'],
        },
      ],
      [setterFoe('ABILITY_ETERNAL_FLOWER')],
    )
    setRawSpeed(s, 0, 101)
    s.state.battlers[1]!.mon.hp = 0
    expect(totalSpeed(s, 0)).toBe(101)
  })
})

describe('s20m L - truncation order', () => {
  it('raw 103 -> Light Metal 133 -> Swift Swim 199, not 200', () => {
    // ON_ABILITY iterates innate3..ability (include/battle_util.h:275-281), so the
    // innate Light Metal (103 * 1.3 = 133.9 -> 133) runs before the ability-slot
    // Swift Swim (133 * 1.5 = 199.5 -> 199). Each step truncates in the C.
    const s = session(
      [
        {
          species: 'SPECIES_SKARMORY_MEGA_Y',
          level: 50,
          ability: 'ABILITY_SWIFT_SWIM',
          moves: ['MOVE_TACKLE'],
        },
      ],
      [setterFoe('ABILITY_DRIZZLE')],
    )
    expect(s.state.battlers[0]!.mon.abilities.innates[1]).toBe('ABILITY_LIGHT_METAL')
    setRawSpeed(s, 0, 103)
    expect(totalSpeed(s, 0)).toBe(199)
  })
})

describe('s20m M - role policy and the Sidney fixture', () => {
  it('outspeeds agrees with the executed order for a rain Swift Swim Kingdra Mega', () => {
    const fixture = JSON.parse(
      readFileSync(resolve(import.meta.dirname, '../../../../docs/battle-sim/role-policy-test-fights.json'), 'utf8'),
    ) as { fights: Array<Record<string, unknown>> }
    const setup = buildFightSetup(data, fixture.fights[0] as never)
    const sidney = setup.trainer
    const eliteAlakazam = sidney.parties.elite.find((m) => m.species === 'SPECIES_ALAKAZAM_REDUX')!
    const foeTrainer: TrainerData = {
      ...sidney,
      noSwitching: true,
      parties: { ace: [], elite: [{ ...eliteAlakazam, species: 'SPECIES_ALAKAZAM_MEGA_REDUX' }], hell: [] },
    }
    const s = createSession({
      data,
      playerParty: setup.party,
      opponentTrainer: foeTrainer,
      tier: 'elite',
      rng: constantRng(0),
      leadIndex: 0,
    })

    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_KINGDRA_MEGA')
    expect(s.state.battlers[1]!.mon.speciesId).toBe('SPECIES_ALAKAZAM_MEGA_REDUX')
    // Level 80, 252 Spe: Kingdra Mega (Modest) raw 264, Mega Alakazam raw 352.
    expect(totalSpeed(s, 0)).toBe(264)
    expect(totalSpeed(s, 1)).toBe(352)

    // Turn 1: Kingdra's own Rain Dance. The Mega moves first (352 > 264). The foe
    // idles so it cannot KO Kingdra before the rain boost can be read.
    const idle = moveAction(s, 1, 'MOVE_CELEBRATE')
    const rainTurn = stepTurn(s, moveAction(s, 0, 'MOVE_RAIN_DANCE'), idle)
    expect(firstToAct(rainTurn)).toBe(1)
    // In rain 264 * 1.5 = 396 > 352, and `outspeeds` matches the executed order.
    expect(totalSpeed(s, 0)).toBe(396)
    const ourAction = moveAction(s, 0, 'MOVE_SNIPE_SHOT')
    const theirAction = moveAction(s, 1, 'MOVE_CELEBRATE')
    expect(outspeeds(s, ourAction, theirAction)).toBe(true)
    expect(firstToAct(stepTurn(s, ourAction, theirAction))).toBe(0)
  })
})

