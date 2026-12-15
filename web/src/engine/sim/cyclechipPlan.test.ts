/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { aiDamageRolls } from './ai/aiCalcDamage'
import { diffSnapshot, type CSnapshot } from '../../../../tools/c-engine/ts/bridge'
import { baseSpeciesLookup, sessionFromSnapshot } from './driver/cEngineBridge'
import { legalChoices } from './driver/expectimax'
import { loadSimData } from './driver/loadSimData'
import type { PolicyTraceEntry } from './driver/policyBattle'
import {
  buildFightSetup,
  type PolicyComparisonFight,
  type PolicyComparisonFixture,
} from './driver/policyComparison'
import { decodeGenome, type Genome } from './driver/roleGa'
import { highestRoll, moveIdOf } from './driver/rolePolicy'
import {
  aiDamageDepsFor,
  beginTurn,
  cloneSession,
  firstLiveReplacement,
  type BattleSession,
} from './driver/session'
import {
  CHIP_K,
  CHIP_TURN_CAP,
  chipCandidates,
  chipOrders,
  chipReplacement,
  compareChipScore,
  createTeamLayer,
  livingFoeSlots,
  scoreBaseline,
  scoreOrder,
  sweepRaces,
  sweepValue,
  winConditionSlot,
  worstFoeAction,
  type ChipScore,
  type RolloutEnd,
  type RolloutStop,
  type TeamGenes,
} from './driver/teamLayer'

const REPO = resolve(import.meta.dirname, '../../../../')
const FIXTURE_DIR = resolve(REPO, 'tools/c-engine/fixtures/trial-attack')

type TrialSnapshot = CSnapshot & {
  meta: { fight: number; seed: number; turn: number; trainer: string }
}

function readSnapshot(name: string): TrialSnapshot {
  return JSON.parse(readFileSync(resolve(FIXTURE_DIR, `${name}.json`), 'utf8')) as TrialSnapshot
}

const data = loadSimData()
const baseSpecies = baseSpeciesLookup(data)
const fixture = JSON.parse(
  readFileSync(resolve(FIXTURE_DIR, 'fights.json'), 'utf8'),
) as PolicyComparisonFixture

function decodedGenomeFor(trainer: string): ReturnType<typeof decodeGenome> {
  const raw = JSON.parse(
    readFileSync(resolve(FIXTURE_DIR, `${trainer}-attack-seed1.json`), 'utf8'),
  ) as { best: { genome: Genome } }
  return decodeGenome(raw.best.genome)
}

function positionFromSnapshot(name: string): {
  session: BattleSession
  genes: TeamGenes
  fight: PolicyComparisonFight
} {
  const snap = readSnapshot(name)
  const fight = fixture.fights[snap.meta.fight]!
  const setup = buildFightSetup(data, fight)
  const session = sessionFromSnapshot(setup, snap, {
    seed: snap.meta.seed,
    leadIndex: fight.lead,
    baseSpecies,
  })
  return { session, genes: decodedGenomeFor(fight.trainer).genes, fight }
}

const POSITIONS = [
  { name: 'f4_ga_g003_t3', foeSpecies: 'SPECIES_ZACIAN_CROWNED_SWORD' },
  { name: 'f3_ga_g004_t2', foeSpecies: 'SPECIES_RAYQUAZA' },
  { name: 'f3_ga_g001_t3', foeSpecies: 'SPECIES_RAYQUAZA' },
  { name: 'f2_ga_g001_t7', foeSpecies: 'SPECIES_ARTICUNO_EX' },
] as const

function livingSlots(session: BattleSession): number[] {
  const slots: number[] = []
  session.state.sides[0].party.forEach((mon, slot) => {
    if (mon && mon.speciesId !== null && mon.hp > 0) slots.push(slot)
  })
  return slots
}

function foeSlotsWithoutThreat(session: BattleSession): number[] {
  const threat = session.state.battlers[1]?.partyIndex
  const slots: number[] = []
  session.state.sides[1].party.forEach((mon, foeIdx) => {
    if (mon && mon.speciesId !== null && mon.hp > 0 && foeIdx !== threat) slots.push(foeIdx)
  })
  return slots
}

describe('chip1: win-condition scoring and the inert chip option', () => {
  // 1. The snapshot round trip and the threat species for each position.
  for (const position of POSITIONS) {
    it(`${position.name}: snapshot round trip is clean and the threat is active`, () => {
      const snap = readSnapshot(position.name)
      const { session } = positionFromSnapshot(position.name)
      expect(diffSnapshot(session.state, snap, undefined, baseSpecies)).toEqual([])
      expect(session.state.battlers[1]!.mon.speciesId).toBe(position.foeSpecies)
    })
  }

  // 2. winConditionSlot returns a living slot with the most sweep wins.
  for (const position of POSITIONS) {
    it(`${position.name}: winConditionSlot is a living slot with the maximum wins`, () => {
      const { session, genes } = positionFromSnapshot(position.name)
      const foeSlots = foeSlotsWithoutThreat(session)
      const living = livingSlots(session)
      const winner = winConditionSlot(session, genes)
      expect(winner).not.toBeNull()
      expect(living).toContain(winner!)
      const bestWins = Math.max(...living.map((slot) => sweepValue(session, slot, foeSlots).wins))
      expect(sweepValue(session, winner!, foeSlots).wins).toBe(bestWins)
    })
  }

  // 3. A fainted slot scores zero and winConditionSlot never picks it.
  for (const position of POSITIONS) {
    it(`${position.name}: a fainted slot scores zero and is never the win condition`, () => {
      const { session, genes } = positionFromSnapshot(position.name)
      const slot = livingSlots(session)[0]!
      session.state.sides[0].party[slot] = { ...session.state.sides[0].party[slot]!, hp: 0 }
      expect(sweepValue(session, slot, foeSlotsWithoutThreat(session))).toEqual({
        slot,
        wins: 0,
        hpAfter: 0,
      })
      expect(winConditionSlot(session, genes)).not.toBe(slot)
    })
  }

  // 4. The threat is excluded from the foe slots winConditionSlot scores.
  it('P1: sweepValue over foeSlots excluding the threat matches winConditionSlot', () => {
    const { session, genes } = positionFromSnapshot('f4_ga_g003_t3')
    const foeSlots = foeSlotsWithoutThreat(session)
    expect(foeSlots).not.toContain(session.state.battlers[1]!.partyIndex)
    const priority = (slot: number): number => genes.sacrificePriority[slot] ?? slot
    const values = livingSlots(session).map((slot) => sweepValue(session, slot, foeSlots))
    const expected = [...values].sort((a, b) => {
      if (a.wins !== b.wins) return b.wins - a.wins
      if (a.hpAfter !== b.hpAfter) return b.hpAfter - a.hpAfter
      const pa = priority(a.slot)
      const pb = priority(b.slot)
      if (pa !== pb) return pb - pa
      return a.slot - b.slot
    })[0]!
    expect(winConditionSlot(session, genes)).toBe(expected.slot)
    for (const value of values) {
      expect(sweepValue(session, value.slot, foeSlots)).toEqual(value)
    }
  })

  // 5. Purity: winConditionSlot does not mutate the session state.
  for (const position of POSITIONS) {
    it(`${position.name}: winConditionSlot leaves the state unchanged`, () => {
      const { session, genes } = positionFromSnapshot(position.name)
      const { rng: _rng, ...stateBefore } = session.state
      const snapshotBefore = structuredClone(stateBefore)
      winConditionSlot(session, genes)
      const { rng: _rngAfter, ...stateAfter } = session.state
      expect(stateAfter).toEqual(snapshotBefore)
    })
  }

  // 6. The chip option is inert today.
  it('P1: chip: true chooses the same policy and trace as chip omitted', () => {
    const first = positionFromSnapshot('f4_ga_g003_t3')
    const second = positionFromSnapshot('f4_ga_g003_t3')
    const decoded = decodedGenomeFor(first.fight.trainer)
    const snap = readSnapshot('f4_ga_g003_t3')
    const withChip = createTeamLayer({
      roles: decoded.roles,
      roleParams: decoded.roleParams,
      genes: decoded.genes,
      chip: true,
    })
    const withoutChip = createTeamLayer({
      roles: decoded.roles,
      roleParams: decoded.roleParams,
      genes: decoded.genes,
    })
    beginTurn(first.session)
    beginTurn(second.session)
    const traceWithChip: PolicyTraceEntry[] = []
    const traceWithoutChip: PolicyTraceEntry[] = []
    const choiceWithChip = withChip.policy(first.session, snap.meta.turn, traceWithChip)
    const choiceWithoutChip = withoutChip.policy(second.session, snap.meta.turn, traceWithoutChip)
    expect(choiceWithChip).toEqual(choiceWithoutChip)
    expect(traceWithChip).toEqual(traceWithoutChip)
  })

  // Report tables for REPORT.md.
  it('prints the per-position chip-plan tables', () => {
    for (const position of POSITIONS) {
      const { session, genes } = positionFromSnapshot(position.name)
      const foeSlots = foeSlotsWithoutThreat(session)
      const threat = session.state.battlers[1]!
      console.log(
        `\n### ${position.name} — threat foe ${threat.partyIndex} ${threat.mon.speciesId} (hp ${threat.mon.hp})`,
      )
      console.log('| our slot | species | current HP | wins | hpAfter | races |')
      console.log('|---|---|---|---|---|---|')
      for (const slot of livingSlots(session)) {
        const mon = session.state.sides[0].party[slot]!
        const value = sweepValue(session, slot, foeSlots)
        const races = sweepRaces(session, slot, foeSlots)
          .map(
            (race) =>
              `foe ${race.foeIdx} ${race.foeSpeciesId}: ourHits=${race.ourHits} theirHits=${race.theirHits} movedFirst=${race.movedFirst} won=${race.won}`,
          )
          .join('; ')
        console.log(
          `| ${slot} | ${mon.speciesId} | ${mon.hp}/${mon.maxHp} | ${value.wins} | ${value.hpAfter.toFixed(4)} | ${races} |`,
        )
      }
      console.log(`winConditionSlot: ${winConditionSlot(session, genes)}`)
    }
  })
})

const WIN_CON_PINS: Record<string, number> = {
  f4_ga_g003_t3: 0,
  f3_ga_g004_t2: 1,
  f3_ga_g001_t3: 1,
  f2_ga_g001_t7: 2,
}

const VALID_STOPS: ReadonlySet<RolloutStop> = new Set([
  'threatFainted',
  'winConFainted',
  'threatLeft',
  'turnCap',
  'battleEnd',
])

interface CachedPositionResult {
  name: string
  threatIdx: number
  threatSpecies: string
  winCon: number
  candidates: number[]
  orders: {
    order: number[]
    result: NonNullable<ReturnType<typeof scoreOrder>>
  }[]
  baseline: ReturnType<typeof scoreBaseline>
  wallMs: number
}

const positionCache = new Map<string, CachedPositionResult>()

function getCachedPosition(name: string): CachedPositionResult {
  const existing = positionCache.get(name)
  if (existing) return existing

  const { session, genes, fight } = positionFromSnapshot(name)
  const decoded = decodedGenomeFor(fight.trainer)
  const threat = session.state.battlers[1]!
  const winCon = winConditionSlot(session, genes)!
  const candidates = chipCandidates(session, genes, winCon)
  const ordersList = chipOrders(candidates)

  const t0 = performance.now()
  const orders: CachedPositionResult['orders'] = []
  for (const order of ordersList) {
    const result = scoreOrder(session, order, winCon, decoded.roles, decoded.roleParams)
    if (result) orders.push({ order, result })
  }
  const baseline = scoreBaseline(session, decoded.roles, decoded.roleParams, genes, winCon)
  const wallMs = performance.now() - t0

  const entry: CachedPositionResult = {
    name,
    threatIdx: threat.partyIndex,
    threatSpecies: threat.mon.speciesId ?? '',
    winCon,
    candidates,
    orders,
    baseline,
    wallMs,
  }
  positionCache.set(name, entry)
  return entry
}

function formatScore(s: ChipScore): string {
  return `[${s[0]}, ${s[1]}, ${s[2].toFixed(3)}, ${s[3]}, ${s[4].toFixed(3)}]`
}

describe('chip2: chip candidates, rollouts and order scoring', () => {
  // 1. Section 0 fixes & win-condition pins.
  for (const position of POSITIONS) {
    it(`${position.name}: winConditionSlot matches pin and livingFoeSlots(false) excludes active`, () => {
      const { session, genes } = positionFromSnapshot(position.name)
      expect(winConditionSlot(session, genes)).toBe(WIN_CON_PINS[position.name])
      const foeSlots = livingFoeSlots(session.state, false)
      expect(foeSlots).not.toContain(session.state.battlers[1]!.partyIndex)
    })
  }

  it('Section 0 race pins: P1 Starmie-Mega loses to Kartana-Fallen and P2 Scyther-Mega loses to Koraidon', () => {
    const p1 = positionFromSnapshot('f4_ga_g003_t3')
    const p1StarmieKartana = sweepRaces(p1.session, 2, [4])[0]!
    expect(p1StarmieKartana.ourHits).toBe(2)
    expect(p1StarmieKartana.won).toBe(false)

    const p2 = positionFromSnapshot('f3_ga_g004_t2')
    const p2ScytherKoraidon = sweepRaces(p2.session, 4, [4])[0]!
    expect(p2ScytherKoraidon.movedFirst).toBe(false)
    expect(p2ScytherKoraidon.won).toBe(false)
  })

  // 2. Candidates & permutations.
  for (const position of POSITIONS) {
    it(`${position.name}: chipCandidates excludes winCon, is living, and matches recomputed sort`, () => {
      const { session, genes } = positionFromSnapshot(position.name)
      const winCon = winConditionSlot(session, genes)!
      const living = livingSlots(session)
      const candidates = chipCandidates(session, genes, winCon)

      expect(candidates).not.toContain(winCon)
      for (const slot of candidates) {
        expect(living).toContain(slot)
      }
      expect(candidates.length).toBe(Math.min(CHIP_K, living.length - 1))

      const foeSlots = livingFoeSlots(session.state, false)
      const priority = (slot: number): number => genes.sacrificePriority[slot] ?? slot
      const expected = living
        .filter((slot) => slot !== winCon)
        .map((slot) => sweepValue(session, slot, foeSlots))
        .sort((a, b) => {
          if (a.wins !== b.wins) return a.wins - b.wins
          if (a.hpAfter !== b.hpAfter) return a.hpAfter - b.hpAfter
          const pa = priority(a.slot)
          const pb = priority(b.slot)
          if (pa !== pb) return pa - pb
          return a.slot - b.slot
        })
        .slice(0, CHIP_K)
        .map((v) => v.slot)

      expect(candidates).toEqual(expected)
    })
  }

  it('chipOrders returns lexicographic permutations and [] for empty', () => {
    expect(chipOrders([])).toEqual([])
    expect(chipOrders([1, 2, 3])).toEqual([
      [1, 2, 3],
      [1, 3, 2],
      [2, 1, 3],
      [2, 3, 1],
      [3, 1, 2],
      [3, 2, 1],
    ])
  })

  // 3. Purity: scoreOrder and scoreBaseline do not mutate the live session.
  for (const name of ['f4_ga_g003_t3', 'f3_ga_g004_t2'] as const) {
    it(`${name}: scoreOrder and scoreBaseline leave the live session state unchanged`, () => {
      const { session, genes, fight } = positionFromSnapshot(name)
      const decoded = decodedGenomeFor(fight.trainer)
      const winCon = winConditionSlot(session, genes)!
      const order = chipOrders(chipCandidates(session, genes, winCon))[0]!

      const { rng: _rng0, ...before0 } = session.state
      const snapBeforeOrder = structuredClone(before0)
      scoreOrder(session, order, winCon, decoded.roles, decoded.roleParams)
      const { rng: _rng1, ...afterOrder } = session.state
      expect(afterOrder).toEqual(snapBeforeOrder)

      scoreBaseline(session, decoded.roles, decoded.roleParams, genes, winCon)
      const { rng: _rng2, ...afterBaseline } = session.state
      expect(afterBaseline).toEqual(snapBeforeOrder)
    })
  }

  // 4. Determinism on P1.
  it('P1: scoreOrder and scoreBaseline are deterministic across repeated calls', () => {
    const { session, genes, fight } = positionFromSnapshot('f4_ga_g003_t3')
    const decoded = decodedGenomeFor(fight.trainer)
    const winCon = winConditionSlot(session, genes)!
    const order = chipOrders(chipCandidates(session, genes, winCon))[0]!

    const o1 = scoreOrder(session, order, winCon, decoded.roles, decoded.roleParams)!
    const o2 = scoreOrder(session, order, winCon, decoded.roles, decoded.roleParams)!
    expect(o1.ai).toEqual(o2.ai)
    expect(o1.worst).toEqual(o2.worst)

    const b1 = scoreBaseline(session, decoded.roles, decoded.roleParams, genes, winCon)
    const b2 = scoreBaseline(session, decoded.roles, decoded.roleParams, genes, winCon)
    expect(b1.ai).toEqual(b2.ai)
    expect(b1.worst).toEqual(b2.worst)
  })

  // 5. Replacement callback unit tests and rollout existence.
  for (const name of ['f4_ga_g003_t3', 'f3_ga_g004_t2'] as const) {
    it(`${name}: chipReplacement follows order, then winCon, then firstLiveReplacement`, () => {
      const { session, genes } = positionFromSnapshot(name)
      const winCon = winConditionSlot(session, genes)!
      const order = chipCandidates(session, genes, winCon)
      const replace = chipReplacement(order, winCon)

      const clone = cloneSession(session, 0)
      const activeIdx = clone.state.battlers[0]!.partyIndex
      clone.state.battlers[0]!.mon.hp = 0
      clone.state.sides[0].party[activeIdx]!.hp = 0

      const expectedFirst = order.find((s) => s !== activeIdx)!
      expect(replace(clone.state, 0)).toBe(expectedFirst)

      for (const s of order) {
        clone.state.sides[0].party[s]!.hp = 0
      }
      expect(replace(clone.state, 0)).toBe(winCon)

      clone.state.sides[0].party[winCon]!.hp = 0
      expect(replace(clone.state, 0)).toBe(firstLiveReplacement(clone.state, 0))
    })
  }

  it('across all positions ai rollouts, some rollout uses order[1] after order[0] faints past an earlier living slot', () => {
    let found = false
    for (const position of POSITIONS) {
      const cached = getCachedPosition(position.name)
      for (const { order, result } of cached.orders) {
        if (order.length < 2) continue
        const sent = result.aiEnd.sent
        for (let k = 1; k < sent.length; k++) {
          if (sent[k] !== order[1] || sent[k - 1] !== order[0]) continue
          const endParty = result.aiEnd.session.state.sides[0].party
          if ((endParty[order[0]!]?.hp ?? 0) > 0) continue
          const hasEarlierLiving = endParty.some(
            (mon, s) =>
              s < order[1]! &&
              s !== order[0]! &&
              mon !== null &&
              mon.speciesId !== null &&
              mon.hp > 0,
          )
          if (hasEarlierLiving) {
            found = true
            break
          }
        }
        if (found) break
      }
      if (found) break
    }
    expect(found).toBe(true)
  })

  // 6. Worst mode respects a choice lock.
  it('worstFoeAction picks the highest max roll and respects a Choice lock', () => {
    let tested = false
    for (const position of POSITIONS) {
      const { session } = positionFromSnapshot(position.name)
      const clone = cloneSession(session, 0)
      const deps = aiDamageDepsFor(clone.data, clone.state, clone.inverseBattle)
      const damaging: { moveId: string; high: number }[] = []
      for (const choice of legalChoices(clone, 1)) {
        if (choice.action.action !== 'USE_MOVE') continue
        const moveId = moveIdOf(choice)
        if (!moveId) continue
        const range = aiDamageRolls(clone.state, moveId, 1, 0, deps)
        if (!range || range.isImmune) continue
        damaging.push({ moveId, high: highestRoll(range) })
      }
      const distinctHighs = new Set(damaging.map((d) => d.high))
      if (distinctHighs.size < 2) continue

      const highest = damaging.reduce((a, b) => (b.high > a.high ? b : a))
      const lowest = damaging.reduce((a, b) => (b.high < a.high ? b : a))

      expect(worstFoeAction(clone)?.chosenMove?.id).toBe(highest.moveId)

      clone.state.battlers[1]!.choicedMove = lowest.moveId
      clone.state.battlers[1]!.mon.itemId = 'ITEM_CHOICE_SCARF'
      expect(worstFoeAction(clone)?.chosenMove?.id).toBe(lowest.moveId)
      tested = true
      break
    }
    expect(tested).toBe(true)
  })

  // 7. Stops & per-position cached rollouts.
  for (const position of POSITIONS) {
    it(`${position.name}: all rollouts have valid stop reasons and bounded turns`, () => {
      const cached = getCachedPosition(position.name)
      const ends: RolloutEnd[] = [
        cached.baseline.aiEnd,
        cached.baseline.worstEnd,
        ...cached.orders.flatMap((o) => [o.result.aiEnd, o.result.worstEnd]),
      ]
      for (const end of ends) {
        expect(end.turns).toBeLessThanOrEqual(CHIP_TURN_CAP)
        expect(VALID_STOPS.has(end.stop)).toBe(true)
        if (end.stop === 'turnCap') {
          expect(end.turns).toBe(CHIP_TURN_CAP)
        }
      }
    })
  }

  // Report table for REPORT.md.
  it('prints the chip2 rollout and scoring tables', () => {
    for (const position of POSITIONS) {
      const c = getCachedPosition(position.name)
      console.log(
        `\n### ${c.name} — threat foe ${c.threatIdx} ${c.threatSpecies}, winCon=${c.winCon}, candidates=[${c.candidates.join(', ')}], wall=${c.wallMs.toFixed(1)}ms`,
      )
      console.log(
        '| line | ai score | ai stop (turns) | ai sent | worst score | worst stop (turns) | worst sent | combined | extra |',
      )
      console.log('|---|---|---|---|---|---|---|---|---|')
      const strictlyBeats: string[] = []
      for (const { order, result } of c.orders) {
        const label = `[${order.join(',')}]`
        if (compareChipScore(result.score, c.baseline.score) > 0) {
          strictlyBeats.push(label)
        }
        console.log(
          `| ${label} | ${formatScore(result.ai)} | ${result.aiEnd.stop} (${result.aiEnd.turns}) | [${result.aiEnd.sent.join(',')}] | ${formatScore(result.worst)} | ${result.worstEnd.stop} (${result.worstEnd.turns}) | [${result.worstEnd.sent.join(',')}] | ${formatScore(result.score)} | - |`,
        )
      }
      const b = c.baseline
      const t1Tags = b.aiEnd.trace.filter((t) => t.turn === 1).flatMap((t) => t.tags)
      console.log(
        `| baseline | ${formatScore(b.ai)} | ${b.aiEnd.stop} (${b.aiEnd.turns}) | [${b.aiEnd.sent.join(',')}] | ${formatScore(b.worst)} | ${b.worstEnd.stop} (${b.worstEnd.turns}) | [${b.worstEnd.sent.join(',')}] | ${formatScore(b.score)} | t1=[${t1Tags.join(',')}] |`,
      )
      console.log(
        `Strictly beats baseline: ${strictlyBeats.length > 0 ? strictlyBeats.join(', ') : 'none'}`,
      )
    }
  })
})
