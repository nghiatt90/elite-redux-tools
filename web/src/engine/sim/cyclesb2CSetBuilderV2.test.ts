/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// sbv2c: set builder v2 -- swap loop and halving (refineTeamSets).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { loadSimData } from './driver/loadSimData'
import {
  buildFightSetup,
  type PolicyComparisonFight,
  type PolicyComparisonFixture,
  type PolicyComparisonMember,
} from './driver/policyComparison'
import { runPhantomPass, withUtilityOn, type PhantomPassInput } from './driver/phantomPass'
import { handTaggedGenome, type Genome } from './driver/roleGa'
import {
  refineTeamSets,
  type MonCandidates,
  type RefineLogEntry,
  type RefineOptions,
} from './driver/setBuilderV2'
import type { TrialGameJob, TrialGameResult } from './driver/trialSolve'
import type { StatKey } from '../types'

const REPO = resolve(import.meta.dirname, '../../../../')
const fixture = JSON.parse(
  readFileSync(resolve(REPO, 'docs/battle-sim/role-policy-test-fights.json'), 'utf8'),
) as PolicyComparisonFixture
const data = loadSimData()
const FIGHT4 = fixture.fights[4]!
const MON = 0
const SLOTS = FIGHT4.team.length

const X = 'MOVE_MEGAHORN'
const Y = 'MOVE_ICE_BEAM'
const ITEM_LIST = [
  'ITEM_ORAN_BERRY',
  'ITEM_SITRUS_BERRY',
  'ITEM_LEFTOVERS',
  'ITEM_CHOICE_SCARF',
  'ITEM_MYSTIC_WATER',
  'ITEM_LOADED_DICE',
]
// Fourth place in ITEM_LIST, and distinct from both starting items.
const BEST_ITEM = ITEM_LIST[3]!

const genomeFor = (fight: PolicyComparisonFight): Genome =>
  handTaggedGenome(buildFightSetup(data, fight))

function makeFights(): PolicyComparisonFight[] {
  const fights = [structuredClone(FIGHT4), structuredClone(FIGHT4)]
  fights[0]!.team[MON]!.item = 'ITEM_SHELL_BELL'
  fights[1]!.team[MON]!.item = 'ITEM_FOCUS_SASH'
  return fights
}

function emptyCandidates(): MonCandidates[] {
  return Array.from({ length: SLOTS }, () => ({
    shortlist: [],
    items: [[], []],
    abilities: [],
    presets: [],
  }))
}

function makeOpts(
  fights: PolicyComparisonFight[],
  candidates: MonCandidates[],
  overrides: Partial<RefineOptions> = {},
): RefineOptions {
  return {
    fights,
    genomeFor,
    candidates,
    fightCosts: [
      { meanSeconds: 1, maxSeconds: 1 },
      { meanSeconds: 1, maxSeconds: 1 },
    ],
    workers: 4,
    seed: 1,
    G: 1,
    N: 4,
    margin: 2,
    S: 10,
    cap: 1e9,
    halvingRoundSeconds: 10,
    ...overrides,
  }
}

interface StubContext {
  kind: 'phantom' | 'ab' | 'halving'
  job: TrialGameJob
  team: PolicyComparisonMember[]
  fightIndex: number
  g: number
  arm: 'A' | 'B' | null
}

interface StubConfig {
  gainOf?: (moveId: string, passIndex: number) => number
  won?: (ctx: StubContext) => boolean
}

function makeStub(step: number, config: StubConfig, fightsCount = 2, N = 4) {
  let clock = 0
  const calls: TrialGameJob[][] = []
  let gainPasses = 0
  const abJobsLength = 2 * fightsCount * N

  const evaluate = async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> => {
    calls.push(jobs)
    clock += step
    const hasPhantom = jobs.some((job) => job.phantom !== undefined)
    const kind: 'phantom' | 'ab' | 'halving' = hasPhantom
      ? 'phantom'
      : jobs.length === abJobsLength
        ? 'ab'
        : 'halving'
    const half = jobs.length / 2
    let passIndex = gainPasses
    if (kind === 'phantom') {
      const isGain = jobs.some((job) => job.phantom!.kStar !== null)
      passIndex = gainPasses
      if (isGain) gainPasses += 1
    }
    return jobs.map((job, index) => {
      if (kind === 'phantom') {
        const phantom = job.phantom!
        const gains: Record<string, number> = {}
        const gainOf = config.gainOf ?? (() => 0)
        for (const moveId of phantom.shortlist) {
          gains[moveId] = 10 * gainOf(moveId, passIndex)
        }
        return {
          won: false,
          remainingFoeHp: 0.5,
          fitness: 0,
          seconds: 1,
          phantom: {
            decisions: 10,
            losses: [5, 5, 5, 1],
            chosenCounts: [1, 1, 1, 0],
            gains,
          },
        }
      }
      let fightIndex = -1
      let g: number
      let arm: 'A' | 'B' | null = null
      if (kind === 'ab') {
        const inA = index < half
        const k = inA ? index : index - half
        arm = inA ? 'A' : 'B'
        g = (k % N) + 1
        fightIndex = Math.floor(k / N)
      } else {
        g = job.seed / 1000
      }
      const won = config.won
        ? config.won({ kind, job, team: job.fight.team, fightIndex, g, arm })
        : false
      return { won, remainingFoeHp: 0.5, fitness: 0, seconds: 1 }
    })
  }

  return { deps: { evaluate, now: () => clock }, calls }
}

function genomeOf(job: TrialGameJob): Genome {
  if (job.player.kind !== 'role') throw new Error('expected a role player')
  return job.player.genome
}

type AbEntry = Extract<RefineLogEntry, { kind: 'ab' }>
type PhantomEntry = Extract<RefineLogEntry, { kind: 'phantom' }>
type HalvingEntry = Extract<RefineLogEntry, { kind: 'halving' }>

function abEntries(log: RefineLogEntry[]): AbEntry[] {
  return log.filter((entry): entry is AbEntry => entry.kind === 'ab')
}
function phantomEntries(log: RefineLogEntry[]): PhantomEntry[] {
  return log.filter((entry): entry is PhantomEntry => entry.kind === 'phantom')
}
function halvingEntries(log: RefineLogEntry[]): HalvingEntry[] {
  return log.filter((entry): entry is HalvingEntry => entry.kind === 'halving')
}

describe('sbv2c set builder v2', () => {
  it('(a) rejected swap', async () => {
    const fights = makeFights()
    const candidates = emptyCandidates()
    candidates[MON]!.shortlist = [X]
    const stub = makeStub(0, {
      gainOf: () => 1,
      won: ({ team }) => !team[MON]!.moves.includes(X),
    })

    const result = await refineTeamSets(makeOpts(fights, candidates), stub.deps)

    expect(result.fights.map((f) => f.team[MON]!.moves)).toEqual(
      fights.map((f) => f.team[MON]!.moves),
    )
    const abs = abEntries(result.log)
    expect(abs).toHaveLength(1)
    expect(abs[0]).toMatchObject({
      kind: 'ab',
      mon: MON,
      slot: 3,
      from: 'MOVE_RAIN_DANCE',
      to: X,
      winsA: 8,
      winsB: 0,
      games: 8,
      accepted: false,
    })
  })

  it('(b) accepted swap, queue rebuilt', async () => {
    const fights = makeFights()
    const candidates = emptyCandidates()
    candidates[MON]!.shortlist = [X, Y]
    const stub = makeStub(0, {
      gainOf: (_moveId, passIndex) => (passIndex === 0 ? 1 : -1),
      won: ({ team }) => team[MON]!.moves.includes(X),
    })

    const result = await refineTeamSets(makeOpts(fights, candidates), stub.deps)

    for (const fight of result.fights) {
      expect(fight.team[MON]!.moves[3]).toBe(X)
    }
    expect(phantomEntries(result.log)).toHaveLength(2)
    const abs = abEntries(result.log)
    expect(abs).toHaveLength(1)
    expect(abs[0]).toMatchObject({ to: X, accepted: true })
  })

  it('(b2) margin boundary', async () => {
    for (const variant of ['accept', 'reject'] as const) {
      const fights = makeFights()
      const candidates = emptyCandidates()
      candidates[MON]!.shortlist = [X]
      const stub = makeStub(0, {
        gainOf: () => 1,
        won: ({ team, fightIndex, g }) => {
          if (team[MON]!.moves[3] === X) {
            if (variant === 'reject') return fightIndex === 0 ? g <= 2 : g === 1
            return g <= 2
          }
          return g === 1
        },
      })

      const result = await refineTeamSets(makeOpts(fights, candidates, { S: 1 }), stub.deps)
      const ab = abEntries(result.log)[0]!
      expect(ab.winsA).toBe(2)
      if (variant === 'accept') {
        expect(ab.winsB).toBe(4)
        expect(ab.accepted).toBe(true)
      } else {
        expect(ab.winsB).toBe(3)
        expect(ab.accepted).toBe(false)
      }
    }
  })

  it('(c) order by score', async () => {
    const fights = makeFights()
    const candidates = emptyCandidates()
    candidates[MON]!.shortlist = [X, Y]
    const stub = makeStub(0, {
      gainOf: (moveId) => (moveId === X ? 0.5 : 1),
      won: () => false,
    })

    const result = await refineTeamSets(makeOpts(fights, candidates), stub.deps)

    const abs = abEntries(result.log)
    expect(abs.map((entry) => entry.to)).toEqual([Y, X])
  })

  it('(d) S bound', async () => {
    const fights = makeFights()
    const candidates = emptyCandidates()
    candidates[MON]!.shortlist = [X, Y]
    const stub = makeStub(0, {
      gainOf: (moveId) => (moveId === X ? 0.5 : 1),
      won: () => false,
    })

    const result = await refineTeamSets(makeOpts(fights, candidates, { S: 1 }), stub.deps)

    expect(abEntries(result.log)).toHaveLength(1)
  })

  it('(e) paired seeds', async () => {
    const fights = makeFights()
    const candidates = emptyCandidates()
    candidates[MON]!.shortlist = [X]
    const stub = makeStub(0, {
      gainOf: () => 1,
      won: ({ team }) => !team[MON]!.moves.includes(X),
    })

    await refineTeamSets(makeOpts(fights, candidates), stub.deps)

    const abCall = stub.calls.find(
      (jobs) => jobs.length === 2 * 2 * 4 && !jobs.some((job) => job.phantom),
    )
    expect(abCall).toBeDefined()
    const jobs = abCall!
    const half = jobs.length / 2
    expect(half).toBe(8)
    for (let k = 0; k < half; k++) {
      const a = jobs[k]!
      const b = jobs[k + half]!
      expect(a.seed).toBe(b.seed)
      expect(a.fight.trainer).toBe(b.fight.trainer)
      expect(a.player).toEqual(b.player)
      const aClone = structuredClone(a.fight)
      const bClone = structuredClone(b.fight)
      expect(aClone.team[MON]!.moves).not.toEqual(bClone.team[MON]!.moves)
      aClone.team[MON]!.moves = [...bClone.team[MON]!.moves]
      expect(aClone).toEqual(bClone)
      expect(genomeOf(a).members.every((m) => m.utility === true)).toBe(true)
      expect(genomeOf(b).members.every((m) => m.utility === true)).toBe(true)
    }
  })

  it('(f) item halving per fight', async () => {
    const fights = makeFights()
    const start0 = fights[0]!.team[MON]!.item
    const start1 = fights[1]!.team[MON]!.item
    const candidates = emptyCandidates()
    candidates[MON]!.items[0] = [...ITEM_LIST]
    candidates[MON]!.items[1] = []
    const stub = makeStub(0, {
      won: ({ team }) => team[MON]!.item === BEST_ITEM,
    })

    const result = await refineTeamSets(makeOpts(fights, candidates), stub.deps)

    expect(result.fights[0]!.team[MON]!.item).toBe(BEST_ITEM)
    expect(result.fights[1]!.team[MON]!.item).toBe(start1)
    expect(start0).not.toBe(BEST_ITEM)
    expect(start1).not.toBe(BEST_ITEM)
    expect(result.fights[0]!.team[MON]!.item).not.toBe(result.fights[1]!.team[MON]!.item)
    const jobs = stub.calls.flat()
    expect(jobs.length).toBeGreaterThan(0)
    for (const job of jobs) {
      expect(genomeOf(job).members.every((m) => m.utility === true)).toBe(true)
    }

    const halvingJobs = jobs.filter((job) => job.phantom === undefined)
    expect(halvingJobs.length).toBeGreaterThan(0)
    // The current item is added ahead of the candidate list.
    expect(halvingJobs[0]!.fight.team[MON]!.item).toBe(start0)
    // Round 1 and round 2 share seed counts, so no (item, seed) repeats.
    const fight0Items = new Set<string | null>([start0, ...ITEM_LIST])
    const fight0Keys = halvingJobs
      .filter((job) => fight0Items.has(job.fight.team[MON]!.item))
      .map((job) => `${job.fight.team[MON]!.item}@${job.seed}`)
    expect(fight0Keys.length).toBeGreaterThan(0)
    expect(new Set(fight0Keys).size).toBe(fight0Keys.length)
    // Round 1 keeps the top 2 into round 2.
    const itemHalvings = halvingEntries(result.log).filter((entry) => entry.stage === 'item')
    expect(itemHalvings).toHaveLength(1)
    expect(itemHalvings[0]!.ranked).toHaveLength(2)
  })

  it('(g) ability and preset halving', async () => {
    const A1 = 'ABILITY_SWIFT_SWIM'
    const A2 = 'ABILITY_SNIPER'
    const P1: { nature: string; evs: Partial<Record<StatKey, number>> } = {
      nature: 'NATURE_MODEST',
      evs: { hp: 4, spatk: 252, spe: 252 },
    }
    const P2: { nature: string; evs: Partial<Record<StatKey, number>> } = {
      nature: 'NATURE_TIMID',
      evs: { hp: 4, spatk: 252, spe: 252 },
    }
    const presetIsP2 = (team: PolicyComparisonMember[]): boolean =>
      team[MON]!.nature === P2.nature &&
      (['hp', 'atk', 'def', 'spatk', 'spdef', 'spe'] as const).every(
        (key) => (team[MON]!.evs[key] ?? 0) === (P2.evs[key] ?? 0),
      )

    const run = async (everyGameWins: boolean) => {
      const fights = makeFights()
      // Explicit 0 stat key: equality compares missing and 0 as the same.
      fights[0]!.team[MON]!.evs = { ...P1.evs, atk: 0 }
      fights[1]!.team[MON]!.evs = { ...P1.evs, atk: 0 }
      const candidates = emptyCandidates()
      candidates[MON]!.abilities = [A1, A2]
      candidates[MON]!.presets = [P1, P2]
      const stub = makeStub(0, {
        won: everyGameWins
          ? () => true
          : ({ team, g }) => {
              const threshold =
                2 * (team[MON]!.ability === A2 ? 1 : 0) + 2 * (presetIsP2(team) ? 1 : 0)
              return g <= threshold
            },
      })
      return refineTeamSets(makeOpts(fights, candidates), stub.deps)
    }

    const run1 = await run(false)
    for (const fight of run1.fights) {
      expect(fight.team[MON]!.ability).toBe(A2)
      expect(fight.team[MON]!.nature).toBe(P2.nature)
      expect(fight.team[MON]!.evs).toEqual(P2.evs)
    }
    const halvings1 = halvingEntries(run1.log)
    expect(halvings1.map((entry) => entry.stage)).toEqual(['ability', 'preset'])
    expect(halvings1[0]!.chosen).toBe(A2)
    expect(halvings1[0]!.fight).toBeNull()
    expect(halvings1[1]!.chosen).toBe(P2.nature)
    expect(halvings1[1]!.fight).toBeNull()

    const run2 = await run(true)
    for (const fight of run2.fights) {
      expect(fight.team[MON]!.ability).toBe(A1)
      expect(fight.team[MON]!.nature).toBe(P1.nature)
      expect(fight.team[MON]!.evs).toEqual(P1.evs)
    }
    const presetHalvings2 = halvingEntries(run2.log).filter((entry) => entry.stage === 'preset')
    expect(presetHalvings2).toHaveLength(1)
    expect(presetHalvings2[0]!.ranked).toHaveLength(2)
    expect(presetHalvings2[0]!.ranked.map((record) => record.candidate)).toEqual([
      P1.nature,
      P2.nature,
    ])
  })

  it('(h) cap before swaps', async () => {
    const fights = makeFights()
    const candidates = emptyCandidates()
    candidates[MON]!.shortlist = [X]
    const stub = makeStub(1, { gainOf: () => 1 })

    const result = await refineTeamSets(makeOpts(fights, candidates, { cap: 2 }), stub.deps)

    expect(result.fights.map((f) => f.team[MON]!.moves)).toEqual(
      fights.map((f) => f.team[MON]!.moves),
    )
    expect(result.skipped).toEqual(['swaps', 'items', 'abilities', 'presets'])
    expect(stub.calls.length).toBeGreaterThan(0)
    for (const call of stub.calls) {
      expect(call.every((job) => job.phantom !== undefined)).toBe(true)
    }
  })

  it('(h2) zero cap before swaps', async () => {
    const fights = makeFights()
    const candidates = emptyCandidates()
    candidates[MON]!.shortlist = [X]
    const stub = makeStub(1, { gainOf: () => 1 })

    const result = await refineTeamSets(makeOpts(fights, candidates, { cap: 0 }), stub.deps)

    expect(stub.calls).toHaveLength(0)
    expect(result.skipped).toEqual(['swaps', 'items', 'abilities', 'presets'])
  })

  it('(k) cap during items', async () => {
    const fights = makeFights()
    const candidates = emptyCandidates()
    candidates[MON]!.items[0] = [...ITEM_LIST]
    candidates[MON]!.items[1] = [...ITEM_LIST]
    const stub = makeStub(1, { won: () => false })

    const result = await refineTeamSets(makeOpts(fights, candidates, { cap: 5 }), stub.deps)

    const halvings = halvingEntries(result.log)
    expect(halvings).toHaveLength(1)
    expect(halvings[0]).toMatchObject({ stage: 'item', fight: 0 })
    expect(result.skipped).toEqual(['items', 'abilities', 'presets'])
  })

  it('(k2) cap during abilities', async () => {
    const fights = makeFights()
    const candidates = emptyCandidates()
    candidates[MON]!.items[0] = [...ITEM_LIST]
    candidates[MON]!.items[1] = []
    candidates[MON]!.abilities = ['ABILITY_SWIFT_SWIM', 'ABILITY_SNIPER']
    candidates[MON]!.presets = []
    const stub = makeStub(1, { won: () => false })

    const result = await refineTeamSets(makeOpts(fights, candidates, { cap: 5 }), stub.deps)

    const halvings = halvingEntries(result.log)
    expect(halvings).toHaveLength(1)
    expect(halvings[0]).toMatchObject({ stage: 'item', fight: 0 })
    expect(result.skipped).toEqual(['abilities', 'presets'])
  })

  it('(k3) cap during presets', async () => {
    const P1: { nature: string; evs: Partial<Record<StatKey, number>> } = {
      nature: 'NATURE_MODEST',
      evs: { hp: 4, spatk: 252, spe: 252 },
    }
    const P2: { nature: string; evs: Partial<Record<StatKey, number>> } = {
      nature: 'NATURE_TIMID',
      evs: { hp: 4, spatk: 252, spe: 252 },
    }
    const fights = makeFights()
    const candidates = emptyCandidates()
    candidates[MON]!.items[0] = [...ITEM_LIST]
    candidates[MON]!.items[1] = []
    candidates[MON]!.abilities = []
    candidates[MON]!.presets = [P1, P2]
    const stub = makeStub(1, { won: () => false })

    const result = await refineTeamSets(makeOpts(fights, candidates, { cap: 5 }), stub.deps)

    const halvings = halvingEntries(result.log)
    expect(halvings).toHaveLength(1)
    expect(halvings[0]).toMatchObject({ stage: 'item', fight: 0 })
    expect(result.skipped).toEqual(['presets'])
  })

  it('(i) input purity', async () => {
    const fights = makeFights()
    const before = structuredClone(fights)
    const candidates = emptyCandidates()
    candidates[MON]!.shortlist = [X, Y]
    candidates[MON]!.items[0] = [...ITEM_LIST]
    candidates[MON]!.items[1] = []
    const stub = makeStub(0, {
      gainOf: (_moveId, passIndex) => (passIndex === 0 ? 1 : -1),
      won: (ctx) => {
        if (ctx.kind === 'ab') return ctx.team[MON]!.moves.includes(X)
        return ctx.team[MON]!.item === BEST_ITEM
      },
    })

    const result = await refineTeamSets(makeOpts(fights, candidates), stub.deps)

    expect(fights).toEqual(before)
    expect(result.fights[0]!.team[MON]!.moves[3]).toBe(X)
    expect(result.fights[1]!.team[MON]!.moves[3]).toBe(X)
    expect(result.fights[0]!.team[MON]!.item).toBe(BEST_ITEM)
  })

  it('(j) withUtilityOn copies', () => {
    const genome = handTaggedGenome(buildFightSetup(data, makeFights()[0]!))
    genome.members[0]!.utility = false
    const before = structuredClone(genome)

    const out = withUtilityOn(genome)

    expect(out).not.toBe(genome)
    expect(out.members).not.toBe(genome.members)
    expect(out.members.every((m) => m.utility === true)).toBe(true)
    expect(genome).toEqual(before)
    expect(genome.members[0]!.utility).toBe(false)
  })

  it('(l) gain/loss decision mismatch', async () => {
    const fight = structuredClone(FIGHT4)
    const input: PhantomPassInput = {
      fights: [fight],
      genomes: [handTaggedGenome(buildFightSetup(data, fight))],
      mon: MON,
      shortlist: [X],
      games: 1,
      seed: 1,
    }
    const evaluate = async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> => {
      const isGain = jobs.some((job) => (job.phantom?.kStar ?? null) !== null)
      const gains: Record<string, number> = {}
      if (isGain) gains[X] = 10
      return jobs.map(() => ({
        won: false,
        remainingFoeHp: 0.5,
        fitness: 0,
        seconds: 1,
        phantom: {
          decisions: isGain ? 9 : 10,
          losses: [5, 5, 5, 1],
          chosenCounts: [1, 1, 1, 0],
          gains,
        },
      }))
    }

    await expect(runPhantomPass(input, { evaluate, now: () => 0 })).rejects.toThrow()
  })
})
