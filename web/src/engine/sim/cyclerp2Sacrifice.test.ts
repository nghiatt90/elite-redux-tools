/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { PARTY_SIZE } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import type { PlayerChoice } from './driver/expectimax'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import type { PolicyTraceEntry } from './driver/policyBattle'
import { highestRoll, rangeOnOurReserve } from './driver/rolePolicy'
import { beginTurn, cloneSession, createSession, stepTurn } from './driver/session'
import type { BattleSession } from './driver/session'
import {
  createTeamLayer,
  DEFAULT_TEAM_GENES,
  isGoodCounter,
  scoreBench,
  type TeamGenes,
} from './driver/teamLayer'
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
  seed = 1,
  playerReplacement?: (state: BattleState, battlerId: number) => number,
): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons),
    rng: createRandomSource(seed),
    ...(playerReplacement ? { playerReplacement } : {}),
  })
}

function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

const choiceMoveId = (choice: PlayerChoice): string | null =>
  choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? null

function runChoice(s: BattleSession, choice: PlayerChoice): void {
  s.state.battlers[0]!.monToSwitchIntoId = choice.switchTo ?? PARTY_SIZE
  stepTurn(s, choice.action)
}

const OUR_SNORLAX: PlayerMonSpec = { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_BODY_SLAM'] }
const OUR_AGGRON: PlayerMonSpec = { species: 'SPECIES_AGGRON', level: 50, moves: ['MOVE_IRON_HEAD'] }
const OUR_MACHAMP: PlayerMonSpec = { species: 'SPECIES_MACHAMP', level: 50, moves: ['MOVE_BODY_SLAM'] }
const OUR_DONPHAN: PlayerMonSpec = { species: 'SPECIES_DONPHAN', level: 50, moves: ['MOVE_TACKLE'] }
const OUR_JOLTEON: PlayerMonSpec = { species: 'SPECIES_JOLTEON', level: 50, moves: ['MOVE_TACKLE'] }
const MACHAMP_BODY_SLAM = ['MOVE_BODY_SLAM']

/** Snorlax active (80 HP, above the 25% spent line so the sacrifice switch
 * rule still applies) + Aggron (slot 1, the good but unsafe counter) + two
 * extra bench mons, their Machamp at 150 HP. switchInSafety 3 makes the
 * 5-damage Body Slam entry (5 * 100 > 3 * 145) unsafe for Aggron. Mirrors the
 * Drake position shape: active, fodder and an unsafe good counter. */
function fodderFixture(
  bench: PlayerMonSpec[],
  priority: number[],
  extraGenes: Partial<TeamGenes> = {},
  foeMons: TrainerMonData[] = [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)],
): { layer: ReturnType<typeof createTeamLayer>; s: BattleSession } {
  const playerMons = [OUR_SNORLAX, OUR_AGGRON, ...bench]
  const layer = createTeamLayer({
    roles: playerMons.map(() => 'attacker'),
    genes: { sacrificePriority: priority, switchInSafety: 3, ...extraGenes },
  })
  const s = session(playerMons, foeMons, 1, layer.replacement)
  patchMon(s.state, 1, 0, { hp: 150, maxHp: 150 })
  patchMon(s.state, 0, 0, { hp: 80 })
  return { layer, s }
}

/** Snorlax active (20 HP) + our Machamp (slot 1, the normal-scoring pick) +
 * Aggron (slot 2, the designated counter at 8 HP). Their Machamp at 150 HP.
 * Priority [0, 2, 3] ranks the active lowest (so sacrifice stays) and Aggron
 * highest (so it is the preserve member, not fired on). */
function counterFixture(
  priority: number[] = [0, 2, 3],
  extraGenes: Partial<TeamGenes> = {},
  foeMons: TrainerMonData[] = [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)],
): { layer: ReturnType<typeof createTeamLayer>; s: BattleSession } {
  const layer = createTeamLayer({
    roles: ['attacker', 'attacker', 'attacker'],
    genes: { sacrificePriority: priority, switchInSafety: 3, ...extraGenes },
  })
  const s = session([OUR_SNORLAX, OUR_MACHAMP, OUR_AGGRON], foeMons, 1, layer.replacement)
  patchMon(s.state, 1, 0, { hp: 150, maxHp: 150 })
  patchMon(s.state, 0, 0, { hp: 20 })
  // 20 HP: the 18-max Body Slam still leaves Aggron alive (18/20 = 90% > the 3% safety line).
  patchMon(s.state, 0, 2, { hp: 20 })
  return { layer, s }
}

function fireSacrifice(layer: ReturnType<typeof createTeamLayer>, s: BattleSession): PlayerChoice {
  beginTurn(s)
  const trace: PolicyTraceEntry[] = []
  const choice = layer.policy(s, 1, trace)
  expect(trace[0]!.tags).toEqual(['team', 'sacrifice'])
  expect(choice).not.toBeNull()
  return choice!
}

describe('cycle rp2 - sacrifice priority and the remembered counter', () => {
  it('1a: active ranked above the fodder switches the fodder in', () => {
    // Active slot 0 (rank 2) above the only fodder, Donphan slot 2 (rank 0).
    const { layer, s } = fodderFixture([OUR_DONPHAN], [2, 5, 0])
    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)
    expect(trace[0]!.tags).toEqual(['team', 'sacrifice'])
    expect(choice!.action.action).toBe('SWITCH')
    expect(choice!.switchTo).toBe(2)
  })

  it('1b: active ranked lowest stays and attacks', () => {
    // Active slot 0 (rank 0) below Donphan slot 2 (rank 2).
    const { layer, s } = fodderFixture([OUR_DONPHAN], [0, 5, 2])
    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)
    expect(trace[0]!.tags).toEqual(['team', 'sacrifice'])
    expect(choice!.action.action).toBe('USE_MOVE')
    expect(choiceMoveId(choice!)).toBe('MOVE_BODY_SLAM')
  })

  it('2: two priority vectors differing only in order pick different bench fodders', () => {
    // Fodder pool is slots 2 and 3 (Aggron slot 1 is the designated counter).
    const first = fodderFixture([OUR_DONPHAN, OUR_JOLTEON], [2, 5, 0, 1])
    beginTurn(first.s)
    const traceA: PolicyTraceEntry[] = []
    const choiceA = first.layer.policy(first.s, 1, traceA)
    expect(traceA[0]!.tags).toEqual(['team', 'sacrifice'])
    expect(choiceA!.switchTo).toBe(2)

    const second = fodderFixture([OUR_DONPHAN, OUR_JOLTEON], [2, 5, 1, 0])
    beginTurn(second.s)
    const traceB: PolicyTraceEntry[] = []
    const choiceB = second.layer.policy(second.s, 1, traceB)
    expect(traceB[0]!.tags).toEqual(['team', 'sacrifice'])
    expect(choiceB!.switchTo).toBe(3)
  })

  it('3: after the sacrifice faint the remembered counter enters, where normal scoring would pick another mon', () => {
    const { layer, s } = counterFixture()

    // Trigger derivation: Aggron (slot 2) is a good counter (2 * 78 >= 150)
    // that cannot enter safely (18 / 20 = 90% > 3%) but survives the hit, so sacrifice fires. Our
    // Machamp (slot 1) is NOT a good counter, so it is not the designated one.
    const incoming = rangeOnOurReserve(s, 'MOVE_BODY_SLAM', 2)!
    expect(highestRoll(incoming)).toBe(18) // Normal skips the type chart (battle_util.c:7989)
    expect(highestRoll(incoming) * 100).toBeGreaterThan(3 * 20)
    const aggron = scoreBench(s, 2, ['MOVE_BODY_SLAM'], 3)!
    expect(aggron.lowestRoll).toBe(78)
    expect(2 * aggron.lowestRoll).toBeGreaterThanOrEqual(150)
    expect(isGoodCounter(s, 2, aggron, 150, null)).toBe(true)
    const machamp = scoreBench(s, 1, ['MOVE_BODY_SLAM'], 3)!
    expect(2 * machamp.lowestRoll).toBeLessThan(150)

    const choice = fireSacrifice(layer, s)
    expect(choice.action.action).toBe('USE_MOVE')
    // Normal scoring would send our Machamp (slot 1): its score is positive
    // while the 20 HP Aggron's incoming fraction sinks its score below zero.
    expect(machamp.meanRoll / 150 - highestRoll(rangeOnOurReserve(s, 'MOVE_BODY_SLAM', 1)!) / 165).toBeGreaterThan(
      aggron.meanRoll / 150 - 18 / 20,
    )

    runChoice(s, choice)
    expect(s.state.battlers[0]!.partyIndex).toBe(2)
    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_AGGRON')
  })

  it('3 control: the same faint with no sacrifice record uses normal scoring', () => {
    const { layer, s } = counterFixture([0, 2, 3], {
      purposeFlags: { ...DEFAULT_TEAM_GENES.purposeFlags, sacrifice: false },
    })
    beginTurn(s)
    layer.policy(s, 1, [])
    patchMon(s.state, 0, 0, { hp: 0 })
    expect(layer.replacement(s.state, 0)).toBe(1)
  })

  it('4a: a non-faint switch of ours clears the record, so a later faint scores normally', () => {
    const { layer, s } = counterFixture()
    fireSacrifice(layer, s)
    // The replacement callback also serves non-faint switches (Eject Button,
    // Emergency Exit): the active mon is still alive here.
    layer.replacement(s.state, 0)
    patchMon(s.state, 0, 0, { hp: 0 })
    expect(layer.replacement(s.state, 0)).toBe(1)
  })

  it('4b: their active mon changing clears the record, so a later faint scores normally', () => {
    const { layer, s } = counterFixture()
    fireSacrifice(layer, s)
    // Their active party index moves off the recorded slot; the next policy
    // call sees the change and clears the record before any purpose runs.
    s.state.battlers[1]!.partyIndex = 1
    patchMon(s.state, 0, 0, { hp: 0 })
    layer.policy(s, 2, [])
    s.state.battlers[1]!.partyIndex = 0
    expect(layer.replacement(s.state, 0)).toBe(1)
  })

  it('5: a replacement call with a cloned state does not consume the record', () => {
    const { layer, s } = counterFixture()
    fireSacrifice(layer, s)
    const clone = cloneSession(s, 0)
    patchMon(clone.state, 0, 0, { hp: 0 })
    // The clone shares the callback but its state is not the live one.
    layer.replacement(clone.state, 0)
    patchMon(s.state, 0, 0, { hp: 0 })
    expect(layer.replacement(s.state, 0)).toBe(2)
  })

  it('6: the preserve member is the highest-ranked slot and the preserve purpose fires for it', () => {
    // Snorlax active at 80 HP is threatened by their 150 HP Machamp. Ranking
    // slot 0 highest makes the active the preserve member, so preserve fires
    // and switches it out.
    const preserveActive = createTeamLayer({
      roles: ['attacker', 'attacker'],
      genes: { sacrificePriority: [5, 0] },
    })
    const s1 = session([OUR_SNORLAX, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    patchMon(s1.state, 0, 0, { hp: 80 })
    patchMon(s1.state, 1, 0, { hp: 150 })
    beginTurn(s1)
    const trace1: PolicyTraceEntry[] = []
    preserveActive.policy(s1, 1, trace1)
    expect(trace1[0]!.tags).toEqual(['team', 'preserve'])

    // With the bench slot ranked highest the active is not the preserve member,
    // so the preserve purpose does not fire for it.
    const preserveBench = createTeamLayer({
      roles: ['attacker', 'attacker'],
      genes: { sacrificePriority: [0, 5] },
    })
    const s2 = session([OUR_SNORLAX, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    patchMon(s2.state, 0, 0, { hp: 80 })
    patchMon(s2.state, 1, 0, { hp: 150 })
    beginTurn(s2)
    const trace2: PolicyTraceEntry[] = []
    preserveBench.policy(s2, 1, trace2)
    expect(trace2[0]?.tags[1]).not.toBe('preserve')
  })
})
