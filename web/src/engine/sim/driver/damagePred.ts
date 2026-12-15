import type { DamageRangeResolver } from '../damageResolverHelpers'
import type { BattleSession } from './session'

/** TS's damage prediction for one move on the current state: the lowest and
 * highest of calculateMoveDamage's 16 non-crit rolls, and the same for its
 * crit-forced row. Status moves and moves that deal no damage are all zeros. */
export interface DamagePred {
  move: string
  min: number
  max: number
  critMin: number
  critMax: number
}

export interface TurnDamagePreds {
  /** Our active (battlers[0]) using each of its non-null moves on the foe
   * active (battlers[1]). */
  ours: DamagePred[]
  /** Foe active using each of its non-null moves on our active. */
  foe: DamagePred[]
}

/** TS's damage predictions for both active battlers on `session.state`: the
 * active battler's non-null move slots, each run through the session damage
 * resolver's deterministic one-hit range. Does not draw RNG or mutate state,
 * so the policy that runs after it sees the same session. A move that throws
 * yields -1s rather than breaking the C run. */
export function turnDamagePredictions(session: BattleSession): TurnDamagePreds | null {
  const state = session.state
  const ours = state.battlers[0]
  const foe = state.battlers[1]
  if (!ours || !foe || ours.mon.hp <= 0 || foe.mon.hp <= 0) return null
  const resolver = session.turnDeps.damage as DamageRangeResolver
  const predict = (attackerId: number, targetId: number, moves: readonly (string | null)[]): DamagePred[] => {
    const out: DamagePred[] = []
    for (const move of moves) {
      if (move === null || move === undefined) continue
      try {
        if (!resolver.damageRange) throw new Error('damage resolver has no damageRange')
        const range = resolver.damageRange(state, attackerId, targetId, move)
        if (!range) throw new Error(`no damage range for ${move}`)
        out.push({ move, min: range.min, max: range.max, critMin: range.critMin, critMax: range.critMax })
      } catch {
        out.push({ move, min: -1, max: -1, critMin: -1, critMax: -1 })
      }
    }
    return out
  }
  return { ours: predict(0, 1, ours.mon.moves), foe: predict(1, 0, foe.mon.moves) }
}
