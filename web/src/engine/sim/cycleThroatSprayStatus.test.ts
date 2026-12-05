/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle throatspray: Throat Spray triggers on a sound STATUS move.
//
// C at the pinned SHA:
// - battle_util.c:6111-6124, ITEMEFFECT_LIFEORB_SHELLBELL / HOLD_EFFECT_THROAT_SPRAY:
//     REQUIRE(IsBattlerAlive(gBattlerAttacker))
//     REQUIRE(gRoundStructs[gBattlerAttacker].targetAffected || gTurnStructs[gBattlerAttacker].damagedMons)
//     REQUIRE(IsSoundMove(gBattlerAttacker, gCurrentMove))
//     REQUIRE(CanRaiseStat(gBattlerAttacker, STAT_SPATK))
//     REQUIRE_NOT(NoAliveMonsForEitherParty())
//   The first line of the case is "Does NOT need to be a damaging move".
// - battle_script_commands.c:4782-4785, MOVEEND_NEXT_TARGET sets targetAffected when
//   HITMARKER_UNABLE_TO_USE_MOVE is clear and the move is not MOVE_RESULT_NO_EFFECT
//   (MISSED | DOESNT_AFFECT_FOE | FAILED, include/constants/battle.h:389); MOVEEND_CLEAR_BITS
//   clears it again (:4946).
// - battle_script_commands.c:4825-4827 runs ItemBattleEffects(ITEMEFFECT_LIFEORB_SHELLBELL)
//   between those two cases for every move end, status moves included.
//
// Every number is hand-derived: DEFAULT_STAT_STAGE is 6 (constants.ts:63), so one Throat Spray
// boost is stage 7. Sing is STATUS / 60 accuracy / MOVE_FLAG_SOUND (data/v2.65beta/moves.json).
import { describe, expect, it } from 'vitest'

import { DEFAULT_STAT_STAGE, STAT_SPATK } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn, type BattleSession } from './driver/session'
import type { RandomSource } from './state'

const data = loadSimData()

function fixedRng(value: number): RandomSource {
  return { random16: () => value }
}

function foeMon(species: string, ability: string, moves: string[]): TrainerMonData {
  return {
    species,
    item: 'ITEM_NONE',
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

interface PlayerSpec {
  species: string
  ability: string | null
  item?: string | null
  moves: string[]
}

/** Player at level 50, foe at the same level (the driver derives the opponent level from the
 * player's highest level). Innates are cleared so no unrelated onEntry innate perturbs the scan. */
function session(player: PlayerSpec, foe: TrainerMonData, rng: RandomSource = fixedRng(1)): BattleSession {
  const party = buildPlayerParty(
    [{ species: player.species, level: 50, item: player.item ?? null, moves: player.moves }],
    50,
    data,
  )
  party[0]!.abilities = { ability: player.ability, innates: [null, null, null] }
  return createSession({ data, playerParty: party, opponentTrainer: trainer([foe]), rng })
}

const spAtkStage = (s: BattleSession): number => s.state.battlers[0]!.mon.statStages[STAT_SPATK]
const heldItem = (s: BattleSession): string | null => s.state.battlers[0]!.mon.itemId

describe('cycle throatspray - a sound STATUS move triggers Throat Spray', () => {
  it('Sing hits: Sp. Atk stage goes 6 -> 7 and the item is consumed', () => {
    // fixedRng(1): the accuracy draw is 1 % 100 = 1 < Sing's 60 accuracy, so the move lands
    // (the following sleep-duration draw is irrelevant here).
    const s = session(
      { species: 'SPECIES_MUDKIP', ability: 'ABILITY_NONE', item: 'ITEM_THROAT_SPRAY', moves: ['MOVE_SING'] },
      foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_TACKLE']),
      fixedRng(1),
    )
    expect(heldItem(s)).toBe('ITEM_THROAT_SPRAY')

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SING'), null)

    expect(spAtkStage(s)).toBe(DEFAULT_STAT_STAGE + 1) // 7
    expect(heldItem(s)).toBeNull()
  })

  it('negative: Sing misses (75 >= 60 accuracy), so the item stays and Sp. Atk stays 6', () => {
    const s = session(
      { species: 'SPECIES_MUDKIP', ability: 'ABILITY_NONE', item: 'ITEM_THROAT_SPRAY', moves: ['MOVE_SING'] },
      foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_TACKLE']),
      fixedRng(75),
    )

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SING'), null)

    expect(spAtkStage(s)).toBe(DEFAULT_STAT_STAGE) // 6
    expect(heldItem(s)).toBe('ITEM_THROAT_SPRAY')
  })

  it('negative: Soundproof blocks Sing (MOVE_RESULT_DOESNT_AFFECT_FOE), so the item stays', () => {
    const s = session(
      { species: 'SPECIES_MUDKIP', ability: 'ABILITY_NONE', item: 'ITEM_THROAT_SPRAY', moves: ['MOVE_SING'] },
      foeMon('SPECIES_MAGIKARP', 'ABILITY_SOUNDPROOF', ['MOVE_TACKLE']),
      fixedRng(1),
    )

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SING'), null)

    expect(spAtkStage(s)).toBe(DEFAULT_STAT_STAGE) // 6
    expect(heldItem(s)).toBe('ITEM_THROAT_SPRAY')
  })

  it('negative: Tail Whip is a STATUS move with no sound flag, so the item stays', () => {
    const s = session(
      { species: 'SPECIES_MUDKIP', ability: 'ABILITY_NONE', item: 'ITEM_THROAT_SPRAY', moves: ['MOVE_TAIL_WHIP'] },
      foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_TACKLE']),
      fixedRng(1),
    )

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_TAIL_WHIP'), null)

    expect(spAtkStage(s)).toBe(DEFAULT_STAT_STAGE) // 6
    expect(heldItem(s)).toBe('ITEM_THROAT_SPRAY')
  })

  it('a damaging sound move (Snarl) still boosts exactly once: stage 7, not 8', () => {
    // Wailord is bulky enough to survive one Snarl, so the battle does not end and
    // REQUIRE_NOT(NoAliveMonsForEitherParty()) stays satisfied. The damaging path runs the
    // item case inside runMoveEnd; runMoveEndBookkeeping's clearBits:false call must not run it again.
    const s = session(
      { species: 'SPECIES_MUDKIP', ability: 'ABILITY_NONE', item: 'ITEM_THROAT_SPRAY', moves: ['MOVE_SNARL'] },
      foeMon('SPECIES_WAILORD', 'ABILITY_NONE', ['MOVE_TACKLE']),
      fixedRng(1),
    )

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SNARL'), null)

    expect(s.state.battleOutcome).toBeNull()
    expect(spAtkStage(s)).toBe(DEFAULT_STAT_STAGE + 1) // 7, a second trigger would make it 8
    expect(heldItem(s)).toBeNull()
  })
})
