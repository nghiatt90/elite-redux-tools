import type { Playbook, PlaybookAction, PlaybookCondition, PlaybookRule, PlaybookStat } from './playbook'

const STAT_LABELS: Record<PlaybookStat, string> = {
  atk: 'Atk',
  def: 'Def',
  spa: 'SpA',
  spd: 'SpD',
  spe: 'Spe',
}

function titleCaseId(raw: string, prefix: string): string {
  const stripped = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw
  return stripped
    .split('_')
    .filter((part) => part.length > 0)
    .map((part) => part[0]!.toUpperCase() + part.slice(1).toLowerCase())
    .join(' ')
}

function formatSpecies(id: string): string {
  return titleCaseId(id, 'SPECIES_')
}

function formatMove(id: string): string {
  return titleCaseId(id, 'MOVE_')
}

function formatCondition(cond: PlaybookCondition | undefined): string {
  if (!cond) return 'otherwise'
  const parts: string[] = []
  if (cond.foe !== undefined) {
    parts.push(`vs ${cond.foe.map(formatSpecies).join(', ')}`)
  }
  if (cond.ourHpPctBelow !== undefined) {
    parts.push(`your HP < ${cond.ourHpPctBelow}%`)
  }
  if (cond.ourHpPctAtLeast !== undefined) {
    parts.push(`your HP >= ${cond.ourHpPctAtLeast}%`)
  }
  if (cond.foeHpPctBelow !== undefined) {
    parts.push(`foe HP < ${cond.foeHpPctBelow}%`)
  }
  if (cond.ourStageAtLeast !== undefined) {
    const sign = cond.ourStageAtLeast.n >= 0 ? `+${cond.ourStageAtLeast.n}` : String(cond.ourStageAtLeast.n)
    parts.push(`your ${STAT_LABELS[cond.ourStageAtLeast.stat]} stage >= ${sign}`)
  }
  if (cond.turnAtMost !== undefined) {
    parts.push(`turn <= ${cond.turnAtMost}`)
  }
  if (cond.onEntry !== undefined) {
    parts.push(cond.onEntry ? 'on its first turn in' : 'after its first turn')
  }
  if (cond.foeCanKo !== undefined) {
    parts.push(cond.foeCanKo ? 'the foe can KO you this turn' : 'the foe cannot KO you this turn')
  }
  if (cond.ourCanKo !== undefined) {
    parts.push(cond.ourCanKo ? 'you can KO the foe this turn' : 'you cannot KO the foe this turn')
  }
  if (cond.foeFaster !== undefined) {
    parts.push(cond.foeFaster ? 'the foe is faster' : 'you are faster or tied')
  }
  return parts.length > 0 ? parts.join(' and ') : 'otherwise'
}

function formatAction(action: PlaybookAction): string {
  if ('move' in action) return `use ${formatMove(action.move)}`
  return `switch to ${formatSpecies(action.switch)}`
}

function formatRuleLine(index: number, rule: PlaybookRule): string {
  const base = `${index + 1}. ${formatCondition(rule.if)}: ${formatAction(rule.do)}`
  return rule.note ? `${base} (${rule.note})` : base
}

function isOtherwise(rule: PlaybookRule): boolean {
  return rule.if === undefined || formatCondition(rule.if) === 'otherwise'
}

function sameAction(a: PlaybookAction, b: PlaybookAction): boolean {
  if ('move' in a && 'move' in b) return a.move === b.move
  if ('switch' in a && 'switch' in b) return a.switch === b.switch
  return false
}

function pruneRules(rules: PlaybookRule[]): PlaybookRule[] {
  if (rules.length === 0) return []
  const last = rules[rules.length - 1]!
  if (!isOtherwise(last)) return rules.slice()
  let cut = rules.length - 1
  while (cut > 0 && sameAction(rules[cut - 1]!.do, last.do)) cut--
  return [...rules.slice(0, cut), last]
}

export function renderPlaybookMarkdown(playbook: Playbook): string {
  const lines: string[] = [
    '_Species matching uses the battler\'s current species (Mega/form changes use their new id and do not inherit base-species rules)._',
  ]

  for (const fight of playbook.fights) {
    lines.push('')
    lines.push(`## ${fight.trainer}`)

    for (const [species, rules] of Object.entries(fight.rules)) {
      lines.push('')
      lines.push(`### ${formatSpecies(species)}`)
      const pruned = pruneRules(rules)
      for (let i = 0; i < pruned.length; i++) {
        lines.push(formatRuleLine(i, pruned[i]!))
      }
    }

    lines.push('')
    const replaceText = fight.replace.length > 0 ? fight.replace.map(formatSpecies).join(' > ') : 'none'
    lines.push(`Replacement order: ${replaceText}`)
    for (const [foe, order] of Object.entries(fight.replaceVs ?? {})) {
      lines.push(`Replacement vs ${formatSpecies(foe)}: ${order.map(formatSpecies).join(' > ')}`)
    }
    lines.push('If the foe can KO your next pick this turn, skip it unless it is faster and can KO the foe first.')
    lines.push('Skip any rule whose move cannot affect the foe (immune). If no rule applies: use your strongest damaging move against the foe.')
  }

  return lines.join('\n') + '\n'
}
