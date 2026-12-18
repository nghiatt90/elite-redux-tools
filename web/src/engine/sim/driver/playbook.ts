import {
  DEFAULT_STAT_STAGE,
  PARTY_SIZE,
  STAT_ATK,
  STAT_DEF,
  STAT_SPATK,
  STAT_SPDEF,
  STAT_SPEED,
} from '../constants'
import type { BattleState } from '../state'
import { legalChoices, switchableBenchSlots, type PlayerChoice } from './expectimax'
import type { PolicyBattleOptions, PolicyTraceEntry } from './policyBattle'
import { foeFasterNow, ourCanKoNow } from './playbookKo'
import { guardedReplacement } from './playbookReplace'
import { ourDamageRange, possibleKo } from './policyInputs'
import { highestRoll, moveIdOf } from './rolePolicy'
import type { BattleSession } from './session'

export type PlaybookStat = 'atk' | 'def' | 'spa' | 'spd' | 'spe'

export interface PlaybookCondition {
  foe?: string[]
  ourHpPctBelow?: number
  ourHpPctAtLeast?: number
  foeHpPctBelow?: number
  ourStageAtLeast?: { stat: PlaybookStat; n: number }
  turnAtMost?: number
  onEntry?: boolean
  foeCanKo?: boolean
  ourCanKo?: boolean
  foeFaster?: boolean
}

export type PlaybookAction = { move: string } | { switch: string }

export interface PlaybookRule {
  if?: PlaybookCondition
  do: PlaybookAction
  note?: string
}

export interface PlaybookFight {
  trainer: string
  rules: Record<string, PlaybookRule[]>
  replace: string[]
  replaceVs?: Record<string, string[]>
}

export interface Playbook {
  version: 1
  source?: string
  fights: PlaybookFight[]
}

const STAT_INDEX: Record<PlaybookStat, number> = {
  atk: STAT_ATK,
  def: STAT_DEF,
  spa: STAT_SPATK,
  spd: STAT_SPDEF,
  spe: STAT_SPEED,
}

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

function hpPct(hp: number, maxHp: number): number {
  return maxHp > 0 ? (hp * 100) / maxHp : 0
}

/** True when the foe's active mon is alive and any of its moves can KO our
 * active mon with its best damage roll this turn. */
export function foeCanKoNow(session: BattleSession): boolean {
  const foe = session.state.battlers[1]
  const our = session.state.battlers[0]
  if (!foe || foe.mon.hp <= 0 || !our) return false
  for (const moveId of foe.mon.moves) {
    if (!moveId || moveId === 'MOVE_NONE') continue
    const range = ourDamageRange(session, moveId, 1, 0)
    if (range && possibleKo(range, our.mon.hp)) return true
  }
  return false
}

function matchesCondition(
  session: BattleSession,
  turn: number,
  cond: PlaybookCondition,
  onEntry: boolean,
): boolean {
  const our = session.state.battlers[0]
  const foe = session.state.battlers[1]
  if (!our) return false

  if (cond.foe !== undefined) {
    if (!foe || !cond.foe.includes(foe.mon.speciesId)) return false
  }
  if (cond.ourHpPctBelow !== undefined) {
    if (!(hpPct(our.mon.hp, our.mon.maxHp) < cond.ourHpPctBelow)) return false
  }
  if (cond.ourHpPctAtLeast !== undefined) {
    if (!(hpPct(our.mon.hp, our.mon.maxHp) >= cond.ourHpPctAtLeast)) return false
  }
  if (cond.foeHpPctBelow !== undefined) {
    if (!foe || !(hpPct(foe.mon.hp, foe.mon.maxHp) < cond.foeHpPctBelow)) return false
  }
  if (cond.ourStageAtLeast !== undefined) {
    const idx = STAT_INDEX[cond.ourStageAtLeast.stat]
    const stage = (our.mon.statStages[idx] ?? DEFAULT_STAT_STAGE) - DEFAULT_STAT_STAGE
    if (stage < cond.ourStageAtLeast.n) return false
  }
  if (cond.turnAtMost !== undefined) {
    if (turn > cond.turnAtMost) return false
  }
  if (cond.onEntry !== undefined) {
    if (cond.onEntry !== onEntry) return false
  }
  if (cond.foeCanKo !== undefined) {
    if (cond.foeCanKo !== foeCanKoNow(session)) return false
  }
  if (cond.ourCanKo !== undefined && cond.ourCanKo !== ourCanKoNow(session)) return false
  if (cond.foeFaster !== undefined && cond.foeFaster !== foeFasterNow(session)) return false
  return true
}

function findLegalChoice(
  session: BattleSession,
  choices: PlayerChoice[],
  action: PlaybookAction,
): PlayerChoice | undefined {
  if ('move' in action) {
    return choices.find((c) => c.action.action === 'USE_MOVE' && moveIdOf(c) === action.move)
  }
  const party = session.state.sides[0].party
  return choices.find(
    (c) => c.action.action === 'SWITCH' && c.switchTo !== undefined && party[c.switchTo]?.speciesId === action.switch,
  )
}

function formatActionTrace(action: PlaybookAction): string {
  return 'move' in action ? action.move : `SWITCH ${action.switch}`
}

/** A damaging move that cannot affect the current foe: its type is immune to
 * the foe, or even its highest roll deals 0. A null range (no foe / move not
 * modelled by the damage calc) does NOT count as useless, and status moves
 * are never skipped. */
function moveIsUselessNow(session: BattleSession, moveId: string): boolean {
  const move = session.data.dataContext.move(moveId)
  if (!move) return false
  if (move.split === 'STATUS') return false
  const range = ourDamageRange(session, moveId, 0, 1)
  if (!range) return false
  return range.isImmune || highestRoll(range) === 0
}

export function createPlaybookPolicy(
  playbook: Playbook,
  trainer: string,
  options: { replaceGuard?: boolean } = {},
): {
  policy: PolicyBattleOptions['policy']
  replacement: NonNullable<PolicyBattleOptions['playerReplacement']>
} {
  const fight = playbook.fights.find((f) => f.trainer === trainer)
  if (!fight) {
    throw new Error(`createPlaybookPolicy: no fight found for trainer "${trainer}"`)
  }

  let lastSpecies: string | null = null
  let lastTurn = -Infinity
  let lastSession: BattleSession | null = null
  const replaceGuard = options.replaceGuard ?? true
  const policy = (session: BattleSession, turn: number, trace: PolicyTraceEntry[]): PlayerChoice | null => {
    lastSession = session
    const our = session.state.battlers[0]
    if (!our) return null

    const species = our.mon.speciesId
    const onEntry = lastSpecies === null || turn <= lastTurn || species !== lastSpecies
    const choices = legalChoices(session)
    const rules = fight.rules[species] ?? []
    const commit = (choice: PlayerChoice): PlayerChoice => {
      lastSpecies = species
      lastTurn = turn
      return choice
    }

    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i]!
      if (rule.if && !matchesCondition(session, turn, rule.if, onEntry)) continue
      const choice = findLegalChoice(session, choices, rule.do)
      if (!choice) continue
      if ('move' in rule.do && moveIsUselessNow(session, rule.do.move)) continue
      trace.push({
        turn,
        choice: `playbook:${i} ${formatActionTrace(rule.do)}`,
        tags: ['playbook'],
      })
      return commit(choice)
    }

    const moveChoices = choices.filter((c) => c.action.action === 'USE_MOVE')
    const usable = moveChoices.filter((c) => {
      const id = moveIdOf(c)
      return id === null || !moveIsUselessNow(session, id)
    })
    let fallback: PlayerChoice | undefined
    let bestScore = 0
    for (const choice of usable) {
      const id = moveIdOf(choice)
      if (id === null) continue
      const range = ourDamageRange(session, id, 0, 1)
      const score = range ? highestRoll(range) : 0
      if (score > bestScore) {
        bestScore = score
        fallback = choice
      }
    }
    fallback ??= usable[0] ?? moveChoices[0]
    if (!fallback) return null

    const moveId = moveIdOf(fallback) ?? 'UNKNOWN'
    trace.push({
      turn,
      choice: `playbook:fallback ${moveId}`,
      tags: ['playbook'],
    })
    return commit(fallback)
  }

  const replacement = (state: BattleState, battlerId: number): number => {
    const slots = switchableBenchSlots(state, battlerId)
    const party = state.sides[battlerId & 1].party
    const foeBattler = state.battlers[1]
    const foe = foeBattler && foeBattler.mon.hp > 0 ? foeBattler.mon.speciesId : null
    const vs = foe ? fight.replaceVs?.[foe] : undefined
    const order: number[] = []
    for (const list of [vs ?? [], fight.replace]) {
      for (const species of list) {
        const slot = slots.find((s) => party[s]?.speciesId === species && !order.includes(s))
        if (slot !== undefined) order.push(slot)
      }
    }
    for (const slot of slots) if (!order.includes(slot)) order.push(slot)
    if (order.length === 0) return PARTY_SIZE
    if (replaceGuard && lastSession) {
      return guardedReplacement({ ...lastSession, state }, order) ?? PARTY_SIZE
    }
    return order[0]!
  }

  return { policy, replacement }
}
