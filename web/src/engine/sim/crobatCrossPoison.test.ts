/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// pl1218v: Archie Slateport's elite Crobat (L36) Cross Poison on Jumpluff.
// C source: Cross Poison is a native two-hit move -- er-config MoveList.textproto:7322-7341
// `hit_count: 2` -> BattleMovesGenerator.kt:154 `.hitCountOverride = 2` ->
// GetMultihitType (battle_util.c:3568-3575) returns MULTIHIT_TWO ->
// CANCELLER_MULTIHIT_MOVES (battle_util.c:3491-3499) sets multiHitCounter = 2 ->
// MOVEEND_MULTIHIT_MOVE (battle_script_commands.c:4880-4921) re-runs the script once per
// hit. Each hit is full power (no multi-hit damage scaling; CalcMoveBasePower's only
// multiHitCounter use is Triple Kick, battle_util.c:6825-6827). The ~2/3 second hit is
// Jumpluff's Cotton Down innate (abilities.cc:3242-3253, battle_scripts_1.s:8553-8573)
// lowering Crobat's Speed one stage after hit 1, while Crobat's Momentum
// (abilities.cc:4681-4686) uses Speed as the attack stat for contact moves (Cross
// Poison is contact). Speed stage 6 -> 5 is 10/15 = 2/3 (natures.json statStageRatios[5]).
// Hand-derived: L36 Hardy 0-EV Jumpluff HP 111, Def 66 (Fluffy halves contact); Jolly
// 252-HP/4-Def/252-Spe Crobat Spe 145. Hit 1 core = floor(16*40*145/66 /50)+2 = 30;
// final x2 type x0.5 Fluffy x1.5 STAB -> max 45. Cotton Down -> Spe floor(145*10/15)=96,
// core 20 -> max 30. Both roll 0 (max), no crit: 45 then 30.
import { describe, expect, it } from 'vitest'
import { DEFAULT_STAT_STAGE, STAT_SPEED } from './constants'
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

function build(cottonDown: boolean, rng: RandomSource) {
  const foe = buildOpponentParty(data.trainersById.get('TRAINER_ARCHIE_SLATEPORT')!, 'elite', 36, data)[0]!
  const ours = buildPlayerParty([{ species: 'SPECIES_JUMPLUFF', level: 36, nature: 'NATURE_HARDY', moves: ['MOVE_SPLASH', null, null, null] }], 36, data)[0]!
  if (!cottonDown) ours.abilities = { ability: ours.abilities.ability, innates: [ours.abilities.innates[0], ours.abilities.innates[1], null] }
  const asBattler = (m: SimPartyMon): SimBattleMon => ({ ...m, speciesId: m.speciesId!, statStages: [], status2: 0 })
  const state = createBattleState({ battlers: [createBattlerState(0, asBattler(ours), 0), createBattlerState(1, asBattler(foe), 0)], rng, playerParty: [ours], opponentParty: [foe] })
  const hits: Array<{ hitIndex: number | undefined; damage: number | null }> = []
  const inner = createBridgeDamageResolver({
    grounding: data.grounding, turnOrder: data.turnOrder, statStageRatios: data.statStageRatios, dataContext: data.dataContext,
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
  const deps: TurnLoopDeps = {
    turnOrder, grounding: data.grounding, damage, statStageRatios: data.statStageRatios, dataContext: data.dataContext,
    moveBehaviors: data.moveBehaviors, hazardTypes: { typeChart: data.typeChart, inverseTypeChart: data.inverseTypeChart, inverseBattle: false },
  }
  return { state, hits, deps }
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

// Draw order: accuracy 0, hit-1 crit 1 (not divisible by 8), hit-1 roll 0 (max), hit-1
// secondary 99 (no 10% poison), gCritRoll 1 (hit-2 no crit), hit-2 roll 0 (max), hit-2
// secondary 99, gCritRoll after the last counted hit 0.
const CROSS_POISON_DRAWS = [0, 1, 0, 99, 1, 0, 99, 0]

describe('pl1218v: Crobat Cross Poison hits twice; Cotton Down + Momentum scales hit 2 to 2/3', () => {
  it('elite L36 Crobat lands two hits on Jumpluff: 45 then 30 (Speed stage 6 -> 5)', () => {
    const { state, hits, deps } = build(true, scripted(...CROSS_POISON_DRAWS))
    const out = executeTurn(state, [null, useMove(0, 'MOVE_CROSS_POISON')], deps)
    expect(hits).toEqual([{ hitIndex: 0, damage: 45 }, { hitIndex: 1, damage: 30 }])
    expect(out.actions[0].targetDamage).toBe(75)
    expect(state.battlers[0]!.mon.hp).toBe(111 - 75)
    expect(state.battlers[1]!.mon.statStages[STAT_SPEED]).toBe(DEFAULT_STAT_STAGE - 2)
  })

  it('negative: without Jumpluff Cotton Down both hits are full power (45, 45) -- multi-hit itself applies no 2/3 scaling', () => {
    const { state, hits, deps } = build(false, scripted(...CROSS_POISON_DRAWS))
    const out = executeTurn(state, [null, useMove(0, 'MOVE_CROSS_POISON')], deps)
    expect(hits).toEqual([{ hitIndex: 0, damage: 45 }, { hitIndex: 1, damage: 45 }])
    expect(out.actions[0].targetDamage).toBe(90)
    expect(state.battlers[1]!.mon.statStages[STAT_SPEED]).toBe(DEFAULT_STAT_STAGE)
  })

  it('negative: the same Crobat using a hitCount-less elite move (Shadow Fangs) lands once', () => {
    const { state, hits, deps } = build(true, scripted(0, 1, 0, 99, 0))
    executeTurn(state, [null, useMove(0, 'MOVE_SHADOW_FANGS')], deps)
    expect(hits).toHaveLength(1)
  })
})
