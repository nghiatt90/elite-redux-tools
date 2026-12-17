import { DEFAULT_STAT_STAGE, STAT_ATK, STATUS_FIELD_TERRAIN_ANY } from '../constants'
import { battlerHasSimAbility } from '../statBuffs'
import { applySwitchInAbilities, type BattleStartDeps } from '../switchInAbility'
import type { PlayerChoice } from './expectimax'
import { highestRoll, rangeOnOurReserve, stateWithReserve, switchChoice, type PredictionView } from './rolePolicy'
import { cloneSession, turnOrderFor, type BattleSession } from './session'
import {
  acceptableSwitchIn,
  benchOutspeedsTheirActive,
  bestReserveMove,
  livingBenchSlots,
  pickBestBench,
  preserveSlotFor,
  type BenchScore,
  type TeamGenes,
} from './teamBench'

// ---------------------------------------------------------------------------
// Entry-ability probe
// ---------------------------------------------------------------------------

// Deterministic seed for the entry-switch probe; the clone gets its own
// generator, so a random entry effect (Zen Garden's terrain coin) never draws
// from the real session.
const ENTRY_PROBE_SEED = 0

/** The entry abilities the purpose simulates. C sources:
 * Intimidate data `abilities.cc:764-768` and `Impl<ABILITY_INTIMIDATE>`
 * `abilities.cc:771` (`.onEntry = UseIntimidateClone`); the four weather
 * setters all gate on `TryChangeBattleWeather`, which does nothing when that
 * weather is already up or a primal weather is up -- Drizzle `abilities.cc:
 * 501-514`, Sand Stream `:1076`, Drought `:1332`, Snow Warning `:1798`; the
 * four Surges all `CHECK(TryChangeBattleTerrain(...))` -- Electric `:3144`,
 * Psychic `:3160`, Misty `:3172`, Grassy `:3184`. Every other entry ability
 * stays off. */
export const ENTRY_ABILITIES_HANDLED: readonly string[] = [
  'ABILITY_INTIMIDATE',
  'ABILITY_DRIZZLE',
  'ABILITY_DROUGHT',
  'ABILITY_SAND_STREAM',
  'ABILITY_SNOW_WARNING',
  'ABILITY_ELECTRIC_SURGE',
  'ABILITY_GRASSY_SURGE',
  'ABILITY_MISTY_SURGE',
  'ABILITY_PSYCHIC_SURGE',
]

// The two setter groups, split out so the entry rule can ask "did THIS group
// change the field" instead of any effect at all.
const WEATHER_ENTRY_ABILITIES: readonly string[] = [
  'ABILITY_DRIZZLE',
  'ABILITY_DROUGHT',
  'ABILITY_SAND_STREAM',
  'ABILITY_SNOW_WARNING',
]
const TERRAIN_ENTRY_ABILITIES: readonly string[] = [
  'ABILITY_ELECTRIC_SURGE',
  'ABILITY_GRASSY_SURGE',
  'ABILITY_MISTY_SURGE',
  'ABILITY_PSYCHIC_SURGE',
]

/** The switch-in deps `applySwitchInAbilities` needs, built the way session.ts
 * builds them for the battle-start pass (`BattleStartDeps`, switchInAbility.ts:
 * 2529-2533): the probe's own grounding, data context, turn order and stat-stage
 * ratios. `grounding` is `probe.turnDeps.grounding`, which is bound to the
 * probe's state (session.ts:131-133). */
function entryProbeDeps(probe: BattleSession): BattleStartDeps {
  return {
    grounding: probe.turnDeps.grounding,
    dataContext: probe.data.dataContext,
    turnOrder: turnOrderFor(probe.data, probe.state, probe.turnDeps.damage),
    statStageRatios: probe.data.statStageRatios,
  }
}

/** A clone of the session with `slot` standing in as battler 0, run through the
 * sim's own switch-in ability dispatcher (`applySwitchInAbilities`,
 * switchInAbility.ts:1359). Nothing here touches the real session or its RNG:
 * `stateWithReserve` copies the state and `cloneSession` deep-copies it with a
 * fresh generator (session.ts:511-518). */
function entryProbeFor(session: BattleSession, slot: number): BattleSession | null {
  const reserve = session.state.sides[0].party[slot]
  if (!reserve || reserve.speciesId === null || reserve.hp <= 0) return null
  const probe = cloneSession({ ...session, state: stateWithReserve(session.state, 0, reserve, slot) }, ENTRY_PROBE_SEED)
  applySwitchInAbilities(probe.state, 0, entryProbeDeps(probe), [])
  return probe
}

/** Whether `battlerId`'s ability slots (chosen ability plus the three innates,
 * with suppression) hold any of `abilityIds`. `battlerHasSimAbility` is the
 * sim's own test (statBuffs.ts:168). */
function holdsAnyAbility(
  session: BattleSession,
  battlerId: number,
  abilityIds: readonly string[],
): boolean {
  const battler = session.state.battlers[battlerId]
  if (!battler) return false
  return abilityIds.some((abilityId) =>
    battlerHasSimAbility(session.state, battler, abilityId, false, battlerId, false, session.data.dataContext),
  )
}

/** MODEL CHOICE: a field change counts only when it helps the team. Build the
 * session with exactly the probe's field (`{ ...session.state, field }`, so an
 * Intimidate or other entry effect on the probe cannot leak in) and require at
 * least one living non-active slot to improve on one of the three axes the
 * layer cares about: its best move's mean, the predicted move's highest roll on
 * it, or whether it outspeeds their active mon. The active slot is excluded
 * because the candidate replaces it. */
export function fieldChangeBenefitsTeam(
  session: BattleSession,
  probe: BattleSession,
  predictedMoveId: string | null,
): boolean {
  const withField: BattleSession = { ...session, state: { ...session.state, field: probe.state.field } }
  for (const slot of livingBenchSlots(session)) {
    const before = bestReserveMove(session, slot)
    const after = bestReserveMove(withField, slot)
    if (before !== null && after !== null && after.mean > before.mean) return true
    if (predictedMoveId !== null) {
      const beforeRange = rangeOnOurReserve(session, predictedMoveId, slot)
      const afterRange = rangeOnOurReserve(withField, predictedMoveId, slot)
      const beforeHigh = beforeRange && !beforeRange.isImmune ? highestRoll(beforeRange) : 0
      const afterHigh = afterRange && !afterRange.isImmune ? highestRoll(afterRange) : 0
      if (afterHigh < beforeHigh) return true
    }
    if (!benchOutspeedsTheirActive(session, slot) && benchOutspeedsTheirActive(withField, slot)) return true
  }
  return false
}


/** entryAbility: a bench mon's switch-in ability applies now and the mon
 * qualifies under the switch-in rule (negligible loss under `switchInSafety`%
 * of current HP and no other move KOs with >= `otherMoveKoRisk`). A candidate
 * qualifies when it holds one of `ENTRY_ABILITIES_HANDLED`, satisfies the
 * switch-in rule, and one of:
 *
 * - Intimidate: it holds ABILITY_INTIMIDATE, the predicted move is PHYSICAL,
 *   and the simulated entry actually lowered their active mon's Attack stage
 *   (a missing statStages entry reads DEFAULT_STAT_STAGE). The comparison to
 *   the pre-probe stage is what excludes an immune target, a Substitute and a
 *   foe already at the minimum stage.
 * - A weather setter: the probe's weather differs from the real one and the
 *   active mon holds none of the four (MODEL CHOICE: two setters would
 *   otherwise ping-pong) and the new field helps the team.
 * - A terrain setter: the same test on `field.statuses & STATUS_FIELD_TERRAIN_ANY`.
 *
 * When `entryAbilitySkipsPreserve` is not false, the preserve member is skipped
 * because the preserve rule would switch it right back out next turn when
 * threatened. The immunity / already-up cases are not hand-modelled:
 * `applySwitchInAbilities` runs the real handlers, which are where
 * TryChangeBattleWeather and UseIntimidateClone refuse. */
export function ruleEntryAbility(
  session: BattleSession,
  view: PredictionView,
  genes: TeamGenes,
): PlayerChoice | null {
  const predictedMoveId = view.predictedMoveId
  const predictedSplit =
    predictedMoveId === null ? null : (session.data.dataContext.move(predictedMoveId)?.split ?? null)
  const activeHasWeatherSetter = holdsAnyAbility(session, 0, WEATHER_ENTRY_ABILITIES)
  const activeHasTerrainSetter = holdsAnyAbility(session, 0, TERRAIN_ENTRY_ABILITIES)
  const realTerrain = session.state.field.statuses & STATUS_FIELD_TERRAIN_ANY
  const beforeAtkStage = session.state.battlers[1]?.mon.statStages[STAT_ATK] ?? DEFAULT_STAT_STAGE
  const preserveSlot =
    genes.entryAbilitySkipsPreserve === false ? null : preserveSlotFor(session, genes)

  const candidates: BenchScore[] = []
  for (const slot of livingBenchSlots(session)) {
    if (slot === preserveSlot) continue
    const reserve = session.state.sides[0].party[slot]
    if (!reserve) continue

    const probe = entryProbeFor(session, slot)
    if (!probe) continue
    if (!holdsAnyAbility(probe, 0, ENTRY_ABILITIES_HANDLED)) continue

    const afterAtkStage = probe.state.battlers[1]?.mon.statStages[STAT_ATK] ?? DEFAULT_STAT_STAGE
    const intimidate =
      predictedSplit === 'PHYSICAL' &&
      holdsAnyAbility(probe, 0, ['ABILITY_INTIMIDATE']) &&
      afterAtkStage < beforeAtkStage

    const weather =
      holdsAnyAbility(probe, 0, WEATHER_ENTRY_ABILITIES) &&
      probe.state.field.weather !== session.state.field.weather &&
      !activeHasWeatherSetter &&
      fieldChangeBenefitsTeam(session, probe, predictedMoveId)

    const probeTerrain = probe.state.field.statuses & STATUS_FIELD_TERRAIN_ANY
    const terrain =
      holdsAnyAbility(probe, 0, TERRAIN_ENTRY_ABILITIES) &&
      probeTerrain !== realTerrain &&
      !activeHasTerrainSetter &&
      fieldChangeBenefitsTeam(session, probe, predictedMoveId)

    if (!intimidate && !weather && !terrain) continue
    const scored = acceptableSwitchIn(
      session,
      slot,
      predictedMoveId ? [predictedMoveId] : [],
      genes,
    )
    if (scored) candidates.push(scored)
  }
  if (candidates.length === 0) return null
  return switchChoice(session, pickBestBench(candidates)!.slot, view)
}
