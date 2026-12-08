/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 150ibckc: Blunder Policy (ITEM_BLUNDER_POLICY).
//
// C at the pinned SHA, two halves:
// 1. Arming, Cmd_accuracycheck, src/battle_script_commands.c:1433-1436 -- the random-roll miss branch:
//        } else if ((Random() % 100) >= accuracy) {
//            gMoveResultFlags |= MOVE_RESULT_MISSED;
//            if (GetBattlerHoldEffect(gBattlerAttacker, TRUE) == HOLD_EFFECT_BLUNDER_POLICY)
//                gBattleStruct->blunderPolicy = TRUE;  // Only activates from missing through acc/evasion checks
//    The `else if` means the Anticipation branch (:1427-1432) skips both the roll and this write; a Protect
//    block returns at :1422 before the roll; multi-hit follow-ups (:1412-1418) never reach it. A STATUS move
//    that misses its own roll does arm it.
// 2. Firing, MOVEEND_KINGSROCK (battle_script_commands.c:4672-4676) ->
//    ItemBattleEffects(ITEMEFFECT_KINGSROCK, 0, FALSE) -> battle_util.c:6055-6062:
//        case HOLD_EFFECT_BLUNDER_POLICY:
//            if (gBattleStruct->blunderPolicy && gBattleMons[gBattlerAttacker].hp != 0 && CanRaiseStat(gBattlerAttacker, STAT_SPEED)) {
//                gBattleStruct->blunderPolicy = FALSE;
//                ... SetStatChanger(STAT_SPEED, 2); BattleScriptCall(BattleScript_AttackerItemStatRaise);
//            }
//    BattleScript_AttackerItemStatRaise (data/battle_scripts_1.s:7618-7632): Unnerve returns before the boost
//    (item kept), statbuffchange returns on WONT_INCREASE (item kept), and only a landed boost reaches
//    `removeitem BS_ATTACKER`. The flag is battle-global and cleared only when that branch starts, so a miss
//    at +6 Speed leaves it armed for the holder's next move end -- including a move that hits.
//
// Move data (data/v2.65beta/moves.json): Focus Blast accuracy 75 SPECIAL, Hypnosis accuracy 60 STATUS,
// Tackle accuracy 100 PHYSICAL. Stat stages are the internal 0..12 scale with 6 neutral (state.ts:30-35).
import { describe, expect, it } from 'vitest'

import { DEFAULT_STAT_STAGE, STAT_SPEED } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn, type BattleSession } from './driver/session'
import type { RandomSource } from './state'

const data = loadSimData()

function fixedRng(value = 1): RandomSource {
  return { random16: () => value }
}

/** A fixed-value source whose value can be changed between turns (test 7 needs a miss then a hit). */
type SettableRng = RandomSource & { set: (value: number) => void }
function settableRng(value: number): SettableRng {
  let current = value
  return {
    random16: () => current,
    set: (next: number) => {
      current = next
    },
  }
}

function foeMon(species: string, ability = 'ABILITY_NONE', moves: string[] = ['MOVE_TACKLE']): TrainerMonData {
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

/** Level-50 player vs a same-level foe (the driver derives the opponent's level from the
 * player's highest level). Both sides' innate slots are cleared so no unrelated onEntry
 * ability perturbs the turn. */
function session(player: PlayerSpec, foe: TrainerMonData, rng: RandomSource = fixedRng(1)): BattleSession {
  const party = buildPlayerParty(
    [{ species: player.species, level: 50, item: player.item ?? null, moves: player.moves }],
    50,
    data,
  )
  party[0]!.abilities = { ability: player.ability, innates: [null, null, null] }
  const s = createSession({ data, playerParty: party, opponentTrainer: trainer([foe]), rng })
  s.state.battlers[1]!.mon.abilities.innates = [null, null, null]
  return s
}

const playerSpeedStage = (s: BattleSession): number => s.state.battlers[0]!.mon.statStages[STAT_SPEED]
const playerItem = (s: BattleSession): string | null => s.state.battlers[0]!.mon.itemId

const PLAYER_MISSING_FOCUS_BLAST = (item: string | null = 'ITEM_BLUNDER_POLICY'): PlayerSpec => ({
  species: 'SPECIES_MUDKIP',
  ability: 'ABILITY_NONE',
  item,
  moves: ['MOVE_FOCUS_BLAST', 'MOVE_TACKLE'],
})

describe('cycle 150ibckc - Blunder Policy', () => {
  it('a Focus Blast miss arms it and move end raises Speed by 2 and consumes the item', () => {
    // fixedRng(99): 99 % 100 = 99 >= Focus Blast's 75 -> the RANDOM ROLL misses (:1433).
    const s = session(PLAYER_MISSING_FOCUS_BLAST(), foeMon('SPECIES_MAGIKARP'), fixedRng(99))
    const foeHpBefore = s.state.battlers[1]!.mon.hp
    expect(playerItem(s)).toBe('ITEM_BLUNDER_POLICY')

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_FOCUS_BLAST'), null)

    expect(playerSpeedStage(s)).toBe(DEFAULT_STAT_STAGE + 2) // 8
    expect(playerItem(s)).toBeNull() // removeitem BS_ATTACKER (battle_scripts_1.s:7630)
    // Cmd_removeitem (:6040-6053) records usedHeldItems so Recycle can restore the item.
    expect(s.state.battlers[0]!.usedHeldItem).toBe('ITEM_BLUNDER_POLICY')
    expect(s.state.blunderPolicy).toBe(false) // cleared before the script (:6057)
    // The foe's own Tackle (99 < 100) hits; the missed Focus Blast dealt it no damage.
    expect(s.state.battlers[1]!.mon.hp).toBe(foeHpBefore)
  })

  it('consumes through Cmd_removeitem: Unburden arms when the item is used up', () => {
    // Cmd_removeitem -> UpdateBattlerItem(battler, ITEM_NONE) (:6040-6053, :2214): Unburden's
    // ability state goes to 1 when the item leaves, so a bare `itemId = null` would miss it.
    const s = session(
      { ...PLAYER_MISSING_FOCUS_BLAST(), ability: 'ABILITY_UNBURDEN' },
      foeMon('SPECIES_MAGIKARP'),
      fixedRng(99), // 99 >= 75 -> miss
    )
    // The primary ability is slot 0 in mon.abilities (findAbilitySlot, statusEffects.ts:469-478).
    expect(s.state.battlers[0]!.mon.abilities.ability).toBe('ABILITY_UNBURDEN')

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_FOCUS_BLAST'), null)

    expect(playerSpeedStage(s)).toBe(DEFAULT_STAT_STAGE + 2) // 8
    expect(playerItem(s)).toBeNull()
    expect(s.state.battlers[0]!.volatiles.abilityState[0]).toBe(1) // Unburden consumed
    expect(s.state.blunderPolicy).toBe(false)
  })

  it('negative: a hit does not arm it, so nothing fires', () => {
    // fixedRng(1): 1 < 75 -> Focus Blast lands.
    const s = session(PLAYER_MISSING_FOCUS_BLAST(), foeMon('SPECIES_MAGIKARP'), fixedRng(1))

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_FOCUS_BLAST'), null)

    expect(playerSpeedStage(s)).toBe(DEFAULT_STAT_STAGE) // 6
    expect(playerItem(s)).toBe('ITEM_BLUNDER_POLICY')
    expect(s.state.blunderPolicy).toBe(false)
  })

  it('a STATUS move that misses its own roll also arms it (Hypnosis, accuracy 60)', () => {
    const s = session(
      { species: 'SPECIES_MUDKIP', ability: 'ABILITY_NONE', item: 'ITEM_BLUNDER_POLICY', moves: ['MOVE_HYPNOSIS'] },
      foeMon('SPECIES_MAGIKARP'),
      fixedRng(99), // 99 >= 60 -> miss
    )

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_HYPNOSIS'), null)

    expect(playerSpeedStage(s)).toBe(DEFAULT_STAT_STAGE + 2) // 8
    expect(playerItem(s)).toBeNull()
    expect(s.state.blunderPolicy).toBe(false)
  })

  it('negative: a Protect block never rolls accuracy, so it does not arm it', () => {
    const s = session(PLAYER_MISSING_FOCUS_BLAST(), foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_PROTECT']), fixedRng(99))

    // Protect has +4 priority, so the foe's block is up before Focus Blast.
    stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_FOCUS_BLAST'),
      buildMoveAction(s.state, data, 1, 'MOVE_PROTECT'),
    )

    expect(playerSpeedStage(s)).toBe(DEFAULT_STAT_STAGE) // 6
    expect(playerItem(s)).toBe('ITEM_BLUNDER_POLICY')
    expect(s.state.blunderPolicy).toBe(false)
  })

  it('negative: a miss without the item does not arm it', () => {
    const s = session(PLAYER_MISSING_FOCUS_BLAST(null), foeMon('SPECIES_MAGIKARP'), fixedRng(99))

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_FOCUS_BLAST'), null)

    expect(playerSpeedStage(s)).toBe(DEFAULT_STAT_STAGE)
    expect(s.state.blunderPolicy).toBe(false)
  })

  it('Unnerve clears the flag but blocks the boost and keeps the item', () => {
    // `jumpifconsumableblocked BS_ATTACKER` (battle_scripts_1.s:7620) ->
    // VARIOUS_JUMP_IF_CONSUMABLE_BLOCKED, battle_script_commands.c:9024-9032.
    const s = session(PLAYER_MISSING_FOCUS_BLAST(), foeMon('SPECIES_MAGIKARP', 'ABILITY_UNNERVE'), fixedRng(99))

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_FOCUS_BLAST'), null)

    expect(playerSpeedStage(s)).toBe(DEFAULT_STAT_STAGE) // 6
    expect(playerItem(s)).toBe('ITEM_BLUNDER_POLICY')
    expect(s.state.blunderPolicy).toBe(false) // cleared at :6057, before the script runs
  })

  it('C quirk: a miss at +6 leaves the flag armed; the next move end fires it even on a hit', () => {
    const rng = settableRng(99)
    const s = session(PLAYER_MISSING_FOCUS_BLAST(), foeMon('SPECIES_MAGIKARP'), rng)
    s.state.battlers[0]!.mon.statStages[STAT_SPEED] = 12 // MAX_STAT_STAGE, so CanRaiseStat is false

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_FOCUS_BLAST'), null)

    // CanRaiseStat fails, so the `if` (:6056) never enters and the flag is NOT cleared.
    expect(playerSpeedStage(s)).toBe(12)
    expect(playerItem(s)).toBe('ITEM_BLUNDER_POLICY')
    expect(s.state.blunderPolicy).toBe(true)

    s.state.battlers[0]!.mon.statStages[STAT_SPEED] = DEFAULT_STAT_STAGE
    rng.set(1) // Tackle (accuracy 100) hits: 1 < 100
    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_TACKLE'), null)

    expect(playerSpeedStage(s)).toBe(DEFAULT_STAT_STAGE + 2) // 8
    expect(playerItem(s)).toBeNull()
    expect(s.state.blunderPolicy).toBe(false)
  })

  it('Contrary flips the +2 into a -2, and the item is still consumed', () => {
    // ChangeStatBuffs :9749 flips statValue under Contrary; CanRaiseStat's CompareStat flips too
    // (battle_util.c:8545-8561), so a neutral stage still passes the gate.
    const s = session(
      { ...PLAYER_MISSING_FOCUS_BLAST(), ability: 'ABILITY_CONTRARY' },
      foeMon('SPECIES_MAGIKARP'),
      fixedRng(99),
    )

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_FOCUS_BLAST'), null)

    expect(playerSpeedStage(s)).toBe(DEFAULT_STAT_STAGE - 2) // 4
    expect(playerItem(s)).toBeNull()
    expect(s.state.blunderPolicy).toBe(false)
  })
})
