/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga9e: in a battle with an AI-controlled in-game partner
// (BATTLE_TYPE_INGAME_PARTNER), the partner (battler 2) must not choose a sleep
// move in the turn the player's battler 0 already chose one.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/):
//   battle_util.c:4977-5018  IsSleepClauseDisablingMove: EFFECT_SLEEP /
//                            EFFECT_YAWN is refused when
//                            `gChosenMoveByBattler[BATTLE_PARTNER(battlerId)]`
//                            (:4981) is itself EFFECT_SLEEP / EFFECT_YAWN
//                            (:5003-5015).
//   battle_util.c:4990       the partner move is only read while the partner is
//                            alive and the battle is a double.
//   battle_util.c:1532-1541  TrySetCantSelectMoveBattleScript's Sleep Clause
//                            refusal.
//   battle_util.c:1668-1681  AreAllMovesUnusable: CheckMoveLimitations == 0xF.
//   battle_main.c:3629       action selection loops battler 0..gBattlersCount-1,
//                            so battler 0 chooses before battler 2.
//   battle_main.c:3683-3690  AreAllMovesUnusable before the new choice.
//   battle_main.c:3895-3915  the refusal, the AI re-score (:3903-3904) and the
//                            gChosenMoveByBattler write (:3914-3915).
//
// Draw order: the clause only fires when both moves are sleep moves, so cases 2
// and 4 assert the number of random draws as well as the chosen action.

import { describe, expect, it } from 'vitest'

import { chooseAiAction } from './ai/chooseAiAction'
import { STATUS1_SLEEP, hasFlag } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { runBattle } from './driver/runBattle'
import { buildMoveAction, createSession, stepTurn } from './driver/session'
import type { BattleSession } from './driver/session'
import { createRandomSource } from './rng'
import type { RandomSource, SimPartyMon } from './state'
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

/** A forced-double trainer in single-trainer shape; used for each opponent row and
 * for the partner. `noSwitching` matches the ga9c/ga9d scaffolding. */
const opponent = (mons: TrainerMonData[]): TrainerData => ({
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: parties(mons),
  forcedDouble: true,
})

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
 * observable (state.rng is the only random source the AI reads). */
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

/** The two foes (battlers 1 and 3) are Ghost types that only Celebrate: the
 * partner's Normal-type Tackle is ineffective (AI_CheckBadMove's
 * `AI_EFFECTIVENESS_x0`, aiCheckBadMove.ts), so Spore is its preferred move.
 * battler 0 is the player's Snorlax (Spore / Celebrate), battler 2 the
 * AI-controlled in-game partner (Spore / Tackle or the caller's moves). */
function partnerSession(playerMoves: string[], partnerMoves: string[], seed = 1): BattleSession {
  const foe = opponent([mon('SPECIES_GENGAR', ['MOVE_CELEBRATE'])])
  const secondFoe = opponent([mon('SPECIES_GENGAR', ['MOVE_CELEBRATE'])])
  const partner = opponent([mon('SPECIES_MACHAMP', partnerMoves)])
  const s = createSession({
    data,
    playerParty: buildPlayerParty([{ species: 'SPECIES_SNORLAX', level: 50, moves: playerMoves }], 50, data),
    opponentTrainer: foe,
    rng: countingRng(seed),
    format: { opponents: [foe, secondFoe], partner },
  })
  normalise(s)
  return s
}

/** runBattle has no `format`-free partner path: it needs the same two-opponent +
 * partner format and a pre-built player party. */
const PLAYER_PARTY: SimPartyMon[] = buildPlayerParty(
  [{ species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_SPORE', 'MOVE_CELEBRATE'] }],
  50,
  data,
)

const partnerFormat = (partnerMoves: string[]): { foe: TrainerData; secondFoe: TrainerData; partner: TrainerData } => {
  const foe = opponent([mon('SPECIES_GENGAR', ['MOVE_CELEBRATE'])])
  const secondFoe = opponent([mon('SPECIES_GENGAR', ['MOVE_CELEBRATE'])])
  const partner = opponent([mon('SPECIES_MACHAMP', partnerMoves)])
  return { foe, secondFoe, partner }
}

const playerSpore = (s: BattleSession): ChosenAction => buildMoveAction(s.state, s.data, 0, 'MOVE_SPORE', s.turnDeps.damage)
const playerCelebrate = (s: BattleSession): ChosenAction =>
  buildMoveAction(s.state, s.data, 0, 'MOVE_CELEBRATE', s.turnDeps.damage)
const playerSwitch: ChosenAction = { action: 'SWITCH', moveToBeUsed: null, chosenMove: null, target: null }

const moveIdOf = (action: ChosenAction | null): string | null =>
  action && action.action === 'USE_MOVE' ? action.chosenMove?.id ?? null : null

describe('cycle ga9e - the in-game partner never doubles up on sleep', () => {
  it('case 1 (control): the partner Spores when the player does not', () => {
    let partnerSpored = 0
    for (let seed = 1; seed <= 20; seed++) {
      const s = partnerSession(['MOVE_SPORE', 'MOVE_CELEBRATE'], ['MOVE_SPORE', 'MOVE_TACKLE'], seed)
      const result = stepTurn(s, playerCelebrate(s))
      if (moveIdOf(result.chosenActions[2]) === 'MOVE_SPORE') partnerSpored++
    }
    // Without this the cases below could pass for a reason unrelated to the
    // clause (the partner simply never wants Spore in this scenario).
    expect(partnerSpored).toBeGreaterThan(0)
  })

  it('case 2: the partner never Spores after the player chose Spore; it Tackles a foe', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const s = partnerSession(['MOVE_SPORE', 'MOVE_CELEBRATE'], ['MOVE_SPORE', 'MOVE_TACKLE'], seed)
      const result = stepTurn(s, playerSpore(s))
      // IsSleepClauseDisablingMove refuses Spore (partner's choice is read at
      // battle_util.c:4981) and the AI re-scores (battle_main.c:3903-3904).
      expect(moveIdOf(result.chosenActions[2]), `seed ${seed}`).not.toBe('MOVE_SPORE')
      // Tackle is the only other slot and survives the limitation mask, so the
      // re-score lands on it -- aimed at an opposing battler (1 or 3), never at
      // the player's own side (battlers 0 / 2).
      expect(moveIdOf(result.chosenActions[2]), `seed ${seed}`).toBe('MOVE_TACKLE')
      expect([1, 3], `seed ${seed}`).toContain(result.chosenActions[2]?.target)
    }
  })

  it('case 3: a partner with only Spore struggles when the player chose Spore', () => {
    const s = partnerSession(['MOVE_SPORE', 'MOVE_CELEBRATE'], ['MOVE_SPORE'])
    const result = stepTurn(s, playerSpore(s))
    // CheckMoveLimitations gives 0xF (Spore refused at battle_util.c:1659, the
    // three empty slots at :1634), so AreAllMovesUnusable (:1668-1681, called at
    // battle_main.c:3683) turns the choice into Struggle.
    expect(moveIdOf(result.chosenActions[2])).toBe('MOVE_STRUGGLE')

    // Negative: the same partner Spores when the player's action is not a sleep
    // move, so the Struggle above is the clause's doing.
    const control = partnerSession(['MOVE_SPORE', 'MOVE_CELEBRATE'], ['MOVE_SPORE'])
    expect(moveIdOf(stepTurn(control, playerCelebrate(control)).chosenActions[2])).toBe('MOVE_SPORE')
  })

  it('case 4 (negative): a non-sleep player action changes nothing, draws included', () => {
    for (let seed = 1; seed <= 20; seed++) {
      for (const kind of ['celebrate', 'switch'] as const) {
        const withPartner = partnerSession(['MOVE_SPORE', 'MOVE_CELEBRATE'], ['MOVE_SPORE', 'MOVE_TACKLE'], seed)
        const playerAction = kind === 'celebrate' ? playerCelebrate(withPartner) : playerSwitch
        const justChosen = chooseAiAction(withPartner.state, 2, withPartner.chooseAiDeps, playerAction)

        const withoutPartner = partnerSession(['MOVE_SPORE', 'MOVE_CELEBRATE'], ['MOVE_SPORE', 'MOVE_TACKLE'], seed)
        const baseline = chooseAiAction(withoutPartner.state, 2, withoutPartner.chooseAiDeps)

        // Same action (move, target and the whole move view).
        expect(justChosen.action).toEqual(baseline.action)
        // Same number of random draws: the clause never fires, so neither the
        // SetRandomTarget/ChooseMoveOrAction_Doubles re-run nor any extra
        // scoring pass happens.
        expect(draws(withPartner)).toBe(draws(withoutPartner))
      }
    }
  })

  it('case 5 (runBattle): battler 2 does not Spore in turn 1 when the player does', () => {
    // `runBattle`'s TurnActionSummary copies `a.chosenMoveId`, but the normal
    // USE_MOVE return of `executeTurn` does not carry a chosenMoveId (only the
    // canceller / called-move branches set it -- see cycle5bDoubleSession.test.ts's
    // note on the same gap), so the turn-1 log has no move id to assert on. The
    // fallback the task names is used instead: inspect the field after turn 1.
    // `runBattle` returns no BattleState, so the only hook that sees it is the
    // playerPolicy's call for the next turn; a 2-turn run is needed for that.
    interface Turn1State {
      partnerLastMove: string | null
      playerLastMove: string | null
      foesAsleep: number
    }
    const runTurn1 = (seed: number, playerMove: 'MOVE_SPORE' | 'MOVE_CELEBRATE'): Turn1State => {
      const { foe, secondFoe, partner } = partnerFormat(['MOVE_SPORE', 'MOVE_TACKLE'])
      let seen: Turn1State | null = null
      // maxTurns 1 first, exactly as the task specifies: just prove the battle
      // runs a turn without error.
      const single = runBattle({
        data,
        playerParty: PLAYER_PARTY,
        opponentTrainer: foe,
        format: { opponents: [foe, secondFoe], partner },
        rng: countingRng(seed),
        maxTurns: 1,
        playerPolicy: (state, _unmodelled, battlerId) =>
          battlerId === 0 ? buildMoveAction(state, data, 0, playerMove) : null,
      })
      expect(single.outcome, `seed ${seed}: ${single.error ?? ''}`).not.toBe('ERROR')
      expect(single.turns).toBe(1)

      // Same seed, one extra turn: the second playerPolicy call sees the state
      // left by turn 1 (lastMove is MOVEEND case 17's recordLastUsedMove write,
      // battle_script_commands.c:4723-4772).
      let calls = 0
      runBattle({
        data,
        playerParty: PLAYER_PARTY,
        opponentTrainer: foe,
        format: { opponents: [foe, secondFoe], partner },
        rng: countingRng(seed),
        maxTurns: 2,
        playerPolicy: (state: BattleSession['state'], _unmodelled: string[], battlerId: number): ChosenAction | null => {
          if (battlerId === 0) {
            calls++
            if (calls === 2) {
              seen = {
                partnerLastMove: state.battlers[2]?.lastMove ?? null,
                playerLastMove: state.battlers[0]?.lastMove ?? null,
                foesAsleep: [1, 3].filter((id) => hasFlag(state.battlers[id]?.mon.status1 ?? 0, STATUS1_SLEEP)).length,
              }
            }
            return buildMoveAction(state, data, 0, playerMove)
          }
          return null
        },
      })
      expect(seen, `seed ${seed}: turn 2 was never reached`).not.toBeNull()
      return seen!
    }

    let controlSpored = 0
    for (let seed = 1; seed <= 20; seed++) {
      const spore = runTurn1(seed, 'MOVE_SPORE')
      // The player's Spore really landed, so the scenario is the one the clause
      // is about.
      expect(spore.playerLastMove, `seed ${seed}`).toBe('MOVE_SPORE')
      // The partner must not have Spored in that same turn ...
      expect(spore.partnerLastMove, `seed ${seed}`).not.toBe('MOVE_SPORE')
      // ... and at most one foe can be asleep after turn 1 (the player's own
      // Spore). Two sleeping foes would mean both battlers landed Spore.
      expect(spore.foesAsleep, `seed ${seed}`).toBeLessThanOrEqual(1)

      // Control: with a non-sleep player action the same seed does let the
      // partner Spore, so the assertions above are the clause's doing.
      const celebrate = runTurn1(seed, 'MOVE_CELEBRATE')
      expect(celebrate.playerLastMove, `seed ${seed}`).toBe('MOVE_CELEBRATE')
      if (celebrate.partnerLastMove === 'MOVE_SPORE') controlSpored++
    }
    expect(controlSpored).toBeGreaterThan(0)
  })
})
