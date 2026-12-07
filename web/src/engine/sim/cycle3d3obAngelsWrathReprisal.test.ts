/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 3d3ob: Angel's Wrath's blocked-attacker stat drop.
//
// C lines checked (pipeline/.upstream/eliteredux-source):
//   src/battle_script_commands.c:4343-4347 -- MOVEEND_PROTECT_LIKE_EFFECT runs when
//       touchedProtectLike is set, and clears the flag as it enters.
//   src/battle_script_commands.c:4353-4374 -- the MOVE_IRON_DEFENSE case. It swaps
//       attacker and target (:4355-4358) so gBattleMons[gBattlerTarget] is the contact
//       attacker, then for j = 1 .. NUM_STATS-1 skips a stage of 0 (the minimum) and runs
//       `change = change || ChangeStatBuffs(gBattlerTarget, -1, j, STAT_BUFF_DONT_SET_BUFFERS, NULL)`
//       (:4359-4361). The short-circuit keeps only the FIRST stat that actually changes;
//       a blocked call returns 0 and the loop tries the next one. `effect = 0` (:4372)
//       when nothing changed, so the whole move-end effect is a no-op.
//   src/battle_script_commands.c:9709-9711 -- ChangeStatBuffsImplicit lowers its SECOND
//       battler argument unless MOVE_EFFECT_AFFECTS_USER is set.
//   src/battle_script_commands.c:9713-9830 -- ChangeStatBuffs returns 0 when a drop is
//       blocked (Mist, JumpIfMoveAffectedByProtect, GetStatDropBlock -> Clear Body et al.).
//   src/battle_script_commands.c:1198-1201 -- touchedProtectLike is set only when the
//       blocked move makes contact (or is PROTECT_BLOCK_ALWAYS_TOUCH). This is the
//       no-contact gate; MOVE_IRON_DEFENSE itself is a plain PROTECT_BLOCK.
//   src/battle_util.c:6605-6616 -- MOVE_IRON_DEFENSE blocks every non-status move.
//   src/abilities.cc:5635-5641 -- Angel's Wrath writes gRoundStructs[battler].protectMove
//       = MOVE_IRON_DEFENSE; the ordinary EFFECT_DEFENSE_UP_2 script does not.
//   include/constants/pokemon.h:105-110, :122-124 -- STAT_ATK=1 .. STAT_SPDEF=5,
//       MIN_STAT_STAGE=0 (so a stored 0 is the minimum), DEFAULT_STAT_STAGE=6,
//       MAX_STAT_STAGE=12. include/constants/global.h:68 -- NUM_STATS=6.
import { describe, expect, it } from 'vitest'

import { NUM_STATS, STAT_ATK, STAT_DEF, STAT_SPATK, STAT_SPDEF, STAT_SPEED } from './constants'
import { createBattleState, createBattlerState } from './create'
import { loadSimData } from './driver/loadSimData'
import { groundingFor } from './driver/session'
import type { BattleState, SimBattleMon } from './state'
import type { DamageResolver, TurnLoopDeps } from './turn'
import { handleProtectLikeMoveEnd } from './turn'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'

const SIM = loadSimData()

const NO_DAMAGE: DamageResolver = {
  resolve: () => ({ targetDamage: 0, attackerDamage: null, unmodelled: [] }),
}

function depsFor(state: BattleState): TurnLoopDeps {
  const { isBattlerGrounded: _dropped, ...rest } = NEUTRAL_TURN_ORDER_CONTEXT
  return {
    turnOrder: rest,
    grounding: groundingFor(SIM, state),
    damage: NO_DAMAGE,
    statStageRatios: SIM.statStageRatios,
    dataContext: SIM.dataContext,
    hazardTypes: { typeChart: SIM.typeChart, inverseTypeChart: SIM.inverseTypeChart, inverseBattle: false },
  }
}

const abilities = (ability: string | null): SimBattleMon['abilities'] => ({ ability, innates: [null, null, null] })

function mon(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return {
    speciesId: 'SPECIES_MUDKIP',
    rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 },
    moves: ['MOVE_TACKLE', null, null, null],
    pp: [35, 0, 0, 0],
    hp: 300,
    maxHp: 300,
    itemId: null,
    statStages: [],
    types: ['NORMAL', 'MYSTERY', 'MYSTERY'],
    level: 50,
    nature: 'NATURE_HARDY',
    hiddenPowerType: null,
    speedDown: false,
    abilities: abilities(null),
    gender: 'MALE',
    status1: 0,
    status2: 0,
    ...overrides,
  }
}

/** Battler 0 is the contact attacker (the one that can be lowered); battler 1 holds the
 * Iron Defense protect. Both start at neutral stages via createBattlerState. */
function battle(attackerOverrides: Partial<SimBattleMon> = {}): BattleState {
  return createBattleState({
    battlers: [
      createBattlerState(0, mon(attackerOverrides), 0),
      createBattlerState(
        1,
        mon({
          speciesId: 'SPECIES_MUDKIP',
          abilities: abilities('ABILITY_ANGELS_WRATH'),
          moves: ['MOVE_IRON_DEFENSE', null, null, null],
        }),
        0,
      ),
    ],
    rng: { random16: () => 0 },
  })
}

/** A direct MOVEEND_PROTECT_LIKE_EFFECT call, as cycle 138's Camouflage test does.
 * `touched` models Cmd_attackcanceler's :1198-1201 gate: true for a blocked contact move. */
function runEnd(state: BattleState, moveId = 'MOVE_TACKLE', touched = true) {
  state.battlers[0]!.round.touchedProtectLike = touched
  state.battlers[1]!.round.protectMove = 'MOVE_IRON_DEFENSE'
  const notes: string[] = []
  const outcome = handleProtectLikeMoveEnd(state, 0, 1, moveId, depsFor(state), notes)
  return { outcome, notes }
}

const stage = (state: BattleState, stat: number) => state.battlers[0]!.mon.statStages[stat]

describe("Angel's Wrath: a blocked contact attacker loses one stat stage (battle_script_commands.c:4353-4374)", () => {
  it('neutral attacker: Attack 6 -> 5 and every other stat stays at 6', () => {
    const state = battle()
    const { outcome } = runEnd(state)
    expect(outcome.statChanges).toEqual([{ battlerId: 0, stat: STAT_ATK, change: -1 }])
    expect(stage(state, STAT_ATK)).toBe(5)
    for (const stat of [STAT_DEF, STAT_SPEED, STAT_SPATK, STAT_SPDEF]) expect(stage(state, stat)).toBe(6)
    // The flag is consumed (:4347), so a later move-end pass cannot drop again.
    expect(state.battlers[0]!.round.touchedProtectLike).toBe(false)
  })

  it('Attack already at the minimum (stored 0): Defense 6 -> 5', () => {
    const state = battle()
    state.battlers[0]!.mon.statStages[STAT_ATK] = 0
    const { outcome } = runEnd(state)
    expect(outcome.statChanges).toEqual([{ battlerId: 0, stat: STAT_DEF, change: -1 }])
    expect(stage(state, STAT_ATK)).toBe(0)
    expect(stage(state, STAT_DEF)).toBe(5)
  })

  it('stops after the first changed stat: Attack +1 -> neutral, Sp. Atk stays at +1', () => {
    const state = battle()
    state.battlers[0]!.mon.statStages[STAT_ATK] = 7
    state.battlers[0]!.mon.statStages[STAT_SPATK] = 7
    const { outcome } = runEnd(state)
    expect(outcome.statChanges).toEqual([{ battlerId: 0, stat: STAT_ATK, change: -1 }])
    expect(stage(state, STAT_ATK)).toBe(6)
    expect(stage(state, STAT_SPATK)).toBe(7)
  })

  it('negative: a Clear Body attacker blocks every drop (ChangeStatBuffs returns 0 each time)', () => {
    const state = battle({ abilities: abilities('ABILITY_CLEAR_BODY') })
    const { outcome } = runEnd(state)
    expect(outcome.statChanges).toBeNull()
    for (let stat = STAT_ATK; stat < NUM_STATS; stat++) expect(stage(state, stat)).toBe(6)
  })

  it('negative: a move without contact never sets touchedProtectLike, so nothing is lowered', () => {
    // MOVE_SWIFT is special and carries no contact flag in moves.json, so :1200-1201 leaves
    // touchedProtectLike false and MOVEEND_PROTECT_LIKE_EFFECT does not run (:4344).
    expect(SIM.dataContext.move('MOVE_SWIFT')?.flags.contact).toBeUndefined()
    const state = battle()
    const { outcome } = runEnd(state, 'MOVE_SWIFT', false)
    expect(outcome.statChanges).toBeNull()
    for (let stat = STAT_ATK; stat < NUM_STATS; stat++) expect(stage(state, stat)).toBe(6)
  })
})
