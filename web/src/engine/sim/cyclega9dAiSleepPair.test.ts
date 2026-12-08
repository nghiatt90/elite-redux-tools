/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga9d: in a double battle the second opposing mon must not choose a sleep
// move in the turn its partner already chose one.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/):
//   battle_util.c:4977-5018  IsSleepClauseDisablingMove: EFFECT_SLEEP / EFFECT_YAWN
//                            is refused when gChosenMoveByBattler[BATTLE_PARTNER
//                            (battlerId)] (:4981) is itself EFFECT_SLEEP /
//                            EFFECT_YAWN (:5003-5008).
//   battle_util.c:4990       the partner move is only read while
//                            IsBattlerAlive(BATTLE_PARTNER(battlerId)) and the
//                            battle is a double battle.
//   battle_util.c:1532-1541  TrySetCantSelectMoveBattleScript's Sleep Clause refusal.
//   battle_util.c:1668-1681  AreAllMovesUnusable: CheckMoveLimitations(...) == 0xF.
//   battle_util.c:1622-1666  CheckMoveLimitations, whose :1659 is the Sleep Clause bit.
//   battle_main.c:3629       action selection loops battler 0..gBattlersCount-1, so
//                            battler 1 chooses before battler 3.
//   battle_main.c:3683-3690  AreAllMovesUnusable before the new choice.
//   battle_main.c:3895-3904  the AI re-scores after a refused pick (:3903
//                            recomputes the limits, :3904 re-runs the scoring).
//
// Draw order is unchanged unless a sleep move is actually refused: the refusal
// re-runs SetRandomTarget then ChooseMoveOrAction_Doubles, so the draws repeat as
// in the game. Every assertion below is a chosen move id, so none depends on the
// values a draw returns -- only case 2 counts them.

import { describe, expect, it } from 'vitest'

import { STATUS1_PARALYSIS } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession } from './driver/session'
import type { BattleSession } from './driver/session'
import { chooseAiAction } from './ai/chooseAiAction'
import { createRandomSource } from './rng'
import type { RandomSource } from './state'
import type { ChosenAction } from './turnOrder'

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

/** A forced-double trainer: battlers 1 and 3. `noSwitching` is irrelevant to
 * ShouldSwitch (aiShouldSwitch.ts's own DISABLE_SWITCHING note: the C reads
 * gBattleTypeFlags there, not aiFlags); the two-mon party leaves no reserve to
 * switch into either way. */
const opponent = (mons: TrainerMonData[]): TrainerData => ({
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: parties(mons),
  forcedDouble: true,
})

/** Two Ghost-type player mons, so battler 3's Normal-type Tackle is ineffective
 * (AI_CheckBadMove's `AI_EFFECTIVENESS_x0` branch, aiCheckBadMove.ts:1177) and
 * Spore outscores it. Neither player mon can damage the AI, so the "player can
 * faint the AI next turn" status penalty (battle_ai_main.c:2581-2583) never
 * fires. */
const DOUBLE_PLAYER: PlayerMonSpec[] = [
  { species: 'SPECIES_GENGAR', level: 50, moves: ['MOVE_CELEBRATE'] },
  { species: 'SPECIES_GENGAR', level: 50, moves: ['MOVE_CELEBRATE'] },
]

/** Blank every ability slot so a species' natural innates cannot decide a case
 * (buildOpponentParty fills them from the species). */
function normalise(s: BattleSession): void {
  for (const battler of s.state.battlers) {
    if (!battler) continue
    battler.mon.status1 = 0
    battler.statuses3 = 0
    battler.statuses4 = 0
    battler.mon.abilities = { ability: 'ABILITY_GUTS', innates: [null, null, null] }
  }
}

interface CountingRng extends RandomSource {
  draws: number
}

/** mulberry32 with a draw counter, so "the same number of random draws" is
 * observable. state.rng is the only random source the AI reads
 * (driver/session.ts buildDeps: "Nothing here captures state.rng itself"). */
function countingRng(seed: number): CountingRng {
  const base = createRandomSource(seed)
  const source: CountingRng = {
    draws: 0,
    random16(): number {
      source.draws++
      return base.random16()
    },
  }
  return source
}

const draws = (s: BattleSession): number => (s.state.rng as CountingRng).draws

/** Forced-double session: battlers 0 / 2 are the player's two Gengars, 1 / 3 the
 * foes. Battler 1 only Celebrates; battler 3 knows `thirdMoves`. */
function doubleSession(thirdMoves: string[], seed = 1): BattleSession {
  const s = createSession({
    data,
    playerParty: buildPlayerParty(DOUBLE_PLAYER, 50, data),
    opponentTrainer: opponent([mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE']), mon('SPECIES_SNORLAX', thirdMoves)]),
    rng: countingRng(seed),
  })
  normalise(s)
  // The ally is already statused, so a Spore aimed at its own partner scores no
  // better than the base 100 (CanSleep is false, aiCheckBadMove.ts's canSleep:
  // STATUS1_ANY). Without this the ally target would tie with the opposite side
  // and Spore could win it (battle_ai_main.c:407-411's dead-zone is `best < 100`,
  // strict, so exactly 100 survives), making the move a sleep move for a reason
  // unrelated to this cycle -- and the ally is never the target the game means.
  s.state.battlers[1]!.mon.status1 = STATUS1_PARALYSIS
  return s
}

const partnerSpore = (s: BattleSession): ChosenAction => buildMoveAction(s.state, s.data, 1, 'MOVE_SPORE', s.turnDeps.damage)
const partnerTackle = (s: BattleSession): ChosenAction => buildMoveAction(s.state, s.data, 1, 'MOVE_TACKLE', s.turnDeps.damage)
const partnerSwitch: ChosenAction = { action: 'SWITCH', moveToBeUsed: null, chosenMove: null, target: null }

const moveIdOf = (action: ChosenAction): string | null => (action.action === 'USE_MOVE' ? action.chosenMove?.id ?? null : null)

const choose = (s: BattleSession, partnerAction: ChosenAction | null = null): { action: ChosenAction; unmodelled: string[] } =>
  chooseAiAction(s.state, 3, s.chooseAiDeps, partnerAction)

describe('cycle ga9d - the second opposing mon never doubles up on sleep', () => {
  it('case 1: battler 3 knows Spore and Tackle -- Spore without the partner action, never with it', () => {
    let sporeWithoutPartner = 0
    for (let seed = 1; seed <= 20; seed++) {
      // With battler 1's Spore: IsSleepClauseDisablingMove refuses battler 3's
      // Spore, the game re-scores (battle_main.c:3903-3904) and Tackle wins.
      const withPartner = doubleSession(['MOVE_SPORE', 'MOVE_TACKLE'], seed)
      const refused = choose(withPartner, partnerSpore(withPartner))
      expect(moveIdOf(refused.action), `seed ${seed}`).not.toBe('MOVE_SPORE')
      // Tackle is the only other slot and it survives the limitation mask, so
      // the re-score must land on it (not on Struggle, which needs mask 0xF) and
      // on an opposing battler -- never on the partner (battlers 0 / 2 are the
      // player's).
      expect(moveIdOf(refused.action), `seed ${seed}`).toBe('MOVE_TACKLE')
      expect([0, 2], `seed ${seed}`).toContain(refused.action.target)

      // Without it, at least one seed must actually pick Spore, or the negative
      // above would hold for a reason unrelated to the clause.
      const withoutPartner = doubleSession(['MOVE_SPORE', 'MOVE_TACKLE'], seed)
      if (moveIdOf(choose(withoutPartner).action) === 'MOVE_SPORE') sporeWithoutPartner++
    }
    expect(sporeWithoutPartner).toBeGreaterThan(0)
  })

  it('case 2: a Tackle or switch partner action changes nothing, draws included', () => {
    for (let seed = 1; seed <= 5; seed++) {
      for (const kind of ['tackle', 'switch'] as const) {
        const withPartner = doubleSession(['MOVE_SPORE', 'MOVE_TACKLE'], seed)
        const partner = kind === 'tackle' ? partnerTackle(withPartner) : partnerSwitch
        const justChosen = choose(withPartner, partner)

        const withoutPartner = doubleSession(['MOVE_SPORE', 'MOVE_TACKLE'], seed)
        const baseline = choose(withoutPartner)

        // Same action (move, target, mega flag and the whole move view).
        expect(justChosen.action).toEqual(baseline.action)
        // Same number of random draws: the clause never fires, so neither the
        // SetRandomTarget/ChooseMoveOrAction_Doubles re-run nor any extra
        // scoring pass happens.
        expect(draws(withPartner)).toBe(draws(withoutPartner))
        // And the baseline really is the sleep move, so the two cases differ
        // from case 1 for the clause's own reason only.
        expect(moveIdOf(baseline.action)).toBe('MOVE_SPORE')
      }
    }
  })

  it('case 3: battler 3 knows only Spore -- the refusal is Struggle', () => {
    const s = doubleSession(['MOVE_SPORE'])
    const refused = choose(s, partnerSpore(s))
    // CheckMoveLimitations gives 0xF (Spore refused at :1659, the three empty
    // slots at :1634), which is AreAllMovesUnusable (:1668-1681) -> Struggle
    // (battle_main.c:3683-3690 runs before the new choice is accepted).
    expect(moveIdOf(refused.action)).toBe('MOVE_STRUGGLE')

    // Negative: without the partner's sleep move the same mon Spores.
    const control = doubleSession(['MOVE_SPORE'])
    expect(moveIdOf(choose(control).action)).toBe('MOVE_SPORE')
  })

  it('case 4: a fainted battler 1 does not refuse Spore', () => {
    const s = doubleSession(['MOVE_SPORE'])
    s.state.battlers[1]!.mon.hp = 0
    // IsBattlerAlive(BATTLE_PARTNER(battlerId)) is false, so partnerchosenmove is
    // MOVE_NONE (battle_util.c:4990) and the clause never fires.
    expect(moveIdOf(choose(s, partnerSpore(s)).action)).toBe('MOVE_SPORE')
  })
})
