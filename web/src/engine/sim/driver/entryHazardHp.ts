// Entry-hazard HP for the set builder's bench slots. Runs the simulator's own
// applySwitchInHazards (hazards.ts, the VARIOUS_DO_HAZARD_DAMAGE port,
// battle_script_commands.c:8711-8836) on battler 0 and writes only hp back.

import { applySwitchInHazards } from '../hazards'
import type { SimPartyMon } from '../state'
import type { FightSpec } from './fightSpec'
import type { SimDataBundle } from './loadSimData'
import type { BattleSession } from './session'

const ENTRY_HAZARD_EVENTS = new Set(['BATTLE_EVENT_SPIKES', 'BATTLE_EVENT_STEALTH_ROCK'])

/** Applies the session's entry hazards to battler 0 and writes the resulting hp
 * back to `party[0].hp`, never below 1. Status and stat changes are not copied:
 * no gym in the data lays Toxic Spikes or a working Sticky Web. */
export function applyEntryHazardHp(session: BattleSession, party: SimPartyMon[]): void {
  const mon = party[0]
  if (!mon) return
  applySwitchInHazards(session.state, 0, session.turnDeps, [])
  const hp = session.state.battlers[0]?.mon.hp
  if (hp !== undefined) mon.hp = Math.max(1, hp)
}

/** A copy of `mon` holding `itemId` at the HP it enters with. Heavy-Duty Boots
 * skip entry hazards (IsBattlerAffectedByHazards, battle_util.c:8522-8530;
 * hazards.ts:128), so they score at full HP; every other item at the reduced hp. */
export function monWithItemAtEntryHp(
  data: SimDataBundle,
  mon: SimPartyMon,
  itemId: string,
): SimPartyMon {
  const boots = data.dataContext.item(itemId)?.resolvedHoldEffect === 'HOLD_EFFECT_HEAVY_DUTY_BOOTS'
  return { ...mon, itemId, hp: boots ? mon.maxHp : mon.hp }
}

/** Per-slot entry-hazard flags for a fixture fight, or null when its battle
 * events lay neither Spikes nor Stealth Rock. Every slot except the lead enters
 * on the hazards. */
export function slotEntersOnHazardsFor(
  fightSpec: FightSpec,
  teamSize: number,
  lead: number,
): boolean[] | null {
  if (!fightSpec.battleEvents.some((event) => ENTRY_HAZARD_EVENTS.has(event.event))) return null
  return Array.from({ length: teamSize }, (_, slot) => slot !== lead)
}
