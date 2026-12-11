/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData } from './driver/loadSimData'
import type { PolicyComparisonFixture } from './driver/policyComparison'
import type { BuildUnitSetsResult } from './driver/setBuilder'
import {
  roleTagsFor,
  runTrial,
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
const FIXED_KEY = 'TRAINER_GLACIA-stall'

/** The fixture entry's `PlayerMonSpec` fields, in entry order. */
const EXPECTED_SPECS: PlayerMonSpec[] = GLACIA_STALL.team.map((m) => ({
  species: m.species,
  ability: m.ability,
  item: m.item,
  nature: m.nature,
  evs: m.evs,
  moves: m.moves,
  ironPill: m.ironPill,
}))

/** Fake set builder for the normal (attack) path, K sets per species. */
function makeFakeBuildSets(k = 3) {
  return (
    _data: typeof data,
    trainers: readonly string[],
    speciesIds: readonly string[],
    requestedK = k,
  ): BuildUnitSetsResult => {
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

interface FakeEvaluatorOptions {
  /** Seconds for the Phase 0 role batch (the first evaluate call). Every other
   * game is free, so the clock freezes after Phase 0 and the GA deadline never
   * cuts a generation short. */
  rolePhase0Seconds?: number
}

function makeEvaluator(options: FakeEvaluatorOptions = {}) {
  let clock = 0
  let call = 0
  const jobsSeen: TrialGameJob[] = []
  const evaluate = async (jobs: TrialGameJob[]): Promise<TrialGameResult[]> => {
    const callIndex = call++
    jobsSeen.push(...jobs)
    const results = jobs.map((job) => {
      let seconds = 0
      if (job.player.kind === 'role' && callIndex === 0) {
        seconds = options.rolePhase0Seconds ?? 0
      }
      return {
        won: (job.seed / 1000) % 2 === 1,
        remainingFoeHp: 0.4,
        fitness: 1.4,
        seconds,
      }
    })
    clock += Math.max(0, ...results.map((r) => r.seconds))
    return results
  }
  return { evaluate, now: () => clock, jobsSeen }
}

function baseInputs(overrides: Partial<TrialInputs> = {}): TrialInputs {
  return {
    trainers: ['TRAINER_GLACIA'],
    species: STALL_SPECIES,
    kind: 'stall',
    cap: 500,
    cReserve: 0,
    workers: 8,
    seed: 1,
    ...overrides,
  }
}

/** Phase 2's GA lane uses gaWorkers = round(gaShare * workers) = 4 at 8/0.5. */
const GA_WORKERS = 4

describe('tfk: fixed-team trial stall unit', () => {
  it('(a) skips the set builder and plays the fixture entry order field for field', async () => {
    let buildCalls = 0
    const fake = makeEvaluator()
    const result = await runTrial(
      data,
      baseInputs({ fixedTeam: FIXED_KEY }),
      {
        evaluate: fake.evaluate,
        now: fake.now,
        buildSets: () => {
          buildCalls++
          throw new Error('buildSets must not run for a fixed team')
        },
      },
    )

    expect(buildCalls).toBe(0)
    expect(result.userAuthoredSets).toBe(true)
    expect(result.sets.map((s) => s.species)).toEqual(STALL_SPECIES)
    expect(result.sets).toEqual(EXPECTED_SPECS)
    // ironPill lives on Lickilicky (slot 0) and Blissey (slot 3).
    expect(result.sets[0]!.ironPill).toBe(true)
    expect(result.sets[3]!.ironPill).toBe(true)
    // Phase 0's opening role game uses the entry's lead, not a re-ranked one.
    const firstRole = fake.jobsSeen.find((job) => job.player.kind === 'role')!
    expect(firstRole.fight.lead).toBe(GLACIA_STALL.lead)
  })

  it('(b) throws when the species order differs from the fixture entry', async () => {
    const reversed = [...STALL_SPECIES].reverse()
    const fake = makeEvaluator()
    await expect(
      runTrial(
        data,
        baseInputs({ species: reversed, fixedTeam: FIXED_KEY }),
        { evaluate: fake.evaluate, now: fake.now },
      ),
    ).rejects.toThrow(/fixed team order/)
  })

  it('(c) has no depth-1 Phase 0 games, no Phase 1, and a 0/90/10 split', async () => {
    const fake = makeEvaluator()
    const result = await runTrial(
      data,
      baseInputs({ fixedTeam: FIXED_KEY }),
      { evaluate: fake.evaluate, now: fake.now },
    )

    const depth1 = fake.jobsSeen.filter(
      (job) => job.player.kind === 'expectimax' && job.player.options.depth === 1,
    )
    expect(depth1.length).toBe(0)

    expect(result.timings.phase1Seconds).toBe(0)
    expect(result.timings.phase1Passes).toEqual([0, 0])
    expect(result.timings.phase1BudgetSeconds).toBe(0)

    const remaining =
      result.timings.tsBudgetSeconds -
      result.timings.setBuildSeconds -
      result.timings.phase0Seconds
    expect(result.timings.phase2BudgetSeconds).toBeCloseTo(0.9 * remaining, 6)
    expect(result.timings.phase3BudgetSeconds).toBeCloseTo(0.1 * remaining, 6)

    // Both Phase 2 lanes ran: the GA lane recorded games and the depth-2 lane
    // reached a round-2 finalist.
    expect(result.fights[0]!.phase2Timings.gaGames).toBeGreaterThan(0)
    expect(result.fights[0]!.depth2.round2Record.games).toBeGreaterThan(0)
  })

  it('(d) sizes an uncapped fixed-team run from the budget, past 10 generations', async () => {
    const fake = makeEvaluator({ rolePhase0Seconds: 1 })
    const result = await runTrial(
      data,
      baseInputs({ fixedTeam: FIXED_KEY, cap: 500 }),
      { evaluate: fake.evaluate, now: fake.now },
    )

    const G = result.timings.phase2BudgetSeconds * GA_WORKERS
    const expected = Math.max(0, Math.floor((G - 92) / 94))
    expect(expected).toBeGreaterThan(10)
    // runRoleGaAsync always runs generation 0, then `expected` more.
    expect(result.fights[0]!.phase2Timings.gaGenerations).toBe(expected + 1)
  })

  it('(e) explicit gaMaxGenerations caps a fixed-team run', async () => {
    const fake = makeEvaluator({ rolePhase0Seconds: 1 })
    const result = await runTrial(
      data,
      baseInputs({ fixedTeam: FIXED_KEY, cap: 500, gaMaxGenerations: 3 }),
      { evaluate: fake.evaluate, now: fake.now },
    )
    expect(result.fights[0]!.phase2Timings.gaGenerations).toBe(4)
  })

  it('(f) normal run caps at 10 when no gaMaxGenerations is given', async () => {
    const fake = makeEvaluator({ rolePhase0Seconds: 1 })
    const result = await runTrial(data, baseInputs({ cap: 1000 }), {
      evaluate: fake.evaluate,
      now: fake.now,
      buildSets: makeFakeBuildSets(3),
    })
    expect(result.userAuthoredSets).toBe(false)
    expect(result.fights[0]!.phase2Timings.gaGenerations).toBe(11)
  })

  it('(g) gaMaxGenerations = 12 lets a normal run past 10 generations', async () => {
    const fake = makeEvaluator({ rolePhase0Seconds: 1 })
    const result = await runTrial(data, baseInputs({ cap: 1000, gaMaxGenerations: 12 }), {
      evaluate: fake.evaluate,
      now: fake.now,
      buildSets: makeFakeBuildSets(3),
    })
    // Budget affords 24; the explicit cap holds it to 12 (+ generation 0).
    expect(result.fights[0]!.phase2Timings.gaGenerations).toBe(13)
  })

  it('(h) an uncapped fixed-team run with a zero role mean runs generation 0 only', async () => {
    const fake = makeEvaluator() // every game takes 0s, so roleMean is 0
    const result = await runTrial(
      data,
      baseInputs({ fixedTeam: FIXED_KEY }),
      { evaluate: fake.evaluate, now: fake.now },
    )
    expect(result.fights[0]!.phase2Timings.gaGenerations).toBe(1)
  })

  it('(i) roles come from roleTagsFor, so the entry tag lead becomes leadHazard', async () => {
    const fake = makeEvaluator()
    const result = await runTrial(
      data,
      baseInputs({ fixedTeam: FIXED_KEY }),
      { evaluate: fake.evaluate, now: fake.now },
    )

    const weezing = result.sets.findIndex((s) => s.species === 'SPECIES_WEEZING')
    expect(result.roles['TRAINER_GLACIA']![weezing]).toEqual({
      role: 'leadHazard',
      fallbackRole: 'staller',
    })
    expect(result.roles['TRAINER_GLACIA']).toEqual(
      roleTagsFor(
        data,
        { trainers: ['TRAINER_GLACIA'], kind: 'stall' },
        result.sets,
      )['TRAINER_GLACIA'],
    )
  })
})
