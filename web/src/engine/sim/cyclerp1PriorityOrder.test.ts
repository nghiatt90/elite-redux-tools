/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle rp1: the role policy must read the opponent's REAL turn order, not raw
// Speed and not damage alone. The evidence is the Sidney log's Mega Kingdra
// (131 / 72 HP) choosing Snipe Shot into Kingambit's Sucker Punch, which KOs it
// first (docs/battle-sim/role-policy-logs/role-TRAINER_SIDNEY-attack.log, game 1
// turn 12 and game 2 turn 13). Sucker Punch is priority +1 in the pinned
// snapshot; Snipe Shot, Dragon Pulse and Sludge Bomb are priority 0, so the
// sim's own getWhoStrikesFirst puts Kingambit first even though Mega Kingdra is
// much faster. `outspeeds` already calls getWhoStrikesFirst with both chosen
// actions (rolePolicy.ts:388-401), and getMovePriority applies the ability
// priority bonuses (turnOrder.ts:392; battle_main.c:4257-4292, :4386-4398).
//
// Damage numbers are read from the sim (`aiDamageRolls`) and asserted before
// they are used; nothing below assumes a roll. The HP patches are derived from
// those asserted ranges.
import { describe, expect, it } from 'vitest'

import type { AiDamageRolls } from './ai/aiCalcDamage'
import { aiDamageRolls } from './ai/aiCalcDamage'
import { PARTY_SIZE } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import type { PlayerChoice } from './driver/expectimax'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { guaranteedKo, ourDamageRange, predictAi } from './driver/policyInputs'
import type { RoleMemory, RoleName, RoleParams } from './driver/rolePolicy'
import {
  DEFAULT_SAFETY_PCT,
  chooseRoleAction,
  highestRoll,
  lowestRoll,
  meanRoll,
  outspeeds,
  readPredictions,
} from './driver/rolePolicy'
import { scoreBench } from './driver/teamLayer'
import type { BattleSession, StepResult } from './driver/session'
import { aiDamageDepsFor, beginTurn, buildMoveAction, createSession, stepTurn } from './driver/session'
import { createRandomSource } from './rng'
import type { BattleState } from './state'

const data = loadSimData()

const mon = (species: string, moves: string[], overrides: Partial<TrainerMonData> = {}): TrainerMonData => ({
  species,
  item: 'ITEM_NONE',
  nature: 'NATURE_HARDY',
  ability: 'ABILITY_GUTS',
  evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
  moves,
  ironPill: false,
  hiddenPowerType: 'TYPE_NORMAL',
  ...overrides,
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
  seed = 1,
): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons, overrides),
    rng: createRandomSource(seed),
  })
}

/** Writes a patch on both copies of a party slot (the active battler's mon and
 * the party mon), the shape a fixture needs for HP/stat overrides. */
function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

const memory = (): RoleMemory => ({ turn: 0, lastMove: null })

const moveId = (choice: PlayerChoice): string | null =>
  choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? null

function moveAction(s: BattleSession, battlerId: number, id: string) {
  return buildMoveAction(s.state, s.data, battlerId, id, s.turnDeps.damage)
}

/** One turn exactly as `playPolicyBattle` runs it: beginTurn, the policy, the
 * switch-slot write, stepTurn. Returns both the choice and the step result so a
 * fixture can assert who actually acted first. */
function playTurn(
  s: BattleSession,
  role: RoleName,
  params: RoleParams,
  mem: RoleMemory,
): { choice: PlayerChoice; result: StepResult } {
  beginTurn(s)
  const choice = chooseRoleAction(s, role, params, mem)
  s.state.battlers[0]!.monToSwitchIntoId = choice.switchTo ?? PARTY_SIZE
  const result = stepTurn(s, choice.action)
  return { choice, result }
}

/** Their move `id` (battler 1) onto our live battler 0. */
function attackRange(s: BattleSession, id: string): AiDamageRolls {
  return aiDamageRolls(s.state, id, 1, 0, aiDamageDepsFor(data, s.state, s.inverseBattle))!
}

function setRawSpeed(s: BattleSession, battlerId: number, spe: number): void {
  const active = s.state.battlers[battlerId]!
  const patch = { rawStats: { ...active.mon.rawStats, spe } }
  patchMon(s.state, (battlerId & 1) as 0 | 1, active.partyIndex, patch)
}

/** Kingdra Mega with the logged moveset against a Sucker Punch-only Kingambit.
 * Mega Kingdra's Speed base is 115, Kingambit's 50, so raw Speed is already on
 * our side; each fixture patches it higher anyway where the assertion says so. */
const loggedKingdra = (moves: string[]): PlayerMonSpec[] => [
  { species: 'SPECIES_KINGDRA_MEGA', level: 50, ability: 'ABILITY_SWIFT_SWIM', moves },
]

/** Patches our HP below Sucker Punch's KO range and returns the range the
 * assertions should derive from. Computed after HP is already below max so a
 * Multiscale at full HP cannot halve the number the policy will read. */
function patchBelowSuckerKo(s: BattleSession): AiDamageRolls {
  patchMon(s.state, 0, 0, { hp: 1 })
  const sucker = attackRange(s, 'MOVE_SUCKER_PUNCH')
  const hp = Math.max(1, lowestRoll(sucker) - 1)
  patchMon(s.state, 0, 0, { hp })
  return sucker
}

describe('cycle rp1 - the role policy reads the opponent priority move', () => {
  it('1. the logged Kingdra position: every damaging move is preempted and Kingdra faints first', () => {
    const s = session(loggedKingdra(['MOVE_SNIPE_SHOT', 'MOVE_DRAGON_PULSE', 'MOVE_SLUDGE_BOMB', 'MOVE_RAIN_DANCE']), [
      mon('SPECIES_KINGAMBIT', ['MOVE_SUCKER_PUNCH']),
    ])
    setRawSpeed(s, 0, 400)
    const sucker = patchBelowSuckerKo(s)
    const ourHp = s.state.battlers[0]!.mon.hp

    // The data facts the fixture turns on, read from the snapshot rather than
    // remembered: Sucker Punch is priority +1 and the three damaging Kingdra
    // moves are priority 0.
    expect(data.dataContext.move('MOVE_SUCKER_PUNCH')?.priority).toBe(1)
    expect(data.dataContext.move('MOVE_SNIPE_SHOT')?.priority).toBe(0)
    expect(data.dataContext.move('MOVE_DRAGON_PULSE')?.priority).toBe(0)
    expect(data.dataContext.move('MOVE_SLUDGE_BOMB')?.priority).toBe(0)
    expect(data.dataContext.move('MOVE_SUCKER_PUNCH')?.effect).toBe('EFFECT_SUCKER_PUNCH')

    // Raw Speed favours Kingdra; the sim's turn order does not.
    expect(s.state.battlers[0]!.mon.rawStats.spe).toBeGreaterThan(s.state.battlers[1]!.mon.rawStats.spe)
    expect(highestRoll(sucker)).toBeGreaterThanOrEqual(ourHp)
    const view = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view.koThreat).toBe(true)
    expect(view.predictedAction).not.toBeNull()
    expect(
      predictAi(s, 3, 0).every((sample) => sample.action?.chosenMove?.id === 'MOVE_SUCKER_PUNCH'),
    ).toBe(true)
    for (const id of ['MOVE_SNIPE_SHOT', 'MOVE_DRAGON_PULSE', 'MOVE_SLUDGE_BOMB']) {
      expect(outspeeds(s, moveAction(s, 0, id), view.predictedAction)).toBe(false)
    }

    // A real turn: the policy still picks Snipe Shot (there is no faster damaging
    // move to prefer), and Sucker Punch moves first and KOs Kingdra before it
    // can act.
    const { choice, result } = playTurn(s, 'attacker', {}, memory())
    expect(moveId(choice)).toBe('MOVE_SNIPE_SHOT')
    expect(result.outcome.actions[0]?.battlerId).toBe(1)
    expect(s.state.battlers[0]!.mon.hp).toBe(0)
    expect(s.state.battlers[1]!.mon.hp).toBe(s.state.battlers[1]!.mon.maxHp)
  })

  it('2. a priority move in the same bracket acts before Sucker Punch; without koThreat the stronger move wins', () => {
    const s = session(loggedKingdra(['MOVE_AQUA_JET', 'MOVE_SURF']), [mon('SPECIES_KINGAMBIT', ['MOVE_SUCKER_PUNCH'])])
    setRawSpeed(s, 0, 400)
    patchBelowSuckerKo(s)

    expect(data.dataContext.move('MOVE_AQUA_JET')?.priority).toBe(1)
    expect(data.dataContext.move('MOVE_SURF')?.priority).toBe(0)
    const surf = ourDamageRange(s, 'MOVE_SURF', 0, 1)!
    const aqua = ourDamageRange(s, 'MOVE_AQUA_JET', 0, 1)!
    // Precondition: Surf really is the stronger damaging move.
    expect(meanRoll(surf)).toBeGreaterThan(meanRoll(aqua))

    const view = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view.koThreat).toBe(true)
    expect(predictAi(s, 3, 0).every((x) => x.action?.chosenMove?.id === 'MOVE_SUCKER_PUNCH')).toBe(true)
    // Same +1 bracket, so raw Speed decides: Aqua Jet strikes first, Surf does
    // not.
    expect(outspeeds(s, moveAction(s, 0, 'MOVE_AQUA_JET'), view.predictedAction)).toBe(true)
    expect(outspeeds(s, moveAction(s, 0, 'MOVE_SURF'), view.predictedAction)).toBe(false)
    expect(moveId(chooseRoleAction(s, 'attacker', {}, memory()))).toBe('MOVE_AQUA_JET')

    // Negative: above Sucker Punch's KO range there is no preemption, so the
    // normal fallback ranking picks the stronger Surf.
    patchMon(s.state, 0, 0, { hp: s.state.battlers[0]!.mon.maxHp })
    const safe = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(safe.koThreat).toBe(false)
    expect(moveId(chooseRoleAction(s, 'attacker', {}, memory()))).toBe('MOVE_SURF')
  })

  it('3. a KO move we never get to use loses to a faster non-KO move when koThreat', () => {
    const s = session(loggedKingdra(['MOVE_AQUA_JET', 'MOVE_SURF']), [mon('SPECIES_KINGAMBIT', ['MOVE_SUCKER_PUNCH'])])
    setRawSpeed(s, 0, 400)

    // Choose the Kingambit HP so Surf's WORST roll is a guaranteed KO but Aqua
    // Jet's is not, then assert both from the sim's own ranges.
    const surf = ourDamageRange(s, 'MOVE_SURF', 0, 1)!
    const aqua = ourDamageRange(s, 'MOVE_AQUA_JET', 0, 1)!
    const surfLow = lowestRoll(surf)
    const aquaLow = lowestRoll(aqua)
    expect(surfLow).toBeGreaterThan(aquaLow)
    const kingambitHp = aquaLow + 1
    expect(surfLow).toBeGreaterThanOrEqual(kingambitHp)
    patchMon(s.state, 1, 0, { hp: kingambitHp })
    expect(guaranteedKo(surf, kingambitHp)).toBe(true)
    expect(guaranteedKo(aqua, kingambitHp)).toBe(false)

    patchBelowSuckerKo(s)
    const view = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view.koThreat).toBe(true)
    expect(predictAi(s, 3, 0).every((x) => x.action?.chosenMove?.id === 'MOVE_SUCKER_PUNCH')).toBe(true)
    expect(outspeeds(s, moveAction(s, 0, 'MOVE_SURF'), view.predictedAction)).toBe(false)
    expect(outspeeds(s, moveAction(s, 0, 'MOVE_AQUA_JET'), view.predictedAction)).toBe(true)
    // The KO is preempted, so the policy takes the faster non-KO move.
    expect(moveId(chooseRoleAction(s, 'attacker', {}, memory()))).toBe('MOVE_AQUA_JET')

    // Without koThreat the same position takes the guaranteed KO instead.
    patchMon(s.state, 0, 0, { hp: s.state.battlers[0]!.mon.maxHp })
    const safe = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(safe.koThreat).toBe(false)
    expect(moveId(chooseRoleAction(s, 'attacker', {}, memory()))).toBe('MOVE_SURF')
  })

  it('4. scoreBench reads the predicted move order, not raw Speed alone', () => {
    // Reserve A: faster raw, but only a priority-0 move.
    const a = session(
      [
        { species: 'SPECIES_MACHAMP', level: 50, moves: ['MOVE_TACKLE'] },
        { species: 'SPECIES_KINGDRA_MEGA', level: 50, ability: 'ABILITY_SWIFT_SWIM', moves: ['MOVE_SURF'] },
      ],
      [mon('SPECIES_KINGAMBIT', ['MOVE_SUCKER_PUNCH', 'MOVE_TACKLE'])],
    )
    patchMon(a.state, 0, 1, {
      rawStats: { ...a.state.sides[0].party[1]!.rawStats, spe: 400 },
    })
    patchMon(a.state, 1, 0, {
      rawStats: { ...a.state.battlers[1]!.mon.rawStats, spe: 100 },
    })
    expect(data.dataContext.move('MOVE_SURF')?.priority).toBe(0)
    expect(data.dataContext.move('MOVE_SUCKER_PUNCH')?.priority).toBe(1)
    // A predicted priority move preempts the priority-0 reserve move.
    expect(scoreBench(a, 1, ['MOVE_SUCKER_PUNCH'], 20)?.outspeeds).toBe(false)
    // A predicted priority-0 move from a slower foe does not.
    expect(scoreBench(a, 1, ['MOVE_TACKLE'], 20)?.outspeeds).toBe(true)
    // Empty list keeps the raw-Speed answer (the reserve is faster).
    expect(scoreBench(a, 1, [], 20)?.outspeeds).toBe(true)

    // Reserve B: slower raw, but its priority move beats the predicted one.
    const b = session(
      [
        { species: 'SPECIES_MACHAMP', level: 50, moves: ['MOVE_TACKLE'] },
        { species: 'SPECIES_KINGDRA_MEGA', level: 50, ability: 'ABILITY_SWIFT_SWIM', moves: ['MOVE_EXTREME_SPEED'] },
      ],
      [mon('SPECIES_KINGAMBIT', ['MOVE_SUCKER_PUNCH', 'MOVE_TACKLE'])],
    )
    patchMon(b.state, 0, 1, {
      rawStats: { ...b.state.sides[0].party[1]!.rawStats, spe: 50 },
    })
    patchMon(b.state, 1, 0, {
      rawStats: { ...b.state.battlers[1]!.mon.rawStats, spe: 100 },
    })
    expect(data.dataContext.move('MOVE_EXTREME_SPEED')?.priority).toBe(2)
    // Extreme Speed (+2) beats Sucker Punch (+1) outright.
    expect(scoreBench(b, 1, ['MOVE_SUCKER_PUNCH'], 20)?.outspeeds).toBe(true)
    // With no prediction it is the raw-Speed answer again (the reserve is slower).
    expect(scoreBench(b, 1, [], 20)?.outspeeds).toBe(false)
  })

  it('5. a status action keeps the sim order and is never ranked as faster damage', () => {
    const s = session(loggedKingdra(['MOVE_RAIN_DANCE', 'MOVE_SNIPE_SHOT']), [
      mon('SPECIES_KINGAMBIT', ['MOVE_SUCKER_PUNCH']),
    ])
    setRawSpeed(s, 0, 400)
    patchBelowSuckerKo(s)

    const rain = data.dataContext.move('MOVE_RAIN_DANCE')!
    expect(rain.split).toBe('STATUS')
    expect(rain.priority).toBe(0)
    const view = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view.koThreat).toBe(true)
    expect(predictAi(s, 3, 0).every((x) => x.action?.chosenMove?.id === 'MOVE_SUCKER_PUNCH')).toBe(true)
    // The sim's order still puts the +1 Sucker Punch first; `outspeeds` reports
    // exactly that and does not special-case the status action.
    expect(outspeeds(s, moveAction(s, 0, 'MOVE_RAIN_DANCE'), view.predictedAction)).toBe(false)
    // The attacker ranks only damaging moves, so the status move is not a
    // "faster damaging option" and the damaging fallback still wins.
    expect(moveId(chooseRoleAction(s, 'attacker', {}, memory()))).toBe('MOVE_SNIPE_SHOT')
  })
})
