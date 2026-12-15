/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { aiDamageRolls } from './ai/aiCalcDamage'
import { PARTY_SIZE } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import type { PlayerChoice } from './driver/expectimax'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import type { PolicyTraceEntry } from './driver/policyBattle'
import { highestRoll, lowestRoll, rangeOnOurReserve } from './driver/rolePolicy'
import { aiDamageDepsFor, beginTurn, createSession, stepTurn } from './driver/session'
import type { BattleSession } from './driver/session'
import { createTeamLayer, isGoodCounter, scoreBench } from './driver/teamLayer'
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

const OUR_SNORLAX: PlayerMonSpec = {
  species: 'SPECIES_SNORLAX',
  level: 50,
  moves: ['MOVE_BODY_SLAM'],
}
const OUR_AGGRON: PlayerMonSpec = {
  species: 'SPECIES_AGGRON',
  level: 50,
  moves: ['MOVE_IRON_HEAD'],
}
const MACHAMP_BODY_SLAM = ['MOVE_BODY_SLAM']
const AGGRON_MAX_HP = 145

describe('cycle s20ib - team layer fodder: a state, not a role', () => {
  it('case 1: good counter unsafe, weak active stays and attacks, faints, and counter enters', () => {
    // Snorlax (Body Slam) vs Machamp (Body Slam), bench Aggron (Iron Head).
    // Aggron takes 18/145 max (1800 > 435, so switchInSafety: 3 makes it unsafe; Normal skips the chart: battle_util.c:7989).
    // Iron Head's lowest roll is 78, so foe HP 150 makes it a good counter (156 >= 150).
    const layer = createTeamLayer({
      roles: ['attacker', 'setupSweeper'],
      genes: { switchInSafety: 3 },
    })
    const s = session([OUR_SNORLAX, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)], 1, layer.replacement)
    patchMon(s.state, 1, 0, { hp: 150, maxHp: 150 })
    patchMon(s.state, 0, 0, { hp: 20 })

    // Verify numbers with sim calls:
    // Aggron incoming max roll = 18; 18 * 100 = 1800 > 3 * 145 = 435 -> unsafe
    const incoming = rangeOnOurReserve(s, 'MOVE_BODY_SLAM', 1)!
    expect(highestRoll(incoming)).toBe(18)
    expect(highestRoll(incoming) * 100).toBeGreaterThan(3 * AGGRON_MAX_HP)

    // Aggron offense lowest roll = 78; 2 * 78 = 156 >= 150 -> good counter
    const scored = scoreBench(s, 1, ['MOVE_BODY_SLAM'], 3)!
    expect(scored.lowestRoll).toBe(78)
    expect(2 * scored.lowestRoll).toBeGreaterThanOrEqual(150)
    expect(isGoodCounter(s, 1, scored, 150, null)).toBe(true)

    // Active Snorlax Body Slam lowest 63, highest 75; 75 < 150 -> cannot KO them
    const deps = aiDamageDepsFor(data, s.state, s.inverseBattle)
    const snorlaxOffense = aiDamageRolls(s.state, 'MOVE_BODY_SLAM', 0, 1, deps)!
    expect(highestRoll(snorlaxOffense)).toBe(75)
    expect(highestRoll(snorlaxOffense)).toBeLessThan(150)

    // Machamp Body Slam highest roll 46 >= 20 HP Snorlax -> Snorlax is doomed
    const machampOffense = aiDamageRolls(s.state, 'MOVE_BODY_SLAM', 1, 0, deps)!
    expect(highestRoll(machampOffense)).toBe(46)
    expect(highestRoll(machampOffense)).toBeGreaterThanOrEqual(20)

    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)
    expect(trace[0]!.tags).toEqual(['team', 'sacrifice'])
    expect(choice!.action.action).toBe('USE_MOVE')
    expect(choiceMoveId(choice!)).toBe('MOVE_BODY_SLAM')

    // Step the turn: Snorlax faints from Machamp's Body Slam, Aggron enters at full HP
    runChoice(s, choice!)
    expect(s.state.battlers[0]!.partyIndex).toBe(1)
    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_AGGRON')
    expect(s.state.battlers[0]!.mon.hp).toBe(AGGRON_MAX_HP)
  })

  it('case 5: counter that can enter safely switches to counter, no sacrifice tag', () => {
    // Default switchInSafety: 20. Aggron takes 18/145 = 12.4% <= 20%, so it enters safely (Normal skips the chart, battle_util.c:7989).
    const layer = createTeamLayer({ roles: ['attacker', 'setupSweeper'] })
    const s = session([OUR_SNORLAX, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    patchMon(s.state, 1, 0, { hp: 150, maxHp: 150 })
    patchMon(s.state, 0, 0, { hp: 20 })

    beginTurn(s)
    // Aggron's incoming highest roll is 18; 18 * 100 = 1800 <= 20 * 145 = 2900,
    // so the predicted move costs at most 20% of its current HP.
    const incoming = rangeOnOurReserve(s, 'MOVE_BODY_SLAM', 1)!
    expect(highestRoll(incoming)).toBe(18)
    expect(highestRoll(incoming) * 100).toBeLessThanOrEqual(20 * AGGRON_MAX_HP)
    // Iron Head's lowest roll is 78; 2 * 78 = 156 >= foe HP 150, a good counter.
    const scored = scoreBench(s, 1, ['MOVE_BODY_SLAM'], 20)!
    expect(scored.lowestRoll).toBe(78)
    expect(2 * scored.lowestRoll).toBeGreaterThanOrEqual(150)

    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)
    expect(trace[0]!.tags).toEqual(['team', 'counter'])
    expect(choice!.action.action).toBe('SWITCH')
    expect(choice!.switchTo).toBe(1)
  })

  it('case 6: no good counter on the bench, tag is not sacrifice', () => {
    // Foe Machamp HP 165. Aggron worst roll 78 doubled is 156 < 165 (not a good counter).
    const layer = createTeamLayer({
      roles: ['attacker', 'setupSweeper'],
      genes: { switchInSafety: 3 },
    })
    const s = session([OUR_SNORLAX, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    patchMon(s.state, 0, 0, { hp: 20 })

    beginTurn(s)
    // Aggron's incoming highest roll is 18; 18 * 100 = 1800 > 3 * 145 = 435,
    // so it cannot enter safely at switchInSafety: 3.
    const incoming = rangeOnOurReserve(s, 'MOVE_BODY_SLAM', 1)!
    expect(highestRoll(incoming)).toBe(18)
    expect(highestRoll(incoming) * 100).toBeGreaterThan(3 * AGGRON_MAX_HP)
    // Iron Head's lowest roll is 78; 2 * 78 = 156 < foe HP 165, so Aggron is
    // an unsafe switch-in that is not even a good counter: sacrifice cannot fire.
    const scored = scoreBench(s, 1, ['MOVE_BODY_SLAM'], 3)!
    expect(scored.lowestRoll).toBe(78)
    expect(2 * scored.lowestRoll).toBeLessThan(165)

    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)
    expect(trace[0]!.tags).not.toEqual(['team', 'sacrifice'])
    expect(choice!.action.action).toBe('USE_MOVE')
  })

  it('case 7: stay test true (foe low HP so active KOs and survives), no fodder switch, no sacrifice tag', () => {
    // Foe Machamp at 20 HP. Snorlax Body Slam lowest roll 63 >= 20 (guaranteed KO).
    // Snorlax at full HP survives (!koThreat). Stay test is true.
    const layer = createTeamLayer({
      roles: ['attacker', 'setupSweeper'],
      genes: { switchInSafety: 3 },
    })
    const s = session([OUR_SNORLAX, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    patchMon(s.state, 1, 0, { hp: 20, maxHp: 165 })

    beginTurn(s)
    // Snorlax Body Slam's lowest roll is 63, and 63 >= foe HP 20, so the active
    // mon has a guaranteed KO (stay test true).
    const deps = aiDamageDepsFor(data, s.state, s.inverseBattle)
    const bodySlam = aiDamageRolls(s.state, 'MOVE_BODY_SLAM', 0, 1, deps)!
    expect(lowestRoll(bodySlam)).toBe(63)
    expect(lowestRoll(bodySlam)).toBeGreaterThanOrEqual(20)

    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)
    expect(trace[0]!.tags).not.toEqual(['team', 'sacrifice'])
    expect(choice!.action.action).toBe('USE_MOVE')
  })

  it('case 8: the preserve member (highest sacrifice priority) is not the fodder pick', () => {
    // Slot 3 (Jolteon) ranks highest (the preserve member). Slot 1 is the good
    // unsafe counter, so the fodder pool is slots 2 and 3; slot 2 ranks lowest
    // and is the one switched in.
    const layer = createTeamLayer({
      roles: ['attacker', 'setupSweeper', 'attacker', 'attacker'],
      genes: {
        sacrificePriority: [4, 2, 1, 9],
        switchInSafety: 3,
      },
    })
    const s = session(
      [
        OUR_SNORLAX,
        OUR_AGGRON,
        { species: 'SPECIES_DONPHAN', level: 50, moves: ['MOVE_TACKLE'] },
        { species: 'SPECIES_JOLTEON', level: 50, moves: ['MOVE_TACKLE'] },
      ],
      [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)],
    )
    patchMon(s.state, 1, 0, { hp: 150, maxHp: 150 })
    patchMon(s.state, 0, 0, { hp: 160 })
    patchMon(s.state, 0, 2, { hp: 5 })
    patchMon(s.state, 0, 3, { hp: 5 })

    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)
    expect(trace[0]!.tags).toEqual(['team', 'sacrifice'])
    expect(choice!.action.action).toBe('SWITCH')
    expect(choice!.switchTo).toBe(2)
  })

  it('case 9: live session and RNG are unchanged after a policy call evaluating bench probes', () => {
    const s = session(
      [
        OUR_SNORLAX,
        OUR_AGGRON,
        { species: 'SPECIES_DONPHAN', level: 50, moves: ['MOVE_TACKLE'] },
      ],
      [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)],
    )
    patchMon(s.state, 1, 0, { hp: 150, maxHp: 150 })
    patchMon(s.state, 0, 0, { hp: 20 })

    const realRng = s.state.rng
    let draws = 0
    s.state.rng = {
      random16: () => {
        draws++
        return realRng.random16()
      },
    }

    const layer = createTeamLayer({
      roles: ['attacker', 'setupSweeper', 'attacker'],
      genes: { switchInSafety: 3 },
    })

    // Read the state once first: GetIllusionMonPtr lazily arms illusion.set on
    // the FIRST read (battle_util.c:8281-8292, bridge.ts:547) and the policy's
    // own readPredictions does the same, so warm that one-time flag before the
    // snapshot.
    layer.policy(s, 1, [])
    draws = 0
    const stateBefore = JSON.stringify(s.state, (key, value) => (key === 'rng' ? undefined : value))

    layer.policy(s, 1, [])
    expect(draws).toBe(0)

    const stateAfter = JSON.stringify(s.state, (key, value) => (key === 'rng' ? undefined : value))
    expect(stateAfter).toBe(stateBefore)
  })
})
