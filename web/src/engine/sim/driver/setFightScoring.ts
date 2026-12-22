// Fight-scoring core for the set builder, split out of setBuilder.ts to keep
// that file within its line budget.

import { STATUS1_NONE } from '../constants'
import { createRandomSource } from '../rng'
import type { SimPartyMon } from '../state'
import { buildPlayerParty, type PlayerMonSpec } from './buildParty'
import { applyEntryHazardHp } from './entryHazardHp'
import { fightSpecFor, type FightSpec } from './fightSpec'
import { levelCapForTrainer } from './fights'
import type { SimDataBundle, TrainerData } from './loadSimData'
import { accuracyBridgeDepsFor } from './setFightAccuracy'
import { buildFoeWithOptionalMega, scoreFoeWithState } from './setFoeScoring'
import { createSession, type BattleSession } from './session'

export { accuracyBridgeDepsFor }
export { scoreFoeWithState, buildFoeWithOptionalMega, applyModifierToState, moveRateFactor } from './setFoeScoring'

export interface MoveFoeMatchup { minPct: number; maxPct: number; priority?: number }
export interface FoeMatchupEntry {
  outspeeds: boolean
  moves: Record<string, MoveFoeMatchup>
  /** True when the foe's best minimum roll knocks out our battler 0 in one hit
   * (ignoring Focus Sash / Sturdy at full HP). Optional so hand-built entries
   * without the measurement score exactly as before. */
  foeOhkosUs?: boolean
  /** True when the foe survives one hit from full HP (ITEM_FOCUS_SASH or
   * ABILITY_STURDY). Optional so hand-built entries score as before. */
  foeHangsOn?: boolean
  foeHitsToKoUs?: number
}

export interface FightContext {
  trainerId: string
  levelCap: number
  fightSpec: FightSpec
  trainer: TrainerData
  playerStatus1?: number
  playerEntersOnHazards?: boolean
}

export interface TableModifier {
  weatherBit: number | null
  statBoosts: ReadonlyMap<number, number>
}

export const EMPTY_MODIFIER: TableModifier = {
  weatherBit: null,
  statBoosts: new Map(),
}

/**
 * One-foe table score:
 * `10 * (2HKO'd) + 4 * (OHKO'd) + min(bestMaxPct, 100) / 100
 *  + 2 * (outspeed-and-OHKO'd) + 2 * (priority finisher against a faster
 *  Sash/Sturdy foe) - (3 if foeHitsToKoUs is 1, 1 if 2, else 0; undefined = 3 if foeOhkosUs)`.
 */
export function oneFoeTableScore(
  foe: FoeMatchupEntry,
  moveIds: readonly (string | null)[],
): number {
  let bestMinPct = 0
  let bestMaxPct = 0
  let hasPriorityHit = false
  for (const moveId of moveIds) {
    if (!moveId) continue
    const matchup = foe.moves[moveId]
    if (!matchup) continue
    if (matchup.minPct > bestMinPct) bestMinPct = matchup.minPct
    if (matchup.maxPct > bestMaxPct) bestMaxPct = matchup.maxPct
    if ((matchup.priority ?? 0) > 0 && matchup.minPct > 0) hasPriorityHit = true
  }
  const twoHko = bestMinPct >= 50 ? 1 : 0
  const ohko = bestMinPct >= 100 ? 1 : 0
  const outspeedOhko = foe.outspeeds && bestMinPct >= 100 ? 1 : 0
  const priorityFinisher = foe.foeHangsOn === true && !foe.outspeeds && hasPriorityHit ? 1 : 0
  const foeOhkoPenalty = foe.foeHitsToKoUs === undefined ? (foe.foeOhkosUs === true ? 3 : 0) : foe.foeHitsToKoUs === 1 ? 3 : foe.foeHitsToKoUs === 2 ? 1 : 0
  return 10 * twoHko + 4 * ohko + Math.min(bestMaxPct, 100) / 100 + 2 * outspeedOhko
    + 2 * priorityFinisher - foeOhkoPenalty
}

/** Table score of a move set against one fight (sum of one-foe scores). */
export function fightTableScore(
  foes: readonly FoeMatchupEntry[],
  moveIds: readonly (string | null)[],
): number {
  let total = 0
  for (const foe of foes) {
    total += oneFoeTableScore(foe, moveIds)
  }
  return total
}

export interface SpecFightSetup {
  fight: FightContext
  party: SimPartyMon[]
  session: BattleSession
}

/**
 * Builds the session a matchup table scores against. The set builder skips the
 * battle-start pass (`skipBattleStartPass: true`) so the foe lead's entry weather or
 * terrain does not leak into every table entry; only the fight's own
 * `startFieldEffects`/`battleEvents` remain on the field.
 */
export function setupSpecFight(
  data: SimDataBundle,
  fight: FightContext,
  spec: PlayerMonSpec,
  skipBattleStartPass: boolean,
): SpecFightSetup {
  const party = buildPlayerParty([spec], fight.levelCap, data, { levelCap: fight.levelCap })
  if (fight.playerStatus1 !== undefined && fight.playerStatus1 !== STATUS1_NONE) party[0]!.status1 = fight.playerStatus1
  const session = createSession({
    data,
    playerParty: party,
    opponentTrainer: fight.trainer,
    tier: 'elite',
    leadIndex: 0,
    rng: createRandomSource(0),
    format: fight.fightSpec.format,
    inverseBattle: fight.fightSpec.inverseBattle,
    battleEvents: fight.fightSpec.battleEvents,
    startFieldEffects: fight.fightSpec.startFieldEffects,
    skipBattleStartPass,
  })
  if (fight.playerEntersOnHazards) applyEntryHazardHp(session, party)
  return { fight, party, session }
}

/** The session a spec's matchup table is scored against; exposed so a test can read
 * the field the table was built on. */
export function specFightSession(
  data: SimDataBundle,
  trainerId: string,
  spec: PlayerMonSpec,
  options?: { skipBattleStartPass?: boolean },
): BattleSession {
  return setupSpecFight(
    data,
    resolveFightContext(data, trainerId),
    spec,
    options?.skipBattleStartPass ?? false,
  ).session
}

/**
 * Builds the `FoeMatchupEntry[]` table for a single `PlayerMonSpec` against one
 * trainer, optionally with a weather bit written into `state.field.weather`
 * (`weatherDuration = 5`).
 */
export function scoreFoesForSpec(
  data: SimDataBundle,
  trainerId: string,
  spec: PlayerMonSpec,
  options?: { weatherBit?: number; skipBattleStartPass?: boolean },
): FoeMatchupEntry[] {
  const { fight, party, session } = setupSpecFight(
    data,
    resolveFightContext(data, trainerId),
    spec,
    options?.skipBattleStartPass ?? false,
  )
  const damagingMoves = spec.moves.filter((m): m is string => Boolean(m && isDamagingMove(data, m)))
  const modifier: TableModifier = options?.weatherBit !== undefined
    ? { weatherBit: options.weatherBit, statBoosts: new Map() }
    : EMPTY_MODIFIER
  const foeParty = session.state.sides[1].party
  const entries: FoeMatchupEntry[] = []
  for (let j = 0; j < foeParty.length; j++) {
    const s = buildFoeWithOptionalMega(data, session.state, party[0]!, foeParty[j]!, j, modifier)
    entries.push(scoreFoeWithState(data, s, fight.fightSpec.inverseBattle, damagingMoves))
  }
  return entries
}

export function isDamagingMove(data: SimDataBundle, moveId: string): boolean {
  const move = data.dataContext.move(moveId)
  return Boolean(move?.power && move.power > 1)
}

export function resolveFightContext(
  data: SimDataBundle,
  trainerId: string,
  levelCapOverride?: number,
): FightContext {
  let levelCap = levelCapOverride
  if (levelCap === undefined) {
    const capInfo = levelCapForTrainer(trainerId)
    if (!capInfo || !('cap' in capInfo)) throw new Error(`setBuilder: trainer ${trainerId} has no level cap`)
    levelCap = capInfo.cap
  }
  const fightSpec = fightSpecFor(data, trainerId)
  const trainer = data.trainersById.get(trainerId)
  if (!trainer) {
    throw new Error(`setBuilder: unknown trainer ${trainerId}`)
  }
  return {
    trainerId,
    levelCap,
    fightSpec,
    trainer,
  }
}
