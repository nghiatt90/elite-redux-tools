/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// pl1218x: Matt's elite Kilowattrel Weather Ball on our Sunflora in sun.
// C bridge record: 240 HP Sunflora -> 1 HP (Focus Sash hang-on), so the unclamped
// hit was >= 239; TS predicted 186-219 (non-crit). Root cause: CalculateStat's
// recursive secondary-stat Speed lookup calls
// GetBattlerTotalSpeedStat(battler, TOTAL_SPEED_SECONDARY, move)
// (src/battle_util.c:7166, recursed from :7199), and TOTAL_SPEED_SECONDARY applies
// side Tailwind x2 before returning (src/battle_main.c:4203-4210). The TS
// speedStatBase modelled only the PRIMARY path (returns at :4199, before Tailwind),
// so Kilowattrel's Terminal Velocity innate
// (src/abilities.cc:7053-7057: special move -> secondaryAtkStatToUse[STAT_SPEED] += 20)
// blended 20% of an un-Tailwinded 232 Speed instead of a Tailwinded 464.
//
// State the C has on the Weather Ball turn (all values hand-derived from the C):
//   Kilowattrel L60 Timid, EV 252 SpA / 252 Spe / 4 HP, IV 31 everywhere
//   (src/pokemon.c:988-994): base SpA 105 -> n = floor((210+31+63)*60/100)+5 = 187
//   (Timid leaves SpA neutral; src/pokemon.c:955-960, 3485-3506); base Spe 125 ->
//     n = floor((250+31+63)*60/100)+5 = 211, Timid +10% -> floor(211*110/100) = 232.
//   Sunflora L60 Modest, EV 252 HP / 252 SpA / 4 SpD, IV 31: base SpDef 85 ->
//     n = floor((170+31+1)*60/100)+5 = 126 (Modest leaves SpDef neutral).
//   Air Blower on entry (src/abilities.cc:1388-1402) sets Tailwind for
//   TAILWIND_DURATION_SHORT = 3 turns (include/battle_util.h:67). Set at battle
//   start: turn 1 (Electro Shot charge) end 3->2, turn 2 (Electro Shot KO on
//   Azumarill) end 2->1; still active during turn 3's Weather Ball. Its own
//   started flag is cleared at turn start (CheckFocusPunch_ClearVarsBeforeTurnStarts,
//   src/battle_main.c:4589-4595), so the battle-start Tailwind is counted from turn 1.
//   Electro Shot's charge turn raises Sp. Atk +1 (BattleScript_EffectElectroShot,
//   data/battle_scripts_1.s:5723-5732), so SpA is at stage 7 (internal scale).
//   Sunflora's Drought innate (src/abilities.cc:1332-1345) sets temporary sun on
//   replacement entry; Weather Ball becomes Fire type (src/battle_main.c:5113-5119)
//   and doubles base power 50 -> 100 (src/battle_util.c:6829-6834).
//
//   CalcAttackStat -> CalculateStat(STAT_SPATK, secondaryStat[STAT_SPEED]=20)
//   (src/battle_util.c:7247, :7196-7201):
//     recursive CalculateStat(STAT_SPEED, calculatingSecondary=TRUE):
//       GetBattlerTotalSpeedStat(TOTAL_SPEED_SECONDARY) = 232 -> Tailwind x2 = 464
//       (src/battle_main.c:4203-4210); no speed onStat abilities, stage neutral ->
//       464 * 20 / 100 = 92 (src/battle_util.c:7199).
//     SpA = 187 + 92 = 279, then +1 stage ratio 3/2 -> floor(279*3/2) = 418
//     (src/battle_util.c:7210-7211; statStageRatios[7] = [3,2]).
//   Sunflora SpDef = 126 (no Terrain for Grass Pelt, no stages).
//   Core damage (src/battle_util.c:7707-7711):
//     floor(floor((26*100*418)/126)/50)+2 = floor(8625/50)+2 = 172+2 = 174.
//   CalcFinalDmg: Fire vs Grass/Fire = 2 * 0.5 = 1x; no ability multiplier; not
//   crit; sun temporary Fire boost x1.5 (src/battle_util.c:7592-7595):
//     ApplyModifier(UQ_4_12(1.5), 174) = floor((1536*174 + 512)/1024) = 261.
//   No STAB (Electric/Flying cannot STAB Fire); no screens. Max roll = 261;
//   the 16 rolls are 85..100% (src/battle_util.c:7790-7795), so min = floor(261*85/100) = 221.
//   With roll 4 (96%), floor(261*96/100) = 250 >= 239, which with Sunflora's
//   Focus Sash (full HP 240) leaves 1 HP - exactly the recorded 240 -> 1.
//
// Draw order: turn 1 (charge) draws nothing; turn 2 Electro Shot: accuracy 0
// (hit), crit 1 (not divisible by 24, no crit), damage roll 0 (max); turn 3
// Weather Ball: accuracy 0, crit 1, roll 4 (96%) -- accuracy, then crit, then
// the damage percentile, as the C's Cmd_accuracycheck -> Cmd_critcalc ->
// Cmd_damagecalc order.
import { describe, expect, it } from 'vitest'
import { SIDE_STATUS_TAILWIND, STAT_SPATK, WEATHER_SUN_TEMPORARY, hasFlag } from './constants'
import { createBattleState, createBattlerState } from './create'
import { createBridgeDamageResolver } from './damageResolver'
import { buildOpponentParty, buildPlayerParty } from './driver/buildParty'
import { loadSimData } from './driver/loadSimData'
import { groundingFor } from './driver/session'
import type { RandomSource, SimPartyMon } from './state'
import type { SimBattleMon } from './state'
import type { ChosenAction, TurnOrderMoveView } from './turnOrder'
import type { DamageResolution, DamageResolveContext, DamageResolver, TurnLoopDeps } from './turn'
import { executeTurn } from './turn'
import { applyBattleStartPass } from './switchInAbility'
import type { ReplacementDeps } from './switchIn'

const data = loadSimData()

function scripted(...values: number[]): RandomSource {
  let i = 0
  return { random16: () => values[i++] ?? 0 }
}

const DRAWS = [0, 1, 0, 0, 1, 4] // turn 2 Electro Shot (roll 0, max); turn 3 Weather Ball (roll 4, 96%)
const MAX_DRAWS = [0, 1, 0, 0, 1, 0] // the same draws with turn 3 roll 0 (max)

function build(rng: RandomSource, options: { airBlower?: boolean; terminalVelocity?: boolean } = {}) {
  const baseFoe = buildOpponentParty(data.trainersById.get('TRAINER_MATT')!, 'elite', 60, data).find(
    (m) => m.speciesId === 'SPECIES_KILOWATTREL',
  )!
  const foe: SimPartyMon = options.terminalVelocity === false
    ? { ...baseFoe, abilities: { ability: baseFoe.abilities.ability, innates: [baseFoe.abilities.innates[0], null, baseFoe.abilities.innates[2]] } }
    : baseFoe
  const azumarill = buildPlayerParty(
    [{ species: 'SPECIES_AZUMARILL', level: 60, nature: 'NATURE_HARDY', moves: ['MOVE_SPLASH', null, null, null] }],
    60,
    data,
  )[0]!
  azumarill.hp = 1 // placeholder: Electro Shot KOs it so Sunflora replaces in
  const sunflora = buildPlayerParty(
    [
      {
        species: 'SPECIES_SUNFLORA',
        level: 60,
        nature: 'NATURE_MODEST',
        evs: { hp: 252, spatk: 252, spdef: 4 },
        item: 'ITEM_FOCUS_SASH',
        ability: 'ABILITY_CHLOROPHYLL',
        moves: ['MOVE_LEAF_STORM', 'MOVE_OVERHEAT', 'MOVE_SUNNY_DAY', 'MOVE_HIDDEN_POWER'],
      },
    ],
    60,
    data,
  )[0]!
  const asBattler = (m: SimPartyMon): SimBattleMon => ({ ...m, speciesId: m.speciesId!, statStages: [], status2: 0 })
  const state = createBattleState({
    battlers: [createBattlerState(0, asBattler(azumarill), 0), createBattlerState(1, asBattler(foe), 0)],
    rng,
    playerParty: [azumarill, sunflora],
    opponentParty: [foe],
  })
  const grounding = groundingFor(data, state)
  // Battle-start entry abilities: Kilowattrel's Air Blower sets Tailwind.
  if (options.airBlower !== false) {
    applyBattleStartPass(state, { grounding, dataContext: data.dataContext, statStageRatios: data.statStageRatios }, [])
  }
  const hits: Array<{ hitIndex: number | undefined; damage: number | null }> = []
  const inner = createBridgeDamageResolver({
    grounding, turnOrder: data.turnOrder, statStageRatios: data.statStageRatios, dataContext: data.dataContext,
    inverseBattle: false, moveData: data.moveData, typeChart: data.typeChart, inverseTypeChart: data.inverseTypeChart,
    moveBehaviors: data.moveBehaviors, battleConstants: data.battleConstants, random: rng,
  })
  const damage: DamageResolver = {
    resolve(state, attackerId, targetId, action, context?: DamageResolveContext): DamageResolution {
      const result = inner.resolve(state, attackerId, targetId, action, context)
      hits.push({ hitIndex: context?.hitIndex, damage: result.targetDamage })
      return result
    },
    typeEffectiveness: inner.typeEffectiveness?.bind(inner),
    moveType: inner.moveType?.bind(inner),
  }
  const { isBattlerGrounded: _dropped, ...turnOrder } = data.turnOrder
  const replacement: ReplacementDeps = { chooseReplacement: () => 1 }
  const deps: TurnLoopDeps = {
    turnOrder, grounding, damage, statStageRatios: data.statStageRatios, dataContext: data.dataContext,
    moveBehaviors: data.moveBehaviors, hazardTypes: { typeChart: data.typeChart, inverseTypeChart: data.inverseTypeChart, inverseBattle: false },
    replacement,
  }
  return { state, hits, deps, inner }
}

function useMove(target: number, moveId: string): ChosenAction {
  const move = data.dataContext.move(moveId)!
  const view: TurnOrderMoveView = {
    id: move.id, priority: move.priority ?? 0, effect: move.effect, isStatus: move.split === 'STATUS', resolvedType: move.type ?? 'NORMAL',
    power: move.power, flags: move.flags, split: move.split ?? 'STATUS', hasStrongJawBoostFlag: false, isKeenEdge: false,
    naturalGiftPriority: 0, isGrassyTerrainAffected: false, myceliumMightAffected: false,
  }
  return { action: 'USE_MOVE', moveToBeUsed: view, chosenMove: view, target }
}

/** Runs the C sequence: Electro Shot charge turn, Electro Shot KO on the placeholder
 * Azumarill (Sunflora replaces, Drought sets sun), then returns the state for the
 * Weather Ball turn. */
function runToWeatherBallTurn(rng: RandomSource, options: { airBlower?: boolean; terminalVelocity?: boolean } = {}) {
  const built = build(rng, options)
  const { state, deps } = built
  const chargeTurn = executeTurn(state, [null, useMove(0, 'MOVE_ELECTRO_SHOT')], deps)
  expect(chargeTurn.actions.find((a) => a.battlerId === 1)!.targetDamage).toBeNull()
  const koTurn = executeTurn(state, [null, useMove(0, 'MOVE_ELECTRO_SHOT')], deps)
  expect(koTurn.actions.find((a) => a.battlerId === 1)!.targetDamage).not.toBeNull()
  expect(state.sides[0].party[0]!.hp).toBe(0)
  expect(state.battlers[0]!.mon.speciesId).toBe('SPECIES_SUNFLORA')
  return built
}

describe('pl1218x: Matt Kilowattrel Weather Ball on Sunflora in sun', () => {
  it('reproduces the C sequence with +1 SpA, Tailwind, and Drought sun; Weather Ball hits 250 (>=239)', () => {
    const rng = scripted(...DRAWS)
    const { state, hits, deps, inner } = runToWeatherBallTurn(rng)

    // State the C would have after the replacement switch-in (Drought sun).
    expect(state.field.weather).toBe(WEATHER_SUN_TEMPORARY)
    expect(state.battlers[1]!.mon.statStages[STAT_SPATK]).toBe(7) // +1 SpA from Electro Shot's charge
    expect(state.battlers[1]!.mon.rawStats.spatk).toBe(187)
    expect(state.battlers[1]!.mon.rawStats.spe).toBe(232)
    expect(hasFlag(state.sides[1].statuses, SIDE_STATUS_TAILWIND)).toBe(true)
    expect(state.sides[1].timers.tailwindTimer).toBe(1)
    expect(state.battlers[0]!.mon.maxHp).toBe(240)
    expect(state.battlers[0]!.mon.rawStats.spdef).toBe(126)

    // TS prediction at the start of the Weather Ball turn: Tailwind doubles the
    // Speed Terminal Velocity blends, so the range is 85..100% of 261 = 221..261.
    const range = inner.damageRange(state, 1, 0, 'MOVE_WEATHER_BALL')!
    expect(range.min).toBe(221)
    expect(range.max).toBe(261)
    expect(range.min).toBeLessThanOrEqual(239)
    expect(239).toBeLessThanOrEqual(range.max) // the C's >=239 is inside the range

    const out = executeTurn(state, [null, useMove(0, 'MOVE_WEATHER_BALL')], deps)
    // Raw resolver hit (roll 4, 96%) equals the hand-derived C damage 250.
    expect(hits[hits.length - 1]).toEqual({ hitIndex: undefined, damage: 250 })
    expect(250).toBeGreaterThanOrEqual(239)
    expect(range.min).toBeLessThan(250)
    expect(250).toBeLessThan(range.max)
    // Focus Sash hangs Sunflora on at 240 -> 1 with the clamped 239, as the C record shows.
    const weatherBall = out.actions.find((a) => a.battlerId === 1)!
    expect(weatherBall.targetDamage).toBe(239)
    expect(state.battlers[0]!.mon.hp).toBe(1)
    expect(state.battlers[0]!.mon.itemId).toBeNull()
  })

  it('negative: without Air Blower Tailwind the secondary Speed stays 232 and Weather Ball is 186-219', () => {
    const rng = scripted(...MAX_DRAWS)
    const { state, hits, deps, inner } = runToWeatherBallTurn(rng, { airBlower: false })
    expect(hasFlag(state.sides[1].statuses, SIDE_STATUS_TAILWIND)).toBe(false)
    expect(state.field.weather).toBe(WEATHER_SUN_TEMPORARY)
    expect(state.battlers[1]!.mon.statStages[STAT_SPATK]).toBe(7)

    const range = inner.damageRange(state, 1, 0, 'MOVE_WEATHER_BALL')!
    expect(range).toEqual({ min: 186, max: 219, critMin: 279, critMax: 329 })
    expect(hits).toHaveLength(1)

    const out = executeTurn(state, [null, useMove(0, 'MOVE_WEATHER_BALL')], deps)
    expect(hits[hits.length - 1]).toEqual({ hitIndex: undefined, damage: 219 })
    expect(out.actions.find((a) => a.battlerId === 1)!.targetDamage).toBe(219)
    expect(state.battlers[0]!.mon.hp).toBe(21) // 240 - 219; Focus Sash does not trigger
  })

  it('negative: Tailwind with no Terminal Velocity blends no Speed -- Weather Ball is 149-176', () => {
    const rng = scripted(...MAX_DRAWS)
    const { state, hits, deps } = runToWeatherBallTurn(rng, { terminalVelocity: false })
    expect(hasFlag(state.sides[1].statuses, SIDE_STATUS_TAILWIND)).toBe(true)
    const out = executeTurn(state, [null, useMove(0, 'MOVE_WEATHER_BALL')], deps)
    expect(hits[hits.length - 1]).toEqual({ hitIndex: undefined, damage: 176 })
    expect(out.actions.find((a) => a.battlerId === 1)!.targetDamage).toBe(176)
  })
})
