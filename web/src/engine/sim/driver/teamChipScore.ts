import { aiDamageRolls } from '../ai/aiCalcDamage'
import type { BattleState } from '../state'
import type { ChosenAction } from '../turnOrder'
import { legalChoices } from './expectimax'
import { evaluateMoves, highestRoll, meanRoll, moveIdOf, outspeeds, stateWithReserve } from './rolePolicy'
import { aiDamageDepsFor, cloneSession, type BattleSession } from './session'
import { SPEED_PROBE_SEED, compareSacrificeRank, type TeamGenes } from './teamBench'

/** One sweep-race score: how many of the target foes our slot beats one-on-one,
 * and the sum of our remaining HP fractions over those won races. */
export interface SweepValue {
  slot: number
  wins: number
  hpAfter: number
}

/** One foe's row of a sweep race. `ourHits`/`theirHits` are Infinity when the
 * side cannot deal damage; `movedFirst` is the speed/priority comparison on a
 * deterministic clone; `hpAfter` is our remaining HP fraction after the race
 * (0 when the race is lost). */
export interface SweepRace {
  foeIdx: number
  foeSpeciesId: string
  ourHits: number
  theirHits: number
  movedFirst: boolean
  won: boolean
  hpAfter: number
}

/** Living foe party indices, ascending. When `includeActive` is false, skip
 * the foe's currently active party slot. */
export function livingFoeSlots(state: BattleState, includeActive: boolean): number[] {
  const theirActive = state.battlers[1]?.partyIndex
  const slots: number[] = []
  for (let foeIdx = 0; foeIdx < state.sides[1].party.length; foeIdx++) {
    const foe = state.sides[1].party[foeIdx]
    if (!foe || foe.speciesId === null || foe.hp <= 0) continue
    if (!includeActive && foeIdx === theirActive) continue
    slots.push(foeIdx)
  }
  return slots
}

function foeBestMove(
  s: BattleSession,
): { action: ChosenAction; moveId: string; high: number } | null {
  const deps = aiDamageDepsFor(s.data, s.state, s.inverseBattle)
  let best: { action: ChosenAction; moveId: string; high: number } | null = null
  for (const choice of legalChoices(s, 1)) {
    if (choice.action.action !== 'USE_MOVE') continue
    const moveId = moveIdOf(choice)
    if (!moveId) continue
    const range = aiDamageRolls(s.state, moveId, 1, 0, deps)
    if (!range || range.isImmune) continue
    const high = highestRoll(range)
    if (best === null || high > best.high) {
      best = { action: choice.action, moveId, high }
    }
  }
  return best
}

/** One-on-one damage races between our party slot `slot` and each living foe
 * party index in `foeSlots`, on probe sessions that substitute the combatants
 * onto the live field (keeping weather, screens and Tailwind as they are).
 * Each race is independent and starts from our mon's current HP. MODEL CHOICE:
 * a heuristic score for protecting the win condition, not a game rule. */
export function sweepRaces(
  session: BattleSession,
  slot: number,
  foeSlots: readonly number[],
): SweepRace[] {
  const state = session.state
  const ourMon = state.sides[0].party[slot]
  if (!ourMon || ourMon.speciesId === null || ourMon.hp <= 0) return []
  const ourActive = state.battlers[0]?.partyIndex
  const theirActive = state.battlers[1]?.partyIndex
  const rows: SweepRace[] = []
  for (const foeIdx of foeSlots) {
    const foeMon = state.sides[1].party[foeIdx]
    if (!foeMon || foeMon.speciesId === null || foeMon.hp <= 0) continue
    let probeState = state
    if (ourActive !== slot) probeState = stateWithReserve(probeState, 0, ourMon, slot)
    if (theirActive !== foeIdx) probeState = stateWithReserve(probeState, 1, foeMon, foeIdx)
    const probe: BattleSession = { ...session, state: probeState }
    const speedProbe = cloneSession(probe, SPEED_PROBE_SEED)

    const foeBest = foeBestMove(speedProbe)
    const theirDmg = foeBest ? foeBest.high : 0
    const theirAction = foeBest ? foeBest.action : null
    const theirHits = theirDmg > 0 ? Math.ceil(ourMon.hp / theirDmg) : Infinity

    const ourMoves = evaluateMoves(speedProbe, null).filter(
      (info) => info.range !== null && !info.range.isImmune,
    )
    let ourHits = Infinity
    let movedFirst = theirAction === null
    let anyMove = false
    for (const m of ourMoves) {
      const mean = meanRoll(m.range!)
      const hits = mean > 0 ? Math.ceil(foeMon.hp / mean) : Infinity
      const first = theirAction === null || outspeeds(speedProbe, m.choice.action, theirAction)
      if (
        !anyMove ||
        hits < ourHits ||
        (hits === ourHits && first && !movedFirst)
      ) {
        anyMove = true
        ourHits = hits
        movedFirst = first
      }
    }

    const won =
      ourHits < theirHits ||
      (ourHits === theirHits && Number.isFinite(ourHits) && movedFirst)
    const hpAfter = won
      ? Math.max(0, ourMon.hp - (movedFirst ? ourHits - 1 : ourHits) * theirDmg) / ourMon.maxHp
      : 0
    rows.push({
      foeIdx,
      foeSpeciesId: foeMon.speciesId,
      ourHits,
      theirHits,
      movedFirst,
      won,
      hpAfter,
    })
  }
  return rows
}

/** The sweep score of our party slot `slot` against `foeSlots`: races won and
 * the summed remaining HP fraction over the won races. A missing, speciesless
 * or fainted slot returns `{ slot, wins: 0, hpAfter: 0 }`. */
export function sweepValue(
  session: BattleSession,
  slot: number,
  foeSlots: readonly number[],
): SweepValue {
  let wins = 0
  let hpAfter = 0
  for (const race of sweepRaces(session, slot, foeSlots)) {
    if (!race.won) continue
    wins++
    hpAfter += race.hpAfter
  }
  return { slot, wins, hpAfter }
}

/** The party slot to protect as the team's win condition: the living slot with
 * the highest `sweepValue` wins, then highest `hpAfter`, then higher
 * `sacrificePriority` (a higher key is sacrificed later, so it is more
 * valuable), then lower slot. The threat itself (their active mon) is excluded
 * from the foe slots. MODEL CHOICE: this heuristic only picks whom to protect;
 * later rollouts decide whether a plan works. */
export function winConditionSlot(session: BattleSession, genes: TeamGenes): number | null {
  const { state } = session
  const foeSlots = livingFoeSlots(state, false)
  let best: SweepValue | null = null
  for (let slot = 0; slot < state.sides[0].party.length; slot++) {
    const mon = state.sides[0].party[slot]
    if (!mon || mon.speciesId === null || mon.hp <= 0) continue
    const value = sweepValue(session, slot, foeSlots)
    if (best === null) {
      best = value
      continue
    }
    if (value.wins !== best.wins) {
      if (value.wins > best.wins) best = value
      continue
    }
    if (value.hpAfter !== best.hpAfter) {
      if (value.hpAfter > best.hpAfter) best = value
      continue
    }
    const valuePriority = genes.sacrificePriority[value.slot] ?? value.slot
    const bestPriority = genes.sacrificePriority[best.slot] ?? best.slot
    if (valuePriority !== bestPriority) {
      if (valuePriority > bestPriority) best = value
      continue
    }
    if (value.slot < best.slot) best = value
  }
  return best === null ? null : best.slot
}

/** MODEL CHOICE: candidate count, rollout turn cap and rollout RNG seeds. */
export const CHIP_K = 3
export const CHIP_TURN_CAP = 8
export const CHIP_SEED_AI = 0x4348
export const CHIP_SEED_WORST = 0x4349

/** Least-useful living party slots (excluding `winCon`, including active) to
 * consider as chip fodder, sorted by `sweepValue` ascending then
 * `compareSacrificeRank` ascending. */
export function chipCandidates(
  session: BattleSession,
  genes: TeamGenes,
  winCon: number,
  k = CHIP_K,
): number[] {
  const { state } = session
  const foeSlots = livingFoeSlots(state, false)
  const scored: SweepValue[] = []
  for (let slot = 0; slot < state.sides[0].party.length; slot++) {
    if (slot === winCon) continue
    const mon = state.sides[0].party[slot]
    if (!mon || mon.speciesId === null || mon.hp <= 0) continue
    scored.push(sweepValue(session, slot, foeSlots))
  }
  scored.sort((a, b) => {
    if (a.wins !== b.wins) return a.wins - b.wins
    if (a.hpAfter !== b.hpAfter) return a.hpAfter - b.hpAfter
    return compareSacrificeRank(a.slot, b.slot, genes)
  })
  return scored.slice(0, k).map((v) => v.slot)
}

/** All permutations of `candidates` in lexicographic position order. */
export function chipOrders(candidates: readonly number[]): number[][] {
  if (candidates.length === 0) return []
  if (candidates.length === 1) return [[candidates[0]!]]
  const result: number[][] = []
  for (let i = 0; i < candidates.length; i++) {
    const rest = [...candidates.slice(0, i), ...candidates.slice(i + 1)]
    for (const tail of chipOrders(rest)) {
      result.push([candidates[i]!, ...tail])
    }
  }
  return result
}

/** The foe's legal `USE_MOVE` action with the highest max roll against our
 * current battler 0, or null when no damaging move qualifies. */
export function worstFoeAction(session: BattleSession): ChosenAction | null {
  return foeBestMove(session)?.action ?? null
}

