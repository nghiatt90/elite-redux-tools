/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga10 - the preserve purpose must not switch the preserve member out to
// a teammate that the switch-in rule rejects. Preserve now walks the living
// bench and keeps only the candidates `acceptableSwitchIn` accepts; with none,
// it returns null and the later purposes and the role rule act. Fixtures and
// numbers follow cycle947TeamLayer.test.ts.
import { describe, expect, it } from 'vitest'

import { aiDamageRolls } from './ai/aiCalcDamage'
import { PARTY_SIZE } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import type { PolicyTraceEntry } from './driver/policyBattle'
import { highestRoll, pickBenchSlot, rangeOnOurReserve } from './driver/rolePolicy'
import { aiDamageDepsFor, beginTurn, createSession, stepTurn } from './driver/session'
import type { BattleSession } from './driver/session'
import { createTeamLayer } from './driver/teamLayer'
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
  playerReplacement?: (state: BattleState, battlerId: number) => number,
): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons, overrides),
    rng: createRandomSource(seed),
    playerReplacement,
  })
}

function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

const OUR_SNORLAX: PlayerMonSpec = {
  species: 'SPECIES_SNORLAX',
  level: 50,
  moves: ['MOVE_BODY_SLAM', 'MOVE_CELEBRATE'],
}
const OUR_AGGRON: PlayerMonSpec = { species: 'SPECIES_AGGRON', level: 50, moves: ['MOVE_IRON_HEAD'] }
const OUR_MACHAMP: PlayerMonSpec = { species: 'SPECIES_MACHAMP', level: 50, moves: ['MOVE_BODY_SLAM'] }
const MACHAMP_BODY_SLAM = ['MOVE_BODY_SLAM']

const PRESERVE_ONLY = {
  preserve: true,
  sacrifice: false,
  counter: false,
  doubleSwitch: false,
  entryAbility: false,
  support: false,
  ppLoop: false,
}

describe('cycle ga10 - the preserve rule refuses an unsafe teammate', () => {
  it('does not switch when no bench mon enters safely', () => {
    // The active Snorlax is the preserve member; their Machamp's Body Slam
    // costs the only bench mon (our Machamp) 58/165 = 35.2%, over the 20% line.
    const s = session([OUR_SNORLAX, OUR_MACHAMP], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    patchMon(s.state, 0, 0, { hp: 80 })

    const snorlaxRoll = highestRoll(
      aiDamageRolls(s.state, 'MOVE_BODY_SLAM', 1, 0, aiDamageDepsFor(data, s.state, false))!,
    )
    const machampRoll = highestRoll(rangeOnOurReserve(s, 'MOVE_BODY_SLAM', 1)!)
    expect(snorlaxRoll).toBe(46)
    expect(snorlaxRoll * 100).toBeGreaterThan(50 * 80)
    expect(machampRoll).toBe(58)
    expect(s.state.sides[0].party[1]!.maxHp).toBe(165)
    expect(machampRoll * 100).toBeGreaterThan(20 * s.state.sides[0].party[1]!.maxHp)

    const layer = createTeamLayer({
      roles: ['attacker', 'attacker'],
      genes: { sacrificePriority: [5, 0, 0, 0, 0, 0], switchInSafety: 20, purposeFlags: PRESERVE_ONLY },
    })
    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)
    expect(trace[0]!.tags).toEqual(['attacker', 'damage'])
    expect(choice!.action.action).toBe('USE_MOVE')
  })

  it('switches to the acceptable teammate even when pickBenchSlot prefers another', () => {
    // Bench: Aggron at 40 HP (Body Slam 18/40 = 45%, unsafe; Normal skips the chart, battle_util.c:7989) and a full Machamp
    // (58/165 = 35.2%, safe under 40). pickBenchSlot still prefers the Aggron.
    const s = session(
      [OUR_SNORLAX, OUR_AGGRON, OUR_MACHAMP],
      [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)],
    )
    patchMon(s.state, 0, 0, { hp: 80 })
    patchMon(s.state, 0, 1, { hp: 40 })

    const snorlaxRoll = highestRoll(
      aiDamageRolls(s.state, 'MOVE_BODY_SLAM', 1, 0, aiDamageDepsFor(data, s.state, false))!,
    )
    const aggronRoll = highestRoll(rangeOnOurReserve(s, 'MOVE_BODY_SLAM', 1)!)
    const machampRoll = highestRoll(rangeOnOurReserve(s, 'MOVE_BODY_SLAM', 2)!)
    expect(snorlaxRoll).toBe(46)
    expect(snorlaxRoll * 100).toBeGreaterThan(50 * 80)
    expect(aggronRoll).toBe(18)
    expect(machampRoll).toBe(58)
    expect(s.state.sides[0].party[1]!.hp).toBe(40)
    expect(s.state.sides[0].party[2]!.maxHp).toBe(165)
    expect(aggronRoll * 100).toBeGreaterThan(40 * 40)
    expect(machampRoll * 100).toBeLessThanOrEqual(40 * 165)
    expect(pickBenchSlot(s, 'MOVE_BODY_SLAM')).toBe(1)

    const layer = createTeamLayer({
      roles: ['attacker', 'attacker', 'attacker'],
      genes: { sacrificePriority: [5, 0, 0, 0, 0, 0], switchInSafety: 40, purposeFlags: PRESERVE_ONLY },
    })
    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)
    expect(trace[0]!.tags).toEqual(['team', 'preserve'])
    expect(choice!.action.action).toBe('SWITCH')
    expect(choice!.switchTo).toBe(2)
  })

  it('after a faint, does not switch the preserve member straight back out', () => {
    // Slot 0 Snorlax at 1 HP faints to their faster Body Slam; the preserve
    // member (slot 1 Machamp at 60 HP) outscores the 2 HP Aggron and comes in.
    // On the next turn their Body Slam threatens the Machamp, but nothing on
    // the bench can enter safely, so preserve must not switch to slot 2.
    const layer = createTeamLayer({
      roles: ['attacker', 'attacker', 'attacker'],
      genes: { sacrificePriority: [0, 5, 0, 0, 0, 0], switchInSafety: 20, purposeFlags: PRESERVE_ONLY },
    })
    const s = session(
      [OUR_SNORLAX, OUR_MACHAMP, OUR_AGGRON],
      [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)],
      {},
      1,
      layer.replacement,
    )
    patchMon(s.state, 0, 0, { hp: 1 })
    patchMon(s.state, 0, 1, { hp: 60 })
    patchMon(s.state, 0, 2, { hp: 2 })

    const snorlaxRoll = highestRoll(
      aiDamageRolls(s.state, 'MOVE_BODY_SLAM', 1, 0, aiDamageDepsFor(data, s.state, false))!,
    )
    const machampRoll = highestRoll(rangeOnOurReserve(s, 'MOVE_BODY_SLAM', 1)!)
    const aggronRoll = highestRoll(rangeOnOurReserve(s, 'MOVE_BODY_SLAM', 2)!)
    expect(snorlaxRoll).toBe(46)
    expect(snorlaxRoll).toBeGreaterThan(1)
    expect(machampRoll).toBe(58)
    expect(aggronRoll).toBe(18)
    // Replacement score: offense fraction - incoming fraction. Body Slam's mean
    // onto their Machamp is 53.1875/165 and Iron Head's is 84.6875/165.
    expect(53.1875 / 165 - machampRoll / 60).toBeGreaterThan(84.6875 / 165 - aggronRoll / 2)

    beginTurn(s)
    const trace1: PolicyTraceEntry[] = []
    const choice1 = layer.policy(s, 1, trace1)
    expect(choice1).not.toBeNull()
    s.state.battlers[0]!.monToSwitchIntoId = choice1!.switchTo ?? PARTY_SIZE
    stepTurn(s, choice1!.action)
    // The replacement really sent in slot 1, not the 2 HP Aggron.
    expect(s.state.battlers[0]!.partyIndex).toBe(1)
    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_MACHAMP')

    // Turn 2: the preserve member is threatened, no bench mon is acceptable
    // (Aggron 18/2 = 900%), so the role rule acts and there is no switch.
    const trace2: PolicyTraceEntry[] = []
    const choice2 = layer.policy(s, 2, trace2)
    expect(trace2[0]!.tags).toEqual(['attacker', 'damage'])
    expect(choice2!.action.action).toBe('USE_MOVE')
    expect(s.state.battlers[0]!.partyIndex).toBe(1)
  })
})
