import type { Playbook } from './playbook'

const VALID_STATS = new Set<string>(['atk', 'def', 'spa', 'spd', 'spe'])
const VALID_CONDITION_KEYS = new Set<string>([
  'foe',
  'ourHpPctBelow',
  'ourHpPctAtLeast',
  'foeHpPctBelow',
  'ourStageAtLeast',
  'turnAtMost',
  'onEntry',
  'foeCanKo',
  'ourCanKo',
  'foeFaster',
])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertStringArray(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.length === 0)) {
    throw new Error(`${path} must be an array of non-empty strings`)
  }
  return value
}

function assertFiniteNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${path} must be a finite number`)
  }
  return value
}

function validateCondition(cond: unknown, path: string): void {
  if (!isPlainObject(cond)) {
    throw new Error(`${path} must be an object`)
  }
  for (const key of Object.keys(cond)) {
    if (!VALID_CONDITION_KEYS.has(key)) {
      throw new Error(`${path}: unknown condition key "${key}"`)
    }
  }
  if (cond.foe !== undefined) assertStringArray(cond.foe, `${path}.foe`)
  if (cond.ourHpPctBelow !== undefined) assertFiniteNumber(cond.ourHpPctBelow, `${path}.ourHpPctBelow`)
  if (cond.ourHpPctAtLeast !== undefined) assertFiniteNumber(cond.ourHpPctAtLeast, `${path}.ourHpPctAtLeast`)
  if (cond.foeHpPctBelow !== undefined) assertFiniteNumber(cond.foeHpPctBelow, `${path}.foeHpPctBelow`)
  if (cond.turnAtMost !== undefined) assertFiniteNumber(cond.turnAtMost, `${path}.turnAtMost`)
  if (cond.onEntry !== undefined && typeof cond.onEntry !== 'boolean') {
    throw new Error(`${path}.onEntry must be a boolean`)
  }
  if (cond.foeCanKo !== undefined && typeof cond.foeCanKo !== 'boolean') {
    throw new Error(`${path}.foeCanKo must be a boolean`)
  }
  if (cond.ourCanKo !== undefined && typeof cond.ourCanKo !== 'boolean') {
    throw new Error(`${path}.ourCanKo must be a boolean`)
  }
  if (cond.foeFaster !== undefined && typeof cond.foeFaster !== 'boolean') {
    throw new Error(`${path}.foeFaster must be a boolean`)
  }
  if (cond.ourStageAtLeast !== undefined) {
    if (!isPlainObject(cond.ourStageAtLeast)) {
      throw new Error(`${path}.ourStageAtLeast must be an object`)
    }
    const { stat, n } = cond.ourStageAtLeast
    if (typeof stat !== 'string' || !VALID_STATS.has(stat)) {
      throw new Error(`${path}.ourStageAtLeast.stat: invalid stat "${String(stat)}"`)
    }
    assertFiniteNumber(n, `${path}.ourStageAtLeast.n`)
  }
}

function validateAction(action: unknown, path: string): void {
  if (!isPlainObject(action)) {
    throw new Error(`${path} must be an object`)
  }
  const hasMove = action.move !== undefined
  const hasSwitch = action.switch !== undefined
  if (hasMove === hasSwitch) {
    throw new Error(`${path} must have exactly one of "move" or "switch"`)
  }
  if (hasMove && (typeof action.move !== 'string' || action.move.length === 0)) {
    throw new Error(`${path}.move must be a non-empty string`)
  }
  if (hasSwitch && (typeof action.switch !== 'string' || action.switch.length === 0)) {
    throw new Error(`${path}.switch must be a non-empty string`)
  }
}

export function validatePlaybook(x: unknown): Playbook {
  if (!isPlainObject(x)) {
    throw new Error('Playbook must be an object')
  }
  if (x.version !== 1) {
    throw new Error(`Playbook version must be 1, got ${String(x.version)}`)
  }
  if (x.source !== undefined && typeof x.source !== 'string') {
    throw new Error('Playbook source must be a string')
  }
  if (!Array.isArray(x.fights)) {
    throw new Error('Playbook fights must be an array')
  }
  for (let fi = 0; fi < x.fights.length; fi++) {
    const fight = x.fights[fi]
    const fPath = `fights[${fi}]`
    if (!isPlainObject(fight)) {
      throw new Error(`${fPath} must be an object`)
    }
    if (typeof fight.trainer !== 'string' || fight.trainer.length === 0) {
      throw new Error(`${fPath}.trainer must be a non-empty string`)
    }
    if (!isPlainObject(fight.rules)) {
      throw new Error(`${fPath}.rules must be an object`)
    }
    for (const [species, rules] of Object.entries(fight.rules)) {
      const rPath = `${fPath}.rules.${species}`
      if (!Array.isArray(rules)) {
        throw new Error(`${rPath} must be an array`)
      }
      for (let ri = 0; ri < rules.length; ri++) {
        const rule = rules[ri]
        const rulePath = `${rPath}[${ri}]`
        if (!isPlainObject(rule)) {
          throw new Error(`${rulePath} must be an object`)
        }
        if (rule.do === undefined) {
          throw new Error(`${rulePath}: missing "do" action`)
        }
        validateAction(rule.do, `${rulePath}.do`)
        if (rule.if !== undefined) {
          validateCondition(rule.if, `${rulePath}.if`)
        }
        if (rule.note !== undefined && typeof rule.note !== 'string') {
          throw new Error(`${rulePath}.note must be a string`)
        }
      }
    }
    assertStringArray(fight.replace, `${fPath}.replace`)
    if (fight.replaceVs !== undefined) {
      if (!isPlainObject(fight.replaceVs)) {
        throw new Error(`${fPath}.replaceVs must be an object`)
      }
      for (const [foe, order] of Object.entries(fight.replaceVs)) {
        assertStringArray(order, `${fPath}.replaceVs.${foe}`)
      }
    }
  }
  return x as unknown as Playbook
}
