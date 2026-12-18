import { buildTurnOrderContext } from '../turn'
import { getMoveSpeed } from '../turnOrder'
import { ourDamageRange, possibleKo } from './policyInputs'
import { cloneSession, type BattleSession } from './session'
import { SPEED_PROBE_SEED } from './teamBench'

/** True when our active mon and the foe active mon are both alive and any of
 * our active's moves can KO the foe with its best damage roll this turn. */
export function ourCanKoNow(session: BattleSession): boolean {
  const our = session.state.battlers[0]
  const foe = session.state.battlers[1]
  if (!our || our.mon.hp <= 0 || !foe || foe.mon.hp <= 0) return false
  for (const moveId of our.mon.moves) {
    if (!moveId || moveId === 'MOVE_NONE') continue
    const range = ourDamageRange(session, moveId, 0, 1)
    if (range && possibleKo(range, foe.mon.hp)) return true
  }
  return false
}

/** True when both active mons are alive and the foe's comparable speed is
 * strictly greater than ours, compared the way `benchOutspeedsTheirActive`
 * compares raw speeds (chosen move ignored). A tie returns false. */
export function foeFasterNow(session: BattleSession): boolean {
  const our = session.state.battlers[0]
  const foe = session.state.battlers[1]
  if (!our || our.mon.hp <= 0 || !foe || foe.mon.hp <= 0) return false
  const probe = cloneSession(session, SPEED_PROBE_SEED)
  const ctx = buildTurnOrderContext(probe.state, probe.turnDeps)
  const ours = getMoveSpeed(probe.state, 0, null, true, ctx, probe.data.statStageRatios).comparable
  const theirs = getMoveSpeed(probe.state, 1, null, true, ctx, probe.data.statStageRatios).comparable
  return theirs > ours
}
