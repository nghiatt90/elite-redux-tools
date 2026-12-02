/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ce5i: gBattlerAttacker tracking in drainQueuedSwitches (turn.ts).
// Two C rules are pinned here:
//  1. TryPerformExtraAction (src/battle_util.c:770-787) runs the queued extra-attack
//     half BEFORE the switch half, and each executed extra attack leaves
//     gBattlerAttacker on that attack's attacker (HandleAction_UseMove, :180).
//  2. A completed switch reassigns gBattlerAttacker to the switched-in battler:
//     BattleScript_RoarSuccessSwitch / EmergencyExit / EjectButtonActivates all end
//     `switchineffects BS_TARGET` (data/battle_scripts_1.s:7558, :9500, :11375), and
//     Cmd_switchineffects sets `gBattlerAttacker = gActiveBattler =
//     GetBattlerForBattleScript(arg)` (battle_script_commands.c:5476-5479).
//     A blocked forced switch ends at restoreattackerandtargetfrom34, which restores
//     the sourceBattler saved at HandleAction_Switch :383.
import { describe, expect, it } from 'vitest'

import { B_SIDE_OPPONENT, B_SIDE_PLAYER } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn } from './driver/session'
import type { RandomSource } from './state'

const data = loadSimData()

function onesRng(): RandomSource {
  return { random16: () => 1 }
}

function foeMon(species: string, ability: string, moves: string[], item = 'ITEM_NONE'): TrainerMonData {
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
    forcedDouble: false,
    parties: { ace: mons, elite: mons, hell: mons },
  }
}

function makeParty(specs: Array<{ species: string; moves: string[]; item?: string }>) {
  const party = buildPlayerParty(
    specs.map((s) => ({ species: s.species, level: 50, moves: s.moves, item: s.item })),
    50,
    data,
  )
  for (const slot of party) slot.abilities = { ability: null, innates: [null, null, null] }
  return party
}

describe('cyclece5i: gBattlerAttacker in drainQueuedSwitches', () => {
  it('A. a Dancer extra attack seeds the Eject Pack undo (not the turn-order battler)', () => {
    // Player 0 (Aegislash-Blade, Eject Pack) uses Feather Dance on opponent 1.
    // Opponent 1 (Aegislash-Blade, Dancer) copies the dance (moveEnd.ts runMoveEndDancer),
    // queueing an extra attack with attacker = 1 targeting player 0 (dancerId ^ 1).
    // Drain after player 0's action:
    //   drainQueuedExtraAttacks runs the copy (attacker 1). Its Feather Dance lowers player 0's
    //   Attack, queueing an EJECT_BUTTON switch for battler 0 (statBuffs.ts:820-835).
    //   drainQueuedSwitches then pops that switch. HandleAction_Switch's UndoFormChange
    //   (battle_util.c:380) must run on gBattlerAttacker = 1 (the extra attacker), not on
    //   the slot that just acted. So opponent party slot 0 reverts, player party slot 0 does not.
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_AEGISLASH_BLADE', moves: ['MOVE_FEATHER_DANCE'], item: 'ITEM_EJECT_PACK' },
        { species: 'SPECIES_RHYDON', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([
        foeMon('SPECIES_AEGISLASH_BLADE', 'ABILITY_DANCER', ['MOVE_SPLASH']),
        foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_FEATHER_DANCE'),
      buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'),
    )

    // The extra attacker (battler 1) owns party slot 0, which UndoFormChange reverted.
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_AEGISLASH')
    expect(s.state.battlers[1]!.partyIndex).toBe(0)
    // The Eject Pack switch still moved player battler 0 to slot 1, but its own slot 0 kept
    // the battle form: UndoFormChange never ran on it.
    expect(s.state.battlers[0]!.partyIndex).toBe(1)
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_AEGISLASH_BLADE')
  })

  it('B. two queued switches: the second undo lands on the first switch\'s incoming mon', () => {
    // Player 0 (lead) uses Lunge on opponent 1. Opponent 1 holds Eject Pack and has
    // Restraining Order. The Lunge stat drop is a secondary effect, applied before move end,
    // so it queues the Eject Pack switch of opponent 1 first. Restraining Order's onDefender
    // hook (moveEnd.ts, abilities.cc:8579-8597) then queues a forced switch of the ATTACKER
    // (player 0): switchingBattler = 0, sourceBattler = 1.
    // The drain pops LIFO, so Restraining Order's switch (0) runs first:
    //   HandleAction_Switch sets gBattlerAttacker = sourceBattler = 1, forceRandomSwitch
    //   succeeds, and Cmd_switchineffects BS_TARGET puts gBattlerAttacker back to the
    //   switched-in battler (0). onesRng picks player party slot 1 (1 % 6 = 1).
    // The second switch (opponent 1's Eject Pack) then runs UndoFormChange on gBattlerAttacker
    // = 0, i.e. the incoming Aegislash-Blade in player slot 1 -- not on sourceBattler 1.
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_BLISSEY', moves: ['MOVE_LUNGE'] },
        { species: 'SPECIES_AEGISLASH_BLADE', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([
        foeMon('SPECIES_AEGISLASH_BLADE', 'ABILITY_RESTRAINING_ORDER', ['MOVE_SPLASH'], 'ITEM_EJECT_PACK'),
        foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_LUNGE'),
      buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'),
    )

    // Restraining Order phazed player 0 into slot 1 (Aegislash-Blade), which the second
    // switch's UndoFormChange reverted to Aegislash.
    expect(s.state.battlers[0]!.partyIndex).toBe(1)
    expect(s.state.sides[B_SIDE_PLAYER].party[1]!.speciesId).toBe('SPECIES_AEGISLASH')
    // Opponent 1's own slot kept its battle form: the second undo did not land on sourceBattler 1.
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_AEGISLASH_BLADE')
  })

  it('negative: a Rooted blocked forced switch leaves the next undo on sourceBattler', () => {
    // Same two-switch setup, but player 0 used Ingrain on turn 1, so forceRandomSwitch sees
    // STATUS3_ROOTED on the target and returns 'BLOCKED' (moveEffects.ts forceRandomSwitch).
    // The blocked script ends at restoreattackerandtargetfrom34, restoring gBattlerAttacker to
    // the sourceBattler saved at HandleAction_Switch :383 = opponent 1. The next queued switch
    // (opponent 1's Eject Pack) therefore undoes battler 1's party slot.
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_AEGISLASH_BLADE', moves: ['MOVE_INGRAIN', 'MOVE_LUNGE'] },
        { species: 'SPECIES_RHYDON', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([
        foeMon('SPECIES_AEGISLASH_BLADE', 'ABILITY_RESTRAINING_ORDER', ['MOVE_SPLASH'], 'ITEM_EJECT_PACK'),
        foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_INGRAIN'),
      buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'),
    )
    expect(s.state.battlers[0]!.partyIndex).toBe(0)

    stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_LUNGE'),
      buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'),
    )

    // The blocked switch did not move player 0.
    expect(s.state.battlers[0]!.partyIndex).toBe(0)
    // The next entry's undo landed on sourceBattler = opponent 1 (not on switchingBattler = 0):
    // opponent slot 0 reverted, player slot 0 kept its battle form.
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_AEGISLASH')
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_AEGISLASH_BLADE')
  })
})
