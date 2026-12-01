/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 20nb: rolePolicy's MoveChoiceInfo.accuracy is the hit chance the sim
// actually rolls (GetTotalAccuracy, battle_script_commands.c:1251-1396), not
// moves.json's raw number, so bestGuaranteedKo and accuracyWeightedDamage rank
// on it. Every expected accuracy below is derived by hand from the C line cited
// next to it; the damage rolls are read from ourDamageRange on the named
// fixture (level 50, Hardy, 0 EVs, 31 IVs -- the game forces 31, CLAUDE.md).
import { describe, expect, it } from 'vitest'

import { STAT_EVASION, WEATHER_HAIL_TEMPORARY, WEATHER_RAIN_TEMPORARY } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import type { PlayerChoice } from './driver/expectimax'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { ourDamageRange } from './driver/policyInputs'
import type { RoleMemory } from './driver/rolePolicy'
import { chooseRoleAction, evaluateMoves, lowestRoll } from './driver/rolePolicy'
import type { BattleSession } from './driver/session'
import { beginTurn, createSession } from './driver/session'
import { createRandomSource } from './rng'
import type { BattleState } from './state'

const data = loadSimData()

const mon = (species: string, moves: string[]): TrainerMonData => ({
  species,
  item: 'ITEM_NONE',
  nature: 'NATURE_HARDY',
  ability: 'ABILITY_GUTS',
  evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
  moves,
  ironPill: false,
  hiddenPowerType: 'TYPE_NORMAL',
})

const parties = (mons: TrainerMonData[]) => ({ ace: mons, elite: mons, hell: mons })

const opponent = (mons: TrainerMonData[], overrides: Partial<TrainerData> = {}): TrainerData => ({
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: parties(mons),
  ...overrides,
})

function session(
  playerMons: PlayerMonSpec[],
  foeMons: TrainerMonData[],
  overrides: Partial<TrainerData> = {},
): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons, overrides),
    rng: createRandomSource(1),
  })
}

/** Writes a patch on both copies of a party slot (the active battler's mon and
 * the party mon), the shape a fixture needs for HP/speed overrides. */
function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

const memory = (): RoleMemory => ({ turn: 0, lastMove: null })

const moveId = (choice: PlayerChoice): string | null =>
  choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? null

const playerOne = (moves: string[]): PlayerMonSpec[] => [
  { species: 'SPECIES_SNORLAX', level: 50, moves, ability: 'ABILITY_GUTS' },
]

const accuracyOf = (s: BattleSession, id: string): number =>
  evaluateMoves(s, null).find((info) => info.moveId === id)!.accuracy

describe('cycle 20nb - rolePolicy accuracy is the sim roll', () => {
  it('Thunder: rain makes it a guaranteed hit, dry weather keeps 85', () => {
    const s = session(playerOne(['MOVE_THUNDER']), [mon('SPECIES_SWAMPERT', ['MOVE_CELEBRATE'])])
    // moves.json MOVE_THUNDER accuracy 85: GetTotalAccuracy starts from
    // gBattleMoves[move].accuracy (:1284) and no exception applies, so the
    // neutral stage ratio (:1334-1342, :1373-1376) leaves it at 85.
    expect(accuracyOf(s, 'MOVE_THUNDER')).toBe(85)
    // :1297-1299 EFFECT_THUNDER + IsBattlerWeatherAffected(battlerDef,
    // WEATHER_RAIN_ANY) -> ACCURACY_HITS_IF_POSSIBLE, returned as the 101
    // sentinel (:1364-1367), which the role layer caps at 100.
    s.state.field.weather = WEATHER_RAIN_TEMPORARY
    expect(accuracyOf(s, 'MOVE_THUNDER')).toBe(100)
  })

  it('Blizzard: hail makes it a guaranteed hit, otherwise its moves.json accuracy', () => {
    const s = session(playerOne(['MOVE_BLIZZARD']), [mon('SPECIES_SWAMPERT', ['MOVE_CELEBRATE'])])
    // moves.json MOVE_BLIZZARD accuracy 85, unchanged by the neutral stage
    // ratio (:1284, :1334-1342, :1373-1376).
    expect(accuracyOf(s, 'MOVE_BLIZZARD')).toBe(85)
    // :1320-1325 MOVE_BLIZZARD + IsBattlerWeatherAffected(battlerDef,
    // WEATHER_HAIL_ANY) -> ACCURACY_HITS_IF_POSSIBLE -> 101 -> 100.
    s.state.field.weather = WEATHER_HAIL_TEMPORARY
    expect(accuracyOf(s, 'MOVE_BLIZZARD')).toBe(100)
  })

  it('in rain Thunder (100) outranks a 90%-accuracy guaranteed KO (Energy Wave)', () => {
    // Snorlax vs Snorlax, both level 50. Thunder (110 Electric, 85 -> 100 in
    // rain) and Energy Wave (115 Normal STAB, 90) both finish the target at
    // the lower of their lowest rolls; before this change Thunder's raw 85
    // lost to 90, now the rain hit chance 100 wins. Faster than the foe so
    // both stay in chooseAttacker's faster KO pool.
    const s = session(
      playerOne(['MOVE_THUNDER', 'MOVE_ENERGY_WAVE']),
      [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])],
    )
    s.state.field.weather = WEATHER_RAIN_TEMPORARY
    patchMon(s.state, 0, 0, { rawStats: { ...s.state.battlers[0]!.mon.rawStats, spe: 200 } })
    patchMon(s.state, 1, 0, { rawStats: { ...s.state.battlers[1]!.mon.rawStats, spe: 1 } })
    const thunder = ourDamageRange(s, 'MOVE_THUNDER', 0, 1)!
    const energy = ourDamageRange(s, 'MOVE_ENERGY_WAVE', 0, 1)!
    expect(lowestRoll(thunder)).toBe(28)
    expect(lowestRoll(energy)).toBe(45)
    patchMon(s.state, 1, 0, { hp: 28 })
    expect(accuracyOf(s, 'MOVE_THUNDER')).toBe(100)
    expect(accuracyOf(s, 'MOVE_ENERGY_WAVE')).toBe(90)
    beginTurn(s)
    expect(moveId(chooseRoleAction(s, 'attacker', {}, memory()))).toBe('MOVE_THUNDER')
  })

  it('evasion +1: a never-miss KO stays 100 and beats a 100-acc move computed to 75', () => {
    // Vital Throw's moves.json accuracy is 0, which GetTotalAccuracy treats as
    // "hits if possible" (:1286-1288) before stages, so the target's evasion
    // cannot lower it -> 101 -> 100. Body Slam's raw 100 goes through the
    // stage ratio: accStage 6 + DEFAULT_STAT_STAGE 6 - evasionStage 7 = 5
    // (:1334-1342; accuracy.ts's ACCURACY_STAGE_RATIOS index 5 = 3/4),
    // 100 * 3 / 4 = 75 (:1373-1376). Both are guaranteed KOs; Vital Throw's
    // 100 outranks 75.
    const s = session(
      playerOne(['MOVE_VITAL_THROW', 'MOVE_BODY_SLAM']),
      [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])],
    )
    s.state.battlers[1]!.mon.statStages[STAT_EVASION] = 7
    patchMon(s.state, 0, 0, { rawStats: { ...s.state.battlers[0]!.mon.rawStats, spe: 1 } })
    patchMon(s.state, 1, 0, { rawStats: { ...s.state.battlers[1]!.mon.rawStats, spe: 200 } })
    const vital = ourDamageRange(s, 'MOVE_VITAL_THROW', 0, 1)!
    const body = ourDamageRange(s, 'MOVE_BODY_SLAM', 0, 1)!
    expect(lowestRoll(vital)).toBe(139)
    expect(lowestRoll(body)).toBe(75)
    patchMon(s.state, 1, 0, { hp: 75 })
    expect(accuracyOf(s, 'MOVE_VITAL_THROW')).toBe(100)
    expect(accuracyOf(s, 'MOVE_BODY_SLAM')).toBe(75)
    beginTurn(s)
    expect(moveId(chooseRoleAction(s, 'attacker', {}, memory()))).toBe('MOVE_VITAL_THROW')
  })

  it('no weather and neutral stages: raw accuracy is unchanged', () => {
    const s = session(
      playerOne(['MOVE_SMOG', 'MOVE_BODY_SLAM']),
      [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])],
    )
    // Smog's moves.json accuracy is 70 and Body Slam's is 100; the neutral
    // stage ratio is 1:1 (:1334-1342, :1373-1376), so both come back unchanged.
    expect(accuracyOf(s, 'MOVE_SMOG')).toBe(70)
    expect(accuracyOf(s, 'MOVE_BODY_SLAM')).toBe(100)
  })
})
