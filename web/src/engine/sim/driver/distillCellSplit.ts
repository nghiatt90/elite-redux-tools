import type { DistillSample } from './distillPlaybook'
import type { PlaybookRule } from './playbook'
import {
  bestFoeHpSplit,
  bestHpSplit,
  bestKoSplit,
  bestOurKoSplit,
  majorityAction,
} from './distillSplit'

/** Rules for one (our species, foe species) cell after the on-entry split:
 * highest-scoring split wins (ties: foeCanKo, ourCanKo, HP, foe HP), else cell majority. */
export function cellSplitRules(
  foeSpecies: string,
  remaining: readonly DistillSample[],
): PlaybookRule[] {
  const hpSplit = bestHpSplit(remaining)
  const foeKo = bestKoSplit(remaining)
  const ourKo = bestOurKoSplit(remaining)
  const foeHpSplit = bestFoeHpSplit(remaining)

  let pick: 'foeKo' | 'ourKo' | 'hp' | 'foeHp' | null = null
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

  if (pick === 'foeKo' && foeKo) {
    return [
      { if: { foe: [foeSpecies], foeCanKo: true }, do: foeKo.ko },
      { if: { foe: [foeSpecies] }, do: foeKo.safe },
    ]
  }
  if (pick === 'ourKo' && ourKo) {
    return [
      { if: { foe: [foeSpecies], ourCanKo: true }, do: ourKo.ko },
      { if: { foe: [foeSpecies] }, do: ourKo.safe },
    ]
  }
  if (pick === 'hp' && hpSplit) {
    return [
      { if: { foe: [foeSpecies], ourHpPctBelow: hpSplit.threshold }, do: hpSplit.low },
      { if: { foe: [foeSpecies] }, do: hpSplit.high },
    ]
  }
  if (pick === 'foeHp' && foeHpSplit) {
    return [
      { if: { foe: [foeSpecies], foeHpPctBelow: foeHpSplit.threshold }, do: foeHpSplit.low },
      { if: { foe: [foeSpecies] }, do: foeHpSplit.high },
    ]
  }

  const cellMajority = majorityAction(remaining)
  if (!cellMajority) return []
  return [{ if: { foe: [foeSpecies] }, do: cellMajority }]
}
