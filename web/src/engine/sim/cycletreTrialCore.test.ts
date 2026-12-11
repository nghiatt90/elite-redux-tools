/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import type { PlayerMonSpec } from './driver/buildParty'
import { DEFAULT_EXPECTIMAX } from './driver/expectimax'
import { loadSimData } from './driver/loadSimData'
import { gameSeed, type PolicyComparisonFixture } from './driver/policyComparison'
import type { Genome } from './driver/roleGa'
import * as setBuilderModule from './driver/setBuilder'
import type { BuildUnitSetsResult } from './driver/setBuilder'
import { DEFAULT_TEAM_GENES } from './driver/teamLayer'
import {
  chooseFinalist,
  roleTagsFor,
  runHalvingRound,
  runPooledPhase3,
  runTrial,
  wilson95,
  writeTrialOutput,
  type Phase3FightPlan,
  type TrialGameJob,
  type TrialGameResult,
  type TrialInputs,
} from './driver/trialSolve'

const REPO = resolve(import.meta.dirname, '../../../../')
const fixture = JSON.parse(
  readFileSync(resolve(REPO, 'docs/battle-sim/role-policy-test-fights.json'), 'utf8'),
) as PolicyComparisonFixture
const data = loadSimData()

const GLACIA_STALL = fixture.fights.find(
  (f) => f.trainer === 'TRAINER_GLACIA' && f.kind === 'stall',
)!
const STALL_SPECIES = GLACIA_STALL.team.map((m) => m.species)
const E4_TRAINERS = [
  'TRAINER_SIDNEY',
  'TRAINER_PHOEBE',
  'TRAINER_GLACIA',
  'TRAINER_DRAKE',
  'TRAINER_WALLACE',
]

function makeFakeBuildSets(k = 3, buildSeconds = 0, advanceClock?: (s: number) => void) {
  return (
    _data: typeof data,
    trainers: readonly string[],
    speciesIds: readonly string[],
    requestedK = k,
  ): BuildUnitSetsResult => {
    if (buildSeconds > 0) advanceClock?.(buildSeconds)
    const count = Math.min(k, requestedK)
    const sets: PlayerMonSpec[][] = []
    const itemsPerFight: string[][][] = []
    const unitScores: number[][] = []

    for (let s = 0; s < speciesIds.length; s++) {
      const sp = speciesIds[s]!
      const tmpl = GLACIA_STALL.team.find((m) => m.species === sp) ?? GLACIA_STALL.team[0]!
      const sSets: PlayerMonSpec[] = []
      const sItems: string[][] = []
      const sScores: number[] = []
      const natures = ['NATURE_LAX', 'NATURE_MODEST', 'NATURE_TIMID']
      for (let i = 0; i < count; i++) {
        sSets.push({
          species: sp,
          ability: tmpl.ability,
          item: null,
          nature: i === 0 ? tmpl.nature : natures[i]!,
          evs: tmpl.evs,
          moves: [...tmpl.moves],
          ironPill: tmpl.ironPill,
        })
        sItems.push(trainers.map(() => tmpl.item ?? 'ITEM_LEFTOVERS'))
        sScores.push(100 - i * 10 - s)
      }
      sets.push(sSets)
      itemsPerFight.push(sItems)
      unitScores.push(sScores)
    }

    return { sets, itemsPerFight, unitScores }
  }
}

describe('tre: trial runner core', () => {
  it('(a) respects cap - cReserve with set building and Phase 0 charged to it', async () => {
    let clock = 100
    const evaluate = async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> => {
      const results = jobs.map((job) => {
        const seconds = job.player.kind === 'role' ? 1 : job.player.options.depth === 1 ? 2 : 4
        return {
          won: (job.seed / 1000) % 2 === 1,
          remainingFoeHp: 0.5,
          fitness: 1.5,
          seconds,
        }
      })
      const batchMax = Math.max(...results.map((r) => r.seconds))
      clock += batchMax
      return results
    }

    const inputs: TrialInputs = {
      trainers: E4_TRAINERS,
      species: STALL_SPECIES,
      kind: 'stall',
      cap: 600,
      cReserve: 100,
      workers: 8,
      seed: 1,
    }

    const result = await runTrial(data, inputs, {
      evaluate,
      now: () => clock,
      buildSets: makeFakeBuildSets(3, 25, (s) => {
        clock += s
      }),
    })

    expect(result.timings.tsBudgetSeconds).toBe(500)
    expect(result.timings.setBuildSeconds).toBe(25)
    expect(result.timings.phase0Seconds).toBeGreaterThan(0)
    // Total TS time stays within cap - cReserve (plus at most one in-flight batch)
    expect(result.timings.totalSeconds).toBeLessThanOrEqual(505)
  })

  it('(b) sizes round passes and applies the 2-pass floor', async () => {
    let clock = 0
    const phase1Jobs: TrialGameJob[] = []
    let inPhase1 = false

    const evaluate = async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> => {
      // Phase 0 runs 8 * 3 * 1 = 24 games (3 batches of 8).
      // Each game takes 1s => Phase 0 takes 3s.
      const results = jobs.map((job) => {
        if (inPhase1) phase1Jobs.push(job)
        return {
          won: true,
          remainingFoeHp: 0,
          fitness: 2,
          seconds: 1,
        }
      })
      clock += Math.max(...results.map((r) => r.seconds))
      return results
    }

    // Budget = 43s. Phase 0 = 3s -> remaining = 40s.
    // Phase 1 gets 30% = 12s -> Round 1 gets 6s.
    // With workers=4, Round 1 worker-seconds = 6 * 4 = 24.
    // 24 candidates * 1s = 24 -> 1 pass < 2 -> 2-pass floor keeps 24 / 2 = 12 candidates at 2 passes each!
    const inputs: TrialInputs = {
      trainers: ['TRAINER_GLACIA'],
      species: STALL_SPECIES,
      kind: 'stall',
      cap: 43,
      cReserve: 0,
      workers: 4,
      seed: 1,
    }

    let phase1Entered = false
    const result = await runTrial(data, inputs, {
      evaluate: async (jobs) => {
        if (!phase1Entered && jobs[0]?.player.kind === 'expectimax' && jobs[0].player.options.depth === 1 && clock >= 6) {
          phase1Entered = true
          inPhase1 = true
        }
        if (inPhase1 && jobs[0]?.player.kind === 'expectimax' && jobs[0].player.options.depth === 2) {
          inPhase1 = false
        }
        return evaluate(jobs)
      },
      now: () => clock,
      buildSets: makeFakeBuildSets(3),
    })

    // Round 1 of Phase 1 had 6s * 4 workers = 24 worker-s -> floor kept 12 candidates * 2 passes = 24 games.
    // Round 2 of Phase 1 had 6s * 4 workers = 24 worker-s -> 6 candidates * 4 passes = 24 games.
    expect(result.timings.phase1Passes[0]).toBe(2)
    expect(result.timings.phase1Passes[1]).toBeGreaterThanOrEqual(2)
    expect(phase1Jobs.length).toBeGreaterThanOrEqual(24)
  })

  it('(c) halves 24 -> 6 -> 1 in Phase 1 and 12 -> 4 -> 1 in the depth-2 lane', async () => {
    let clock = 0
    let callCount = 0
    const d1GamesPerAssembly = new Map<string, number>()
    const d2GamesPerConfig = new Map<string, number>()

    const evaluate = async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> => {
      callCount++
      const results = jobs.map((job) => {
        // Phase 0 is the first 3 batches (24 jobs: 8 * 3 players).
        if (callCount > 3 && job.player.kind === 'expectimax' && job.player.options.depth === 1) {
          const sig = job.fight.team.map((m) => m.nature).join('|')
          d1GamesPerAssembly.set(sig, (d1GamesPerAssembly.get(sig) ?? 0) + 1)
        }
        if (job.player.kind === 'expectimax' && job.player.options.depth === 2 && job.player.options.preserveSlot !== undefined) {
          const key = `${job.player.lead}:${job.player.options.preserveSlot}`
          d2GamesPerConfig.set(key, (d2GamesPerConfig.get(key) ?? 0) + 1)
        }
        return {
          won: job.seed % 2000 === 1000,
          remainingFoeHp: 0.25,
          fitness: 1.5,
          seconds: 1,
        }
      })
      clock += Math.max(...results.map((r) => r.seconds))
      return results
    }

    const result = await runTrial(
      data,
      {
        trainers: ['TRAINER_GLACIA'],
        species: STALL_SPECIES,
        kind: 'stall',
        cap: 2000,
        cReserve: 0,
        workers: 8,
        seed: 1,
      },
      {
        evaluate,
        now: () => clock,
        buildSets: makeFakeBuildSets(3),
      },
    )

    // Phase 1 evaluated 24 distinct assemblies in Round 1, 6 in Round 2 (getting more games).
    expect(d1GamesPerAssembly.size).toBe(24)
    const d1Counts = [...d1GamesPerAssembly.values()].sort((a, b) => b - a)
    // Top 6 played both Round 1 and Round 2; remaining 18 played only Round 1
    expect(d1Counts[5]!).toBeGreaterThan(d1Counts[6]!)

    // Depth-2 lane evaluated 12 distinct (lead, preserveSlot) configs in Round 1, 4 in Round 2
    expect(d2GamesPerConfig.size).toBe(12)
    const d2Counts = [...d2GamesPerConfig.values()].sort((a, b) => b - a)
    expect(d2Counts[3]!).toBeGreaterThan(d2Counts[4]!)
    expect(result.fights[0]!.depth2.round2Record.games).toBeGreaterThan(0)
  })

  it('(d) ranks Phase 1 assemblies by total wins first, then lower mean remainingFoeHp', async () => {
    let clock = 0
    // Give assembly with all NATURE_MODEST (index 1 for species 0) more wins,
    // and tie-break another assembly by lower remainingFoeHp.
    const evaluate = async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> => {
      const results = jobs.map((job) => {
        const nat0 = job.fight.team[0]!.nature
        const nat1 = job.fight.team[1]!.nature
        // nat0 === NATURE_MODEST (index 1) wins 75%, others win 25%;
        // among NATURE_MODEST, nat1 === NATURE_MODEST (index 1) has lower remainingFoeHp (0.1 vs 0.8)
        const won = nat0 === 'NATURE_MODEST' ? (job.seed / 1000) % 4 !== 0 : (job.seed / 1000) % 4 === 0
        const remainingFoeHp = won ? 0 : nat1 === 'NATURE_MODEST' ? 0.1 : 0.8
        return { won, remainingFoeHp, fitness: won ? 2 : 0.5, seconds: 1 }
      })
      clock += Math.max(...results.map((r) => r.seconds))
      return results
    }

    const result = await runTrial(
      data,
      {
        trainers: ['TRAINER_GLACIA'],
        species: STALL_SPECIES,
        kind: 'stall',
        cap: 1500,
        cReserve: 0,
        workers: 8,
        seed: 1,
      },
      {
        evaluate,
        now: () => clock,
        buildSets: makeFakeBuildSets(2),
      },
    )

    expect(result.sets[0]!.nature).toBe('NATURE_MODEST')
    expect(result.sets[1]!.nature).toBe('NATURE_MODEST')
  })

  it('(e) computes GA generation count from lane budget and stops at deadline', async () => {
    let clock = 0
    const evaluate = async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> => {
      const results = jobs.map((job) => ({
        won: (job.seed / 1000) % 2 === 1,
        remainingFoeHp: 0.4,
        fitness: 1.4,
        seconds: 1,
      }))
      clock += Math.max(...results.map((r) => r.seconds))
      return results
    }

    // With workers=8, gaShare=0.5 -> gaWorkers=4.
    // Phase 0 = 3s. Remaining = 400s. Phase 2 = 240s.
    // laneWorkerSeconds = 240 * 4 = 960. roleMean = 1s -> G = 960 -> floor((960 - 92) / 94) = 9.
    const result = await runTrial(
      data,
      {
        trainers: ['TRAINER_GLACIA'],
        species: STALL_SPECIES,
        kind: 'stall',
        cap: 403,
        cReserve: 0,
        workers: 8,
        seed: 1,
      },
      {
        evaluate,
        now: () => clock,
        buildSets: makeFakeBuildSets(2),
      },
    )

    const gaTimings = result.fights[0]!.phase2Timings
    expect(gaTimings.gaGenerations).toBeLessThanOrEqual(10)
    expect(gaTimings.gaGenerations).toBeGreaterThanOrEqual(1)
    expect(result.timings.totalSeconds).toBeLessThanOrEqual(450)
  })

  it('(f) requires >= 16 games for GA finalist and yields null when none qualify', async () => {
    let clock = 0
    // Tight budget: Phase 0 takes 3s, remaining = 2s -> Phase 2 gets 1.2s,
    // which is too short for any individual to reach 16 games in gen 0.
    const evaluate = async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> => {
      const results = jobs.map(() => ({
        won: true,
        remainingFoeHp: 0,
        fitness: 2,
        seconds: 1,
      }))
      clock += Math.max(...results.map((r) => r.seconds))
      return results
    }

    const result = await runTrial(
      data,
      {
        trainers: ['TRAINER_GLACIA'],
        species: STALL_SPECIES,
        kind: 'stall',
        cap: 5,
        cReserve: 0,
        workers: 8,
        seed: 1,
      },
      {
        evaluate,
        now: () => clock,
        buildSets: makeFakeBuildSets(2),
      },
    )

    expect(result.fights[0]!.ga).toBeNull()
    expect(result.fights[0]!.tsChoice).toBe('depth2')
  })

  it('(g) roleTagsFor maps aliases, checks eligibleRoles, and preserves fallbackRole only on leadHazard/support', () => {
    const sets: PlayerMonSpec[] = GLACIA_STALL.team.map((m) => ({
      species: m.species,
      ability: m.ability,
      item: m.item,
      nature: m.nature,
      evs: m.evs,
      moves: [...m.moves],
      ironPill: m.ironPill,
    }))

    // Replace Rhyperior's moves with pure attacking moves so 'setupSweeper' is NOT eligible
    const rhyperiorIdx = sets.findIndex((s) => s.species === 'SPECIES_RHYPERIOR')
    sets[rhyperiorIdx] = {
      ...sets[rhyperiorIdx]!,
      moves: ['MOVE_EARTHQUAKE', 'MOVE_STONE_EDGE', 'MOVE_MEGAHORN', 'MOVE_ICE_PUNCH'],
    }

    // Give Lickilicky a fallbackRole in a custom fixture copy to verify it is dropped for staller
    const customFixture: PolicyComparisonFixture = {
      ...fixture,
      fights: fixture.fights.map((f) =>
        f.trainer === 'TRAINER_GLACIA' && f.kind === 'stall'
          ? {
              ...f,
              team: f.team.map((m) =>
                m.species === 'SPECIES_LICKILICKY' ? { ...m, fallbackRole: 'attacker' } : m,
              ),
            }
          : f,
      ),
    }

    const tags = roleTagsFor(
      data,
      { trainers: ['TRAINER_GLACIA'], kind: 'stall' },
      sets,
      customFixture,
    )['TRAINER_GLACIA']!

    // Weezing has role: 'lead', fallbackRole: 'staller' -> leadHazard + fallbackRole: 'staller'
    const weezingIdx = sets.findIndex((s) => s.species === 'SPECIES_WEEZING')
    expect(tags[weezingIdx]).toEqual({ role: 'leadHazard', fallbackRole: 'staller' })

    // Rhyperior had 'sweeper' -> 'setupSweeper', but has no boost move -> 'attacker' with no fallbackRole
    expect(tags[rhyperiorIdx]).toEqual({ role: 'attacker' })

    // Lickilicky is 'staller' -> fallbackRole dropped
    const lickilickyIdx = sets.findIndex((s) => s.species === 'SPECIES_LICKILICKY')
    expect(tags[lickilickyIdx]).toEqual({ role: 'staller' })

    // With original moves, Rhyperior 'sweeper' -> 'setupSweeper'
    const origSets: PlayerMonSpec[] = GLACIA_STALL.team.map((m) => ({
      species: m.species,
      ability: m.ability,
      item: m.item,
      nature: m.nature,
      evs: m.evs,
      moves: [...m.moves],
      ironPill: m.ironPill,
    }))
    const origTags = roleTagsFor(
      data,
      { trainers: ['TRAINER_GLACIA'], kind: 'stall' },
      origSets,
    )['TRAINER_GLACIA']!
    expect(origTags[rhyperiorIdx]).toEqual({ role: 'setupSweeper' })
  })

  it('(h) Phase 3 uses only gameSeed(10_000_000, n) seeds and Phases 0-2 never use them', async () => {
    let clock = 0
    const seenSeeds: number[] = []
    const phase3Expected = new Set(Array.from({ length: 40 }, (_, i) => gameSeed(10_000_000, i + 1)))

    const evaluate = async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> => {
      for (const job of jobs) seenSeeds.push(job.seed)
      clock += 1
      return jobs.map((job) => ({
        won: (job.seed / 1000) % 2 === 1,
        remainingFoeHp: 0.3,
        fitness: 1.5,
        seconds: 1,
      }))
    }

    const result = await runTrial(
      data,
      {
        trainers: ['TRAINER_GLACIA'],
        species: STALL_SPECIES,
        kind: 'stall',
        cap: 1500,
        cReserve: 0,
        workers: 8,
        seed: 1,
      },
      {
        evaluate,
        now: () => clock,
        buildSets: makeFakeBuildSets(2),
      },
    )

    const p3Count =
      result.fights[0]!.phase3Timings.gaGames + result.fights[0]!.phase3Timings.depth2Games
    expect(p3Count).toBe(80)
    const phase3Slice = seenSeeds.slice(seenSeeds.length - p3Count)
    const earlierSlice = seenSeeds.slice(0, seenSeeds.length - p3Count)

    for (const s of phase3Slice) expect(phase3Expected.has(s)).toBe(true)
    for (const s of earlierSlice) expect(s).toBeLessThan(10_000_000)
  })

  it('(i) round end starts no game inside last maxSeconds and charges overrun to next round', async () => {
    let clock = 0
    let callCount = 0
    const evaluate = async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> => {
      callCount++
      // Phase 0: 24 jobs in 3 batches of 8. Make depth1 maxSeconds = 5s (one game takes 5s, others 1s).
      const results = jobs.map((job, idx) => {
        let seconds = 1
        if (callCount <= 3 && job.player.kind === 'expectimax' && job.player.options.depth === 1) {
          seconds = idx === 0 ? 5 : 1
        } else if (callCount === 4) {
          // First batch of Phase 1 Round 1 overruns by 4s!
          seconds = 9
        }
        return {
          won: true,
          remainingFoeHp: 0,
          fitness: 2,
          seconds,
        }
      })
      clock += Math.max(...results.map((r) => r.seconds))
      return results
    }

    // Phase 0 takes 3 batches: depth1 batch takes 5s, others 1s -> Phase 0 = 7s (say).
    // Give cap = 47s -> remaining = 40s -> Phase 1 = 12s (6s per round).
    // Round 1 starts at 7s, target end = 13s.
    // Batch 1 starts at 7s (13 - 7 = 6s >= maxSeconds 5s), takes 9s -> clock = 16s (overrun 3s!).
    // Round 1 stops immediately (16 >= 13 - 5), Round 2 starts at 16s with target end 19s (remaining = 3s < 5s) -> 0 games!
    const result = await runTrial(
      data,
      {
        trainers: ['TRAINER_GLACIA'],
        species: STALL_SPECIES,
        kind: 'stall',
        cap: 47,
        cReserve: 0,
        workers: 8,
        seed: 1,
      },
      {
        evaluate,
        now: () => clock,
        buildSets: makeFakeBuildSets(2),
      },
    )

    expect(result.phase0Costs['TRAINER_GLACIA']!.depth1.maxSeconds).toBe(5)
    expect(result.timings.phase1Seconds).toBeGreaterThanOrEqual(9)
  })

  it('(k) chooseFinalist and wilson95 match the statistical gate', () => {
    expect(chooseFinalist({ wins: 30, games: 40 }, { wins: 37, games: 40 })).toBe('ga')
    expect(chooseFinalist({ wins: 20, games: 40 }, { wins: 28, games: 40 })).toBe('depth2')
    expect(chooseFinalist({ wins: 2, games: 40 }, { wins: 9, games: 40 })).toBe('ga')
    expect(chooseFinalist(null, { wins: 10, games: 40 })).toBe('depth2')
    expect(chooseFinalist({ wins: 25, games: 40 }, { wins: 25, games: 40 })).toBe('ga')

    const [lo, hi] = wilson95(11, 40)
    expect(lo).toBeCloseTo(0.16, 1)
    expect(hi).toBeCloseTo(0.43, 1)
    expect(lo).toBeGreaterThan(0.15)
    expect(hi).toBeLessThan(0.44)
  })

  it('(j) writeTrialOutput writes result.json and genomes/<trainer>-<kind>-seed1.json', async () => {
    let clock = 0
    const evaluate = async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> => {
      clock += 1
      return jobs.map((job) => ({
        won: (job.seed / 1000) % 2 === 1,
        remainingFoeHp: 0.2,
        fitness: 1.6,
        seconds: 1,
      }))
    }

    const result = await runTrial(
      data,
      {
        trainers: ['TRAINER_GLACIA'],
        species: STALL_SPECIES,
        kind: 'stall',
        cap: 1500,
        cReserve: 0,
        workers: 8,
        seed: 1,
      },
      {
        evaluate,
        now: () => clock,
        buildSets: makeFakeBuildSets(2),
      },
    )

    const tmp = mkdtempSync(resolve(tmpdir(), 'tre-trial-'))
    try {
      writeTrialOutput(result, tmp, fs)
      const writtenResult = JSON.parse(readFileSync(resolve(tmp, 'result.json'), 'utf8'))
      expect(writtenResult.inputs.kind).toBe('stall')
      expect(writtenResult.sets.length).toBe(6)

      if (result.fights[0]!.ga) {
        const genomeJson = JSON.parse(
          readFileSync(resolve(tmp, 'genomes/TRAINER_GLACIA-stall-seed1.json'), 'utf8'),
        )
        expect(genomeJson.best.genome.members.length).toBe(6)
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('(1) ranks a mid-pass round on the first m completed passes, not total wins', async () => {
    const ROUND_END = 4
    let clock = 0
    let plays = 0

    const evaluate = async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> => {
      return jobs.map(() => {
        const play = plays++
        // Play 0: candidate 0 loses pass 0. Play 1: candidate 1 wins pass 0.
        // Play 2: candidate 0 wins pass 1, after which the clock hits the round
        // end, so candidate 1 never starts pass 1.
        let won = true
        let remainingFoeHp = 0
        if (play === 0) {
          won = false
          remainingFoeHp = 1
        } else if (play === 1) {
          remainingFoeHp = 1
        }
        clock += 1
        if (play === 2) clock = ROUND_END
        return { won, remainingFoeHp, fitness: won ? 2 : 0.5, seconds: 1 }
      })
    }

    const round = await runHalvingRound({
      candidates: [0, 1],
      roundEnd: ROUND_END,
      workers: 1,
      fights: [
        {
          trainer: 'FAKE',
          meanSeconds: 1,
          maxSeconds: 1,
          makeJob: (candidate: number, seed: number): TrialGameJob => ({
            fight: { trainer: `CANDIDATE_${candidate}`, kind: 'stall', lead: 0, team: [] },
            player: { kind: 'expectimax', options: DEFAULT_EXPECTIMAX, lead: 0 },
            seed,
          }),
        },
      ],
      seedCounts: new Map<number, number[]>(),
      keepCount: 2,
      now: () => clock,
      evaluate,
    })

    const cand0 = round.ranked.find((r) => r.item === 0)!
    const cand1 = round.ranked.find((r) => r.item === 1)!
    // Candidate 0 played two passes but won only the second one; candidate 1
    // completed one pass and won it. Both have one total win.
    expect(cand0.passesCompleted).toBe(2)
    expect(cand1.passesCompleted).toBe(1)
    expect(cand0.wins).toBe(1)
    expect(cand1.wins).toBe(1)
    // m = 1, so the round is decided on pass 0: candidate 1 won it, candidate 0
    // lost it. Ranking on total wins instead would tie them and let the mean HP
    // tie-break put candidate 0 first.
    expect(round.ranked[0]!.item).toBe(1)
  })

  it('(2) pools Phase 3: every GA game runs before depth 2, and a cheaper job still runs after a dearer one is skipped', async () => {
    const GA_MAX = 1
    const DEAR_DEPTH2 = 60
    const CHEAP_DEPTH2 = 10
    const PHASE3_TARGET = 110 // 80s of GA games leave 30s
    let clock = 0
    const submissions: {
      trainer: string
      kind: 'ga' | 'depth2'
      start: number
      maxSeconds: number
    }[] = []

    const kindAndMax = (job: TrialGameJob): { kind: 'ga' | 'depth2'; maxSeconds: number } => {
      if (job.player.kind === 'role') return { kind: 'ga', maxSeconds: GA_MAX }
      return {
        kind: 'depth2',
        maxSeconds: job.fight.trainer === 'TRAINER_FAKE_0' ? DEAR_DEPTH2 : CHEAP_DEPTH2,
      }
    }

    const evaluate = async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> => {
      return jobs.map((job) => {
        const { kind, maxSeconds } = kindAndMax(job)
        submissions.push({ trainer: job.fight.trainer, kind, start: clock, maxSeconds })
        clock += maxSeconds
        return { won: true, remainingFoeHp: 0, fitness: 2, seconds: maxSeconds }
      })
    }

    const genome: Genome = {
      members: [],
      lead: 0,
      purposeOrder: [...DEFAULT_TEAM_GENES.purposeOrder],
      purposeFlags: { ...DEFAULT_TEAM_GENES.purposeFlags },
      switchInSafety: DEFAULT_TEAM_GENES.switchInSafety,
      otherMoveKoRisk: DEFAULT_TEAM_GENES.otherMoveKoRisk,
    }

    const plans: Phase3FightPlan[] = [0, 1].map((f) => ({
      trainer: `TRAINER_FAKE_${f}`,
      sets: [],
      items: [],
      tags: [],
      ga: {
        genome,
        generationsRun: 1,
        gamesPlayed: 1,
        phase2Record: { wins: 0, games: 0 },
        record: { wins: 0, games: 0 },
      },
      depth2: {
        lead: 0,
        preserveSlot: null,
        preserveWeight: 0,
        options: { ...DEFAULT_EXPECTIMAX, depth: 2 },
        round2Record: { wins: 0, games: 0 },
        record: { wins: 0, games: 0 },
      },
      roleMaxSeconds: GA_MAX,
      depth2MaxSeconds: f === 0 ? DEAR_DEPTH2 : CHEAP_DEPTH2,
    }))

    const result = await runPooledPhase3({
      kind: 'stall',
      fights: plans,
      workers: 1,
      phase3EndTarget: PHASE3_TARGET,
      now: () => clock,
      evaluate,
    })

    const gaSubs = submissions.filter((s) => s.kind === 'ga')
    const depth2Subs = submissions.filter((s) => s.kind === 'depth2')

    // All 40 games of both GA finalists fill the first 80s, before any depth-2
    // game is even considered.
    expect(gaSubs.length).toBe(80)
    expect(submissions.slice(0, gaSubs.length).every((s) => s.kind === 'ga')).toBe(true)
    expect(submissions.findIndex((s) => s.kind === 'depth2')).toBe(gaSubs.length)

    // With 30s left, the dear fight's 60s depth-2 game is skipped, but the
    // cheap fight's 10s game at the same n still runs: the scan continues past
    // the skipped job. A `break` there would stop the whole phase.
    expect(depth2Subs.length).toBe(3)
    expect(depth2Subs.some((s) => s.trainer === 'TRAINER_FAKE_0')).toBe(false)
    expect(depth2Subs.map((s) => s.trainer)).toEqual([
      'TRAINER_FAKE_1',
      'TRAINER_FAKE_1',
      'TRAINER_FAKE_1',
    ])
    expect(depth2Subs.map((s) => s.start)).toEqual([80, 90, 100])

    expect(result.records.map((r) => r.depth2.games)).toEqual([0, 3])
    expect(result.records.map((r) => r.ga!.games)).toEqual([40, 40])
    expect(result.secondsByFight).toEqual([40, 70])
  })

  it('(3) chooseFinalist gates the 0.20 rate clause on 20 games each', () => {
    expect(chooseFinalist({ wins: 30, games: 40 }, { wins: 1, games: 1 })).toBe('ga')
    expect(chooseFinalist({ wins: 30, games: 40 }, { wins: 0, games: 0 })).toBe('ga')
    expect(chooseFinalist({ wins: 10, games: 20 }, { wins: 14, games: 20 })).toBe('depth2')
    // Exactly 20 games on both sides clears the sample floor.
    expect(chooseFinalist({ wins: 30, games: 40 }, { wins: 20, games: 20 })).toBe('depth2')
    // Same rate lead but only 19 games -> below the floor, so GA wins.
    expect(chooseFinalist({ wins: 30, games: 40 }, { wins: 19, games: 19 })).toBe('ga')

    // Existing (k) cases still hold.
    expect(chooseFinalist({ wins: 30, games: 40 }, { wins: 37, games: 40 })).toBe('ga')
    expect(chooseFinalist({ wins: 20, games: 40 }, { wins: 28, games: 40 })).toBe('depth2')
    expect(chooseFinalist({ wins: 2, games: 40 }, { wins: 9, games: 40 })).toBe('ga')
    expect(chooseFinalist(null, { wins: 10, games: 40 })).toBe('depth2')
    expect(chooseFinalist({ wins: 25, games: 40 }, { wins: 25, games: 40 })).toBe('ga')
  })

  it('(4) the GA finalist keeps its Phase 2 record separate from the Phase 3 record', async () => {
    let clock = 0
    const evaluate = async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> => {
      const results = jobs.map((job) => ({
        won: (job.seed / 1000) % 2 === 1,
        remainingFoeHp: 0.2,
        fitness: 1.6,
        seconds: 1,
      }))
      clock += Math.max(...results.map((r) => r.seconds))
      return results
    }

    const result = await runTrial(
      data,
      {
        trainers: ['TRAINER_GLACIA'],
        species: STALL_SPECIES,
        kind: 'stall',
        cap: 1500,
        cReserve: 0,
        workers: 8,
        seed: 1,
      },
      {
        evaluate,
        now: () => clock,
        buildSets: makeFakeBuildSets(2),
      },
    )

    const ga = result.fights[0]!.ga
    expect(ga).not.toBeNull()
    // The selected individual cleared the 16-game finalist floor in Phase 2.
    expect(ga!.phase2Record.games).toBeGreaterThanOrEqual(16)
    expect(ga!.phase2Record.wins).toBeLessThanOrEqual(ga!.phase2Record.games)
    // `record` stays the Phase 3 confirmation record.
    expect(ga!.record.games).toBe(result.fights[0]!.phase3Timings.gaGames)
    expect(ga!.record.games).toBeGreaterThan(0)
    expect(ga!.record.games).not.toBe(ga!.phase2Record.games)
  })

  it('(5) the lead-choice foe table scores the per-fight item, not a null item', async () => {
    const itemForFight = (f: number): string =>
      f % 2 === 0 ? 'ITEM_LEFTOVERS' : 'ITEM_CHOICE_BAND'

    const buildSetsWithFightItems = (
      _data: typeof data,
      trainers: readonly string[],
      speciesIds: readonly string[],
      requestedK = 3,
    ): BuildUnitSetsResult => {
      const count = Math.min(3, requestedK)
      const sets: PlayerMonSpec[][] = []
      const itemsPerFight: string[][][] = []
      const unitScores: number[][] = []
      for (let s = 0; s < speciesIds.length; s++) {
        const sp = speciesIds[s]!
        const tmpl = GLACIA_STALL.team.find((m) => m.species === sp) ?? GLACIA_STALL.team[0]!
        const sSets: PlayerMonSpec[] = []
        const sItems: string[][] = []
        const sScores: number[] = []
        for (let i = 0; i < count; i++) {
          sSets.push({
            species: sp,
            ability: tmpl.ability,
            item: null, // the buggy path scored this null item
            nature: tmpl.nature,
            evs: tmpl.evs,
            moves: [...tmpl.moves],
            ironPill: tmpl.ironPill,
          })
          sItems.push(trainers.map((_, f) => itemForFight(f)))
          sScores.push(100 - i)
        }
        sets.push(sSets)
        itemsPerFight.push(sItems)
        unitScores.push(sScores)
      }
      return { sets, itemsPerFight, unitScores }
    }

    let clock = 0
    const evaluate = async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> => {
      clock += 1
      return jobs.map(() => ({ won: true, remainingFoeHp: 0, fitness: 2, seconds: 1 }))
    }

    const spy = vi.spyOn(setBuilderModule, 'scoreFoesForSpec')
    try {
      await runTrial(
        data,
        {
          trainers: ['TRAINER_SIDNEY', 'TRAINER_PHOEBE'],
          species: STALL_SPECIES,
          kind: 'stall',
          cap: 120,
          cReserve: 0,
          workers: 8,
          seed: 1,
        },
        { evaluate, now: () => clock, buildSets: buildSetsWithFightItems },
      )

      const itemsByTrainer = new Map<string, Set<string | null>>()
      for (const call of spy.mock.calls) {
        const trainer = call[1]
        const spec = call[2]
        let seen = itemsByTrainer.get(trainer)
        if (!seen) {
          seen = new Set()
          itemsByTrainer.set(trainer, seen)
        }
        seen.add(spec.item ?? null)
      }

      expect(itemsByTrainer.get('TRAINER_SIDNEY')).toEqual(new Set(['ITEM_LEFTOVERS']))
      expect(itemsByTrainer.get('TRAINER_PHOEBE')).toEqual(new Set(['ITEM_CHOICE_BAND']))
      for (const items of itemsByTrainer.values()) expect(items.has(null)).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })
})
