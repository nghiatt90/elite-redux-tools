import type { BattleState, BattlerState, RandomSource } from './state'
import type { AbilitySlots } from '../abilities/dispatch'
import type { DamageResolver } from './turn'
import { isSimAbilitySuppressed, hasAbilityShieldItem } from './statBuffs'
import type { BridgeDeps } from './bridge'
import { calculateMoveDamage } from '../calculate'
import { buildBattlerBattleState, buildFieldBattleState, gapsToUnmodelled } from './bridge'
import type { BridgeDamageResolverDeps } from './damageResolver'

export interface DamageRange {
  min: number
  max: number
  critMin: number
  critMax: number
}

export type DamageRangeResolver = DamageResolver & {
  damageRange(state: BattleState, attackerId: number, targetId: number, moveId: string): DamageRange | null
}

export function magnitudeTier(random: RandomSource): 4 | 5 | 6 | 7 | 8 | 9 | 10 {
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
export function suppressSlots(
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

export function resolveConfusionSelfHit(
  state: BattleState,
  battlerId: number,
  power: number,
  deps: BridgeDamageResolverDeps,
): { damage: number | null; unmodelled: string[] } {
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
}
