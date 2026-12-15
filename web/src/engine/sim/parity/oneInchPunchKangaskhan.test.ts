/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Parity: Norman's Kangaskhan One Inch Punch vs our Duelumber (elite, both level 50,
// turn 2 of the fight: Kangaskhan is burned by its Flame Orb at the end of turn 1 and
// Duelumber has 136/166 HP).
//
// C rules checked:
//   - Guts sets `.negatesBurnAtkDrop = TRUE` (src/abilities.cc:1288-1294) and its
//     onOffensiveMultiplier boosts physical moves 1.5x while statused
//     (src/abilities.cc:1290-1292, HasAnyStatusOrAbility at battle_util.c:9247).
//   - CalculateStat's burn arm is `... && !IgnoresBurnAtkDrop(battler)`
//     (src/battle_util.c:7135); IgnoresBurnAtkDrop is
//     `RETURN_ABILITY_IF_FLAG(battler, FALSE, negatesBurnAtkDrop)`
//     (src/battle_util.c:7095-7098, macro at include/battle_util.h:277). So a
//     burned Guts attacker keeps its full 147 Attack instead of 73 (no /2, then
//     the 1.5x Guts boost lands in CalcFinalDmg).
//   - One Inch Punch: 90 BP, Fighting, physical, no effect, no STAB (Kangaskhan is
//     Normal); Fighting vs Rock/Fighting is 2x (types.json; no other modifiers).
//   - Kangaskhan's first innate is Parental Bond (species.json), whose
//     onParentalBond returns PARENTAL_BOND_HYPER_AGGRESSIVE
//     (src/abilities.cc:2514-2517): GetParentalBondCount returns 2
//     (src/battle_script_commands.c:1011-1015) and GetParentalBondMultiplier's
//     HYPER_AGGRESSIVE second hit is 0.25x (src/battle_util.c:7464-7468, applied in
//     CalcFinalDmg at :7631-7635).
//
// Hand arithmetic (UQ_4_12, fixed.ts: UQ_4_12(1.0) === 1024):
//   level 50 -> floor(2*50/5) + 2 = 22.
//   Kangaskhan Atk = floor((2*95 + 31 + 63)*50/100) + 5 = 147 (Jolly neutral Atk).
//   Duelumber Def = floor((2*140 + 31 + 0)*50/100) + 5 = 160 (EVs are atk 252 /
//     spe 252 / hp 4, Adamant neutral Def).
//   core = floor(floor(22*90*147/160)/50) + 2 = floor(1819/50) + 2 = 36 + 2 = 38.
//   finalModifier = type(2x = 2048) * Guts(1.5x = 1536) -> MulModifier = 3072;
//     no STAB, no other modifiers. ApplyModifier(3072, 38) = floor(117248/1024) = 114.
//   hit 1 rolls (r = 0..15, dmg*(100-r)/100) -> 114,112,111,110,109,108,107,106,
//     104,103,102,101,100,98,97,96: contains the C run's 112 and 100.
//   hit 2: MulModifier(3072, 256) = 768; ApplyModifier(768, 38) = floor(29696/1024)
//     = 29 -> rolls 29..24, containing the C run's 24.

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
import { STATUS1_BURN } from '../constants'
import { uq } from '../../fixed'

const simData = loadSimData()
const DATA_CONTEXT = simData.dataContext
const RATIOS = simData.statStageRatios
const TURN_ORDER = NEUTRAL_TURN_ORDER_CONTEXT

/** Fixed RNG stream: hit 0 draws accuracy (5 % 100 < 101 -> hit), crit roll (5 % 8
 * != 0, no crit) and its damage roll (% 16 = `roll`); MOVEEND_MULTIHIT_MOVE then draws
 * the next hit crit roll and hit 1 draws only its damage roll. So [acc, crit0, dmg0,
 * crit1, dmg1]. */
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

const DUELUMBER: PlayerMonSpec = {
  species: 'SPECIES_DUELUMBER',
  level: 50,
  nature: 'NATURE_ADAMANT',
  evs: { atk: 252, spe: 252, hp: 4 },
  ability: 'ABILITY_RAGING_BOXER',
  item: 'ITEM_CHOICE_BAND',
  moves: ['MOVE_FOCUS_PUNCH', 'MOVE_ROCK_WRECKER', 'MOVE_SELF_DESTRUCT', 'MOVE_CLOSE_COMBAT'],
}

const KANGASKHAN: PlayerMonSpec = {
  species: 'SPECIES_KANGASKHAN',
  level: 50,
  nature: 'NATURE_JOLLY',
  evs: { atk: 252, def: 4, spe: 252 },
  ability: 'ABILITY_GUTS',
  item: 'ITEM_FLAME_ORB',
  moves: ['MOVE_FAKE_OUT', 'MOVE_ONE_INCH_PUNCH', 'MOVE_COMET_PUNCH', 'MOVE_POWER_UP_PUNCH'],
}

/** Builds a SimBattleMon at the fight's turn-2 state: attacker burned, defender at
 * 136/166 HP. `overrides` lets the negative cases swap the attacker's ability or
 * clear its innates without touching the rest of the state. */
function buildMon(
  spec: PlayerMonSpec,
  opts: { burned?: boolean; hp?: number; clearInnates?: boolean } = {},
): SimBattleMon {
  const party = buildPlayerParty([spec], 50, simData)
  const slot = party[0]!
  if (opts.burned) slot.status1 = STATUS1_BURN
  if (opts.hp !== undefined) slot.hp = opts.hp
  if (opts.clearInnates) slot.abilities = { ...slot.abilities, innates: [null, null, null] }
  return toBattleMon(slot)
}

function buildBattle(
  rng: RandomSource,
  opts: { attackerAbility?: string; burned?: boolean; clearInnates?: boolean } = {},
) {
  const attackerSpec: PlayerMonSpec = opts.attackerAbility
    ? { ...KANGASKHAN, ability: opts.attackerAbility }
    : KANGASKHAN
  return createBattleState({
    battlers: [
      createBattlerState(0, buildMon(DUELUMBER, { hp: 136 }), 0),
      createBattlerState(
        1,
        buildMon(attackerSpec, { burned: opts.burned ?? true, clearInnates: opts.clearInnates }),
        0,
      ),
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

/** Runs one turn of One Inch Punch from the foe (battler 1) into Duelumber (battler 0)
 * through the sim's real multi-hit loop and returns each hit's damage, plus the
 * bridge resolver's type-effectiveness answer for the move. */
function runMove(
  rngValues: number[],
  opts: { attackerAbility?: string; burned?: boolean; clearInnates?: boolean } = {},
): { hits: number[]; typeEffectiveness: number; targetHp: number; attackerHp: number; randomCalls: number } {
  const rng = scriptedRng(rngValues)
  const state = buildBattle(rng, opts)
  const bridge = bridgeDamage(state)
  const effectiveness = bridge.typeEffectiveness!(state, 1, 0, 'MOVE_ONE_INCH_PUNCH').effectiveness!
  const hits: number[] = []
  const wrapped: DamageResolver = {
    resolve: (s, atk, tgt, action, ctx) => {
      const res = bridge.resolve(s, atk, tgt, action, ctx)
      if (res.targetDamage !== null) hits.push(res.targetDamage)
      return res
    },
  }
  executeTurn(state, [null, useMove(0, 'MOVE_ONE_INCH_PUNCH')], loopDeps(state, wrapped))
  return {
    hits,
    typeEffectiveness: effectiveness,
    targetHp: state.battlers[0]!.mon.hp,
    attackerHp: state.battlers[1]!.mon.hp,
    randomCalls: rng.calls,
  }
}

describe('parity: Norman Kangaskhan One Inch Punch vs Duelumber (turn 2, burned Guts)', () => {
  it('first-hit 16-roll range contains both 112 and 100; second Parental Bond hit exists', () => {
    const setupState = buildBattle(scriptedRng([]))
    const duelumber = setupState.battlers[0]!.mon
    const kangaskhan = setupState.battlers[1]!.mon
    expect(duelumber.maxHp).toBe(166)
    expect(duelumber.hp).toBe(136)
    expect(kangaskhan.maxHp).toBe(180)
    expect(kangaskhan.rawStats.atk).toBe(147)
    expect(duelumber.rawStats.def).toBe(160)

    const firstHits: number[] = []
    const secondHits: number[] = []
    for (let roll = 0; roll < 16; roll++) {
      const out = runMove([5, 5, roll, 5, roll])
      expect(out.typeEffectiveness).toBe(uq(2.0))
      expect(out.hits).toHaveLength(2)
      firstHits.push(out.hits[0]!)
      secondHits.push(out.hits[1]!)
      // End-of-turn burn chip: 180 / 16 = 11 -> 169, matching the C run.
      expect(out.attackerHp).toBe(169)
    }
    const firstRange = { min: Math.min(...firstHits), max: Math.max(...firstHits) }
    const secondRange = { min: Math.min(...secondHits), max: Math.max(...secondHits) }
    console.log('first-hit 16-roll range', JSON.stringify(firstRange), JSON.stringify(firstHits))
    console.log('second-hit 16-roll range', JSON.stringify(secondRange), JSON.stringify(secondHits))

    // Guts negates the burn Attack drop (full 147 Atk) and applies 1.5x in CalcFinalDmg.
    expect(firstRange).toEqual({ min: 96, max: 114 })
    expect(firstHits).toContain(112)
    expect(firstHits).toContain(100)
    // Negative: not the ~2x-low pre-fix range (burn /2 AND Guts 1.5x, ~48-57).
    expect(firstHits.every((d) => d > 60)).toBe(true)

    // Kangaskhan's innate Parental Bond gives a second hit at 0.25x; C observed 24.
    expect(secondRange).toEqual({ min: 24, max: 29 })
    expect(secondHits).toContain(24)
    expect(secondHits.every((d, i) => d < firstHits[i]!)).toBe(true)
  })

  it('negative: burned attacker without a negatesBurnAtkDrop ability still suffers the /2 burn drop', () => {
    const hits: number[] = []
    for (let roll = 0; roll < 16; roll++) {
      const out = runMove([5, 5, roll, 5, roll], { attackerAbility: 'ABILITY_TECHNICIAN' })
      expect(out.hits).toHaveLength(2)
      hits.push(out.hits[0]!)
    }
    const range = { min: Math.min(...hits), max: Math.max(...hits) }
    console.log('burned non-Guts first-hit range', JSON.stringify(range), JSON.stringify(hits))
    // Atk 147 -> 73 (burn /2); core floor(22*90*73/160)=903 -> 20; *2 type = 40 -> 34..40.
    expect(range).toEqual({ min: 34, max: 40 })
    expect(hits).not.toContain(112)
    expect(hits).not.toContain(100)
  })

  it('negative: unburned Guts does not apply the 1.5x boost (and no burn drop either)', () => {
    const hits: number[] = []
    for (let roll = 0; roll < 16; roll++) {
      const out = runMove([5, 5, roll, 5, roll], { burned: false })
      expect(out.hits).toHaveLength(2)
      hits.push(out.hits[0]!)
    }
    const range = { min: Math.min(...hits), max: Math.max(...hits) }
    console.log('unburned Guts first-hit range', JSON.stringify(range), JSON.stringify(hits))
    // core 38 * type 2 = 76 -> 64..76.
    expect(range).toEqual({ min: 64, max: 76 })
    expect(hits).not.toContain(112)
  })

  it('negative: without the Parental Bond innate there is only one hit', () => {
    for (let roll = 0; roll < 16; roll++) {
      const out = runMove([5, 5, roll], { clearInnates: true })
      expect(out.hits).toHaveLength(1)
    }
  })
})
