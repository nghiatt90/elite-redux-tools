/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { SIDE_STATUS_STEALTH_ROCK, STATUS1_BURN } from './constants'
import { aiDamageRolls } from './ai/aiCalcDamage'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import type { PlayerChoice } from './driver/expectimax'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import type { PolicyTraceEntry } from './driver/policyBattle'
import {
  canonicalRoleParams,
  createGaRng,
  decodeGenome,
  genomeKey,
  mutateGenome,
  randomGenome,
  type GaSlotSpace,
  type Genome,
} from './driver/roleGa'
import {
  chooseRoleAction,
  DEFAULT_SAFETY_PCT,
  lowestRoll,
  readPredictions,
  type RoleMemory,
  type RoleParams,
} from './driver/rolePolicy'
import type { BattleSession } from './driver/session'
import { aiDamageDepsFor, createSession } from './driver/session'
import { DEFAULT_TEAM_GENES, TEAM_PURPOSES } from './driver/teamLayer'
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

const memory = (): RoleMemory => ({ turn: 0, lastMove: null })

const moveId = (choice: PlayerChoice): string | null =>
  choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? null

const playerOne = (moves: string[]): PlayerMonSpec[] => [{ species: 'SPECIES_SNORLAX', level: 50, moves }]

function bodySlamLowRoll(s: BattleSession): number {
  const deps = aiDamageDepsFor(s.data, s.state, s.inverseBattle)
  const rolls = aiDamageRolls(s.state, 'MOVE_BODY_SLAM', 0, 1, deps)
  if (!rolls || rolls.isImmune) throw new Error('expected non-immune Body Slam damage rolls')
  return lowestRoll(rolls)
}

function makeStatusSession(): BattleSession {
  return session(playerOne(['MOVE_TOXIC', 'MOVE_BODY_SLAM']), [mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])])
}

function makeHazardSession(foeCount: number): BattleSession {
  const foes = Array.from({ length: foeCount }, () => mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE']))
  return session(playerOne(['MOVE_STEALTH_ROCK', 'MOVE_BODY_SLAM']), foes)
}

function makeRecoverySession(hpPct: number): BattleSession {
  const s = session(playerOne(['MOVE_RECOVER', 'MOVE_BODY_SLAM']), [mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])])
  const maxHp = s.state.battlers[0]!.mon.maxHp
  patchMon(s.state, 0, 0, { hp: Math.floor((maxHp * hpPct) / 100) })
  return s
}

function scriptedRng(draws: number[]): () => number {
  let idx = 0
  return () => {
    const val = draws[idx]
    if (val === undefined) throw new Error(`scriptedRng exhausted at draw ${idx}`)
    idx++
    return val
  }
}

function makeTestSpace(): GaSlotSpace[] {
  return [
    { eligibleRoles: ['attacker', 'pivot'], hazardMax: 0 },
    { eligibleRoles: ['attacker', 'staller'], hazardMax: 0 },
    { eligibleRoles: ['attacker'], hazardMax: 0 },
  ]
}

function makeTestGenome(): Genome {
  return {
    members: [
      { role: 'attacker', params: canonicalRoleParams('attacker', { safetyPct: 50 }), sacrificePriority: 0.1 },
      { role: 'staller', params: canonicalRoleParams('staller', { healThreshold: 50 }), sacrificePriority: 0.2 },
      { role: 'pivot', params: canonicalRoleParams('pivot', { badMatchup: 'either' }), sacrificePriority: 0.3 },
    ],
    lead: 0,
    purposeOrder: [...TEAM_PURPOSES],
    purposeFlags: { ...DEFAULT_TEAM_GENES.purposeFlags },
    switchInSafety: DEFAULT_TEAM_GENES.switchInSafety,
    otherMoveKoRisk: DEFAULT_TEAM_GENES.otherMoveKoRisk,
  }
}

describe('cycle u - attacker utility step', () => {
  it('(b) status: uses Toxic when utility is true and cannot 2HKO', () => {
    const s = makeStatusSession()
    expect(readPredictions(s, DEFAULT_SAFETY_PCT).koThreat).toBe(false)
    const foeHp = s.state.battlers[1]!.mon.hp
    expect(2 * bodySlamLowRoll(s)).toBeLessThan(foeHp)

    const trace: PolicyTraceEntry[] = []
    expect(moveId(chooseRoleAction(s, 'attacker', { utility: true }, memory(), trace))).toBe('MOVE_TOXIC')
    expect(trace[0]!.tags).toEqual(['attacker', 'utility-status'])
  })

  it('(c) no useless status: skips Toxic vs Steel/Poison, already statused, or when 2HKO is available', () => {
    const vsSteelix = session(playerOne(['MOVE_TOXIC', 'MOVE_BODY_SLAM']), [
      mon('SPECIES_STEELIX', ['MOVE_CELEBRATE']),
    ])
    expect(readPredictions(vsSteelix, DEFAULT_SAFETY_PCT).koThreat).toBe(false)
    expect(2 * bodySlamLowRoll(vsSteelix)).toBeLessThan(vsSteelix.state.battlers[1]!.mon.hp)
    const steelTrace: PolicyTraceEntry[] = []
    expect(moveId(chooseRoleAction(vsSteelix, 'attacker', { utility: true }, memory(), steelTrace))).toBe(
      'MOVE_BODY_SLAM',
    )
    expect(steelTrace[0]!.tags).toEqual(['attacker', 'damage'])

    const alreadyBurned = makeStatusSession()
    patchMon(alreadyBurned.state, 1, 0, { status1: STATUS1_BURN })
    expect(readPredictions(alreadyBurned, DEFAULT_SAFETY_PCT).koThreat).toBe(false)
    expect(2 * bodySlamLowRoll(alreadyBurned)).toBeLessThan(alreadyBurned.state.battlers[1]!.mon.hp)
    const burnedTrace: PolicyTraceEntry[] = []
    expect(moveId(chooseRoleAction(alreadyBurned, 'attacker', { utility: true }, memory(), burnedTrace))).toBe(
      'MOVE_BODY_SLAM',
    )
    expect(burnedTrace[0]!.tags).toEqual(['attacker', 'damage'])

    const twoHko = makeStatusSession()
    const lowRoll = bodySlamLowRoll(twoHko)
    const twoHkoHp = Math.floor(1.5 * lowRoll)
    patchMon(twoHko.state, 1, 0, { hp: twoHkoHp })
    expect(readPredictions(twoHko, DEFAULT_SAFETY_PCT).koThreat).toBe(false)
    expect(lowRoll).toBeLessThan(twoHkoHp)
    expect(2 * lowRoll).toBeGreaterThanOrEqual(twoHkoHp)
    const twoHkoTrace: PolicyTraceEntry[] = []
    expect(moveId(chooseRoleAction(twoHko, 'attacker', { utility: true }, memory(), twoHkoTrace))).toBe(
      'MOVE_BODY_SLAM',
    )
    expect(twoHkoTrace[0]!.tags).toEqual(['attacker', 'damage'])
  })

  it('(d) hazards: sets Stealth Rock only with >= 2 living bench mons and SR not already up', () => {
    const threeFoes = makeHazardSession(3)
    expect(readPredictions(threeFoes, DEFAULT_SAFETY_PCT).koThreat).toBe(false)
    const hazardTrace: PolicyTraceEntry[] = []
    expect(moveId(chooseRoleAction(threeFoes, 'attacker', { utility: true }, memory(), hazardTrace))).toBe(
      'MOVE_STEALTH_ROCK',
    )
    expect(hazardTrace[0]!.tags).toEqual(['attacker', 'utility-hazard'])

    const twoFoes = makeHazardSession(2)
    expect(readPredictions(twoFoes, DEFAULT_SAFETY_PCT).koThreat).toBe(false)
    const twoFoesTrace: PolicyTraceEntry[] = []
    expect(moveId(chooseRoleAction(twoFoes, 'attacker', { utility: true }, memory(), twoFoesTrace))).toBe(
      'MOVE_BODY_SLAM',
    )
    expect(twoFoesTrace[0]!.tags).toEqual(['attacker', 'damage'])

    const srAlreadyUp = makeHazardSession(3)
    srAlreadyUp.state.sides[1].statuses |= SIDE_STATUS_STEALTH_ROCK
    expect(readPredictions(srAlreadyUp, DEFAULT_SAFETY_PCT).koThreat).toBe(false)
    const srUpTrace: PolicyTraceEntry[] = []
    expect(moveId(chooseRoleAction(srAlreadyUp, 'attacker', { utility: true }, memory(), srUpTrace))).toBe(
      'MOVE_BODY_SLAM',
    )
    expect(srUpTrace[0]!.tags).toEqual(['attacker', 'damage'])
  })

  it('(e) recovery: uses Recover at 40% HP and Body Slam at 60% HP', () => {
    const lowHp = makeRecoverySession(40)
    expect(readPredictions(lowHp, DEFAULT_SAFETY_PCT).koThreat).toBe(false)
    const healTrace: PolicyTraceEntry[] = []
    expect(moveId(chooseRoleAction(lowHp, 'attacker', { utility: true }, memory(), healTrace))).toBe('MOVE_RECOVER')
    expect(healTrace[0]!.tags).toEqual(['attacker', 'utility-heal'])

    const highHp = makeRecoverySession(60)
    expect(readPredictions(highHp, DEFAULT_SAFETY_PCT).koThreat).toBe(false)
    const dmgTrace: PolicyTraceEntry[] = []
    expect(moveId(chooseRoleAction(highHp, 'attacker', { utility: true }, memory(), dmgTrace))).toBe('MOVE_BODY_SLAM')
    expect(dmgTrace[0]!.tags).toEqual(['attacker', 'damage'])
  })

  it('(f) KO first and threat gate', () => {
    const koPos = makeStatusSession()
    const lowRoll = bodySlamLowRoll(koPos)
    patchMon(koPos.state, 1, 0, { hp: lowRoll })
    expect(readPredictions(koPos, DEFAULT_SAFETY_PCT).koThreat).toBe(false)
    expect(lowRoll).toBeGreaterThanOrEqual(koPos.state.battlers[1]!.mon.hp)
    const koTrace: PolicyTraceEntry[] = []
    expect(moveId(chooseRoleAction(koPos, 'attacker', { utility: true }, memory(), koTrace))).toBe('MOVE_BODY_SLAM')
    expect(koTrace[0]!.tags).toEqual(['attacker', 'ko'])

    const threatened = session(playerOne(['MOVE_TOXIC', 'MOVE_RECOVER', 'MOVE_BODY_SLAM']), [
      mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM']),
    ])
    patchMon(threatened.state, 0, 0, { hp: 40 })
    expect(readPredictions(threatened, DEFAULT_SAFETY_PCT).koThreat).toBe(true)
    const threatTrace: PolicyTraceEntry[] = []
    expect(moveId(chooseRoleAction(threatened, 'attacker', { utility: true }, memory(), threatTrace))).toBe(
      'MOVE_BODY_SLAM',
    )
    expect(threatTrace[0]!.tags).toEqual(['attacker', 'damage'])
  })

  it('(a) off is today behaviour: {} and { utility: false } pick Body Slam with tag damage', () => {
    const factories = [() => makeStatusSession(), () => makeHazardSession(3), () => makeRecoverySession(40)]
    for (const make of factories) {
      for (const params of [{}, { utility: false }] satisfies RoleParams[]) {
        const s = make()
        const trace: PolicyTraceEntry[] = []
        expect(moveId(chooseRoleAction(s, 'attacker', params, memory(), trace))).toBe('MOVE_BODY_SLAM')
        expect(trace[0]!.tags).toEqual(['attacker', 'damage'])
      }
    }
  })

  it('(s) staller unchanged: utility true does not run attacker heal on staller fallback', () => {
    const s = makeRecoverySession(40)
    expect(readPredictions(s, DEFAULT_SAFETY_PCT).koThreat).toBe(false)
    const trace: PolicyTraceEntry[] = []
    expect(
      moveId(chooseRoleAction(s, 'staller', { healThreshold: 33, utility: true }, memory(), trace)),
    ).toBe('MOVE_BODY_SLAM')
    expect(trace[0]!.tags).toEqual(['staller', 'damage'])
  })

  it('(g) GA gene: decodeGenome, genomeKey, mutateGenome, and randomGenome', () => {
    const base = makeTestGenome()
    const decodedBase = decodeGenome(base)
    for (const params of decodedBase.roleParams) {
      expect('utility' in params).toBe(false)
    }

    const withTrue: Genome = {
      ...base,
      members: [
        { ...base.members[0]!, utility: true },
        base.members[1]!,
        base.members[2]!,
      ],
    }
    const decodedTrue = decodeGenome(withTrue)
    expect(decodedTrue.roleParams[0]!.utility).toBe(true)
    expect('utility' in decodedTrue.roleParams[1]!).toBe(false)
    expect('utility' in decodedTrue.roleParams[2]!).toBe(false)

    const parsedJson = JSON.parse(JSON.stringify(base)) as Genome
    const explicitFalse: Genome = {
      ...base,
      members: base.members.map((m) => ({ ...m, utility: false })),
    }
    expect(genomeKey(parsedJson)).toBe(genomeKey(explicitFalse))
    for (const params of decodeGenome(parsedJson).roleParams) {
      expect('utility' in params).toBe(false)
    }

    expect(genomeKey(withTrue)).not.toBe(genomeKey(base))

    const stallerTrue: Genome = {
      ...base,
      members: [
        base.members[0]!,
        { ...base.members[1]!, utility: true },
        base.members[2]!,
      ],
    }
    expect(genomeKey(stallerTrue)).toBe(genomeKey(base))

    const space = makeTestSpace()
    const mutated = mutateGenome(base, space, scriptedRng([0.99, 0.01]))
    expect(mutated.members[0]!.utility).toBe(true)
    expect(mutated.members[1]).toEqual(base.members[1])
    expect(mutated.members[2]).toEqual(base.members[2])
    expect(mutated.lead).toBe(base.lead)
    expect(mutated.purposeOrder).toEqual(base.purposeOrder)
    expect(mutated.purposeFlags).toEqual(base.purposeFlags)
    expect(mutated.switchInSafety).toBe(base.switchInSafety)
    expect(mutated.otherMoveKoRisk).toBe(base.otherMoveKoRisk)

    const rng = createGaRng(1)
    let sawTrue = false
    let sawFalse = false
    for (let i = 0; i < 200; i++) {
      const g = randomGenome(space, rng)
      for (const m of g.members) {
        if (m.utility === true) sawTrue = true
        if (m.utility === false) sawFalse = true
      }
    }
    expect(sawTrue).toBe(true)
    expect(sawFalse).toBe(true)
  })
})
