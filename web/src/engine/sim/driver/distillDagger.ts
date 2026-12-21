// DAgger labelling for the playbook distiller: plays a game with the current
// tree and labels every tree-visited state with the role policy, evaluated on
// a clone of the session so the tree game itself is untouched.

import { DEFAULT_STAT_STAGE, STAT_ATK, STAT_SPATK } from '../constants'
import type { BattleState } from '../state'
import { actionOfChoice } from './distillRoleGames'
import type { DistillGame, DistillSample } from './distillPlaybook'
import { createPlaybookPolicy, foeCanKoNow, type Playbook, type PlaybookFight } from './playbook'
import { foeFasterNow, ourCanKoNow } from './playbookKo'
import {
  playSetupBattle,
  type PolicyFightSetup,
  type PolicyFn,
} from './policyComparison'
import { cloneSession } from './session'
import { DEFAULT_TEAM_GENES, createTeamLayer } from './teamLayer'

/** Plays one game with the current tree and labels every tree decision with
 * the role policy, evaluated on a clone of that decision's session so the tree
 * game itself is untouched. The game is marked won because its labels come
 * from the expert, not from the tree's play. */
export function playDaggerGame(
  setup: PolicyFightSetup,
  seed: number,
  fightPlaybook: PlaybookFight,
  maxTurnsOption: { maxTurns?: number } = {},
): { game: DistillGame; outcome: string; turns: number } {
  const singleFightPlaybook: Playbook = { version: 1, fights: [fightPlaybook] }
  const { policy: treePolicy, replacement: treeReplacement } = createPlaybookPolicy(
    singleFightPlaybook,
    fightPlaybook.trainer,
  )
  const role = createTeamLayer({
    roles: setup.roles,
    roleParams: setup.roleParams,
    genes: DEFAULT_TEAM_GENES,
  })
  const samples: DistillSample[] = []
  const replacements: { species: string; foe: string | null }[] = []
  let lastSpecies: string | null = null
  let lastTurn = -Infinity
  const policy: PolicyFn = (session, turn, trace) => {
    const our = session.state.battlers[0]
    const foe = session.state.battlers[1]
    const ourSpecies = our?.mon.speciesId ?? null
    const foeSpecies = foe?.mon.speciesId ?? null
    if (our && foe && our.mon.hp > 0 && ourSpecies && foeSpecies) {
      const choice = role.policy(cloneSession(session, seed), turn, [])
      const action = actionOfChoice(session, choice)
      if (action) {
        const ourHpPct = our.mon.maxHp > 0 ? Math.floor((our.mon.hp * 100) / our.mon.maxHp) : 0
        const foeHpPct = foe.mon.maxHp > 0 ? Math.floor((foe.mon.hp * 100) / foe.mon.maxHp) : 0
        const onEntry = lastSpecies === null || turn <= lastTurn || ourSpecies !== lastSpecies
        samples.push({
          ourSpecies,
          foeSpecies,
          ourHpPct,
          foeHpPct,
          action,
          onEntry,
          foeCanKo: foeCanKoNow(session),
          ourCanKo: ourCanKoNow(session),
          foeFaster: foeFasterNow(session),
          ourAtkStage:
            (our.mon.statStages[STAT_ATK] ?? DEFAULT_STAT_STAGE) - DEFAULT_STAT_STAGE,
          ourSpaStage:
            (our.mon.statStages[STAT_SPATK] ?? DEFAULT_STAT_STAGE) - DEFAULT_STAT_STAGE,
        })
        lastSpecies = ourSpecies
        lastTurn = turn
      }
    }
    return treePolicy(session, turn, trace)
  }
  const playerReplacement = (state: BattleState, battlerId: number): number => {
    if ((battlerId & 1) === 0 && (state.battlers[battlerId]?.mon.hp ?? 0) <= 0) {
      const slot = role.replacement(state, battlerId)
      const species = state.sides[0].party[slot]?.speciesId
      if (species) {
        const foeBattler = state.battlers[1]
        const foe = foeBattler && foeBattler.mon.hp > 0 ? foeBattler.mon.speciesId : null
        replacements.push({ species, foe })
      }
    }
    return treeReplacement(state, battlerId)
  }
  const result = playSetupBattle(setup, seed, { policy, playerReplacement, ...maxTurnsOption })
  return { game: { won: true, samples, replacements }, outcome: result.outcome, turns: result.turns }
}

/** Plays one labelled tree game per seed; a game that throws is skipped. */
export function playDaggerGames(
  setup: PolicyFightSetup,
  seeds: readonly number[],
  fightPlaybook: PlaybookFight,
  maxTurnsOption: { maxTurns?: number },
): { games: DistillGame[]; samples: number } {
  const games: DistillGame[] = []
  let samples = 0
  for (const seed of seeds) {
    try {
      const result = playDaggerGame(setup, seed, fightPlaybook, maxTurnsOption)
      games.push(result.game)
      samples += result.game.samples.length
    } catch {
      continue
    }
  }
  return { games, samples }
}
