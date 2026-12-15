/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { diffSnapshot, type CSnapshot } from '../../../../tools/c-engine/ts/bridge'
import { baseSpeciesLookup, sessionFromSnapshot } from './driver/cEngineBridge'
import { loadSimData } from './driver/loadSimData'
import type { PolicyTraceEntry } from './driver/policyBattle'
import {
  buildFightSetup,
  type PolicyComparisonFight,
  type PolicyComparisonFixture,
} from './driver/policyComparison'
import { decodeGenome, type Genome } from './driver/roleGa'
import { beginTurn, type BattleSession } from './driver/session'
import {
  createTeamLayer,
  sweepRaces,
  sweepValue,
  winConditionSlot,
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
