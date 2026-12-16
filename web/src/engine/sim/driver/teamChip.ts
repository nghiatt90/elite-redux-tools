import { PARTY_SIZE } from '../constants'
import type { BattleState, BattlerState } from '../state'
import { evaluateState, legalChoices, type PlayerChoice } from './expectimax'
import type { PolicyTraceEntry } from './policyBattle'
import { chooseRoleAction, type RoleMemory, type RoleName, type RoleParams } from './rolePolicy'
import { beginTurn, cloneSession, firstLiveReplacement, stepTurn, type BattleSession } from './session'
import type { TeamGenes } from './teamBench'
import {
  CHIP_SEED_AI,
  CHIP_SEED_WORST,
  CHIP_TURN_CAP,
  livingFoeSlots,
  sweepValue,
  worstFoeAction,
} from './teamChipScore'
import { createTeamLayer } from './teamFactory'

export {
  CHIP_K,
  CHIP_SEED_AI,
  CHIP_SEED_WORST,
  CHIP_TURN_CAP,
  chipCandidates,
  chipOrders,
  livingFoeSlots,
  sweepRaces,
  sweepValue,
  winConditionSlot,
  worstFoeAction,
} from './teamChipScore'
export type { SweepRace, SweepValue } from './teamChipScore'
export type { TeamGenes } from './teamBench'
export { createTeamLayer } from './teamFactory'

export type RolloutMode = 'ai' | 'worst'
export type RolloutStop = 'threatFainted' | 'winConFainted' | 'threatLeft' | 'turnCap' | 'battleEnd'

export interface RolloutEnd {
  session: BattleSession
  turns: number
  stop: RolloutStop
  sent: number[]
  firstChoice: PlayerChoice | null
}

export interface RolloutOptions {
  winCon: number
  mode: RolloutMode
  seed: number
  maxTurns: number
  replacement: (state: BattleState, battlerId: number) => number
  choose: (clone: BattleSession, turn: number) => PlayerChoice | null
}

/** Shared rollout loop for chip orders and the baseline. Never mutates `session`. */
export function runRollout(session: BattleSession, opts: RolloutOptions): RolloutEnd {
  const threatSlot = session.state.battlers[1]!.partyIndex
  const clone = cloneSession({ ...session, playerReplacement: opts.replacement }, opts.seed)
  const startIdx = clone.state.battlers[0]?.partyIndex
  const sent: number[] = startIdx !== undefined ? [startIdx] : []
  let firstChoice: PlayerChoice | null = null
  let turns = 0
  let stop: RolloutStop

  while (true) {
    if (clone.state.battleOutcome) {
      stop = 'battleEnd'
      break
    }
    if ((clone.state.sides[1].party[threatSlot]?.hp ?? 0) <= 0) {
      stop = 'threatFainted'
      break
    }
    if ((clone.state.sides[0].party[opts.winCon]?.hp ?? 0) <= 0) {
      stop = 'winConFainted'
      break
    }
    if (clone.state.battlers[1]?.partyIndex !== threatSlot) {
      stop = 'threatLeft'
      break
    }
    if (turns === opts.maxTurns) {
      stop = 'turnCap'
      break
    }

    beginTurn(clone)
    const choice = opts.choose(clone, turns + 1)
    if (turns === 0) firstChoice = choice
    if (clone.state.battlers[0]) {
      clone.state.battlers[0].monToSwitchIntoId = choice?.switchTo ?? PARTY_SIZE
    }
    const fixed = opts.mode === 'worst' ? (worstFoeAction(clone) ?? undefined) : undefined
    stepTurn(clone, choice ? choice.action : null, fixed)
    turns++

    const afterIdx = clone.state.battlers[0]?.partyIndex
    if (afterIdx !== undefined && afterIdx !== sent[sent.length - 1]) {
      sent.push(afterIdx)
    }
  }

  return { session: clone, turns, stop, sent, firstChoice }
}

/** Faint-replacement callback for a chip order: first living slot in `order`,
 * then `winCon`, then `firstLiveReplacement`. */
export function chipReplacement(
  order: readonly number[],
  winCon: number,
): (state: BattleState, battlerId: number) => number {
  return (state, battlerId) => {
    const activeIdx = state.battlers[battlerId]?.partyIndex
    const party = state.sides[0].party
    for (const slot of order) {
      if (slot === activeIdx) continue
      const mon = party[slot]
      if (mon && mon.speciesId !== null && mon.hp > 0) return slot
    }
    const winConMon = party[winCon]
    if (winCon !== activeIdx && winConMon && winConMon.speciesId !== null && winConMon.hp > 0) {
      return winCon
    }
    return firstLiveReplacement(state, battlerId)
  }
}

/** Roll out one chip order with each mon playing only its role (never calling
 * the team layer). Returns null when `order` is empty or `order[0]` cannot
 * be switched in on turn 1. */
export function rolloutOrder(
  session: BattleSession,
  order: readonly number[],
  winCon: number,
  roles: readonly RoleName[],
  roleParams: readonly RoleParams[] | undefined,
  mode: RolloutMode,
  seed: number,
  maxTurns = CHIP_TURN_CAP,
): RolloutEnd | null {
  if (order.length === 0) return null
  const firstSlot = order[0]!
  const activeIdx = session.state.battlers[0]?.partyIndex
  if (firstSlot !== activeIdx) {
    const canSwitchFirst = legalChoices(session, 0).some(
      (c) => c.action.action === 'SWITCH' && c.switchTo === firstSlot,
    )
    if (!canSwitchFirst) return null
  }

  let memoryOwner: BattlerState | null = null
  let memory: RoleMemory = { turn: 0, lastMove: null }

  return runRollout(session, {
    winCon,
    mode,
    seed,
    maxTurns,
    replacement: chipReplacement(order, winCon),
    choose: (clone, turn) => {
      const active = clone.state.battlers[0]
      if (!active || active.mon.hp <= 0) return null
      if (turn === 1 && firstSlot !== active.partyIndex) {
        return (
          legalChoices(clone, 0).find(
            (c) => c.action.action === 'SWITCH' && c.switchTo === firstSlot,
          ) ?? null
        )
      }
      if (active !== memoryOwner) {
        memoryOwner = active
        memory = { turn: 0, lastMove: null }
      }
      const pi = active.partyIndex
      return chooseRoleAction(clone, roles[pi] ?? 'attacker', roleParams?.[pi] ?? {}, memory, [])
    },
  })
}

/** Roll out today's `chip: false` team layer as the baseline for a chip plan. */
export function rolloutBaseline(
  session: BattleSession,
  roles: readonly RoleName[],
  roleParams: readonly RoleParams[] | undefined,
  genes: TeamGenes,
  winCon: number,
  mode: RolloutMode,
  seed: number,
  maxTurns = CHIP_TURN_CAP,
): RolloutEnd & { trace: PolicyTraceEntry[] } {
  const layer = createTeamLayer({
    roles: [...roles],
    roleParams: roleParams ? [...roleParams] : undefined,
    genes,
  })
  const trace: PolicyTraceEntry[] = []
  const end = runRollout(session, {
    winCon,
    mode,
    seed,
    maxTurns,
    replacement: layer.replacement,
    choose: (clone) => layer.policy(clone, clone.state.turnCount + 1, trace),
  })
  return { ...end, trace }
}

export type ChipScore = readonly [
  resolved: number,
  winConWins: number,
  winConHp: number,
  othersAlive: number,
  evaluation: number,
]

export function scoreRollout(end: RolloutEnd, winCon: number, threatSlot: number): ChipScore {
  const { state } = end.session
  const threatHp = state.sides[1].party[threatSlot]?.hp ?? 0
  const winConMon = state.sides[0].party[winCon]
  const winConAlive = winConMon !== undefined && winConMon.speciesId !== null && winConMon.hp > 0
  const resolved = threatHp <= 0 && winConAlive ? 1 : 0
  const winConWins = sweepValue(end.session, winCon, livingFoeSlots(state, true)).wins
  const winConHp =
    winConMon && winConMon.maxHp > 0 ? Math.max(0, winConMon.hp) / winConMon.maxHp : 0
  let othersAlive = 0
  for (let slot = 0; slot < state.sides[0].party.length; slot++) {
    if (slot === winCon) continue
    const mon = state.sides[0].party[slot]
    if (mon && mon.speciesId !== null && mon.hp > 0) othersAlive++
  }
  const evaluation = evaluateState(state, { preserveSlot: winCon, preserveWeight: 1 })
  return [resolved, winConWins, winConHp, othersAlive, evaluation]
}

export function compareChipScore(a: ChipScore, b: ChipScore): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!
  }
  return 0
}

export function scoreOrder(
  session: BattleSession,
  order: readonly number[],
  winCon: number,
  roles: readonly RoleName[],
  roleParams?: readonly RoleParams[],
  maxTurns = CHIP_TURN_CAP,
): {
  ai: ChipScore
  worst: ChipScore
  score: ChipScore
  aiEnd: RolloutEnd
  worstEnd: RolloutEnd
} | null {
  const aiEnd = rolloutOrder(
    session,
    order,
    winCon,
    roles,
    roleParams,
    'ai',
    CHIP_SEED_AI,
    maxTurns,
  )
  if (aiEnd === null) return null
  const worstEnd = rolloutOrder(
    session,
    order,
    winCon,
    roles,
    roleParams,
    'worst',
    CHIP_SEED_WORST,
    maxTurns,
  )
  if (worstEnd === null) return null
  const threatSlot = session.state.battlers[1]!.partyIndex
  const ai = scoreRollout(aiEnd, winCon, threatSlot)
  const worst = scoreRollout(worstEnd, winCon, threatSlot)
  const score = compareChipScore(ai, worst) <= 0 ? ai : worst
  return { ai, worst, score, aiEnd, worstEnd }
}

export function scoreBaseline(
  session: BattleSession,
  roles: readonly RoleName[],
  roleParams: readonly RoleParams[] | undefined,
  genes: TeamGenes,
  winCon: number,
  maxTurns = CHIP_TURN_CAP,
): {
  ai: ChipScore
  worst: ChipScore
  score: ChipScore
  aiEnd: RolloutEnd & { trace: PolicyTraceEntry[] }
  worstEnd: RolloutEnd & { trace: PolicyTraceEntry[] }
} {
  const aiEnd = rolloutBaseline(
    session,
    roles,
    roleParams,
    genes,
    winCon,
    'ai',
    CHIP_SEED_AI,
    maxTurns,
  )
  const worstEnd = rolloutBaseline(
    session,
    roles,
    roleParams,
    genes,
    winCon,
    'worst',
    CHIP_SEED_WORST,
    maxTurns,
  )
  const threatSlot = session.state.battlers[1]!.partyIndex
  const ai = scoreRollout(aiEnd, winCon, threatSlot)
  const worst = scoreRollout(worstEnd, winCon, threatSlot)
  const score = compareChipScore(ai, worst) <= 0 ? ai : worst
  return { ai, worst, score, aiEnd, worstEnd }
}
