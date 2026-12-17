// Stat-base helpers split out of calculate.ts: raw-stat comparisons and
// CalculateStat's STAT_SPEED starting point (GetBattlerTotalSpeedStat).

import { computeOnStatModifier } from './abilities/dispatchCalc'
import { battlerHasAbility } from './abilities/dispatch'
import { idiv } from './fixed'
import type { MoveData } from './calculate'
import type { BattlerBattleState, BattleStatKey, FieldBattleState } from './types'

// GetHighestAttackingStatId/GetHighestStatId, src/battle_util.c -- compares RAW
// stats (not stat-staged). Ties favor 'atk' / BattleStatKey's own declared order
// respectively; not independently verified against the C's own tie-break.
export function isHighestAttackingStat(battler: BattlerBattleState, stat: BattleStatKey): boolean {
  const highest = battler.rawStats.atk >= battler.rawStats.spatk ? 'atk' : 'spatk'
  return stat === highest
}
export function isHighestStat(battler: BattlerBattleState, stat: BattleStatKey): boolean {
  const keys: BattleStatKey[] = ['atk', 'def', 'spatk', 'spdef', 'spe']
  let best: BattleStatKey = keys[0]
  for (const k of keys) if (battler.rawStats[k] > battler.rawStats[best]) best = k
  return stat === best
}

export function buildOnStatModifier(
  battler: BattlerBattleState,
  opponent: BattlerBattleState,
  stat: BattleStatKey,
  move: MoveData,
  field: FieldBattleState,
) {
  return computeOnStatModifier(battler.abilitySlots, opponent.abilitySlots, {
    battlerId: 'self',
    statId: stat,
    moveId: move.id,
    weather: field.weather,
    terrain: field.terrain,
    hp: battler.condition.hp,
    maxHp: battler.condition.maxHp,
    hasAnyStatus: battler.condition.status1.size > 0 || battler.condition.hasComatose || battler.condition.hasBloodStainEffect,
    status1: battler.condition.status1,
    isHighestAttackingStat: isHighestAttackingStat(battler, stat),
    isHighestStat: isHighestStat(battler, stat),
    abilityOn: battler.abilityOn,
    boostedStat: battler.boostedStat,
    alliesFainted: battler.alliesFainted,
    isMegaEvolved: battler.condition.isMegaEvolved,
    baseStatTotal: battler.condition.baseStatTotal,
  })
}

// CalculateStat's STAT_SPEED case starts from GetBattlerTotalSpeedStat
// (src/battle_util.c:7165-7167), which runs GetSpeedFromAbilities's own ON_ABILITY
// onStat loop over STAT_SPEED (src/battle_main.c:4166-4172) before returning the
// raw-speed portion. CalculateStat then runs its generic ON_ABILITY onStat loop
// again (src/battle_util.c:7171-7178), so a speed onStat hook (Swift Swim, and
// Propeller Tail which aliases it at src/abilities.cc:10607) fires TWICE. That
// matters here because Speed Force's secondary-stat blend (src/abilities.cc:4557-4561)
// reads `CalculateStat(battler, STAT_SPEED, ..., calculatingSecondary=TRUE)`
// (src/battle_util.c:7196-7200): with Swift Swim x1.5 applied twice the Speed that
// blends into Attack is 246 -> 369 -> 553, not 369.
// GetSpeedFromAbilities also applies the paralysis drop after its onStat loop
// (src/battle_main.c:4185-4186); the volatile-speed branches there
// (:4178-4183) have no scenario field in BattlerBattleState and stay unmodelled.
export function speedStatBase(battler: BattlerBattleState, onStatModifier: (stat: number) => number, calculatingSecondary = false): number {
  let speed = onStatModifier(battler.rawStats.spe)
  if (
    battler.condition.status1.has('STATUS1_PARALYSIS') &&
    !battlerHasAbility(battler.abilitySlots, 'ABILITY_QUICK_FEET', () => false)
  ) {
    speed = idiv(speed, 2)
  }
  // GetBattlerTotalSpeedStat's TOTAL_SPEED_SECONDARY branch (src/battle_main.c:4203-4210)
  // runs only for CalculateStat's recursive secondary Speed lookup (calculatingSecondary=TRUE):
  // Tailwind, else Flying Monotype Champion on the non-player side, doubles; then Swamp
  // divides by 1.5 while grounded. Item effects and extra stat levels come after its :4210
  // return and are added later by CalculateStat's own tail.
  if (calculatingSecondary && battler.secondarySpeedSideModifiers) {
    const mods = battler.secondarySpeedSideModifiers
    if (mods.tailwind || mods.flyingChampion) speed *= 2
    if (mods.swamp) speed = Math.trunc(speed / 1.5)
  }
  return speed
}
