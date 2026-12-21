import type { DistillSample } from './distillPlaybook'
import type { PlaybookAction } from './playbook'

function actionKey(action: PlaybookAction): string {
  return 'move' in action ? `move:${action.move}` : `switch:${action.switch}`
}

export function actionsEqual(a: PlaybookAction, b: PlaybookAction): boolean {
  return actionKey(a) === actionKey(b)
}

/** Majority action; ties break by first occurrence in `samples`. */
export function majorityAction(samples: readonly DistillSample[]): PlaybookAction | null {
  const counts = new Map<string, { action: PlaybookAction; count: number; first: number }>()
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i]!
    const key = actionKey(sample.action)
    const entry = counts.get(key)
    if (entry) {
      entry.count++
    } else {
      counts.set(key, { action: sample.action, count: 1, first: i })
    }
  }
  let best: { action: PlaybookAction; count: number; first: number } | null = null
  for (const entry of counts.values()) {
    if (
      best === null ||
      entry.count > best.count ||
      (entry.count === best.count && entry.first < best.first)
    ) {
      best = entry
    }
  }
  return best?.action ?? null
}

function matches(samples: readonly DistillSample[], action: PlaybookAction): number {
  let count = 0
  for (const sample of samples) {
    if (actionsEqual(sample.action, action)) count++
  }
  return count
}

export interface HpSplit {
  threshold: number
  low: PlaybookAction
  high: PlaybookAction
  score: number
}

export interface KoSplit {
  ko: PlaybookAction
  safe: PlaybookAction
  score: number
}

export interface FoeFasterSplit {
  fast: PlaybookAction
  slow: PlaybookAction
  score: number
}

export interface StageSplit {
  stat: 'atk' | 'spa'
  dropped: PlaybookAction
  ok: PlaybookAction
  score: number
}

/** Searches candidate thresholds T = 10..100 for a split of `cell` by
 * `getValue(sample) < T` that beats the cell majority by at least 2 samples.
 * Ties go to the T closest to 50, then the larger T. */
function bestThresholdSplit(
  cell: readonly DistillSample[],
  getValue: (sample: DistillSample) => number,
): HpSplit | null {
  const cellMajority = majorityAction(cell)
  if (!cellMajority) return null
  const baseline = matches(cell, cellMajority)
  let best: HpSplit | null = null
  for (let threshold = 10; threshold <= 100; threshold += 10) {
    const lowSamples = cell.filter((sample) => getValue(sample) < threshold)
    const highSamples = cell.filter((sample) => getValue(sample) >= threshold)
    if (lowSamples.length < 4 || highSamples.length < 4) continue
    const low = majorityAction(lowSamples)
    const high = majorityAction(highSamples)
    if (!low || !high || actionsEqual(low, high)) continue
    const score = matches(lowSamples, low) + matches(highSamples, high)
    if (score - baseline < 2) continue
    if (best === null || score > best.score) {
      best = { threshold, low, high, score }
    } else if (score === best.score) {
      const dist = Math.abs(threshold - 50)
      const bestDist = Math.abs(best.threshold - 50)
      if (dist < bestDist || (dist === bestDist && threshold > best.threshold)) {
        best = { threshold, low, high, score }
      }
    }
  }
  return best
}

/** Splits `cell` by `ourHpPct`; same thresholds and tie rules as
 * `bestThresholdSplit`. */
export function bestHpSplit(cell: readonly DistillSample[]): HpSplit | null {
  return bestThresholdSplit(cell, (sample) => sample.ourHpPct)
}

/** Splits `cell` by `foeHpPct`; same thresholds and tie rules as
 * `bestThresholdSplit`. */
export function bestFoeHpSplit(cell: readonly DistillSample[]): HpSplit | null {
  return bestThresholdSplit(cell, (sample) => sample.foeHpPct)
}

/** Splits `cell` by `foeCanKo`: each side needs >= 4 samples, the majorities
 * must differ, and the split must beat the cell majority by at least 2. */
export function bestKoSplit(cell: readonly DistillSample[]): KoSplit | null {
  const cellMajority = majorityAction(cell)
  if (!cellMajority) return null
  const baseline = matches(cell, cellMajority)
  const koSamples = cell.filter((sample) => sample.foeCanKo)
  const safeSamples = cell.filter((sample) => !sample.foeCanKo)
  if (koSamples.length < 4 || safeSamples.length < 4) return null
  const ko = majorityAction(koSamples)
  const safe = majorityAction(safeSamples)
  if (!ko || !safe || actionsEqual(ko, safe)) return null
  const score = matches(koSamples, ko) + matches(safeSamples, safe)
  if (score - baseline < 2) return null
  return { ko, safe, score }
}

/** Splits `cell` by `ourCanKo`: each side needs >= 4 samples, the majorities
 * must differ, and the split must beat the cell majority by at least 2. */
export function bestOurKoSplit(cell: readonly DistillSample[]): KoSplit | null {
  const cellMajority = majorityAction(cell)
  if (!cellMajority) return null
  const baseline = matches(cell, cellMajority)
  const koSamples = cell.filter((sample) => sample.ourCanKo)
  const safeSamples = cell.filter((sample) => !sample.ourCanKo)
  if (koSamples.length < 4 || safeSamples.length < 4) return null
  const ko = majorityAction(koSamples)
  const safe = majorityAction(safeSamples)
  if (!ko || !safe || actionsEqual(ko, safe)) return null
  const score = matches(koSamples, ko) + matches(safeSamples, safe)
  if (score - baseline < 2) return null
  return { ko, safe, score }
}

/** Splits `cell` by whether our Attack or Sp. Atk stage is below 0 (dropped)
 * or >= 0 (ok): each side needs >= 4 samples, the majorities must differ, and
 * the split must beat the cell majority by at least 2. Returns the
 * higher-scoring stat, ties to `atk`. */
export function bestStageDropSplit(cell: readonly DistillSample[]): StageSplit | null {
  const cellMajority = majorityAction(cell)
  if (!cellMajority) return null
  const baseline = matches(cell, cellMajority)
  let best: StageSplit | null = null
  for (const stat of ['atk', 'spa'] as const) {
    const stageOf = (sample: DistillSample): number =>
      stat === 'atk' ? sample.ourAtkStage : sample.ourSpaStage
    const droppedSamples = cell.filter((sample) => stageOf(sample) < 0)
    const okSamples = cell.filter((sample) => stageOf(sample) >= 0)
    if (droppedSamples.length < 4 || okSamples.length < 4) continue
    const dropped = majorityAction(droppedSamples)
    const ok = majorityAction(okSamples)
    if (!dropped || !ok || actionsEqual(dropped, ok)) continue
    const score = matches(droppedSamples, dropped) + matches(okSamples, ok)
    if (score - baseline < 2) continue
    if (best === null || score > best.score) best = { stat, dropped, ok, score }
  }
  return best
}

/** Splits `cell` by `foeFaster`: each side needs >= 4 samples, the majorities
 * must differ, and the split must beat the cell majority by at least 2. */
export function splitByFoeFaster(cell: readonly DistillSample[]): FoeFasterSplit | null {
  const cellMajority = majorityAction(cell)
  if (!cellMajority) return null
  const baseline = matches(cell, cellMajority)
  const fastSamples = cell.filter((sample) => sample.foeFaster)
  const slowSamples = cell.filter((sample) => !sample.foeFaster)
  if (fastSamples.length < 4 || slowSamples.length < 4) return null
  const fast = majorityAction(fastSamples)
  const slow = majorityAction(slowSamples)
  if (!fast || !slow || actionsEqual(fast, slow)) return null
  const score = matches(fastSamples, fast) + matches(slowSamples, slow)
  if (score - baseline < 2) return null
  return { fast, slow, score }
}
