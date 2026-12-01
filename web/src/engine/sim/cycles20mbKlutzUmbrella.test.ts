/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle s20mb: Klutz negates Utility Umbrella in IsBattlerWeatherAffected.
//
// IsBattlerWeatherAffected (src/battle_util.c:8644-8653) asks
// GetBattlerHoldEffect(battlerId, TRUE) for HOLD_EFFECT_UTILITY_UMBRELLA. With
// checkNegating TRUE that helper returns HOLD_EFFECT_NONE when IsItemNegated
// (:6520-6524) is true, i.e. under STATUS3_EMBARGO or ABILITY_KLUTZ -- so a Klutz
// holder's umbrella must NOT block sun/rain. IsSuppressed (:9254-9261) is what lets
// Gastro Acid / Neutralizing Gas switch Klutz back off again.

import { describe, expect, it } from 'vitest'

import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, groundingFor, stepTurn, type BattleSession, type StepResult } from './driver/session'
import { STATUS3_AQUA_RING, STATUS3_EMBARGO, STATUS3_GASTRO_ACID, WEATHER_RAIN_ANY } from './constants'
import type { RandomSource } from './state'
import { isBattlerWeatherAffected } from './statBuffs'
import { buildTurnOrderContext } from './turn'
import { TOTAL_SPEED_FULL, getBattlerTotalSpeedStat } from './turnOrder'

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

/** Set the RAW Speed stat (battler's live mon and the party copy). */
function setRawSpeed(s: BattleSession, battlerId: number, spe: number): void {
  s.state.battlers[battlerId]!.mon.rawStats.spe = spe
  const party = s.state.sides[battlerId & 1].party[s.state.battlers[battlerId]!.partyIndex]
  if (party) party.rawStats.spe = spe
}

/** getBattlerTotalSpeedStat with the session's own live turn-order context -- never a
 * hand-built context. */
function totalSpeed(s: BattleSession, battlerId: number): number {
  return getBattlerTotalSpeedStat(
    s.state,
    battlerId,
    TOTAL_SPEED_FULL,
    null,
    buildTurnOrderContext(s.state, s.turnDeps),
    s.data.statStageRatios,
  )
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

/** Who acted first: the first recorded action, not just the speed number. */
function firstToAct(result: StepResult): number | undefined {
  return result.outcome.actions[0]?.battlerId
}

function play(s: BattleSession, playerMove = 'MOVE_TACKLE', foeMove = 'MOVE_TACKLE'): StepResult {
  return stepTurn(s, moveAction(s, 0, playerMove), moveAction(s, 1, foeMove))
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

/** The foe only needs an ability slot that sets weather at battle start. */
const setterFoe = (ability: string): TrainerMonData => mon('SPECIES_MUDKIP', ['MOVE_TACKLE'], { ability })

/** Ability slots are mutable after createSession; there is no spec field for an innate. */
function setInnate(s: BattleSession, battlerId: number, slot: 0 | 1 | 2, ability: string | null): void {
  s.state.battlers[battlerId]!.mon.abilities.innates[slot] = ability
}

const depsFor = (s: BattleSession) => ({ dataContext: data.dataContext, grounding: groundingFor(data, s.state) })

/** SPECIES_MUDKIP's innate Water Veil sets STATUS3_AQUA_RING on entry in Elite
 * Redux (abilities.cc:1030-1036), whose end-of-turn maxHP/16 heal would land on
 * top of the Morning Sun amount under test. Clear the status the entry granted. */
function clearWaterVeilAquaRing(s: BattleSession): void {
  s.state.battlers[0]!.statuses3 &= ~STATUS3_AQUA_RING
}

describe('s20mb 1-3 - IsItemNegated (battle_util.c:6520-6524) and umbrella weather Speed', () => {
  it('Klutz in the ability slot negates the umbrella, so Swift Swim keeps its rain boost -> 151', () => {
    // GetBattlerHoldEffect(battler, TRUE) == HOLD_EFFECT_NONE under Klutz, so the
    // sun/rain umbrella branch (:8647) is skipped and rain still affects the holder.
    const s = session(
      [speedPlayer('ABILITY_KLUTZ', { item: 'ITEM_UTILITY_UMBRELLA' })],
      [setterFoe('ABILITY_DRIZZLE')],
    )
    setInnate(s, 0, 0, 'ABILITY_SWIFT_SWIM')
    expect(s.state.battlers[0]!.mon.abilities.ability).toBe('ABILITY_KLUTZ')
    expect(s.state.battlers[0]!.mon.abilities.innates[0]).toBe('ABILITY_SWIFT_SWIM')
    setRawSpeed(s, 0, 101)
    expect(totalSpeed(s, 0)).toBe(151)
  })

  it('control: the same umbrella without Klutz blocks rain -> 101', () => {
    const s = session(
      [speedPlayer('ABILITY_GUTS', { item: 'ITEM_UTILITY_UMBRELLA' })],
      [setterFoe('ABILITY_DRIZZLE')],
    )
    setInnate(s, 0, 0, 'ABILITY_SWIFT_SWIM')
    expect(s.state.battlers[0]!.mon.abilities.ability).toBe('ABILITY_GUTS')
    expect(s.state.battlers[0]!.mon.abilities.innates[0]).toBe('ABILITY_SWIFT_SWIM')
    setRawSpeed(s, 0, 101)
    expect(totalSpeed(s, 0)).toBe(101)
  })

  it('Klutz in an innate slot negates the umbrella just the same -> 151', () => {
    const s = session(
      [speedPlayer('ABILITY_SWIFT_SWIM', { item: 'ITEM_UTILITY_UMBRELLA' })],
      [setterFoe('ABILITY_DRIZZLE')],
    )
    setInnate(s, 0, 0, 'ABILITY_KLUTZ')
    expect(s.state.battlers[0]!.mon.abilities.ability).toBe('ABILITY_SWIFT_SWIM')
    expect(s.state.battlers[0]!.mon.abilities.innates[0]).toBe('ABILITY_KLUTZ')
    setRawSpeed(s, 0, 101)
    expect(totalSpeed(s, 0)).toBe(151)
  })
})

describe('s20mb 4 - Klutz + umbrella changes turn order in rain', () => {
  it('with Klutz the raw-101 Swift Swim mon acts first; without it the raw-140 foe does', () => {
    // Raw 101 * 1.5 (Swift Swim, abilities.cc:896-900) = trunc(151.5) = 151 > 140.
    const klutz = session(
      [speedPlayer('ABILITY_SWIFT_SWIM', { item: 'ITEM_UTILITY_UMBRELLA' })],
      [setterFoe('ABILITY_DRIZZLE')],
    )
    setInnate(klutz, 0, 0, 'ABILITY_KLUTZ')
    setRawSpeed(klutz, 0, 101)
    setRawSpeed(klutz, 1, 140)
    expect(totalSpeed(klutz, 0)).toBe(151)
    expect(firstToAct(play(klutz, 'MOVE_CELEBRATE', 'MOVE_CELEBRATE'))).toBe(0)

    const noKlutz = session(
      [speedPlayer('ABILITY_SWIFT_SWIM', { item: 'ITEM_UTILITY_UMBRELLA' })],
      [setterFoe('ABILITY_DRIZZLE')],
    )
    setInnate(noKlutz, 0, 0, null)
    setRawSpeed(noKlutz, 0, 101)
    setRawSpeed(noKlutz, 1, 140)
    expect(totalSpeed(noKlutz, 0)).toBe(101)
    expect(firstToAct(play(noKlutz, 'MOVE_CELEBRATE', 'MOVE_CELEBRATE'))).toBe(1)
  })
})

describe('s20mb 5-7 - Cmd_recoverbasedonsunlight (battle_script_commands.c:11433-11460)', () => {
  const foeWith = (ability: string): TrainerMonData => mon('SPECIES_MUDKIP', ['MOVE_CELEBRATE'], { ability })

  const morningSunSession = (ability: string, weatherAbility: string): BattleSession => {
    const s = session(
      [speedPlayer(ability, { item: 'ITEM_UTILITY_UMBRELLA', moves: ['MOVE_MORNING_SUN'] })],
      [foeWith(weatherAbility)],
    )
    clearWaterVeilAquaRing(s)
    return s
  }

  it('rain: Klutz lets the umbrella be negated, so Morning Sun heals maxHP/4', () => {
    // :11448-11449 -- rain is in the IsBattlerWeatherAffected bad-weather branch,
    // so the heal is maxHP / 4. Without Klutz the umbrella hides the rain
    // (:11446 sun check then :11448) and the else branch heals maxHP / 2 (:11451).
    const withKlutz = morningSunSession('ABILITY_KLUTZ', 'ABILITY_DRIZZLE')
    const withKlutzMaxHp = withKlutz.state.battlers[0]!.mon.maxHp
    expect(withKlutzMaxHp).toBeGreaterThan(40)
    withKlutz.state.battlers[0]!.mon.hp = 1
    play(withKlutz, 'MOVE_MORNING_SUN', 'MOVE_CELEBRATE')
    expect(withKlutz.state.battlers[0]!.mon.hp).toBe(1 + Math.trunc(withKlutzMaxHp / 4))

    const noKlutz = morningSunSession('ABILITY_GUTS', 'ABILITY_DRIZZLE')
    const noKlutzMaxHp = noKlutz.state.battlers[0]!.mon.maxHp
    noKlutz.state.battlers[0]!.mon.hp = 1
    play(noKlutz, 'MOVE_MORNING_SUN', 'MOVE_CELEBRATE')
    expect(noKlutzMaxHp).toBeGreaterThan(40)
    expect(noKlutz.state.battlers[0]!.mon.hp).toBe(1 + Math.trunc(noKlutzMaxHp / 2))
    expect(Math.trunc(noKlutzMaxHp / 4)).not.toBe(Math.trunc(noKlutzMaxHp / 2))
  })

  it('Gastro Acid suppresses Klutz (IsSuppressed, battle_util.c:9254-9261), restoring the umbrella', () => {
    // A Speed assertion cannot prove this (Gastro Acid also suppresses Swift Swim),
    // so read IsBattlerWeatherAffected directly and then the real Morning Sun heal.
    const s = session(
      [speedPlayer('ABILITY_KLUTZ', { item: 'ITEM_UTILITY_UMBRELLA', moves: ['MOVE_CELEBRATE', 'MOVE_MORNING_SUN'] })],
      [mon('SPECIES_MUDKIP', ['MOVE_GASTRO_ACID', 'MOVE_CELEBRATE'], { ability: 'ABILITY_DRIZZLE' })],
    )
    clearWaterVeilAquaRing(s)
    expect(isBattlerWeatherAffected(s.state, 0, WEATHER_RAIN_ANY, depsFor(s))).toBe(true)

    play(s, 'MOVE_CELEBRATE', 'MOVE_GASTRO_ACID')
    expect(s.state.battlers[0]!.statuses3 & STATUS3_GASTRO_ACID).toBeTruthy()
    expect(isBattlerWeatherAffected(s.state, 0, WEATHER_RAIN_ANY, depsFor(s))).toBe(false)

    // Elite Redux's Gastro Acid also poisons the target (moves.json description:
    // "negating its abilities and poisoning it"), whose end-of-turn 1/8 damage would
    // land after the heal under test. Clear it; it is not what this case measures.
    s.state.battlers[0]!.mon.status1 = 0
    const maxHp = s.state.battlers[0]!.mon.maxHp
    expect(maxHp).toBeGreaterThan(40)
    s.state.battlers[0]!.mon.hp = 1
    play(s, 'MOVE_MORNING_SUN', 'MOVE_CELEBRATE')
    // Umbrella is live again, so the rain branch (:11448-11449) is skipped.
    expect(s.state.battlers[0]!.mon.hp).toBe(1 + Math.trunc(maxHp / 2))
  })

  it('sun: Klutz lets the umbrella be negated, so Morning Sun heals 2*maxHP/3', () => {
    // :11446-11447 -- sun heal is maxHP * 2 / 3; with the umbrella live the
    // rain/sand/fog/hail branch (:11448) also fails and the else heals maxHP / 2 (:11451).
    const withKlutz = morningSunSession('ABILITY_KLUTZ', 'ABILITY_DROUGHT')
    const withKlutzMaxHp = withKlutz.state.battlers[0]!.mon.maxHp
    withKlutz.state.battlers[0]!.mon.hp = 1
    play(withKlutz, 'MOVE_MORNING_SUN', 'MOVE_CELEBRATE')
    expect(withKlutz.state.battlers[0]!.mon.hp).toBe(1 + Math.trunc((withKlutzMaxHp * 2) / 3))

    const noKlutz = morningSunSession('ABILITY_GUTS', 'ABILITY_DROUGHT')
    const noKlutzMaxHp = noKlutz.state.battlers[0]!.mon.maxHp
    noKlutz.state.battlers[0]!.mon.hp = 1
    play(noKlutz, 'MOVE_MORNING_SUN', 'MOVE_CELEBRATE')
    expect(noKlutz.state.battlers[0]!.mon.hp).toBe(1 + Math.trunc(noKlutzMaxHp / 2))
  })
})

describe('s20mb 8 - negatives', () => {
  it('Embargo (STATUS3_EMBARGO) with an umbrella and no Klutz is still weather-affected', () => {
    // IsItemNegated's other branch (:6521); existing behaviour, kept as a guard.
    const s = session(
      [speedPlayer('ABILITY_GUTS', { item: 'ITEM_UTILITY_UMBRELLA' })],
      [setterFoe('ABILITY_DRIZZLE')],
    )
    s.state.battlers[0]!.statuses3 |= STATUS3_EMBARGO
    expect(isBattlerWeatherAffected(s.state, 0, WEATHER_RAIN_ANY, depsFor(s))).toBe(true)
  })

  it('Klutz + umbrella in clear weather is not weather-affected for rain', () => {
    const s = session(
      [speedPlayer('ABILITY_KLUTZ', { item: 'ITEM_UTILITY_UMBRELLA' })],
      [mon('SPECIES_MUDKIP', ['MOVE_CELEBRATE'])],
    )
    expect(s.state.field.weather).toBe(0)
    expect(isBattlerWeatherAffected(s.state, 0, WEATHER_RAIN_ANY, depsFor(s))).toBe(false)
  })
})
