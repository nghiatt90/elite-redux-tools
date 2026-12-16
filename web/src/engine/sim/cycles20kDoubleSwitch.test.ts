/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { PARTY_SIZE } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import type { PolicyTraceEntry } from './driver/policyBattle'
import {
  DEFAULT_SAFETY_PCT,
  evaluateMoves,
  highestRoll,
  lowestRoll,
  meanRoll,
  rangeOnOurReserve,
  readPredictions,
  stateWithReserve,
} from './driver/rolePolicy'
import { beginTurn, cloneSession, createSession, stepTurn } from './driver/session'
import type { BattleSession } from './driver/session'
import {
  DEFAULT_TEAM_GENES,
  TEAM_PURPOSES,
  acceptableSwitchIn,
  createTeamLayer,
  isGoodCounter,
  planDoubleSwitch,
  scoreBench,
  stayTest,
} from './driver/teamLayer'
import type { TeamGenes, TeamPurpose } from './driver/teamLayer'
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

function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

const onlyPurpose = (purpose: TeamPurpose): Record<TeamPurpose, boolean> => ({
  preserve: purpose === 'preserve',
  sacrifice: purpose === 'sacrifice',
  counter: purpose === 'counter',
  doubleSwitch: purpose === 'doubleSwitch',
  entryAbility: purpose === 'entryAbility',
  support: purpose === 'support',
  ppLoop: purpose === 'ppLoop',
})

const playerCelebrateLead: PlayerMonSpec = {
  species: 'SPECIES_SNORLAX',
  level: 50,
  moves: ['MOVE_CELEBRATE'],
}

const playerGengarCounter: PlayerMonSpec = {
  species: 'SPECIES_GENGAR',
  level: 50,
  moves: ['MOVE_SHADOW_BALL'],
}

describe('cycle s20k - team layer doubleSwitch purpose', () => {
  it('case 1: fires when a safe first switch and a good second counter exist', () => {
    const foeMachamp = mon('SPECIES_MACHAMP', ['MOVE_POWER_UP_PUNCH'])
    const s = session(
      [playerCelebrateLead, playerGengarCounter, playerGengarCounter],
      [foeMachamp],
    )

    // Calculate Shadow Ball damage against Machamp and patch Machamp HP so 2 * lowest >= hp
    const sub = stateWithReserve(s.state, 0, s.state.sides[0].party[1]!, 1)
    const probe = cloneSession({ ...s, state: sub }, 0)
    const gengarMoves = evaluateMoves(probe, null).filter((m) => m.moveId === 'MOVE_SHADOW_BALL')
    expect(gengarMoves.length).toBeGreaterThan(0)
    const shadowBallRoll = lowestRoll(gengarMoves[0]!.range!)
    expect(shadowBallRoll).toBeGreaterThan(0)

    // Gate: our Celebrate Snorlax must be threatened (Body Slam at 80 HP) or the
    // shared active-mon gate would keep doubleSwitch from firing at all. Patch
    // HP before readPredictions.
    patchMon(s.state, 0, 0, { hp: 80 })
    patchMon(s.state, 1, 0, { hp: 2 * shadowBallRoll, maxHp: 2 * shadowBallRoll })

    // Verify preconditions
    const view = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view.predictedMoveId).toBe('MOVE_POWER_UP_PUNCH')
    expect(view.predictedAction).not.toBeNull()
    expect(view.threatened).toBe(true)

    // Snorlax cannot KO with Celebrate -> stay test is false
    const stay = stayTest(s, view)
    expect(stay.stay).toBe(false)

    // Gengar is immune to Power-Up Punch (Fighting); Normal cannot be the immunity here
    // because battle_util.c:7989 skips the type chart for TYPE_NORMAL == 0.
    const bodySlamOnGengar = rangeOnOurReserve(s, 'MOVE_POWER_UP_PUNCH', 1)
    expect(bodySlamOnGengar?.isImmune).toBe(true)

    expect(2 * shadowBallRoll).toBeGreaterThanOrEqual(s.state.battlers[1]!.mon.hp)

    // Check planDoubleSwitch directly
    const genes: TeamGenes = {
      ...DEFAULT_TEAM_GENES,
      purposeFlags: onlyPurpose('doubleSwitch'),
    }
    const plan = planDoubleSwitch(s, view, genes)
    expect(plan).not.toBeNull()
    expect(plan!.firstSlot).toBe(1)
    expect(plan!.secondSlot).toBe(2)
    expect(plan!.secondMoveId).toBe('MOVE_POWER_UP_PUNCH')

    // Drive through teamLayer policy
    const layer = createTeamLayer({
      roles: ['attacker', 'attacker', 'attacker'],
      genes,
    })
    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)
    expect(choice).not.toBeNull()
    expect(choice!.action.action).toBe('SWITCH')
    expect(choice!.switchTo).toBe(1)
    expect(trace[0]!.tags).toEqual(['team', 'doubleSwitch'])

    // Apply the choice to the live session as policyBattle.ts does
    const gengarHpBefore = s.state.sides[0].party[1]!.hp
    s.state.battlers[0]!.monToSwitchIntoId = choice!.switchTo ?? PARTY_SIZE
    stepTurn(s, choice!.action)

    expect(s.state.battlers[0]!.partyIndex).toBe(1)
    expect(s.state.battlers[0]!.mon.hp).toBe(gengarHpBefore)
  })

  it('case 2: active mon KOs the foe in one hit, so the gate is false', () => {
    // Fast lead Gengar with Shadow Ball vs low HP Machamp (1 hit KO, outspeeds)
    const fastGengarLead: PlayerMonSpec = {
      species: 'SPECIES_GENGAR',
      level: 50,
      moves: ['MOVE_SHADOW_BALL'],
    }
    const foeMachamp = mon('SPECIES_MACHAMP', ['MOVE_POWER_UP_PUNCH'])
    const s = session(
      [fastGengarLead, playerGengarCounter, playerGengarCounter],
      [foeMachamp],
    )

    // Patch foe Machamp to 10 HP so Gengar easily KOs with 1 hit
    patchMon(s.state, 1, 0, { hp: 10 })

    const view = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view.predictedMoveId).toBe('MOVE_POWER_UP_PUNCH')

    const stay = stayTest(s, view)
    expect(stay.stay).toBe(true)
    expect(stay.outspeedsWithKo).toBe(true)

    const genes: TeamGenes = {
      ...DEFAULT_TEAM_GENES,
      purposeFlags: onlyPurpose('doubleSwitch'),
    }
    // The shared active-mon gate stops the plan: Gengar KOes in two.
    const plan = planDoubleSwitch(s, view, genes)
    expect(plan).toBeNull()

    const layer = createTeamLayer({
      roles: ['attacker', 'attacker', 'attacker'],
      genes,
    })
    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)

    // Active mon stays and attacks, no doubleSwitch
    expect(trace.some((t) => t.tags.includes('doubleSwitch'))).toBe(false)
    expect(choice?.switchTo).toBeUndefined()
  })

  it('case 3: no good counter to the second prediction gives null plan and no switch', () => {
    // Lead Celebrate, bench mons are both Gengar with Celebrate only
    const nonCounterBench: PlayerMonSpec = {
      species: 'SPECIES_GENGAR',
      level: 50,
      moves: ['MOVE_CELEBRATE'],
    }
    const foeMachamp = mon('SPECIES_MACHAMP', ['MOVE_POWER_UP_PUNCH'])
    const s = session(
      [playerCelebrateLead, nonCounterBench, nonCounterBench],
      [foeMachamp],
    )

    // First switch-in (slot 1) is still acceptable
    const genes: TeamGenes = {
      ...DEFAULT_TEAM_GENES,
      purposeFlags: onlyPurpose('doubleSwitch'),
    }
    const acceptable = acceptableSwitchIn(s, 1, ['MOVE_POWER_UP_PUNCH'], genes)
    expect(acceptable).not.toBeNull()

    // Gate open (threatened), so the null plan below tests the missing counter.
    patchMon(s.state, 0, 0, { hp: 80 })
    const view = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view.threatened).toBe(true)
    const plan = planDoubleSwitch(s, view, genes)
    expect(plan).toBeNull()

    const layer = createTeamLayer({
      roles: ['attacker', 'attacker', 'attacker'],
      genes,
    })
    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)
    expect(trace.some((t) => t.tags.includes('doubleSwitch'))).toBe(false)
    expect(choice?.switchTo).toBeUndefined()
  })

  it('case 4: first hit not negligible (> switchInSafety%) gives null plan', () => {
    const playerMachampBench: PlayerMonSpec = {
      species: 'SPECIES_MACHAMP',
      level: 50,
      moves: ['MOVE_CLOSE_COMBAT'],
    }
    const foeMachamp = mon('SPECIES_MACHAMP', ['MOVE_POWER_UP_PUNCH'])
    const s = session(
      [playerCelebrateLead, playerGengarCounter, playerMachampBench],
      [foeMachamp],
    )

    // Calculate Shadow Ball damage against Machamp and patch Machamp HP so 2 * lowest >= hp (as in case 1)
    const sub = stateWithReserve(s.state, 0, s.state.sides[0].party[1]!, 1)
    const probe = cloneSession({ ...s, state: sub }, 0)
    const gengarMoves = evaluateMoves(probe, null).filter((m) => m.moveId === 'MOVE_SHADOW_BALL')
    expect(gengarMoves.length).toBeGreaterThan(0)
    const shadowBallRoll = lowestRoll(gengarMoves[0]!.range!)
    expect(shadowBallRoll).toBeGreaterThan(0)

    // Gate open (threatened), so the null plan below tests only the first hit's
    // size against switchInSafety.
    patchMon(s.state, 0, 0, { hp: 80 })
    patchMon(s.state, 1, 0, { hp: 2 * shadowBallRoll, maxHp: 2 * shadowBallRoll })

    const view = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view.predictedMoveId).toBe('MOVE_POWER_UP_PUNCH')
    expect(view.predictedAction).not.toBeNull()
    expect(view.threatened).toBe(true)

    const genes: TeamGenes = {
      ...DEFAULT_TEAM_GENES,
      purposeFlags: onlyPurpose('doubleSwitch'),
    }

    const hp = s.state.sides[0].party[2]!.hp
    const range = rangeOnOurReserve(s, 'MOVE_POWER_UP_PUNCH', 2)
    expect(range).not.toBeNull()
    const high = highestRoll(range!)
    expect(high).toBeLessThan(hp)
    const lossPct = (high / hp) * 100
    expect(high * 100).toBeGreaterThan(DEFAULT_TEAM_GENES.switchInSafety * hp)

    expect(acceptableSwitchIn(s, 2, ['MOVE_POWER_UP_PUNCH'], genes)).toBeNull()

    const scored = scoreBench(s, 2, ['MOVE_POWER_UP_PUNCH'], genes.switchInSafety)
    expect(scored).not.toBeNull()
    expect(isGoodCounter(s, 2, scored!, s.state.battlers[1]!.mon.hp, view.predictedAction)).toBe(true)

    // Plan is null with default switchInSafety
    expect(planDoubleSwitch(s, view, genes)).toBeNull()

    // Control: relaxed switchInSafety makes plan non-null
    const controlGenes: TeamGenes = {
      ...genes,
      switchInSafety: Math.ceil(lossPct) + 1,
    }
    const controlPlan = planDoubleSwitch(s, view, controlGenes)
    expect(controlPlan).not.toBeNull()
  })

  it('case 5: live session state and RNG are unchanged by planDoubleSwitch', () => {
    const foeMachamp = mon('SPECIES_MACHAMP', ['MOVE_POWER_UP_PUNCH'])
    const s1 = session(
      [playerCelebrateLead, playerGengarCounter, playerGengarCounter],
      [foeMachamp],
      {},
      42,
    )
    const s2 = session(
      [playerCelebrateLead, playerGengarCounter, playerGengarCounter],
      [foeMachamp],
      {},
      42,
    )

    // Patch foe Machamp HP so plan fires, and our Snorlax so the gate is open.
    patchMon(s1.state, 0, 0, { hp: 80 })
    patchMon(s2.state, 0, 0, { hp: 80 })
    patchMon(s1.state, 1, 0, { hp: 50 })
    patchMon(s2.state, 1, 0, { hp: 50 })

    const view = readPredictions(s1, DEFAULT_SAFETY_PCT)
    expect(view.threatened).toBe(true)
    const genes: TeamGenes = {
      ...DEFAULT_TEAM_GENES,
      purposeFlags: onlyPurpose('doubleSwitch'),
    }

    const { rng: _r1, ...stateBefore } = s1.state
    const snapshotBefore = structuredClone(stateBefore)

    const plan = planDoubleSwitch(s1, view, genes)
    expect(plan).not.toBeNull()

    const { rng: _r2, ...stateAfter } = s1.state
    expect(stateAfter).toEqual(snapshotBefore)
    expect(s1.state.rng.random16()).toBe(s2.state.rng.random16())
  })

  it('case 6: doubleSwitch flag false suppresses the rule; TEAM_PURPOSES check', () => {
    const foeMachamp = mon('SPECIES_MACHAMP', ['MOVE_POWER_UP_PUNCH'])
    const s = session(
      [playerCelebrateLead, playerGengarCounter, playerGengarCounter],
      [foeMachamp],
    )
    // Gate open (threatened), so the flag is the only thing suppressing the rule.
    patchMon(s.state, 0, 0, { hp: 80 })
    patchMon(s.state, 1, 0, { hp: 50 })

    const genes: TeamGenes = {
      ...DEFAULT_TEAM_GENES,
      purposeFlags: {
        ...DEFAULT_TEAM_GENES.purposeFlags,
        doubleSwitch: false,
      },
    }

    const layer = createTeamLayer({
      roles: ['attacker', 'attacker', 'attacker'],
      genes,
    })
    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    layer.policy(s, 1, trace)
    expect(trace.some((t) => t.tags.includes('doubleSwitch'))).toBe(false)

    // With doubleSwitch isolated and off, no switch is chosen
    const sIsolated = session(
      [playerCelebrateLead, playerGengarCounter, playerGengarCounter],
      [foeMachamp],
    )
    patchMon(sIsolated.state, 0, 0, { hp: 80 })
    patchMon(sIsolated.state, 1, 0, { hp: 50 })
    const layerIsolated = createTeamLayer({
      roles: ['attacker', 'attacker', 'attacker'],
      genes: {
        ...DEFAULT_TEAM_GENES,
        purposeFlags: {
          ...onlyPurpose('doubleSwitch'),
          doubleSwitch: false,
        },
      },
    })
    beginTurn(sIsolated)
    const choiceIsolated = layerIsolated.policy(sIsolated, 1, [])
    expect(choiceIsolated?.switchTo).toBeUndefined()

    // Assert TEAM_PURPOSES equals the 7-element default order
    expect(TEAM_PURPOSES).toEqual([
      'preserve',
      'sacrifice',
      'counter',
      'doubleSwitch',
      'entryAbility',
      'support',
      'ppLoop',
    ])
    expect(DEFAULT_TEAM_GENES.purposeOrder).toEqual([...TEAM_PURPOSES])
    expect(DEFAULT_TEAM_GENES.purposeFlags.doubleSwitch).toBe(true)
  })

  it('case A: does not fire when the active mon KOs in two, isolated from speed', () => {
    const playerSnorlaxBodySlam: PlayerMonSpec = {
      species: 'SPECIES_SNORLAX',
      level: 50,
      moves: ['MOVE_BODY_SLAM'],
    }
    const foeMachamp = mon('SPECIES_MACHAMP', ['MOVE_POWER_UP_PUNCH'])
    const s = session(
      [playerSnorlaxBodySlam, playerGengarCounter, playerGengarCounter],
      [foeMachamp],
    )
    // Gate input: our slower Snorlax is threatened by Body Slam at 80 HP.
    patchMon(s.state, 0, 0, { hp: 80 })

    // Snorlax's Body Slam onto their Machamp: worst roll 63 (2 * 63 = 126).
    const sub = stateWithReserve(s.state, 0, s.state.sides[0].party[0]!, 0)
    const probe = cloneSession({ ...s, state: sub }, 0)
    const bodySlams = evaluateMoves(probe, null).filter((m) => m.moveId === 'MOVE_BODY_SLAM')
    expect(bodySlams.length).toBeGreaterThan(0)
    const snorlaxLowest = lowestRoll(bodySlams[0]!.range!)
    expect(snorlaxLowest).toBe(63)
    expect(2 * snorlaxLowest).toBe(126)
    patchMon(s.state, 1, 0, { hp: 2 * snorlaxLowest })

    const view = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view.threatened).toBe(true)
    const stay = stayTest(s, view)
    expect(stay.stay).toBe(false) // a one-hit KO is not possible

    const genes: TeamGenes = {
      ...DEFAULT_TEAM_GENES,
      purposeFlags: onlyPurpose('doubleSwitch'),
    }
    // At 126 HP the worst roll doubled reaches their HP; Snorlax needs two hits
    // and is slower while Machamp also needs two, so it loses the race and the
    // gate opens.
    expect(planDoubleSwitch(s, view, genes)).not.toBeNull()

    // Control: one more HP takes the two-hit KO off the table and the plan
    // appears; only the gate input differs, and the bench is still a counter.
    patchMon(s.state, 1, 0, { hp: 2 * snorlaxLowest + 1 })
    const controlView = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(controlView.threatened).toBe(true)
    const bench = scoreBench(s, 1, ['MOVE_POWER_UP_PUNCH'], genes.switchInSafety)
    expect(bench).not.toBeNull()
    expect(isGoodCounter(s, 1, bench!, s.state.battlers[1]!.mon.hp, controlView.predictedAction)).toBe(true)
    expect(planDoubleSwitch(s, controlView, genes)).not.toBeNull()

    // Back to the gate-open fixture for the trace assertion.
    patchMon(s.state, 1, 0, { hp: 2 * snorlaxLowest })
    const layer = createTeamLayer({
      roles: ['attacker', 'attacker', 'attacker'],
      genes,
    })
    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)
    expect(trace.some((t) => t.tags.includes('doubleSwitch'))).toBe(true)
    expect(choice?.switchTo).toBe(1)
  })

  it('case B: does not fire when the active outspeeds with heavy damage but cannot KO in two', () => {
    const playerJolteon: PlayerMonSpec = { species: 'SPECIES_JOLTEON', level: 50, moves: ['MOVE_THUNDERBOLT'] }
    const playerMachampCounter: PlayerMonSpec = {
      species: 'SPECIES_MACHAMP',
      level: 50,
      moves: ['MOVE_CLOSE_COMBAT'],
    }
    const foeMachamp = mon('SPECIES_MACHAMP', ['MOVE_POWER_UP_PUNCH'])
    const s = session([playerJolteon, playerGengarCounter, playerMachampCounter], [foeMachamp])

    const sub = stateWithReserve(s.state, 0, s.state.sides[0].party[0]!, 0)
    const probe = cloneSession({ ...s, state: sub }, 0)
    const thunderbolts = evaluateMoves(probe, null).filter((m) => m.moveId === 'MOVE_THUNDERBOLT')
    expect(thunderbolts.length).toBeGreaterThan(0)
    const tbLow = lowestRoll(thunderbolts[0]!.range!)
    const tbMean = meanRoll(thunderbolts[0]!.range!)
    expect(tbLow).toBe(78)
    expect(tbMean).toBe(84.6875)
    expect(2 * tbLow).toBe(156)
    expect(2 * tbMean).toBe(169.375)

    const view = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view.predictedMoveId).toBe('MOVE_POWER_UP_PUNCH')
    // 2 * 78 = 156 < 165 (no two-hit KO) but 2 * 84.6875 = 169.375 >= 165.
    expect(s.state.battlers[1]!.mon.hp).toBe(165)
    expect(2 * tbLow).toBeLessThan(s.state.battlers[1]!.mon.hp)
    expect(2 * tbMean).toBeGreaterThanOrEqual(s.state.battlers[1]!.mon.hp)

    const genes: TeamGenes = {
      ...DEFAULT_TEAM_GENES,
      switchInSafety: 50,
      purposeFlags: onlyPurpose('doubleSwitch'),
    }
    expect(planDoubleSwitch(s, view, genes)).toBeNull()

    // The bench is otherwise a valid counter: Machamp takes Body Slam for
    // 58/165 and KOs in two with Close Combat.
    const bench = scoreBench(s, 2, ['MOVE_POWER_UP_PUNCH'], 50)
    expect(bench).not.toBeNull()
    expect(isGoodCounter(s, 2, bench!, s.state.battlers[1]!.mon.hp, view.predictedAction)).toBe(true)

    // Control: at 175 HP, 2 * 84.6875 = 169.375 < 175, so the outspeed is not
    // heavy; only the active's outspeed remains and the gate opens.
    patchMon(s.state, 1, 0, { hp: 175, maxHp: 175 })
    const controlView = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(2 * tbMean).toBeLessThan(s.state.battlers[1]!.mon.hp)
    expect(planDoubleSwitch(s, controlView, genes)).not.toBeNull()
  })

  it('case C: a mon that just switched in and is winning does not switch out again', () => {
    const playerMachampCounter: PlayerMonSpec = {
      species: 'SPECIES_MACHAMP',
      level: 50,
      moves: ['MOVE_CLOSE_COMBAT'],
    }
    const foeMachamp = mon('SPECIES_MACHAMP', ['MOVE_POWER_UP_PUNCH'])
    const s = session(
      [playerCelebrateLead, playerGengarCounter, playerGengarCounter, playerMachampCounter],
      [foeMachamp],
    )
    patchMon(s.state, 0, 0, { hp: 80 })

    // Gengar's Shadow Ball onto Machamp: worst roll 88, mean 95.5625.
    const sub = stateWithReserve(s.state, 0, s.state.sides[0].party[1]!, 1)
    const probe = cloneSession({ ...s, state: sub }, 0)
    const shadowBalls = evaluateMoves(probe, null).filter((m) => m.moveId === 'MOVE_SHADOW_BALL')
    expect(shadowBalls.length).toBeGreaterThan(0)
    const sbLow = lowestRoll(shadowBalls[0]!.range!)
    const sbMean = meanRoll(shadowBalls[0]!.range!)
    expect(sbLow).toBe(88)
    expect(sbMean).toBe(95.5625)
    expect(2 * sbLow).toBe(176)

    const genes: TeamGenes = {
      ...DEFAULT_TEAM_GENES,
      switchInSafety: 50,
      purposeFlags: onlyPurpose('doubleSwitch'),
    }
    patchMon(s.state, 1, 0, { hp: 2 * sbLow, maxHp: 2 * sbLow })
    const view1 = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view1.threatened).toBe(true)
    expect(planDoubleSwitch(s, view1, genes)).not.toBeNull()

    const layer = createTeamLayer({
      roles: ['attacker', 'attacker', 'attacker', 'attacker'],
      genes,
    })
    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)
    expect(choice).not.toBeNull()
    expect(choice!.action.action).toBe('SWITCH')
    expect(trace[0]!.tags).toEqual(['team', 'doubleSwitch'])
    s.state.battlers[0]!.monToSwitchIntoId = choice!.switchTo ?? PARTY_SIZE
    stepTurn(s, choice!.action)
    const activeSlot = s.state.battlers[0]!.partyIndex
    expect(activeSlot).not.toBe(0)
    expect(s.state.battlers[1]!.mon.hp).toBe(176)

    beginTurn(s)
    const activeProbe = cloneSession(
      { ...s, state: stateWithReserve(s.state, 0, s.state.sides[0].party[activeSlot]!, activeSlot) },
      0,
    )
    const activeRolls = evaluateMoves(activeProbe, null).filter((m) => m.moveId === 'MOVE_SHADOW_BALL')
    expect(activeRolls.length).toBeGreaterThan(0)
    const activeLow = lowestRoll(activeRolls[0]!.range!)
    const activeMean = meanRoll(activeRolls[0]!.range!)
    // Gate false: 2 * 88 = 176 reaches their HP, a two-hit KO.
    expect(2 * activeLow).toBeGreaterThanOrEqual(s.state.battlers[1]!.mon.hp)

    const view2 = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(stayTest(s, view2).stay).toBe(false)
    expect(planDoubleSwitch(s, view2, genes)).toBeNull()

    const trace2: PolicyTraceEntry[] = []
    const choice2 = layer.policy(s, 2, trace2)
    expect(trace2.some((t) => t.tags.includes('doubleSwitch'))).toBe(false)
    expect(choice2?.switchTo).toBeUndefined()

    // Control: only the gate input changes. At 192 HP, 2 * 88 = 176 < 192 (no
    // two-hit KO) and 2 * 95.5625 = 191.125 < 192 (no heavy outspeed), so the
    // active only outspeeds and the gate opens; the bench counter still exists.
    patchMon(s.state, 1, 0, { hp: 192, maxHp: 192 })
    const controlView = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(2 * activeLow).toBeLessThan(s.state.battlers[1]!.mon.hp)
    expect(2 * activeMean).toBeLessThan(s.state.battlers[1]!.mon.hp)
    const control = planDoubleSwitch(s, controlView, genes)
    expect(control).not.toBeNull()
    expect(control!.firstSlot).not.toBe(activeSlot)
  })

  it('case D: re-decides from the new live state on the second turn', () => {
    const playerMachampCounter: PlayerMonSpec = {
      species: 'SPECIES_MACHAMP',
      level: 50,
      moves: ['MOVE_CLOSE_COMBAT'],
    }
    const foeMachamp = mon('SPECIES_MACHAMP', ['MOVE_POWER_UP_PUNCH'])
    const s = session(
      [playerCelebrateLead, playerGengarCounter, playerGengarCounter, playerMachampCounter],
      [foeMachamp],
    )
    patchMon(s.state, 0, 0, { hp: 80 })

    const sub = stateWithReserve(s.state, 0, s.state.sides[0].party[1]!, 1)
    const probe = cloneSession({ ...s, state: sub }, 0)
    const shadowBalls = evaluateMoves(probe, null).filter((m) => m.moveId === 'MOVE_SHADOW_BALL')
    expect(shadowBalls.length).toBeGreaterThan(0)
    const sbLow = lowestRoll(shadowBalls[0]!.range!)
    const sbMean = meanRoll(shadowBalls[0]!.range!)
    expect(sbLow).toBe(88)
    expect(sbMean).toBe(95.5625)

    const genes: TeamGenes = {
      ...DEFAULT_TEAM_GENES,
      switchInSafety: 50,
      purposeFlags: onlyPurpose('doubleSwitch'),
    }
    patchMon(s.state, 1, 0, { hp: 2 * sbLow, maxHp: 2 * sbLow })
    const view1 = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view1.threatened).toBe(true)

    const layer = createTeamLayer({
      roles: ['attacker', 'attacker', 'attacker', 'attacker'],
      genes,
    })
    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)
    expect(choice).not.toBeNull()
    expect(choice!.action.action).toBe('SWITCH')
    s.state.battlers[0]!.monToSwitchIntoId = choice!.switchTo ?? PARTY_SIZE
    stepTurn(s, choice!.action)
    const activeSlot = s.state.battlers[0]!.partyIndex
    expect(activeSlot).not.toBe(0)

    beginTurn(s)
    // A different foe move before turn 2: Rock Smash (Fighting) is immune on Gengar.
    const pp = s.state.sides[1].party[0]!.pp.map(() => 10)
    patchMon(s.state, 1, 0, { moves: ['MOVE_ROCK_SMASH'], pp, hp: 192, maxHp: 192 })
    const view2 = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view2.predictedMoveId).toBe('MOVE_ROCK_SMASH')
    expect(view2.threatened).toBe(false)

    // Gate inputs for the new active mon: 2 * 88 = 176 < 192 (no two-hit KO)
    // and 2 * 95.5625 = 191.125 < 192 (no heavy outspeed); it only outspeeds.
    const activeProbe = cloneSession(
      { ...s, state: stateWithReserve(s.state, 0, s.state.sides[0].party[activeSlot]!, activeSlot) },
      0,
    )
    const activeRolls = evaluateMoves(activeProbe, null).filter((m) => m.moveId === 'MOVE_SHADOW_BALL')
    expect(activeRolls.length).toBeGreaterThan(0)
    expect(2 * lowestRoll(activeRolls[0]!.range!)).toBeLessThan(s.state.battlers[1]!.mon.hp)
    expect(2 * meanRoll(activeRolls[0]!.range!)).toBeLessThan(s.state.battlers[1]!.mon.hp)
    expect(stayTest(s, view2).stay).toBe(false)

    const plan2 = planDoubleSwitch(s, view2, genes)
    expect(plan2).not.toBeNull()
    expect(plan2!.secondMoveId).toBe('MOVE_ROCK_SMASH')
    expect(plan2!.secondMoveId).not.toBe('MOVE_POWER_UP_PUNCH')
    expect(plan2!.firstSlot).not.toBe(activeSlot)

    const trace2: PolicyTraceEntry[] = []
    const choice2 = layer.policy(s, 2, trace2)
    expect(trace2.some((t) => t.tags.includes('doubleSwitch'))).toBe(true)
    expect(choice2).not.toBeNull()
    expect(choice2!.switchTo).toBe(plan2!.firstSlot)
  })

  it('case E: the gate-false path leaves the live session and RNG unchanged', () => {
    const foeMachamp = mon('SPECIES_MACHAMP', ['MOVE_POWER_UP_PUNCH'])
    const s1 = session(
      [playerCelebrateLead, playerGengarCounter, playerGengarCounter],
      [foeMachamp],
      {},
      42,
    )
    const s2 = session(
      [playerCelebrateLead, playerGengarCounter, playerGengarCounter],
      [foeMachamp],
      {},
      42,
    )
    patchMon(s1.state, 1, 0, { hp: 50 })
    patchMon(s2.state, 1, 0, { hp: 50 })

    // Full-HP Celebrate Snorlax cannot KO and is not threatened: gate false.
    const view = readPredictions(s1, DEFAULT_SAFETY_PCT)
    expect(view.threatened).toBe(false)

    const genes: TeamGenes = {
      ...DEFAULT_TEAM_GENES,
      purposeFlags: onlyPurpose('doubleSwitch'),
    }
    const { rng: _r1, ...stateBefore } = s1.state
    const snapshotBefore = structuredClone(stateBefore)

    expect(planDoubleSwitch(s1, view, genes)).not.toBeNull()

    const { rng: _r2, ...stateAfter } = s1.state
    expect(stateAfter).toEqual(snapshotBefore)
    expect(s1.state.rng.random16()).toBe(s2.state.rng.random16())

    // Control: only the gate input changes (our Snorlax becomes threatened).
    patchMon(s1.state, 0, 0, { hp: 80 })
    const controlView = readPredictions(s1, DEFAULT_SAFETY_PCT)
    expect(controlView.threatened).toBe(true)
    expect(planDoubleSwitch(s1, controlView, genes)).not.toBeNull()
  })
})
