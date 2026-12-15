import { calculatePpWithBonus } from '../maxPp'
import { DEFAULT_EXPECTIMAX, legalChoices, rankChoiceWithSamples, sampleOpponent, type ExpectimaxOptions } from './expectimax'
import type { SimDataBundle } from './loadSimData'
import { cloneSession, type BattleSession } from './session'

export interface SlotVariant {
  /** -1 = the unmodified set. */
  slot: number
  /** A move id to write into the slot (phantom), or null to mask it. */
  moveId: string | null
}

/**
 * One-ply value of each move-slot variant of `battlerId`'s set.
 *
 * Precondition: `session` is at a decision point, after `beginTurn` (as production calls it
 * before choosing). `sampleOpponent` does not run the turn-start events `stepTurn` runs first.
 *
 * The opponent samples are drawn once on the original session and shared by every variant.
 * The value is always one ply, whatever `expectimax.depth` says. The input session is not mutated.
 */
export function movePlyValues(
  session: BattleSession,
  _data: SimDataBundle,
  battlerId: number,
  variants: readonly SlotVariant[],
  options: { seed: number; expectimax?: ExpectimaxOptions },
): number[] {
  const opts = options.expectimax ?? DEFAULT_EXPECTIMAX
  const samples = sampleOpponent(session, opts.samples, options.seed)
  return variants.map((variant) => {
    const v = cloneSession(session, options.seed)
    if (variant.slot !== -1) applyVariant(v, battlerId, variant)
    let best = -Infinity
    for (const choice of legalChoices(v, battlerId)) {
      if (choice.action.action !== 'USE_MOVE') continue
      best = Math.max(best, rankChoiceWithSamples(v, battlerId, choice, samples, opts))
    }
    return best
  })
}

function applyVariant(v: BattleSession, battlerId: number, variant: SlotVariant): void {
  const battler = v.state.battlers[battlerId]!
  const partyMon = v.state.sides[battlerId & 1].party[battler.partyIndex]!
  const { slot, moveId } = variant
  // The two copies' arrays may be the same object: read the evicted id once, before writing.
  const evicted = battler.mon.moves[slot] ?? null
  const pp = moveId === null ? 0 : calculatePpWithBonus(v.data.dataContext.move(moveId)?.pp ?? 0)
  for (const mon of [battler.mon, partyMon]) {
    mon.moves[slot] = moveId
    mon.pp[slot] = pp
  }
  if (moveId === null || evicted === null) return
  // MODEL CHOICE: "carry X instead of Y" acts as if X had been the locked / Encored / Disabled move; no C behaviour backs it.
  if (battler.choicedMove === evicted) battler.choicedMove = moveId
  if (battler.volatiles.encoredMove === evicted) battler.volatiles.encoredMove = moveId
  if (battler.volatiles.disabledMove === evicted) battler.volatiles.disabledMove = moveId
}
