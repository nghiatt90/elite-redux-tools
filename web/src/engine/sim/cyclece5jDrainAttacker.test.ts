/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ce5j: drainQueuedSwitches reports the in-turn gBattlerAttacker it leaves behind, and
// executeTurn carries it in lastAttackerId for the next chosen switch's UndoFormChange
// (src/battle_util.c:380). TryPerformExtraAction runs the extra-attack half before the switch
// half (:775-787); HandleAction_UseMove leaves gBattlerAttacker on the extra attacker (:180), and
// a completed queued switch ends in Cmd_switchineffects, which sets gBattlerAttacker to the
// switched-in battler (battle_script_commands.c:5476-5479). Nothing drains = the stale value is
// left untouched.
import { describe, expect, it } from 'vitest'

import { B_SIDE_OPPONENT, B_SIDE_PLAYER } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn } from './driver/session'
import type { RandomSource } from './state'
import type { ChosenAction } from './turnOrder'

const data = loadSimData()

function onesRng(): RandomSource {
  return { random16: () => 1 }
}

const SWITCH_ACTION: ChosenAction = {
  action: 'SWITCH',
  moveToBeUsed: null,
  chosenMove: null,
  target: null,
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

describe('cyclece5j: drainQueuedSwitches reports the in-turn attacker', () => {
  it('1. preempt: the Tag extra attacker is gBattlerAttacker, so the foe chosen switch undoes on it', () => {
    // Opponent 1's chosen switch is slot 0 (switches sort first). tryPreemptiveActions
    // (battle_util.c:821-835) walks the foe of the acting battler: player 0 has Tag, which
    // queues a Pursuit with attacker = 0 at the switching foe. The drain executes it
    // (HandleAction_UseMove :180 leaves gBattlerAttacker = 0), so the switch's UndoFormChange
    // must revert player party slot 0 -- not the battlersCount - 1 fallback (1).
    const party = makeParty([
      { species: 'SPECIES_AEGISLASH_BLADE', moves: ['MOVE_SPLASH'] },
      { species: 'SPECIES_RHYDON', moves: ['MOVE_SPLASH'] },
    ])
    party[0]!.abilities.ability = 'ABILITY_TAG'
    const s = createSession({
      data,
      playerParty: party,
      opponentTrainer: trainer([
        foeMon('SPECIES_AEGISLASH_BLADE', 'ABILITY_NONE', ['MOVE_SPLASH']),
        foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'), SWITCH_ACTION)

    // Player 0 is the extra attacker: its party record reverted.
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_AEGISLASH')
    // The switching foe's own form was not undone.
    expect(s.state.battlers[1]!.partyIndex).toBe(1)
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_AEGISLASH_BLADE')
  })

  it('2. post-action drain: Cmd_switchineffects attacker of a queued switch seeds the next chosen switch', () => {
    // Both battlers switch (slots 0 and 1). Player 0's switch-in Rhydon has Intimidate, which
    // drops opponent 1's Attack; its Eject Pack (the EJECT_BUTTON script, statBuffs.ts:827)
    // queues a switch of opponent 1 that the post-action drain runs. Cmd_switchineffects
    // (battle_script_commands.c:5476-5479) leaves gBattlerAttacker on the switched-in
    // Aegislash-Blade, so opponent 1's own chosen switch (slot 1) must undo that form -- not
    // player 0's incoming Rhydon.
    const party = makeParty([
      { species: 'SPECIES_AEGISLASH_BLADE', moves: ['MOVE_SPLASH'] },
      { species: 'SPECIES_RHYDON', moves: ['MOVE_SPLASH'] },
    ])
    party[1]!.abilities.ability = 'ABILITY_INTIMIDATE'
    const s = createSession({
      data,
      playerParty: party,
      opponentTrainer: trainer([
        foeMon('SPECIES_BLISSEY', 'ABILITY_NONE', ['MOVE_SPLASH'], 'ITEM_EJECT_PACK'),
        foeMon('SPECIES_AEGISLASH_BLADE', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    stepTurn(s, SWITCH_ACTION, SWITCH_ACTION)

    // The drain switched opponent 1 into slot 1; slot 1's chosen switch reverted that form.
    expect(s.state.sides[B_SIDE_OPPONENT].party[1]!.speciesId).toBe('SPECIES_AEGISLASH')
    // The earlier action's side kept its forms: lead slot 0 and incoming Rhydon.
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_AEGISLASH_BLADE')
    expect(s.state.sides[B_SIDE_PLAYER].party[1]!.speciesId).toBe('SPECIES_RHYDON')
  })

  it('3. negative: no queued anything leaves lastAttackerId at battlersCount - 1', () => {
    // Nothing runs before the chosen switch at action 0, so gBattlerAttacker is still the
    // battle_main.c:4515-4517 / :4571-4573 / :4605-4607 loop value, gBattlersCount - 1 = 1.
    const s = createSession({
      data,
      playerParty: makeParty([
        { species: 'SPECIES_AEGISLASH_BLADE', moves: ['MOVE_SPLASH'] },
        { species: 'SPECIES_RHYDON', moves: ['MOVE_SPLASH'] },
      ]),
      opponentTrainer: trainer([
        foeMon('SPECIES_AEGISLASH_BLADE', 'ABILITY_NONE', ['MOVE_SPLASH']),
        foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    stepTurn(s, SWITCH_ACTION, buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    expect(s.state.battlers[0]!.partyIndex).toBe(1)
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_AEGISLASH_BLADE')
    // battlersCount - 1 = opponent 1 was the undo target.
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_AEGISLASH')
  })

  it('4. blocked forced switch (Suction Cups) reports sourceBattler, not the would-be switched-in battler', () => {
    // Player 0 switches; the foe Inkay's Tag preempt Pursuit hits it, and player 0's Restraining
    // Order queues a forced switch of the attacker (Inkay) out. Inkay's innate Suction Cups
    // makes forceRandomSwitch return 'BLOCKED', so gBattlerAttacker ends on sourceBattler = player
    // 0 (battle_util.c:787-816). The chosen switch at slot 0 must undo on player 0's own record.
    const party = makeParty([
      { species: 'SPECIES_AEGISLASH_BLADE', moves: ['MOVE_SPLASH'] },
      { species: 'SPECIES_RHYDON', moves: ['MOVE_SPLASH'] },
    ])
    party[0]!.abilities.ability = 'ABILITY_RESTRAINING_ORDER'
    const s = createSession({
      data,
      playerParty: party,
      opponentTrainer: trainer([
        foeMon('SPECIES_INKAY', 'ABILITY_TAG', ['MOVE_SPLASH']),
        foeMon('SPECIES_MUDKIP', 'ABILITY_NONE', ['MOVE_SPLASH']),
      ]),
      rng: onesRng(),
    })

    stepTurn(s, SWITCH_ACTION, SWITCH_ACTION)

    // sourceBattler = player 0 (Restraining Order holder): its party record reverted.
    expect(s.state.sides[B_SIDE_PLAYER].party[0]!.speciesId).toBe('SPECIES_AEGISLASH')
    // The blocked switch left Inkay in place (party index 0).
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_INKAY')
  })
})
