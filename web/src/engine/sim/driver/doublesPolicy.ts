// A ready-made joint policy for `playPolicyBattle`'s doubles branch: each turn
// it asks `chooseExpectimaxJointAction` for the best pair of choices for
// battlers 0 and 2 and logs the pair to the policy trace.

import {
  DEFAULT_EXPECTIMAX,
  chooseExpectimaxJointAction,
  type ExpectimaxOptions,
  type PlayerChoice,
} from './expectimax'
import type { BattleSession } from './session'
import type { PolicyBattleOptions, PolicyTraceEntry } from './policyBattle'

type DoublePolicy = NonNullable<PolicyBattleOptions['doublePolicy']>

/** The defaults `playExpectimaxBattle` uses when its caller supplies no
 * `expectimax` object (expectimax.ts:1708: `options.expectimax ?? DEFAULT_EXPECTIMAX`). */
export const DEFAULT_DOUBLES_EXPECTIMAX: ExpectimaxOptions = { ...DEFAULT_EXPECTIMAX }

function jointChoiceText(choice: PlayerChoice | null): string {
  if (!choice) return 'none'
  if (choice.action.action === 'SWITCH') {
    return choice.switchTo !== undefined ? `switch->${choice.switchTo}` : 'none'
  }
  return choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? 'none'
}

/** Builds a `doublePolicy` for `playPolicyBattle`: picks the joint
 * expectimax action for battlers 0 and 2 and appends one trace entry per turn. */
export function createJointExpectimaxDoublePolicy(
  options: ExpectimaxOptions,
  seed: number,
  topK = 4,
): (session: BattleSession, turn: number, trace: PolicyTraceEntry[]) => { 0: PlayerChoice | null; 2: PlayerChoice | null } {
  return (session, turn, trace) => {
    const joint = chooseExpectimaxJointAction(session, options, (seed * 31 + turn) >>> 0, topK)
    trace.push({
      turn,
      choice: `${jointChoiceText(joint[0])} | ${jointChoiceText(joint[2])}`,
      tags: ['joint-expectimax'],
    })
    return joint
  }
}

/** Wraps a `doublePolicy` to run `hook(session)` once, at the start of turn 1. */
export function withFirstTurnHook(
  inner: DoublePolicy,
  hook: (session: BattleSession) => void,
): DoublePolicy {
  return (session, turn, trace) => {
    if (turn === 1) hook(session)
    return inner(session, turn, trace)
  }
}
