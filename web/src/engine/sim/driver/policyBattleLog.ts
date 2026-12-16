import {
  DEFAULT_STAT_STAGE,
  STAT_ATK,
  STAT_DEF,
  STAT_SPATK,
  STAT_SPDEF,
  STAT_SPEED,
  STATUS1_BLEED,
  STATUS1_BURN,
  STATUS1_FREEZE,
  STATUS1_FROSTBITE,
  STATUS1_PARALYSIS,
  STATUS1_POISON,
  STATUS1_SLEEP,
  STATUS1_TOXIC_POISON,
} from '../constants'
import type { TurnOutcome } from '../turn'
import type { ChosenAction } from '../turnOrder'
import type { PlayerChoice } from './expectimax'
import type { PolicyBattleResult } from './policyBattle'
import type { ActiveView, ObservedTurn } from './policyComparison'

const STATUS_NAMES: [number, string][] = [
  [STATUS1_SLEEP, 'SLP'],
  [STATUS1_POISON, 'PSN'],
  [STATUS1_BURN, 'BRN'],
  [STATUS1_FREEZE, 'FRZ'],
  [STATUS1_PARALYSIS, 'PAR'],
  [STATUS1_TOXIC_POISON, 'TOX'],
  [STATUS1_FROSTBITE, 'FRB'],
  [STATUS1_BLEED, 'BLD'],
]

function statusText(status1: number): string {
  const names = STATUS_NAMES.filter(([bit]) => (status1 & bit) !== 0).map(([, name]) => name)
  return names.length > 0 ? names.join('+') : 'none'
}

const STAGE_NAMES: [number, string][] = [
  [STAT_ATK, 'atk'],
  [STAT_DEF, 'def'],
  [STAT_SPEED, 'spe'],
  [STAT_SPATK, 'spa'],
  [STAT_SPDEF, 'spd'],
]

function statStageText(stages: number[]): string {
  const parts: string[] = []
  for (const [stat, name] of STAGE_NAMES) {
    const delta = (stages[stat] ?? DEFAULT_STAT_STAGE) - DEFAULT_STAT_STAGE
    if (delta !== 0) parts.push(`${name}${delta > 0 ? '+' : ''}${delta}`)
  }
  return parts.join(',')
}

function activeText(view: ActiveView): string {
  if (view.speciesId === null) return 'none'
  const stages = statStageText(view.statStages)
  return `${view.speciesId} HP ${view.hp}/${view.maxHp} status ${statusText(view.status1)}${stages ? ` stages ${stages}` : ''}`
}

function choiceText(choice: PlayerChoice | null, partySpecies: (string | null)[]): string {
  if (!choice) return 'NONE'
  if (choice.action.action === 'SWITCH') {
    const target =
      choice.switchTo !== undefined
        ? (partySpecies[choice.switchTo] ?? `slot ${choice.switchTo}`)
        : '(no slot)'
    return `SWITCH -> ${target}`
  }
  const moveId = choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? '(none)'
  if (choice.switchTo !== undefined) {
    return `${moveId} (switchTo ${choice.switchTo}: ${partySpecies[choice.switchTo] ?? '?'})`
  }
  return moveId
}

function actionText(action: ChosenAction | null): string {
  if (!action) return 'NONE'
  if (action.action === 'SWITCH') return 'SWITCH'
  const moveId = action.chosenMove?.id ?? action.moveToBeUsed?.id ?? '(none)'
  return `${action.action} ${moveId}`
}

function actionOutcomeText(action: TurnOutcome['actions'][number]): string {
  const statusApplied = action.statusApplied
    ? `${action.statusApplied.status}->${action.statusApplied.battlerId}`
    : 'none'
  return [
    `battler=${action.battlerId}`,
    `action=${action.action}`,
    `missed=${action.missed}`,
    `cancelledBy=${action.cancelledBy ?? 'none'}`,
    `targetDamage=${action.targetDamage ?? '-'}`,
    `attackerDamage=${action.attackerDamage ?? '-'}`,
    `fainted=[${action.fainted.join(',')}]`,
    `statusApplied=${statusApplied}`,
  ].join(' ')
}

export function formatBattleLog(
  turns: ObservedTurn[],
  result: Pick<PolicyBattleResult, 'outcome' | 'turns' | 'capped'>,
): string {
  const lines: string[] = []
  for (const turn of turns) {
    lines.push(`Turn ${turn.turn}`)
    lines.push(`  player: ${activeText(turn.player)}`)
    lines.push(`  opponent: ${activeText(turn.opponent)}`)
    lines.push(`  our choice: ${choiceText(turn.choice, turn.playerPartySpecies)}`)
    for (const entry of turn.trace) lines.push(`  trace: ${entry.choice}`)
    lines.push(`  AI action: ${actionText(turn.chosenActions[1] ?? null)}`)
    for (const action of turn.outcome.actions) lines.push(`  action: ${actionOutcomeText(action)}`)
  }
  lines.push(`Outcome: ${result.outcome} in ${result.turns} turns${result.capped ? ' (capped)' : ''}`)
  return lines.join('\n')
}

export function battleLogFileName(key: string): string {
  return `role-${key}.log`
}
