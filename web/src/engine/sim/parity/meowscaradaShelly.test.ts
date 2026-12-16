/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Parity: Shelly's Meowscarada (elite, level 55) Fake Out vs our Azumarill and
// Flower Trick vs our Duelumber.
//
// C rules checked:
//   - Protean, src/abilities.cc:2331-2342:
//       CHECK(CheckAndSetOncePerTurnAbility(battler, ability))
//       CHECK_NOT(IS_BATTLER_OF_TYPE(battler, moveType))
//       CHECK(move != MOVE_STRUGGLE)
//       SET_BATTLER_TYPE(gBattlerAttacker, moveType)
//     invoked from Cmd_attackcanceler's onBeforeAttack loop,
//     src/battle_script_commands.c:1104-1131, after the :1093 MOVES_BLOCK checks
//     and before HITMARKER_OBEYS (:1146), Magic Coat (:1153) and the accuracy check.
//     SET_BATTLER_TYPE (include/battle.h:755-760) writes type1 = type2 = moveType,
//     type3 = TYPE_MYSTERY; IS_BATTLER_OF_TYPE (:753-754) tests all three slots.
//     Meowscarada's innates are OVERGROW / PROTEAN / LONG_REACH (species.json).
//   - StabMultiplierInHalves, src/battle_util.c:7450-7461: IS_BATTLER_OF_TYPE ->
//     returns 3 (1.5x), folded into CalcFinalDmg's STAB stage (:7611-7617).
//   - Long Reach, src/abilities.cc:2782-2787: physical move -> MUL(1.2).
//   - Overgrow = SWARM_MULTIPLIER(TYPE_GRASS), src/abilities.cc:330-339 and
//     :1305-1307: Grass move, hp > maxHP/3 -> MUL(1.2).
//   - Raw Wood (Duelumber innate), src/abilities.cc:4349-4359: onDefensiveMultiplier
//     Grass -> RESISTANCE(.5); its onOffensiveMultiplier keeps the default
//     APPLY_ON_SELF and does not fire for the defender as source (battle_util.c:6950).
//   - Types (types.json): Normal vs Water/Fairy = 1x; Grass vs Rock/Fighting = 2x
//     (Grass 2x Rock, 1x Fighting).
//
// Stats (CalculateMonStatsMaster, IV 31): level 55 -> floor(2*55/5)+2 = 24.
//   Meowscarada Atk (base 110, Jolly neutral Atk, EV 252):
//     floor((2*110+31+63)*55/100)+5 = floor(17270/100)+5 = 177.
//   Azumarill Def (base 90, Adamant neutral Def, EV 0):
//     floor((2*90+31)*55/100)+5 = floor(11605/100)+5 = 121.
//   Duelumber Def (base 140, Adamant neutral Def, EV 0):
//     floor((2*140+31)*55/100)+5 = floor(17105/100)+5 = 176.
//   Duelumber Max HP (base 90, EV 4): floor((2*90+31+1)*55/100)+55+10 = 181.
//
// Hand arithmetic (UQ_4_12, fixed.ts; uq(1.2)=1228, uq(1.5)=1536, uq(0.5)=512):
//   Fake Out (power 40, Normal physical):
//     core = floor(floor(floor(24*40)*177/121)/50)+2 = floor(1404/50)+2 = 30.
//     Protean retypes type1=type2 from GRASS/DARK to NORMAL BEFORE damage, so
//     STAB = 1.5. Ability multiplier: Long Reach mulModifier(1024,1228)=1228.
//     finalModifier = 1024 -> type(1024) = 1024 -> ability(1228) = 1228
//       -> STAB(1536) = mulModifier(1228,1536) = 1842.
//     ApplyModifier(1842,30) = floor((1842*30+512)/1024) = 54.
//     16 rolls idiv(54*(100-r),100) = 45..54, contains the C run's 48 and 52.
//   Flower Trick (power 70, Grass physical, always crits):
//     In the C fight Meowscarada's type is NORMAL after its Fake Out's Protean
//     (SET_BATTLER_TYPE persists until the next attack), so this test starts the
//     attacker as NORMAL/NORMAL/MYSTERY. Protean then retypes NORMAL -> GRASS.
//     core = floor(floor(floor(24*70)*177/176)/50)+2 = floor(1689/50)+2 = 35.
//     Ability multiplier: Long Reach 1024->1228, Overgrow mulModifier(1228,1228)=1473,
//       Raw Wood RESISTANCE(.5) mulModifier(1473,512)=737.
//     finalModifier = 1024 -> type(2048) = 2048 -> ability(737) = 1474
//       -> STAB Grass(1536) = mulModifier(1474,1536) = 2211.
//     Crit (always crit, :7535-7541) is direct on core: ApplyModifier(1536,35) = 53.
//     Final: ApplyModifier(2211,53) = floor((2211*53+512)/1024) = 114.
//     16 rolls idiv(114*(100-r),100) = 96..114, contains the C run's 109 and 114.
//   Without Protean (type stays NORMAL, no Grass STAB): finalModifier = 1474,
//     ApplyModifier(1474,53) = 76 -> rolls 64..76 (the pre-fix TS range).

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

/** Fixed RNG stream, drawn in Cmd_accuracycheck's order: accuracy roll, then the
 * move's crit roll (only when the crit denominator is not 1), then the damage
 * percentile (`Random() % 16`, turn.ts / damageResolver.ts). Fake Out uses
 * [acc, crit, roll]; Flower Trick always crits (denominator 1, no crit draw) and
 * uses [acc, roll]. */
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

const MEOWSCARADA: PlayerMonSpec = {
  species: 'SPECIES_MEOWSCARADA',
  level: 55,
  nature: 'NATURE_JOLLY',
  evs: { atk: 252, hp: 4, spe: 252 },
  ability: 'ABILITY_MAGIC_GUARD',
  item: 'ITEM_FOCUS_SASH',
  moves: ['MOVE_FLOWER_TRICK', 'MOVE_KNOCK_OFF', 'MOVE_TRIPLE_AXEL', 'MOVE_FAKE_OUT'],
}

const AZUMARILL: PlayerMonSpec = {
  species: 'SPECIES_AZUMARILL',
  level: 55,
  nature: 'NATURE_ADAMANT',
  evs: { atk: 252, spe: 252, hp: 4 },
  ability: 'ABILITY_SAP_SIPPER',
  item: 'ITEM_CHOICE_BAND',
  moves: ['MOVE_STAR_CRASH', 'MOVE_BELLY_DRUM', 'MOVE_DIVE', 'MOVE_HYPER_BEAM'],
}

const DUELUMBER: PlayerMonSpec = {
  species: 'SPECIES_DUELUMBER',
  level: 55,
  nature: 'NATURE_ADAMANT',
  evs: { atk: 252, spe: 252, hp: 4 },
  ability: 'ABILITY_RAGING_BOXER',
  item: 'ITEM_CHOICE_BAND',
  moves: ['MOVE_YGGDRASIL_FORCE', 'MOVE_HEAD_SMASH', 'MOVE_BULK_UP', 'MOVE_SELF_DESTRUCT'],
}

function buildMon(spec: PlayerMonSpec): SimBattleMon {
  const party = buildPlayerParty([spec], 55, simData)
  return toBattleMon(party[0]!)
}

function buildBattle(rng: RandomSource, defenderSpec: PlayerMonSpec) {
  return createBattleState({
    battlers: [
      createBattlerState(0, buildMon(MEOWSCARADA), 0),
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

interface MoveRun {
  hits: number[]
  types: [string, string, string]
  triggers: number[]
}

function runMove(
  rngValues: number[],
  moveId: string,
  defenderSpec: PlayerMonSpec,
  options: { priorTypes?: [string, string, string]; withoutProtean?: boolean } = {},
): MoveRun {
  const rng = scriptedRng(rngValues)
  const state = buildBattle(rng, defenderSpec)
  const attacker = state.battlers[0]!
  if (options.priorTypes) attacker.mon.types = options.priorTypes
  if (options.withoutProtean) attacker.mon.abilities.innates[1] = null
  const bridge = bridgeDamage(state)
  const hits: number[] = []
  const wrapped: DamageResolver = {
    resolve: (s, atk, tgt, action, ctx) => {
      const res = bridge.resolve(s, atk, tgt, action, ctx)
      if (res.targetDamage !== null) hits.push(res.targetDamage)
      return res
    },
  }
  executeTurn(state, [useMove(1, moveId), null], loopDeps(state, wrapped))
  return {
    hits,
    types: attacker.mon.types,
    triggers: [...attacker.turn.turnAbilityTriggers],
  }
}

describe('parity: Shelly Meowscarada vs Azumarill and Duelumber', () => {
  it('Fake Out 16-roll non-crit range on full-HP Azumarill contains 48 and 52', () => {
    const rolls: number[] = []
    let lastRun: MoveRun | null = null
    for (let roll = 0; roll < 16; roll++) {
      const out = runMove([5, 5, roll], 'MOVE_FAKE_OUT', AZUMARILL)
      expect(out.hits).toHaveLength(1)
      rolls.push(out.hits[0]!)
      lastRun = out
    }
    const range = { min: Math.min(...rolls), max: Math.max(...rolls) }
    // Protean's SET_BATTLER_TYPE(NORMAL) is visible on the attacker afterwards.
    expect(lastRun!.types).toEqual(['NORMAL', 'NORMAL', 'MYSTERY'])
    expect(range).toEqual({ min: 45, max: 54 })
    expect(rolls).toContain(48)
    expect(rolls).toContain(52)
    // Negative: the pre-fix range (no Protean STAB) is 30-36.
    expect(range.min).toBeGreaterThan(36)
  })

  it('Flower Trick always-crit range on full-HP Duelumber contains 109 and 114', () => {
    const priorTypes: [string, string, string] = ['NORMAL', 'NORMAL', 'MYSTERY']
    const rolls: number[] = []
    let lastRun: MoveRun | null = null
    for (let roll = 0; roll < 16; roll++) {
      const out = runMove([5, roll], 'MOVE_FLOWER_TRICK', DUELUMBER, { priorTypes })
      expect(out.hits).toHaveLength(1)
      rolls.push(out.hits[0]!)
      lastRun = out
    }
    const range = { min: Math.min(...rolls), max: Math.max(...rolls) }
    // Protean changed NORMAL -> GRASS before damage (SET_BATTLER_TYPE).
    expect(lastRun!.types).toEqual(['GRASS', 'GRASS', 'MYSTERY'])
    expect(range).toEqual({ min: 96, max: 114 })
    expect(rolls).toContain(109)
    expect(rolls).toContain(114)
    // Negative: no Grass STAB (the pre-fix TS range) is 64-76.
    expect(range.min).toBeGreaterThan(76)

    // The bridge's deterministic damageRange prediction (used by policies) sees the
    // same before-attack retype without consuming the once-per-turn trigger.
    const state = buildBattle(scriptedRng([]), DUELUMBER)
    state.battlers[0]!.mon.types = priorTypes
    const rangeBefore = bridgeDamage(state).damageRange!(state, 0, 1, 'MOVE_FLOWER_TRICK')
    expect(rangeBefore).toEqual({ min: 64, max: 76, critMin: 96, critMax: 114 })
    expect(state.battlers[0]!.turn.turnAbilityTriggers[2]).toBe(0)
  })

  it('negative: without the Protean innate neither move gets the retyped STAB', () => {
    const fakeOut: number[] = []
    for (let roll = 0; roll < 16; roll++) {
      const out = runMove([5, 5, roll], 'MOVE_FAKE_OUT', AZUMARILL, { withoutProtean: true })
      expect(out.hits).toHaveLength(1)
      fakeOut.push(out.hits[0]!)
    }
    expect({ min: Math.min(...fakeOut), max: Math.max(...fakeOut) }).toEqual({ min: 30, max: 36 })
    expect(fakeOut).not.toContain(48)

    const flowerTrick: number[] = []
    for (let roll = 0; roll < 16; roll++) {
      const out = runMove([5, roll], 'MOVE_FLOWER_TRICK', DUELUMBER, {
        priorTypes: ['NORMAL', 'NORMAL', 'MYSTERY'],
        withoutProtean: true,
      })
      expect(out.hits).toHaveLength(1)
      flowerTrick.push(out.hits[0]!)
    }
    expect({ min: Math.min(...flowerTrick), max: Math.max(...flowerTrick) }).toEqual({ min: 64, max: 76 })
    expect(flowerTrick).not.toContain(109)
  })
})
