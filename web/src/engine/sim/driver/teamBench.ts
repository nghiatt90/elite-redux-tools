import type { AiDamageRolls } from '../ai/aiCalcDamage'
import { aiDamageRolls } from '../ai/aiCalcDamage'
import type { BattleState } from '../state'
import { buildTurnOrderContext } from '../turn'
import { getMoveSpeed, type ChosenAction } from '../turnOrder'
import type { AiPrediction } from './policyInputs'
import { predictAi } from './policyInputs'
import {
  SAMPLE_COUNT,
  damageDistribution,
  evaluateMoves,
  highestRoll,
  koProbability,
  lowestRoll,
  meanRoll,
  outspeeds,
  rangeOnOurReserve,
  stateWithReserve,
} from './rolePolicy'
import type { BattleSession } from './session'
import { aiDamageDepsFor, buildMoveAction, cloneSession } from './session'

/** The seven voluntary-switching purposes of decision 14, all implemented. */
export type TeamPurpose =
  | 'preserve'
  | 'sacrifice'
  | 'counter'
  | 'doubleSwitch'
  | 'entryAbility'
  | 'support'
  | 'ppLoop'

/** The team genes of decision 14: the purpose order (a permutation of
 * `TEAM_PURPOSES`, a GA gene), an on/off flag per purpose, the switch-in safety
 * threshold, the other-move KO risk, and the party slot the team protects. */
export interface TeamGenes {
  /** The order the purposes are checked in; a permutation of `TEAM_PURPOSES`. */
  purposeOrder: TeamPurpose[]
  /** One on/off gene per purpose. A false flag skips that purpose entirely. */
  purposeFlags: Record<TeamPurpose, boolean>
  /** Percent of the candidate's CURRENT HP the predicted move may remove and
   * still count as a safe switch-in. MODEL CHOICE: decision 14's default 20
   * (negligible loss; GA values 10 / 20 / 30), not a game fact. */
  switchInSafety: number
  /** Probability threshold at which any other usable opponent move KOs the
   * candidate and refuses the switch-in. MODEL CHOICE: decision 14's default
   * 0.15 (GA values 0.05 / 0.15 / 0.30). */
  otherMoveKoRisk: number
  /** One real number per party slot, indexed by party slot: the sacrifice
   * priority (random-key encoding, so any real values give a valid order).
   * LOWER is sacrificed first, ties broken by lower slot. The slot ranked
   * highest is the team's preserve member. MODEL CHOICE (owner, 2026-12-03):
   * the default is slot order. */
  sacrificePriority: number[]
  /** When false, the sacrifice purpose does not fire if every designated-counter
   * candidate fails its own predicted move (neither survives nor outspeeds it).
   * undefined = true. MODEL CHOICE, not a game fact. */
  sacrificeFallback?: boolean
  /** When false, entryAbility may switch in the preserve member. undefined = true. */
  entryAbilitySkipsPreserve?: boolean
}

// Deterministic probe seeds: the layer is a pure function of the position.
// 0 matches rolePolicy.ts's PREDICTION_SEED / SPEED_PROBE_SEED.
export const PREDICTION_SEED = 0
export const SPEED_PROBE_SEED = 0

// ---------------------------------------------------------------------------
// Bench primitives
// ---------------------------------------------------------------------------

/** The living, non-active party slots on our side (side 0). In singles there is
 * exactly one active party index; the set form keeps the filter honest if a
 * caller ever passes a doubles state. Only SIDE 0 battlers may mark a slot
 * active: the opponent's party has its own indexes, and reading them here would
 * hide our slot 0 whenever their active mon sits in their slot 0 while ours is
 * some other slot. */
export function livingBenchSlots(session: BattleSession): number[] {
  const party = session.state.sides[0].party
  const active = new Set<number>()
  for (const battler of session.state.battlers) {
    if (battler && (battler.id & 1) === 0) active.add(battler.partyIndex)
  }
  const slots: number[] = []
  for (let slot = 0; slot < party.length; slot++) {
    const mon = party[slot]
    if (mon && mon.speciesId !== null && mon.hp > 0 && !active.has(slot)) slots.push(slot)
  }
  return slots
}

/** The sacrifice ranking key of a party slot: LOWER is sacrificed first, ties
 * broken by lower slot. `sacrificePriority` is a random-key encoding, so a
 * missing entry falls back to the slot index. */
function sacrificeKey(slot: number, genes: TeamGenes): [number, number] {
  return [genes.sacrificePriority[slot] ?? slot, slot]
}

/** Orders two party slots by sacrifice rank: negative when `a` is sacrificed
 * before `b`. One comparator, used for the fodder pick and the preserve member
 * alike. */
export function compareSacrificeRank(a: number, b: number, genes: TeamGenes): number {
  const ka = sacrificeKey(a, genes)
  const kb = sacrificeKey(b, genes)
  if (ka[0] !== kb[0]) return ka[0] - kb[0]
  return ka[1] - kb[1]
}

/** The party slot ranked HIGHEST by `compareSacrificeRank` among entries that
 * hold a species, fainted or not: the preserve member. Null when the party has
 * no species at all. */
export function preserveSlotFor(session: BattleSession, genes: TeamGenes): number | null {
  const party = session.state.sides[0].party
  let best: number | null = null
  for (let slot = 0; slot < party.length; slot++) {
    const mon = party[slot]
    if (!mon || mon.speciesId === null) continue
    if (best === null || compareSacrificeRank(best, slot, genes) < 0) best = slot
  }
  return best
}

export function theirActiveHp(session: BattleSession): number {
  return session.state.battlers[1]?.mon.hp ?? 0
}

/** The reserve's damage ranges onto THEIR active mon: the substituted attacker
 * route (`stateWithReserve` at battler 0, then `aiDamageRolls` 0 -> 1), the same
 * call shape `rangeAgainstTheirReserve` uses for their reserve at
 * rolePolicy.ts:222-233. Each value is the best over the reserve's usable moves
 * -- the largest WORST roll for `lowest` and the largest MEAN for `mean`, which
 * may come from two different moves. The counter rule asks a floor question of
 * one and a mean question of the other, so taking both from a single "best"
 * move would hide a mon that threatens through a different move; the two stay
 * separate so the replacement score keeps its mean ranking (the design spec
 * ranks by raw mean). Not accuracy-weighted. */
export function bestReserveMove(session: BattleSession, slot: number): { lowest: number; mean: number } | null {
  const reserve = session.state.sides[0].party[slot]
  if (!reserve || reserve.speciesId === null) return null
  const state = stateWithReserve(session.state, 0, reserve, slot)
  const deps = aiDamageDepsFor(session.data, state, session.inverseBattle)
  let lowest: number | null = null
  let mean: number | null = null
  for (let i = 0; i < reserve.moves.length; i++) {
    const moveId = reserve.moves[i]
    const pp = reserve.pp[i]
    if (!moveId || !(pp > 0)) continue
    const range = aiDamageRolls(state, moveId, 0, 1, deps)
    if (!range || range.isImmune) continue
    const moveLow = lowestRoll(range)
    const moveMean = meanRoll(range)
    if (lowest === null || moveLow > lowest) lowest = moveLow
    if (mean === null || moveMean > mean) mean = moveMean
  }
  if (lowest === null || mean === null) return null
  return { lowest, mean }
}

/** Whether the bench candidate would move before their active mon. `outspeeds`
 * (rolePolicy.ts:339) needs the ACTIVE mon's ChosenAction and a reserve has
 * none, so this compares the two comparable speeds with the chosen move
 * ignored -- which is what `RecalculateMoveOrder` does at a switch-in
 * (`GetFastestBattler(ignoreChosenMove = TRUE)`, battle_main.c:4551-4566, called
 * for switch-in abilities at battle_main.c:3361). With the move ignored the
 * priority bits are neutral while Trick Room, paralysis, items and abilities
 * still apply (turnOrder.ts:486-550). `stateWithReserve` supplies the candidate
 * as battler 0 and `cloneSession` rebuilds the deps around that state
 * (session.ts:511-518), so no field is invented and the real session's RNG is
 * untouched. A speed tie returns false (the tie is an RNG draw the game makes,
 * and a tie-break only needs a stable answer). */
export function benchOutspeedsTheirActive(session: BattleSession, slot: number): boolean {
  const reserve = session.state.sides[0].party[slot]
  if (!reserve || reserve.speciesId === null) return false
  const substituted = stateWithReserve(session.state, 0, reserve, slot)
  const probe = cloneSession({ ...session, state: substituted }, SPEED_PROBE_SEED)
  const ctx = buildTurnOrderContext(probe.state, probe.turnDeps)
  const ours = getMoveSpeed(probe.state, 0, null, true, ctx, probe.data.statStageRatios).comparable
  const theirs = getMoveSpeed(probe.state, 1, null, true, ctx, probe.data.statStageRatios).comparable
  return ours > theirs
}

/** Whether the bench candidate has SOME ONE move that outspeeds their predicted
 * action with heavy damage (battle_main.c:4386 GetWhoStrikesFirst, priority from
 * battle_main.c:4257 GetMovePriority). Unlike the switch-in ability ordering of
 * battle_main.c:4551-4566, the counter turn's order includes move priority. */
export function benchFastHeavy(
  session: BattleSession,
  slot: number,
  theirHp: number,
  theirAction: ChosenAction | null,
): boolean {
  const reserve = session.state.sides[0].party[slot]
  if (!reserve || reserve.speciesId === null) return false
  const substituted = stateWithReserve(session.state, 0, reserve, slot)
  const probe = cloneSession({ ...session, state: substituted }, SPEED_PROBE_SEED)
  const moves = evaluateMoves(probe, null).filter(
    (info) => info.range !== null && !info.range.isImmune,
  )
  return moves.some(
    (info) =>
      2 * meanRoll(info.range!) >= theirHp &&
      outspeeds(probe, info.choice.action, theirAction),
  )
}

/** Whether the bench candidate has at least one damaging, non-immune move that
 * acts before EVERY predicted opponent move. MODEL CHOICE (policy, not a game
 * fact): the switch-in counter turn cares about the order the predicted moves
 * really produce, so each predicted move becomes a real ChosenAction
 * (`buildMoveAction`, battler 1) and `outspeeds` reads the sim's own
 * getWhoStrikesFirst -- priority and its ability bonuses included
 * (battle_main.c:4257-4292, :4386-4398), unlike a raw-Speed comparison. The
 * substitute state puts the reserve in as battler 0. With no predicted move,
 * `scoreBench` keeps `benchOutspeedsTheirActive`'s raw-speed answer. */
function benchOutspeedsPredicted(
  session: BattleSession,
  slot: number,
  predictedMoveIds: readonly string[],
): boolean {
  const reserve = session.state.sides[0].party[slot]
  if (!reserve || reserve.speciesId === null) return false
  const substituted = stateWithReserve(session.state, 0, reserve, slot)
  const probe = cloneSession({ ...session, state: substituted }, SPEED_PROBE_SEED)
  const theirActions = predictedMoveIds.map((moveId) =>
    buildMoveAction(probe.state, probe.data, 1, moveId, probe.turnDeps.damage),
  )
  const moves = evaluateMoves(probe, null).filter(
    (info) => info.range !== null && !info.range.isImmune,
  )
  return moves.some((info) =>
    theirActions.every((theirAction) => outspeeds(probe, info.choice.action, theirAction)),
  )
}

/** The predicted AI moves of a 3-sample `predictAi`, in sample order, deduped.
 * The replacement makes one prediction PER CANDIDATE, with the candidate sent
 * in as battler 0 (`stateWithReserve`), because the AI picks its move for its
 * target (decision 14: "a fresh 3-sample prediction against each candidate").
 * Each candidate is then scored against the WORST of its own predicted moves
 * (the maximum incoming roll): the three samples disagree about the move, so
 * all the evidence is kept instead of picking one sample. MODEL CHOICE (sample
 * folding only). */
function predictedMoveIds(predictions: AiPrediction[]): string[] {
  const ids: string[] = []
  for (const sample of predictions) {
    const action = sample.action
    if (!action || action.action !== 'USE_MOVE') continue
    const moveId = action.chosenMove?.id ?? action.moveToBeUsed?.id ?? null
    if (moveId && !ids.includes(moveId)) ids.push(moveId)
  }
  return ids
}

/** The AI's predicted move ids against a specific bench candidate. The AI
 * chooses its move FOR ITS TARGET, so the prediction has to be made with the
 * candidate standing in at battler 0 (`stateWithReserve`). `predictAi` clones
 * the session it is handed, so neither the real state nor its RNG moves.
 *
 * gAbsentBattlerFlags can hold bit 0 when this runs -- in DOUBLES only:
 * battleFormat.ts:342/346 marks a lead that starts fainted absent, and
 * switchIn.ts:324 marks a battler that fainted with no reserve, while
 * hasNoMonsToSwitch is FALSE outside BATTLE_TYPE_DOUBLE (:3611) so singles
 * never sets it. The candidate IS the live battler 0 in this copy, so the
 * stale bit must not survive into the AI's target scan (IsBattlerAlive,
 * battle_util.c:6685-6694). Cleared on the copy only. A missing reserve
 * returns no predicted moves, like the loop that skips it. */
export function predictedAgainstCandidate(session: BattleSession, state: BattleState, slot: number): string[] {
  const reserve = state.sides[0].party[slot]
  if (!reserve || reserve.speciesId === null) return []
  const substituted = stateWithReserve(state, 0, reserve, slot)
  const candidateState: BattleState =
    (substituted.absentBattlerFlags & (1 << 0)) === 0
      ? substituted
      : { ...substituted, absentBattlerFlags: substituted.absentBattlerFlags & ~(1 << 0) }
  return predictedMoveIds(
    predictAi({ ...session, state: candidateState }, SAMPLE_COUNT, PREDICTION_SEED),
  )
}

/** One bench candidate's matchup numbers. The incoming fraction is of the
 * candidate's CURRENT HP; the offense fraction is of their active mon's current
 * HP. */
export interface BenchScore {
  slot: number
  incomingFraction: number
  /** The largest worst roll over the candidate's usable moves (possibly a
   * different move from the mean below); the counter rule's "KO in two"
   * input. */
  lowestRoll: number
  /** The largest mean roll over the candidate's usable moves; the counter
   * rule's "heavy damage" input and the replacement score's offense term. */
  meanRoll: number
  outspeeds: boolean
  /** True when the predicted move removes at most `switchInSafety`% of the
   * candidate's current HP, or when there is no prediction at all. */
  acceptable: boolean
  /** (b) - (a) of decision 14's replacement rule. */
  score: number
}

export function scoreBench(
  session: BattleSession,
  slot: number,
  predictedMoveIds: readonly string[],
  switchInSafety: number,
): BenchScore | null {
  const reserve = session.state.sides[0].party[slot]
  if (!reserve || reserve.speciesId === null || reserve.hp <= 0) return null
  let incomingHigh = 0
  for (const moveId of predictedMoveIds) {
    const range: AiDamageRolls | null = rangeOnOurReserve(session, moveId, slot)
    if (range && !range.isImmune) incomingHigh = Math.max(incomingHigh, highestRoll(range))
  }
  const incomingFraction = incomingHigh / reserve.hp
  const offense = bestReserveMove(session, slot)
  const theirHp = theirActiveHp(session)
  const offenseFraction = offense && theirHp > 0 ? offense.mean / theirHp : 0
  return {
    slot,
    incomingFraction,
    lowestRoll: offense?.lowest ?? 0,
    meanRoll: offense?.mean ?? 0,
    outspeeds:
      predictedMoveIds.length > 0
        ? benchOutspeedsPredicted(session, slot, predictedMoveIds)
        : benchOutspeedsTheirActive(session, slot),
    acceptable: predictedMoveIds.length === 0 || incomingFraction * 100 <= switchInSafety,
    score: offenseFraction - incomingFraction,
  }
}

/** Higher score wins; speed breaks a tie, then the lower party index. */
export function betterBench(a: BenchScore, b: BenchScore): boolean {
  if (a.score !== b.score) return a.score > b.score
  if (a.outspeeds !== b.outspeeds) return a.outspeeds
  return a.slot < b.slot
}

export function pickBestBench(pool: BenchScore[]): BenchScore | null {
  let best: BenchScore | null = null
  for (const candidate of pool) {
    if (best === null || betterBench(candidate, best)) best = candidate
  }
  return best
}

/** Their active mon's moves that still have PP and therefore can be forced. */
export function theirUsableMoves(session: BattleSession): string[] {
  const their = session.state.battlers[1]
  if (!their) return []
  const moves: string[] = []
  for (let i = 0; i < their.mon.moves.length; i++) {
    const moveId = their.mon.moves[i]
    const pp = their.mon.pp[i]
    if (moveId && pp > 0) moves.push(moveId)
  }
  return moves
}

/**
 * Switch-in rule for counter, entryAbility, support:
 * (a) the predicted move costs it at most `switchInSafety`% of its CURRENT HP
 *     (scoreBench `acceptable`).
 * (b) NO move their active mon has with PP left (`theirUsableMoves(session)`)
 *     KOs the candidate with probability >= `genes.otherMoveKoRisk`.
 */
export function acceptableSwitchIn(
  session: BattleSession,
  slot: number,
  predictedMoveIds: readonly string[],
  genes: TeamGenes,
): BenchScore | null {
  const scored = scoreBench(session, slot, predictedMoveIds, genes.switchInSafety)
  if (!scored || !scored.acceptable) return null
  const reserve = session.state.sides[0].party[slot]
  if (!reserve || reserve.hp <= 0) return null
  for (const moveId of theirUsableMoves(session)) {
    const range = rangeOnOurReserve(session, moveId, slot)
    const prob = koProbability(damageDistribution(range), reserve.hp)
    if (prob >= genes.otherMoveKoRisk) return null
  }
  return scored
}
