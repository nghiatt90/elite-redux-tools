import type { DistillSample } from './distillPlaybook'
import type { PlaybookRule } from './playbook'
import { bestHpSplit, bestKoSplit, bestOurKoSplit, majorityAction } from './distillSplit'

/** Rules for one (our species, foe species) cell after the on-entry split:
 * picks the highest-scoring of the HP, foeCanKo and ourCanKo splits, with
 * equal scores preferring foeCanKo, then ourCanKo, then HP. Falls back to the
 * cell majority when no split clears its threshold. */
export function cellSplitRules(
  foeSpecies: string,
  remaining: readonly DistillSample[],
): PlaybookRule[] {
  const hpSplit = bestHpSplit(remaining)
  const foeKo = bestKoSplit(remaining)
  const ourKo = bestOurKoSplit(remaining)

  let pick: 'foeKo' | 'ourKo' | 'hp' | null = null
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

  const cellMajority = majorityAction(remaining)
  if (!cellMajority) return []
  return [{ if: { foe: [foeSpecies] }, do: cellMajority }]
}
