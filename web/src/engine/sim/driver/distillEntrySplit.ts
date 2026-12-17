import type { DistillSample } from './distillPlaybook'
import { actionsEqual, majorityAction } from './distillSplit'
import type { PlaybookAction } from './playbook'

function matches(samples: readonly DistillSample[], action: PlaybookAction): number {
  let count = 0
  for (const sample of samples) {
    if (actionsEqual(sample.action, action)) count++
  }
  return count
}

/** Splits `cell` into on-entry and later samples when the on-entry majority
 * differs from the rest and explains the cell better by at least 2 samples. */
export function entrySplit(
  cell: readonly DistillSample[],
): { entry: PlaybookAction; rest: DistillSample[] } | null {
  const entrySamples = cell.filter((sample) => sample.onEntry)
  const rest = cell.filter((sample) => !sample.onEntry)
  if (entrySamples.length < 3 || rest.length < 3) return null
  const entry = majorityAction(entrySamples)
  const restMajority = majorityAction(rest)
  const cellMajority = majorityAction(cell)
  if (!entry || !restMajority || !cellMajority) return null
  if (actionsEqual(entry, restMajority)) return null
  const score =
    matches(entrySamples, entry) + matches(rest, restMajority) - matches(cell, cellMajority)
  if (score < 2) return null
  return { entry, rest }
}
