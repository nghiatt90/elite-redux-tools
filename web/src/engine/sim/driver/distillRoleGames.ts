// Plays role-policy games for a fight on explicit seeds, capturing each
// decision and faint replacement into DistillGame records.

import { DEFAULT_STAT_STAGE, STAT_ATK, STAT_SPATK } from '../constants'
import { playRoleFixtureGame } from './evalFixture'
import type { PlayerChoice } from './expectimax'
import type { ComparisonGameRecord, PolicyFightSetup } from './policyComparison'
import { foeCanKoNow, type PlaybookAction } from './playbook'
import { foeFasterNow, ourCanKoNow } from './playbookKo'
import { moveIdOf } from './rolePolicy'
import type { BattleSession } from './session'
import type { DistillGame, DistillSample } from './distillPlaybook'

export interface RoleGamesResult {
  games: DistillGame[]
  wins: number
  played: number
}

export interface RoleGamesOptions {
  maxTurns?: number
}

export function actionOfChoice(
  session: BattleSession,
  choice: PlayerChoice | null,
): PlaybookAction | null {
  if (!choice) return null
  if (choice.action.action === 'USE_MOVE') {
    const moveId = moveIdOf(choice)
    return moveId ? { move: moveId } : null
  }
  if (choice.action.action === 'SWITCH') {
    const slot = choice.switchTo
    if (slot === undefined) return null
    const species = session.state.sides[0].party[slot]?.speciesId
    return species ? { switch: species } : null
  }
  return null
}

/** Plays one role-policy game per seed, keeping the decision samples and faint
 * replacements of every game that completed. A game that throws is skipped. */
export function playRoleGames(
  setup: PolicyFightSetup,
  seeds: readonly number[],
  maxTurnsOption: RoleGamesOptions = {},
): RoleGamesResult {
  const games: DistillGame[] = []
  let wins = 0
  let played = 0
  for (const seed of seeds) {
    const samples: DistillSample[] = []
    const replacements: { species: string; foe: string | null }[] = []
    let lastSpecies: string | null = null
    let lastTurn = -Infinity
    let record: ComparisonGameRecord
    try {
      record = playRoleFixtureGame(setup, seed, {
        ...maxTurnsOption,
        onDecision: (session, turn, choice) => {
          const our = session.state.battlers[0]
          const foe = session.state.battlers[1]
          if (!our || !foe || our.mon.hp <= 0) return
          const ourSpecies = our.mon.speciesId
          const foeSpecies = foe.mon.speciesId
          if (!ourSpecies || !foeSpecies) return
          const action = actionOfChoice(session, choice)
          if (!action) return
          const ourHpPct =
            our.mon.maxHp > 0 ? Math.floor((our.mon.hp * 100) / our.mon.maxHp) : 0
          const foeHpPct =
            foe.mon.maxHp > 0 ? Math.floor((foe.mon.hp * 100) / foe.mon.maxHp) : 0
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
        },
        onReplacement: (state, battlerId, slot) => {
          if ((battlerId & 1) !== 0) return
          const battler = state.battlers[battlerId]
          if ((battler?.mon.hp ?? 0) > 0) return
          const species = state.sides[battlerId & 1].party[slot]?.speciesId
          if (!species) return
          const foeBattler = state.battlers[1]
          const foe = foeBattler && foeBattler.mon.hp > 0 ? foeBattler.mon.speciesId : null
          replacements.push({ species, foe })
        },
      })
    } catch {
      continue
    }
    played++
    if (record.won) wins++
    games.push({ won: record.won, samples, replacements })
  }
  return { games, wins, played }
}
