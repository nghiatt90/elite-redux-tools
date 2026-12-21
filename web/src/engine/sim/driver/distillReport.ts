// Report formatting and sample-agreement metric for the playbook distiller.

import type { DistillFightResult, DistillFixtureResult, DistillSample } from './distillPlaybook'
import type { PlaybookCondition, PlaybookFight } from './playbook'
import { actionsEqual } from './distillSplit'

const SAMPLE_CHECKABLE_CONDITIONS = new Set<string>([
  'foe',
  'ourHpPctBelow',
  'foeHpPctBelow',
  'ourHpPctAtLeast',
  'onEntry',
  'foeCanKo',
  'ourCanKo',
  'foeFaster',
  'ourStageAtLeast',
])

function conditionMatchesSample(cond: PlaybookCondition, sample: DistillSample): boolean {
  for (const key of Object.keys(cond)) {
    if (!SAMPLE_CHECKABLE_CONDITIONS.has(key)) return false
  }
  if (cond.foe !== undefined && !cond.foe.includes(sample.foeSpecies)) return false
  if (cond.ourHpPctBelow !== undefined && !(sample.ourHpPct < cond.ourHpPctBelow)) return false
  if (cond.foeHpPctBelow !== undefined && !(sample.foeHpPct < cond.foeHpPctBelow)) return false
  if (cond.ourHpPctAtLeast !== undefined && !(sample.ourHpPct >= cond.ourHpPctAtLeast)) return false
  if (cond.onEntry !== undefined && cond.onEntry !== sample.onEntry) return false
  if (cond.foeCanKo !== undefined && cond.foeCanKo !== sample.foeCanKo) return false
  if (cond.ourCanKo !== undefined && cond.ourCanKo !== sample.ourCanKo) return false
  if (cond.foeFaster !== undefined && cond.foeFaster !== sample.foeFaster) return false
  if (cond.ourStageAtLeast !== undefined) {
    const { stat, n } = cond.ourStageAtLeast
    if (stat === 'atk') {
      if (!(sample.ourAtkStage >= n)) return false
    } else if (stat === 'spa') {
      if (!(sample.ourSpaStage >= n)) return false
    } else {
      return false
    }
  }
  return true
}

/** How many of the samples the playbook reproduces when walked from the same
 * sample features; a sample with no matching rule counts as disagreeing. */
export function sampleAgreement(
  fight: PlaybookFight,
  samples: readonly DistillSample[],
): { agree: number; total: number } {
  let agree = 0
  for (const sample of samples) {
    const rules = fight.rules[sample.ourSpecies] ?? []
    const matched = rules.find((rule) => !rule.if || conditionMatchesSample(rule.if, sample))
    if (matched && actionsEqual(matched.do, sample.action)) agree++
  }
  return { agree, total: samples.length }
}

export function formatFightResultLine(result: DistillFightResult): string {
  const dagger = result.daggerSamples !== undefined ? ` dagger ${result.daggerSamples}` : ''
  return `f${result.fight} ${result.trainer} role ${result.roleWins}/${result.roleGames} playbook ${result.playbookWins}/${result.playbookGames} rules ${result.ruleCount}${dagger} agree ${result.agree}/${result.agreeTotal}`
}

export function formatTotalLine(results: readonly DistillFightResult[]): string {
  let roleWins = 0
  let roleGames = 0
  let playbookWins = 0
  let playbookGames = 0
  let rules = 0
  let agree = 0
  let agreeTotal = 0
  for (const result of results) {
    roleWins += result.roleWins
    roleGames += result.roleGames
    playbookWins += result.playbookWins
    playbookGames += result.playbookGames
    rules += result.ruleCount
    agree += result.agree
    agreeTotal += result.agreeTotal
  }
  return `total role ${roleWins}/${roleGames} playbook ${playbookWins}/${playbookGames} rules ${rules} agree ${agree}/${agreeTotal}`
}

export function formatDistillLines(result: DistillFixtureResult): string[] {
  return [...result.fights.map(formatFightResultLine), formatTotalLine(result.fights)]
}
