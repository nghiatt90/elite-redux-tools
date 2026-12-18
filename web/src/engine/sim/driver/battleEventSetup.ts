// Helper to filter and setup battle events from encounters.json data.

import type { EncounterBattleEvent } from './loadSimData'

export interface EventsForFightResult extends Array<EncounterBattleEvent> {
  events: EncounterBattleEvent[]
  skippedGuards: string[]
}

export interface EventsForFightOptions {
  /** Flag constants known to be set when the fight starts. */
  flags?: ReadonlySet<string>
  /** Value of VAR_RESULT for `var(VAR_RESULT) < N` guards; defaults to defeated.size. */
  defeatedCount?: number
}

export type BattleEventGuardDecision = 'include' | 'exclude' | 'unsupported'

const DEFEATED_GUARD_RE = /^!defeated\(([^)]+)\)$/
const DEFEATED_COUNT_GUARD_RE = /^var\(VAR_RESULT\) < (\d+)$/
const UNSET_FLAG_GUARD_RE = /^!\(flag\(([^)]+)\)\)$/

/** Evaluates one Poryscript guard against the fight's start state.
 * - null: always on.
 * - `!defeated(TRAINER_X)`: on unless X is in `defeated`.
 * - `var(VAR_RESULT) < N`: on when the defeated count is below N (zero
 *   optional trainers beaten means VAR_RESULT = 0, so every row is on).
 * - `!(flag(FLAG_X))`: on unless `flags` contains FLAG_X.
 * Any other expression is unsupported and reported in skippedGuards. */
export function battleEventGuard(
  guard: string | null,
  defeated: ReadonlySet<string>,
  options?: EventsForFightOptions,
): BattleEventGuardDecision {
  if (guard === null) return 'include'
  const defeatedMatch = DEFEATED_GUARD_RE.exec(guard)
  if (defeatedMatch) {
    return defeated.has(defeatedMatch[1]!) ? 'exclude' : 'include'
  }
  const countMatch = DEFEATED_COUNT_GUARD_RE.exec(guard)
  if (countMatch) {
    const count = options?.defeatedCount ?? defeated.size
    return count < Number(countMatch[1]!) ? 'include' : 'exclude'
  }
  const flagMatch = UNSET_FLAG_GUARD_RE.exec(guard)
  if (flagMatch) {
    return options?.flags?.has(flagMatch[1]!) ? 'exclude' : 'include'
  }
  return 'unsupported'
}

/**
 * Filters registered battle events for mapName based on defeated trainers.
 * Rows whose guard is null, `!defeated(TRAINER_X)` with X not in defeated,
 * `var(VAR_RESULT) < N` with the defeated count below N, or
 * `!(flag(FLAG_X))` with FLAG_X unset are included.
 * Any other guard expression is skipped and recorded in skippedGuards.
 */
export function eventsForFight(
  encounters: { battleEvents?: EncounterBattleEvent[] } | readonly EncounterBattleEvent[],
  mapName: string,
  defeated: ReadonlySet<string>,
  options?: EventsForFightOptions,
): EventsForFightResult {
  const rows: readonly EncounterBattleEvent[] = Array.isArray(encounters)
    ? (encounters as readonly EncounterBattleEvent[])
    : ((encounters as { battleEvents?: EncounterBattleEvent[] }).battleEvents ?? [])

  const events: EncounterBattleEvent[] = []
  const skippedGuards: string[] = []

  for (const row of rows) {
    if (row.map !== mapName) continue
    const decision = battleEventGuard(row.guard, defeated, options)
    if (decision === 'include') {
      events.push(row)
    } else if (decision === 'unsupported') {
      skippedGuards.push(row.guard!)
    }
  }

  const result = [...events] as EventsForFightResult
  result.events = events
  result.skippedGuards = skippedGuards
  return result
}

/** Extra events followed by the fight spec's events not already present. */
export function mergeBattleEvents(
  battleEvents: Array<{ event: string; data0: number | null; data1: number | null }> | undefined,
  specEvents: Array<{ event: string; data0: number | null; data1: number | null }> | undefined,
): Array<{ event: string; data0: number | null; data1: number | null }> | undefined {
  if (!battleEvents && (!specEvents || specEvents.length === 0)) return undefined
  const base = battleEvents ?? []
  const extra = (specEvents ?? []).filter(
    (e) => !base.some((b) => b.event === e.event && b.data0 === e.data0 && b.data1 === e.data1),
  )
  return [...base, ...extra]
}
