// GetSpeedFromAbilities, src/battle_main.c:4167-4189.
//
// Ports the ability speed loop and the Quick Feet exemption from the paralysis speed drop.
// Dispatches the engine ability registry's impl.onStat hooks in reverse slot order (innate3 .. ability),
// skipping suppressed slots. Flags are shared across all hooks within one GetSpeedFromAbilities call.

import type { BattleState, BattlerState } from './state'
import type { SimDataContext } from './dataContext'
import type { GroundingContext } from './grounding'
import type { BattleStatKey } from '../types'
import type { OnStatContext } from '../abilities/types'
import type { AbilitySlots } from '../abilities/dispatch'
import { battlerSide } from './turnOrder'
import { forEachAbility } from '../abilities/dispatch'
import { isApplyOnFlagAppropriate } from '../abilities/applyOn'
import { resolveEffectiveMoveType } from '../abilities/dispatchCalc'
import {
  battlerHasSimAbility,
  isBattlerWeatherAffected,
  getHighestStatId,
  isSimAbilitySuppressed,
} from './statBuffs'
import { isBattlerAlive } from './turn'
import { getAbilityStateOf } from './endTurn'
import { weatherFromBitfield, terrainFromFieldStatuses, status1ToSet } from './bridge'
import { STAT_SPEED } from './constants'
// Ensure the ability registry is populated
import '../abilities/impl/index'

export interface SpeedAbilitiesDeps {
  dataContext: SimDataContext
  grounding: GroundingContext
  statStageRatios: [number, number][]
}

/**
 * HasAnyStatusOrAbility, src/battle_util.c:9247-9252.
 * True if status1 is nonzero, or battler has alwaysSleeping (Comatose / Dreamscape),
 * or Blood Stain on a non-Ghost non-Rock mon (battle_util.c:8995-9004).
 */
export function hasAnyStatusOrAbility(
  state: BattleState,
  battler: BattlerState,
  dataContext: SimDataContext,
): boolean {
  if (battler.mon.status1 !== 0) return true
  if (
    battlerHasSimAbility(state, battler, 'ABILITY_COMATOSE', false, battler.id, false, dataContext) ||
    battlerHasSimAbility(state, battler, 'ABILITY_DREAMSCAPE', false, battler.id, false, dataContext)
  ) {
    return true
  }
  if (
    !battler.mon.types.includes('GHOST') &&
    !battler.mon.types.includes('ROCK') &&
    battlerHasSimAbility(state, battler, 'ABILITY_BLOOD_STAIN', false, battler.id, false, dataContext)
  ) {
    return true
  }
  return false
}

/**
 * BATTLER_HAS_ABILITY(battlerId, ABILITY_QUICK_FEET), src/battle_main.c:4185.
 * Exempts the holder from the paralysis speed drop.
 */
export function hasQuickFeet(
  state: BattleState,
  battlerId: number,
  deps: { dataContext: SimDataContext },
): boolean {
  const battler = state.battlers[battlerId]
  if (!battler) return false
  return battlerHasSimAbility(state, battler, 'ABILITY_QUICK_FEET', false, battlerId, false, deps.dataContext)
}

/**
 * GetSpeedFromAbilities loop, src/battle_main.c:4167-4176.
 *
 * Loops over all battlers (alive, or the stat owner even if fainted), runs unsuppressed
 * abilities with onStat where isApplyOnFlagAppropriate is satisfied, and truncates speed
 * at each step.
 */
export function applySpeedAbilities(
  state: BattleState,
  battlerId: number,
  moveId: string | null,
  speed: number,
  deps: SpeedAbilitiesDeps,
): number {
  const statOwnerBattler = state.battlers[battlerId]
  if (!statOwnerBattler) return speed

  const flags = { nonStackingRuin: false, nonStackingEternalFlower: false }

  const weather = isBattlerWeatherAffected(state, battlerId, state.field.weather, {
    dataContext: deps.dataContext,
    grounding: deps.grounding,
  })
    ? weatherFromBitfield(state.field.weather).weather
    : 'NONE'

  const terrain = deps.grounding.isCluelessOnField ? null : terrainFromFieldStatuses(state.field.statuses)

  const hasAnyStatus = hasAnyStatusOrAbility(state, statOwnerBattler, deps.dataContext)

  const status1 = status1ToSet(statOwnerBattler.mon.status1)

  const isHighestStat = getHighestStatId(state, battlerId, deps.statStageRatios) === STAT_SPEED

  const species = deps.dataContext.species(statOwnerBattler.mon.speciesId)
  const isMegaEvolved = (species?.megas?.length ?? 0) > 0 || (species?.primals?.length ?? 0) > 0

  const statOwnerHasEternalFlower = battlerHasSimAbility(
    state,
    statOwnerBattler,
    'ABILITY_ETERNAL_FLOWER',
    false,
    battlerId,
    false,
    deps.dataContext,
  )

  const alliesFainted = state.sides[battlerSide(battlerId)].faintedCount

  let moveType: string | undefined = undefined
  if (moveId) {
    const moveData = deps.dataContext.move(moveId)
    const baseType = (moveData?.type ?? 'NORMAL').replace(/^TYPE_/, '')
    // resolveEffectiveMoveType has no suppression parameter -- pass a copy of the
    // holder's slots with suppressed ids nulled out so the onMoveType loop skips them.
    const live = (id: string | null): string | null =>
      id && !isSimAbilitySuppressed(state, statOwnerBattler, id, false, battlerId, false, deps.dataContext)
        ? id
        : null
    const attackerSlots: AbilitySlots = {
      ability: live(statOwnerBattler.mon.abilities.ability),
      innates: [
        live(statOwnerBattler.mon.abilities.innates[0]),
        live(statOwnerBattler.mon.abilities.innates[1]),
        live(statOwnerBattler.mon.abilities.innates[2]),
      ],
    }
    moveType = resolveEffectiveMoveType(attackerSlots, moveId, baseType, moveData?.flags ?? {}).moveType
  }

  const ownerTypes = statOwnerBattler.mon.types

  const baseStatTotal = species
    ? species.baseStats.hp +
      species.baseStats.atk +
      species.baseStats.def +
      species.baseStats.spatk +
      species.baseStats.spdef +
      species.baseStats.spe
    : undefined

  let curSpeed = speed

  for (let i = 0; i < state.battlersCount; i++) {
    if (i !== battlerId && !isBattlerAlive(state, i)) continue
    const holder = state.battlers[i]
    if (!holder) continue

    const isSelf = i === battlerId
    const isAlly = battlerSide(i) === battlerSide(battlerId) && !isSelf

    forEachAbility(
      holder.mon.abilities,
      (id) => isSimAbilitySuppressed(state, holder, id, false, battlerId, false, deps.dataContext),
      (impl, id) => {
        if (!impl.onStat) return
        if (!isApplyOnFlagAppropriate(isSelf, isAlly, impl.applyOn?.onStatFor)) return

        let abilityOn = false
        if (id === 'ABILITY_UNBURDEN' || id === 'ABILITY_SUGAR_RUSH') {
          abilityOn = getAbilityStateOf(holder, id) !== 0
        } else if (id === 'ABILITY_SLOW_START') {
          abilityOn = holder.volatiles.slowStartTimer > 0
        }

        let boostedStat: BattleStatKey | null = null
        if (id === 'ABILITY_PROTOSYNTHESIS' || id === 'ABILITY_QUARK_DRIVE') {
          const packed = getAbilityStateOf(holder, id)
          if ((packed & 3) !== 0 && (packed >> 2) === STAT_SPEED) {
            boostedStat = 'spe'
          }
        }

        const ctx: OnStatContext = {
          battlerId: String(battlerId),
          statId: 'spe',
          moveId: moveId ?? 'MOVE_NONE',
          stat: curSpeed,
          flags,
          weather,
          terrain,
          hp: statOwnerBattler.mon.hp,
          maxHp: statOwnerBattler.mon.maxHp,
          hasAnyStatus,
          status1,
          isHighestAttackingStat: false,
          isHighestStat,
          abilityOn,
          boostedStat,
          alliesFainted,
          isMegaEvolved,
          statOwnerHasEternalFlower,
          moveType,
          ownerTypes,
          baseStatTotal,
        }

        impl.onStat(ctx)
        curSpeed = Math.trunc(ctx.stat)
      },
    )
  }

  return curSpeed
}
