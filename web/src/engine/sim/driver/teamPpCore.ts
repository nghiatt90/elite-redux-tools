import { doesBattlerHaveAbilityShield } from '../ai/aiAbilityHelpers'
import { aiDamageRolls } from '../ai/aiCalcDamage'
import {
  SIDE_STATUS_SAFEGUARD,
  STATUS1_ANY,
  STATUS1_BURN,
  STATUS1_PARALYSIS,
  STATUS1_POISON_ANY,
  STATUS3_GASTRO_ACID,
  STATUS_FIELD_TERRAIN_PERMANENT,
  STATUS_FIELD_TOXIC_TERRAIN,
  WEATHER_FOG_ANY,
  hasFlag,
} from '../constants'
import { isAbilityOnField, toxicTerrainDamage } from '../fieldEndTurn'
import { applySwitchInHazards } from '../hazards'
import { isBattlerWeatherAffected } from '../statBuffs'
import { canBeBurned, canBeParalyzed, canBleed, canGetFrostbite, withMyceliumMightMarker } from '../statusEffects'
import { blocksStatusMove } from '../turn'
import type { PlayerChoice } from './expectimax'
import {
  highestRoll,
  rangeOnOurReserve,
  stateWithReserve,
  statusMoveWorks,
  switchChoice,
  type PredictionView,
} from './rolePolicy'
import { aiDamageDepsFor, cloneSession, type BattleSession } from './session'
import { livingBenchSlots, theirUsableMoves } from './teamBench'

// The PP loop's switch-in probe seed: its clone takes hazard damage and Toxic
// Terrain chip, never the real session or its RNG.
const PP_LOOP_PROBE_SEED = 0

// ---------------------------------------------------------------------------
// PP loop bookkeeping
// ---------------------------------------------------------------------------

/** MODEL CHOICE: "little or nothing" is 25% of our current HP -- a threshold the
 * player chose, not a game fact. */
export const PP_LOOP_LITTLE_PCT = 25

/** Decision 14's stop rule: both sides have switched every turn for 4 turns with
 * no HP or PP change on either side, then the loop stops. */
export const PP_LOOP_STALL_LIMIT = 4

/** One `policy` call's position, enough to tell a stalled turn from a real one. */
export interface PpLoopSnapshot {
  turn: number
  ourPartyIndex: number
  theirPartyIndex: number
  ourHp: number
  theirHp: number
  ourPp: number
  theirPp: number
}

/** Summed HP and PP of one side's party. For a slot that is active this reads
 * the BATTLE mon, not the party copy: the party copy's HP is not kept in sync
 * mid-turn (switchIn.ts:251 `syncPartyHp` is what writes it back), while the
 * battler's mon is the live value. */
function sideHpAndPp(session: BattleSession, side: 0 | 1): { hp: number; pp: number } {
  const party = session.state.sides[side].party
  let hp = 0
  let pp = 0
  for (let slot = 0; slot < party.length; slot++) {
    const mon = party[slot]
    if (!mon || mon.speciesId === null) continue
    const active = session.state.battlers.find(
      (battler) => battler !== null && (battler.id & 1) === side && battler.partyIndex === slot,
    )
    const source = active ? active.mon : mon
    hp += source.hp
    for (const value of source.pp) pp += value
  }
  return { hp, pp }
}

export function ppLoopSnapshot(session: BattleSession, turn: number): PpLoopSnapshot {
  const ourTotals = sideHpAndPp(session, 0)
  const theirTotals = sideHpAndPp(session, 1)
  return {
    turn,
    ourPartyIndex: session.state.battlers[0]?.partyIndex ?? -1,
    theirPartyIndex: session.state.battlers[1]?.partyIndex ?? -1,
    ourHp: ourTotals.hp,
    theirHp: theirTotals.hp,
    ourPp: ourTotals.pp,
    theirPp: theirTotals.pp,
  }
}

interface PpLoopIncoming {
  /** The largest highest-roll among their usable moves onto this mon, plus the
   * bench candidate's switch-in HP cost (0 for the active mon). */
  highest: number
  /** The mon's current HP. */
  hp: number
}

/** `probe` with `STATUS3_GASTRO_ACID` added to battler 0's statuses3: the state
 * Gastro Acid leaves behind before it poisons (Cmd_setgastroacid,
 * battle_script_commands.c:11831-11838). A copy of the battler and of the
 * battlers array -- the session's own state is never mutated. */
function withGastroAcid(probe: BattleSession): BattleSession {
  const battlers = probe.state.battlers.slice()
  const target = battlers[0]
  if (!target) return probe
  battlers[0] = { ...target, statuses3: target.statuses3 | STATUS3_GASTRO_ACID }
  return { ...probe, state: { ...probe.state, battlers } }
}

/** Whether their `moveId` can land a non-volatile status on our mon in `slot`
 * (the active mon, or a bench slot placed at battler 0 by `stateWithReserve`).
 * Such a foe does NOT qualify for the PP loop: `aiDamageRolls` is null for a
 * power-0 move, so every switch-in would take the status and the drain would
 * never become free. Battler 1 is the attacker and battler 0 the target.
 * Deliberately not covered: Bestow only psycho-shifts onto an ALREADY statused
 * target (battle_scripts_1.s:1392-1396, 1403-1405), so it never statuses a
 * clean mon; Toxic Spikes / Caltrops lay a field hazard rather than statusing
 * the move's target; and protecting moves that status on contact need us to
 * attack. Yawn is not a threat in a loop that switches every turn: setyawn only
 * sets STATUS3_YAWN_TURN(2) (battle_script_commands.c:11852), the sleep lands
 * on the SECOND end of turn (battle_util.c:2839-2842), and every switch except
 * Baton Pass clears gStatuses3 (battle_main.c:2834-2840; Baton Pass keeps only
 * the listed bits, YAWN not among them, :2822-2824), so it never sleeps
 * anyone. Damaging moves are untouched -- their damage already counts. */
function statusLandsOnUs(
  session: BattleSession,
  moveId: string,
  slot: number | 'active',
): boolean {
  const move = session.data.dataContext.move(moveId)
  if (!move || move.split !== 'STATUS' || !move.effect) return false
  const probe: BattleSession =
    slot === 'active'
      ? session
      : { ...session, state: stateWithReserve(session.state, 0, session.state.sides[0].party[slot]!, slot) }
  const deps = aiDamageDepsFor(probe.data, probe.state, probe.inverseBattle)
  switch (move.effect) {
    case 'EFFECT_TOXIC':
    case 'EFFECT_POISON':
    case 'EFFECT_WILL_O_WISP':
    case 'EFFECT_PARALYZE':
    case 'EFFECT_PARALYZE_IGNORE_TYPE':
    case 'EFFECT_SLEEP':
      return statusMoveWorks(probe, moveId, move.effect, 1, 0)
    case 'EFFECT_TOXIC_THREAD':
      // setmoveeffect MOVE_EFFECT_POISON, battle_scripts_1.s:1727-1728.
      return statusMoveWorks(probe, moveId, 'EFFECT_POISON', 1, 0)
    case 'EFFECT_GASTRO_ACID': {
      // BattleScript_EffectGastroAcid, battle_scripts_1.s:2581-2596: the user's
      // setgastroacid suppresses our ability BEFORE the poison step, so an
      // ability immunity cannot protect. An Ability Shield is the one case the
      // suppression really does not happen (Cmd_setgastroacid); adding the flag
      // when already suppressed is idempotent.
      // attackcanceler precedes setgastroacid: an immunity (e.g. Good As Gold) blocks it.
      if (blocksStatusMove(probe.state, 1, 0, moveId, deps)) return false
      const target = probe.state.battlers[0]
      if (!target) return false
      const gateProbe = doesBattlerHaveAbilityShield(target, deps) ? probe : withGastroAcid(probe)
      return statusMoveWorks(gateProbe, moveId, 'EFFECT_POISON', 1, 0)
    }
    case 'EFFECT_SPECTRAL_FLAME': {
      // BattleScript_EffectSpectralFlame, battle_scripts_1.s:2933-2955: outside
      // fog it is Will-O-Wisp; in fog the USER's setgastroacid suppresses our
      // ability before the burn.
      if (!isBattlerWeatherAffected(probe.state, 1, WEATHER_FOG_ANY, deps)) {
        return statusMoveWorks(probe, moveId, 'EFFECT_WILL_O_WISP', 1, 0)
      }
      if (blocksStatusMove(probe.state, 1, 0, moveId, deps)) return false
      const target = probe.state.battlers[0]
      if (!target) return false
      const gateProbe = doesBattlerHaveAbilityShield(target, deps) ? probe : withGastroAcid(probe)
      return statusMoveWorks(gateProbe, moveId, 'EFFECT_WILL_O_WISP', 1, 0)
    }
    case 'EFFECT_BLEED':
      // CanBleed, battle_util.c:5106-5114; BattleScript_EffectBleed :3115-3124.
      return canBleed(withMyceliumMightMarker(probe.state, 1, deps), 0, 1, deps)
    case 'EFFECT_FROSTBITE':
      // CanGetFrostbite, battle_util.c:5096-5104; BattleScript_EffectFrostbite :3127-3137.
      return canGetFrostbite(withMyceliumMightMarker(probe.state, 1, deps), 0, 1, deps)
    case 'EFFECT_PSYCHO_SHIFT': {
      // BattleScript_EffectPsychoShift, battle_scripts_1.s:1461-1465: their mon
      // must have a status, ours none, and our side no Safeguard. Then
      // VARIOUS_PSYCHO_SHIFT (battle_script_commands.c:7641-7677) by their
      // status.
      const theirs = probe.state.battlers[1]?.mon.status1 ?? 0
      const ours = probe.state.battlers[0]?.mon.status1 ?? 0
      if ((theirs & STATUS1_ANY) === 0 || (ours & STATUS1_ANY) !== 0) return false
      if (hasFlag(probe.state.sides[0].statuses, SIDE_STATUS_SAFEGUARD)) return false
      const markedState = withMyceliumMightMarker(probe.state, 1, deps)
      if (hasFlag(theirs, STATUS1_PARALYSIS)) return canBeParalyzed(markedState, 1, 0, deps)
      // The C really calls CanBeParalyzed for poison and toxic too (:7653), not
      // a poison predicate; keep it.
      if (hasFlag(theirs, STATUS1_POISON_ANY)) return canBeParalyzed(markedState, 1, 0, deps)
      if (hasFlag(theirs, STATUS1_BURN)) return canBeBurned(markedState, 0, 1, deps)
      // Sleep, frostbite and bleed are copied whatever the predicate says (:7671-7679).
      return true
    }
    default:
      return false
  }
}

/** The HP a bench candidate pays to enter, or null when the entry would status
 * it. Both are read off one clone of the session with the candidate standing in
 * as battler 0 (`stateWithReserve` + `cloneSession`, the same probe shape
 * `entryProbeFor` / `ruleSupport` use); the real session and its RNG are never
 * touched.
 *
 * Hazards: `applySwitchInHazards` is the sim's own port of
 * VARIOUS_DO_HAZARD_DAMAGE (battle_script_commands.c:8711-8836) and already
 * knows Spikes, Stealth Rock, Toxic Spikes, Hot Coals and Caltrops, so the cost
 * is what the probe's HP lost, not a re-derivation. `probe.turnDeps` supplies
 * the `HazardDeps` surface (grounding, dataContext, hazardTypes). A move range
 * of 0 or an immunity does not waive this: entering still costs HP.
 *
 * Toxic Terrain: the ENDTURN_TOXIC_TERRAIN chip (battle_util.c:2124-2146,
 * maxHP/16 via `hpfractiontodamage BS_STACK_1, 16`,
 * data/battle_scripts_1.s:10167-10168) lands on the same probe AFTER the
 * hazards, so it is capped by the HP they left. The C decrements the timer
 * before the damage loop (:2127-2128): a timer of 1 clears the flag and chips
 * nobody, so a terrain about to expire adds nothing. A permanent terrain,
 * `started.terrain`, or Stench on the field also suppresses the decrement.
 *
 * A status: not a damage cost but a disqualification -- if the hazard port gave
 * a clean (`status1 === 0`) entrant a status, the loop cannot call the switch
 * free. That is the sim's own hazard port (Toxic Spikes at
 * battle_script_commands.c:8760-8787, plus Hot Coals / Caltrops at :8800-8836,
 * absorb and `CanBePoisoned`/`CanBeBurned`/`CanBleed` gates included), not a
 * re-derivation; a mon that already had a status stays eligible. */
function ppLoopSwitchInCost(session: BattleSession, slot: number): number | null {
  const reserve = session.state.sides[0].party[slot]
  if (!reserve || reserve.speciesId === null) return null
  const probe = cloneSession(
    { ...session, state: stateWithReserve(session.state, 0, reserve, slot) },
    PP_LOOP_PROBE_SEED,
  )
  const hpBefore = probe.state.battlers[0]?.mon.hp ?? 0
  if (hpBefore <= 0) return null

  const statusBefore = probe.state.battlers[0]?.mon.status1 ?? 0
  applySwitchInHazards(probe.state, 0, probe.turnDeps, [])
  const statusAfter = probe.state.battlers[0]?.mon.status1 ?? 0
  if (statusBefore === 0 && statusAfter !== 0) return null
  const hazardCost = hpBefore - (probe.state.battlers[0]?.mon.hp ?? 0)

  const terrainExpires =
    hasFlag(probe.state.field.statuses, STATUS_FIELD_TOXIC_TERRAIN) &&
    !hasFlag(probe.state.field.statuses, STATUS_FIELD_TERRAIN_PERMANENT) &&
    !probe.state.field.timers.started.terrain &&
    !isAbilityOnField(probe.state, 'ABILITY_STENCH') &&
    probe.state.field.timers.terrainTimer === 1
  const terrainCost = terrainExpires ? 0 : toxicTerrainDamage(probe.state, 0, probe.turnDeps.grounding, probe.turnDeps.dataContext)
  return hazardCost + terrainCost
}

/** The largest highest-roll their usable moves can land on our active mon
 * (battler 0) or a bench slot -- plus, for a bench slot, the `highest` value
 * also carries the switch-in cost from `ppLoopSwitchInCost` (hazards and Toxic
 * Terrain) -- and that mon's current HP. Null when they have no usable move (at
 * least one is required), the mon is not alive, any usable move can land a
 * non-volatile status on it (`statusLandsOnUs`), or the sim's hazard port would
 * give the bench entry a status. A null or immune range contributes zero. */
function ppLoopIncoming(
  session: BattleSession,
  theirMoves: readonly string[],
  slot: number | 'active',
): PpLoopIncoming | null {
  if (theirMoves.length === 0) return null
  const hp =
    slot === 'active'
      ? (session.state.battlers[0]?.mon.hp ?? 0)
      : (session.state.sides[0].party[slot]?.hp ?? 0)
  if (hp <= 0) return null
  let highest = 0
  for (const moveId of theirMoves) {
    if (statusLandsOnUs(session, moveId, slot)) return null
    const range =
      slot === 'active'
        ? aiDamageRolls(
            session.state,
            moveId,
            1,
            0,
            aiDamageDepsFor(session.data, session.state, session.inverseBattle),
          )
        : rangeOnOurReserve(session, moveId, slot)
    if (range && !range.isImmune) highest = Math.max(highest, highestRoll(range))
  }
  if (slot !== 'active') {
    const switchInCost = ppLoopSwitchInCost(session, slot)
    if (switchInCost === null) return null
    highest += switchInCost
  }
  return { highest, hp }
}

function takesLittleOrNothing(incoming: PpLoopIncoming | null): incoming is PpLoopIncoming {
  return incoming !== null && incoming.highest * 100 <= PP_LOOP_LITTLE_PCT * incoming.hp
}

/** ppLoop: two of our mons both take little or nothing from every move their
 * mon has, so alternate them to drain its PP. Fires only when the ACTIVE mon
 * and at least one bench slot both qualify, and switches to the qualifying slot
 * whose worst-case fraction of HP is smallest (ties go to the lower slot). A
 * bench slot's worst case includes its switch-in cost (`ppLoopSwitchInCost`:
 * entry hazards and Toxic Terrain, measured on a cloned probe; a status the
 * hazard port gives the entrant disqualifies outright). The stall tracker
 * (updated on every `policy` call)
 * latches `stopped` once both sides have switched for `PP_LOOP_STALL_LIMIT`
 * turns with no HP or PP change; the latch survives later turns and only a
 * non-consecutive turn clears it. */
export function rulePpLoop(
  session: BattleSession,
  view: PredictionView,
  stopped: boolean,
): PlayerChoice | null {
  if (stopped) return null
  const theirMoves = theirUsableMoves(session)
  if (theirMoves.length === 0) return null
  if (!takesLittleOrNothing(ppLoopIncoming(session, theirMoves, 'active'))) return null

  let best: { slot: number; incoming: PpLoopIncoming } | null = null
  for (const slot of livingBenchSlots(session)) {
    const incoming = ppLoopIncoming(session, theirMoves, slot)
    if (!takesLittleOrNothing(incoming)) continue
    if (best === null) {
      best = { slot, incoming }
      continue
    }
    // Compare highest/hp by cross-multiplication so the ordering is exact for
    // integer rolls; a genuine tie falls to the lower party slot.
    const left = incoming.highest * best.incoming.hp
    const right = best.incoming.highest * incoming.hp
    if (left < right || (left === right && slot < best.slot)) best = { slot, incoming }
  }
  if (best === null) return null
  return switchChoice(session, best.slot, view)
}
