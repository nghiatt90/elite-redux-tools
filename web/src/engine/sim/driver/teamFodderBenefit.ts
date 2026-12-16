import { DEFAULT_STAT_STAGE, SIDE_STATUS_HAZARDS_ANY } from '../constants'
import type { BattleState, BattlerState, SimPartyMon } from '../state'
import type { ChosenAction } from '../turnOrder'
import type { PredictionView } from './rolePolicy'
import { cloneSession, stepTurn, type BattleSession } from './session'
import { fieldChangeBenefitsTeam } from './teamEntry'
import {
  DEFAULT_FODDER_SEEDS,
  fodderProbe,
  reserveWithoutAbility,
  type FodderCandidate,
  type FodderHook,
} from './teamFodderProbe'

/** The observables of their ORIGINAL active mon. If it was forced out the
 * battler at id 1 is somebody else, so read the party entry instead (which has
 * HP/status1/item/ability/types but not stat stages, statuses3 or volatiles). */
interface TheirMonView {
  hp: number
  status1: number
  statStages: readonly number[]
  status2: number
  statuses3: number
  itemId: string | null
  ability: string | null
  types: readonly string[]
  volatiles: BattlerState['volatiles'] | null
  stillActive: boolean
}

function theirMonView(state: BattleState, partyIndex: number): TheirMonView {
  const battler = state.battlers[1]
  if (battler && battler.partyIndex === partyIndex) {
    return {
      hp: battler.mon.hp,
      status1: battler.mon.status1,
      statStages: battler.mon.statStages,
      status2: battler.mon.status2,
      statuses3: battler.statuses3,
      itemId: battler.mon.itemId,
      ability: battler.mon.abilities.ability,
      types: battler.mon.types,
      volatiles: battler.volatiles,
      stillActive: true,
    }
  }
  const mon = state.sides[1].party[partyIndex]
  return {
    hp: mon?.hp ?? 0,
    status1: mon?.status1 ?? 0,
    statStages: [],
    status2: 0,
    statuses3: 0,
    itemId: mon?.itemId ?? null,
    ability: mon?.abilities.ability ?? null,
    types: mon?.types ?? ['MYSTERY', 'MYSTERY', 'MYSTERY'],
    volatiles: null,
    stillActive: false,
  }
}

function statStagesBeat(after: readonly number[], before: readonly number[], direction: 'lower' | 'higher'): boolean {
  for (let i = 0; i < 8; i++) {
    const a = after[i] ?? DEFAULT_STAT_STAGE
    const b = before[i] ?? DEFAULT_STAT_STAGE
    if (direction === 'lower' ? a < b : a > b) return true
  }
  return false
}

function typesChanged(after: readonly string[], before: readonly string[]): boolean {
  return after[0] !== before[0] || after[1] !== before[1] || after[2] !== before[2]
}

/** Their-side hazards gained between the two runs. */
function gainedHazardsOnTheirSide(withState: BattleState, withoutState: BattleState): boolean {
  const w = withState.sides[1]
  const o = withoutState.sides[1]
  if (w.timers.spikesAmount > o.timers.spikesAmount) return true
  if (w.timers.toxicSpikesAmount > o.timers.toxicSpikesAmount) return true
  if (w.timers.stealthRockType !== 0 && o.timers.stealthRockType === 0) return true
  if (w.timers.stickyWebTimer > o.timers.stickyWebTimer) return true
  if (w.timers.caltrops && !o.timers.caltrops) return true
  if (w.timers.hotCoals && !o.timers.hotCoals) return true
  if (w.timers.foamyWeb && !o.timers.foamyWeb) return true
  const newBits = (w.statuses & SIDE_STATUS_HAZARDS_ANY) & ~(o.statuses & SIDE_STATUS_HAZARDS_ANY)
  return newBits !== 0
}

/** Opponent volatile fields handleDefenderMoveEndAbility writes onto the
 * attacker: Cursed Body's disable, Talon Trap / Itchy Defense's wrap, Supersweet
 * Syrup's embargo and Perish Body's perish counter. */
function opponentVolatileGained(after: BattlerState['volatiles'], before: BattlerState['volatiles']): boolean {
  if (after.disableTimer > before.disableTimer) return true
  if (after.disabledMove !== null && before.disabledMove === null) return true
  if (after.wrapTurns > before.wrapTurns) return true
  if (after.wrapAbility !== null && before.wrapAbility === null) return true
  if (after.embargoTimer > before.embargoTimer) return true
  if (after.perishSongTimer > before.perishSongTimer) return true
  return false
}

interface FodderBenefitContext {
  slot: number
  theirIndex: number
  hook: FodderHook
  abilitySlotIndex: number
  predictedMoveId: string | null
}

/** Anything the WITH run did to them, or for us, that the WITHOUT run did not.
 * MODEL CHOICE ("beneficial to us or detrimental to them is a gain for us"): any
 * gain counts, even when the same ability also costs something. */
function hasFodderBenefit(
  withProbe: BattleSession,
  withoutProbe: BattleSession,
  ctx: FodderBenefitContext,
): boolean {
  const w = withProbe.state
  const o = withoutProbe.state
  const wThem = theirMonView(w, ctx.theirIndex)
  const oThem = theirMonView(o, ctx.theirIndex)

  if (wThem.hp < oThem.hp) return true
  if ((wThem.status1 & ~oThem.status1) !== 0) return true
  // statStages, status2 and statuses3 only exist on a live battler; when a run
  // forced their mon out, `theirMonView` falls back to the party entry and fills
  // them with defaults. Comparing those defaults against a still-active battler's
  // pre-existing stages or volatile bits would read as a gain of the ability.
  const bothActive = wThem.stillActive && oThem.stillActive
  if (bothActive && statStagesBeat(wThem.statStages, oThem.statStages, 'lower')) return true
  if (bothActive && (wThem.status2 & ~oThem.status2) !== 0) return true
  if (bothActive && (wThem.statuses3 & ~oThem.statuses3) !== 0) return true
  if (oThem.itemId !== null && wThem.itemId === null) return true
  if (wThem.ability !== oThem.ability) return true
  if (typesChanged(wThem.types, oThem.types)) return true
  if (wThem.volatiles && oThem.volatiles && opponentVolatileGained(wThem.volatiles, oThem.volatiles)) return true
  // Forced out while still alive: the battler is no longer their original mon.
  if (!wThem.stillActive && oThem.stillActive && wThem.hp > 0) return true

  // Our side: the candidate is still the battler and gained a stat stage.
  const ourWith = w.battlers[0]
  const ourWithout = o.battlers[0]
  if (
    ourWith &&
    ourWithout &&
    ourWith.mon.hp > 0 &&
    ourWith.partyIndex === ctx.slot &&
    ourWithout.partyIndex === ctx.slot &&
    statStagesBeat(ourWith.mon.statStages, ourWithout.mon.statStages, 'higher')
  ) {
    return true
  }
  if (gainedHazardsOnTheirSide(w, o)) return true
  if (
    (w.field.weather !== o.field.weather || w.field.statuses !== o.field.statuses) &&
    fieldChangeBenefitsTeam(withoutProbe, withProbe, ctx.predictedMoveId)
  ) {
    return true
  }
  // Our HP only counts for onAbsorb: an unrelated ability must not turn damage
  // drift between two runs into a fake onDefender benefit.
  if (ctx.hook === 'onAbsorb' && ourWith && ourWithout && ourWith.mon.hp > ourWithout.mon.hp) return true
  if (ctx.hook === 'onRevive') {
    const latched = w.singleUseAbility[ctx.slot]?.[ctx.abilitySlotIndex]?.[0] ?? 0
    const wasLatched = o.singleUseAbility[ctx.slot]?.[ctx.abilitySlotIndex]?.[0] ?? 0
    if (latched !== 0 && wasLatched === 0) return true
  }
  return false
}

/** Runs the WITH / WITHOUT pair over the seeds; stops at the first seed that
 * shows a benefit. If none does, the WITH run's unmodelled notes are the gap
 * report when they name the ability. */
export function evaluateFodderCandidate(
  session: BattleSession,
  slot: number,
  reserve: SimPartyMon,
  candidate: FodderCandidate,
  view: PredictionView,
  action: ChosenAction,
  seeds: readonly number[] = DEFAULT_FODDER_SEEDS,
): { usable: boolean; missing: string | null } {
  const withoutReserve = reserveWithoutAbility(reserve, candidate.abilityId)
  const theirIndex = session.state.battlers[1]?.partyIndex ?? 0
  let missing: string | null = null
  for (const seed of seeds) {
    const withSnap: BattleSession[] = []
    const withProbe = fodderProbe(session, slot, reserve, seed)
    withProbe.turnDeps = {
      ...withProbe.turnDeps,
      onActionsEnd: () => {
        withSnap[0] = cloneSession(withProbe, seed)
      },
    }
    const withResult = stepTurn(withProbe, null, structuredClone(action))
    // The WITHOUT run is stepped too, on the same seed with its own action copy: it
    // cancels what the action phase does by itself (recoil, Life Orb, self stat drops,
    // in-action heals), which would otherwise read as a gain. End-of-turn effects are
    // excluded by the onActionsEnd snapshot, taken before BattleTurnPassed's ladders.
    const withoutSnap: BattleSession[] = []
    const withoutProbe = fodderProbe(session, slot, withoutReserve, seed)
    withoutProbe.turnDeps = {
      ...withoutProbe.turnDeps,
      onActionsEnd: () => {
        withoutSnap[0] = cloneSession(withoutProbe, seed)
      },
    }
    stepTurn(withoutProbe, null, structuredClone(action))
    if (
      withSnap[0] &&
      withoutSnap[0] &&
      hasFodderBenefit(withSnap[0], withoutSnap[0], {
        slot,
        theirIndex,
        hook: candidate.hook,
        abilitySlotIndex: candidate.slotIndex,
        predictedMoveId: view.predictedMoveId,
      })
    ) {
      return { usable: true, missing: null }
    }
    const note = withResult.unmodelled.find((line) => line.includes(candidate.abilityId))
    if (note) missing = note
  }
  return { usable: false, missing }
}
