/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Parity: Aipom Double Hit vs Brawly's Noivern Redux (elite, both level 23).
//
// C rules checked:
//   - CalcTypeEffectivenessMultiplier, src/battle_util.c:7985-7995:
//       `if (move != MOVE_STRUGGLE && moveType)`
//     and TYPE_NORMAL is 0 (include/constants/pokemon.h:8 / enum :31), so a NORMAL-type move
//     is falsy and the ENTIRE type-chart fold (including Ghost's 0x immunity and Rock's 0.5x
//     resistance) is skipped: typeEffectivenessModifier stays UQ_4_12(1.0).
//   - Technician, src/abilities.cc:1626-1630: basePower <= 60 -> MUL(1.5) (basePower is the
//     DECLARED power, CalcFinalDmg passes CalcMoveBasePower at battle_util.c:7503-7505).
//   - Choice Band, CalcAttackStat src/battle_util.c:7289: physical -> MulModifier(UQ_4_12(1.5))
//     then ApplyModifier, so 63 * 1.5 = 95 (round-half-up, fixed.ts).
//   - StabMultiplierInHalves, src/battle_util.c:7469-7481: Normal attacker -> 3 (1.5x).
//   - Double Hit hits twice full power: GetMultihitType/GetParentalBondType, and CalcMoveBasePower
//     (src/battle_util.c:6825-6907) has no EFFECT_DOUBLE_HIT power-scaling case.
//
// Hand arithmetic (UQ_4_12, fixed.ts): level 23 -> floor(46/5)+2 = 11.
//   dmg = floor(11 * 45 * 95 / 48 / 50) + 2 = floor(979 / 50) + 2 = 21.
//   finalModifier = type(1.0=1024) * Technician(1.5=1536) * STAB(1.5=1536) = 2304 (2.25).
//   applyModifier(2304, 21) = floor((2304*21 + 512) / 1024) = 47.
//   16 rolls (100-roll)%: idiv(47*(100-r),100) -> 39..47, which contains the C run's 42 and 43.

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
import { uq } from '../../fixed'

const simData = loadSimData()
const DATA_CONTEXT = simData.dataContext
const RATIOS = simData.statStageRatios
const TURN_ORDER = NEUTRAL_TURN_ORDER_CONTEXT

/** Fixed RNG stream: hit 0 draws accuracy (5 < 100, hit), crit roll (5 % 24/8 != 0, no crit)
 * and its damage roll (% 16 = `roll`); MOVEEND_MULTIHIT_MOVE then draws the next hit crit roll
 * (turn.ts:5752) and hit 1 draws only its damage roll. So [acc, crit0, dmg0, crit1, dmg1]. */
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

const AIPOM: PlayerMonSpec = {
  species: 'SPECIES_AIPOM',
  level: 23,
  nature: 'NATURE_ADAMANT',
  evs: { atk: 252, spe: 252, hp: 4 },
  ability: 'ABILITY_SUPER_LUCK',
  item: 'ITEM_CHOICE_BAND',
  moves: ['MOVE_DOUBLE_HIT', 'MOVE_KARATE_CHOP', null, null],
}

const NOIVERN: PlayerMonSpec = {
  species: 'SPECIES_NOIVERN_REDUX',
  level: 23,
  nature: 'NATURE_JOLLY',
  evs: { hp: 160, atk: 96, spe: 252 },
  ability: 'ABILITY_HYPER_AGGRESSIVE',
  item: 'ITEM_FOCUS_SASH',
  moves: [null, null, null, null],
}

function buildMon(spec: PlayerMonSpec): SimBattleMon {
  const party = buildPlayerParty([spec], 23, simData)
  return toBattleMon(party[0]!)
}

function buildBattle(rng: RandomSource, defenderSpec: PlayerMonSpec = NOIVERN) {
  return createBattleState({
    battlers: [
      createBattlerState(0, buildMon(AIPOM), 0),
      createBattlerState(1, buildMon(defenderSpec), 0),
    ],
    rng,
  })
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

/** Runs one turn of `moveId` through the sim's real multi-hit loop and returns each hit's
 * damage, plus the bridge resolver's type-effectiveness answer for the move. */
function runMove(
  rngValues: number[],
  moveId: string = 'MOVE_DOUBLE_HIT',
  defenderSpec: PlayerMonSpec = NOIVERN,
): { hits: number[]; typeEffectiveness: number; hp: number; randomCalls: number } {
  const rng = scriptedRng(rngValues)
  const state = buildBattle(rng, defenderSpec)
  const bridge = bridgeDamage(state)
  const effectiveness = bridge.typeEffectiveness!(state, 0, 1, moveId).effectiveness!
  const hits: number[] = []
  const wrapped: DamageResolver = {
    resolve: (s, atk, tgt, action, ctx) => {
      const res = bridge.resolve(s, atk, tgt, action, ctx)
      if (res.targetDamage !== null) hits.push(res.targetDamage)
      return res
    },
  }
  executeTurn(state, [useMove(1, moveId), null], loopDeps(state, wrapped))
  return { hits, typeEffectiveness: effectiveness, hp: state.battlers[1]!.mon.hp, randomCalls: rng.calls }
}

const MISDREAVUS: PlayerMonSpec = {
  species: 'SPECIES_MISDREAVUS',
  level: 23,
  nature: 'NATURE_HARDY',
  evs: {},
  ability: 'ABILITY_TRICKSTER',
  item: null,
  moves: [null, null, null, null],
}

const NOSEPASS: PlayerMonSpec = {
  species: 'SPECIES_NOSEPASS',
  level: 23,
  nature: 'NATURE_HARDY',
  evs: {},
  ability: 'ABILITY_POWER_SPOT',
  item: null,
  moves: [null, null, null, null],
}

describe('parity: Aipom Double Hit vs Brawly Noivern Redux', () => {
  it('non-crit per-hit 16-roll range contains both 42 and 43', () => {
    const setupState = buildBattle(scriptedRng([]))
    const setupBridge = bridgeDamage(setupState)
    const effectiveness = setupBridge.typeEffectiveness!(setupState, 0, 1, 'MOVE_DOUBLE_HIT').effectiveness!

    // Every modifier in the chain, printed for inspection: type chart is skipped for TYPE_NORMAL
    // (battle_util.c:7989 / TYPE_NORMAL=0), Technician 1.5, Choice Band on the Attack stat, STAB 1.5.
    const aipom = setupState.battlers[0]!.mon
    const noivern = setupState.battlers[1]!.mon
    console.log('=== Aipom Double Hit vs Noivern Redux modifiers ===')
    console.log('attacker', JSON.stringify({ species: aipom.speciesId, level: aipom.level, atk: aipom.rawStats.atk, item: aipom.itemId, ability: aipom.abilities, types: aipom.types }))
    console.log('defender', JSON.stringify({ species: noivern.speciesId, level: noivern.level, hp: noivern.hp, maxHp: noivern.maxHp, def: noivern.rawStats.def, item: noivern.itemId, ability: noivern.abilities, types: noivern.types }))
    console.log('move', JSON.stringify({ id: 'MOVE_DOUBLE_HIT', power: DATA_CONTEXT.move('MOVE_DOUBLE_HIT')?.power, type: DATA_CONTEXT.move('MOVE_DOUBLE_HIT')?.type }))
    console.log('modifiers', JSON.stringify({ typeEffectiveness: effectiveness, choiceBandAtk: 95, technician: '1.5', stab: '1.5', crit: false }))

    // 16 damage rolls (roll=0 is the 100% roll, roll=15 is 85%): both hits non-crit.
    const perHitRolls: number[] = []
    for (let roll = 0; roll < 16; roll++) {
      const out = runMove([5, 5, roll, 5, roll])
      expect(out.hits).toHaveLength(2)
      perHitRolls.push(...out.hits)
    }
    const range = { min: Math.min(...perHitRolls), max: Math.max(...perHitRolls) }
    console.log('per-hit 16-roll range', JSON.stringify(range), JSON.stringify(perHitRolls))
    expect(effectiveness).toBe(uq(1.0))
    expect(range).toEqual({ min: 39, max: 47 })
    expect(perHitRolls).toContain(42)
    expect(perHitRolls).toContain(43)
    // Negative: not an immunity and not the inflated pre-fix-looking 52-54 numbers.
    expect(perHitRolls).not.toContain(52)
    expect(perHitRolls.every((d) => d > 0)).toBe(true)
  })

  it('general rule: Normal-type moves are flat neutral vs any defender type (C TYPE_NORMAL == 0)', () => {
    // Second matchup through data/v2.65beta only: Aipom's Double Hit vs a mono-Ghost species
    // (SPECIES_MISDREAVUS) and a mono-Rock species (SPECIES_NOSEPASS) is 1.0x, not 0x / 0.5x.
    const ghostEffect = runMove([5, 5, 0, 5, 0], 'MOVE_DOUBLE_HIT', MISDREAVUS)
    expect(ghostEffect.typeEffectiveness).toBe(uq(1.0))
    expect(ghostEffect.hits).toHaveLength(2)
    expect(ghostEffect.hits.every((d) => d > 0)).toBe(true)

    const rockEffect = runMove([5, 5, 0, 5, 0], 'MOVE_DOUBLE_HIT', NOSEPASS)
    expect(rockEffect.typeEffectiveness).toBe(uq(1.0))
    expect(rockEffect.hits).toHaveLength(2)
    expect(rockEffect.hits.every((d) => d > 0)).toBe(true)

    // A second Normal move (Quick Attack, effect-less single hit) is flat 1.0 vs the Ghost too.
    const quickAttack = runMove([5, 5, 0], 'MOVE_QUICK_ATTACK', MISDREAVUS)
    expect(quickAttack.typeEffectiveness).toBe(uq(1.0))
    expect(quickAttack.hits).toHaveLength(1)
    expect(quickAttack.hits[0]).toBeGreaterThan(0)
  })

  it('negative: a non-Normal move still uses the type chart (Fighting vs Rock/Ghost is immune)', () => {
    // Fighting vs Ghost is 0x (types.json), so Karate Chop into the same Noivern deals nothing --
    // proving the Normal skip did not make every type neutral.
    const out = runMove([5, 5, 0, 5, 0], 'MOVE_KARATE_CHOP')
    expect(out.typeEffectiveness).toBe(0)
    expect(out.hits).toEqual([0])
    expect(out.hp).toBe(88)
  })
})
