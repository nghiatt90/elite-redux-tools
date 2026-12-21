// Lead-search bench order helper: which bench mons take a gym's opening statuses.
// Ports the C status-on-team rule (AffectNStatusOnTeamFromLastToFirst,
// src/battle_events.c:134-145) and the seven BATTLE_EVENT_LAST_* status
// dispatches (src/battle_events.c:254-281). Pure and headless: no React, no
// node:fs.

import {
  STATUS1_BLEED,
  STATUS1_BURN,
  STATUS1_FROSTBITE,
  STATUS1_NONE,
  STATUS1_PARALYSIS,
  STATUS1_POISON,
  STATUS1_SLEEP,
  STATUS1_TOXIC_POISON,
} from '../constants'
import type { FightSpec } from './fightSpec'

export interface StatusGroup {
  event: string
  status: number
  count: number
}

// src/battle_events.c:254-281: each LAST_* event passes its C status constant.
// BATTLE_EVENT_LAST_STAND and BATTLE_EVENT_LAST_STAND_STAGES are not statuses.
const STATUS_BY_EVENT: Record<string, number> = {
  BATTLE_EVENT_LAST_PARALYZED: STATUS1_PARALYSIS,
  BATTLE_EVENT_LAST_BURNED: STATUS1_BURN,
  BATTLE_EVENT_LAST_SLEEP: STATUS1_SLEEP,
  BATTLE_EVENT_LAST_FROSTBITE: STATUS1_FROSTBITE,
  BATTLE_EVENT_LAST_BLEED: STATUS1_BLEED,
  BATTLE_EVENT_LAST_POISONED: STATUS1_POISON,
  BATTLE_EVENT_LAST_TOXIC: STATUS1_TOXIC_POISON,
}

/** The fight's status-dealing events in registration order. data0 0 or null
 * means 1 (src/battle_events.c:136: `if (n == 0) n = 1;`). */
export function statusGroups(fightSpec: FightSpec): StatusGroup[] {
  const groups: StatusGroup[] = []
  for (const event of fightSpec.battleEvents) {
    const status = STATUS_BY_EVENT[event.event]
    if (status === undefined) continue
    const data0 = event.data0 ?? 0
    groups.push({
      event: event.event,
      status,
      count: data0 === 0 ? 1 : data0,
    })
  }
  return groups
}

/** The status each fixture slot starts with for a given lead. Mirrors
 * AffectNStatusOnTeamFromLastToFirst (src/battle_events.c:134-145): walk from
 * the last slot down, skip the lead and any slot that already has a status,
 * and let each event take the next `count` unstatused slots. */
export function benchStatusBySlot(
  fightSpec: FightSpec,
  teamSize: number,
  lead: number,
): number[] {
  const slots: number[] = Array.from({ length: teamSize }, () => STATUS1_NONE)
  for (const group of statusGroups(fightSpec)) {
    let remaining = group.count
    for (let i = teamSize - 1; i >= 0 && remaining > 0; i--) {
      if (i === lead || slots[i] !== STATUS1_NONE) continue
      slots[i] = group.status
      remaining--
    }
  }
  return slots
}

function combinations(pool: readonly number[], choose: number): number[][] {
  if (choose === 0) return [[]]
  const result: number[][] = []
  const current: number[] = []
  const walk = (start: number): void => {
    if (current.length === choose) {
      result.push([...current])
      return
    }
    for (let i = start; i <= pool.length - (choose - current.length); i++) {
      current.push(pool[i]!)
      walk(i + 1)
      current.pop()
    }
  }
  walk(0)
  return result
}

/** Every distinct way to assign the bench mons to the statuses
 * benchStatusBySlot puts on the slots, and to the untouched rest, as
 * permutations of fixture slots: `order[i]` is the original slot whose mon
 * moves to slot i. Orders that give every mon the same status count as one.
 * The current order (identity) is first; with no status event it is the only
 * entry. */
export function benchOrders(
  fightSpec: FightSpec,
  teamSize: number,
  lead: number,
): number[][] {
  const slotStatus = benchStatusBySlot(fightSpec, teamSize, lead)
  const benchSlots: number[] = []
  for (let i = 0; i < teamSize; i++) {
    if (i !== lead) benchSlots.push(i)
  }

  // Slots that end with the same status are interchangeable for the purpose
  // of "every mon gets the same status", so group slots by status value.
  const slotsByStatus = new Map<number, number[]>()
  for (const slot of benchSlots) {
    const status = slotStatus[slot] ?? STATUS1_NONE
    const group = slotsByStatus.get(status)
    if (group) group.push(slot)
    else slotsByStatus.set(status, [slot])
  }
  const groups = [...slotsByStatus.values()]

  const orders: number[][] = []
  const order: number[] = Array.from({ length: teamSize }, () => -1)
  order[lead] = lead

  const assign = (groupIndex: number, remaining: number[]): void => {
    if (groupIndex >= groups.length) {
      orders.push([...order])
      return
    }
    const slots = groups[groupIndex]!
    for (const chosen of combinations(remaining, slots.length)) {
      const chosenSet = new Set(chosen)
      const nextRemaining = remaining.filter((old) => !chosenSet.has(old))
      for (let k = 0; k < slots.length; k++) {
        order[slots[k]!] = chosen[k]!
      }
      assign(groupIndex + 1, nextRemaining)
    }
  }
  assign(0, [...benchSlots])

  // The identity mapping is the current team order; keep it first.
  const identityIndex = orders.findIndex((candidate) =>
    candidate.every((slot, index) => slot === index),
  )
  if (identityIndex > 0) {
    const [identity] = orders.splice(identityIndex, 1)
    orders.unshift(identity!)
  }
  return orders
}
