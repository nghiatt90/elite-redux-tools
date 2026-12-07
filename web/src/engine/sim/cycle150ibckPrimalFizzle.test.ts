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
  STATUS1_POISON,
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

/** A fixed-value RandomSource that counts draws since the last reset. */
type CountingRng = RandomSource & { calls: number; reset: () => void }
function countingRng(value = 1): CountingRng {
  const rng: CountingRng = {
    calls: 0,
    reset: () => {
      rng.calls = 0
    },
    random16: () => {
      rng.calls++
      return value
    },
  }
  return rng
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
 * entry/weather ability cannot perturb the weather check. `player` may be a whole
 * party; only the lead's ability slots are overridden. */
function session(
  player: PlayerSpec | PlayerSpec[],
  foe: TrainerMonData,
  rng: RandomSource = fixedRng(1),
): BattleSession {
  const specs = Array.isArray(player) ? player : [player]
  const party = buildPlayerParty(
    specs.map((p) => ({ species: p.species, level: 50, moves: p.moves })),
    50,
    data,
  )
  party[0]!.abilities = { ability: specs[0]!.ability, innates: [null, null, null] }
  const s = createSession({ data, playerParty: party, opponentTrainer: trainer([foe]), rng })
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

// ---------------------------------------------------------------------------
// Cmd_accuracycheck (battle_script_commands.c:1398-1447) is the whole of the
// fizzle script's first opcode, so everything it does applies. The three blocks
// below cover the parts the first pass missed.
// ---------------------------------------------------------------------------

describe('cycle 150ibck - JumpIfMoveAffectedByProtect runs before the roll', () => {
  it('Flamethrower under WEATHER_RAIN_PRIMAL into Protect: one PP, no damage, no accuracy draw', () => {
    const rng = countingRng(1)
    const s = session(
      { species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_FLAMETHROWER'] },
      foeMon('SPECIES_SNORLAX'),
      rng,
    )
    s.state.field.weather = WEATHER_RAIN_PRIMAL
    s.state.battlers[1]!.round.protectMove = 'MOVE_PROTECT'
    const hpBefore = s.state.battlers[1]!.mon.hp
    const ppBefore = s.state.battlers[0]!.mon.pp[0]!
    rng.reset()
    const act = playerAction(play(s, 'MOVE_FLAMETHROWER'))
    // Cmd_accuracycheck calls JumpIfMoveAffectedByProtect first (:1422, body :1240-1249).
    // PROTECT_BLOCK sets MOVE_RESULT_MISSED and jumps to BattleScript_PrintMoveMissed
    // (data/battle_scripts_1.s:3092-3101), whose attackstring/ppreduce still run. It never
    // reaches GetTotalAccuracy, the Anticipation branch or the `Random() % 100` draw.
    expect(act.missed).toBe(true)
    expect(act.targetDamage).toBeNull()
    expect(s.state.battlers[1]!.mon.hp).toBe(hpBefore)
    expect(s.state.battlers[0]!.mon.pp[0]).toBe(ppBefore - 1)
    const protectDraws = rng.calls

    // Control: the same fizzle without Protect reaches the roll, so it draws exactly one
    // more random16 (the accuracycheck's `Random() % 100`).
    const controlRng = countingRng(1)
    const control = session(
      { species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_FLAMETHROWER'] },
      foeMon('SPECIES_SNORLAX'),
      controlRng,
    )
    control.state.field.weather = WEATHER_RAIN_PRIMAL
    controlRng.reset()
    playerAction(play(control, 'MOVE_FLAMETHROWER'))
    expect(controlRng.calls).toBe(protectDraws + 1)
  })
})

describe('cycle 150ibck - ABILITYEFFECT_ABSORBING fires on a passed accuracy check', () => {
  it('Surf under WEATHER_SUN_PRIMAL into Water Absorb heals maxHp/4 and spends one PP', () => {
    const s = session(
      { species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_SURF'] },
      foeMon('SPECIES_SNORLAX', 'ABILITY_WATER_ABSORB'),
    )
    s.state.field.weather = WEATHER_SUN_PRIMAL
    const target = s.state.battlers[1]!
    target.mon.hp = target.mon.maxHp - 100
    const hpBefore = target.mon.hp
    const ppBefore = s.state.battlers[0]!.mon.pp[0]!
    const act = playerAction(play(s, 'MOVE_SURF'))
    // Cmd_accuracycheck (:1445) -> JumpIfMoveFailed (:1212-1228) -> ABILITYEFFECT_ABSORBING
    // on the target (battle_util.c:4422-4444): `gBattleMoveDamage = maxHP / 4`, applied as
    // a heal. BattleScript_PPReduce (battle_util.c:4481) spends the move's PP once, then
    // BattleScript_AfterAbsorbEffect (data/battle_scripts_1.s:10038-10042) goes to MoveEnd.
    expect(s.state.battlers[1]!.mon.hp).toBe(hpBefore + Math.floor(target.mon.maxHp / 4))
    expect(s.state.battlers[0]!.mon.pp[0]).toBe(ppBefore - 1)
    expect(act.targetDamage).toBeNull()
  })
})

describe('cycle 150ibck - a move called by another move re-runs attackcanceler', () => {
  it('Sleep Talk calling Flamethrower under WEATHER_RAIN_PRIMAL fizzles; Sleep Talk PP drops once', () => {
    const s = session(
      { species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_FLAMETHROWER', 'MOVE_SLEEP_TALK'] },
      foeMon('SPECIES_SNORLAX'),
      countingRng(0),
    )
    s.state.field.weather = WEATHER_RAIN_PRIMAL
    s.state.battlers[0]!.mon.status1 = setCounter(0, STATUS1_SLEEP, 3)
    const hpBefore = s.state.battlers[1]!.mon.hp
    const sleepTalkPpBefore = s.state.battlers[0]!.mon.pp[1]!
    const flamethrowerPpBefore = s.state.battlers[0]!.mon.pp[0]!
    const outcome = play(s, 'MOVE_SLEEP_TALK')
    // Cmd_trychoosesleeptalkmove queues the called move as an extra attack
    // (battle_script_commands.c:10931-10939) and HandleAction_UseMove makes it
    // gCurrentMove/gChosenMove (battle_util.c:204), so its own attackcanceler hits the
    // primal branch. Its ppreduce spends no Flamethrower PP: the Sleep Talk script set
    // HITMARKER_NO_PPDEDUCT before trychoosesleeptalkmove (data/battle_scripts_1.s:4776) and
    // Cmd_ppreduce consumes it without deducting (battle_script_commands.c:1465-1467), so
    // only Sleep Talk's own ppreduce (:4775) runs.
    expect(s.state.battlers[1]!.mon.hp).toBe(hpBefore)
    expect(outcome.actions.some((a) => a.battlerId === 0 && a.missed && a.targetDamage === null)).toBe(true)
    expect(s.state.battlers[0]!.mon.pp[1]).toBe(sleepTalkPpBefore - 1)
    expect(s.state.battlers[0]!.mon.pp[0]).toBe(flamethrowerPpBefore)
    // The chosen move (Sleep Talk) is recorded in gLastUsedMove: case 17 writes it only when
    // !gProcessingExtraAttacks (battle_script_commands.c:4738-4743), so the queued extra
    // attack's fizzle does not overwrite it. (The per-battler gLastMoves is 0xFFFF here:
    // TryPerformExtraAction's ClearMiscTurnFlags cleared HITMARKER_OBEYS, battle_util.c:727-741,
    // so case 17's else branch applies. The jumptocalledmove path is covered by the Assist
    // case below, where OBEYS survives.)
    expect(s.state.lastUsedMove).toBe('MOVE_SLEEP_TALK')
  })

  it('Assist calling Flamethrower keeps gLastMoves = gChosenMove (not 0xFFFF)', () => {
    // jumptocalledmove TRUE (:5907-5914): HITMARKER_OBEYS was set by Assist's own
    // attackcanceler (:1146) and is not cleared, so case 17 writes gChosenMove/gCurrentMove
    // (:4747-4751). Without that, the called fizzle would leave MOVE_UNSET here.
    const s = session(
      [
        { species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_ASSIST'] },
        { species: 'SPECIES_SNORLAX', ability: null, moves: ['MOVE_FLAMETHROWER'] },
      ],
      foeMon('SPECIES_SNORLAX'),
      countingRng(0),
    )
    s.state.field.weather = WEATHER_RAIN_PRIMAL
    const hpBefore = s.state.battlers[1]!.mon.hp
    const act = playerAction(play(s, 'MOVE_ASSIST'))
    expect(act.missed).toBe(true)
    expect(act.targetDamage).toBeNull()
    expect(s.state.battlers[1]!.mon.hp).toBe(hpBefore)
    expect(s.state.battlers[0]!.lastMove).toBe('MOVE_ASSIST')
    expect(s.state.battlers[0]!.lastResultingMove).toBe('MOVE_FLAMETHROWER')
  })
})

// ---------------------------------------------------------------------------
// A fizzled move must NOT trigger the protect-like contact effect.
//
// touchedProtectLike has exactly one assignment, Cmd_attackcanceler's tail
// (battle_script_commands.c:1198-1201). The primal branch returns at :1061/:1067,
// before that line, and the fizzle scripts end in `goto BattleScript_MoveEnd`
// (data/battle_scripts_1.s:9910/:9926), so attackcanceler is never resumed. The
// fizzle's own JumpIfMoveAffectedByProtect (:1240-1249) does not set the flag, so
// MOVEEND_PROTECT_LIKE_EFFECT (:4343-4347) does nothing: no Baneful Bunker poison,
// Spiky Shield damage, stat drop or bleed.
// ---------------------------------------------------------------------------

describe('cycle 150ibck - a fizzled contact move does not trigger the protect-like effect', () => {
  it('Fire Punch into Baneful Bunker under WEATHER_RAIN_PRIMAL: no poison, no damage, one PP', () => {
    const s = session({ species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_FIRE_PUNCH'] }, foeMon('SPECIES_SNORLAX'))
    s.state.field.weather = WEATHER_RAIN_PRIMAL
    s.state.battlers[1]!.round.protectMove = 'MOVE_BANEFUL_BUNKER'
    const hpBefore = s.state.battlers[1]!.mon.hp
    const ppBefore = s.state.battlers[0]!.mon.pp[0]!
    const act = playerAction(play(s, 'MOVE_FIRE_PUNCH'))
    // :1060-1061: CancelMultiTurnMoves then return. touchedProtectLike is only set at
    // :1201, after this return, so the Baneful Bunker poison (MOVE_EFFECT_POISON via
    // :4377) never reaches the attacker. The fizzle's ppreduce still spends one PP.
    expect(s.state.battlers[0]!.mon.status1).toBe(0)
    expect(s.state.battlers[1]!.mon.hp).toBe(hpBefore)
    expect(s.state.battlers[0]!.mon.pp[0]).toBe(ppBefore - 1)
    expect(act.missed).toBe(true)
    expect(act.targetDamage).toBeNull()
  })

  it('control: Fire Punch into Baneful Bunker under WEATHER_RAIN_TEMPORARY poisons the user', () => {
    const s = session({ species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_FIRE_PUNCH'] }, foeMon('SPECIES_SNORLAX'))
    s.state.field.weather = WEATHER_RAIN_TEMPORARY
    s.state.battlers[1]!.round.protectMove = 'MOVE_BANEFUL_BUNKER'
    const hpBefore = s.state.battlers[1]!.mon.hp
    const act = playerAction(play(s, 'MOVE_FIRE_PUNCH'))
    // Ordinary rain does not fizzle, so the move reaches Cmd_attackcanceler's tail
    // (:1198-1201): the contact Fire Punch sets touchedProtectLike, and
    // MOVEEND_PROTECT_LIKE_EFFECT (:4343-4347) poisons the attacker. Proves the effect
    // is reachable -- the fizzle test above is not passing because the path is dead.
    expect(hasFlag(s.state.battlers[0]!.mon.status1, STATUS1_POISON)).toBe(true)
    expect(s.state.battlers[1]!.mon.hp).toBe(hpBefore)
    expect(act.missed).toBe(true)
    expect(act.targetDamage).toBeNull()
  })
})
