/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 150ibck: Cmd_attackcanceler's primal-weather branch,
// pipeline/.upstream/eliteredux-source/src/battle_script_commands.c:1058-1068:
//
//   if (moveType == TYPE_FIRE && (gBattleWeather & WEATHER_RAIN_PRIMAL) &&
//       WEATHER_HAS_EFFECT && gBattleMoves[gCurrentMove].power) {
//       BattleScriptCall(BattleScript_PrimordialSeaFizzlesOutFireTypeMoves);
//       CancelMultiTurnMoves(gBattlerAttacker);
//       return;
//   }
//   if (moveType == TYPE_WATER && (gBattleWeather & WEATHER_SUN_PRIMAL) && ...) { ... }
//
// moveType is GET_MOVE_TYPE's answer (:1048-1056), i.e. the type2 winner. The two
// scripts (data/battle_scripts_1.s:9903-9926) run accuracycheck (jumping to
// BattleScript_PrintMoveMissed, :3092-3101), attackstring, ppreduce and then MoveEnd,
// so both a hit and a miss spend PP and deal no damage. WEATHER_HAS_EFFECT
// (include/battle_util.h:45-46) is false under Clear Skies, Cloud Nine, Air Lock or
// Clueless. HITMARKER_OBEYS is set later (:1146), so the user's last move becomes
// 0xFFFF (MOVE_UNSET).
//
// The RNG is fixed at 1: every accuracy roll hits (1 % 100 is below every accuracy in
// play) and every crit roll misses (1 % 24 !== 0). Numbers come from
// data/v2.65beta/moves.json and the type chart in data/v2.65beta/types.json.
import { describe, expect, it } from 'vitest'

import {
  MOVE_UNSET,
  STATUS1_BURN,
  STATUS1_SLEEP,
  WEATHER_RAIN_PRIMAL,
  WEATHER_RAIN_TEMPORARY,
  WEATHER_SUN_PRIMAL,
  getCounter,
  hasFlag,
  setCounter,
} from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn, type BattleSession } from './driver/session'
import type { RandomSource } from './state'

const data = loadSimData()

function fixedRng(value = 1): RandomSource {
  return { random16: () => value }
}

function foeMon(species: string, ability = 'ABILITY_NONE'): TrainerMonData {
  return {
    species,
    item: 'ITEM_NONE',
    nature: 'NATURE_HARDY',
    ability,
    evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
    moves: ['MOVE_TACKLE'],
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

interface PlayerSpec {
  species: string
  ability: string | null
  moves: string[]
}

/** Level-50 player vs a same-level foe (the driver derives the opponent's level from
 * the player's highest level). Both sides' innate slots are cleared so an unrelated
 * entry/weather ability cannot perturb the weather check. */
function session(player: PlayerSpec, foe: TrainerMonData): BattleSession {
  const party = buildPlayerParty([{ species: player.species, level: 50, moves: player.moves }], 50, data)
  party[0]!.abilities = { ability: player.ability, innates: [null, null, null] }
  const s = createSession({ data, playerParty: party, opponentTrainer: trainer([foe]), rng: fixedRng(1) })
  s.state.battlers[1]!.mon.abilities.innates = [null, null, null]
  return s
}

function play(s: BattleSession, moveId: string) {
  return stepTurn(s, buildMoveAction(s.state, data, 0, moveId), null).outcome
}

function playerAction(outcome: ReturnType<typeof play>) {
  const action = outcome.actions.find((a) => a.battlerId === 0 && a.action === 'USE_MOVE')
  if (!action) throw new Error('the player action is missing from the turn outcome')
  return action
}

describe('cycle 150ibck - Primordial Sea fizzles Fire moves', () => {
  it('Flamethrower under WEATHER_RAIN_PRIMAL: no HP lost, one PP, lastMove MOVE_UNSET', () => {
    const s = session({ species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_FLAMETHROWER'] }, foeMon('SPECIES_SNORLAX'))
    s.state.field.weather = WEATHER_RAIN_PRIMAL
    const hpBefore = s.state.battlers[1]!.mon.hp
    const ppBefore = s.state.battlers[0]!.mon.pp[0]!
    const act = playerAction(play(s, 'MOVE_FLAMETHROWER'))
    // battle_script_commands.c:1058-1062: BattleScript_PrimordialSeaFizzlesOutFireTypeMoves.
    expect(act.targetDamage).toBeNull()
    expect(act.missed).toBe(true)
    expect(act.cancelledBy).toBeNull()
    expect(s.state.battlers[1]!.mon.hp).toBe(hpBefore)
    // ppreduce inside the fizzle script (:9923) -- one PP, hit or miss.
    expect(s.state.battlers[0]!.mon.pp[0]).toBe(ppBefore - 1)
    // HITMARKER_OBEYS is set at :1146, after this return -> case 17 writes 0xFFFF.
    expect(s.state.battlers[0]!.lastMove).toBe(MOVE_UNSET)
  })

  it('Surf under WEATHER_SUN_PRIMAL: no HP lost, one PP, lastMove MOVE_UNSET', () => {
    const s = session({ species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_SURF'] }, foeMon('SPECIES_SNORLAX'))
    s.state.field.weather = WEATHER_SUN_PRIMAL
    const hpBefore = s.state.battlers[1]!.mon.hp
    const ppBefore = s.state.battlers[0]!.mon.pp[0]!
    const act = playerAction(play(s, 'MOVE_SURF'))
    // :1064-1068: BattleScript_DesolateLandEvaporatesWaterTypeMoves.
    expect(act.targetDamage).toBeNull()
    expect(act.missed).toBe(true)
    expect(act.cancelledBy).toBeNull()
    expect(s.state.battlers[1]!.mon.hp).toBe(hpBefore)
    expect(s.state.battlers[0]!.mon.pp[0]).toBe(ppBefore - 1)
    expect(s.state.battlers[0]!.lastMove).toBe(MOVE_UNSET)
  })

  it('negative: Flamethrower under WEATHER_RAIN_TEMPORARY still deals damage', () => {
    const s = session({ species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_FLAMETHROWER'] }, foeMon('SPECIES_SNORLAX'))
    s.state.field.weather = WEATHER_RAIN_TEMPORARY
    const hpBefore = s.state.battlers[1]!.mon.hp
    const act = playerAction(play(s, 'MOVE_FLAMETHROWER'))
    // Only WEATHER_RAIN_PRIMAL is tested at :1058; ordinary rain just halves the damage.
    expect(act.targetDamage).not.toBeNull()
    expect(act.targetDamage!).toBeGreaterThan(0)
    expect(s.state.battlers[1]!.mon.hp).toBeLessThan(hpBefore)
    expect(s.state.battlers[0]!.lastMove).toBe('MOVE_FLAMETHROWER')
  })
})

describe('cycle 150ibck - WEATHER_HAS_EFFECT gates the primal branch', () => {
  it('Cloud Nine on the field: Flamethrower under WEATHER_RAIN_PRIMAL deals damage', () => {
    const s = session(
      { species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_FLAMETHROWER'] },
      foeMon('SPECIES_SNORLAX', 'ABILITY_CLOUD_NINE'),
    )
    s.state.field.weather = WEATHER_RAIN_PRIMAL
    const hpBefore = s.state.battlers[1]!.mon.hp
    const act = playerAction(play(s, 'MOVE_FLAMETHROWER'))
    // include/battle_util.h:45-46 -- IsAbilityOnField(ABILITY_CLOUD_NINE) clears it.
    expect(act.targetDamage).not.toBeNull()
    expect(act.targetDamage!).toBeGreaterThan(0)
    expect(s.state.battlers[1]!.mon.hp).toBeLessThan(hpBefore)
  })

  it('Cloud Nine on the field: Surf under WEATHER_SUN_PRIMAL deals damage', () => {
    const s = session(
      { species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_SURF'] },
      foeMon('SPECIES_SNORLAX', 'ABILITY_CLOUD_NINE'),
    )
    s.state.field.weather = WEATHER_SUN_PRIMAL
    const hpBefore = s.state.battlers[1]!.mon.hp
    const act = playerAction(play(s, 'MOVE_SURF'))
    expect(act.targetDamage).not.toBeNull()
    expect(act.targetDamage!).toBeGreaterThan(0)
    expect(s.state.battlers[1]!.mon.hp).toBeLessThan(hpBefore)
  })
})

describe('cycle 150ibck - the power gate and the type2 winner', () => {
  it('Will-O-Wisp (power 0) under WEATHER_RAIN_PRIMAL still burns', () => {
    const s = session({ species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_WILL_O_WISP'] }, foeMon('SPECIES_SNORLAX'))
    s.state.field.weather = WEATHER_RAIN_PRIMAL
    const act = playerAction(play(s, 'MOVE_WILL_O_WISP'))
    // :1058 ends with `gBattleMoves[gCurrentMove].power`; 0 skips the branch.
    expect(act.cancelledBy).toBeNull()
    expect(hasFlag(s.state.battlers[1]!.mon.status1, STATUS1_BURN)).toBe(true)
  })

  it('Scorched Earth vs Heatran (GROUND wins 4x) deals damage under WEATHER_RAIN_PRIMAL', () => {
    const s = session({ species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_SCORCHED_EARTH'] }, foeMon('SPECIES_HEATRAN'))
    s.state.field.weather = WEATHER_RAIN_PRIMAL
    const hpBefore = s.state.battlers[1]!.mon.hp
    const act = playerAction(play(s, 'MOVE_SCORCHED_EARTH'))
    // FIRE/GROUND: Fire is 0.5*2 = 1x on Fire/Steel, Ground is 2*2 = 4x, so
    // CalculateMoveDamageAndEffectiveness writes GROUND into dynamicMoveType.
    expect(act.targetDamage).not.toBeNull()
    expect(act.targetDamage!).toBeGreaterThan(0)
    expect(s.state.battlers[1]!.mon.hp).toBeLessThan(hpBefore)
  })

  it('Scorched Earth vs Parasect (FIRE wins 4x) fizzles under WEATHER_RAIN_PRIMAL', () => {
    const s = session({ species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_SCORCHED_EARTH'] }, foeMon('SPECIES_PARASECT'))
    s.state.field.weather = WEATHER_RAIN_PRIMAL
    const hpBefore = s.state.battlers[1]!.mon.hp
    const ppBefore = s.state.battlers[0]!.mon.pp[0]!
    const act = playerAction(play(s, 'MOVE_SCORCHED_EARTH'))
    // FIRE/GROUND: Fire is 2*2 = 4x on Bug/Grass, Ground is 0.5*0.5 = 0.25x, so the
    // GET_MOVE_TYPE answer is FIRE and the fizzle branch fires.
    expect(act.targetDamage).toBeNull()
    expect(s.state.battlers[1]!.mon.hp).toBe(hpBefore)
    expect(s.state.battlers[0]!.mon.pp[0]).toBe(ppBefore - 1)
    expect(s.state.battlers[0]!.lastMove).toBe(MOVE_UNSET)
  })
})

describe('cycle 150ibck - the primal check runs before the sleep canceller', () => {
  it('a sleeping Flamethrower user pays one PP and its sleep counter does not move', () => {
    const s = session({ species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_FLAMETHROWER'] }, foeMon('SPECIES_SNORLAX'))
    s.state.field.weather = WEATHER_RAIN_PRIMAL
    s.state.battlers[0]!.mon.status1 = setCounter(0, STATUS1_SLEEP, 3)
    const ppBefore = s.state.battlers[0]!.mon.pp[0]!
    const act = playerAction(play(s, 'MOVE_FLAMETHROWER'))
    // :1058-1062 return before AtkCanceller_UnableToUseMove at :1081, so the sleep
    // counter (CANCELLER_ASLEEP, battle_util.c:3209-3247) is never decremented.
    expect(act.targetDamage).toBeNull()
    expect(s.state.battlers[0]!.mon.pp[0]).toBe(ppBefore - 1)
    expect(getCounter(s.state.battlers[0]!.mon.status1, STATUS1_SLEEP)).toBe(3)
    expect(s.state.battlers[0]!.lastMove).toBe(MOVE_UNSET)
  })
})
