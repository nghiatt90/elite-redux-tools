// DamageResolver bridge: assembles the simulator's role-relative state for the
// existing calculateMoveDamage port, then applies the game's final crit and
// random-roll draws. The C order is crit first, then the damage percentile.
// Immune is 0 because the move happened but dealt no HP damage; a missing move
// is null because no move happened. Multi-hit totals deliberately share one
// percentile and one crit decision because calculate.ts documents that
// simplification rather than drawing each hit independently.
//
// Deliberately absent here: accuracy, move effects/status, recoil/drain,
// switching, residuals, and the simulator's untracked turn-history toggles.
// Those remain in unmodelled[] so this seam never presents an incomplete
// number as complete.
//
// FIX CYCLE 6: this resolver no longer draws its own hit count. Before this
// fix it drew 1-2 `deps.random` calls for EVERY move (including single-hit
// ones), which is not where the C draws them at all -- CANCELLER_MULTIHIT_MOVES
// (battle_util.c:3491-3541, ported in attackCanceller.ts) is the real site,
// and it runs BEFORE the accuracy check, not inside damage calc. `scenario.hitCount`
// below now reads attackCanceller.ts's own multiHitCounter, already drawn and
// written onto BattlerState.turn by the time this resolver runs -- see
// DamageCalcScenario.hitCount's own doc (calculate.ts) for the field's wider
// contract as a UI-style "scenario toggle" (this resolver is the ONE caller
// that fills it from a real draw rather than a calculator-page selection).
//
// Unrelenting (MULTIHIT_TWO_TO_FIVE) never actually grants a bonus hit in the
// real game -- GetParentalBondCount (battle_script_commands.c:1010-1044) has no
// case for it, so it falls through to `return 1` and Cmd_attackcanceler's
// `i > 1` gate (:1082-1090) never sets multiHitCounter/parentalBondOn. There is
// no Random() draw for it anywhere, so there is no hidden draw for this
// resolver to port; multiHit.ts's parentalBondHitCount returns hitCount 1 for
// this trigger, matching the C's fall-through.
import type { MoveData, DamageCalcScenario } from '../calculate'
import { calculateMoveDamage, resolveMoveType } from '../calculate'
import type { BattleConstants } from '../types'
import type { MoveBehaviors } from '../basePower'
import { isUnmodelledBasePowerNote } from '../basePower'
import type { TypeChart } from '../typeEffectiveness'
import type { BattleState, BattlerState, RandomSource } from './state'
import type { AbilitySlots } from '../abilities/dispatch'
import type { BridgeDeps } from './bridge'
import { buildBattlerBattleState, buildFieldBattleState, gapsToUnmodelled } from './bridge'
import { STATUS2_DEFENSE_CURL, STATUS4_ELECTRIFIED, STATUS4_PLASMA_FISTS, STATUS_FIELD_ION_DELUGE, STATUS_FIELD_TERRAIN_ANY, hasFlag } from './constants'
import { isBattlerTerrainAffected } from './statusEffects'
import { isSimAbilitySuppressed, hasAbilityShieldItem } from './statBuffs'
import { getBattlerBattleMoveTargetFlags } from './moveTargetFlags'
import { getMoveTargetCount } from '../moveTargetCount'
import { isBattlerAlive, type DamageResolution, type DamageResolveContext, type DamageResolver } from './turn'
import type { ChosenAction } from './turnOrder'
import { effectiveMovePriorityIgnoringExtraAttacks } from './priority'

export interface BridgeDamageResolverDeps extends BridgeDeps {
  moveData(id: string): MoveData | undefined
  typeChart: TypeChart
  inverseTypeChart: TypeChart
  moveBehaviors: MoveBehaviors
  battleConstants: BattleConstants
  random: RandomSource
}

function magnitudeTier(random: RandomSource): 4 | 5 | 6 | 7 | 8 | 9 | 10 {
  const roll = random.random16() % 100
  if (roll < 5) return 4
  if (roll < 15) return 5
  if (roll < 35) return 6
  if (roll < 65) return 7
  if (roll < 85) return 8
  if (roll < 95) return 9
  return 10
}

/**
 * Blank every slot `isSimAbilitySuppressed` reports as suppressed for one battler.
 * BattlerHasAbility (battle_util.c:9271-9279) and GetAbilityAtIndex (:9263-9269)
 * both gate on IsSuppressed (:9254-9261), whose Neutralizing Gas / Gastro Acid
 * clause has no `battler != gBattlerAttacker` guard -- so attacker, defender, and
 * defender-ally slots are all suppressed before calculate.ts reads them.
 * `checkMoldBreaker` stays FALSE because calculate.ts applies Mold Breaker itself.
 */
function suppressSlots(
  state: BattleState,
  battler: BattlerState,
  slots: AbilitySlots,
  attackerId: number,
  dataContext: BridgeDeps['dataContext'],
): AbilitySlots {
  const live = (id: string | null): string | null =>
    id && !isSimAbilitySuppressed(state, battler, id, false, attackerId, false, dataContext) ? id : null
  const suppressed: AbilitySlots = {
    ability: live(slots.ability),
    innates: [live(slots.innates[0]), live(slots.innates[1]), live(slots.innates[2])],
  }
  // DoesBattlerHaveAbilityShield, battle_util.c:6539-6545: IsSuppressed returns
  // `!DoesBattlerHaveAbilityShield(battler)` for its Mold Breaker branch too, so
  // the engine must skip Mold Breaker for a shielded holder. The flag only
  // matters while true; keep the absent case off the object so the existing
  // callers' slot shapes are unchanged.
  return hasAbilityShieldItem(battler, dataContext) ? { ...suppressed, abilityShield: true } : suppressed
}

export function createBridgeDamageResolver(deps: BridgeDamageResolverDeps): DamageResolver {
  /** Everything calculateMoveDamage reads for one attacker/target/move, built
   * from sim state. Split out of `resolve` so the accuracy check's
   * type-effectiveness-only call (see `typeEffectiveness` below) builds the
   * same scenario instead of a second, subtly different one.
   *
   * `drawRandom` gates the two scenario fields whose values come from a
   * Random() draw -- Magnitude's tier and MISC_EFFECT_DOUBLE_DAMAGE. Both only
   * feed the base-power stage, which type effectiveness never reads, so the
   * type-effectiveness call passes false and consumes no draw; GetTotalAccuracy
   * itself draws nothing, and the accuracy check must not shift the stream
   * ahead of the damage step's own crit/roll draws. */
  function buildScenarioFor(
    state: BattleState,
    attackerId: number,
    targetId: number,
    move: MoveData,
    context: DamageResolveContext,
    drawRandom: boolean,
    fixedBasePower?: number,
  ): { scenario: DamageCalcScenario; unmodelled: string[] } {
  const roles = { attackerId, defenderId: targetId }
  const attacker = buildBattlerBattleState(state, attackerId, roles, deps)
  const defender = buildBattlerBattleState(state, targetId, roles, deps)
  const field = buildFieldBattleState(state, roles, deps)
  // GetMoveTargetCount(move, battlerAtk, battlerDef), battle_util.c:6761-6781,
  // whose >= 2 answer gives CalcFinalDmg's x0.75 multi-target term (:7498). The
  // flag is the DYNAMIC one (GetBattlerBattleMoveTargetFlags, :128-149 -- the
  // same call accuracyBridge.ts/moveEnd.ts make), because an ability or terrain
  // can widen a SELECTED move to BOTH. Aliveness is IsBattlerAlive (:6685-6694);
  // a battler's partner is `id ^ 2` (BATTLE_PARTNER). In singles the partner ids
  // are past battlersCount, so they read dead and BOTH reduces to 1 -- there is
  // deliberately no singles special case here.
  const statusDeps = { dataContext: deps.dataContext, grounding: deps.grounding }
  const targetFlag = getBattlerBattleMoveTargetFlags(state, attackerId, move.id, deps.dataContext.move(move.id), deps, statusDeps)
  const targetCount = getMoveTargetCount({
    moveId: move.id,
    targetFlag,
    atkAlive: isBattlerAlive(state, attackerId),
    defAlive: isBattlerAlive(state, targetId),
    defPartnerAlive: isBattlerAlive(state, targetId ^ 2),
    atkPartnerAlive: isBattlerAlive(state, attackerId ^ 2),
  })
  // CalcFinalDmg's three ally-ability reducers (:7637-7640) are each
  // BATTLER_HAS_ABILITY_AND_ALIVE(BATTLE_PARTNER(battlerDef), ability, TRUE),
  // and BATTLER_HAS_ABILITY_AND_ALIVE is IsBattlerAlive(b) && BattlerHasAbility(b,
  // ability, TRUE) (include/battle_util.h:74). BattlerHasAbility runs the slot
  // through IsSuppressed (battle_util.c:9271-9279 -> :9255-9261), so a partner
  // under Gastro Acid, or any partner while Neutralizing Gas is active, must not
  // feed a reducer even though its raw slots name the ability. The bridge carries
  // the RAW slots, so blank the suppressed ones here before the engine reads them.
  // `checkMoldBreaker` stays FALSE: calculate.ts:1417-1424 applies Mold Breaker
  // itself to these same slots. `null` means no alive partner (every singles
  // scenario) and reads as zero reducers.
  const defenderPartnerId = targetId ^ 2
  const defenderPartner = state.battlers[defenderPartnerId]
  const defenderAllyAbilitySlots =
    isBattlerAlive(state, defenderPartnerId) && defenderPartner
      ? suppressSlots(state, defenderPartner, buildBattlerBattleState(state, defenderPartnerId, roles, deps).battler.abilitySlots, attackerId, deps.dataContext)
      : null
  // TestImmunityAbilities scans every living battler on the other side than the
  // TARGET, except the attacker (computeIsImmune scans the attacker separately).
  // With an ordinary target this is the attacker's partner, as before; when the
  // target is the attacker's own partner it is both foes, which the old
  // attacker-partner-only field never tested (battle_util.c:8953-8964 +
  // abilities.cc:190-198). Built like the defender's partner above: alive only,
  // suppression applied per holder.
  const targetFoeAbilitySlots: AbilitySlots[] = []
  for (let id = 0; id < state.battlersCount; id++) {
    if (id === attackerId || (id & 1) === (targetId & 1)) continue
    if (!isBattlerAlive(state, id)) continue
    const foe = state.battlers[id]
    if (!foe) continue
    targetFoeAbilitySlots.push(suppressSlots(state, foe, foe.mon.abilities, attackerId, deps.dataContext))
  }
  const attackerBattlerState = state.battlers[attackerId]!
  const defenderBattlerState = state.battlers[targetId]!
  const attackerBattler = {
    ...attacker.battler,
    abilitySlots: suppressSlots(state, attackerBattlerState, attacker.battler.abilitySlots, attackerId, deps.dataContext),
  }
  const defenderBattler = {
    ...defender.battler,
    abilitySlots: suppressSlots(state, defenderBattlerState, defender.battler.abilitySlots, attackerId, deps.dataContext),
  }
  const unmodelled = [
    ...gapsToUnmodelled(attacker.gaps).map((gap) => `attacker.${gap}`),
    ...gapsToUnmodelled(defender.gaps).map((gap) => `defender.${gap}`),
    ...gapsToUnmodelled(field.gaps),
  ]
  // attackerFinalItemMultiplier (calculate.ts:1219-1222) is the ONLY real
  // consumer of sameMoveTurnsInARow -- HOLD_EFFECT_METRONOME's per-move-in-
  // a-row damage boost, for ANY move the attacker uses. It is not keyed on
  // Echoed Voice: this dataset's MOVE_ECHOED_VOICE has effect
  // EFFECT_TRIPLE_KICK (not EFFECT_ECHOED_VOICE, which appears nowhere in
  // moves.json), so basePower.ts's EFFECT_ECHOED_VOICE case is unreachable
  // and Echoed Voice's own power scaling is Triple-Kick-shaped, not tied to
  // this toggle at all.
  //
  // No longer a gap: turn.ts's deductPp now maintains
  // BattlerState.sameMoveTurns for real (Cmd_ppreduce,
  // battle_script_commands.c:1486-1493). It is always 0 for the scenarios
  // this batch represents, which is the C's own value: the increment branch
  // needs parentalBondOn > 0 AND parentalBondOn != parentalBondInitialCount
  // (a later Parental Bond hit), and Cmd_ppreduce returns at :1472 for those
  // hits (HITMARKER_NO_ATTACKSTRING, :4903) before reaching it. On the first
  // hit both counters are the full count, so the reset branch runs. See
  // state.ts's sameMoveTurns doc.
  // Rollout / Ice Ball / Flame Wheel read gVolatileStructs[atk].rolloutCounter AFTER Cmd_handlerollout bumped it (turn.ts runs that
  // before this call, as BattleScript_EffectRollout does, data/battle_scripts_1.s:5125-5132) and STATUS2_DEFENSE_CURL (:6813-6821).
  // tryfling (hitScripts.ts) emptied the slot already; Fling's power and a Gem's type read the item it recorded.
  const flungId = move.effect === 'EFFECT_FLING' ? attackerBattlerState.turn.flungItem : null
  const flungData = flungId ? deps.dataContext.item(flungId) : undefined
  // Beat Up's hit k is powered by party slot k (CalcBeatUpPower, battle_util.c:101-116: `party[gBattleCommunication[0] - 1]`,
  // which BattleScript_EffectBeatUp's Gen 5+ branch raises by one per hit, data/battle_scripts_1.s:5775-5779), whether or not
  // that slot is a mon that counted toward the hit total. An empty slot reads gBaseStats[SPECIES_NONE].baseAttack, which is 0.
  let beatUpBaseAttack = attacker.battler.rawStats.atk
  if (move.effect === 'EFFECT_BEAT_UP') {
    if (context.hitIndex === undefined) {
      unmodelled.push('beatUpBaseAttack and beatUpHitCount are not tracked by the simulator')
    } else {
      const slotSpecies = state.sides[attackerId & 1].party[context.hitIndex]?.speciesId ?? null
      beatUpBaseAttack = slotSpecies ? (deps.dataContext.species(slotSpecies)?.baseStats.atk ?? 0) : 0
    }
  }
  const scenario: DamageCalcScenario = {
    move,
    fixedBasePower,
    attacker: attackerBattler,
    defender: defenderBattler,
    field: field.field,
    typeChart: deps.typeChart,
    inverseTypeChart: deps.inverseTypeChart,
    moveBehaviors: deps.moveBehaviors,
    battleConstants: deps.battleConstants,
    attackerActsFirst: !context.targetHasActedThisTurn,
    sameMoveTurnsInARow: state.battlers[attackerId]!.sameMoveTurns,
    // CANCELLER_MULTIHIT_MOVES (attackCanceller.ts) already drew this and
    // wrote it onto TurnState before the accuracy check ran -- see this
    // module's own header. 0 when unset: resolveHitPlan (multiHit.ts)
    // does not read scenarioHitCount at all for an ordinary single-hit
    // move with no Parental Bond ability, so the placeholder is inert for
    // every move this batch's own defects actually touch (see header for
    // the one pre-existing exception this value cannot fix).
    hitCount: state.battlers[attackerId]!.turn.multiHitCounter,
    defenderIsSwitching: Boolean(context.defenderIsSwitching),
    magnitudeTier: drawRandom && move.effect === 'EFFECT_MAGNITUDE' ? magnitudeTier(deps.random) : null,
    attackerRolloutCounter: Math.min(3, Math.max(0, attackerBattlerState.volatiles.rolloutCounter)) as 0 | 1 | 2 | 3,
    attackerHasDefenseCurl: hasFlag(attackerBattlerState.mon.status2, STATUS2_DEFENSE_CURL),
    // CalcMoveBasePower reads the ATTACKER's OWN gRoundStructs entry, whoever dealt the hit --
    // EFFECT_FOCUS_PUNCH's 40-power override (battle_util.c:6851-6852) and MOVE_SELF_DESTRUCT's
    // doubling (:6901-6903). Any damager counts: an ally, or a foe that is not this move's target.
    // Cmd_datahpupdate (:1935-1959) skips BOTH writes under HITMARKER_PASSIVE_DAMAGE, so poison /
    // weather / recoil leave them at 0. `condition.wasDamagedThisTurnBy` is role-relative (bridge.ts
    // matches the damager against the declared attacker/defender) and its `damaged` flag is set by
    // passive damage too, so it is the wrong source on both counts.
    attackerWasHitThisTurn: attackerBattlerState.round.physicalDmg > 0 || attackerBattlerState.round.specialDmg > 0,
    // Without a hitIndex DamageContext's one-representative stand-in applies (the attacker's own Attack, with the gap
    // reported above); with one, the hit's own party slot (beatUpBaseAttack above).
    beatUpBaseAttack,
    beatUpHitCount: 1,
    // GetParentalBondCount's MINION_CONTROL branch (battle_script_commands.c:1023-1040). Cmd_attackcanceler
    // (:1082-1091) stored the live party count in parentalBondInitialCount and never changes it for the
    // rest of the sequence (only parentalBondOn moves), so this is that count on every hit.
    minionControlCount:
      attackerBattlerState.turn.parentalBondTrigger === 'ABILITY_MINION_CONTROL'
        ? attackerBattlerState.turn.parentalBondInitialCount
        : undefined,
    defenderUsedGlaiveRush: false,
    singleHitIndex: context.hitIndex,
    // MISC_EFFECT_TOOK_DAMAGE_BOOST (battle_util.c:6869-6871) and MISC_EFFECT_DOUBLE_DAMAGE (:6872-6874): the latter's
    // Random() is drawn inside CalcMoveBasePower, i.e. before the damage roll below.
    // GetMoveTypeInternal's Normal-to-Electric overrides (battle_main.c:5196-5198)
    attackerElectrified: hasFlag(attackerBattlerState.statuses4, STATUS4_ELECTRIFIED),
    ionDelugeActive: hasFlag(state.field.statuses, STATUS_FIELD_ION_DELUGE),
    attackerPlasmaFists: hasFlag(attackerBattlerState.statuses4, STATUS4_PLASMA_FISTS),
    // IsBattlerTerrainAffected(battlerAtk, STATUS_FIELD_TERRAIN_ANY) for the
    // Terrain Pulse type gate (battle_util.c:4901-4928, battle_main.c:5173-5191).
    // The sim's grounding model carries everything the C's check reads for the
    // user (including Ingrain/Smacked Down/Magnet Rise and allowTerrainIfAirborne),
    // so resolveMoveType never has to guess. Only Terrain Pulse reads it.
    attackerTerrainAffected:
      move.effect === 'EFFECT_TERRAIN_PULSE'
        ? isBattlerTerrainAffected(state, attackerId, STATUS_FIELD_TERRAIN_ANY, { dataContext: deps.dataContext, grounding: deps.grounding })
        : undefined,
    attackerTimesDamaged: state.sides[attackerId & 1]?.timesDamaged[attackerBattlerState.partyIndex] ?? 0,
    miscDoubleDamage:
      drawRandom && move.miscEffect === 'MISC_EFFECT_DOUBLE_DAMAGE' ? deps.random.random16() % 100 < move.effectChance : undefined,
    flungItem: flungId
      ? { id: flungId, holdEffect: flungData?.resolvedHoldEffect ?? null, holdEffectType: flungData?.holdEffectType?.replace(/^TYPE_/, '') ?? null }
      : null,
    targetCount,
    defenderAllyAbilitySlots,
    targetFoeAbilitySlots,
    // GetBattlerSide(attacker) == GetBattlerSide(battler) for Queenly Majesty's
    // side test (abilities.cc:2985-2986): ids 0/2 are one side, 1/3 the other.
    attackerOnTargetSide: (attackerId & 1) === (targetId & 1),
  }
  // TestImmunityAbilities reads GetMovePriority, not the declared priority
  // (abilities.cc:2981-2991). The scenario above is complete, so resolveMoveType
  // can run without recursing into buildScenarioFor. Higher Rank's offensive
  // multiplier reads GetMovePriority with no extra-attack check, so it gets the
  // unguarded value (abilities.cc:8246-8251).
  const effectivePriority = effectiveMovePriorityIgnoringExtraAttacks(
    state,
    attackerId,
    targetId,
    move.id,
    resolveMoveType(scenario, move.type ?? 'NORMAL').moveType,
    statusDeps,
  )
  scenario.effectivePriority = effectivePriority
  scenario.immunityMovePriority = state.processingExtraAttacks ? 0 : effectivePriority
  return { scenario, unmodelled }
  }

  return {
    resolve(state: BattleState, attackerId: number, targetId: number, action: ChosenAction, context: DamageResolveContext = { targetHasActedThisTurn: false }): DamageResolution {
      if (action.action !== 'USE_MOVE' || !action.chosenMove) return { targetDamage: null, attackerDamage: null, unmodelled: [] }
      const declaredMove = deps.moveData(action.chosenMove.id)
      // Cmd_damagecalc (battle_script_commands.c:1598-1611) passes gQueuedExtraAttackData[0].movePower as
      // CalculateMoveDamage's fixedBasePower, and CalcMoveBasePowerAfterModifiers substitutes it for the base
      // power only (battle_util.c:6969). Carried as its own scenario field, not as a replacement for move.power:
      // CalcFinalDmg (:7503-7505) still hands the DECLARED power to CalculateAbilityMultipliers, so Technician
      // (abilities.cc:1626-1630) must keep reading the move's own power, not this override.
      const extra = state.processingExtraAttacks ? state.currentExtraAttack : null
      const fixedBasePower =
        declaredMove && extra?.movePower && extra.attacker === attackerId && extra.move === declaredMove.id
          ? extra.movePower
          : undefined
      const move = declaredMove
      if (!move) return { targetDamage: null, attackerDamage: null, unmodelled: [`move ${action.chosenMove.id}: move data is unavailable`] }
      // A STATUS split normally means a status effect, which this resolver does
      // not model. The exception is a move the codegen gives NO behaviour: that
      // lands on EFFECT_HIT (proto3 default, MoveBehavior.proto:19) and runs
      // BattleScript_EffectHit's damagecalc like any damaging move -- Cmd_damagecalc
      // never consults the split, CalcMoveBasePower floors the 0 power to 1
      // (battle_util.c:6932), and CalcTypeEffectivenessMultiplier keeps only the
      // immunity (modifier 0) while flattening everything else to 1.0 (:7992).
      // MOVE_TEMPEST_STORM is the only such move in the data.
      if (move.split === 'STATUS' && move.effect !== null) {
        return { targetDamage: null, attackerDamage: null, unmodelled: ['status effects are not modelled yet'] }
      }

      const { scenario, unmodelled } = buildScenarioFor(state, attackerId, targetId, move, context, true, fixedBasePower)
      const result = calculateMoveDamage(scenario)
      unmodelled.push(...result.unmodelled)
      if (result.isImmune) return { targetDamage: 0, attackerDamage: null, unmodelled, absorbingAbility: result.absorbingAbility ?? null }

      // Cmd_critcalc runs before Cmd_damagecalc (battle_script_commands.c:1568-1585). A later hit of a multi-hit move arrives
      // with the turn loop's own gCritRoll (MakeCritRoll(), :1586, drawn at MOVEEND_MULTIHIT_MOVE :4885); SetCritFlag
      // (:1588-1594) tests `!(critRoll % critChance)`, and the loop's roll is Random() % 24, so the divisors 24/8/2/1 of
      // sCriticalHitChance (:1510) all divide it exactly.
      const denominator = result.critChanceDenominator
      const crit =
        denominator === 1 ||
        (denominator !== null && (context.critRoll !== undefined ? context.critRoll : deps.random.random16()) % denominator === 0)
      // battle_util.c:7790-7795 uses r = Random()%16 and indexes the ascending
      // 85..100% result arrays as 15-r; Bad Luck forces r=15.
      const roll = result.isForcedMinRoll ? 15 : deps.random.random16() % 16
      const values = result.hitCount === null
        ? (crit ? result.critRolls : result.rolls)
        : (crit ? result.totalCritRolls : result.totalRolls)
      if (!values) return { targetDamage: null, attackerDamage: null, unmodelled, absorbingAbility: null }
      if (result.hitCount !== null) unmodelled.push('multi-hit per-hit rolls and crits are not independently drawn')
      return {
        targetDamage: values[15 - roll],
        attackerDamage: null,
        unmodelled,
        absorbingAbility: null,
        isCriticalHit: crit,
        berryReduced: Boolean(result.berryReduced),
        isSuperEffective: result.typeEffectiveness >= 8192,
        resolvedMoveType: result.effectiveMoveType,
      }
    },

    /** CalcTypeEffectivenessMultiplier (battle_util.c:7985-7996) for one move,
     * as the UQ_4_12 value the damage step itself reports. GetTotalAccuracy's
     * onAccuracy loop (:1354-1362) runs BEFORE the damage step, so Fatal
     * Precision and its aliases (abilities.cc:4397-4407) need this number
     * before the accuracy roll; `resolve` above cannot supply it without
     * dealing damage and drawing the crit/roll RNG.
     *
     * Deterministic and side-effect free: buildScenarioFor with drawRandom
     * false draws nothing, and calculateMoveDamage draws nothing (it reports
     * all 16 rolls). Calling this before the accuracy roll therefore leaves the
     * random stream exactly where Cmd_accuracycheck expects it.
     *
     * `effectiveMoveType` is Cmd_attackcanceler's GET_MOVE_TYPE after its own type2
     * write (battle_script_commands.c:1046-1056), i.e. calculateMoveDamage's
     * `cancellerMoveType`: for a `type2` move whose primary type was NOT retyped, the
     * type2 pick of battle_util.c:7775-7785 (type2 wins only when its damage is strictly
     * higher); for one that WAS retyped (an -ate ability, Electrify, ...) the retyped
     * type, because `!gBattleStruct->dynamicMoveType` is the pick's own gate. Camouflage
     * reads it; the accuracy check ignores it. */
    typeEffectiveness(state: BattleState, attackerId: number, targetId: number, moveId: string, context: DamageResolveContext = { targetHasActedThisTurn: false }) {
      const move = deps.moveData(moveId)
      if (!move) return { effectiveness: null, unmodelled: [`move ${moveId}: move data is unavailable`] }
      // CalcTypeEffectivenessMultiplier forces SPLIT_STATUS back to UQ_4_12(1.0) (:7992); the
      // accuracy check's own gate already excludes status moves (abilities.cc:4399's
      // CHECK_NOT(IS_MOVE_STATUS(move))) and Camouflage only needs this for a type2 move. Not a
      // number to guess.
      if (move.split === 'STATUS') return { effectiveness: null, unmodelled: [`move ${moveId}: type effectiveness is not computed for status moves`] }
      const { scenario, unmodelled } = buildScenarioFor(state, attackerId, targetId, move, context, false)
      const result = calculateMoveDamage(scenario)
      // Only the type multiplier and the chosen type are read here, so the "this move's real
      // damage bypasses the formula" notes (basePower.ts UNMODELLED_BASE_POWER_EFFECTS /
      // _MOVE_IDS) answer a question this call never asks: the chart's answer is complete
      // regardless of whether the damage itself is. Every other note is still the caller's to see.
      return {
        effectiveness: result.typeEffectiveness,
        effectiveMoveType: result.cancellerMoveType,
        unmodelled: [
          ...unmodelled,
          ...result.unmodelled.filter((note) => !isUnmodelledBasePowerNote(note, move.id, move.effect)),
        ],
      }
    },

    /** Deterministic, side-effect-free damage range for ONE hit of `moveId`
     * from `attackerId` on `targetId`: the lowest and highest of
     * calculateMoveDamage's 16 non-crit rolls and its crit-forced row. Reuses
     * `buildScenarioFor` (drawRandom false, so no Magnitude tier or
     * MISC_EFFECT_DOUBLE_DAMAGE draw) -- the same scenario the real hit's
     * `resolve` builds, not aiCalcDamage's estimate. A status move with an
     * effect, an immune target, or any result with no damage gives all zeros;
     * a move whose crit is impossible reports its non-crit row for the crit
     * bounds, matching `resolve`'s null-denominator fallback. */
    damageRange(state: BattleState, attackerId: number, targetId: number, moveId: string) {
      const move = deps.moveData(moveId)
      if (!move) return null
      // Same gate resolve uses: a STATUS split with an effect is a status move,
      // while one with no effect lands on EFFECT_HIT and still runs the damage
      // formula (MoveBehavior.proto:19; MOVE_TEMPEST_STORM is the only such move).
      if (move.split === 'STATUS' && move.effect !== null) return { min: 0, max: 0, critMin: 0, critMax: 0 }
      const { scenario } = buildScenarioFor(state, attackerId, targetId, move, { targetHasActedThisTurn: false }, false)
      const result = calculateMoveDamage(scenario)
      if (result.isImmune) return { min: 0, max: 0, critMin: 0, critMax: 0 }
      // `rolls` is one hit's ascending 16-step range (hit 0), not totalRolls.
      const non = result.rolls
      const crit = result.critRolls ?? non
      return {
        min: non[0] ?? 0,
        max: non[non.length - 1] ?? 0,
        critMin: crit[0] ?? 0,
        critMax: crit[crit.length - 1] ?? 0,
      }
    },

    /** GetMoveTypeInternal's answer for one move use, with no damage, no RNG draw
     * and no state mutation -- see DamageResolver.moveType's own doc (turn.ts).
     * Camouflage (battle_script_commands.c:4415-4427) writes this into the
     * protector's type3, so it must be the SAME resolution CalcMoveBasePower and
     * CalcTypeEffectivenessMultiplier read, not a second partial copy: both go
     * through calculate.ts's resolveMoveType. */
    moveType(state: BattleState, attackerId: number, targetId: number, moveId: string) {
      const move = deps.moveData(moveId)
      if (!move) return { moveType: null, unmodelled: [`move ${moveId}: move data is unavailable`] }
      // drawRandom false, same reason as typeEffectiveness above: the type stage
      // reads nothing that comes from a Random() draw, and this call may happen
      // between two draws of the move's own script (MOVEEND_PROTECT_LIKE_EFFECT
      // runs after damagecalc), so it must not shift the stream.
      const { scenario, unmodelled } = buildScenarioFor(state, attackerId, targetId, move, { targetHasActedThisTurn: false }, false)
      // buildScenarioFor already filtered scenario.attacker.abilitySlots via suppressSlots.
      const resolved = resolveMoveType(scenario, move.type ?? 'NORMAL')
      // Type resolution never reads Beat Up's per-hit base Attack (its type comes from
      // GetMoveTypeInternal alone, battle_main.c:5093-5204), so that note answers a
      // question this call does not ask.
      return {
        moveType: resolved.moveType,
        unmodelled: [
          ...unmodelled.filter((note) => !note.startsWith('beatUpBaseAttack and beatUpHitCount')),
          ...resolved.unmodelled,
        ],
      }
    },

    confusionSelfHit(state: BattleState, battlerId: number, power: number) {
      // MOVE_NONE is a physical NORMAL move with power 0 (moves.json); the C overrides the power and passes TYPE_MYSTERY
      // as the move type, so there is no STAB and no type effectiveness.
      const moveNone = deps.moveData('MOVE_NONE')
      if (!moveNone) return { damage: null, unmodelled: ['confusion self-hit: MOVE_NONE data is unavailable'] }
      const roles = { attackerId: battlerId, defenderId: battlerId }
      const self = buildBattlerBattleState(state, battlerId, roles, deps)
      const selfState = state.battlers[battlerId]
      const selfBattler = selfState
        ? { ...self.battler, abilitySlots: suppressSlots(state, selfState, self.battler.abilitySlots, battlerId, deps.dataContext) }
        : self.battler
      const field = buildFieldBattleState(state, roles, deps)
      const unmodelled = [...gapsToUnmodelled(self.gaps).map((gap) => `attacker.${gap}`), ...gapsToUnmodelled(field.gaps)]
      const result = calculateMoveDamage({
        move: { ...moveNone, power, type: 'MYSTERY' },
        attacker: selfBattler,
        defender: selfBattler,
        field: field.field,
        typeChart: deps.typeChart,
        inverseTypeChart: deps.inverseTypeChart,
        moveBehaviors: deps.moveBehaviors,
        battleConstants: deps.battleConstants,
        attackerActsFirst: false,
        sameMoveTurnsInARow: 0,
        hitCount: 0,
        defenderIsSwitching: false,
        magnitudeTier: null,
        attackerRolloutCounter: 0,
        attackerHasDefenseCurl: false,
        attackerWasHitThisTurn: false,
        beatUpBaseAttack: self.battler.rawStats.atk,
        beatUpHitCount: 1,
        defenderUsedGlaiveRush: false,
      })
      unmodelled.push(...result.unmodelled)
      // randomFactor is 0 in the C call, so the roll is the full-damage entry (index 15 of the ascending 85-100% array).
      return { damage: result.isImmune ? 0 : (result.rolls?.[15] ?? null), unmodelled }
    },
  }
}
