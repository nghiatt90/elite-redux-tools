/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 161d: the AI's chosen-move view carries GetTypeBeforeUsingMove's FULL
// answer, so type-based priority abilities fire for the AI's Weather Ball and
// other retyped moves, not just for the player's.
//
//   GALE_WINGS_CLONE, src/abilities.cc:126-131:
//     CHECK(GetTypeBeforeUsingMove(move, battler) == type)
//     CHECK(BATTLER_MAX_HP(battler))
//     return 1;
//   GetTypeBeforeUsingMove, src/battle_main.c:5206-5209 -> GetMoveTypeInternal
//   :5093-5204: Weather Ball in sun is TYPE_FIRE (:5113-5122), and Pixilate's
//   onMoveType loop (:5200-5201) turns a Normal move Fairy.
//   GetMovePriority, battle_main.c:4264, forwards that resolved type to
//   onPriority; chooseAiAction's buildMoveView now resolves it through
//   `ChooseAiActionDeps.moveType` (session.ts buildDeps -> damageResolver.moveType).
//
// Every case drives the real session: chooseAiAction picks the AI's move from
// its only slot and stepTurn orders the actions. SPECIES_ELECTRODE (base Speed
// 150) is faster than SPECIES_SNORLAX (30), so with equal priority the player
// always moves first and any AI-first order proves the +1 priority.
import { describe, expect, it } from 'vitest'

import { chooseAiAction } from './ai/chooseAiAction'
import { WEATHER_SUN_TEMPORARY } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, cloneSession, createSession, stepTurn, type BattleSession } from './driver/session'
import { createRandomSource } from './rng'
import type { ChosenAction } from './turnOrder'
import { getMovePriority } from './turnOrder'

const data = loadSimData()

/** The AI's mon: a slow SPECIES_SNORLAX (base Speed 30) with one move, so the
 * AI's move choice has no alternatives and speed cannot explain an AI-first turn. */
const mon = (ability: string, moves: string[]): TrainerMonData => ({
  species: 'SPECIES_SNORLAX',
  item: 'ITEM_NONE',
  nature: 'NATURE_HARDY',
  ability,
  evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
  moves,
  ironPill: false,
  hiddenPowerType: 'TYPE_NORMAL',
})

function trainer(mons: TrainerMonData[]): TrainerData {
  return {
    ...data.trainersById.get('TRAINER_SAWYER_1')!,
    noSwitching: true,
    parties: { ace: mons, elite: mons, hell: mons },
  }
}

function makeSession(foe: TrainerMonData): BattleSession {
  const party = buildPlayerParty([{ species: 'SPECIES_ELECTRODE', level: 50, moves: ['MOVE_TACKLE'] }], 50, data)
  // Strip Electrode's species innates (Electric Surge would set a terrain at
  // switch-in); the test isolates priority, not the field.
  party[0]!.abilities = { ability: null, innates: [null, null, null] }
  return createSession({
    data,
    playerParty: party,
    opponentTrainer: trainer([foe]),
    rng: createRandomSource(1),
  })
}

function setHp(s: BattleSession, battlerId: number, hp: number, maxHp: number): void {
  const battler = s.state.battlers[battlerId]!
  battler.mon.hp = hp
  battler.mon.maxHp = maxHp
  const slot = s.state.sides[battlerId & 1].party[battler.partyIndex]
  if (slot) {
    slot.hp = hp
    slot.maxHp = maxHp
  }
}

function playerAction(s: BattleSession): ChosenAction {
  return buildMoveAction(s.state, data, 0, 'MOVE_TACKLE', s.turnDeps.damage)
}

/** The AI's own chosen action, inspected on a clone so the probe's RNG draws do
 * not shift the turn this test then runs. */
function aiActionOf(s: BattleSession): ChosenAction {
  const probe = cloneSession(s, 1)
  const { action } = chooseAiAction(probe.state, 1, probe.chooseAiDeps)
  expect(action.action).toBe('USE_MOVE')
  return action
}

/** The execution order, which is exactly the turn-order comparison's outcome. */
function orderOf(step: ReturnType<typeof stepTurn>): number[] {
  return step.outcome.actions.map((a) => a.battlerId)
}

describe('cycle 161d - the AI view carries GetTypeBeforeUsingMove', () => {
  it('1. Weather Ball in sun resolves FIRE, so Flaming Soul gives the AI +1 and it moves first', () => {
    const s = makeSession(mon('ABILITY_FLAMING_SOUL', ['MOVE_WEATHER_BALL']))
    s.state.field.weather = WEATHER_SUN_TEMPORARY

    // The player is genuinely faster, so speed alone would order [0, 1].
    expect(s.state.battlers[0]!.mon.rawStats.spe).toBeGreaterThan(s.state.battlers[1]!.mon.rawStats.spe)

    const ai = aiActionOf(s)
    // GetMoveTypeInternal's MOVE_WEATHER_BALL case (battle_main.c:5113-5122):
    // IsWeatherActive(WEATHER_ANY) holds and the sun maps to TYPE_FIRE. Declared
    // type stays Normal, so a view that ignored the resolver would read NORMAL.
    expect(ai.chosenMove?.declaredType).toBe('NORMAL')
    expect(ai.chosenMove?.resolvedType).toBe('FIRE')
    // GALE_WINGS_CLONE(TYPE_FIRE) passes both CHECKs at full HP -> +1.
    expect(getMovePriority(s.state, 1, ai.chosenMove!, 0)).toBe(1)

    expect(orderOf(stepTurn(s, playerAction(s)))).toEqual([1, 0])
  })

  it('2. the same Weather Ball without sun stays NORMAL: no priority, the faster player moves first', () => {
    const s = makeSession(mon('ABILITY_FLAMING_SOUL', ['MOVE_WEATHER_BALL']))

    const ai = aiActionOf(s)
    expect(ai.chosenMove?.resolvedType).toBe('NORMAL')
    expect(getMovePriority(s.state, 1, ai.chosenMove!, 0)).toBe(0)

    expect(orderOf(stepTurn(s, playerAction(s)))).toEqual([0, 1])
  })

  it('3. one HP below maximum in sun: the type still resolves FIRE, but BATTLER_MAX_HP fails', () => {
    const s = makeSession(mon('ABILITY_FLAMING_SOUL', ['MOVE_WEATHER_BALL']))
    s.state.field.weather = WEATHER_SUN_TEMPORARY
    const maxHp = s.state.battlers[1]!.mon.maxHp
    setHp(s, 1, maxHp - 1, maxHp)

    const ai = aiActionOf(s)
    // BATTLER_MAX_HP is hp == maxHp exactly (include/battle.h:749), so the retype
    // still happens and only the priority is switched off.
    expect(ai.chosenMove?.resolvedType).toBe('FIRE')
    expect(getMovePriority(s.state, 1, ai.chosenMove!, 0)).toBe(0)

    expect(orderOf(stepTurn(s, playerAction(s)))).toEqual([0, 1])
  })

  it('4. Pixilate + Cute Antecedence: a Normal move resolves FAIRY and gets +1 on the AI side', () => {
    const s = makeSession(mon('ABILITY_CUTE_ANTECEDENCE', ['MOVE_TACKLE']))
    // Cute Antecedence is the Fairy Gale Wings clone (abilities.cc:7890-7893);
    // Pixilate is the onMoveType half that makes a Normal move Fairy. The
    // textproto party has no innate field, so install both slots on the built
    // battler -- same precedent as cycle145bAbilities.test.ts.
    s.state.battlers[1]!.mon.abilities = {
      ability: 'ABILITY_CUTE_ANTECEDENCE',
      innates: ['ABILITY_PIXILATE', null, null],
    }

    const ai = aiActionOf(s)
    expect(ai.chosenMove?.id).toBe('MOVE_TACKLE')
    expect(ai.chosenMove?.declaredType).toBe('NORMAL')
    expect(ai.chosenMove?.resolvedType).toBe('FAIRY')
    expect(getMovePriority(s.state, 1, ai.chosenMove!, 0)).toBe(1)

    expect(orderOf(stepTurn(s, playerAction(s)))).toEqual([1, 0])

    // Negative: Pixilate alone still retypes the move to FAIRY, but with no Gale
    // Wings clone the priority is 0 and the faster player moves first.
    const control = makeSession(mon('ABILITY_PIXILATE', ['MOVE_TACKLE']))
    control.state.battlers[1]!.mon.abilities = { ability: 'ABILITY_PIXILATE', innates: [null, null, null] }
    const controlAi = aiActionOf(control)
    expect(controlAi.chosenMove?.resolvedType).toBe('FAIRY')
    expect(getMovePriority(control.state, 1, controlAi.chosenMove!, 0)).toBe(0)

    expect(orderOf(stepTurn(control, playerAction(control)))).toEqual([0, 1])
  })
})
