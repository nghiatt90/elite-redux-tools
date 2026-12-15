/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// sbv2b: phantom pass -- per-decision move values inside role games.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { aiDamageRolls } from './ai/aiCalcDamage'
import { loadSimData } from './driver/loadSimData'
import {
  buildFightSetup,
  gameSeed,
  playComparisonGame,
  type PolicyComparisonFight,
  type PolicyComparisonFixture,
} from './driver/policyComparison'
import { pickKStar, runPhantomPass, type PhantomPassInput } from './driver/phantomPass'
import { movePlyValues } from './driver/phantomValue'
import { decodeGenome, handTaggedGenome } from './driver/roleGa'
import type { PlayerChoice } from './driver/expectimax'
import type { BattleSession } from './driver/session'
import { aiDamageDepsFor, beginTurn, createSession } from './driver/session'
import { createRandomSource } from './rng'
import { playTrialGame, type TrialGameJob, type TrialGameResult } from './driver/trialSolve'

const REPO = resolve(import.meta.dirname, '../../../../')
const fixture = JSON.parse(
  readFileSync(resolve(REPO, 'docs/battle-sim/role-policy-test-fights.json'), 'utf8'),
) as PolicyComparisonFixture
const data = loadSimData()
const FIGHT4 = fixture.fights[4]!
const LEAD = FIGHT4.lead

const deps = {
  evaluate: async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> =>
    jobs.map((job) => playTrialGame(data, job)),
  now: () => performance.now() / 1000,
}

function cloneFight(fight: PolicyComparisonFight): PolicyComparisonFight {
  return structuredClone(fight)
}

function splashFight(): PolicyComparisonFight {
  const fight = cloneFight(FIGHT4)
  fight.team[LEAD]!.moves[0] = 'MOVE_SPLASH'
  return fight
}

function passInput(
  fight: PolicyComparisonFight,
  overrides: Partial<PhantomPassInput> = {},
): PhantomPassInput {
  const setup = buildFightSetup(data, fight)
  return {
    fights: [fight],
    genomes: [handTaggedGenome(setup)],
    mon: LEAD,
    shortlist: [],
    games: 1,
    seed: 1,
    ...overrides,
  }
}

function battleSession(fight: PolicyComparisonFight, seed = 1): BattleSession {
  const setup = buildFightSetup(data, fight)
  const session = createSession({
    data,
    playerParty: setup.party,
    opponentTrainer: setup.trainer,
    tier: setup.tier,
    rng: createRandomSource(seed),
    leadIndex: setup.leadIndex,
    format: setup.fightSpec.format,
    inverseBattle: setup.fightSpec.inverseBattle,
    battleEvents: setup.fightSpec.battleEvents,
    startFieldEffects: setup.fightSpec.startFieldEffects,
  })
  beginTurn(session)
  return session
}

describe('sbv2b phantom pass', () => {
  it('(a) Splash is the slot to drop', async () => {
    const fight = splashFight()
    const setup = buildFightSetup(data, fight)
    expect(setup.roles[LEAD]).toBe('attacker')

    const result = await runPhantomPass(passInput(fight), deps)
    expect(result.meanLoss[0]).toBe(0)
    expect(result.kStar === 0 || result.meanLoss[result.kStar!]! < 0).toBe(true)
    expect(Math.max(...result.meanLoss.filter(Number.isFinite))).toBeGreaterThan(0)

    const genome = handTaggedGenome(setup)
    const seed = gameSeed(1, 1)
    const job: TrialGameJob = {
      fight,
      player: { kind: 'role', genome },
      seed,
      phantom: { mon: LEAD, shortlist: [], kStar: null, seed },
    }
    const single = playTrialGame(data, job)
    expect(single.phantom?.chosenCounts[0]).toBe(0)
    expect(single.phantom!.chosenCounts.reduce((a, b) => a + b, 0)).toBeGreaterThan(0)
  })

  it('(a2) pickKStar tie rules', () => {
    expect(pickKStar([0.5, 0.2, 0.3, NaN], [1, 2, 0, 0])).toBe(1)
    expect(pickKStar([0.2, 0.2, 0.3, NaN], [2, 1, 0, 0])).toBe(1)
    expect(pickKStar([0.2, 0.2, NaN, NaN], [0, 1, 0, 0], [0, 9, 0, 0])).toBe(0)
    expect(pickKStar([0.2, 0.2, 0.2, NaN], [1, 1, 1, 0], [5, 4, 6, 0])).toBe(1)
    expect(pickKStar([0.2, 0.2, 0.2, NaN], [1, 1, 1, 0], [4, 4, 4, 0])).toBe(0)
    expect(pickKStar([NaN, 0.4, NaN, 0.1], [0, 0, 0, 0])).toBe(3)
    expect(pickKStar([NaN, NaN, NaN, NaN], [0, 0, 0, 0])).toBeNull()
  })

  it('(b) positive gain from a super-effective move', async () => {
    const fight = splashFight()
    const session = battleSession(fight)
    const damageDeps = aiDamageDepsFor(session.data, session.state)
    const phantomRolls = aiDamageRolls(session.state, 'MOVE_MEGAHORN', 0, 1, damageDeps)!
    expect(phantomRolls.rolls[15]!).toBeGreaterThan(0)
    for (const moveId of fight.team[LEAD]!.moves) {
      if (moveId === null) continue
      const carried = aiDamageRolls(session.state, moveId, 0, 1, damageDeps)
      if (!carried) continue
      expect(phantomRolls.rolls[15]!).toBeGreaterThan(carried.rolls[15]!)
    }

    const result = await runPhantomPass(passInput(fight, { shortlist: ['MOVE_MEGAHORN'] }), deps)
    expect(result.kStar).not.toBeNull()
    expect(result.meanGain['MOVE_MEGAHORN']!).toBeGreaterThan(0)
    expect(result.best?.moveId).toBe('MOVE_MEGAHORN')
    expect(result.best?.score).toBe(
      result.meanGain['MOVE_MEGAHORN']! - result.meanLoss[result.kStar!]!,
    )
  })

  it('(c) determinism', async () => {
    const input = passInput(splashFight(), { shortlist: ['MOVE_MEGAHORN'] })
    const first = await runPhantomPass(input, deps)
    const second = await runPhantomPass(input, deps)
    expect({ ...first, seconds: 0 }).toEqual({ ...second, seconds: 0 })
  })

  it('(d) the hook changes nothing', () => {
    const fight = cloneFight(FIGHT4)
    const setup = buildFightSetup(data, fight)
    const genome = handTaggedGenome(setup)
    const decoded = decodeGenome(genome)
    const seed = gameSeed(1, 1)

    const plain = playComparisonGame(setup, 'role', seed, decoded)

    let calls = 0
    const onDecision = (
      session: BattleSession,
      turn: number,
      _choice: PlayerChoice | null,
    ): void => {
      const active = session.state.battlers[0]
      if (!active || active.mon.hp <= 0 || active.partyIndex !== LEAD) return
      const variantSeed = (7 + turn * 0x9e3779b1) >>> 0
      const moves = active.mon.moves
      const slots: number[] = []
      for (let k = 0; k < 4; k++) {
        if (moves[k] != null) slots.push(k)
      }
      const variants = [
        { slot: -1, moveId: null },
        ...slots.map((k) => ({ slot: k, moveId: null })),
      ]
      const values = movePlyValues(session, session.data, 0, variants, { seed: variantSeed })
      expect(values).toHaveLength(variants.length)
      calls++
    }
    const hooked = playComparisonGame(setup, 'role', seed, { ...decoded, onDecision })

    expect(calls).toBeGreaterThan(0)
    expect(hooked.outcome).toBe(plain.outcome)
    expect(hooked.turns).toBe(plain.turns)
    expect(hooked.won).toBe(plain.won)
    expect(hooked.playerPartyHp).toEqual(plain.playerPartyHp)
    expect(hooked.opponentPartyHp).toEqual(plain.opponentPartyHp)
    expect(hooked.turn1Action).toBe(plain.turn1Action)

    const trial = playTrialGame(data, {
      fight,
      player: { kind: 'role', genome },
      seed,
    })
    expect('phantom' in trial).toBe(false)
    expect(trial.phantom).toBeUndefined()
  })

  it('(e) sums and an empty slot', async () => {
    const fight = cloneFight(FIGHT4)
    fight.team[LEAD]!.moves[3] = null
    const setup = buildFightSetup(data, fight)
    const genome = handTaggedGenome(setup)
    const seed = gameSeed(1, 1)
    const single = playTrialGame(data, {
      fight,
      player: { kind: 'role', genome },
      seed,
      phantom: { mon: LEAD, shortlist: [], kStar: null, seed },
    })
    const phantom = single.phantom!
    expect(phantom.decisions).toBeGreaterThan(0)
    expect(phantom.losses).toHaveLength(4)
    expect(phantom.losses[3]).toBe(0)
    expect(phantom.chosenCounts.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(
      phantom.decisions,
    )

    const pass = await runPhantomPass(passInput(fight), deps)
    expect(Number.isNaN(pass.meanLoss[3])).toBe(true)
  })

  it('(f) input purity', async () => {
    const input = passInput(splashFight(), { shortlist: ['MOVE_MEGAHORN'] })
    const before = structuredClone(input.genomes)
    await runPhantomPass(input, deps)
    expect(input.genomes).toEqual(before)
    expect(input.genomes.every((g) => g.members.every((m) => m.utility === undefined))).toBe(true)
  })

  it('(g) moveset check rejects and never evaluates', async () => {
    const fightA = cloneFight(FIGHT4)
    const fightB = cloneFight(FIGHT4)
    fightB.team[LEAD]!.moves[0] = 'MOVE_SPLASH'
    const input: PhantomPassInput = {
      ...passInput(fightA),
      fights: [fightA, fightB],
      genomes: [
        handTaggedGenome(buildFightSetup(data, fightA)),
        handTaggedGenome(buildFightSetup(data, fightB)),
      ],
    }
    const evaluate = vi.fn(async (jobs: TrialGameJob[]) =>
      jobs.map((job) => playTrialGame(data, job)),
    )
    await expect(runPhantomPass(input, { evaluate, now: () => 0 })).rejects.toThrow()
    expect(evaluate).not.toHaveBeenCalled()
  })
})
