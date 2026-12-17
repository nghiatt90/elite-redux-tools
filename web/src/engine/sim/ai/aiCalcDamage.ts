// AI_CalcDamage / AI_CalcPartyMonDamage, src/battle_ai_util.c:650-765 and :2429-2440.
// The AI's OWN estimate of a move's damage -- deliberately NOT the same number
// calculateMoveDamage's own rolls[] give a player: no random roll spread (the
// C's own randomFactor=FALSE), and the player's held item/moves are blanked
// until the AI has actually observed them (SetBattlerData, :520-543).
//
// Reuses the existing damage engine (calculateMoveDamage) for the single-hit
// formula itself -- crit stage, base power, attack/defense, type
// effectiveness, all of CalcFinalDmg's own modifier stack -- and layers
// AI_CalcDamage's OWN arithmetic on top exactly as the C does: the crit-chance
// blend, the fixed-damage effect overrides, and the multi-hit multiplier
// switch. The engine's calculateMoveDamage itself is NOT modified by this
// module.
//
// One pre-existing gap in the shared damage path, not introduced here:
// Monotype Champion's own post-formula multiplier switch
// (DoMoveDamageCalcInternal, battle_util.c:7716-7756) is applied by NEITHER
// AI_CalcDamage's normal path NOR calculateMoveDamage (grep-verified:
// grounding.ts's monotypeChampType is read only for the Wonder Room trigger).
// Reported as an unmodelled gap by name whenever a monotype champion is on the
// field, rather than hacked around here -- calculateMoveDamage "must not
// change" per this batch's own brief.

import type { MoveData, DamageCalcScenario } from '../../calculate'
import { calculateMoveDamage, resolveMoveType } from '../../calculate'
import type { BattleConstants } from '../../types'
import type { MoveBehaviors } from '../../basePower'
import { isUnmodelledBasePowerNote } from '../../basePower'
import type { TypeChart } from '../../typeEffectiveness'
import { applyModifier, idiv } from '../../fixed'
import { computeParentalBondTrigger, getParentalBondMultiplier } from '../../abilities/dispatchCalc'
import type { ParentalBondTrigger } from '../../abilities/types'
import { getParentalBondCountMinionControl, resolveMultihitType } from '../attackCanceller'
import type { BattleState, BattlerState, SimBattleMon, SimPartyMon } from '../state'
import { createBattlerState } from '../create'
import type { BridgeDeps, CalculationRoles } from '../bridge'
import { buildBattlerBattleState, buildFieldBattleState, gapsToUnmodelled } from '../bridge'
import { B_SIDE_OPPONENT, STATUS4_CUTTHROAT, hasFlag } from '../constants'
import { getBattlerBattleMoveTargetFlags } from '../moveTargetFlags'
import { getMoveTargetCount } from '../../moveTargetCount'
import { fixedDamageFor, isBattlerAlive, isFixedDamageMove } from '../turn'
import { effectiveMovePriorityIgnoringExtraAttacks } from '../priority'
import { hasOnPriorityAbility } from '../../abilities/dispatchPriority'
import { isSimAbilitySuppressed, hasAbilityShieldItem } from '../statBuffs'
import type { AbilitySlots } from '../../abilities/dispatch'

export interface AiDamageDeps extends BridgeDeps {
  moveData(id: string): MoveData | undefined
  typeChart: TypeChart
  inverseTypeChart: TypeChart
  moveBehaviors: MoveBehaviors
  battleConstants: BattleConstants
  /** data/<version>/holdEffectIds.json: the numeric HOLD_EFFECT_* enum
   * (HoldEffectGenerator.kt), which the AI's `holdEffects[]` param compares
   * against. Unknown names throw -- see `holdEffectId`. */
  holdEffectIds: Readonly<Record<string, number>>
  /** `gChosenMoveByBattler`: the move each battler has already committed to this
   * turn, or null where nothing has been chosen yet. Only
   * IsSleepClauseDisablingMove reads it, and only the PARTNER's entry
   * (`gChosenMoveByBattler[BATTLE_PARTNER(battlerId)]`,
   * battle_util.c:4981/:5003-5008). The game fills it as each battler's action
   * is confirmed (battle_main.c:3690 for an encored move, :3914-3915 otherwise)
   * and clears it each turn (:3519), so the AI's own scoring pass sees only the
   * moves of battlers that selected before it. Undefined means "nothing chosen",
   * which is exactly the turn-start state -- every `?? null` read falls back to
   * MOVE_NONE, whose own effect is nil. */
  chosenMoveByBattler?: readonly (string | null)[]
}

export interface AiDamageResult {
  dmg: number
  unmodelled: string[]
}

/**
 * Blank every slot `isSimAbilitySuppressed` reports as suppressed for one ally.
 * CalcFinalDmg's ally reducers are BATTLER_HAS_ABILITY_AND_ALIVE(partner, X, TRUE)
 * (battle_util.c:7637-7640), whose BattlerHasAbility gate (:9271-9279) drops a
 * slot under Gastro Acid / Neutralizing Gas (:9255-9261); the raw bridge slots
 * must be filtered before calculate.ts reads them. `checkMoldBreaker` is FALSE
 * because calculate.ts applies Mold Breaker itself.
 */
function suppressSlotsForAlly(
  state: BattleState,
  partner: BattlerState,
  slots: AbilitySlots,
  attackerId: number,
  dataContext: BridgeDeps['dataContext'],
): AbilitySlots {
  const live = (id: string | null): string | null =>
    id && !isSimAbilitySuppressed(state, partner, id, false, attackerId, false, dataContext) ? id : null
  const suppressed: AbilitySlots = {
    ability: live(slots.ability),
    innates: [live(slots.innates[0]), live(slots.innates[1]), live(slots.innates[2])],
  }
  // DoesBattlerHaveAbilityShield, battle_util.c:6539-6545: IsSuppressed returns
  // `!DoesBattlerHaveAbilityShield(battler)` for its Mold Breaker branch too, so
  // the engine must skip Mold Breaker for a shielded holder.
  return hasAbilityShieldItem(partner, dataContext) ? { ...suppressed, abilityShield: true } : suppressed
}

/** `AI_DATA->holdEffects[battler]` / `AI_GetHoldEffect(battler)`. battle_ai_main.c:216
 * fills it from `ItemId_GetHoldEffectParam` (`gItems[item].holdEffectParam`, u8,
 * item.c:362), i.e. items.json's `holdEffectStrength` (0 when absent), NOT the hold
 * effect. Compare it with `holdEffectId(...)`, never with a hold-effect name. */
export function aiHoldEffectParam(battler: BattlerState, deps: AiDamageDeps): number {
  return battler.mon.itemId ? (deps.dataContext.item(battler.mon.itemId)?.holdEffectStrength ?? 0) : 0
}

/** The numeric value of `HOLD_EFFECT_X` in the generated `hold_effects.h`. Every name
 * the C uses exists there or the C would not compile, so an unknown name is a bug. */
export function holdEffectId(name: string, deps: AiDamageDeps): number {
  const id = deps.holdEffectIds[name]
  if (id === undefined) throw new Error(`holdEffectIds has no ${name}`)
  return id
}

/** `AI_DATA->holdEffects[battler] == HOLD_EFFECT_X`. */
export function aiHoldEffectIs(battler: BattlerState, name: string, deps: AiDamageDeps): boolean {
  return aiHoldEffectParam(battler, deps) === holdEffectId(name, deps)
}

/**
 * IsBattlerAIControlled, battle_ai_util.c:448-474. The full C switches on
 * `gSaveBlock2Ptr->playerAI` (a save-file toggle this tool never sets, so it
 * is always FALSE here) and on doubles-only flank positions
 * (B_POSITION_PLAYER_RIGHT/OPPONENT_RIGHT, unreachable -- doubles are out of
 * this batch's scope per the brief). Under those two fixed conditions the
 * switch collapses to exactly "is this battler on the opponent side".
 */
export function isBattlerAIControlled(battlerId: number): boolean {
  return (battlerId & 1) === B_SIDE_OPPONENT
}

/**
 * SaveBattlerData + SetBattlerData, battle_ai_util.c:504-543 (the
 * RestoreBattlerData half needs no port: this function returns a NEW mon
 * object rather than mutating shared state, so there is nothing to restore).
 * A no-op for an AI-controlled battler (`!IsBattlerAIControlled` guards both
 * C functions) -- returns the SAME mon reference in that case.
 *
 * The Illusion branch (:526-535) is not ported: ShouldFailForIllusion is a
 * hardcoded `return FALSE` in this very file (:518), so `illusionSpecies` can
 * never be nonzero and the type-masking branch it guards is dead code on this
 * checkout, not a gap.
 */
function maskBattlerMonForAi(state: BattleState, battlerId: number): SimBattleMon {
  const battler = state.battlers[battlerId]
  if (!battler) throw new Error(`aiCalcDamage: no battler at id ${battlerId}`)
  const mon = battler.mon
  if (isBattlerAIControlled(battlerId)) return mon

  const itemId = state.battleHistory.itemEffects[battlerId] === 0 ? null : mon.itemId
  const usedMoves = state.battleHistory.usedMoves[battlerId]
  const moves = mon.moves.map((moveId, slot) => (usedMoves?.[slot] ? moveId : null)) as SimBattleMon['moves']
  if (itemId === mon.itemId && moves.every((m, i) => m === mon.moves[i])) return mon
  return { ...mon, itemId, moves }
}

/** Applies `maskBattlerMonForAi` to both battlers passed in, returning a
 * shallow-cloned BattleState (only the named battler slots differ) so the
 * real state is never touched -- matching RestoreBattlerData's effect (the
 * original stays intact) without needing to actually restore anything. */
export function withAiMasking(state: BattleState, battlerIds: number[]): BattleState {
  const battlers = state.battlers.slice()
  for (const id of battlerIds) {
    const battler = state.battlers[id]
    if (!battler) continue
    const mon = maskBattlerMonForAi(state, id)
    if (mon !== battler.mon) battlers[id] = { ...battler, mon }
  }
  return { ...state, battlers }
}

/**
 * GetParentalBondCount, src/battle_script_commands.c:1010-1044. MINION_CONTROL's count
 * (1 + every other eligible party slot) comes from attackCanceller.ts's live party scan,
 * the same helper Cmd_attackcanceler uses (:1020-1041). TWO_TO_FIVE (Unrelenting) has no
 * case in the C's own switch and falls through to `return 1`, matching multiHit.ts's
 * comment that this trigger never actually grants a bonus hit.
 *
 * `state` must be a state whose `sides[].party` is the real roster: AI callers pass the
 * masked clone from buildAiScenario, which copies only `battlers`, so `sides` and each
 * copied battler's `partyIndex` are the live ones.
 *
 * MINION_CONTROL is a known approximation here: the C's own branch (battle_script_commands.c:
 * 1026-1040) picks the party side and the excluded slot from the global `gBattlerAttacker`,
 * not from its `battler` argument, and AI_CalcDamage calls it with `battlerAtk`
 * (battle_ai_util.c:740) without ever assigning `gBattlerAttacker`. Nothing in the AI files
 * writes it, so its value during scoring is whatever the last non-AI path left. This sim
 * keeps no such field (state.ts), so the scan uses `attackerId` as the best available
 * estimate and the caller reports it as unmodelled rather than silently pretending the two
 * are the same battler. The attackCanceller.ts caller (:774) is NOT affected: in-battle
 * `gBattlerAttacker` really is the acting battler there.
 */
function parentalBondCount(trigger: ParentalBondTrigger, state: BattleState, attackerId: number): number | { unmodelled: string } {
  switch (trigger) {
    case 'HYPER_AGGRESSIVE':
    case 'PRIMAL_MAW':
    case 'DUAL_WIELD':
    case 'ICE_COLD_HUNTER':
      return 2
    case 'THREE_HEADED':
      return 3
    case 'MINION_CONTROL':
      return getParentalBondCountMinionControl(state, attackerId)
    default:
      return 1
  }
}

interface AiScenarioBuild {
  move: MoveData
  scenario: DamageCalcScenario
  maskedState: BattleState
  unmodelled: string[]
}

/** Assembles the scenario AI_CalcDamage/AI_GetTypeEffectiveness both need:
 * SetBattlerData masking applied to BOTH battlerAtk and battlerDef
 * (battle_ai_util.c:655-659/861-865), then the same bridge the real player
 * damage path uses (buildBattlerBattleState/buildFieldBattleState). Returns
 * `null` only when the move id itself is unknown.
 *
 * `masked` defaults to TRUE -- every existing AI caller keeps SetBattlerData
 * exactly as before. `aiDamageRolls` passes FALSE to read the player's REAL
 * item/moves instead of the AI's concealed view. */
export function buildAiScenario(state: BattleState, moveId: string, attackerId: number, defenderId: number, deps: AiDamageDeps, masked = true): AiScenarioBuild | null {
  const move = deps.moveData(moveId)
  if (!move) return null

  const maskedState = masked ? withAiMasking(state, [attackerId, defenderId]) : state
  const roles: CalculationRoles = { attackerId, defenderId }
  const attackerBridge = buildBattlerBattleState(maskedState, attackerId, roles, deps)
  const defenderBridge = buildBattlerBattleState(maskedState, defenderId, roles, deps)
  const fieldBridge = buildFieldBattleState(maskedState, roles, deps)
  // AI_CalcDamage (battle_ai_util.c:650-668) calls the same CalculateMoveDamage
  // as the real damage path, so every ability read inside it goes through
  // IsSuppressed (battle_util.c:9254-9261: the STATUS3_GASTRO_ACID bit and
  // gFieldTimers.neutralizingGas, including Ability Shield's exemption) -- on
  // the ATTACKER as well as the defender, since IsSuppressed has no
  // attacker-only exception. The bridges carry the RAW slots, so blank the
  // suppressed ones both ways, mirroring damageResolver.ts:175-184.
  // `checkMoldBreaker` stays FALSE: calculate.ts applies Mold Breaker itself.
  const attackerBattler = {
    ...attackerBridge.battler,
    abilitySlots: suppressSlotsForAlly(
      maskedState,
      maskedState.battlers[attackerId]!,
      attackerBridge.battler.abilitySlots,
      attackerId,
      deps.dataContext,
    ),
  }
  const defenderBattler = {
    ...defenderBridge.battler,
    abilitySlots: suppressSlotsForAlly(
      maskedState,
      maskedState.battlers[defenderId]!,
      defenderBridge.battler.abilitySlots,
      attackerId,
      deps.dataContext,
    ),
  }
  // The same GetMoveTargetCount (battle_util.c:6761-6781 -> CalcFinalDmg's
  // x0.75 at :7498) and BATTLE_PARTNER ability-slot read (:7637-7640) the
  // player path feeds, computed off the MASKED state exactly as the attacker
  // and defender bridges above are. SetBattlerData only blanks items/moves, so
  // aliveness and abilities are the live ones; in singles the partner ids are
  // past battlersCount, so the count reduces to 1 and the slots to null.
  const statusDeps = { dataContext: deps.dataContext, grounding: deps.grounding }
  const targetFlag = getBattlerBattleMoveTargetFlags(maskedState, attackerId, moveId, deps.dataContext.move(moveId), deps, statusDeps)
  const targetCount = getMoveTargetCount({
    moveId,
    targetFlag,
    atkAlive: isBattlerAlive(maskedState, attackerId),
    defAlive: isBattlerAlive(maskedState, defenderId),
    defPartnerAlive: isBattlerAlive(maskedState, defenderId ^ 2),
    atkPartnerAlive: isBattlerAlive(maskedState, attackerId ^ 2),
  })
  const defenderPartnerId = defenderId ^ 2
  // BATTLER_HAS_ABILITY_AND_ALIVE(BATTLE_PARTNER(battlerDef), ability, TRUE)
  // (battle_util.c:7637-7640) is IsBattlerAlive && BattlerHasAbility (include/
  // battle_util.h:74), and BattlerHasAbility drops a slot through IsSuppressed
  // (:9271-9279, :9255-9261) -- Gastro Acid / Neutralizing Gas suppress every
  // non-unsuppressable ability. The bridge carries the RAW slots, so blank the
  // suppressed ones here, off `maskedState` exactly like the bridges above.
  // `checkMoldBreaker` FALSE: calculate.ts:1417-1424 applies Mold Breaker itself.
  const defenderPartner = maskedState.battlers[defenderPartnerId]
  const defenderAllyAbilitySlots =
    isBattlerAlive(maskedState, defenderPartnerId) && defenderPartner
      ? suppressSlotsForAlly(
          maskedState,
          defenderPartner,
          buildBattlerBattleState(maskedState, defenderPartnerId, roles, deps).battler.abilitySlots,
          attackerId,
          deps.dataContext,
        )
      : null
  // TestImmunityAbilities scans every living battler on the other side than the
  // TARGET, except the attacker (computeIsImmune scans the attacker separately).
  // With an ordinary target this is the attacker's partner, as before; when the
  // target is the attacker's own partner it is both foes (battle_util.c:8953-8964
  // + abilities.cc:190-198). Built like the defender's partner above, off
  // `maskedState`.
  const targetFoeAbilitySlots: AbilitySlots[] = []
  for (let id = 0; id < maskedState.battlersCount; id++) {
    if (id === attackerId || (id & 1) === (defenderId & 1)) continue
    if (!isBattlerAlive(maskedState, id)) continue
    const foe = maskedState.battlers[id]
    if (!foe) continue
    targetFoeAbilitySlots.push(suppressSlotsForAlly(maskedState, foe, foe.mon.abilities, attackerId, deps.dataContext))
  }
  const unmodelled = [
    ...gapsToUnmodelled(attackerBridge.gaps).map((g) => `attacker.${g}`),
    ...gapsToUnmodelled(defenderBridge.gaps).map((g) => `defender.${g}`),
    ...gapsToUnmodelled(fieldBridge.gaps),
  ]

  if (move.effect === 'EFFECT_ROLLOUT') unmodelled.push('attackerRolloutCounter and attackerHasDefenseCurl are not tracked by the simulator')
  if (move.effect === 'EFFECT_BEAT_UP') unmodelled.push('beatUpBaseAttack and beatUpHitCount are not tracked by the simulator')
  // EFFECT_PURSUIT is NOT a gap here, and the earlier note claiming otherwise was wrong.
  // CalcMoveBasePower's Pursuit case (battle_util.c:6835-6836) doubles the power only when
  //   gActionsByTurnOrder[GetBattlerTurnOrderNum(gBattlerTarget)] == B_ACTION_SWITCH.
  // That array is written in exactly one place -- SetActionsAndBattlersTurnOrder
  // (battle_main.c:4400-4470, the switch/item/throw-ball slot writes at :4459-4462), which
  // only runs once ACTIONS_CONFIRMED_COUNT == gBattlersCount (battle_main.c:4117-4122), i.e.
  // AFTER every battler has chosen. All three AI_CalcDamage call sites
  // (battle_ai_main.c:260, battle_ai_util.c:998, battle_ai_util.c:2438) are inside the AI's
  // own ChooseMoveOrAction scoring, i.e. before that point, so the array still holds the
  // PREVIOUS turn's actions -- or the initial all-B_ACTION_FINISHED value
  // (battle_main.c:174) on turn 1. A switch turn also never leaves B_ACTION_SWITCH behind:
  // SwitchInClearSetData rewrites the incoming battler's slot to B_ACTION_TRY_FINISH
  // (battle_main.c:2803), and the turn-order slots are all rewritten at the start of the
  // next turn anyway. So during AI selection the comparison can never see this turn's
  // switch, and the AI legitimately estimates Pursuit at its undoubled base power 50.
  // The sim already does exactly that; the pre-switch hit itself is
  // turn.ts:findPursuitAttacker's job (Cmd_jumpifnopursuitswitchdmg,
  // battle_script_commands.c:11293-11324, and BattleScript_PursuitDmgOnSwitchOut,
  // data/battle_scripts_1.s:7235-7259), unrelated to this estimate. Do not re-add a note
  // here. (The old note cited battle_util.c:6860-6861, which is the EFFECT_MISC_HIT
  // electric-terrain case, not the Pursuit line; the real comparison is :6835-6836.)
  if (move.effect === 'EFFECT_MAGNITUDE') {
    unmodelled.push('magnitudeTier is averaged across all magnitude tiers (calculateMoveDamage\'s own null-tier distribution) rather than drawn -- AI_CalcDamage has no real roll for this port to reuse')
  }
  if (deps.grounding.monotypeChampType) {
    unmodelled.push("Monotype Champion's post-formula damage multiplier (battle_util.c:7716-7756) is not applied by calculateMoveDamage")
  }

  const scenario: DamageCalcScenario = {
    move,
    attacker: attackerBattler,
    defender: defenderBattler,
    field: fieldBridge.field,
    typeChart: deps.typeChart,
    inverseTypeChart: deps.inverseTypeChart,
    moveBehaviors: deps.moveBehaviors,
    battleConstants: deps.battleConstants,
    // AI_CalcDamage has no notion of "who acts first" -- CalculateMoveDamage's
    // own signature carries no such parameter, and this call happens before
    // turn order is even decided (it IS part of deciding an action). `true`
    // (i.e. "no first-strike boost") matches the C having nothing to apply
    // here at all.
    attackerActsFirst: true,
    sameMoveTurnsInARow: maskedState.battlers[attackerId]?.sameMoveTurns ?? 0,
    hitCount: 0,
    // CalcMoveBasePower's Pursuit doubling (battle_util.c:6835-6836) reads
    // gActionsByTurnOrder, which during selection still holds the PREVIOUS turn's actions
    // (see this function's Pursuit comment above) -- the AI can never see this turn's
    // switch, so the undoubled estimate is the C's own answer, not an approximation.
    defenderIsSwitching: false,
    magnitudeTier: null,
    attackerRolloutCounter: 0,
    attackerHasDefenseCurl: false,
    // Same source as the player path (damageResolver.ts): the attacker's own live gRoundStructs
    // counters, any damager (battle_util.c:6851-6852, :6901-6903). SetBattlerData masking only
    // blanks items/moves, and the AI's round memset (battle_ai_main.c:200-202) runs AFTER scoring,
    // so `maskedState.battlers[attackerId].round` is the live struct the C reads.
    attackerWasHitThisTurn:
      (maskedState.battlers[attackerId]!.round.physicalDmg > 0) || (maskedState.battlers[attackerId]!.round.specialDmg > 0),
    // MISC_EFFECT_TOOK_DAMAGE_BOOST reads gBattleStruct->timesDamaged (battle_util.c:6870), which AI_CalcDamage's CalcMoveBasePower sees as is.
    // MISC_EFFECT_DOUBLE_DAMAGE stays unset: its Random() has no value this port could reuse (same reason as magnitudeTier above).
    attackerTimesDamaged: state.sides[attackerId & 1]?.timesDamaged[state.battlers[attackerId]?.partyIndex ?? 0] ?? 0,
    beatUpBaseAttack: attackerBridge.battler.rawStats.atk,
    beatUpHitCount: 1,
    defenderUsedGlaiveRush: false,
    targetCount,
    defenderAllyAbilitySlots,
    targetFoeAbilitySlots,
    // GetBattlerSide(attacker) == GetBattlerSide(battler) for Queenly Majesty's
    // side test (abilities.cc:2985-2986): ids 0/2 are one side, 1/3 the other.
    attackerOnTargetSide: (attackerId & 1) === (defenderId & 1),
    // AI_CalcDamage (battle_ai_util.c:650-765) sets HITMARKER_MOLD_BREAKER clear
    // while it fills simulatedDmg (battle_ai_main.c:260), so its own estimate never
    // applies Mold Breaker; aiDamageRolls (masked = false) stands for the real hit
    // and does. `skipAbilityBlocks` mirrors the same split: the two AI functions
    // never call TestAbsorbingAbilities/TestImmunityAbilities (:858-883 and the
    // damage path above), while the real hit does.
    aiMoldBreakerClear: masked,
    skipAbilityBlocks: masked,
  }
  // TestImmunityAbilities reads GetMovePriority, not the declared priority
  // (abilities.cc:2981-2991). Same masked state as the bridges above. The AI path
  // never sets processingExtraAttacks, so the unguarded value is also the immunity
  // value; Higher Rank still reads it as `effectivePriority` (abilities.cc:8246-8251).
  const effectivePriority = effectiveMovePriorityIgnoringExtraAttacks(
    maskedState,
    attackerId,
    defenderId,
    move.id,
    resolveMoveType(scenario, move.type ?? 'NORMAL').moveType,
    statusDeps,
  )
  scenario.effectivePriority = effectivePriority
  scenario.immunityMovePriority = effectivePriority

  return { move, scenario, maskedState, unmodelled }
}

/**
 * GetMovePriority (battle_main.c:4257-4292) for AI scoring and `isAiFaster`.
 * Resolves the move's dynamic type only when the attacker holds an `onPriority`
 * ability or has `STATUS4_CUTTHROAT` (the only priority branches that read the
 * resolved type); otherwise passes the declared type and skips building the
 * damage scenario.
 */
export function aiMovePriority(
  state: BattleState,
  attackerId: number,
  targetId: number,
  moveId: string,
  deps: AiDamageDeps,
): number {
  const move = deps.moveData(moveId)
  if (!move) return 0
  const attacker = state.battlers[attackerId]
  let resolvedType = move.type ?? 'NORMAL'
  if (attacker && (hasOnPriorityAbility(attacker.mon.abilities) || hasFlag(attacker.statuses4, STATUS4_CUTTHROAT))) {
    const built = buildAiScenario(state, moveId, attackerId, attackerId ^ 1, deps, false)
    if (built) {
      resolvedType = resolveMoveType(built.scenario, resolvedType).moveType
    }
  }
  return effectiveMovePriorityIgnoringExtraAttacks(
    state,
    attackerId,
    targetId,
    moveId,
    resolvedType,
    { dataContext: deps.dataContext, grounding: deps.grounding },
  )
}

/**
 * AI_GetTypeEffectiveness, battle_ai_util.c:858-883 -- the SAME SetBattlerData
 * masking and SetTypeBeforeUsingMove/dynamic-type resolution as AI_CalcDamage
 * (both are handled by reusing calculateMoveDamage, which already resolves
 * dynamic move types and the full type-effectiveness fold internally), but
 * returning only the UQ_4_12 effectiveness multiplier -- callers compare it
 * against `UQ_4_12(2.0)` (2048) themselves, matching every call site in
 * GetMostSuitableMonToSwitchInto.
 */
export function aiGetTypeEffectiveness(state: BattleState, moveId: string, attackerId: number, defenderId: number, deps: AiDamageDeps): { effectiveness: number; unmodelled: string[] } {
  const built = buildAiScenario(state, moveId, attackerId, defenderId, deps)
  if (!built) return { effectiveness: 0, unmodelled: [`move ${moveId}: move data is unavailable`] }
  const result = calculateMoveDamage(built.scenario)
  // Only the type multiplier is read from this result, so the "this move's damage bypasses the
  // formula" notes say nothing here.
  return {
    effectiveness: result.typeEffectiveness,
    unmodelled: [
      ...built.unmodelled,
      ...result.unmodelled.filter((note) => !isUnmodelledBasePowerNote(note, built.move.id, built.move.effect)),
    ],
  }
}

/**
 * AI_CalcDamage, battle_ai_util.c:650-765. Only the `dmg` output is exposed
 * (the `typeEffectiveness` out-parameter is not consumed by any of this
 * batch's callers -- see `aiGetTypeEffectiveness` for that separately).
 */
export function aiCalcDamage(state: BattleState, moveId: string, attackerId: number, defenderId: number, deps: AiDamageDeps): AiDamageResult {
  const built = buildAiScenario(state, moveId, attackerId, defenderId, deps)
  if (!built) return { dmg: 0, unmodelled: [`move ${moveId}: move data is unavailable`] }
  const { move, scenario, maskedState, unmodelled } = built

  // GetParentalBondType's moveType argument is the one CalculateMoveDamage wrote back
  // through its `u8* moveType` (battle_ai_util.c:660-682), not the declared
  // `gBattleMoves[move].type`. With no power the damage call never runs, so fall back to
  // SetTypeBeforeUsingMove + GET_MOVE_TYPE's answer (resolveMoveType).
  let resolvedMoveType = resolveMoveType(scenario, scenario.move.type ?? 'NORMAL').moveType

  // `if (gBattleMoves[move].power) { ... } else { dmg = 0; }` (:665-679).
  let dmg = 0
  if (move.power) {
    const result = calculateMoveDamage(scenario)
    // effectiveMoveType is the type the winning branch actually used (including the
    // type2 case that rewrites *moveType, battle_util.c:7771-7779).
    resolvedMoveType = result.effectiveMoveType
    // calculateMoveDamage warns "not modelled" for moves whose real battle damage bypasses
    // CalculateMoveDamage (basePower.ts UNMODELLED_BASE_POWER_EFFECTS / _MOVE_IDS).
    // AI_CalcDamage never models that damage either: Super Fang, Level Damage, Psywave,
    // Dragon Rage, Endeavor and Final Gambit get their own dynamic-damage branches below
    // (:684-703), and Counter, Mirror Coat, Metal Burst and Bide fall through to the ordinary
    // formula exactly as this port does -- so the effect-keyed note is answered by the C itself.
    // The move-id note is answered the same way: AI_CalcDamage (battle_ai_util.c:650-765) has no
    // Seismic Toss branch, and the one at battle_ai_attack.c:1999-2005 is dead code -- its
    // ScoreMoveDamage (:1930) is reached only from the phase table at battle_ai_new.c:68, whose
    // driver IterateForPhase (battle_ai_new.c:73) has no caller. So the AI estimates the move
    // with the ordinary formula, exactly like this port.
    unmodelled.push(...result.unmodelled.filter((note) => !isUnmodelledBasePowerNote(note, move.id, move.effect)))
    if (!result.isImmune) {
      // DoMoveDamageCalcInternal's `if (typeEffectivenessModifier == UQ_4_12(0)) return -1;`
      // then DoMoveDamageCalc's `if (dmg < 0) return 0;` -- an immune hit is a
      // clean 0 here, NOT the separate `if (dmg==0) dmg=1` floor (that floor
      // only fires inside the randomFactor branch, which AI_CalcDamage's own
      // calls -- randomFactor=FALSE both times -- never take).
      const normalDmg = result.rolls[15] // the C's randomFactor=FALSE call -- no roll spread, i.e. the max (100%) roll.
      const critDmg = result.critRolls ? result.critRolls[15] : normalDmg
      const critChance = result.critChanceDenominator // null === GetInverseCritChance's -1 sentinel (this move/battler can never crit)
      dmg = critChance === null ? normalDmg : idiv(critDmg + normalDmg * (critChance - 1), critChance)
    }
  }

  // MultihitType multihitType = GetMultihitType(battlerAtk, move); if
  // (!multihitType) multihitType = GetParentalBondType(...); (:681-682).
  const attackerBattler = maskedState.battlers[attackerId] as BattlerState
  const defenderBattler = maskedState.battlers[defenderId] as BattlerState
  const attackerHoldEffect = scenario.attacker.condition.resolvedHoldEffect
  const multihitType = resolveMultihitType(attackerBattler, moveId, deps.dataContext.move(moveId), attackerHoldEffect, unmodelled)
  let parentalBondTrigger: ParentalBondTrigger | null = null
  if (!multihitType) {
    parentalBondTrigger = computeParentalBondTrigger(scenario.attacker.abilitySlots, scenario.defender.abilitySlots, {
      moveType: resolvedMoveType,
      declaredMoveType: scenario.move.type ?? 'NORMAL',
      moveFlags: move.flags,
      moveSplit: scenario.move.split ?? 'STATUS',
      weather: scenario.field.weather,
      attackerHeads: scenario.attacker.condition.heads,
    })
  }
  const isMultiHit = multihitType !== null || parentalBondTrigger !== null

  // EFFECT_SUPER_FANG / EFFECT_SUPER_FANG_HAZE (:684-686) vs every other
  // effect (:687-748) -- mutually exclusive branches in the C, ported the
  // same way.
  if (move.effect === 'EFFECT_SUPER_FANG' || move.effect === 'EFFECT_SUPER_FANG_HAZE') {
    dmg = isMultiHit ? Math.max(2, Math.floor((defenderBattler.mon.hp * 5) / 8)) : Math.max(1, Math.floor(defenderBattler.mon.hp / 2))
  } else {
    switch (move.effect) {
      case 'EFFECT_LEVEL_DAMAGE':
      case 'EFFECT_PSYWAVE':
        dmg = attackerBattler.mon.level
        break
      case 'EFFECT_DRAGON_RAGE':
        dmg = 40
        break
      case 'EFFECT_ENDEAVOR':
        dmg = Math.max(0, defenderBattler.mon.hp - attackerBattler.mon.hp)
        break
      case 'EFFECT_FINAL_GAMBIT':
        dmg = attackerBattler.mon.hp
        break
    }

    // The multi-hit multiplier switch, :705-747.
    switch (multihitType) {
      case 'TRIPLE_KICK':
      case 'FOUR_OR_FIVE':
      case 'FIVE':
      case 'BEAT_UP':
        dmg *= 5
        break
      case 'THREE':
        dmg *= move.effect === 'EFFECT_TRIPLE_KICK' ? 6 : 3
        break
      case 'TEN':
        dmg *= 10
        break
      case 'TEN_CAN_MISS':
        dmg *= 6
        break
      case 'TWO_TO_FIVE':
        dmg *= 3
        break
      case 'TWO':
        dmg *= 2
        break
      default: {
        // Must be Parental Bond (multihitType was MULTIHIT_SINGLE and
        // GetParentalBondType supplied a real trigger).
        if (parentalBondTrigger) {
          // GetParentalBondCount's MINION_CONTROL branch reads the global gBattlerAttacker
          // (battle_script_commands.c:1026-1040), which AI_CalcDamage never assigns
          // (battle_ai_util.c:740 passes battlerAtk and nothing in battle_ai_main.c /
          // battle_ai_util.c writes gBattlerAttacker). The sim tracks no such global, so the
          // count below uses the scored attacker instead. Still apply the multiplier with that
          // estimate -- the damage is better modelled than dropped -- but say so.
          if (parentalBondTrigger === 'MINION_CONTROL') {
            unmodelled.push(
              'MINION_CONTROL: GetParentalBondCount reads gBattlerAttacker (battle_script_commands.c:1026-1040), which AI_CalcDamage never sets (battle_ai_util.c:740); the simulator does not track it, so the party scan uses the scored attacker',
            )
          }
          const count = parentalBondCount(parentalBondTrigger, maskedState, attackerId)
          if (typeof count === 'number') {
            let multiplier = 0
            for (let i = 0; i < count; i++) multiplier += getParentalBondMultiplier(parentalBondTrigger, i)
            dmg = applyModifier(multiplier, dmg)
          } else {
            unmodelled.push(count.unmodelled)
          }
        }
      }
    }
  }

  // Handle other multi-strike moves, :750-754. FLAG_TWO_STRIKES's own branch
  // is UNREACHABLE on this pinned build, not merely absent from the emitted
  // data -- not a gap. gBattleMoves is only `extern`-declared in
  // include/pokemon.h; every entry's `.flags` is written entirely by the
  // codegen, and tools/codegen/src/er/move/BattleMovesGenerator.kt:94-126's
  // `bitFlags` list is built from exactly two sources: three HARDCODED names
  // (FLAG_PROTECT_AFFECTED, FLAG_KINGS_ROCK_AFFECTED, FLAG_SHEER_FORCE_BOOST)
  // plus whatever `flag_code_value`/`enum_flag_code_value` each MoveList.proto
  // field declares. FLAG_TWO_STRIKES appears in neither (grep-verified against
  // er-config/MoveList.proto's full option list) -- so `gBattleMoves[move].flags
  // & FLAG_TWO_STRIKES` can never be true for any move the codegen can ever
  // emit, and this branch never fires on the pinned build. Ported as dead code
  // stays dead code, same precedent as GetBestMonDefensive's own commented-out
  // C body (aiSwitching.ts).
  if (moveId === 'MOVE_WATER_SHURIKEN' && attackerBattler.mon.speciesId === 'SPECIES_GRENINJA_ASH') {
    dmg *= 3
  }

  return { dmg, unmodelled }
}

export interface AiDamageRolls {
  /** All 16 non-crit rolls (85%-100%), ascending. */
  rolls: number[]
  /** The same 16 rolls with the crit multiplier forced on, or null when this
   * move/battler combination can never crit. */
  critRolls: number[] | null
  /** Sum of every hit at each roll percentile for a multihit move; null for a
   * single-hit move. */
  totalRolls: number[] | null
  /** calculateMoveDamage's `critChanceDenominator`: 1 is a guaranteed crit, a
   * larger number means the crit lands on one draw in that many, null means the
   * move/battler pair can never crit (see damageResolver.ts resolve, which
   * draws `random16() % denominator === 0`). */
  critChanceDenominator: number | null
  /** Same shape as totalRolls with every hit forced to crit; null when the move
   * is single-hit or can never crit. */
  totalCritRolls: number[] | null
  /** Bad Luck / Bad Omen force the game's 16-way roll to its worst entry
   * (battle_util.c:7815-7821), so only `rolls[0]` is reachable. */
  isForcedMinRoll: boolean
  isImmune: boolean
  unmodelled: string[]
}

/**
 * The damage ENGINE's own 16-roll answer for OUR move, with the attacker's real
 * item and moves -- NOT AI_CalcDamage's blended single number. Builds the same
 * scenario `aiCalcDamage` builds (same `attackerActsFirst`/`defenderIsSwitching`
 * values, because those are the only values the AI path has) but with
 * `masked = false`, so `withAiMasking` does not blank the item/moves the AI has
 * not yet observed. Returns `null` when the move id is unknown, or when its power
 * is 0 and its damage is not one `fixedDamageFor` answers (the same
 * `if (gBattleMoves[move].power)` gate AI_CalcDamage's own damage call takes,
 * battle_ai_util.c:665).
 *
 * Moves whose real damage bypasses the ordinary formula are not reported with
 * the formula's rolls: `isFixedDamageMove` moves replay `fixedDamageFor`'s fixed
 * amount (turn.ts, the port of Cmd_calculatesetdamage and friends) in all 16
 * slots, which also answers their "not modelled" note; EFFECT_BIDE's unported
 * delayed damage is a flat zero and keeps its note. EFFECT_DRAGON_RAGE /
 * EFFECT_PSYWAVE are left on the ordinary formula with their note, since no move
 * in the pinned snapshot uses either and `fixedDamageFor` has no branch for them.
 * Parental Bond is not applied to the fixed amount here (`totalRolls` is null).
 */
export function aiDamageRolls(
  state: BattleState,
  moveId: string,
  attackerId: number,
  defenderId: number,
  deps: AiDamageDeps,
): AiDamageRolls | null {
  const built = buildAiScenario(state, moveId, attackerId, defenderId, deps, false)
  if (!built) return null
  // buildAiScenario already runs the target's slots through suppressSlotsForAlly,
  // which sets abilityShield for a shielded holder; this re-application is kept
  // as the explicit statement of DoesBattlerHaveAbilityShield
  // (battle_util.c:6539-6545): IsSuppressed (:9253-9261) returns FALSE for a
  // shielded holder even under the attacker's Mold Breaker, which calculate.ts
  // applies.
  const targetBattler = state.battlers[defenderId]
  if (targetBattler && hasAbilityShieldItem(targetBattler, deps.dataContext)) {
    built.scenario.defender.abilitySlots = { ...built.scenario.defender.abilitySlots, abilityShield: true }
  }
  const effect = built.move.effect
  const isFixedDamage = isFixedDamageMove(built.move.id, effect)
  // Metal Burst / Comeuppance declare power 0 but are answered by fixedDamageFor,
  // so they must pass this gate; every other power-0 move still returns null.
  if (!built.move.power && !isFixedDamage) return null
  const result = calculateMoveDamage(built.scenario)
  const everyNote = [...built.unmodelled, ...result.unmodelled]
  if (isFixedDamage) {
    // fixedDamageFor already returns damage 0 on fail (Counter / Mirror Coat /
    // Metal Burst with no damage taken this round, Endeavor at target hp <= ours).
    // An immune target keeps 0 too: in the sim the fixed amount only replaces a
    // non-zero result (turn.ts's `isFixedDamage && targetDamage > 0` block).
    const damage = result.isImmune ? 0 : fixedDamageFor(built.maskedState, attackerId, defenderId, effect).damage
    return {
      rolls: Array.from({ length: 16 }, () => damage),
      critRolls: null,
      totalRolls: null,
      critChanceDenominator: null,
      totalCritRolls: null,
      isForcedMinRoll: false,
      isImmune: result.isImmune,
      // This move's script is what fixedDamageFor ports, so its own "not modelled"
      // note is answered; every other note stays.
      unmodelled: everyNote.filter((note) => !isUnmodelledBasePowerNote(note, built.move.id, built.move.effect)),
    }
  }
  if (effect === 'EFFECT_BIDE') {
    // Bide's real damage happens in its delayed release script, which is unported:
    // a flat zero, and the "EFFECT_BIDE: not modelled" note is kept.
    return {
      rolls: Array.from({ length: 16 }, () => 0),
      critRolls: null,
      totalRolls: null,
      critChanceDenominator: null,
      totalCritRolls: null,
      isForcedMinRoll: false,
      isImmune: result.isImmune,
      unmodelled: everyNote,
    }
  }
  return {
    rolls: result.rolls,
    critRolls: result.critRolls,
    totalRolls: result.totalRolls,
    critChanceDenominator: result.critChanceDenominator,
    totalCritRolls: result.totalCritRolls,
    isForcedMinRoll: result.isForcedMinRoll,
    isImmune: result.isImmune,
    unmodelled: everyNote,
  }
}

/**
 * AI_CalcPartyMonDamage, battle_ai_util.c:2429-2440 -- the same estimate with
 * a RESERVE party mon standing in as the attacker (PokemonToBattleMon).
 *
 * Only `gBattleMons[battlerAtk]` (the mon struct) is substituted in the C;
 * `gStatuses3/4`, `gVolatileStructs`, `gRoundStructs` and `gTurnStructs` for
 * that battler slot are untouched globals that keep whatever the PREVIOUS
 * (fainted) occupant left behind. This sim's turn loop never writes any of
 * those for a live battler either (bridge.ts's own BATCH1_GAPS list), so a
 * freshly neutral `createBattlerState` is observably identical to "whatever
 * was already there" -- except `sameMoveTurns`, which turn.ts's deductPp DOES
 * maintain for a live battler, so that one field is carried over explicitly
 * rather than reset.
 *
 * `SimPartyMon` fields used to build the substitute: speciesId, abilityNum, rawStats,
 * moves, pp, hp, maxHp, itemId, types, level, nature, hiddenPowerType,
 * speedDown, abilities, gender, status1 (persists across switches, matching
 * SimPartyMon's own doc). `status2` has no party-mon counterpart (cleared on
 * switch out) and is set to 0, matching a freshly-sent-out mon.
 */
export function aiCalcPartyMonDamage(state: BattleState, moveId: string, attackerId: number, defenderId: number, partyMon: SimPartyMon, deps: AiDamageDeps): AiDamageResult {
  const existing = state.battlers[attackerId]
  const substitute: SimBattleMon = {
    speciesId: partyMon.speciesId as string, // validated non-null by the caller
    abilityNum: partyMon.abilityNum,
    rawStats: partyMon.rawStats,
    moves: partyMon.moves,
    pp: partyMon.pp,
    hp: partyMon.hp,
    maxHp: partyMon.maxHp,
    itemId: partyMon.itemId,
    statStages: [], // overwritten with the neutral set by createBattlerState
    types: partyMon.types,
    level: partyMon.level,
    nature: partyMon.nature,
    hiddenPowerType: partyMon.hiddenPowerType,
    speedDown: partyMon.speedDown,
    abilities: partyMon.abilities,
    gender: partyMon.gender,
    status1: partyMon.status1,
    status2: 0,
  }
  const scratchBattler = {
    ...createBattlerState(attackerId, substitute, existing?.partyIndex ?? 0),
    sameMoveTurns: existing?.sameMoveTurns ?? 0,
  }
  const battlers = state.battlers.slice()
  battlers[attackerId] = scratchBattler
  const substitutedState: BattleState = { ...state, battlers }

  return aiCalcDamage(substitutedState, moveId, attackerId, defenderId, deps)
}
