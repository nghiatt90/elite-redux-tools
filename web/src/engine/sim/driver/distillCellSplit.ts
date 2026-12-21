import type { DistillSample } from './distillPlaybook'
import type { PlaybookAction, PlaybookCondition, PlaybookRule } from './playbook'
import {
  bestFoeHpSplit,
  bestHpSplit,
  bestKoSplit,
  bestOurKoSplit,
  bestStageDropSplit,
  majorityAction,
  splitByFoeFaster,
} from './distillSplit'

export interface CellSplit {
  cond: PlaybookCondition
  yes: PlaybookAction
  no: PlaybookAction
  score: number
  yesSamples: DistillSample[]
  noSamples: DistillSample[]
}

/** Best first-level split of `samples`: highest score wins (ties: foeCanKo,
 * ourCanKo, HP, foe HP, foeFaster, our stage drop), else null. `cond` never
 * includes `foe`. */
export function bestCellSplit(samples: readonly DistillSample[]): CellSplit | null {
  const hpSplit = bestHpSplit(samples)
  const foeKo = bestKoSplit(samples)
  const ourKo = bestOurKoSplit(samples)
  const foeHpSplit = bestFoeHpSplit(samples)
  const foeFasterSplit = splitByFoeFaster(samples)
  const stageDropSplit = bestStageDropSplit(samples)

  let pick: 'foeKo' | 'ourKo' | 'hp' | 'foeHp' | 'foeFaster' | 'stageDrop' | null = null
  let bestScore = -Infinity
  if (foeKo && foeKo.score > bestScore) {
    pick = 'foeKo'
    bestScore = foeKo.score
  }
  if (ourKo && ourKo.score > bestScore) {
    pick = 'ourKo'
    bestScore = ourKo.score
  }
  if (hpSplit && hpSplit.score > bestScore) {
    pick = 'hp'
    bestScore = hpSplit.score
  }
  if (foeHpSplit && foeHpSplit.score > bestScore) {
    pick = 'foeHp'
    bestScore = foeHpSplit.score
  }
  if (foeFasterSplit && foeFasterSplit.score > bestScore) {
    pick = 'foeFaster'
    bestScore = foeFasterSplit.score
  }
  if (stageDropSplit && stageDropSplit.score > bestScore) {
    pick = 'stageDrop'
    bestScore = stageDropSplit.score
  }

  if (pick === 'foeKo' && foeKo) {
    return {
      cond: { foeCanKo: true },
      yes: foeKo.ko,
      no: foeKo.safe,
      score: foeKo.score,
      yesSamples: samples.filter((sample) => sample.foeCanKo),
      noSamples: samples.filter((sample) => !sample.foeCanKo),
    }
  }
  if (pick === 'ourKo' && ourKo) {
    return {
      cond: { ourCanKo: true },
      yes: ourKo.ko,
      no: ourKo.safe,
      score: ourKo.score,
      yesSamples: samples.filter((sample) => sample.ourCanKo),
      noSamples: samples.filter((sample) => !sample.ourCanKo),
    }
  }
  if (pick === 'hp' && hpSplit) {
    return {
      cond: { ourHpPctBelow: hpSplit.threshold },
      yes: hpSplit.low,
      no: hpSplit.high,
      score: hpSplit.score,
      yesSamples: samples.filter((sample) => sample.ourHpPct < hpSplit.threshold),
      noSamples: samples.filter((sample) => sample.ourHpPct >= hpSplit.threshold),
    }
  }
  if (pick === 'foeHp' && foeHpSplit) {
    return {
      cond: { foeHpPctBelow: foeHpSplit.threshold },
      yes: foeHpSplit.low,
      no: foeHpSplit.high,
      score: foeHpSplit.score,
      yesSamples: samples.filter((sample) => sample.foeHpPct < foeHpSplit.threshold),
      noSamples: samples.filter((sample) => sample.foeHpPct >= foeHpSplit.threshold),
    }
  }
  if (pick === 'foeFaster' && foeFasterSplit) {
    return {
      cond: { foeFaster: true },
      yes: foeFasterSplit.fast,
      no: foeFasterSplit.slow,
      score: foeFasterSplit.score,
      yesSamples: samples.filter((sample) => sample.foeFaster),
      noSamples: samples.filter((sample) => !sample.foeFaster),
    }
  }
  if (pick === 'stageDrop' && stageDropSplit) {
    const stageOf = (sample: DistillSample): number =>
      stageDropSplit.stat === 'atk' ? sample.ourAtkStage : sample.ourSpaStage
    return {
      cond: { ourStageAtLeast: { stat: stageDropSplit.stat, n: 0 } },
      yes: stageDropSplit.ok,
      no: stageDropSplit.dropped,
      score: stageDropSplit.score,
      yesSamples: samples.filter((sample) => stageOf(sample) >= 0),
      noSamples: samples.filter((sample) => stageOf(sample) < 0),
    }
  }
  return null
}

function conditionKey(cond: PlaybookCondition): string {
  return Object.keys(cond)[0] ?? ''
}

function secondSplit(
  first: CellSplit,
  side: readonly DistillSample[],
  maxSplitDepth: 1 | 2,
): CellSplit | null {
  if (maxSplitDepth < 2) return null
  const split = bestCellSplit(side)
  return split && conditionKey(split.cond) !== conditionKey(first.cond) ? split : null
}

/** Rules for one (our species, foe species) cell after the on-entry split:
 * a first split (bestCellSplit), plus at depth 2 an optional split on each
 * side whose condition key differs from the first split's; else cell majority. */
export function cellSplitRules(
  foeSpecies: string,
  remaining: readonly DistillSample[],
  maxSplitDepth: 1 | 2 = 2,
): PlaybookRule[] {
  const foe = [foeSpecies]
  const first = bestCellSplit(remaining)
  if (!first) {
    const cellMajority = majorityAction(remaining)
    if (!cellMajority) return []
    return [{ if: { foe }, do: cellMajority }]
  }

  const yesSplit = secondSplit(first, first.yesSamples, maxSplitDepth)
  const noSplit = secondSplit(first, first.noSamples, maxSplitDepth)
  const rules: PlaybookRule[] = []
  if (yesSplit) {
    rules.push({ if: { foe, ...first.cond, ...yesSplit.cond }, do: yesSplit.yes })
    rules.push({ if: { foe, ...first.cond }, do: yesSplit.no })
  } else {
    rules.push({ if: { foe, ...first.cond }, do: first.yes })
  }
  if (noSplit) {
    rules.push({ if: { foe, ...noSplit.cond }, do: noSplit.yes })
    rules.push({ if: { foe }, do: noSplit.no })
  } else {
    rules.push({ if: { foe }, do: first.no })
  }
  return rules
}
