/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// pl1218w: Wattson's elite Clawitzer Redux (ABILITY_ELEMENTAL_CHARGE, innates
// ABILITY_ICE_AGE / ABILITY_LEVITATE / ABILITY_DUAL_WIELD) Plasma Pulse on Politoed.
//
// C source: src/abilities.cc:5486-5491 Impl<ABILITY_DUAL_WIELD>.onParentalBond checks
// IsMegaLauncherBoosted (bulletBased, src/battle_util.c:9373) or Keen Edge, returns
// PARENTAL_BOND_DUAL_WIELD. GetParentalBondMultiplier returns UQ_4_12(0.7) for EVERY
// hit, hit 0 included (src/battle_util.c:7483-7484; no REQUIRE(turn)). Innates count
// because abilities.cc:10236 wires onParentalBond over the full four-slot ability list.
// data/v2.65beta/moves.json: Plasma Pulse is `flags.bulletBased` and EFFECT_HEX
// (power 65, 10% MOVE_EFFECT_PARALYSIS; doubles power against a statused target).
//
// Hand derivation from the C formula (all UQ_4_12 uses 10-bit precision, fixed.ts):
// - Clawitzer Redux L36 Timid, IV31, EV 252 SpAtk: spatk =
//   floor((2*110 + 31 + 63) * 36 / 100) + 5 = 118.
// - Politoed L36 Adamant, IV31, EV 252 HP / 252 Atk / 4 Def: spdef =
//   floor((2*100 + 31) * 36 / 100) + 5 = 88; HP =
//   floor((2*110 + 31 + 63) * 36 / 100) + 36 + 10 = 159.
// - Core (battle_util.c:7524-7533): floor(2*36/5)+2 = 16; floor(16*65*118/88)=1394;
//   floor(1394/50)+2 = 29.
// - CalcFinalDmg: Electric vs Water is 2.0 -> uq(2.0)=2048; STAB (Fire/Electric
//   Clawitzer, Electric move) 1.5 -> mulModifier(2048,1536)=3072.
//   Control (no Dual Wield): applyModifier(3072,29)=floor((3072*29+512)/1024)=87.
//   With Dual Wield stage #10: mulModifier(3072, uq(0.7)=716)=
//   floor((3072*716+512)/1024)=2148; applyModifier(2148,29)=61. The 0.7 folds into
//   the single accumulated modifier (not applied to 87 afterward), so the exact
//   floor-chain value is 61, not floor(87*0.7)=60.
// - Roll 0 is the 100% roll (values[15]), so both hits are 61; Politoed 159 -> 37.
//   damageRange's 16 rolls: min floor(61*85/100)=51, max 61; control min 73, max 87.
// - Negative: Thunderbolt (not bulletBased/sliceBased) power 90 -> core
//   floor(16*90*118/88)=1930, floor(1930/50)+2=40; applyModifier(3072,40)=120,
//   and Dual Wield grants no second hit.
//
// Draw order for a two-hit run: accuracy, hit-0 crit, hit-0 damage roll, hit-0 move
// secondary roll (Paralysis 10%), hit-0 Elemental Charge ability roll (20%; a hit
// here would paralyze and double hit 1's Hex power), gCritRoll for hit 1, hit-1
// damage roll, hit-1 secondary, hit-1 ability roll, trailing gCritRoll. Draws below
// are 0 (hit, max roll) / 99 (no crit, no secondary, no Elemental Charge).
import { describe, expect, it } from 'vitest'
import { createBattleState, createBattlerState } from './create'
import { createBridgeDamageResolver } from './damageResolver'
import { buildOpponentParty, buildPlayerParty } from './driver/buildParty'
import { loadSimData } from './driver/loadSimData'
import type { RandomSource, SimPartyMon } from './state'
import type { SimBattleMon } from './state'
import type { ChosenAction, TurnOrderMoveView } from './turnOrder'
import type { DamageResolution, DamageResolveContext, DamageResolver, TurnLoopDeps } from './turn'
import { executeTurn } from './turn'

const data = loadSimData()

function scripted(...values: number[]): RandomSource {
  let i = 0
  return { random16: () => values[i++] ?? 0 }
}

function build(dualWield: boolean, rng: RandomSource) {
  const foe = buildOpponentParty(data.trainersById.get('TRAINER_WATTSON_1')!, 'elite', 36, data).find(
    (m) => m.speciesId === 'SPECIES_CLAWITZER_REDUX',
  )!
  const ours = buildPlayerParty(
    [
      {
        species: 'SPECIES_POLITOED', level: 36, nature: 'NATURE_ADAMANT', evs: { hp: 252, atk: 252, def: 4 },
        item: 'ITEM_LIFE_ORB', ability: 'ABILITY_HYDRATE',
        moves: ['MOVE_RETURN', 'MOVE_SEISMIC_FIST', 'MOVE_BULK_UP', 'MOVE_ICE_PUNCH'],
      },
    ],
    36,
    data,
  )[0]!
  if (!dualWield) foe.abilities = { ability: foe.abilities.ability, innates: [foe.abilities.innates[0], foe.abilities.innates[1], null] }
  const asBattler = (m: SimPartyMon): SimBattleMon => ({ ...m, speciesId: m.speciesId!, statStages: [], status2: 0 })
  const state = createBattleState({ battlers: [createBattlerState(0, asBattler(ours), 0), createBattlerState(1, asBattler(foe), 0)], rng, playerParty: [ours], opponentParty: [foe] })
  const hits: Array<{ hitIndex: number | undefined; damage: number | null }> = []
  const resolver = createBridgeDamageResolver({
    grounding: data.grounding, turnOrder: data.turnOrder, statStageRatios: data.statStageRatios, dataContext: data.dataContext,
    inverseBattle: false, moveData: data.moveData, typeChart: data.typeChart, inverseTypeChart: data.inverseTypeChart,
    moveBehaviors: data.moveBehaviors, battleConstants: data.battleConstants, random: rng,
  })
  const damage: DamageResolver = {
    resolve(state, attackerId, targetId, action, context?: DamageResolveContext): DamageResolution {
      const result = resolver.resolve(state, attackerId, targetId, action, context)
      hits.push({ hitIndex: context?.hitIndex, damage: result.targetDamage })
      return result
    },
    typeEffectiveness: resolver.typeEffectiveness?.bind(resolver),
    moveType: resolver.moveType?.bind(resolver),
  }
  const { isBattlerGrounded: _dropped, ...turnOrder } = data.turnOrder
  const deps: TurnLoopDeps = {
    turnOrder, grounding: data.grounding, damage, statStageRatios: data.statStageRatios, dataContext: data.dataContext,
    moveBehaviors: data.moveBehaviors, hazardTypes: { typeChart: data.typeChart, inverseTypeChart: data.inverseTypeChart, inverseBattle: false },
  }
  return { state, hits, deps, resolver }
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

const TWO_HIT_DRAWS = [0, 99, 0, 99, 99, 99, 0, 99, 99, 0]

describe('pl1218w: Clawitzer Dual Wield Plasma Pulse hits twice at 0.7x including hit 0', () => {
  it('real turn deals two HP drops, each 0.7x of the no-Dual-Wield control hit (61, 61 vs 87)', () => {
    const live = build(true, scripted(...TWO_HIT_DRAWS))
    const range = live.resolver.damageRange(live.state, 1, 0, 'MOVE_PLASMA_PULSE')
    const out = executeTurn(live.state, [null, useMove(0, 'MOVE_PLASMA_PULSE')], live.deps)

    const control = build(false, scripted(...TWO_HIT_DRAWS))
    executeTurn(control.state, [null, useMove(0, 'MOVE_PLASMA_PULSE')], control.deps)

    // a. Two hits, each the floor-chain 0.7x of the control hit 87.
    expect(control.hits).toEqual([{ hitIndex: undefined, damage: 87 }])
    expect(live.hits).toEqual([{ hitIndex: 0, damage: 61 }, { hitIndex: 1, damage: 61 }])
    expect(out.actions[0].targetDamage).toBe(122)
    expect(live.state.battlers[0]!.mon.hp).toBe(159 - 122)

    // b. damageRange's max (roll 0, 100%) is the real turn's first HP drop.
    expect(range).toEqual({ min: 51, max: 61, critMin: 78, critMax: 92 })
    expect(range!.max).toBe(live.hits[0]!.damage)
  })

  it('negative: without Dual Wield the same turn is one 1.0x hit (87) and damageRange is 73-87', () => {
    const control = build(false, scripted(...TWO_HIT_DRAWS))
    const range = control.resolver.damageRange(control.state, 1, 0, 'MOVE_PLASMA_PULSE')
    executeTurn(control.state, [null, useMove(0, 'MOVE_PLASMA_PULSE')], control.deps)
    expect(control.hits).toEqual([{ hitIndex: undefined, damage: 87 }])
    expect(range).toEqual({ min: 73, max: 87, critMin: 112, critMax: 132 })
  })

  it('negative: a non-bullet, non-slice move (Thunderbolt) lands once even with Dual Wield', () => {
    const live = build(true, scripted(...TWO_HIT_DRAWS))
    executeTurn(live.state, [null, useMove(0, 'MOVE_THUNDERBOLT')], live.deps)
    expect(live.hits).toEqual([{ hitIndex: undefined, damage: 120 }])
  })
})
