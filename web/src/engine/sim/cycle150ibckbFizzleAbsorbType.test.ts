/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 150ibckb: a fizzled two-type move must test absorbing abilities against the
// SAME type that made it fizzle.
//
// Cmd_attackcanceler writes the type2 pick into gBattleStruct->dynamicMoveType
// (pipeline/.upstream/eliteredux-source/src/battle_script_commands.c:1052-1056) and
// fizzles on that type (:1058-1068). The fizzle script's accuracycheck
// (data/battle_scripts_1.s:9904) calls JumpIfMoveFailed (battle_script_commands.c:1212-1228)
// on a hit, which calls AbilityBattleEffects(ABILITYEFFECT_ABSORBING, gBattlerTarget, ...).
// That reads the type with GET_MOVE_TYPE (battle_util.c:4329-4343), i.e. dynamicMoveType,
// and hands it to TestAbsorbingAbilities (:4422-4427). So the absorber is tested against
// the canceller's type, not the move's primary type.
//
// Concrete case: Desolate Land (WEATHER_SUN_PRIMAL), MOVE_MUDDY_WATER (primary GROUND,
// type2 WATER) into SPECIES_DIGLETT_ALOLAN (GROUND/STEEL) with ABILITY_EARTH_EATER
// (absorbs GROUND, web/src/engine/abilities/impl/25-absorb.ts:30). The WATER candidate
// does 2x and wins the type2 pick, so the move fizzles on WATER and the C tests WATER
// absorbers: Earth Eater does nothing.
//
// The RNG is fixed at 1: every accuracy roll hits (1 % 100 = 1) and every crit roll
// misses (1 % 24 !== 0). Numbers come from data/v2.65beta/species.json and moves.json.
import { describe, expect, it } from 'vitest'

import { DEFAULT_STAT_STAGE, MOVE_UNSET, STAT_ACC, WEATHER_SUN_PRIMAL } from './constants'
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

describe('cycle 150ibckb - a fizzled two-type move tests the canceller type', () => {
  it('Muddy Water under Desolate Land into Earth Eater does not heal', () => {
    const s = session(
      { species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_MUDDY_WATER'] },
      foeMon('SPECIES_DIGLETT_ALOLAN', 'ABILITY_EARTH_EATER'),
    )
    s.state.field.weather = WEATHER_SUN_PRIMAL
    const target = s.state.battlers[1]!
    target.mon.hp = Math.trunc(target.mon.maxHp / 2)
    const hpBefore = target.mon.hp
    const ppBefore = s.state.battlers[0]!.mon.pp[0]!
    const act = playerAction(play(s, 'MOVE_MUDDY_WATER'))
    // GROUND is absorbed (damage -1) but WATER is 2x, so WATER wins the type2 pick and
    // the move fizzles on WATER (battle_script_commands.c:1052-1068). The absorb check
    // reads GET_MOVE_TYPE = dynamicMoveType = WATER (battle_util.c:4342), so Earth Eater
    // (GROUND) must not fire.
    expect(act.targetDamage).toBeNull()
    expect(s.state.battlers[1]!.mon.hp).toBe(hpBefore)
    expect(s.state.battlers[0]!.mon.pp[0]).toBe(ppBefore - 1)
    // HITMARKER_OBEYS is set after the canceller returned, so lastMove is 0xFFFF.
    expect(s.state.battlers[0]!.lastMove).toBe(MOVE_UNSET)
  })

  it('control: Surf under Desolate Land into Water Absorb still heals maxHp/4', () => {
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
    // Surf is a mono-WATER move, so the override carries WATER and Water Absorb fires
    // (battle_util.c:4422-4427), healing maxHP / 4.
    expect(s.state.battlers[1]!.mon.hp).toBe(hpBefore + Math.floor(target.mon.maxHp / 4))
    expect(s.state.battlers[0]!.mon.pp[0]).toBe(ppBefore - 1)
    expect(act.targetDamage).toBeNull()
  })

  it('negative: Muddy Water under Desolate Land where GROUND wins deals damage', () => {
    const s = session(
      { species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_MUDDY_WATER'] },
      foeMon('SPECIES_HEATRAN'),
    )
    s.state.field.weather = WEATHER_SUN_PRIMAL
    const hpBefore = s.state.battlers[1]!.mon.hp
    const act = playerAction(play(s, 'MOVE_MUDDY_WATER'))
    // Fire/Steel: GROUND is 4x and WATER is 2x, so the GROUND candidate wins the type2
    // pick; the primal branch only fizzles Water moves, so this deals damage normally.
    expect(act.targetDamage).not.toBeNull()
    expect(act.targetDamage!).toBeGreaterThan(0)
    expect(s.state.battlers[1]!.mon.hp).toBeLessThan(hpBefore)
    expect(s.state.battlers[0]!.lastMove).toBe('MOVE_MUDDY_WATER')
    // data/v2.65beta/moves.json gives MOVE_MUDDY_WATER effectChance 30; fixedRng(1) rolls
    // 1 % 100 = 1, inside the chance, so the MOVE_EFFECT_ACC_MINUS_1 secondary resolves.
    expect(s.state.battlers[1]!.mon.statStages[STAT_ACC]).toBe(DEFAULT_STAT_STAGE - 1)
  })

  it('negative: Muddy Water without primal weather into Earth Eater deals damage', () => {
    const s = session(
      { species: 'SPECIES_MUDKIP', ability: null, moves: ['MOVE_MUDDY_WATER'] },
      foeMon('SPECIES_DIGLETT_ALOLAN', 'ABILITY_EARTH_EATER'),
    )
    // No primal weather: the normal damage path's type2 pick is still WATER, so Earth
    // Eater does not fire on the GROUND candidate.
    const hpBefore = s.state.battlers[1]!.mon.hp
    const act = playerAction(play(s, 'MOVE_MUDDY_WATER'))
    expect(act.targetDamage).not.toBeNull()
    expect(act.targetDamage!).toBeGreaterThan(0)
    expect(s.state.battlers[1]!.mon.hp).toBeLessThan(hpBefore)
    expect(s.state.battlers[0]!.lastMove).toBe('MOVE_MUDDY_WATER')
  })
})
