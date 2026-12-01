// End-of-turn fainted-mon replacement. Ported from the two C mechanisms that
// together decide WHEN and HOW a switch happens after a faint:
//
//   - HandleFaintedMonActions (battle_util.c:3082+), specifically its state-3
//     gate: "Don't switch mons until all pokemon performed their actions or
//     the battle's over" -- `gBattleOutcome == 0 && !NoAliveMonsForEitherParty()
//     && gCurrentTurnActionNumber != gBattlersCount` defers the switch. This
//     sim never processes a fainted-mon replacement mid-turn at all (there is
//     no state machine to resume into, unlike the C's suspend/resume
//     BattleScriptExecute pattern) -- every replacement in this batch happens
//     once, after the whole turn (both end-turn ladders) has run, which is
//     exactly the state this gate is waiting for. When gBattleOutcome != 0
//     going in, HandleFaintedMonActions never reaches its own
//     BattleScript_HandleFaintedMon call at all (checkteamslost inside that
//     script jumps straight to BattleScript_FaintedMonEnd, data/
//     battle_scripts_1.s:6946-6948) -- no switch-in UI, no replacement. Ported
//     as applyEndOfTurnReplacements's own `if (state.battleOutcome) return`.
//   - Cmd_switchindataupdate (battle_script_commands.c:5008-5037) ->
//     SwitchInClearSetData (battle_main.c:2799-2934), the NON-BATON-PASS,
//     NON-SHED-TAIL branch only (this batch's own scope) -- see switchIn's own
//     citations below for exactly which fields persist and which reset.
//
// SWITCH-IN EFFECTS (hazards, onEntry abilities, switch-in items), classified
// per this batch's brief rather than ported:
//
//   Entry hazards (Spikes/Stealth Rock/Toxic Spikes/Sticky Web) -- PORTED, in
//   hazards.ts's applySwitchInHazards (Cmd_switchineffects's first pass,
//   battle_script_commands.c:5512-5515, VARIOUS_DO_HAZARD_DAMAGE :8711-8830).
//   They run right after the battler is rebuilt and BEFORE the ability and item
//   gaps below, as in the C: that second pass (:5517+) only happens for a mon
//   that is still alive after the hazards, so a hazard faint emits neither gap
//   and leaves the battler at 0 HP for applyEndOfTurnReplacements to replace
//   again. Mirror Armor on Sticky Web and the Toxic Spikes reaction flags are
//   gapped inside hazards.ts, only when they apply.
//
//   Switch-in abilities (HandleSwitchInAbility's own scan over every ability
//   slot, battle_util.c, reached from Cmd_switchineffects at
//   battle_script_commands.c:5475-5541 and TryDoEventsBeforeFirstTurn at
//   battle_main.c:3354-3382):
//   - PORTED: weather setters (Drizzle, Drought, Sand Stream, Snow Warning
//     and aliases Seaborne, Storm Cloud, Orichalcum Pulse, Desert Spirit,
//     Sand Bender, Snowy Wrath, Sundae) through tryChangeBattleWeather
//     (matching TryChangeBattleWeather, battle_util.c:3721-3743).
//   - Dispatched across all four ability slots in C order (slot 3 down to 0,
//     matching HandleSwitchInAbility's numPossibleAbilities - i loop).
//   - Lead pass: applyBattleStartPass walks leads in speed order
//     (gBattlerByTurnOrder via RecalculateMoveOrder, battle_main.c:3356).
//   - Gapped: all other onEntry abilities remain conditional gaps in
//     unmodelled[], checked against SWITCH_IN_ABILITY_IDS and suppressed
//     per IsSuppressed (battle_util.c:9187).
//
//   Switch-in items (ITEMEFFECT_ON_SWITCH_IN, battle_util.c:5418-5604) --
//   GAPPED, by name, only when the incoming mon's item's resolvedHoldEffect is
//   one of SWITCH_IN_HOLD_EFFECTS below (transcribed from that switch's own
//   `case HOLD_EFFECT_*` list, same "transcribed by name" precedent as
//   endTurn.ts's ITEMS_1_2_HOLD_EFFECTS).

import { clearBattlerLastTakenMove, createBattlerState } from './create'
import {
  B_SIDE_PLAYER,
  clearFlag,
  hasFlag,
  REPLACEMENT_ORDER_DOUBLES,
  STATUS1_ANY,
  STATUS1_SLEEP,
  STATUS2_CONFUSION,
  STATUS2_ESCAPE_PREVENTION,
  STATUS2_NIGHTMARE,
  STATUS2_WRAPPED,
  STATUS3_ALWAYS_HITS,
  statusInfatuatedWith,
} from './constants'
import { hasNoMonsToSwitch, partySlotsFor } from './partySlots'
import { releaseSkyDropTargets } from './statusEffects'
import { isUnnerveAbilityOnOpposingSide } from './statBuffs'
import { applySwitchInHazards, type HazardDeps } from './hazards'
import type { BattlerState, BattleState, SimBattleMon, SimPartyMon } from './state'
import { syncPartyHp } from './outcome'
import { getBattlerAbilitySlotsReverse } from './moveEnd'
import { isSimAbilitySuppressed } from './statBuffs'
import { tryPrimalReversion, undoMegaEvolution } from './formChange'
import {
  applyBattleStartPass,
  applySwitchInAbilities,
  tryChangeBattleWeather,
  type BattleStartDeps,
  SWITCH_IN_ABILITY_IDS,
  WEATHER_SETTER_MAP,
} from './switchInAbility'

export {
  applyBattleStartPass,
  applySwitchInAbilities,
  tryChangeBattleWeather,
  type BattleStartDeps,
  SWITCH_IN_ABILITY_IDS,
  WEATHER_SETTER_MAP,
}



/** ITEMEFFECT_ON_SWITCH_IN's own `case HOLD_EFFECT_*` list, battle_util.c:
 * 5421-5603 (the whole switch inside `if (!gTurnStructs[battlerId].
 * switchInItemDone)`), transcribed by name. */
const SWITCH_IN_HOLD_EFFECTS: ReadonlySet<string> = new Set([
  'HOLD_EFFECT_DOUBLE_PRIZE', 'HOLD_EFFECT_RESTORE_STATS', 'HOLD_EFFECT_CONFUSE_SPICY', 'HOLD_EFFECT_CONFUSE_DRY',
  'HOLD_EFFECT_CONFUSE_SWEET', 'HOLD_EFFECT_CONFUSE_BITTER', 'HOLD_EFFECT_CONFUSE_SOUR', 'HOLD_EFFECT_ATTACK_UP',
  'HOLD_EFFECT_DEFENSE_UP', 'HOLD_EFFECT_SPEED_UP', 'HOLD_EFFECT_SP_ATTACK_UP', 'HOLD_EFFECT_SP_DEFENSE_UP',
  'HOLD_EFFECT_CRITICAL_UP', 'HOLD_EFFECT_RANDOM_STAT_UP', 'HOLD_EFFECT_CURE_PAR', 'HOLD_EFFECT_CURE_PSN',
  'HOLD_EFFECT_CURE_BRN', 'HOLD_EFFECT_CURE_FRZ', 'HOLD_EFFECT_CURE_SLP', 'HOLD_EFFECT_CURE_STATUS',
  'HOLD_EFFECT_RESTORE_HP', 'HOLD_EFFECT_HONEY', 'HOLD_EFFECT_RESTORE_PCT_HP', 'HOLD_EFFECT_AIR_BALLOON',
  'HOLD_EFFECT_ROOM_SERVICE', 'HOLD_EFFECT_SEEDS',
])

/** A validated party-slot choice for a fainted battler, from the caller (the
 * player's own choice is solver input; the opponent's is
 * `ai/aiSwitching.ts`'s `createAiOpponentReplacement`, which runs a real
 * `GetMostSuitableMonToSwitchInto` port). `unmodelled` is the SAME channel
 * `applyEndOfTurnReplacements` already threads for the switch's own
 * ability/item gaps -- an implementation that reaches a decision by running
 * real AI logic (rather than being handed one, as tests do) pushes its own
 * gap lines here too, so a caller inspecting `unmodelled` sees the whole
 * decision, not just the switch that followed it. */
export interface ReplacementDeps {
  chooseReplacement(state: BattleState, battlerId: number, unmodelled: string[]): number
}

/** Any OTHER party slot on this battler's side that is alive and not an empty
 * slot -- the condition `applyEndOfTurnReplacements` gates a replacement on.
 *
 * "Other" is relative to the battler's own slot RANGE (partySlotsFor) and to every
 * active party slot on that side, not just this battler's. In singles that reduces to
 * the old `index !== battler.partyIndex`; in a double it keeps a partner's active mon
 * out of the reserve list. */
export function hasLiveReserve(state: BattleState, battlerId: number): boolean {
  const battler = state.battlers[battlerId]
  if (!battler) return false
  const side = battlerId & 1
  const party = state.sides[side].party
  const [first, last] = partySlotsFor(state, battlerId)
  const active = new Set<number>()
  for (let id = 0; id < state.battlers.length; id++) {
    if ((id & 1) !== side) continue
    const other = state.battlers[id]
    if (other) active.add(other.partyIndex)
  }
  for (let i = first; i < Math.min(last, party.length); i++) {
    const slot = party[i]
    if (slot && slot.speciesId !== null && slot.hp > 0 && !active.has(i)) return true
  }
  return false
}

/** Cmd_switchindataupdate + SwitchInClearSetData's NON-Baton-Pass, NON-Shed-
 * Tail branch (battle_script_commands.c:5008-5037, battle_main.c:2799-2934) --
 * see this module's header for exactly which of those two functions each line
 * below cites.
 *
 * | field                | source                                              |
 * |----------------------|------------------------------------------------------|
 * | species/rawStats/moves/pp/hp/maxHp/itemId/nature/hiddenPowerType/speedDown/gender/types | copied from the party record (Cmd_switchindataupdate's own memcpy from bufferB, :5015) |
 * | status1              | copied from the party record -- PERSISTS across switches (state.ts's own SimPartyMon.status1 doc; the C's memcpy includes it) |
 * | statStages           | reset to neutral (SwitchInClearSetData's own statStages loop, battle_main.c:2809 -- via createBattlerState, which already applies this) |
 * | status2/statuses3/statuses4 | zeroed (the C's `else` branch, battle_main.c:2833-2835 -- NOT the Baton-Pass/Shed-Tail branches above it) |
 * | volatiles            | fully reset (ZERO(gVolatileStructs), :2870, then isFirstTurn=2 at :2899 -- via createBattlerState/createVolatileState, already applies this) |
 * | round/turn state     | fresh (createBattlerState already applies this; the C's own per-battler RoundStruct/TurnStruct reset is a DIFFERENT call site --
 * |                      | FaintClearSetData, battle_main.c:2951 -- reached from a different script path, but the end state for a freshly-switched-in battler is the same: zeroed) |
 * | monToSwitchIntoId / aiMonToSwitchIntoId | PARTY_SIZE sentinel (createBattlerState, matching battle_main.c:3522/:2710) |
 * | lastMove/sameMoveTurns | reset to null/0 (battle_main.c's gLastMoves[gActiveBattler]=0 at :2905, gBattleStruct->sameMoveTurns[gActiveBattler]=0 at :2919 -- via createBattlerState) |
 *
 * PORTED: SwitchInClearSetData's cross-battler cleanup. In the non-Baton-Pass
 * branch (battle_main.c:2806-2819), a battler whose STATUS2_ESCAPE_PREVENTION
 * names the outgoing battler as `battlerPreventingEscape` loses the bit, and a
 * battler whose STATUS3_ALWAYS_HITS names it as `battlerWithSureHit` loses the
 * timer and has `battlerWithSureHit` zeroed. The unconditional loop after the
 * status2 zeroing (:2844-2847) clears STATUS2_INFATUATED_WITH(outgoing battler)
 * on every battler and releases STATUS2_WRAPPED whose `gBattleStruct->
 * wrappedBy[i]` is the outgoing battler. Only the status2 bits and the statuses3
 * timer change; `battlerPreventingEscape` itself and wrapTurns/wrapAbility stay,
 * as in C. The Baton Pass branch (:2820+) skips the escape-prevention and
 * always-hits clears and instead converts a sure-hit on the outgoing battler to
 * STATUS3_ALWAYS_HITS_TURN(2), which performSwitchAction already ports
 * (turn.ts); Shed Tail is not EFFECT_BATON_PASS, so it takes the non-Baton-Pass
 * clears. Those fields DO have writers: `battlerPreventingEscape` at
 * moveEnd.ts:3612, :4501 and moveEffects.ts:4614, :5878, :12219, :12836;
 * `battlerWithSureHit` at moveEffects.ts:4529; infatuation at
 * statusEffects.ts:1666.
 *
 * The queued-extra-attack requeue (:2849-2864) is still not ported (multi-hit
 * sequencing is not modelled anywhere in this sim). The mid-air Sky Drop release
 * IS ported (battle_main.c:2937-2945, statusEffects.ts's releaseSkyDropTargets,
 * called from switchIn below) -- skyDropped does have a writer, turn.ts's charge
 * branch.
 */
function buildSwitchedInMon(incoming: SimPartyMon): SimBattleMon {
  return {
    speciesId: incoming.speciesId as string, // validated non-null by the caller
    rawStats: incoming.rawStats,
    moves: incoming.moves,
    pp: incoming.pp,
    hp: incoming.hp,
    maxHp: incoming.maxHp,
    itemId: incoming.itemId,
    statStages: [], // overwritten with the neutral set by createBattlerState
    types: incoming.types,
    level: incoming.level,
    nature: incoming.nature,
    hiddenPowerType: incoming.hiddenPowerType,
    speedDown: incoming.speedDown,
    abilities: incoming.abilities,
    abilityNum: incoming.abilityNum,
    gender: incoming.gender,
    status1: incoming.status1,
    status2: 0,
    evs: incoming.evs,
  }
}

/** Performs one battler's switch-in: rebuilds the battler, resolves entry
 * hazards (hazards.ts), then -- only if the mon survived them -- reports which
 * switch-in effects apply by name (see this module's header). Throws on an
 * invalid `partyIndex` -- see this batch's brief on why a silent fallback would
 * be the wrong failure mode here. */
export function switchIn(
  state: BattleState,
  battlerId: number,
  partyIndex: number,
  deps: HazardDeps,
  unmodelled: string[],
  beforeEffects?: (newBattler: BattlerState) => void,
  batonPass = false,
): void {
  const battler = state.battlers[battlerId]
  if (!battler) throw new Error(`switchIn: no battler at id ${battlerId}`)
  const side = battlerId & 1
  const party = state.sides[side].party
  const incoming = party[partyIndex]
  if (!incoming || incoming.speciesId === null || incoming.hp <= 0 || partyIndex === battler.partyIndex) {
    throw new Error(`switchIn: invalid replacement party slot ${partyIndex} for battler ${battlerId}`)
  }

  const outgoingPartyIndex = battler.partyIndex
  if (side === B_SIDE_PLAYER) {
    // UndoMegaEvolution on switch-out for player side (battle_main.c:3007)
    undoMegaEvolution(state, side, outgoingPartyIndex, deps.dataContext)
  }

  const mon = buildSwitchedInMon(incoming)
  const newBattler = createBattlerState(battlerId, mon, partyIndex)
  state.battlers[battlerId] = newBattler
  clearBattlerLastTakenMove(state, battlerId)
  // SwitchInClearSetData's cross-battler loop, battle_main.c:2806-2819 and
  // :2844-2847. The escape-prevention and always-hits clears run only in the
  // non-Baton-Pass branch; infatuation and wrap are unconditional. The incoming
  // battler's own status2/statuses3/volatiles are already fresh zeroes, so its
  // own entry in this loop never matches. Only the status2 bits and the
  // statuses3 ALWAYS_HITS timer are cleared; battlerPreventingEscape and
  // wrapTurns/wrapAbility stay, as in C.
  for (let i = 0; i < state.battlersCount; i++) {
    const linked = state.battlers[i]
    if (!linked) continue
    if (!batonPass) {
      if (
        hasFlag(linked.mon.status2, STATUS2_ESCAPE_PREVENTION) &&
        linked.volatiles.battlerPreventingEscape === battlerId
      ) {
        linked.mon.status2 = clearFlag(linked.mon.status2, STATUS2_ESCAPE_PREVENTION)
      }
      if (
        hasFlag(linked.statuses3, STATUS3_ALWAYS_HITS) &&
        linked.volatiles.battlerWithSureHit === battlerId
      ) {
        linked.statuses3 = clearFlag(linked.statuses3, STATUS3_ALWAYS_HITS)
        linked.volatiles.battlerWithSureHit = 0
      }
    }
    linked.mon.status2 = clearFlag(linked.mon.status2, statusInfatuatedWith(battlerId))
    if (hasFlag(linked.mon.status2, STATUS2_WRAPPED) && state.wrappedBy[i] === battlerId) {
      linked.mon.status2 = clearFlag(linked.mon.status2, STATUS2_WRAPPED)
    }
  }
  // SwitchInClearSetData, battle_main.c:2937-2945: a battler this (now outgoing)
  // battler lifted with Sky Drop is freed when the dropper leaves the field.
  releaseSkyDropTargets(state, battlerId)
  // SwitchInClearSetData, battle_main.c:2914: gBattleStruct->lastMoveFailed &= ~(gBitTable[gActiveBattler])
  state.lastMoveFailed = clearFlag(state.lastMoveFailed, 1 << battlerId)
  // battle_main.c:2917: switching into the Sticky Web user's slot resets it
  if (state.stickyWebUser === battlerId) state.stickyWebUser = 0xff
  // SwitchInClearSetData, battle_main.c:2849-2859: Remove any queued out-of-turn attacks for switching battler
  state.queuedExtraAttacks = state.queuedExtraAttacks.filter((a) => a.attacker !== battlerId)
  if (beforeEffects) beforeEffects(newBattler)
  syncPartyHp(state, battlerId)

  applySwitchInHazards(state, battlerId, deps, unmodelled)
  if (state.battlers[battlerId]!.mon.hp === 0) return

  // TryPrimalReversion (src/battle_script_commands.c:5519)
  tryPrimalReversion(state, battlerId, deps, unmodelled)

  applySwitchInAbilities(state, battlerId, deps, unmodelled)

  if (!incoming.itemId) return
  const heldEffect = deps.dataContext.item(incoming.itemId)?.resolvedHoldEffect ?? null
  // ITEMEFFECT_ON_SWITCH_IN's HOLD_EFFECT_CURE_STATUS case, battle_util.c:5520-5560:
  // B_BERRIES_INSTANT is GEN_7 (include/constants/battle_config.h:100) so the `>= GEN_4` gate
  // holds; `status1 & STATUS1_ANY` excludes STATUS1_TOXIC_COUNTER (:119-120), NIGHTMARE is
  // cleared only in the SLEEP branch (:5529-5530), and the script's `removeitem`
  // (BattleScript_BerryCureChosenStatusEnd2, data/battle_scripts_1.s:10821-10831) plus the
  // EmitSetMonData at :5611-5612 consume the berry and write the party mon's status1.
  if (heldEffect === 'HOLD_EFFECT_CURE_STATUS') {
    const b = state.battlers[battlerId]!
    if (
      (hasFlag(b.mon.status1, STATUS1_ANY) || hasFlag(b.mon.status2, STATUS2_CONFUSION)) &&
      !isUnnerveAbilityOnOpposingSide(state, battlerId, deps.dataContext)
    ) {
      if (hasFlag(b.mon.status1, STATUS1_SLEEP)) {
        b.mon.status2 = clearFlag(b.mon.status2, STATUS2_NIGHTMARE)
      }
      b.mon.status1 = 0
      b.mon.status2 = clearFlag(b.mon.status2, STATUS2_CONFUSION)
      b.mon.itemId = null
      const slot = state.sides[side].party[partyIndex]
      if (slot) slot.status1 = 0
      return
    }
  }
  if (heldEffect !== null && SWITCH_IN_HOLD_EFFECTS.has(heldEffect)) {
    unmodelled.push(`battler ${battlerId}: ITEMEFFECT_ON_SWITCH_IN (battle_util.c:5418-5604) is not applied -- ${incoming.itemId}'s switch-in hold effect (${heldEffect}) was not run`)
  }
}

/** Replaces every fainted battler whose side still has a live reserve, once
 * per side per call -- the end-of-turn shape HandleFaintedMonActions's own
 * state-3 gate is waiting for (see this module's header). A replacement that
 * faints to its own entry hazards is replaced again (HandleFaintedMonActions
 * runs again for it in the C), until a mon survives, the side runs out of
 * reserves, or the battle is decided. A fainted battler with no reserve at all in a
 * double is instead marked absent (see the Cmd_openpartyscreen citation below). No-op
 * entirely once the battle is decided, matching BattleScript_HandleFaintedMon's own
 * checkteamslost-then-jump-to-FaintedMonEnd shortcut. */
export function applyEndOfTurnReplacements(state: BattleState, deps: ReplacementDeps, switchDeps: HazardDeps, unmodelled: string[]): void {
  if (state.battleOutcome) return
  // ORDER: Cmd_openpartyscreen's BS_FAINTED_LINK_MULTIPLE_1 branch prompts battler 0,
  // then 2, then 1, then 3 (src/battle_script_commands.c:5226-5319; see
  // REPLACEMENT_ORDER_DOUBLES). When BOTH battlers of one side fainted, that side's
  // second prompt comes from the BS_FAINTED_LINK_MULTIPLE_2 branch (:5321-5350), which
  // handles battler 2 (if 0 fainted too) and then battler 3 (if 1 fainted too) -- the
  // same left-before-right order, so one flat pass over [0, 2, 1, 3] covers both.
  // Singles keeps gBattlersCount order.
  const order: readonly number[] = state.battlersCount === 4 ? REPLACEMENT_ORDER_DOUBLES : [0, 1]
  for (const battlerId of order) {
    while (!state.battleOutcome && state.battlers[battlerId]?.mon.hp === 0 && hasLiveReserve(state, battlerId)) {
      const partyIndex = deps.chooseReplacement(state, battlerId, unmodelled)
      tryRecurringNightmare(state, battlerId, switchDeps)
      switchIn(state, battlerId, partyIndex, switchDeps, unmodelled)
    }
    // Cmd_openpartyscreen's doubles branch marks a fainted battler with nothing to send
    // in as ABSENT (`gAbsentBattlerFlags |= gBitTable[gActiveBattler]`, :5234 and the
    // same pair in the other three blocks at :5250/:5265/:5281), the source of
    // isBattlerAlive's own absentBattlerFlags test (turn.ts:336). hasNoMonsToSwitch is
    // FALSE outside BATTLE_TYPE_DOUBLE (:3611), so singles never marks anyone. The
    // battler keeps hp 0, which is what an AI target scan testing only `hp == 0` reads
    // (ChooseMoveOrAction_Doubles, src/battle_ai_main.c:354).
    if (!state.battleOutcome && state.battlers[battlerId]?.mon.hp === 0 && hasNoMonsToSwitch(state, battlerId)) {
      state.absentBattlerFlags |= 1 << battlerId
    }
  }
}

/**
 * VARIOUS_TRY_RECURRING_NIGHTMARE, src/battle_script_commands.c:8645-8655, run by
 * BattleScript_HandleFaintedMon's `tryrecurringnightmare BS_FAINTED`
 * (data/battle_scripts_1.s:6958) -- after `openpartyscreen`, before
 * `switchhandleorder`/`switchindataupdate` for the incoming mon:
 *
 *   ON_ABILITY(gActiveBattler, FALSE,
 *     gAbilities[ability].onRevive && GetSingleUseAbilityCountByIndex(gActiveBattler, idx) == 1,
 *     gBattleMoveDamage = gBattleMons[gActiveBattler].maxHP / 4;
 *     if (!gBattleMoveDamage) gBattleMoveDamage = 1;
 *     SetSingleUseAbilityCountByIndex(gActiveBattler, idx, 2);
 *     BtlController_EmitSetMonData(0, REQUEST_HP_BATTLE, gBitTable[gBattleStruct->battlerPartyIndexes[gActiveBattler]], 2, &gBattleMoveDamage);
 *     ...)
 *
 * The counter was latched to 1 by Cmd_tryfaintmon's onRevive scan when the mon fainted (turn.ts's
 * latchRecurringNightmareOnFaint); no weather test is repeated here. The controller request writes
 * the PARTY mon's HP, not the fainted on-field battler's -- the revived mon stays in the party and
 * can be sent out later. Only Recurring Nightmare is handled (the snapshot's other onRevive hook,
 * BackUp Power, is unported -- REPORT.md); as in C, suppression still applies (ON_ABILITY's
 * FILTER_NOT(IsSuppressed)), and the fill is by raw slot index.
 */
function tryRecurringNightmare(state: BattleState, battlerId: number, deps: HazardDeps): void {
  const battler = state.battlers[battlerId]
  if (!battler) return
  const partySlot = state.sides[battlerId & 1].party[battler.partyIndex]
  if (!partySlot) return
  const slots = getBattlerAbilitySlotsReverse(battler.mon.abilities)
  for (const { abilityId, slotIndex } of slots) {
    if (abilityId !== 'ABILITY_RECURRING_NIGHTMARE') continue
    if ((state.singleUseAbility[battler.partyIndex]?.[slotIndex]?.[battlerId & 1] ?? 0) !== 1) continue
    if (isSimAbilitySuppressed(state, battler, abilityId, false, battlerId, false, deps.dataContext)) continue
    partySlot.hp = Math.max(1, Math.trunc(battler.mon.maxHp / 4))
    const slot = state.singleUseAbility[battler.partyIndex]?.[slotIndex]
    if (slot) slot[battlerId & 1] = 2
    break
  }
}
