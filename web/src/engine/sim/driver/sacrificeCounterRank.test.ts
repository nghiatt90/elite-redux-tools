/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { createBattlerState } from '../create'
import { megaEvolveBattler } from '../formChange'
import { createRandomSource } from '../rng'
import { applySwitchInAbilities } from '../switchInAbility'
import { toBattleMon } from './battleFormat'
import { loadSimData } from './loadSimData'
import type { PolicyTraceEntry } from './policyBattle'
import { buildFightSetup, type PolicyComparisonFight } from './policyComparison'
import { readPredictions } from './rolePolicy'
import { beginTurn, createSession, groundingFor, type BattleSession } from './session'
import {
  acceptableSwitchIn,
  DEFAULT_TEAM_GENES,
  isGoodCounter,
  scoreBench,
} from './teamLayer'
import { predictedAgainstCandidate } from './teamBench'
import { createTeamLayer } from './teamFactory'
import { ruleSacrifice } from './teamFodder'

const data = loadSimData()

const ATTACK_SETS = [
  { species: 'SPECIES_KINGDRA_MEGA', ability: 'ABILITY_SWIFT_SWIM', nature: 'NATURE_MODEST', evs: { spatk: 252, spe: 252, hp: 4 }, moves: ['MOVE_OCTAZOOKA', 'MOVE_DRACO_METEOR', 'MOVE_ZAP_CANNON', 'MOVE_RAIN_DANCE'] },
  { species: 'SPECIES_KAIOSEA', ability: 'ABILITY_DRACONIZE', nature: 'NATURE_ADAMANT', evs: { atk: 252, spe: 252, hp: 4 }, moves: ['MOVE_HORN_DRILL', 'MOVE_TRIPLE_DIVE', 'MOVE_SWORDS_DANCE', 'MOVE_MEGAHORN'] },
  { species: 'SPECIES_STARMIE_MEGA', ability: 'ABILITY_HUGE_POWER', nature: 'NATURE_ADAMANT', evs: { atk: 252, spe: 252, hp: 4 }, moves: ['MOVE_HIGH_JUMP_KICK', 'MOVE_TRIPLE_AXEL', 'MOVE_STONE_EDGE', 'MOVE_BULK_UP'] },
  { species: 'SPECIES_MR_MIME', ability: 'ABILITY_FILTER', nature: 'NATURE_MODEST', evs: { spatk: 252, spe: 252, hp: 4 }, moves: ['MOVE_MOONBLAST', 'MOVE_FOCUS_BLAST', 'MOVE_PSYCHIC', 'MOVE_CALM_MIND'] },
  { species: 'SPECIES_SCYTHER_MEGA', ability: 'ABILITY_AERILATE', nature: 'NATURE_ADAMANT', evs: { atk: 252, spe: 252, hp: 4 }, moves: ['MOVE_GIGA_IMPACT', 'MOVE_FURY_CUTTER', 'MOVE_SACRED_SWORD', 'MOVE_SWORDS_DANCE'] },
  { species: 'SPECIES_SOPRANICE', ability: 'ABILITY_SNOW_SONG', nature: 'NATURE_MODEST', evs: { spatk: 252, spe: 252, hp: 4 }, moves: ['MOVE_BOOMBURST', 'MOVE_EERIE_SPELL', 'MOVE_REQUIEM', 'MOVE_QUIVER_DANCE'] },
]
const GLACIA_ITEMS = ['ITEM_CHOICE_SPECS', 'ITEM_CHOICE_BAND', 'ITEM_CHOICE_SCARF', 'ITEM_CHOICE_SPECS', 'ITEM_LIFE_ORB', 'ITEM_CHOICE_SPECS']

function attackFight(trainer: string, items: string[]): PolicyComparisonFight {
  return {
    trainer,
    kind: 'attack',
    lead: 3,
    team: ATTACK_SETS.map((spec, slot) => ({ ...spec, item: items[slot] ?? null, role: 'attacker' })),
  }
}

function patchMon(state: BattleSession['state'], side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

function buildPosition(
  fight: PolicyComparisonFight,
  ourLead: number,
  ourHp: Record<number, number>,
  foeHp: Record<number, number>,
  megaFoe: boolean,
  foeActiveSlot = 0,
): BattleSession {
  const setup = buildFightSetup(data, fight)
  const s = createSession({
    data,
    playerParty: setup.party,
    opponentTrainer: setup.trainer,
    tier: setup.tier,
    rng: createRandomSource(1),
    leadIndex: ourLead,
    format: setup.fightSpec.format,
    inverseBattle: setup.fightSpec.inverseBattle,
    battleEvents: setup.fightSpec.battleEvents,
    startFieldEffects: setup.fightSpec.startFieldEffects,
  })
  if (foeActiveSlot !== 0) {
    s.state.battlers[1] = createBattlerState(1, toBattleMon(s.state.sides[1].party[foeActiveSlot]!), foeActiveSlot)
    applySwitchInAbilities(s.state, 1, {
      grounding: s.turnDeps.grounding,
      dataContext: data.dataContext,
      statStageRatios: data.statStageRatios,
    }, [])
  }
  if (megaFoe) {
    const deps = {
      dataContext: data.dataContext,
      grounding: groundingFor(data, s.state),
      hazardTypes: { typeChart: data.typeChart, inverseTypeChart: data.inverseTypeChart, inverseBattle: false },
      statStageRatios: data.statStageRatios,
    }
    megaEvolveBattler(s.state, 1, deps, [])
  }
  for (const [slot, hp] of Object.entries(ourHp)) patchMon(s.state, 0, Number(slot), { hp })
  for (const [slot, hp] of Object.entries(foeHp)) patchMon(s.state, 1, Number(slot), { hp })
  return s
}

const NO_ABILITIES = { ability: null, innates: [null, null, null] }
const NO_ITEM = { itemId: null }

/**
 * Active Mr Mime (patched Grass) faces a lone Lapras (patched Water/Ice) with
 * Flamethrower and Thunderbolt. Flamethrower is 2x on the active Grass type and
 * Thunderbolt 0.5x, so Flamethrower is the move predicted at the active.
 *
 * Bench slot 2 (candidate A) is Water with a slightly stronger Thunderbolt than
 * bench slot 4 (candidate B), which starts Dragon. Against the active-move
 * prediction (Flamethrower) both resist it equally and A's higher Special Attack
 * gives it the higher score. Against the move the AI would aim at each candidate,
 * A's Water type takes Thunderbolt 2x while Dragon B takes the resisted 0.5x
 * Flamethrower, so B ranks higher.
 */
interface RankPositionOptions {
  aTypes?: readonly [string, string, string]
  bTypes?: readonly [string, string, string]
  aSpatk?: number
  bSpatk?: number
  foeSpatk?: number
  foeSpe?: number
  aHp?: number
  bHp?: number
}

function counterRankPosition(opts: RankPositionOptions = {}): BattleSession {
  const {
    aTypes = ['WATER', 'MYSTERY', 'MYSTERY'],
    bTypes = ['DRAGON', 'MYSTERY', 'MYSTERY'],
    aSpatk = 220,
    bSpatk = 210,
    foeSpatk = 150,
    foeSpe = 100,
    aHp = 300,
    bHp = 300,
  } = opts
  const s = buildPosition(attackFight('TRAINER_GLACIA', GLACIA_ITEMS), 3, {}, {}, false)
  patchMon(s.state, 1, 0, {
    types: ['WATER', 'ICE', 'MYSTERY'],
    abilities: NO_ABILITIES,
    ...NO_ITEM,
    rawStats: { atk: 100, def: 100, spatk: foeSpatk, spdef: 100, spe: foeSpe },
    moves: ['MOVE_FLAMETHROWER', 'MOVE_THUNDERBOLT', null, null],
    pp: [15, 15, 0, 0],
    hp: 250,
    maxHp: 250,
  })
  // Only the active foe remains, so the AI never considers a switch.
  for (let slot = 1; slot < s.state.sides[1].party.length; slot++) {
    patchMon(s.state, 1, slot, { speciesId: null, hp: 0 })
  }
  // Our active: Grass, so Flamethrower is the predicted move aimed at it.
  patchMon(s.state, 0, 3, {
    types: ['GRASS', 'MYSTERY', 'MYSTERY'],
    abilities: NO_ABILITIES,
  })
  // Only the two candidates stay on the bench.
  for (const slot of [0, 1, 5]) patchMon(s.state, 0, slot, { hp: 0 })
  const candStats = (spatk: number) => ({ atk: 100, def: 100, spatk, spdef: 100, spe: 100 })
  patchMon(s.state, 0, 2, {
    types: aTypes,
    abilities: NO_ABILITIES,
    ...NO_ITEM,
    rawStats: candStats(aSpatk),
    moves: ['MOVE_THUNDERBOLT', null, null, null],
    pp: [15, 0, 0, 0],
    hp: aHp,
    maxHp: aHp,
  })
  patchMon(s.state, 0, 4, {
    types: bTypes,
    abilities: NO_ABILITIES,
    ...NO_ITEM,
    rawStats: candStats(bSpatk),
    moves: ['MOVE_THUNDERBOLT', null, null, null],
    pp: [15, 0, 0, 0],
    hp: bHp,
    maxHp: bHp,
  })
  return s
}

describe('pl1217y: rank the sacrifice counter by the move aimed at that counter', () => {
  it('picks the counter B that fares better against its own predicted move, not the one ranked higher against the active', () => {
    const s = counterRankPosition()
    beginTurn(s)
    const genes = { ...DEFAULT_TEAM_GENES, switchInSafety: 3 }
    const view = readPredictions(s, 20)
    expect(view.predictedMoveId).toBe('MOVE_FLAMETHROWER')
    expect(view.predictedAction).not.toBeNull()

    const activeMove = ['MOVE_FLAMETHROWER']
    const scoreA = scoreBench(s, 2, activeMove, genes.switchInSafety)!
    const scoreB = scoreBench(s, 4, activeMove, genes.switchInSafety)!
    const theirHp = s.state.battlers[1]!.mon.hp
    expect(theirHp).toBe(250)

    // Both are good counters that cannot enter safely, and both pass the
    // sacrifice survive check under the active-move prediction.
    for (const [slot, score] of [[2, scoreA], [4, scoreB]] as const) {
      expect(isGoodCounter(s, slot, score, theirHp, view.predictedAction)).toBe(true)
      expect(acceptableSwitchIn(s, slot, activeMove, genes)).toBeNull()
      expect(score.incomingFraction).toBeLessThan(1)
    }

    // Against the move predicted at the active, A scores higher.
    expect(scoreA.score).toBeGreaterThan(scoreB.score)

    // Against the move the AI would aim at each candidate, B scores higher.
    const moveVsA = predictedAgainstCandidate(s, s.state, 2)
    const moveVsB = predictedAgainstCandidate(s, s.state, 4)
    expect(moveVsA).toContain('MOVE_THUNDERBOLT')
    expect(moveVsB.length).toBeGreaterThan(0)
    const ownA = scoreBench(s, 2, moveVsA, genes.switchInSafety)!
    const ownB = scoreBench(s, 4, moveVsB, genes.switchInSafety)!
    expect(ownA.incomingFraction).toBeLessThan(1)
    expect(ownB.incomingFraction).toBeLessThan(1)
    expect(ownB.score).toBeGreaterThan(ownA.score)

    const result = ruleSacrifice(s, view, genes, new Set(), false)
    expect(result).not.toBeNull()
    expect(result!.counterSlot).toBe(4)
  })

  it('negative control: when both candidates take the same own predicted move, the higher-scored A still wins', () => {
    // Both candidates are Dragon, so both resist the foe's Fire and Electric
    // moves equally; the own-move ranking no longer overturns the active-move
    // ranking, and A's higher Special Attack keeps it ahead.
    const s = counterRankPosition({
      aTypes: ['DRAGON', 'MYSTERY', 'MYSTERY'],
      bTypes: ['DRAGON', 'MYSTERY', 'MYSTERY'],
    })
    beginTurn(s)
    const genes = { ...DEFAULT_TEAM_GENES, switchInSafety: 3 }
    const view = readPredictions(s, 20)
    expect(view.predictedMoveId).toBe('MOVE_FLAMETHROWER')

    const result = ruleSacrifice(s, view, genes, new Set(), false)
    expect(result).not.toBeNull()
    expect(result!.counterSlot).toBe(2)
  })

  it('ranks own-failed counters by their own score too', () => {
    // The foe is strong enough that both candidates faint to the move aimed at
    // them (A takes Thunderbolt 2x, Water/Dragon B takes it 1x) while the
    // Flamethrower predicted at the active is resisted by both. Both fail the
    // survive-own check, so they go to ownFailedCounters: A still scores higher
    // against the active move, while B scores higher against its own predicted
    // move and is designated.
    const s = counterRankPosition({
      bTypes: ['WATER', 'DRAGON', 'MYSTERY'],
      aSpatk: 310,
      bSpatk: 210,
      foeSpatk: 740,
      foeSpe: 200,
    })
    beginTurn(s)
    const genes = { ...DEFAULT_TEAM_GENES, switchInSafety: 3 }
    const view = readPredictions(s, 20)
    expect(view.predictedMoveId).toBe('MOVE_FLAMETHROWER')

    const activeMove = ['MOVE_FLAMETHROWER']
    const scoreA = scoreBench(s, 2, activeMove, genes.switchInSafety)!
    const scoreB = scoreBench(s, 4, activeMove, genes.switchInSafety)!
    const theirHp = s.state.battlers[1]!.mon.hp
    for (const [slot, score] of [[2, scoreA], [4, scoreB]] as const) {
      expect(isGoodCounter(s, slot, score, theirHp, view.predictedAction)).toBe(true)
      expect(acceptableSwitchIn(s, slot, activeMove, genes)).toBeNull()
      expect(score.incomingFraction).toBeLessThan(1)
      expect(score.outspeeds).toBe(false)
    }
    expect(scoreA.score).toBeGreaterThan(scoreB.score)

    const ownA = scoreBench(s, 2, predictedAgainstCandidate(s, s.state, 2), genes.switchInSafety)!
    const ownB = scoreBench(s, 4, predictedAgainstCandidate(s, s.state, 4), genes.switchInSafety)!
    expect(ownA.incomingFraction).toBeGreaterThanOrEqual(1)
    expect(ownB.incomingFraction).toBeGreaterThanOrEqual(1)
    expect(ownA.outspeeds).toBe(false)
    expect(ownB.outspeeds).toBe(false)
    expect(ownB.score).toBeGreaterThan(ownA.score)

    const result = ruleSacrifice(s, view, genes, new Set(), false)
    expect(result).not.toBeNull()
    expect(result!.counterSlot).toBe(4)
  })
})

describe('pl1217bd: sacrifice trace names its designated counter and flags the fallback branch', () => {
  it('flags the fallback branch when the only good counter fails against its own predicted move', () => {
    const s = counterRankPosition({ bHp: 0, foeSpatk: 740, foeSpe: 200 })
    beginTurn(s)
    const genes = { ...DEFAULT_TEAM_GENES, switchInSafety: 3 }
    const view = readPredictions(s, 20)
    expect(view.predictedMoveId).toBe('MOVE_FLAMETHROWER')

    const ownA = scoreBench(s, 2, predictedAgainstCandidate(s, s.state, 2), genes.switchInSafety)!
    expect(ownA.incomingFraction).toBeGreaterThanOrEqual(1)
    expect(ownA.outspeeds).toBe(false)

    const result = ruleSacrifice(s, view, genes, new Set(), false)
    expect(result).not.toBeNull()
    expect(result!.counterSlot).toBe(2)
    expect(result!.counterFallback).toBe(true)
  })

  it('does not flag the fallback branch when a counter survives its own predicted move', () => {
    const s = counterRankPosition()
    beginTurn(s)
    const genes = { ...DEFAULT_TEAM_GENES, switchInSafety: 3 }
    const view = readPredictions(s, 20)

    const ownB = scoreBench(s, 4, predictedAgainstCandidate(s, s.state, 4), genes.switchInSafety)!
    expect(ownB.incomingFraction).toBeLessThan(1)

    const result = ruleSacrifice(s, view, genes, new Set(), false)
    expect(result).not.toBeNull()
    expect(result!.counterSlot).toBe(4)
    expect(result!.counterFallback).toBe(false)
  })

  it('names the counter in the team-layer trace and keeps the team:sacrifice prefix', () => {
    const s = counterRankPosition()
    // No KO move for the active, so the stay test lets the sacrifice purpose run.
    patchMon(s.state, 0, 3, { moves: ['MOVE_CELEBRATE', null, null, null], pp: [15, 0, 0, 0] })
    beginTurn(s)
    const layer = createTeamLayer({
      roles: ['attacker', 'attacker', 'attacker', 'attacker', 'attacker', 'attacker'],
      genes: {
        ...DEFAULT_TEAM_GENES,
        purposeOrder: ['sacrifice', 'preserve', 'counter', 'doubleSwitch', 'entryAbility', 'support', 'ppLoop'],
        purposeFlags: {
          preserve: false,
          sacrifice: true,
          counter: false,
          doubleSwitch: false,
          entryAbility: false,
          support: false,
          ppLoop: false,
        },
        switchInSafety: 3,
      },
    })
    const trace: PolicyTraceEntry[] = []
    layer.policy(s, 1, trace)
    const entry = trace.find((t) => t.tags[0] === 'team' && t.tags[1] === 'sacrifice')
    expect(entry).toBeDefined()
    expect(entry!.choice.startsWith('team:sacrifice')).toBe(true)
    expect(entry!.choice).toContain('counter 4')
  })
})
