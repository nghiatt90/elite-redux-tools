/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle 20n: the attacker's KO pick takes the KO that actually lands. Among
// guaranteed KOs the highest accuracy wins, then the highest lowest roll. Every
// damage number was computed once with `ourDamageRange` on the fixture named in
// its comment, at level 50, Hardy, 0 EVs, 31 IVs (the game forces 31 -- CLAUDE.md).
import { describe, expect, it } from 'vitest'

import { PARTY_SIZE } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import type { PlayerChoice } from './driver/expectimax'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import type { PolicyTraceEntry } from './driver/policyBattle'
import { ourDamageRange } from './driver/policyInputs'
import type { RoleMemory } from './driver/rolePolicy'
import { chooseRoleAction, evaluateMoves, lowestRoll, outspeeds, readPredictions } from './driver/rolePolicy'
import type { BattleSession } from './driver/session'
import { beginTurn, buildMoveAction, createSession, stepTurn } from './driver/session'
import { createRandomSource } from './rng'
import type { BattleState } from './state'

const data = loadSimData()

const mon = (species: string, moves: string[]): TrainerMonData => ({
  species,
  item: 'ITEM_NONE',
  nature: 'NATURE_HARDY',
  ability: 'ABILITY_GUTS',
  evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
  moves,
  ironPill: false,
  hiddenPowerType: 'TYPE_NORMAL',
})

const parties = (mons: TrainerMonData[]) => ({ ace: mons, elite: mons, hell: mons })

const opponent = (mons: TrainerMonData[], overrides: Partial<TrainerData> = {}): TrainerData => ({
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: parties(mons),
  ...overrides,
})

function session(
  playerMons: PlayerMonSpec[],
  foeMons: TrainerMonData[],
  overrides: Partial<TrainerData> = {},
): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons, overrides),
    rng: createRandomSource(1),
  })
}

/** Writes a patch on both copies of a party slot (the active battler's mon and
 * the party mon), the shape a fixture needs for HP/speed overrides. */
function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

const memory = (): RoleMemory => ({ turn: 0, lastMove: null })

const moveId = (choice: PlayerChoice): string | null =>
  choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? null

/** Burns our first turn with a harmless Celebrate so `isFirstTurn` becomes 0
 * without using Fake Out (a real turn, never a hand-written flag). */
function burnFirstTurn(s: BattleSession): void {
  beginTurn(s)
  s.state.battlers[0]!.monToSwitchIntoId = PARTY_SIZE
  stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_CELEBRATE'))
  expect(s.state.battlers[0]!.volatiles.isFirstTurn).toBe(0)
}

const playerOne = (moves: string[]): PlayerMonSpec[] => [{ species: 'SPECIES_SNORLAX', level: 50, moves }]

describe('cycle 20n - attacker: the KO that lands', () => {
  it('takes a 100% guaranteed KO over a 90% one with the bigger lowest roll', () => {
    // Snorlax (Atk 110) vs a Water/Ground Swampert, level 50. Power Whip (120
    // Grass, 4x, 90% accuracy): lowest roll 200. Body Slam (85 Normal STAB, 100%):
    // lowest roll 53. At HP 53 both are guaranteed KOs; the 90% move (listed
    // first, so move order cannot decide) has the higher lowest roll.
    const s = session(
      playerOne(['MOVE_POWER_WHIP', 'MOVE_BODY_SLAM']),
      [mon('SPECIES_SWAMPERT', ['MOVE_CELEBRATE'])],
    )
    patchMon(s.state, 1, 0, { hp: 53 })
    const whip = ourDamageRange(s, 'MOVE_POWER_WHIP', 0, 1)!
    const slam = ourDamageRange(s, 'MOVE_BODY_SLAM', 0, 1)!
    expect(lowestRoll(whip)).toBe(200)
    expect(lowestRoll(slam)).toBe(53)
    expect(lowestRoll(whip)).toBeGreaterThan(lowestRoll(slam))
    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const choice = chooseRoleAction(s, 'attacker', {}, memory(), trace)
    expect(moveId(choice)).toBe('MOVE_BODY_SLAM')
    expect(trace[0]!.tags).toEqual(['attacker', 'ko'])
  })

  it('takes the higher lowest roll when both KOs share an accuracy, listed second', () => {
    // Same attacker vs a Machamp. Body Slam (85 Normal STAB, 100%): lowest roll
    // 63, listed first. Double-Edge (130 Normal STAB, 100%): lowest roll 96,
    // listed second. At HP 63 both KO; equal accuracy keeps the old tie-break,
    // the higher lowest roll, so Double-Edge wins even though it is second.
    const s = session(
      playerOne(['MOVE_BODY_SLAM', 'MOVE_DOUBLE_EDGE']),
      [mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])],
    )
    patchMon(s.state, 1, 0, { hp: 63 })
    const slam = ourDamageRange(s, 'MOVE_BODY_SLAM', 0, 1)!
    const edge = ourDamageRange(s, 'MOVE_DOUBLE_EDGE', 0, 1)!
    expect(lowestRoll(slam)).toBe(63)
    expect(lowestRoll(edge)).toBe(96)
    expect(lowestRoll(edge)).toBeGreaterThan(lowestRoll(slam))
    beginTurn(s)
    expect(moveId(chooseRoleAction(s, 'attacker', {}, memory()))).toBe('MOVE_DOUBLE_EDGE')
  })

  it('takes a 50% guaranteed KO over a more accurate move that does not KO', () => {
    // vs a Snorlax at 100 HP: Dynamic Punch (120 Fighting, 2x, 50%): lowest roll
    // 139, so a guaranteed KO; Body Slam (85 Normal STAB, 100%): lowest roll 75,
    // no KO. Only one move is in the KO pool, so accuracy never competes.
    const s = session(
      playerOne(['MOVE_DYNAMIC_PUNCH', 'MOVE_BODY_SLAM']),
      [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])],
    )
    patchMon(s.state, 1, 0, { hp: 100 })
    expect(lowestRoll(ourDamageRange(s, 'MOVE_DYNAMIC_PUNCH', 0, 1)!)).toBe(139)
    expect(lowestRoll(ourDamageRange(s, 'MOVE_BODY_SLAM', 0, 1)!)).toBe(75)
    beginTurn(s)
    expect(moveId(chooseRoleAction(s, 'attacker', {}, memory()))).toBe('MOVE_DYNAMIC_PUNCH')
  })

  it('keeps a faster 90% KO over a slower 100% KO (faster pool wins)', () => {
    // vs a Machamp at 59 HP: Power Whip (120 Grass, 90%, priority 0) and Vital
    // Throw (120 Fighting, accuracy 0 -> 100, priority -1) both have lowest roll
    // 59, so both KO. We are faster (spe 200 vs 1) and the foe uses a priority-0
    // Body Slam, so only Power Whip is in the faster pool; Vital Throw's 100%
    // accuracy cannot outrank it. Without the faster filter both are in the pool
    // and the 100%-accurate Vital Throw would win.
    const s = session(
      playerOne(['MOVE_POWER_WHIP', 'MOVE_VITAL_THROW']),
      [mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])],
    )
    patchMon(s.state, 0, 0, { rawStats: { ...s.state.battlers[0]!.mon.rawStats, spe: 200 } })
    patchMon(s.state, 1, 0, { rawStats: { ...s.state.battlers[1]!.mon.rawStats, spe: 1 } })
    patchMon(s.state, 1, 0, { hp: 59 })
    const whip = ourDamageRange(s, 'MOVE_POWER_WHIP', 0, 1)!
    const vital = ourDamageRange(s, 'MOVE_VITAL_THROW', 0, 1)!
    expect(lowestRoll(whip)).toBe(59)
    expect(lowestRoll(vital)).toBe(59)

    const view = readPredictions(s, 50)
    const moves = evaluateMoves(s, null)
    const whipInfo = moves.find((info) => info.moveId === 'MOVE_POWER_WHIP')!
    const vitalInfo = moves.find((info) => info.moveId === 'MOVE_VITAL_THROW')!
    expect(outspeeds(s, whipInfo.choice.action, view.predictedAction)).toBe(true)
    expect(outspeeds(s, vitalInfo.choice.action, view.predictedAction)).toBe(false)

    beginTurn(s)
    expect(moveId(chooseRoleAction(s, 'attacker', {}, memory()))).toBe('MOVE_POWER_WHIP')
  })

  it('still takes the priority KO when slower and threatened', () => {
    // vs a Machamp at 30 HP: Body Slam (85 Normal STAB, 100%, priority 0, lowest
    // roll 63) is listed first and has the bigger lowest roll; Quick Attack (40
    // Normal STAB, 100%, priority 2, lowest roll 30) is second. Our HP is 80 and
    // we are slower (spe 1 vs 200), so the foe's Body Slam (46 max) is
    // threatening. Only Quick Attack outruns it, so the faster pool holds it.
    const s = session(
      playerOne(['MOVE_BODY_SLAM', 'MOVE_QUICK_ATTACK']),
      [mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])],
    )
    patchMon(s.state, 0, 0, { rawStats: { ...s.state.battlers[0]!.mon.rawStats, spe: 1 } })
    patchMon(s.state, 1, 0, { rawStats: { ...s.state.battlers[1]!.mon.rawStats, spe: 200 } })
    patchMon(s.state, 0, 0, { hp: 80 })
    patchMon(s.state, 1, 0, { hp: 30 })
    expect(lowestRoll(ourDamageRange(s, 'MOVE_BODY_SLAM', 0, 1)!)).toBe(63)
    expect(lowestRoll(ourDamageRange(s, 'MOVE_QUICK_ATTACK', 0, 1)!)).toBe(30)
    beginTurn(s)
    expect(moveId(chooseRoleAction(s, 'attacker', {}, memory()))).toBe('MOVE_QUICK_ATTACK')
  })

  it('the Scyther case: Fury Swipes (100%) over Fury Cutter (90%)', () => {
    // Scyther Mega (Atk 150) holding Loaded Dice vs Alakazam Redux (130 max HP).
    // Fury Cutter (EFFECT_TRIPLE_KICK, 90%): lowest roll 278; Fury Swipes
    // (EFFECT_MULTI_HIT, 100%, 4 hits with Loaded Dice): lowest roll 120. Both
    // KO at HP 120; Fury Cutter is listed first and has the higher lowest roll,
    // but only Fury Swipes is certain to land. The fixture's max HP is 130, so
    // the replay's 203 HP cannot hold both KOs; 120 is the highest HP where both
    // do.
    const s = session(
      [
        {
          species: 'SPECIES_SCYTHER_MEGA',
          level: 50,
          moves: ['MOVE_FURY_CUTTER', 'MOVE_FURY_SWIPES'],
          item: 'ITEM_LOADED_DICE',
        },
      ],
      [mon('SPECIES_ALAKAZAM_REDUX', ['MOVE_CELEBRATE'])],
    )
    patchMon(s.state, 1, 0, { hp: 120 })
    const cutter = ourDamageRange(s, 'MOVE_FURY_CUTTER', 0, 1)!
    const swipes = ourDamageRange(s, 'MOVE_FURY_SWIPES', 0, 1)!
    expect(lowestRoll(cutter)).toBe(278)
    expect(lowestRoll(swipes)).toBe(120)
    expect(lowestRoll(cutter)).toBeGreaterThan(lowestRoll(swipes))
    beginTurn(s)
    expect(moveId(chooseRoleAction(s, 'attacker', {}, memory()))).toBe('MOVE_FURY_SWIPES')
  })

  it('does not treat an off-turn Fake Out as a KO move', () => {
    // After a played turn (isFirstTurn 0), Fake Out is not a KO move even though
    // its lowest roll (30) would finish a 30-HP Machamp: BattleScript_EffectFakeOut
    // fails via jumpifnotfirstturn (battle_scripts_1.s:5930-5934). Power Whip
    // (90%, lowest roll 59) is the only real KO, so it is chosen. Ungated, Fake
    // Out's 100% accuracy would beat it.
    const s = session(
      playerOne(['MOVE_FAKE_OUT', 'MOVE_POWER_WHIP', 'MOVE_CELEBRATE']),
      [mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])],
    )
    patchMon(s.state, 1, 0, { hp: 30 })
    burnFirstTurn(s)
    expect(lowestRoll(ourDamageRange(s, 'MOVE_FAKE_OUT', 0, 1)!)).toBe(30)
    expect(lowestRoll(ourDamageRange(s, 'MOVE_POWER_WHIP', 0, 1)!)).toBe(59)
    beginTurn(s)
    expect(moveId(chooseRoleAction(s, 'attacker', {}, memory()))).toBe('MOVE_POWER_WHIP')
  })

  it('does not treat an off-turn Astonish as a KO move', () => {
    // Same gate for the other EFFECT_FAKE_OUT moves: Astonish (40 Ghost, 100%)
    // lowest roll 20 finishes a 20-HP Machamp but cannot work off the first turn,
    // so the 90% Power Whip (lowest roll 59) is taken.
    const s = session(
      playerOne(['MOVE_ASTONISH', 'MOVE_POWER_WHIP', 'MOVE_CELEBRATE']),
      [mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])],
    )
    patchMon(s.state, 1, 0, { hp: 20 })
    burnFirstTurn(s)
    expect(lowestRoll(ourDamageRange(s, 'MOVE_ASTONISH', 0, 1)!)).toBe(20)
    expect(lowestRoll(ourDamageRange(s, 'MOVE_POWER_WHIP', 0, 1)!)).toBe(59)
    beginTurn(s)
    expect(moveId(chooseRoleAction(s, 'attacker', {}, memory()))).toBe('MOVE_POWER_WHIP')
  })

  it('reaches the same 100%-over-90% choice through a delegating role', () => {
    // setupSweeper with no boost move falls through to chooseAttacker with the
    // same fixture as the first case: Body Slam (100%) over Power Whip (90%).
    const s = session(
      playerOne(['MOVE_POWER_WHIP', 'MOVE_BODY_SLAM']),
      [mon('SPECIES_SWAMPERT', ['MOVE_CELEBRATE'])],
    )
    patchMon(s.state, 1, 0, { hp: 53 })
    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const choice = chooseRoleAction(s, 'setupSweeper', {}, memory(), trace)
    expect(moveId(choice)).toBe('MOVE_BODY_SLAM')
    expect(trace[0]!.tags).toEqual(['setupSweeper', 'ko'])
  })
})
