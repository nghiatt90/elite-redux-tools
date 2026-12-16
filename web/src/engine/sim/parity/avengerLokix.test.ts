/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Parity: Museum Grunt 1's Lokix (elite, level 36) First Impression on our
// Azumarill, on the turn after its party mate Gloom fainted (Avenger).
//
// C rules checked:
//   - Avenger, src/abilities.cc:3878-3882:
//       .onOffensiveMultiplier = +[](ON_OFFENSIVE_MULTIPLIER) {
//           if (gSideTimers[GET_BATTLER_SIDE(battler)].retaliateTimer) MUL(1.5);
//       };
//     `battler` is the attacker: CalculateAbilityMultipliers (battle_util.c:6938-6964)
//     invokes the hook as gAbilities[ability].onOffensiveMultiplier(battlerAtk, ability,
//     ...). The test is a plain NONZERO check, not `== 1` -- the Retaliate move's own
//     effect uses `== 1` at battle_util.c:7032-7033 (unpack.ts's recentlyFainted),
//     while Avenger reads the same gSideTimers field with `retaliateTimerActive`.
//   - The timer: Cmd_tryfaintmon sets gSideTimers[side].retaliateTimer = 2 when a mon
//     on that side faints (src/battle_script_commands.c:3233-3243), and ENDTURN_RETALIATE
//     decrements it once per turn while > 0 (src/battle_util.c:2181-2183). So the
//     sequence is 2 on the faint turn, 1 on the next turn, 0 on the turn after:
//     Avenger fires on the faint turn and the turn after it (nonzero), then expires.
//   - Swarm (Lokix innate, species.json), src/abilities.cc:330-338 + :1319-1322:
//     Bug-type move at HP > maxHP/3 -> MUL(1.2).
//   - First Impression is Bug, 75 BP (moves.json); Azumarill is Water/Fairy
//     (species.json), so Bug is 0.5x (types.json). STAB is 1.5x
//     (StabMultiplierInHalves, src/battle_util.c:7450-7461).
//   - The C log's crit is Lokix's other innate, Showdown Mode: onEntry sets
//     gVolatileStructs[battler].showdownMode (src/abilities.cc:6851-6855), and
//     CalcCritChanceStage returns ALWAYS_CRIT while that flag is set
//     (src/battle_script_commands.c:1539-1544). This test forces the crit with
//     the scripted crit roll (0 % 24 === 0) rather than porting Showdown Mode's
//     unmodelled state, so the arithmetic below is the crit row the bridge's
//     `pred` reports. (Showdown Mode's Attack x6/5 at battle_util.c:7129 is not
//     carried by BattlerBattleState -- calculate.ts:507 / :863 -- and the C
//     damage numbers 70-71 are the Avenger-times-crit row without it.)
//
// Hand arithmetic (UQ_4_12, fixed.ts: uq(1.0)=1024, uq(1.2)=1228, uq(1.5)=1536):
//   level 36 -> floor(2*36/5)+2 = 16.
//   Lokix Atk (base 102, Jolly neutral Atk, EV 252, IV 31):
//     floor((2*102+31+63)*36/100)+5 = floor(10728/100)+5 = 112.
//   Azumarill Def (base 90, Adamant neutral Def, EV 0, IV 31):
//     floor((2*90+31)*36/100)+5 = floor(7596/100)+5 = 80.
//   core = floor(floor(floor(16*75)*112 / 80) / 50) + 2
//        = floor(floor(134400/80)/50) + 2 = floor(1680/50)+2 = 35.
//   Ability accumulator (ON_ABILITY reverse slots: Striker no on this non-kick move,
//   Swarm 1.2, Showdown Mode none, Avenger 1.5):
//     1024 -> MulModifier(1024,1228)=1228 -> MulModifier(1228,1536)=1842.
//   finalModifier: 1024 -> type 0.5 -> MulModifier(1024,512)=512
//                    -> ability -> MulModifier(512,1842)=921.
//   crit: ApplyModifier(1536,35) = floor((1536*35+512)/1024) = 53.
//   STAB: MulModifier(921,1536) = floor((921*1536+512)/1024) = 1382.
//   final: ApplyModifier(1382,53) = floor((1382*53+512)/1024) = 72.
//   16 rolls idiv(72*(100-r),100) = 61..72, which contains the C run's 70 and 71.
//   Without Avenger (the pre-fix row): ability accumulator 1228,
//   finalModifier MulModifier(512,1228)=614 -> STAB MulModifier(614,1536)=921,
//   ApplyModifier(921,53)=48 -> rolls 40..48.

import { describe, expect, it } from 'vitest'

import { createBattleState, createBattlerState } from '../create'
import { createBridgeDamageResolver } from '../damageResolver'
import { loadSimData } from '../driver/loadSimData'
import { buildPlayerParty, type PlayerMonSpec } from '../driver/buildParty'
import { toBattleMon } from '../driver/battleFormat'
import { groundingFor } from '../driver/session'
import type { RandomSource, SimBattleMon } from '../state'
import type { ChosenAction, TurnOrderMoveView } from '../turnOrder'
import { NEUTRAL_TURN_ORDER_CONTEXT } from '../turnOrder'
import { executeTurn, type DamageResolver, type TurnLoopDeps } from '../turn'

const simData = loadSimData()
const DATA_CONTEXT = simData.dataContext
const RATIOS = simData.statStageRatios
const TURN_ORDER = NEUTRAL_TURN_ORDER_CONTEXT

/** Fixed RNG stream: accuracy roll 5 (5 < 100, hit), crit roll 0 (0 % 24 === 0, crit,
 * since stage 0's denominator is 24), then the damage percentile (% 16). */
function scriptedRng(rolls: number[]): RandomSource & { calls: number } {
  const rng = {
    calls: 0,
    random16: () => {
      const v = rolls[rng.calls] ?? 0
      rng.calls++
      return v
    },
  }
  return rng
}

function useMove(target: number, moveId: string): ChosenAction {
  const m = DATA_CONTEXT.move(moveId)
  if (!m) throw new Error(`moves.json has no ${moveId}`)
  const view: TurnOrderMoveView = {
    id: m.id,
    priority: m.priority ?? 0,
    effect: m.effect,
    isStatus: m.split === 'STATUS',
    resolvedType: m.type ?? 'NORMAL',
    power: m.power,
    flags: m.flags,
    split: m.split ?? 'PHYSICAL',
    hasStrongJawBoostFlag: false,
    isKeenEdge: false,
    naturalGiftPriority: 0,
    isGrassyTerrainAffected: false,
    myceliumMightAffected: false,
  }
  return { action: 'USE_MOVE', moveToBeUsed: view, chosenMove: view, target }
}

const AZUMARILL: PlayerMonSpec = {
  species: 'SPECIES_AZUMARILL',
  level: 36,
  nature: 'NATURE_ADAMANT',
  evs: { atk: 252, spe: 252, hp: 4 },
  ability: 'ABILITY_SAP_SIPPER',
  item: 'ITEM_LIFE_ORB',
  moves: ['MOVE_BOUNCE', 'MOVE_BELLY_DRUM', 'MOVE_HYPER_BEAM', 'MOVE_HYDRO_PUMP'],
}

const LOKIX: PlayerMonSpec = {
  species: 'SPECIES_LOKIX',
  level: 36,
  nature: 'NATURE_JOLLY',
  evs: { atk: 252, spdef: 4, spe: 252 },
  ability: 'ABILITY_AVENGER',
  item: 'ITEM_FOCUS_SASH',
  moves: ['MOVE_FIRST_IMPRESSION', 'MOVE_U_TURN', 'MOVE_RIDER_KICK', 'MOVE_AXE_KICK'],
}

function buildMon(spec: PlayerMonSpec): SimBattleMon {
  const party = buildPlayerParty([spec], 36, simData)
  return toBattleMon(party[0]!)
}

/** Battler 0 is our Azumarill, battler 1 the Grunt's Lokix (side 1). `timer` is
 * gSideTimers[B_SIDE_OPPONENT].retaliateTimer. Lokix is freshly switched in: from a
 * dark state `isFirstTurn = 2` (Fake Out/First Impression gate) and Showdown Mode's
 * onEntry flag (abilities.cc:6851-6855). */
function buildBattle(rng: RandomSource, timer: number) {
  const state = createBattleState({
    battlers: [
      createBattlerState(0, buildMon(AZUMARILL), 0),
      createBattlerState(1, buildMon(LOKIX), 0),
    ],
    rng,
  })
  state.sides[1].timers.retaliateTimer = timer
  const lokix = state.battlers[1]!
  lokix.volatiles.isFirstTurn = 2
  lokix.volatiles.showdownMode = true
  lokix.volatiles.started.showdownMode = true
  return state
}

function bridgeDamage(state: ReturnType<typeof buildBattle>) {
  return createBridgeDamageResolver({
    moveData: simData.moveData,
    typeChart: simData.typeChart,
    inverseTypeChart: simData.inverseTypeChart,
    moveBehaviors: simData.moveBehaviors,
    battleConstants: simData.battleConstants,
    random: state.rng,
    grounding: groundingFor(simData, state),
    turnOrder: TURN_ORDER,
    statStageRatios: RATIOS,
    dataContext: DATA_CONTEXT,
    inverseBattle: false,
  })
}

function loopDeps(state: ReturnType<typeof buildBattle>, damage: DamageResolver): TurnLoopDeps {
  return {
    turnOrder: TURN_ORDER,
    grounding: groundingFor(simData, state),
    damage,
    statStageRatios: RATIOS,
    dataContext: DATA_CONTEXT,
    hazardTypes: { typeChart: simData.typeChart, inverseTypeChart: simData.inverseTypeChart, inverseBattle: false },
  }
}

/** Runs Lokix's First Impression (battler 1 -> Azumarill, battler 0) through one real
 * turn with the given scripted RNG, returning the hit and the post-turn timer. */
function runFirstImpression(
  rngValues: number[],
  timer: number,
): { hits: number[]; timerAfter: number; hp: number } {
  const rng = scriptedRng(rngValues)
  const state = buildBattle(rng, timer)
  const bridge = bridgeDamage(state)
  const hits: number[] = []
  const wrapped: DamageResolver = {
    resolve: (s, atk, tgt, action, ctx) => {
      const res = bridge.resolve(s, atk, tgt, action, ctx)
      if (res.targetDamage !== null) hits.push(res.targetDamage)
      return res
    },
  }
  executeTurn(state, [null, useMove(0, 'MOVE_FIRST_IMPRESSION')], loopDeps(state, wrapped))
  return { hits, timerAfter: state.sides[1].timers.retaliateTimer, hp: state.battlers[0]!.mon.hp }
}

describe('parity: Museum Grunt Lokix Avenger First Impression vs Azumarill', () => {
  it('the turn after the faint (retaliateTimer 1): crit 16-roll range contains 70 and 71', () => {
    const setupState = buildBattle(scriptedRng([]), 1)
    const setupBridge = bridgeDamage(setupState)
    const range = setupBridge.damageRange!(setupState, 1, 0, 'MOVE_FIRST_IMPRESSION')!
    // Crit row: core 35, Swarm 1.2 + Avenger 1.5, type 0.5, crit 1.5, STAB 1.5.
    expect(range).toEqual({ min: 39, max: 47, critMin: 61, critMax: 72 })
    expect(range.critMin).toBeLessThanOrEqual(70)
    expect(range.critMax).toBeGreaterThanOrEqual(71)

    // Through the real turn loop, forcing the C's crit outcome with the crit roll.
    const critHits: number[] = []
    for (let roll = 0; roll < 16; roll++) {
      const out = runFirstImpression([5, 0, roll], 1)
      expect(out.hits).toHaveLength(1)
      critHits.push(out.hits[0]!)
    }
    expect({ min: Math.min(...critHits), max: Math.max(...critHits) }).toEqual({ min: 61, max: 72 })
    expect(critHits).toContain(70)
    expect(critHits).toContain(71)
    // Negative: the pre-fix (Avenger-missing) crit max was 48.
    expect(critHits.every((d) => d > 48)).toBe(true)
  })

  it('Avenger is gone after the end-of-turn decrement: timer 1 -> 0, crit max drops back to 48', () => {
    // The attacking turn itself ticks ENDTURN_RETALIATE (battle_util.c:2181-2183).
    const out = runFirstImpression([5, 0, 1], 1)
    expect(out.timerAfter).toBe(0)
    expect(out.hits).toEqual([71])

    // One turn later (timer 0) the same crit First Impression loses the 1.5x boost.
    const laterState = buildBattle(scriptedRng([]), 0)
    const laterRange = bridgeDamage(laterState).damageRange!(laterState, 1, 0, 'MOVE_FIRST_IMPRESSION')!
    expect(laterRange).toEqual({ min: 26, max: 31, critMin: 40, critMax: 48 })
    expect(laterRange.critMax).toBeLessThan(70)

    const laterHit = runFirstImpression([5, 0, 1], 0)
    expect(laterHit.hits).toEqual([47])
    expect(laterHit.hits).not.toContain(70)
    expect(laterHit.hits).not.toContain(71)
  })

  it('non-zero predicate: retaliateTimer 2 (the faint turn) also boosts, matching abilities.cc:3881', () => {
    // Unlike EFFECT_RETALIATE's `== 1` (battle_util.c:7033), Avenger's check is a
    // plain `if (retaliateTimer)`, so the faint turn itself (timer 2) is boosted too.
    const state = buildBattle(scriptedRng([]), 2)
    const range = bridgeDamage(state).damageRange!(state, 1, 0, 'MOVE_FIRST_IMPRESSION')!
    expect(range.critMax).toBe(72)
    expect(range.critMin).toBe(61)
  })
})
